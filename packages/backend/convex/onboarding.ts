import { v, type Infer } from "convex/values";
import { formatDate } from "@arbor/format";
import { components, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { SITE_URL, subjectForTemplate } from "./email/constants";
import { enqueueEmail } from "./email/enqueue";
import {
  findAuthOrganizationById,
  getActiveOrganizationContextOrNull,
  getUserId,
  listPortalAdminEmails,
  requireAdmin,
  requireArborInternalContext,
  requireAuth,
  requirePortalAdmin,
  type AuthUser,
} from "./lib/auth";
import { normalizeAlertRecipients } from "./lib/alertRecipients";
import {
  FWS_JOB_INFO,
  fwsJobInfoValue,
  ONBOARDING_FWS_EMAILS,
  ONBOARDING_LEADERSHIP_EMAILS,
  ONBOARDING_LINKS,
  onboardingLinksValue,
} from "./lib/onboardingLinks";
import {
  formatCompensationRateLabel,
  loadInvoiceCrewRateSettings,
  normalizePayrollMethod,
  type PayrollMethod,
} from "./lib/crewCompensation";
import { formatStanfordPosition, type StanfordPosition } from "./lib/stanfordPosition";
import { resolveParticipationFlags } from "./lib/userParticipation";
import { isArtistOrganizationType } from "./lib/organizationType";
import { assertUsernameAvailable, normalizeUsername } from "./lib/username";
import { loadAllAdminProfiles } from "./lib/userProfiles";
import { appError, withReportableErrors } from "./lib/errors";
import {
  stampBandMembersIfPresent,
  stampBandRatesPayeeIfComplete,
} from "./lib/bandOnboardingStamps";

const onboardingStatusValue = v.union(
  v.literal("not_started"),
  v.literal("in_progress"),
  v.literal("completed"),
  v.literal("waived"),
);

const REMINDER_COOLDOWN_MS = 6 * 24 * 60 * 60 * 1000;

const stanfordPositionValue = v.union(
  v.literal("undergrad"),
  v.literal("coterm"),
  v.literal("masters"),
  v.literal("phd"),
  v.literal("postdoc"),
  v.literal("other"),
);

type CrewOnboardingDoc = Doc<"userOnboarding">;

function trainingStepsComplete(row: CrewOnboardingDoc): boolean {
  const base =
    Boolean(row.narcanCompletedAt) &&
    Boolean(row.soberMonitorCompletedAt) &&
    Boolean(row.emergencySopsAcknowledgedAt) &&
    Boolean(row.crewExpectationsAcknowledgedAt) &&
    Boolean(row.liftingCompletedAt);
  if (!base) return false;
  if (row.hasValidDriversLicense) {
    return Boolean(row.cartTrainingCompletedAt);
  }
  return true;
}

function crewRequiredStepsComplete(
  row: CrewOnboardingDoc,
  payrollMethod: PayrollMethod,
): boolean {
  const shared =
    Boolean(row.profileCompletedAt) &&
    Boolean(row.whatsappAcknowledgedAt) &&
    Boolean(row.instagramAcknowledgedAt) &&
    trainingStepsComplete(row) &&
    Boolean(row.agreedToOnboardingDocAt) &&
    Boolean(row.signatureLegalName?.trim());
  if (!shared) return false;
  if (payrollMethod === "external") {
    return Boolean(row.contractorPayAcknowledgedAt);
  }
  return (
    row.hasFederalWorkStudy !== undefined &&
    row.hasFederalWorkStudy !== null &&
    Boolean(row.fwsAcknowledgedAt) &&
    Boolean(row.studentId?.trim()) &&
    row.employmentStartDate !== undefined &&
    row.hasOtherCampusEmployment !== undefined &&
    (!row.hasOtherCampusEmployment || Boolean(row.otherCampusEmploymentHours)) &&
    Boolean(row.i9AcknowledgedAt) &&
    Boolean(row.timecardAcknowledgedAt)
  );
}

/**
 * Banner/synthetic counts for a row with no progress. Stanford counts the OSE
 * hiring fields (student ID, start date, other employment, I-9) individually.
 */
const STANFORD_NOT_STARTED_STEP_COUNT = 15;
const EXTERNAL_NOT_STARTED_STEP_COUNT = 10;

function countIncompleteCrewSteps(
  row: CrewOnboardingDoc,
  payrollMethod: PayrollMethod,
): number {
  let missing = 0;
  const sharedChecks: Array<boolean> = [
    Boolean(row.profileCompletedAt),
    Boolean(row.whatsappAcknowledgedAt),
    Boolean(row.instagramAcknowledgedAt),
    Boolean(row.narcanCompletedAt),
    Boolean(row.soberMonitorCompletedAt),
    Boolean(row.emergencySopsAcknowledgedAt),
    Boolean(row.crewExpectationsAcknowledgedAt),
    Boolean(row.liftingCompletedAt),
    Boolean(row.agreedToOnboardingDocAt) && Boolean(row.signatureLegalName?.trim()),
  ];
  for (const ok of sharedChecks) {
    if (!ok) missing += 1;
  }
  if (row.hasValidDriversLicense && !row.cartTrainingCompletedAt) missing += 1;

  if (payrollMethod === "external") {
    if (!row.contractorPayAcknowledgedAt) missing += 1;
  } else {
    if (
      !(
        row.hasFederalWorkStudy !== undefined &&
        row.hasFederalWorkStudy !== null &&
        Boolean(row.fwsAcknowledgedAt)
      )
    ) {
      missing += 1;
    }
    if (!row.studentId?.trim()) missing += 1;
    if (row.employmentStartDate === undefined) missing += 1;
    if (row.hasOtherCampusEmployment === undefined) {
      missing += 1;
    } else if (row.hasOtherCampusEmployment && !row.otherCampusEmploymentHours) {
      missing += 1;
    }
    if (!row.i9AcknowledgedAt) missing += 1;
    if (!row.timecardAcknowledgedAt) missing += 1;
  }
  return missing;
}

async function getPayrollMethodForUser(
  ctx: QueryCtx | MutationCtx,
  userId: string,
): Promise<PayrollMethod> {
  const profile = await ctx.db
    .query("userAdminProfiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  return normalizePayrollMethod(profile?.payrollMethod);
}

export type MyOnboardingStatus = {
  crew:
    | { status: CrewOnboardingDoc["status"]; incompleteStepCount: number; applicable: true }
    | { applicable: false };
  band:
    | {
        status: Doc<"organizationOnboarding">["status"];
        applicable: true;
        organizationId: string;
      }
    | { applicable: false };
};

export async function resolveMyOnboardingStatus(
  ctx: QueryCtx,
  userId: string,
): Promise<MyOnboardingStatus> {
  const orgContext = await getActiveOrganizationContextOrNull(ctx);

  let crew: MyOnboardingStatus["crew"] = { applicable: false };
  let band: MyOnboardingStatus["band"] = { applicable: false };

  if (orgContext?.organizationType === "arbor_internal") {
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!resolveParticipationFlags(profile).requiresOnboarding) {
      crew = { applicable: false };
    } else {
      const row = await ctx.db
        .query("userOnboarding")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      const payrollMethod = await getPayrollMethodForUser(ctx, userId);
      if (row) {
        crew = {
          applicable: true,
          status: row.status,
          incompleteStepCount: countIncompleteCrewSteps(row, payrollMethod),
        };
      } else {
        crew = {
          applicable: true,
          status: "not_started",
          incompleteStepCount:
            payrollMethod === "external"
              ? EXTERNAL_NOT_STARTED_STEP_COUNT
              : STANFORD_NOT_STARTED_STEP_COUNT,
        };
      }
    }
  }

  if (orgContext && isArtistOrganizationType(orgContext.organizationType)) {
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", orgContext.organizationId))
      .unique();
    band = {
      applicable: true,
      status: row?.status ?? "not_started",
      organizationId: orgContext.organizationId,
    };
  }

  return { crew, band };
}

export async function ensureCrewOnboarding(
  ctx: MutationCtx,
  userId: string,
  opts?: { waived?: boolean; waivedByUserId?: string },
) {
  const now = Date.now();
  const existing = await ctx.db
    .query("userOnboarding")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  if (existing) {
    if (
      opts?.waived &&
      existing.status !== "waived" &&
      existing.status !== "completed"
    ) {
      await ctx.db.patch(existing._id, {
        status: "waived",
        waivedAt: now,
        waivedByUserId: opts.waivedByUserId ?? userId,
        updatedAt: now,
      });
    }
    return existing._id;
  }
  if (opts?.waived) {
    return await ctx.db.insert("userOnboarding", {
      userId,
      flow: "crew",
      status: "waived",
      waivedAt: now,
      waivedByUserId: opts.waivedByUserId ?? userId,
      createdAt: now,
      updatedAt: now,
    });
  }
  return await ctx.db.insert("userOnboarding", {
    userId,
    flow: "crew",
    status: "not_started",
    createdAt: now,
    updatedAt: now,
  });
}

export async function ensureOrganizationOnboarding(
  ctx: MutationCtx,
  organizationId: string,
) {
  const now = Date.now();
  const existing = await ctx.db
    .query("organizationOnboarding")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (existing) return existing._id;
  const onboardingId = await ctx.db.insert("organizationOnboarding", {
    organizationId,
    status: "not_started",
    createdAt: now,
    updatedAt: now,
  });
  await stampBandRatesPayeeIfComplete(ctx, organizationId);
  await stampBandMembersIfPresent(ctx, organizationId);
  return onboardingId;
}

async function resolveOrgType(
  ctx: QueryCtx | MutationCtx,
  organizationId: string,
): Promise<"arbor_internal" | "band" | "dj" | "singer_songwriter" | "other"> {
  const profile = await ctx.db
    .query("organizationProfiles")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (profile?.organizationType) return profile.organizationType;
  const org = await findAuthOrganizationById(ctx, organizationId);
  const slug = (org?.slug ?? "").toLowerCase();
  const name = (org?.name ?? "").toLowerCase();
  if (slug === "arbor-live" || name === "arbor live") return "arbor_internal";
  return "band";
}

export async function ensureOnboardingForOrgMembership(
  ctx: MutationCtx,
  args: { userId: string; organizationId: string },
) {
  const orgType = await resolveOrgType(ctx, args.organizationId);
  if (orgType === "arbor_internal") {
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!resolveParticipationFlags(profile).requiresOnboarding) {
      await ensureCrewOnboarding(ctx, args.userId, {
        waived: true,
        waivedByUserId: args.userId,
      });
    } else {
      await ensureCrewOnboarding(ctx, args.userId);
    }
  } else {
    await ensureOrganizationOnboarding(ctx, args.organizationId);
    await stampBandMembersIfPresent(ctx, args.organizationId);
  }
  return orgType;
}

async function scheduleOnboardingCompletedEmails(
  ctx: MutationCtx,
  args: {
    userId: string;
    name: string;
    email: string;
    payrollMethod: PayrollMethod;
    stanfordPosition: StanfordPosition | undefined;
    hasFederalWorkStudy: boolean | null | undefined;
    hasValidDriversLicense: boolean | undefined;
    signatureLegalName: string;
    studentId?: string;
    employmentStartDate?: number;
    hasOtherCampusEmployment?: boolean;
    otherCampusEmploymentHours?: number;
    i9Acknowledged?: boolean;
  },
) {
  const onboardingSettings = await ctx.db.query("crewOnboardingSettings").first();
  const recipients = new Set<string>();
  // Every portal admin gets this (their own opt-out still applies in enqueue).
  for (const email of await listPortalAdminEmails(ctx)) {
    recipients.add(email.toLowerCase());
  }
  for (const email of onboardingSettings?.alertRecipients ?? ONBOARDING_LEADERSHIP_EMAILS) {
    recipients.add(email.toLowerCase());
  }
  // Stanford HR / FWS leadership only deals with Stanford-payroll hires.
  if (args.payrollMethod !== "external") {
    for (const email of onboardingSettings?.stanfordPayrollRecipients ?? ONBOARDING_FWS_EMAILS) {
      recipients.add(email.toLowerCase());
    }
  }

  const [rate, settings] = await Promise.all([
    ctx.db
      .query("userCompensationRates")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique(),
    loadInvoiceCrewRateSettings(ctx),
  ]);

  const payload = {
    crewName: args.name,
    crewEmail: args.email,
    studentTypeLabel: formatStanfordPosition(args.stanfordPosition),
    payrollTypeLabel: args.payrollMethod === "external" ? "External payroll" : "Stanford payroll",
    hasFederalWorkStudy: args.hasFederalWorkStudy ?? false,
    hasValidDriversLicense: args.hasValidDriversLicense ?? false,
    signatureLegalName: args.signatureLegalName,
    studentId: args.studentId,
    employmentStartDateLabel:
      args.employmentStartDate !== undefined ? formatDate(args.employmentStartDate) : undefined,
    otherCampusEmploymentLabel:
      args.hasOtherCampusEmployment === undefined
        ? undefined
        : args.hasOtherCampusEmployment
          ? `Yes — ${args.otherCampusEmploymentHours ?? 0} hrs/week`
          : "No",
    i9ScheduledByFirstDay: args.i9Acknowledged ? true : undefined,
    hourlyRateLabel: formatCompensationRateLabel(rate, settings),
    dashboardUsersUrl: `${SITE_URL}/dashboard/users`,
  };

  for (const to of recipients) {
    await enqueueEmail(ctx, {
      template: "onboarding_completed",
      to,
      subject: subjectForTemplate("onboarding_completed", args.name),
      idempotencyKey: `onboarding_completed:${args.userId}:${to}`,
      payload,
    });
  }
}

const crewOnboardingSettingsValue = v.object({
  alertRecipients: v.array(v.string()),
  stanfordPayrollRecipients: v.array(v.string()),
  /** Portal admins who always receive this, so the picker can block adding them. */
  adminRecipients: v.array(v.string()),
});

/**
 * Ops Center → Settings: who is notified when crew finish onboarding. Falls
 * back to the built-in lists until an admin saves an override.
 */
export const getCrewOnboardingSettings = query({
  args: {},
  returns: crewOnboardingSettingsValue,
  handler: async (ctx) => {
    await requirePortalAdmin(ctx);
    await requireArborInternalContext(ctx);
    const row = await ctx.db.query("crewOnboardingSettings").first();
    return {
      alertRecipients: row?.alertRecipients ?? [...ONBOARDING_LEADERSHIP_EMAILS],
      stanfordPayrollRecipients: row?.stanfordPayrollRecipients ?? [...ONBOARDING_FWS_EMAILS],
      adminRecipients: await listPortalAdminEmails(ctx),
    };
  },
});

export const updateCrewOnboardingSettings = mutation({
  args: {
    alertRecipients: v.array(v.string()),
    stanfordPayrollRecipients: v.array(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requirePortalAdmin(ctx);
    await requireArborInternalContext(ctx);
    const alertRecipients = normalizeAlertRecipients(args.alertRecipients);
    const stanfordPayrollRecipients = normalizeAlertRecipients(args.stanfordPayrollRecipients);

    const existing = await ctx.db.query("crewOnboardingSettings").first();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        alertRecipients,
        stanfordPayrollRecipients,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("crewOnboardingSettings", {
        alertRecipients,
        stanfordPayrollRecipients,
        updatedAt: now,
      });
    }
    return { ok: true as const };
  },
});

const crewOnboardingReturn = v.object({
  status: onboardingStatusValue,
  incompleteStepCount: v.number(),
  payrollMethod: v.union(v.literal("stanford"), v.literal("external")),
  profileCompletedAt: v.optional(v.number()),
  whatsappAcknowledgedAt: v.optional(v.number()),
  instagramAcknowledgedAt: v.optional(v.number()),
  hasFederalWorkStudy: v.optional(v.union(v.boolean(), v.null())),
  fwsAcknowledgedAt: v.optional(v.number()),
  narcanCompletedAt: v.optional(v.number()),
  soberMonitorCompletedAt: v.optional(v.number()),
  emergencySopsAcknowledgedAt: v.optional(v.number()),
  crewExpectationsAcknowledgedAt: v.optional(v.number()),
  liftingCompletedAt: v.optional(v.number()),
  hasValidDriversLicense: v.optional(v.boolean()),
  cartTrainingCompletedAt: v.optional(v.number()),
  studentId: v.optional(v.string()),
  employmentStartDate: v.optional(v.number()),
  hasOtherCampusEmployment: v.optional(v.boolean()),
  otherCampusEmploymentHours: v.optional(v.number()),
  i9AcknowledgedAt: v.optional(v.number()),
  timecardAcknowledgedAt: v.optional(v.number()),
  contractorPayAcknowledgedAt: v.optional(v.number()),
  agreedToOnboardingDocAt: v.optional(v.number()),
  signatureLegalName: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  links: onboardingLinksValue,
  fwsJobInfo: fwsJobInfoValue,
  profile: v.object({
    name: v.string(),
    email: v.string(),
    avatarUrl: v.optional(v.string()),
    phone: v.optional(v.string()),
    calendarInviteEmail: v.optional(v.string()),
    showOnPublicCrewPage: v.boolean(),
    publicCrewDescription: v.optional(v.string()),
    username: v.optional(v.string()),
    pronouns: v.optional(v.string()),
    gradYear: v.optional(v.number()),
    stanfordPosition: v.optional(stanfordPositionValue),
  }),
});

function serializeCrewOnboarding(
  row: CrewOnboardingDoc,
  profile: {
    name: string;
    email: string;
    avatarUrl?: string;
    phone?: string;
    calendarInviteEmail?: string;
    showOnPublicCrewPage: boolean;
    publicCrewDescription?: string;
    username?: string;
    pronouns?: string;
    gradYear?: number;
    stanfordPosition?: StanfordPosition;
  },
  payrollMethod: PayrollMethod,
) {
  return {
    status: row.status,
    incompleteStepCount: countIncompleteCrewSteps(row, payrollMethod),
    payrollMethod,
    profileCompletedAt: row.profileCompletedAt,
    whatsappAcknowledgedAt: row.whatsappAcknowledgedAt,
    instagramAcknowledgedAt: row.instagramAcknowledgedAt,
    hasFederalWorkStudy: row.hasFederalWorkStudy,
    fwsAcknowledgedAt: row.fwsAcknowledgedAt,
    narcanCompletedAt: row.narcanCompletedAt,
    soberMonitorCompletedAt: row.soberMonitorCompletedAt,
    emergencySopsAcknowledgedAt: row.emergencySopsAcknowledgedAt,
    crewExpectationsAcknowledgedAt: row.crewExpectationsAcknowledgedAt,
    liftingCompletedAt: row.liftingCompletedAt,
    hasValidDriversLicense: row.hasValidDriversLicense,
    cartTrainingCompletedAt: row.cartTrainingCompletedAt,
    studentId: row.studentId,
    employmentStartDate: row.employmentStartDate,
    hasOtherCampusEmployment: row.hasOtherCampusEmployment,
    otherCampusEmploymentHours: row.otherCampusEmploymentHours,
    i9AcknowledgedAt: row.i9AcknowledgedAt,
    timecardAcknowledgedAt: row.timecardAcknowledgedAt,
    contractorPayAcknowledgedAt: row.contractorPayAcknowledgedAt,
    agreedToOnboardingDocAt: row.agreedToOnboardingDocAt,
    signatureLegalName: row.signatureLegalName,
    completedAt: row.completedAt,
    links: ONBOARDING_LINKS,
    fwsJobInfo: FWS_JOB_INFO,
    profile,
  };
}

export const getMyStatus = query({
  args: {},
  returns: v.object({
    crew: v.union(
      v.object({
        status: onboardingStatusValue,
        incompleteStepCount: v.number(),
        applicable: v.literal(true),
      }),
      v.object({ applicable: v.literal(false) }),
    ),
    band: v.union(
      v.object({
        status: onboardingStatusValue,
        applicable: v.literal(true),
        organizationId: v.string(),
      }),
      v.object({ applicable: v.literal(false) }),
    ),
  }),
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    return await resolveMyOnboardingStatus(ctx, getUserId(user));
  },
});

export const getMyCrewOnboarding = query({
  args: {},
  returns: v.union(crewOnboardingReturn, v.null()),
  handler: async (ctx): Promise<Infer<typeof crewOnboardingReturn> | null> => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);

    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(50);
    let hasArbor = false;
    for (const membership of memberships) {
      if (!membership.active) continue;
      const type = await resolveOrgType(ctx, membership.organizationId);
      if (type === "arbor_internal") {
        hasArbor = true;
        break;
      }
    }
    if (!hasArbor) return null;

    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();

    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    let avatarUrl: string | undefined;
    if (profile?.avatarStorageId) {
      avatarUrl = (await ctx.storage.getUrl(profile.avatarStorageId)) ?? undefined;
    }
    if (!avatarUrl) {
      avatarUrl = (user as { image?: string | null }).image ?? undefined;
    }

    const profilePayload = {
      name: user.name ?? user.email ?? "User",
      email: user.email ?? "",
      avatarUrl,
      phone: profile?.phone,
      calendarInviteEmail: profile?.calendarInviteEmail,
      showOnPublicCrewPage: profile?.showOnPublicCrewPage ?? false,
      publicCrewDescription: profile?.publicCrewDescription,
      username: profile?.username,
      pronouns: profile?.pronouns,
      gradYear: profile?.gradYear,
      stanfordPosition: profile?.stanfordPosition,
    };

    const payrollMethod = normalizePayrollMethod(profile?.payrollMethod);

    // Queries cannot insert; surface a synthetic not_started if missing.
    if (!row) {
      return {
        status: "not_started" as const,
        incompleteStepCount:
          payrollMethod === "external"
            ? EXTERNAL_NOT_STARTED_STEP_COUNT
            : STANFORD_NOT_STARTED_STEP_COUNT,
        payrollMethod,
        links: ONBOARDING_LINKS,
        fwsJobInfo: FWS_JOB_INFO,
        profile: profilePayload,
      };
    }

    return serializeCrewOnboarding(row, profilePayload, payrollMethod);
  },
});

export const ensureMyCrewOnboarding = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(50);
    for (const membership of memberships) {
      if (!membership.active) continue;
      const type = await resolveOrgType(ctx, membership.organizationId);
      if (type === "arbor_internal") {
        await ensureCrewOnboarding(ctx, userId);
        return null;
      }
    }
    return null;
  },
});

export const saveCrewProfileStep = mutation({
  args: {
    name: v.string(),
    phone: v.string(),
    calendarInviteEmail: v.optional(v.string()),
    showOnPublicCrewPage: v.boolean(),
    publicCrewDescription: v.optional(v.string()),
    username: v.optional(v.string()),
    pronouns: v.optional(v.string()),
    gradYear: v.optional(v.number()),
    stanfordPosition: v.optional(stanfordPositionValue),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    return await withReportableErrors("onboarding.saveCrewProfileStep", async () => {
    const usernameProvided = Object.prototype.hasOwnProperty.call(args, "username");
    const username = usernameProvided ? normalizeUsername(args.username) : undefined;
    if (username) {
      await assertUsernameAvailable(ctx, username, userId);
    }
    await ensureCrewOnboarding(ctx, userId);
    const now = Date.now();
    const name = args.name.trim();
    if (!name) appError("ONBOARDING_NAME_REQUIRED", "Name is required.");
    const phone = args.phone.trim();
    if (!phone) appError("ONBOARDING_PHONE_REQUIRED", "Phone number is required.");
    const calendarInviteEmail = args.calendarInviteEmail?.trim().toLowerCase() || undefined;
    if (calendarInviteEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(calendarInviteEmail)) {
      appError("ONBOARDING_CALENDAR_EMAIL_INVALID", "Enter a valid calendar invite email.");
    }
    const pronouns = args.pronouns?.trim() || undefined;
    const gradYear =
      args.gradYear !== undefined && Number.isFinite(args.gradYear)
        ? Math.floor(args.gradYear)
        : undefined;
    if (gradYear !== undefined && (gradYear < 1950 || gradYear > 2100)) {
      appError("ONBOARDING_GRAD_YEAR_INVALID", "Enter a valid graduation year.");
    }

    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    // Student type is required; accept the input or an already-saved position
    // (so re-saving the step doesn't demand re-selecting it).
    const stanfordPosition = args.stanfordPosition ?? profile?.stanfordPosition;
    if (!stanfordPosition) {
      appError("ONBOARDING_STUDENT_TYPE_REQUIRED", "Select your student type.");
    }

    if (user.email) {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: user.email }],
          update: { name, updatedAt: now },
        },
      });
    }

    if (profile) {
      await ctx.db.patch(profile._id, {
        phone,
        calendarInviteEmail,
        showOnPublicCrewPage: args.showOnPublicCrewPage,
        publicCrewDescription: args.publicCrewDescription?.trim() || undefined,
        ...(usernameProvided ? { username } : {}),
        pronouns: pronouns ?? profile.pronouns,
        gradYear: gradYear ?? profile.gradYear,
        stanfordPosition,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userAdminProfiles", {
        userId,
        status: "active",
        verticals: [],
        disciplines: [],
        phone,
        calendarInviteEmail,
        showOnPublicCrewPage: args.showOnPublicCrewPage,
        publicCrewDescription: args.publicCrewDescription?.trim() || undefined,
        ...(usernameProvided ? { username } : {}),
        pronouns,
        gradYear,
        stanfordPosition,
        createdAt: now,
        updatedAt: now,
      });
    }

    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (row && row.status !== "completed" && row.status !== "waived") {
      await ctx.db.patch(row._id, {
        profileCompletedAt: now,
        status: "in_progress",
        updatedAt: now,
      });
    }
    return null;
    });
  },
});

export const saveCrewOnboardingStep = mutation({
  args: {
    whatsappAcknowledged: v.optional(v.boolean()),
    instagramAcknowledged: v.optional(v.boolean()),
    hasFederalWorkStudy: v.optional(v.union(v.boolean(), v.null())),
    fwsAcknowledged: v.optional(v.boolean()),
    narcanCompleted: v.optional(v.boolean()),
    soberMonitorCompleted: v.optional(v.boolean()),
    emergencySopsAcknowledged: v.optional(v.boolean()),
    crewExpectationsAcknowledged: v.optional(v.boolean()),
    liftingCompleted: v.optional(v.boolean()),
    hasValidDriversLicense: v.optional(v.boolean()),
    cartTrainingCompleted: v.optional(v.boolean()),
    studentId: v.optional(v.string()),
    employmentStartDate: v.optional(v.number()),
    hasOtherCampusEmployment: v.optional(v.boolean()),
    otherCampusEmploymentHours: v.optional(v.number()),
    i9Acknowledged: v.optional(v.boolean()),
    timecardAcknowledged: v.optional(v.boolean()),
    contractorPayAcknowledged: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    return await withReportableErrors("onboarding.saveCrewOnboardingStep", async () => {
    await ensureCrewOnboarding(ctx, userId);
    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) appError("ONBOARDING_RECORD_MISSING", "Onboarding record missing.");
    if (row.status === "completed" || row.status === "waived") return null;

    const now = Date.now();
    const patch: Partial<CrewOnboardingDoc> = {
      status: "in_progress",
      updatedAt: now,
    };

    if (args.whatsappAcknowledged) patch.whatsappAcknowledgedAt = now;
    if (args.instagramAcknowledged) patch.instagramAcknowledgedAt = now;
    if (args.hasFederalWorkStudy !== undefined) {
      patch.hasFederalWorkStudy = args.hasFederalWorkStudy;
    }
    if (args.fwsAcknowledged) patch.fwsAcknowledgedAt = now;
    if (args.narcanCompleted) patch.narcanCompletedAt = now;
    if (args.soberMonitorCompleted) patch.soberMonitorCompletedAt = now;
    if (args.emergencySopsAcknowledged) patch.emergencySopsAcknowledgedAt = now;
    if (args.crewExpectationsAcknowledged) patch.crewExpectationsAcknowledgedAt = now;
    if (args.liftingCompleted) patch.liftingCompletedAt = now;
    if (args.hasValidDriversLicense !== undefined) {
      patch.hasValidDriversLicense = args.hasValidDriversLicense;
      if (!args.hasValidDriversLicense) {
        patch.cartTrainingCompletedAt = undefined;
      }
    }
    if (args.cartTrainingCompleted) patch.cartTrainingCompletedAt = now;
    if (args.studentId !== undefined) {
      const studentId = args.studentId.trim();
      if (studentId && !/^\d{8}$/.test(studentId)) {
        appError("ONBOARDING_STUDENT_ID_INVALID", "Enter an 8-digit student ID.");
      }
      patch.studentId = studentId || undefined;
    }
    if (args.employmentStartDate !== undefined) {
      if (!Number.isFinite(args.employmentStartDate)) {
        appError("ONBOARDING_START_DATE_INVALID", "Enter a valid start date.");
      }
      patch.employmentStartDate = args.employmentStartDate;
    }
    if (args.otherCampusEmploymentHours !== undefined) {
      if (args.otherCampusEmploymentHours <= 0) {
        appError("ONBOARDING_WEEKLY_HOURS_INVALID", "Enter valid weekly hours.");
      }
      patch.otherCampusEmploymentHours = args.otherCampusEmploymentHours;
    }
    if (args.hasOtherCampusEmployment !== undefined) {
      patch.hasOtherCampusEmployment = args.hasOtherCampusEmployment;
      if (!args.hasOtherCampusEmployment) patch.otherCampusEmploymentHours = undefined;
    }
    if (args.i9Acknowledged) patch.i9AcknowledgedAt = now;
    if (args.timecardAcknowledged) patch.timecardAcknowledgedAt = now;
    if (args.contractorPayAcknowledged) patch.contractorPayAcknowledgedAt = now;

    await ctx.db.patch(row._id, patch);
    return null;
    });
  },
});

export const completeCrewOnboarding = mutation({
  args: {
    signatureLegalName: v.string(),
    signatureUserAgent: v.optional(v.string()),
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    return await withReportableErrors("onboarding.completeCrewOnboarding", async () => {
    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) appError("ONBOARDING_RECORD_MISSING", "Onboarding record missing.");
    if (row.status === "completed" || row.status === "waived") {
      return { ok: true };
    }

    const now = Date.now();
    const signatureLegalName = args.signatureLegalName.trim();
    if (signatureLegalName.length < 2) {
      appError("ONBOARDING_SIGNATURE_NAME_REQUIRED", "Enter your full legal name to sign.");
    }

    const next: CrewOnboardingDoc = {
      ...row,
      agreedToOnboardingDocAt: now,
      signatureLegalName,
      signatureUserAgent: args.signatureUserAgent?.trim() || undefined,
    };

    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const payrollMethod = normalizePayrollMethod(profile?.payrollMethod);
    // Guards in-progress profiles created before student type was required.
    if (!profile?.stanfordPosition) {
      appError(
        "ONBOARDING_STUDENT_TYPE_REQUIRED_BEFORE_SIGNING",
        "Select your student type before signing.",
      );
    }
    if (!crewRequiredStepsComplete(next, payrollMethod)) {
      appError(
        "ONBOARDING_STEPS_INCOMPLETE",
        "Please complete all required onboarding steps before signing.",
      );
    }

    await ctx.db.patch(row._id, {
      agreedToOnboardingDocAt: now,
      signatureLegalName,
      signatureUserAgent: args.signatureUserAgent?.trim() || undefined,
      status: "completed",
      completedAt: now,
      updatedAt: now,
    });

    await scheduleOnboardingCompletedEmails(ctx, {
      userId,
      name: user.name ?? user.email ?? "Crew member",
      email: user.email ?? "",
      payrollMethod,
      stanfordPosition: profile?.stanfordPosition,
      hasFederalWorkStudy: row.hasFederalWorkStudy,
      hasValidDriversLicense: row.hasValidDriversLicense,
      signatureLegalName,
      studentId: row.studentId,
      employmentStartDate: row.employmentStartDate,
      hasOtherCampusEmployment: row.hasOtherCampusEmployment,
      otherCampusEmploymentHours: row.otherCampusEmploymentHours,
      i9Acknowledged: Boolean(row.i9AcknowledgedAt),
    });

    return { ok: true };
    });
  },
});

export const waiveCrewOnboarding = mutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const adminId = getUserId(admin);
    const now = Date.now();
    await ensureCrewOnboarding(ctx, args.userId);
    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!row) return null;
    await ctx.db.patch(row._id, {
      status: "waived",
      waivedAt: now,
      waivedByUserId: adminId,
      updatedAt: now,
    });
    return null;
  },
});

/**
 * One row per user, several times the roster. Rows carry ~25 fields, so this
 * also keeps the read (with the admin profiles it's joined to) well under
 * Convex's 16 MiB per-query limit.
 */
const MAX_ONBOARDING_ROWS = 2_000;

/**
 * Every onboarding row, or a thrown error rather than a partial list. A single
 * bounded read: Convex allows one paginated query per function, and this
 * query already pages admin profiles.
 */
async function loadAllUserOnboardingRows(ctx: QueryCtx): Promise<Doc<"userOnboarding">[]> {
  const rows = await ctx.db
    .query("userOnboarding")
    .withIndex("by_status")
    .take(MAX_ONBOARDING_ROWS + 1);
  if (rows.length > MAX_ONBOARDING_ROWS) {
    throw new Error(`userOnboarding exceeded ${MAX_ONBOARDING_ROWS} rows; refusing a partial result.`);
  }
  return rows;
}

export const listCrewOnboardingForAdmin = query({
  args: {},
  returns: v.array(
    v.object({
      userId: v.string(),
      status: onboardingStatusValue,
      incompleteStepCount: v.number(),
      payrollMethod: v.union(v.literal("stanford"), v.literal("external")),
      hasFederalWorkStudy: v.optional(v.union(v.boolean(), v.null())),
      hasValidDriversLicense: v.optional(v.boolean()),
      signatureLegalName: v.optional(v.string()),
      completedAt: v.optional(v.number()),
      profileCompletedAt: v.optional(v.number()),
      whatsappAcknowledgedAt: v.optional(v.number()),
      instagramAcknowledgedAt: v.optional(v.number()),
      fwsAcknowledgedAt: v.optional(v.number()),
      narcanCompletedAt: v.optional(v.number()),
      soberMonitorCompletedAt: v.optional(v.number()),
      emergencySopsAcknowledgedAt: v.optional(v.number()),
      crewExpectationsAcknowledgedAt: v.optional(v.number()),
      liftingCompletedAt: v.optional(v.number()),
      cartTrainingCompletedAt: v.optional(v.number()),
      studentId: v.optional(v.string()),
      employmentStartDate: v.optional(v.number()),
      hasOtherCampusEmployment: v.optional(v.boolean()),
      otherCampusEmploymentHours: v.optional(v.number()),
      i9AcknowledgedAt: v.optional(v.number()),
      timecardAcknowledgedAt: v.optional(v.number()),
      contractorPayAcknowledgedAt: v.optional(v.number()),
      agreedToOnboardingDocAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const rows = await loadAllUserOnboardingRows(ctx);
    const profiles = await loadAllAdminProfiles(ctx);
    const payrollByUserId = new Map(
      profiles.map((profile) => [profile.userId, normalizePayrollMethod(profile.payrollMethod)]),
    );
    return rows.map((row) => {
      const payrollMethod = payrollByUserId.get(row.userId) ?? "stanford";
      return {
      userId: row.userId,
      status: row.status,
      incompleteStepCount: countIncompleteCrewSteps(row, payrollMethod),
      payrollMethod,
      hasFederalWorkStudy: row.hasFederalWorkStudy,
      hasValidDriversLicense: row.hasValidDriversLicense,
      signatureLegalName: row.signatureLegalName,
      completedAt: row.completedAt,
      profileCompletedAt: row.profileCompletedAt,
      whatsappAcknowledgedAt: row.whatsappAcknowledgedAt,
      instagramAcknowledgedAt: row.instagramAcknowledgedAt,
      fwsAcknowledgedAt: row.fwsAcknowledgedAt,
      narcanCompletedAt: row.narcanCompletedAt,
      soberMonitorCompletedAt: row.soberMonitorCompletedAt,
      emergencySopsAcknowledgedAt: row.emergencySopsAcknowledgedAt,
      crewExpectationsAcknowledgedAt: row.crewExpectationsAcknowledgedAt,
      liftingCompletedAt: row.liftingCompletedAt,
      cartTrainingCompletedAt: row.cartTrainingCompletedAt,
      studentId: row.studentId,
      employmentStartDate: row.employmentStartDate,
      hasOtherCampusEmployment: row.hasOtherCampusEmployment,
      otherCampusEmploymentHours: row.otherCampusEmploymentHours,
      i9AcknowledgedAt: row.i9AcknowledgedAt,
      timecardAcknowledgedAt: row.timecardAcknowledgedAt,
      contractorPayAcknowledgedAt: row.contractorPayAcknowledgedAt,
      agreedToOnboardingDocAt: row.agreedToOnboardingDocAt,
    };
    });
  },
});

const bandOnboardingReturn = v.object({
  status: onboardingStatusValue,
  organizationId: v.string(),
  identityCompletedAt: v.optional(v.number()),
  heroCompletedAt: v.optional(v.number()),
  socialsCompletedAt: v.optional(v.number()),
  ratesPayeeCompletedAt: v.optional(v.number()),
  membersCompletedAt: v.optional(v.number()),
  paymentExplainedAt: v.optional(v.number()),
  soloAcknowledgedAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
});

export const getMyBandOnboarding = query({
  args: {},
  returns: v.union(bandOnboardingReturn, v.null()),
  handler: async (ctx) => {
    await requireAuth(ctx);
    const orgContext = await getActiveOrganizationContextOrNull(ctx);
    if (!orgContext || !isArtistOrganizationType(orgContext.organizationType)) {
      return null;
    }
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", orgContext.organizationId))
      .unique();
    if (!row) {
      return {
        status: "not_started" as const,
        organizationId: orgContext.organizationId,
      };
    }
    return {
      status: row.status,
      organizationId: row.organizationId,
      identityCompletedAt: row.identityCompletedAt,
      heroCompletedAt: row.heroCompletedAt,
      socialsCompletedAt: row.socialsCompletedAt,
      ratesPayeeCompletedAt: row.ratesPayeeCompletedAt,
      membersCompletedAt: row.membersCompletedAt,
      paymentExplainedAt: row.paymentExplainedAt,
      soloAcknowledgedAt: row.soloAcknowledgedAt,
      completedAt: row.completedAt,
    };
  },
});

export const getBandOnboardingTarget = query({
  args: { organizationId: v.optional(v.string()) },
  returns: v.object({
    activeOrganizationId: v.union(v.string(), v.null()),
    targetOrganizationId: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const active = await getActiveOrganizationContextOrNull(ctx);
    const activeOrganizationId = active?.organizationId ?? null;
    const activeIsArtist = Boolean(active && isArtistOrganizationType(active.organizationType));

    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", getUserId(user)))
      .take(100);
    const artistOrgs: Array<{ organizationId: string; pending: boolean }> = [];
    for (const membership of memberships) {
      if (!membership.active) continue;
      if (!isArtistOrganizationType(await resolveOrgType(ctx, membership.organizationId))) {
        continue;
      }
      const row = await ctx.db
        .query("organizationOnboarding")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", membership.organizationId))
        .unique();
      artistOrgs.push({
        organizationId: membership.organizationId,
        pending: row?.status !== "completed" && row?.status !== "waived",
      });
    }

    const requested = args.organizationId
      ? artistOrgs.find((org) => org.organizationId === args.organizationId)
      : undefined;
    const targetOrganizationId =
      requested?.organizationId ??
      (activeIsArtist ? activeOrganizationId : null) ??
      artistOrgs.find((org) => org.pending)?.organizationId ??
      null;
    return { activeOrganizationId, targetOrganizationId };
  },
});

export const saveBandOnboardingStep = mutation({
  args: {
    identityCompleted: v.optional(v.boolean()),
    heroCompleted: v.optional(v.boolean()),
    socialsCompleted: v.optional(v.boolean()),
    ratesPayeeCompleted: v.optional(v.boolean()),
    membersCompleted: v.optional(v.boolean()),
    paymentExplained: v.optional(v.boolean()),
    soloAcknowledged: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const orgContext = await getActiveOrganizationContextOrNull(ctx);
    if (!orgContext || !isArtistOrganizationType(orgContext.organizationType)) {
      throw new Error("Artist organization context required.");
    }
    return await withReportableErrors("onboarding.saveBandOnboardingStep", async () => {
    await ensureOrganizationOnboarding(ctx, orgContext.organizationId);
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", orgContext.organizationId))
      .unique();
    if (!row) appError("ONBOARDING_ARTIST_RECORD_MISSING", "Artist onboarding record missing.");
    if (row.status === "completed" || row.status === "waived") return null;

    const now = Date.now();
    const patch: Partial<Doc<"organizationOnboarding">> = {
      status: "in_progress",
      updatedAt: now,
    };
    if (args.identityCompleted) patch.identityCompletedAt = now;
    if (args.heroCompleted) patch.heroCompletedAt = now;
    if (args.socialsCompleted) patch.socialsCompletedAt = now;
    if (args.ratesPayeeCompleted) patch.ratesPayeeCompletedAt = now;
    if (args.membersCompleted) patch.membersCompletedAt = now;
    if (args.paymentExplained) patch.paymentExplainedAt = now;
    if (args.soloAcknowledged) {
      patch.soloAcknowledgedAt = now;
      patch.membersCompletedAt = now;
    }

    await ctx.db.patch(row._id, patch);
    return null;
    });
  },
});

export const completeBandOnboarding = mutation({
  args: {},
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx) => {
    await requireAuth(ctx);
    const orgContext = await getActiveOrganizationContextOrNull(ctx);
    if (!orgContext || !isArtistOrganizationType(orgContext.organizationType)) {
      throw new Error("Artist organization context required.");
    }
    return await withReportableErrors("onboarding.completeBandOnboarding", async () => {
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", orgContext.organizationId))
      .unique();
    if (!row) appError("ONBOARDING_ARTIST_RECORD_MISSING", "Artist onboarding record missing.");
    if (row.status === "completed" || row.status === "waived") return { ok: true };

    const membersDone = Boolean(row.membersCompletedAt || row.soloAcknowledgedAt);
    if (
      !row.identityCompletedAt ||
      !row.paymentExplainedAt ||
      !row.ratesPayeeCompletedAt ||
      !membersDone
    ) {
      appError(
        "ONBOARDING_ARTIST_STEPS_INCOMPLETE",
        "Complete identity, rates/payee, members, and payment explanation steps first.",
      );
    }

    const now = Date.now();
    await ctx.db.patch(row._id, {
      status: "completed",
      completedAt: now,
      updatedAt: now,
    });
    await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
      organizationId: orgContext.organizationId,
    });
    return { ok: true };
    });
  },
});

export const waiveBandOnboarding = mutation({
  args: { organizationId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const adminId = getUserId(admin);
    const now = Date.now();
    await ensureOrganizationOnboarding(ctx, args.organizationId);
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!row) return null;
    await ctx.db.patch(row._id, {
      status: "waived",
      waivedAt: now,
      waivedByUserId: adminId,
      updatedAt: now,
    });
    await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
      organizationId: args.organizationId,
    });
    return null;
  },
});

/** Crew onboarding reminders — scheduled from `weeklyJobs.run`. */
export const remindIncomplete = internalMutation({
  args: {},
  returns: v.object({ enqueuedCount: v.number() }),
  handler: async (ctx) => {
    const now = Date.now();
    const incomplete = await ctx.db
      .query("userOnboarding")
      .withIndex("by_status", (q) => q.eq("status", "not_started"))
      .take(500);
    const inProgress = await ctx.db
      .query("userOnboarding")
      .withIndex("by_status", (q) => q.eq("status", "in_progress"))
      .take(500);

    const candidates = [...incomplete, ...inProgress];
    let enqueuedCount = 0;
    const allUsersResult = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "user",
      paginationOpts: { cursor: null, numItems: 2000 },
    });
    const allUsers = (allUsersResult?.page ?? []) as AuthUser[];
    const userById = new Map(allUsers.map((u) => [getUserId(u), u]));

    for (const row of candidates) {
      if (row.lastReminderSentAt && now - row.lastReminderSentAt < REMINDER_COOLDOWN_MS) {
        continue;
      }
      const authUser = userById.get(row.userId);
      const email = authUser?.email?.trim().toLowerCase();
      if (!email) continue;

      const dayKey = new Date(now).toISOString().slice(0, 10);
      const payrollMethod = await getPayrollMethodForUser(ctx, row.userId);
      await enqueueEmail(ctx, {
        template: "onboarding_reminder",
        to: email,
        subject: subjectForTemplate("onboarding_reminder", "Arbor Live"),
        idempotencyKey: `onboarding_reminder:${row.userId}:${dayKey}`,
        payload: {
          recipientName: authUser?.name ?? undefined,
          onboardingUrl: `${SITE_URL}/onboarding`,
          incompleteStepCount: countIncompleteCrewSteps(row, payrollMethod),
        },
      });
      await ctx.db.patch(row._id, { lastReminderSentAt: now, updatedAt: now });
      enqueuedCount += 1;
    }

    return { enqueuedCount };
  },
});
