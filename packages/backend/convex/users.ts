import { hashPassword } from "better-auth/crypto";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import { internalMutation, mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  assertAdminMayPreviewOrganization,
  findAuthOrganizationById,
  findAuthUserById,
  findAuthUsersByIds,
  getActiveOrganizationContextOrNull,
  getCurrentUserOrNull,
  getUserId,
  isAdmin,
  isStaffAdmin,
  isPortalAdmin,
  requireAdmin,
  requireAdminOrOperations,
  requireArborInternalContext,
  requireAuth,
  requireBandContext,
  type AuthUser,
} from "./lib/auth";
import { appError, reportedAppError, withReportableErrors } from "./lib/errors";
import {
  resolveGlobalRoleFromActiveMemberships,
  resolveGlobalRoleForExistingUser,
  resolveGlobalRoleForOrganization,
} from "./lib/globalRole";
import {
  markInvitationAccepted,
  markInvitationCancelled,
  scheduleUserInviteEmail,
  notionChecklistFlags,
  syncInviteNotionChecklist,
  updatePendingInviteDetails,
} from "./email/invitations";
import {
  assertUniqueBandPublicSlug,
  resolveBandPublicSlug,
} from "./lib/publicSlug";
import { isBandPayeeComplete } from "./lib/bandPayments";
import {
  bandOnboardingIncompleteSteps,
  bandOnboardingProgress,
  type BandOnboardingIncompleteStep,
} from "./lib/bandOnboardingSteps";
import {
  stampBandMembersIfPresent,
  stampBandRatesPayeeIfComplete,
} from "./lib/bandOnboardingStamps";
import { normalizeOptionalAssetReference } from "./lib/inventoryUpload";
import { marketingDesignLinkValue, normalizeMarketingLinks } from "./lib/marketingLinks";
import { buildArtistLinks } from "./lib/publicArtistProfile";
import {
  artistOrganizationTypeValue,
  isArtistOrganizationType,
  type ArtistOrganizationType,
} from "./lib/organizationType";
import {
  collectKeysFromOrganizationProfile,
  releaseReplacedR2Reference,
  releaseR2KeysIfUnreferenced,
} from "./lib/r2Lifecycle";
import {
  assertDisciplinesMatchVerticals,
  hasCrewSpecialty,
  resolveProfileMembership,
  userDisciplineValue,
  userVerticalValue,
  type UserDiscipline,
  type UserVertical,
} from "./lib/userVerticals";
import {
  participationForInviteKind,
  resolveParticipationFlags,
  userInviteKindValue,
  type UserInviteKind,
  type UserParticipationFlags,
} from "./lib/userParticipation";
import {
  emailOptOutsForInviteKind,
  isConfigurableEmailTemplate,
  resolveDisabledEmailTemplates,
} from "./lib/emailPreferences";
import { listUserEmailPreferences } from "./lib/emailPreferenceViewer";
import {
  isAlumniStatus,
  resolveUserStatus,
  userStatusValue,
  type UserStatus,
} from "./lib/userStatus";
import { ensureOnboardingForOrgMembership, ensureOrganizationOnboarding, resolveMyOnboardingStatus } from "./onboarding";
import {
  applyPayrollMethodToProfile,
  loadInvoiceCrewRateSettings,
  loadAllCompensationRates,
  normalizeCompensationRateMode,
  normalizePayrollMethod,
  resolveUserCompensationHourlyRateUsd,
  upsertUserCompensationRate,
  type PayrollMethod,
  type UserCompensationRateMode,
} from "./lib/crewCompensation";
import {
  buildUserProfileImageByUserId,
  loadAdminProfilesByUserIds,
} from "./lib/userProfileImage";
import {
  loadOrgMembershipsByUserIds,
  loadOrgMembershipsForOrganization,
} from "./lib/orgMembership";
import { assertUsernameAvailable, normalizeUsername } from "./lib/username";
import { clearUserBan, setAuthUserBanState } from "./lib/userAccess";
import { loadAllAdminProfiles } from "./lib/userProfiles";
import { fetchAllBetterAuthRows } from "./lib/betterAuthRows";
import type { StanfordPosition } from "./lib/stanfordPosition";
import { deleteActBlocks, syncNeedBlocks } from "./lib/runOfShow";
import { returnActTimesToPosition } from "./lib/actPositions";
import { scheduleBandTimeEmails } from "./email/bandScheduleEmails";
import { uniqueBandMemberNames } from "./lib/bandMembers";

const invitationStatusValue = v.union(
  v.literal("pending"),
  v.literal("accepted"),
  v.literal("expired"),
  v.literal("cancelled"),
);
const externalOrgRoleValue = v.union(v.literal("org_admin"), v.literal("org_member"));
const userCompensationRateModeValue = v.union(
  v.literal("normal"),
  v.literal("lead"),
  v.literal("custom"),
);
const payrollMethodValue = v.union(v.literal("stanford"), v.literal("external"));

type OrganizationRow = {
  id?: string;
  _id?: string;
  name?: string;
  slug?: string;
  createdAt?: number;
};

type MembershipRow = {
  id?: string;
  _id?: string;
  userId?: string;
  organizationId?: string;
  role?: string;
  createdAt?: number;
};

type InvitationRow = {
  id?: string;
  _id?: string;
  organizationId?: string;
  email?: string;
  role?: string | null;
  status?: string;
  expiresAt?: number;
  createdAt?: number;
  inviterId?: string;
};

export function getAuthRecordId(row: { id?: string; _id?: string } | null | undefined) {
  return getRecordId(row);
}

function getRecordId(row: { id?: string; _id?: string } | null | undefined) {
  return row?.id ?? row?._id ?? "";
}

function normalizeStringList(values: string[] | undefined) {
  return values?.map((value) => value.trim()).filter(Boolean);
}

const bandListingProfilePatchArgs = {
  oneLiner: v.optional(v.string()),
  genres: v.optional(v.array(v.string())),
  demoURL: v.optional(v.string()),
  bandMembers: v.optional(v.array(v.string())),
  mainContactName: v.optional(v.string()),
  mainContactEmail: v.optional(v.string()),
  mainContactPhone: v.optional(v.string()),
  artistLinks: v.optional(v.array(marketingDesignLinkValue)),
  organizationType: v.optional(artistOrganizationTypeValue),
};

function patchBandListingProfileFields(
  existing: {
    oneLiner?: string;
    genres?: string[];
    demoURL?: string;
    bandMembers?: string[];
    mainContactName?: string;
    mainContactEmail?: string;
    mainContactPhone?: string;
    artistLinks?: Array<{ label: string; url: string; icon?: string }>;
  },
  args: {
    oneLiner?: string;
    genres?: string[];
    demoURL?: string;
    bandMembers?: string[];
    mainContactName?: string;
    mainContactEmail?: string;
    mainContactPhone?: string;
    artistLinks?: Array<{ label: string; url: string; icon?: string }>;
  },
) {
  return {
    oneLiner:
      args.oneLiner !== undefined ? args.oneLiner.trim() || undefined : existing.oneLiner,
    artistLinks:
      args.artistLinks !== undefined
        ? normalizeMarketingLinks(args.artistLinks)
        : existing.artistLinks,
    genres: args.genres !== undefined ? normalizeStringList(args.genres) : existing.genres,
    demoURL: args.demoURL !== undefined ? args.demoURL.trim() || undefined : existing.demoURL,
    bandMembers:
      args.bandMembers !== undefined
        ? uniqueBandMemberNames(args.bandMembers)
        : existing.bandMembers,
    mainContactName:
      args.mainContactName !== undefined
        ? args.mainContactName.trim() || undefined
        : existing.mainContactName,
    mainContactEmail:
      args.mainContactEmail !== undefined
        ? args.mainContactEmail.trim().toLowerCase() || undefined
        : existing.mainContactEmail,
    mainContactPhone:
      args.mainContactPhone !== undefined
        ? args.mainContactPhone.trim() || undefined
        : existing.mainContactPhone,
  };
}

function serializeBandListingProfileFields(profile: {
  oneLiner?: string;
  genres?: string[];
  demoURL?: string;
  bandMembers?: string[];
  mainContactName?: string;
  mainContactEmail?: string;
  mainContactPhone?: string;
} | null | undefined) {
  return {
    oneLiner: profile?.oneLiner ?? "",
    genres: profile?.genres ?? [],
    demoURL: profile?.demoURL ?? "",
    bandMembers: profile?.bandMembers ?? [],
    mainContactName: profile?.mainContactName ?? "",
    mainContactEmail: profile?.mainContactEmail ?? "",
    mainContactPhone: profile?.mainContactPhone ?? "",
  };
}

function toSlug(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function getAllAuthUsers(ctx: QueryCtx | MutationCtx) {
  return await fetchAllBetterAuthRows<AuthUser>(ctx, "user", 500);
}

async function getAllOrganizations(ctx: QueryCtx | MutationCtx) {
  return await fetchAllBetterAuthRows<OrganizationRow>(ctx, "organization", 500);
}

async function getAllInvitations(ctx: QueryCtx | MutationCtx) {
  return await fetchAllBetterAuthRows<InvitationRow>(ctx, "invitation", 500);
}

const MAX_PENDING_INVITES = 5_000;

/**
 * Every `pendingUserInvites` row, newest first through the `by_createdAt`
 * index, or a loud failure. A fixed `.take(2000)` silently dropped older rows
 * (taking their teams/verticals metadata with them) once the table outgrew the
 * cap; past `MAX_PENDING_INVITES` we throw instead of returning a partial list
 * as complete. Bounded `take`, not a cursor loop — a query/mutation may only
 * run one paginated query.
 */
async function getAllPendingInvites(ctx: QueryCtx | MutationCtx) {
  const rows = await ctx.db
    .query("pendingUserInvites")
    .withIndex("by_createdAt")
    .order("desc")
    .take(MAX_PENDING_INVITES + 1);
  if (rows.length > MAX_PENDING_INVITES) {
    throw new Error(
      `pendingUserInvites exceeded ${MAX_PENDING_INVITES} rows; refusing to return a partial list.`,
    );
  }
  return rows;
}

const MAX_INVITE_NOTION_CHECKLISTS = 5_000;

/** Every checklist row or a loud failure, same contract as `getAllPendingInvites`. */
async function getAllInviteNotionChecklists(ctx: QueryCtx | MutationCtx) {
  const rows = await ctx.db
    .query("inviteNotionChecklists")
    .take(MAX_INVITE_NOTION_CHECKLISTS + 1);
  if (rows.length > MAX_INVITE_NOTION_CHECKLISTS) {
    throw new Error(
      `inviteNotionChecklists exceeded ${MAX_INVITE_NOTION_CHECKLISTS} rows; refusing to return a partial list.`,
    );
  }
  return rows;
}

const ORG_CHILD_PAGE = 500;
/**
 * Shared across every child table in one organization delete. Convex
 * mutations can write at most 16,000 documents; 5,000 stays under that.
 * Past it, throw so the transaction rolls back instead of orphaning rows.
 */
const ORG_CHILD_MAX = 5000;

async function deleteEveryOrgChild<T extends { _id: Id<TableNames> }>(
  budget: { total: number },
  fetchPage: () => Promise<T[]>,
  remove: (id: T["_id"]) => Promise<void>,
) {
  for (;;) {
    const rows = await fetchPage();
    for (const row of rows) {
      await remove(row._id);
    }
    budget.total += rows.length;
    if (budget.total > ORG_CHILD_MAX) {
      throw new Error(
        `Organization delete exceeded ${ORG_CHILD_MAX} related rows (got ${budget.total}); aborting before removing the profile.`,
      );
    }
    if (rows.length < ORG_CHILD_PAGE) return;
  }
}

async function getOrganizationById(ctx: QueryCtx | MutationCtx, organizationId: string) {
  return await findAuthOrganizationById(ctx, organizationId);
}

async function findOrganizationByName(ctx: QueryCtx | MutationCtx, name: string) {
  return (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "organization",
    where: [{ field: "slug", value: toSlug(name) }],
  })) as OrganizationRow | null;
}

const ORG_PROFILE_TYPES = ["arbor_internal", "band", "dj", "singer_songwriter", "other"] as const;
const ORG_NAME_SCAN_LIMIT = 2000;

export type ArtistNameCheck =
  | { status: "available" }
  | { status: "taken"; message: string }
  | { status: "unusable"; message: string };

/**
 * Whether `name` can start a new artist org. Org slugs are fixed at creation
 * while renames only change `displayName`, so a name is taken when it matches
 * an org's slug or any profile's current display name, compared the way slugs
 * are. A slug match is always refused because `resolveOrCreateOrganization`
 * would reuse that org.
 */
export async function checkArtistName(
  ctx: QueryCtx | MutationCtx,
  rawName: string,
): Promise<ArtistNameCheck> {
  const name = rawName.trim();
  const slug = toSlug(name);
  if (!slug) {
    return {
      status: "unusable",
      message: "Add at least one English letter or number to the artist name.",
    };
  }

  let currentName: string | undefined;
  const slugOrg = await findOrganizationByName(ctx, name);
  if (slugOrg) {
    const orgId = getRecordId(slugOrg);
    const profile = orgId
      ? await ctx.db
          .query("organizationProfiles")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", orgId))
          .unique()
      : null;
    currentName = profile?.displayName?.trim() || slugOrg.name || name;
  } else {
    for (const type of ORG_PROFILE_TYPES) {
      const profiles = await ctx.db
        .query("organizationProfiles")
        .withIndex("by_organizationType", (q) => q.eq("organizationType", type))
        .take(ORG_NAME_SCAN_LIMIT);
      const match = profiles.find((profile) => profile.displayName && toSlug(profile.displayName) === slug);
      if (match) {
        currentName = match.displayName?.trim();
        break;
      }
    }
  }
  if (currentName === undefined) return { status: "available" };

  const renamed = toSlug(currentName) !== slug;
  return {
    status: "taken",
    message: renamed
      ? `An artist named ${name} already exists (now called ${currentName}). Change the artist name to approve this application.`
      : `An artist named ${currentName} already exists. Change the artist name to approve this application.`,
  };
}

export async function resolveOrCreateOrganization(ctx: MutationCtx, name: string) {
  const slug = toSlug(name);
  const existing = await findOrganizationByName(ctx, name);
  if (existing) return { id: getRecordId(existing), name: existing.name ?? name, slug };
  const now = Date.now();
  const created = (await ctx.runMutation(components.betterAuth.adapter.create, {
    input: {
      model: "organization",
      data: {
        name,
        slug,
        createdAt: now,
      },
    },
  })) as OrganizationRow;
  return { id: getRecordId(created), name, slug };
}

function resolveOrganizationType(
  organization: OrganizationRow | undefined,
  profile?: {
    organizationType: "arbor_internal" | "band" | "dj" | "singer_songwriter" | "other";
  } | null,
): "arbor_internal" | "band" | "dj" | "singer_songwriter" | "other" {
  if (isArborOrganization(organization)) return "arbor_internal";
  return profile?.organizationType ?? "band";
}

export async function ensureUserProfileDefaults(
  ctx: MutationCtx,
  userId: string,
  {
    title,
    phone,
    status,
    verticals = [],
    disciplines = [],
    showOnPublicCrewPage,
    publicCrewDescription,
    requiresOnboarding,
    includeInTimecards,
    assignableAsCrew,
    cartEligible,
    emailOptOuts,
    payrollMethod,
    defaultOrganizationId,
    gradYear,
    stanfordPosition,
  }: {
    title?: string;
    phone?: string;
    status?: UserStatus;
    verticals?: UserVertical[];
    disciplines?: UserDiscipline[];
    showOnPublicCrewPage?: boolean;
    publicCrewDescription?: string;
    requiresOnboarding?: boolean;
    includeInTimecards?: boolean;
    assignableAsCrew?: boolean;
    cartEligible?: boolean;
    emailOptOuts?: string[];
    payrollMethod?: PayrollMethod;
    defaultOrganizationId?: string;
    gradYear?: number;
    stanfordPosition?: StanfordPosition;
  },
) {
  const now = Date.now();
  const existing = await ctx.db
    .query("userAdminProfiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  const normalizedDescription = publicCrewDescription?.trim() || undefined;
  if (existing) {
    await ctx.db.patch(existing._id, {
      title: title ?? existing.title,
      phone: phone ?? existing.phone,
      status: status ?? existing.status,
      verticals,
      disciplines,
      showOnPublicCrewPage:
        showOnPublicCrewPage !== undefined ? showOnPublicCrewPage : existing.showOnPublicCrewPage,
      publicCrewDescription:
        publicCrewDescription !== undefined ? normalizedDescription : existing.publicCrewDescription,
      requiresOnboarding:
        requiresOnboarding !== undefined ? requiresOnboarding : existing.requiresOnboarding,
      includeInTimecards:
        includeInTimecards !== undefined ? includeInTimecards : existing.includeInTimecards,
      assignableAsCrew:
        assignableAsCrew !== undefined ? assignableAsCrew : existing.assignableAsCrew,
      cartEligible: cartEligible !== undefined ? cartEligible : existing.cartEligible,
      emailOptOuts:
        emailOptOuts !== undefined ? emailOptOuts : existing.emailOptOuts,
      payrollMethod: payrollMethod ?? existing.payrollMethod,
      defaultOrganizationId: defaultOrganizationId ?? existing.defaultOrganizationId,
      gradYear: gradYear ?? existing.gradYear,
      stanfordPosition: stanfordPosition ?? existing.stanfordPosition,
      updatedAt: now,
    });
    return existing._id;
  }
  return await ctx.db.insert("userAdminProfiles", {
    userId,
    title,
    phone,
    status: status ?? "active",
    verticals,
    disciplines,
    showOnPublicCrewPage,
    publicCrewDescription: normalizedDescription,
    requiresOnboarding,
    includeInTimecards,
    assignableAsCrew,
    cartEligible,
    emailOptOuts,
    payrollMethod,
    defaultOrganizationId,
    gradYear,
    stanfordPosition,
    createdAt: now,
    updatedAt: now,
  });
}

async function assertArborCrewInviteCompensation(
  ctx: QueryCtx | MutationCtx,
  organizationId: string,
  args: {
    inviteKind?: UserInviteKind;
    rateMode?: UserCompensationRateMode;
    customHourlyRateUsd?: number;
    payrollMethod?: PayrollMethod;
  },
) {
  const orgProfile = await ctx.db
    .query("organizationProfiles")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  const organizations = await getAllOrganizations(ctx);
  const org = organizations.find((entry) => getRecordId(entry) === organizationId);
  const isArbor =
    orgProfile?.organizationType === "arbor_internal" || isArborOrganization(org);
  if (!isArbor) {
    return { isArbor: false as const };
  }
  const inviteKind = args.inviteKind ?? "crew";
  const participation = participationForInviteKind(inviteKind);
  if (inviteKind === "advisor") {
    return {
      isArbor: true as const,
      inviteKind: "advisor" as const,
      participation,
    };
  }
  if (!args.rateMode) {
    appError("INVITE_RATE_MODE_REQUIRED", "Rate mode is required for Arbor Live crew invites.");
  }
  if (!args.payrollMethod) {
    appError(
      "INVITE_PAYROLL_METHOD_REQUIRED",
      "Payment method is required for Arbor Live crew invites.",
    );
  }
  if (args.rateMode === "custom") {
    if (args.customHourlyRateUsd === undefined || args.customHourlyRateUsd < 0) {
      appError("INVITE_CUSTOM_RATE_REQUIRED", "Custom hourly rate is required.");
    }
  }
  return {
    isArbor: true as const,
    inviteKind: "crew" as const,
    participation,
    rateMode: args.rateMode,
    customHourlyRateUsd: args.customHourlyRateUsd,
    payrollMethod: args.payrollMethod,
  };
}

async function applyCrewCompensationAndPayroll(
  ctx: MutationCtx,
  args: {
    userId: string;
    rateMode: UserCompensationRateMode;
    customHourlyRateUsd?: number;
    payrollMethod: PayrollMethod;
    updatedByUserId?: string;
  },
) {
  await upsertUserCompensationRate(ctx, {
    userId: args.userId,
    rateMode: args.rateMode,
    hourlyRateUsd: args.rateMode === "custom" ? args.customHourlyRateUsd : 0,
    updatedByUserId: args.updatedByUserId,
  });
  await applyPayrollMethodToProfile(ctx, args.userId, args.payrollMethod);
}

function isArborOrganization(org: OrganizationRow | undefined) {
  if (!org) return false;
  const name = (org.name ?? "").trim().toLowerCase();
  const slug = (org.slug ?? "").trim().toLowerCase();
  return name === "arbor live" || slug === "arbor-live";
}

async function normalizeMembershipRole(
  ctx: QueryCtx | MutationCtx,
  organizationId: string,
  role: string | undefined,
) {
  const organizations = await getAllOrganizations(ctx);
  const org = organizations.find((entry) => getRecordId(entry) === organizationId);
  const requested = (role ?? "").trim();
  if (!org) return requested || "org_member";
  if (isArborOrganization(org)) {
    return requested || "member";
  }
  if (requested === "org_admin" || requested === "org_member") {
    return requested;
  }
  if (!requested || requested === "admin") return "org_admin";
  return "org_member";
}

/**
 * Artist-org admin on a membership row. `org_admin` is the role this app
 * writes. `admin` and `owner` are older Better Auth strings still stored on
 * some memberships, including the e2e band creator.
 */
export function isArtistOrgAdminRole(role: string | undefined): boolean {
  return role === "org_admin" || role === "admin" || role === "owner";
}

export async function upsertOrgMembership(
  ctx: MutationCtx,
  args: {
    userId: string;
    organizationId: string;
    role: string;
    active: boolean;
    bandRole?: string;
  },
) {
  const now = Date.now();
  const bandRole = args.bandRole?.trim() || undefined;
  const existing = await ctx.db
    .query("userOrganizationMemberships")
    .withIndex("by_userId_and_organizationId", (q) =>
      q.eq("userId", args.userId).eq("organizationId", args.organizationId),
    )
    .unique();
  const membershipId = existing
    ? existing._id
    : await ctx.db.insert("userOrganizationMemberships", {
        userId: args.userId,
        organizationId: args.organizationId,
        role: args.role,
        bandRole,
        active: args.active,
        createdAt: now,
        updatedAt: now,
      });
  if (existing) {
    await ctx.db.patch(existing._id, {
      role: args.role,
      active: args.active,
      ...(args.bandRole !== undefined ? { bandRole } : {}),
      updatedAt: now,
    });
  }
  if (args.active) await stampBandMembersIfPresent(ctx, args.organizationId);
  return membershipId;
}

/**
 * Re-derive the Better Auth global role from the user's memberships after an
 * admin changes them, so an Arbor admin removed from the Arbor org (or added to
 * it) cannot keep — or miss — portal access. Never promotes a user with no
 * admin-granting membership.
 */
export async function syncGlobalRoleFromMemberships(
  ctx: MutationCtx,
  userId: string,
): Promise<void> {
  const role = await resolveGlobalRoleFromActiveMemberships(ctx, userId);
  const user = await findAuthUserById(ctx, userId);
  if (!user?.email || user.role === role) return;
  await ctx.runMutation(components.betterAuth.adapter.updateOne, {
    input: {
      model: "user",
      where: [{ field: "email", value: user.email.trim().toLowerCase() }],
      update: { role, updatedAt: Date.now() },
    },
  });
}

export const listOrganizationsAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const organizations = await getAllOrganizations(ctx);
    const orgProfiles = await ctx.db.query("organizationProfiles").withIndex("by_organizationType").take(500);
    const profileByOrgId = new Map(orgProfiles.map((row) => [row.organizationId, row]));
    return organizations
      .map((org) => ({
        id: getRecordId(org),
        name: org.name ?? "Unnamed organization",
        slug: org.slug ?? "",
        organizationType: resolveOrganizationType(org, profileByOrgId.get(getRecordId(org))),
        archived: profileByOrgId.get(getRecordId(org))?.status === "archived",
      }))
      .filter((org) => Boolean(org.id) && !org.archived)
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Whether an organization already has an active admin, so a first invite can default to admin. */
export const organizationHasActiveAdminAdmin = query({
  args: { organizationId: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .take(500);
    return memberships.some(
      (membership) => membership.active && isArtistOrgAdminRole(membership.role),
    );
  },
});

/** Every artist org with payee details; Operations books and pays acts, so they read it too. */
export const listBandOrganizationsAdmin = query({
  args: { includeArchived: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    const organizations = await getAllOrganizations(ctx);
    const profiles = await ctx.db.query("organizationProfiles").withIndex("by_organizationType").take(1000);
    const profileByOrgId = new Map(profiles.map((profile) => [profile.organizationId, profile]));
    const bandOrgs = organizations
      .map((organization) => {
        const organizationId = getRecordId(organization);
        const profile = profileByOrgId.get(organizationId);
        const inferredType = resolveOrganizationType(organization, profile);
        return { organization, organizationId, profile, inferredType };
      })
      .filter(
        (row) => isArtistOrganizationType(row.inferredType),
      )
      .filter((row) => args.includeArchived || row.profile?.status !== "archived");

    const onboardingByOrgId = new Map<
      string,
      Doc<"organizationOnboarding">
    >();
    for (const row of bandOrgs) {
      const onboarding = await ctx.db
        .query("organizationOnboarding")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", row.organizationId))
        .unique();
      if (onboarding) onboardingByOrgId.set(row.organizationId, onboarding);
    }

    return bandOrgs
      .map(({ organization, organizationId, profile, inferredType }) => {
        const onboarding = onboardingByOrgId.get(organizationId);
        const onboardingStatus = onboarding?.status ?? null;
        const awaitingOnboarding =
          onboardingStatus !== "completed" && onboardingStatus !== "waived";
        const onboardingIncompleteSteps: BandOnboardingIncompleteStep[] = awaitingOnboarding
          ? bandOnboardingIncompleteSteps(onboarding)
          : [];
        return {
          organizationId,
          name: organization.name ?? "Organization",
          slug: organization.slug ?? "",
          organizationType: inferredType,
          displayName: profile?.displayName ?? organization.name ?? "",
          bio: profile?.bio ?? "",
          status: profile?.status === "archived" ? "archived" : "active",
          performerHourlyRateUsd: profile?.performerHourlyRateUsd ?? 0,
          designatedPayeeUserId: profile?.designatedPayeeUserId ?? "",
          designatedPayeeName: profile?.designatedPayeeName ?? "",
          designatedPayeeEmail: profile?.designatedPayeeEmail ?? "",
          designatedPayeeMailingAddress: profile?.designatedPayeeMailingAddress ?? "",
          designatedPayeePayoutMethod:
            profile?.designatedPayeePayoutMethod === "pickup" ||
            profile?.designatedPayeePayoutMethod === "delivery"
              ? profile.designatedPayeePayoutMethod
              : "",
          publicWebsiteUrl: profile?.publicWebsiteUrl ?? "",
          publicInstagramUrl: profile?.publicInstagramUrl ?? "",
          publicYoutubeUrl: profile?.publicYoutubeUrl ?? "",
          publicSpotifyUrl: profile?.publicSpotifyUrl ?? "",
          artistLinks: profile ? buildArtistLinks(profile) : [],
          publicListing: profile?.publicListing ?? false,
          publicSlug: profile?.publicSlug ?? "",
          publicHeroImageUrl: profile?.publicHeroImageUrl ?? "",
          onboardingStatus,
          awaitingOnboarding,
          onboardingIncompleteSteps,
          onboardingProgress: awaitingOnboarding
            ? bandOnboardingProgress(onboarding)
            : { lastProgressAt: null, stoppedAtLabel: null },
          ...serializeBandListingProfileFields(profile),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Slim band/DJ catalog for invoice artist lines (Arbor staff, not admin-only). */
export const listBandsForInvoiceLines = query({
  args: {},
  returns: v.array(
    v.object({
      organizationId: v.string(),
      name: v.string(),
      performerHourlyRateUsd: v.number(),
      memberCount: v.number(),
    }),
  ),
  handler: async (ctx) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const organizations = await getAllOrganizations(ctx);
    const profiles = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationType")
      .take(1000);
    const profileByOrgId = new Map(profiles.map((profile) => [profile.organizationId, profile]));
    return organizations
      .map((organization) => {
        const organizationId = getRecordId(organization);
        const profile = profileByOrgId.get(organizationId);
        const inferredType = resolveOrganizationType(organization, profile);
        const status = profile?.status === "archived" ? "archived" : "active";
        const memberCount = profile?.bandMembers?.length ?? 0;
        return {
          organizationId,
          name: (profile?.displayName ?? organization.name ?? "Band").trim() || "Band",
          organizationType: inferredType,
          status,
          performerHourlyRateUsd: profile?.performerHourlyRateUsd ?? 0,
          memberCount,
        };
      })
      .filter(
        (organization) =>
          isArtistOrganizationType(organization.organizationType) &&
          organization.status !== "archived",
      )
      .map(({ organizationId, name, performerHourlyRateUsd, memberCount }) => ({
        organizationId,
        name,
        performerHourlyRateUsd,
        memberCount,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

const artistDirectoryPersonValue = v.object({
  userId: v.string(),
  name: v.string(),
  email: v.string(),
  phone: v.string(),
  bandRole: v.string(),
  isOrgAdmin: v.boolean(),
});

const artistDirectoryShowValue = v.object({
  eventId: v.id("events"),
  title: v.string(),
  startAt: v.number(),
});

/** Multi-day shows that started up to this long ago may still be on. */
const ARTIST_DIRECTORY_LOOKBACK_MS = 14 * 24 * 60 * 60 * 1000;
/** Upcoming events scanned for each act's next show. */
const ARTIST_DIRECTORY_MAX_UPCOMING_EVENTS = 300;
/** An act's most recent bookings, searched for its last show. */
const ARTIST_DIRECTORY_RECENT_BOOKINGS = 10;

/**
 * The act's booking contact with the same precedence as event contacts
 * (`lib/eventContacts.ts` `buildBandContacts`): the profile's name and
 * email/phone win, and the default rider's day-of contact fills the gaps.
 */
function resolveArtistBookingContact(
  profile: Pick<Doc<"organizationProfiles">, "mainContactName" | "mainContactEmail" | "mainContactPhone"> | undefined,
  rider: Pick<Doc<"bandRiders">, "contactName" | "contactEmail" | "contactPhone"> | null,
) {
  const profileName = profile?.mainContactName?.trim() ?? "";
  const profileEmail = profile?.mainContactEmail?.trim() ?? "";
  const profilePhone = profile?.mainContactPhone?.trim() ?? "";
  const profileReach = Boolean(profileEmail || profilePhone);
  const name = profileName || rider?.contactName?.trim() || "";
  const email = profileReach ? profileEmail : (rider?.contactEmail?.trim() ?? "");
  const phone = profileReach ? profilePhone : (rider?.contactPhone?.trim() ?? "");
  const source: "profile" | "rider" | "none" =
    profileName || profileReach ? "profile" : name || email || phone ? "rider" : "none";
  return { name, email, phone, source };
}

/**
 * Every active artist with the people to reach: the main contact, portal
 * members (with their profile phone), the payee and listed band members.
 * Listed or not, so staff can match a group chat to an act. Arbor staff only.
 */
export const listArtistDirectory = query({
  args: {},
  returns: v.array(
    v.object({
      organizationId: v.string(),
      name: v.string(),
      organizationType: artistOrganizationTypeValue,
      oneLiner: v.string(),
      genres: v.array(v.string()),
      publicListing: v.boolean(),
      publicSlug: v.string(),
      mainContactName: v.string(),
      mainContactEmail: v.string(),
      mainContactPhone: v.string(),
      /** "rider" when the profile has no booking contact and the default rider's day-of contact stands in. */
      mainContactSource: v.union(v.literal("profile"), v.literal("rider"), v.literal("none")),
      payeeName: v.string(),
      payeeEmail: v.string(),
      members: v.array(artistDirectoryPersonValue),
      bandMembers: v.array(v.string()),
      nextShow: v.union(artistDirectoryShowValue, v.null()),
      lastShow: v.union(artistDirectoryShowValue, v.null()),
    }),
  ),
  handler: async (ctx) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const now = Date.now();
    const organizations = await getAllOrganizations(ctx);
    // One indexed lookup per organization, so no profile is dropped by a page cap.
    const artists = (
      await Promise.all(
        organizations.map(async (organization) => {
          const organizationId = getRecordId(organization);
          const profile = await ctx.db
            .query("organizationProfiles")
            .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
            .unique();
          return {
            organization,
            organizationId,
            profile: profile ?? undefined,
            type: resolveOrganizationType(organization, profile),
          };
        }),
      )
    ).filter((row) => isArtistOrganizationType(row.type) && row.profile?.status !== "archived");

    // A member can sit in several acts; look each person up once.
    const userCache = new Map<string, Promise<{ user: AuthUser | null; phone: string }>>();
    const loadPerson = (userId: string) => {
      let pending = userCache.get(userId);
      if (!pending) {
        pending = (async () => {
          const [user, adminProfile] = await Promise.all([
            findAuthUserById(ctx, userId),
            ctx.db
              .query("userAdminProfiles")
              .withIndex("by_userId", (q) => q.eq("userId", userId))
              .unique(),
          ]);
          return { user, phone: adminProfile?.phone?.trim() ?? "" };
        })();
        userCache.set(userId, pending);
      }
      return pending;
    };
    const eventCache = new Map<Id<"events">, Promise<Doc<"events"> | null>>();
    const loadEvent = (eventId: Id<"events">) => {
      let pending = eventCache.get(eventId);
      if (!pending) {
        pending = ctx.db.get(eventId);
        eventCache.set(eventId, pending);
      }
      return pending;
    };

    // Next shows come from one scan of upcoming events (not every act's whole
    // history), so reads stay bounded however many artists or bookings there are.
    const nextShowByOrg = new Map<string, Doc<"events">>();
    const upcomingEvents = await ctx.db
      .query("events")
      .withIndex("by_startAt", (q) => q.gte("startAt", now - ARTIST_DIRECTORY_LOOKBACK_MS))
      .take(ARTIST_DIRECTORY_MAX_UPCOMING_EVENTS);
    for (const event of upcomingEvents) {
      if (event.endAt < now || event.status === "cancelled") continue;
      eventCache.set(event._id, Promise.resolve(event));
      const acts = await ctx.db
        .query("eventBandParticipations")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(50);
      for (const act of acts) {
        const current = nextShowByOrg.get(act.organizationId);
        if (!current || event.startAt < current.startAt) nextShowByOrg.set(act.organizationId, event);
      }
    }

    const rows = await Promise.all(
      artists.map(async ({ organization, organizationId, profile, type }) => {
        const [memberships, recentBookings] = await Promise.all([
          ctx.db
            .query("userOrganizationMemberships")
            .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
            .take(100),
          ctx.db
            .query("eventBandParticipations")
            .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
            .order("desc")
            .take(ARTIST_DIRECTORY_RECENT_BOOKINGS),
        ]);
        // The rider only stands in for a missing booking contact; skip the read otherwise.
        const hasProfileContact = Boolean(
          profile?.mainContactName?.trim() || profile?.mainContactEmail?.trim() || profile?.mainContactPhone?.trim(),
        );
        const defaultRider = hasProfileContact
          ? null
          : await ctx.db
              .query("bandRiders")
              .withIndex("by_organizationId_and_isDefault", (q) =>
                q.eq("organizationId", organizationId).eq("isDefault", true),
              )
              .first();
        const contact = resolveArtistBookingContact(profile, defaultRider);
        const members = await Promise.all(
          memberships
            .filter((membership) => membership.active)
            .map(async (membership) => {
              const { user, phone } = await loadPerson(membership.userId);
              return {
                userId: membership.userId,
                name: user?.name?.trim() || user?.email || "Unknown member",
                email: user?.email ?? "",
                phone,
                bandRole: membership.bandRole?.trim() ?? "",
                isOrgAdmin: isArtistOrgAdminRole(membership.role),
              };
            }),
        );
        const lastShow = (await Promise.all(recentBookings.map((row) => loadEvent(row.eventId))))
          .filter((event): event is Doc<"events"> => event !== null && event.status !== "cancelled" && event.endAt < now)
          .sort((a, b) => b.startAt - a.startAt)[0];
        const toShow = (show: Doc<"events"> | undefined) =>
          show ? { eventId: show._id, title: show.title, startAt: show.startAt } : null;
        return {
          organizationId,
          name: (profile?.displayName ?? organization.name ?? "").trim() || "Artist",
          organizationType: type as ArtistOrganizationType,
          oneLiner: profile?.oneLiner ?? "",
          genres: profile?.genres ?? [],
          publicListing: profile?.publicListing ?? false,
          publicSlug: profile?.publicSlug ?? "",
          mainContactName: contact.name,
          mainContactEmail: contact.email,
          mainContactPhone: contact.phone,
          mainContactSource: contact.source,
          payeeName: profile?.designatedPayeeName ?? "",
          payeeEmail: profile?.designatedPayeeEmail ?? "",
          members: members.sort((a, b) => a.name.localeCompare(b.name)),
          bandMembers: profile?.bandMembers ?? [],
          nextShow: toShow(nextShowByOrg.get(organizationId)),
          lastShow: toShow(lastShow),
        };
      }),
    );
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const updateBandOrganizationProfileAdmin = mutation({
  args: {
    organizationId: v.string(),
    displayName: v.optional(v.string()),
    bio: v.optional(v.string()),
    performerHourlyRateUsd: v.optional(v.number()),
    designatedPayeeUserId: v.optional(v.string()),
    designatedPayeeName: v.optional(v.string()),
    designatedPayeeEmail: v.optional(v.string()),
    designatedPayeeMailingAddress: v.optional(v.string()),
    designatedPayeePayoutMethod: v.optional(
      v.union(v.literal("pickup"), v.literal("delivery")),
    ),
    publicWebsiteUrl: v.optional(v.string()),
    publicInstagramUrl: v.optional(v.string()),
    publicYoutubeUrl: v.optional(v.string()),
    publicSpotifyUrl: v.optional(v.string()),
    publicListing: v.optional(v.boolean()),
    publicSlug: v.optional(v.string()),
    publicHeroImageUrl: v.optional(v.string()),
    ...bandListingProfilePatchArgs,
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.updateBandOrganizationProfileAdmin", async () => {
    const now = Date.now();
    const organizations = await getAllOrganizations(ctx);
    const organization = organizations.find((entry) => getRecordId(entry) === args.organizationId);
    if (!organization) appError("ORG_NOT_FOUND", "Organization not found.");
    if (isArborOrganization(organization)) {
      appError(
        "ORG_PROFILE_NOT_ARTIST",
        "Use artist org profile editor only for artist organizations.",
      );
    }
    if (args.performerHourlyRateUsd !== undefined && args.performerHourlyRateUsd < 0) {
      appError("ORG_PERFORMER_RATE_INVALID", "Performer hourly rate must be 0 or greater.");
    }

    const existing = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();

    const publicListing = args.publicListing;
    const displayNameForSlug =
      args.displayName !== undefined ? args.displayName : existing?.displayName;
    const publicSlug = resolveBandPublicSlug({
      slugInput: args.publicSlug,
      publicListing,
      displayName: displayNameForSlug,
      existingPublicSlug: existing?.publicSlug,
    });
    if (publicSlug) {
      await assertUniqueBandPublicSlug(ctx, publicSlug, args.organizationId);
    }
    if (publicListing && !publicSlug) {
      appError("ORG_PUBLIC_SLUG_REQUIRED", "Add a public URL slug to list on the artists page.");
    }

    if (existing) {
      const nextHeroImageUrl =
        args.publicHeroImageUrl !== undefined
          ? normalizeOptionalAssetReference(args.publicHeroImageUrl)
          : existing.publicHeroImageUrl;
      await ctx.db.patch(existing._id, {
        organizationType: args.organizationType ?? existing.organizationType ?? "band",
        displayName:
          args.displayName !== undefined
            ? args.displayName.trim() || undefined
            : existing.displayName,
        bio: args.bio !== undefined ? args.bio.trim() || undefined : existing.bio,
        performerHourlyRateUsd: args.performerHourlyRateUsd ?? existing.performerHourlyRateUsd,
        designatedPayeeUserId:
          args.designatedPayeeUserId !== undefined
            ? args.designatedPayeeUserId.trim() || undefined
            : existing.designatedPayeeUserId,
        designatedPayeeName:
          args.designatedPayeeName !== undefined
            ? args.designatedPayeeName.trim() || undefined
            : existing.designatedPayeeName,
        designatedPayeeEmail:
          args.designatedPayeeEmail !== undefined
            ? args.designatedPayeeEmail.trim().toLowerCase() || undefined
            : existing.designatedPayeeEmail,
        designatedPayeeMailingAddress:
          args.designatedPayeeMailingAddress !== undefined
            ? args.designatedPayeeMailingAddress.trim() || undefined
            : existing.designatedPayeeMailingAddress,
        designatedPayeePayoutMethod:
          args.designatedPayeePayoutMethod !== undefined
            ? args.designatedPayeePayoutMethod
            : existing.designatedPayeePayoutMethod,
        publicWebsiteUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicWebsiteUrl !== undefined
              ? args.publicWebsiteUrl.trim() || undefined
              : existing.publicWebsiteUrl,
        publicInstagramUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicInstagramUrl !== undefined
              ? args.publicInstagramUrl.trim() || undefined
              : existing.publicInstagramUrl,
        publicYoutubeUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicYoutubeUrl !== undefined
              ? args.publicYoutubeUrl.trim() || undefined
              : existing.publicYoutubeUrl,
        publicSpotifyUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicSpotifyUrl !== undefined
              ? args.publicSpotifyUrl.trim() || undefined
              : existing.publicSpotifyUrl,
        publicListing: publicListing ?? existing.publicListing,
        publicSlug: publicSlug ?? (publicListing === false ? undefined : existing.publicSlug),
        publicHeroImageUrl: nextHeroImageUrl,
        ...patchBandListingProfileFields(existing, args),
        updatedAt: now,
      });
      if (args.publicHeroImageUrl !== undefined) {
        await releaseReplacedR2Reference(ctx, existing.publicHeroImageUrl, nextHeroImageUrl);
      }
      await stampBandRatesPayeeIfComplete(ctx, args.organizationId);
      await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
        organizationId: args.organizationId,
      });
      return existing._id;
    }
    const profileId = await ctx.db.insert("organizationProfiles", {
      organizationId: args.organizationId,
      organizationType: args.organizationType ?? "band",
      displayName: args.displayName?.trim() || organization.name || "Band",
      bio: args.bio?.trim() || undefined,
      performerHourlyRateUsd: args.performerHourlyRateUsd,
      designatedPayeeUserId: args.designatedPayeeUserId?.trim() || undefined,
      designatedPayeeName: args.designatedPayeeName?.trim() || undefined,
      designatedPayeeEmail: args.designatedPayeeEmail?.trim().toLowerCase() || undefined,
      designatedPayeeMailingAddress: args.designatedPayeeMailingAddress?.trim() || undefined,
      designatedPayeePayoutMethod: args.designatedPayeePayoutMethod,
      publicWebsiteUrl: args.artistLinks !== undefined ? undefined : args.publicWebsiteUrl?.trim() || undefined,
      publicInstagramUrl: args.artistLinks !== undefined ? undefined : args.publicInstagramUrl?.trim() || undefined,
      publicYoutubeUrl: args.artistLinks !== undefined ? undefined : args.publicYoutubeUrl?.trim() || undefined,
      publicSpotifyUrl: args.artistLinks !== undefined ? undefined : args.publicSpotifyUrl?.trim() || undefined,
      publicListing: publicListing ?? false,
      publicSlug: publicListing ? publicSlug : undefined,
      publicHeroImageUrl: normalizeOptionalAssetReference(args.publicHeroImageUrl),
      ...patchBandListingProfileFields({}, args),
      updatedAt: now,
    });
    await stampBandRatesPayeeIfComplete(ctx, args.organizationId);
    await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
      organizationId: args.organizationId,
    });
    return profileId;
    });
  },
});

/**
 * Deactivates every membership on `organizationId`, then deactivates (bans)
 * any affected user who is left with zero remaining active memberships
 * anywhere. Platform admins are never auto-banned by this path. Returns the
 * user ids that were deactivated.
 */
async function deactivateOrgMembers(
  ctx: MutationCtx,
  organizationId: string,
  now: number,
): Promise<string[]> {
  const memberships = await ctx.db
    .query("userOrganizationMemberships")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .take(1000);
  const affectedUserIds = new Set<string>();
  for (const membership of memberships) {
    if (membership.active) {
      await ctx.db.patch(membership._id, { active: false, updatedAt: now });
    }
    affectedUserIds.add(membership.userId);
  }
  if (affectedUserIds.size === 0) return [];

  const users = await getAllAuthUsers(ctx);
  const userByAuthId = new Map(users.map((user) => [getUserId(user), user]));
  const deactivatedUserIds: string[] = [];

  for (const userId of affectedUserIds) {
    const remainingActive = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .filter((q) => q.eq(q.field("active"), true))
      .first();
    if (remainingActive) continue;

    const target = userByAuthId.get(userId);
    if (target?.email && !target.banned && !isAdmin(target)) {
      await setAuthUserBanState(ctx, target.email, true, now);
    }

    const existingProfile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (resolveUserStatus(existingProfile) !== "alumni") {
      const existingMembership = existingProfile
        ? resolveProfileMembership(existingProfile)
        : { verticals: [], disciplines: [] };
      await ensureUserProfileDefaults(ctx, userId, {
        title: existingProfile?.title,
        phone: existingProfile?.phone,
        status: "alumni",
        verticals: existingMembership.verticals,
        disciplines: existingMembership.disciplines,
        showOnPublicCrewPage: existingProfile?.showOnPublicCrewPage,
        publicCrewDescription: existingProfile?.publicCrewDescription,
        defaultOrganizationId: existingProfile?.defaultOrganizationId,
      });
    }
    deactivatedUserIds.push(userId);
  }
  return deactivatedUserIds;
}

async function clearActiveOrgSelections(ctx: MutationCtx, organizationId: string) {
  const activeSelections = await ctx.db
    .query("userActiveOrganizations")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .take(1000);
  for (const selection of activeSelections) {
    await ctx.db.delete(selection._id);
  }
}

export const archiveBandOrganizationAdmin = mutation({
  args: { organizationId: v.string() },
  returns: v.object({ ok: v.boolean(), deactivatedUserIds: v.array(v.string()) }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.archiveBandOrganizationAdmin", async () => {
    const now = Date.now();
    const organizations = await getAllOrganizations(ctx);
    const organization = organizations.find((entry) => getRecordId(entry) === args.organizationId);
    if (!organization) appError("ORG_NOT_FOUND", "Organization not found.");
    if (isArborOrganization(organization)) {
      appError(
        "ORG_ARCHIVE_ARBOR_FORBIDDEN",
        "The Arbor Live organization cannot be archived.",
      );
    }
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!profile || !isArtistOrganizationType(profile.organizationType)) {
      appError("ORG_ARCHIVE_NOT_ARTIST", "Only artist/DJ organizations can be archived.");
    }
    if (profile.status === "archived") {
      return { ok: true, deactivatedUserIds: [] };
    }

    await ctx.db.patch(profile._id, {
      status: "archived",
      publicListing: false,
      publicSlug: undefined,
      updatedAt: now,
    });

    const deactivatedUserIds = await deactivateOrgMembers(ctx, args.organizationId, now);
    await clearActiveOrgSelections(ctx, args.organizationId);

    return { ok: true, deactivatedUserIds };
    });
  },
});

export const unarchiveBandOrganizationAdmin = mutation({
  args: { organizationId: v.string() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.unarchiveBandOrganizationAdmin", async () => {
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!profile) appError("ORG_PROFILE_NOT_FOUND", "Organization profile not found.");
    await ctx.db.patch(profile._id, { status: "active", updatedAt: Date.now() });
    return { ok: true };
    });
  },
});

export const deleteArchivedBandOrganizationAdmin = mutation({
  args: { organizationId: v.string() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.deleteArchivedBandOrganizationAdmin", async () => {
    const now = Date.now();
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!profile) appError("ORG_PROFILE_NOT_FOUND", "Organization profile not found.");
    if (profile.status !== "archived") {
      appError(
        "ORG_DELETE_REQUIRES_ARCHIVED",
        "Only archived organizations can be deleted. Archive it first.",
      );
    }

    // Delete the auth-side records first. These run in the same transaction as
    // the Convex deletes below, so aborting here leaves the organization fully
    // intact rather than half-deleted.
    try {
      await ctx.runMutation(components.betterAuth.adapter.deleteMany as any, {
        input: {
          model: "member",
          where: [{ field: "organizationId", value: args.organizationId }],
        },
      });
      await ctx.runMutation(components.betterAuth.adapter.deleteMany as any, {
        input: {
          model: "invitation",
          where: [{ field: "organizationId", value: args.organizationId }],
        },
      });
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: {
          model: "organization",
          where: [{ field: "_id", value: args.organizationId }],
        },
      });
    } catch (error) {
      // Unexpected, so it's reported; the message stays the safe retry hint.
      reportedAppError(
        "ORG_AUTH_DELETE_FAILED",
        "Could not delete the organization's auth records; nothing was deleted. Please retry.",
        "users.deleteArchivedBandOrganizationAdmin",
        error,
      );
    }

    // Safety net in case memberships were added back after archiving.
    await deactivateOrgMembers(ctx, args.organizationId, now);

    const childBudget = { total: 0 };
    await deleteEveryOrgChild(
      childBudget,
      () =>
        ctx.db
          .query("userOrganizationMemberships")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
          .take(ORG_CHILD_PAGE),
      (id) => ctx.db.delete(id),
    );
    await deleteEveryOrgChild(
      childBudget,
      () =>
        ctx.db
          .query("organizationOnboarding")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
          .take(ORG_CHILD_PAGE),
      (id) => ctx.db.delete(id),
    );
    await deleteEveryOrgChild(
      childBudget,
      () =>
        ctx.db
          .query("eventBandParticipations")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
          .take(ORG_CHILD_PAGE),
      async (id) => {
        const row = await ctx.db.get(id);
        if (row) await returnActTimesToPosition(ctx, row);
        await ctx.db.delete(id);
        if (row) await scheduleBandTimeEmails(ctx, row, null);
        // The act's run-of-show blocks go with it; its position gets its own times back.
        await deleteActBlocks(ctx, { participationId: id });
        if (row?.needId) await syncNeedBlocks(ctx, row.needId);
      },
    );
    await deleteEveryOrgChild(
      childBudget,
      () =>
        ctx.db
          .query("eventBandPayments")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
          .take(ORG_CHILD_PAGE),
      (id) => ctx.db.delete(id),
    );
    await deleteEveryOrgChild(
      childBudget,
      () =>
        ctx.db
          .query("bandRiders")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
          .take(ORG_CHILD_PAGE),
      (id) => ctx.db.delete(id),
    );

    await clearActiveOrgSelections(ctx, args.organizationId);
    const keysToRelease = collectKeysFromOrganizationProfile(profile);
    await ctx.db.delete(profile._id);
    await releaseR2KeysIfUnreferenced(ctx, keysToRelease);

    return { ok: true };
    });
  },
});

export const createOrganizationAdmin = mutation({
  args: {
    name: v.string(),
    organizationType: v.optional(
      v.union(
        v.literal("arbor_internal"),
        v.literal("band"),
        v.literal("dj"),
        v.literal("singer_songwriter"),
        v.literal("other"),
      ),
    ),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.createOrganizationAdmin", async () => {
    const orgName = args.name.trim();
    if (!orgName) appError("ORG_NAME_REQUIRED", "Organization name is required.");
    const resolved = await resolveOrCreateOrganization(ctx, orgName);
    const now = Date.now();
    const orgType = args.organizationType ?? (resolved.slug === "arbor-live" ? "arbor_internal" : "band");
    const existingProfile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", resolved.id))
      .unique();
    if (isArtistOrganizationType(orgType)) {
      await ensureOrganizationOnboarding(ctx, resolved.id);
    }
    if (existingProfile) {
      await ctx.db.patch(existingProfile._id, {
        organizationType: orgType,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("organizationProfiles", {
        organizationId: resolved.id,
        organizationType: orgType,
        displayName: resolved.name,
        updatedAt: now,
      });
    }
    return { ...resolved, organizationType: orgType };
    });
  },
});

export const listMyOrganizations = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(200);
    const activeMemberships = memberships.filter((row) => row.active);
    const organizations = await Promise.all(
      activeMemberships.map(async (membership) => {
        const profile = await ctx.db
          .query("organizationProfiles")
          .withIndex("by_organizationId", (q) =>
            q.eq("organizationId", membership.organizationId),
          )
          .unique();
        if (profile?.organizationType === "arbor_internal") {
          return {
            organizationId: membership.organizationId,
            name: "Arbor Live",
            slug: "arbor-live",
            role: membership.role,
            organizationType: "arbor_internal" as const,
          };
        }
        const organization = await getOrganizationById(ctx, membership.organizationId);
        return {
          organizationId: membership.organizationId,
          name: organization?.name ?? "Organization",
          slug: organization?.slug ?? "",
          role: membership.role,
          organizationType: resolveOrganizationType(organization ?? undefined, profile),
        };
      }),
    );
    return organizations.sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const getViewer = query({
  args: {},
  returns: v.union(
    v.object({
      userId: v.string(),
      role: v.optional(v.string()),
      isAdmin: v.boolean(),
      isCrewOnly: v.boolean(),
      verticals: v.array(userVerticalValue),
      disciplines: v.array(userDisciplineValue),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    // Return null for guests instead of throwing — public surfaces (e.g. booking
    // VenuePicker) may subscribe without auth, and Convex React surfaces thrown
    // query errors as uncaught render failures.
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;
    const userId = getUserId(user);
    const orgContext = await getActiveOrganizationContextOrNull(ctx);
    const viewerIsStaffAdmin = await isStaffAdmin(ctx, user);
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const membership = resolveProfileMembership(profile ?? {});
    return {
      userId,
      role: user.role ?? undefined,
      isAdmin: viewerIsStaffAdmin,
      isCrewOnly: !viewerIsStaffAdmin && orgContext?.organizationType === "arbor_internal",
      verticals: membership.verticals,
      disciplines: membership.disciplines,
    };
  },
});

const onboardingStatusValue = v.union(
  v.literal("not_started"),
  v.literal("in_progress"),
  v.literal("completed"),
  v.literal("waived"),
);

/**
 * One auth-resolved payload for shell chrome (sidebar + onboarding banner).
 * Prefer this over stacking getViewer + getMyAccount + getMyStatus +
 * getActiveOrganization + listMyOrganizations.
 */
export const getSessionShell = query({
  args: {},
  returns: v.union(
    v.object({
      viewer: v.object({
        userId: v.string(),
        role: v.optional(v.string()),
        isAdmin: v.boolean(),
        isCrewOnly: v.boolean(),
        status: userStatusValue,
        verticals: v.array(userVerticalValue),
        disciplines: v.array(userDisciplineValue),
        /** Active crew who haven't told us their usual evenings yet (asked once). */
        needsUsualEvenings: v.boolean(),
      }),
      account: v.object({
        name: v.string(),
        email: v.string(),
        image: v.optional(v.string()),
        avatarUrl: v.optional(v.string()),
      }),
      onboarding: v.object({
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
      activeOrganization: v.union(
        v.object({
          organizationId: v.string(),
          name: v.string(),
          slug: v.string(),
          role: v.string(),
          organizationType: v.optional(v.string()),
          isAdminPreview: v.optional(v.boolean()),
        }),
        v.null(),
      ),
      organizations: v.array(
        v.object({
          organizationId: v.string(),
          name: v.string(),
          slug: v.string(),
          role: v.string(),
          organizationType: v.optional(v.string()),
          isAdminPreview: v.optional(v.boolean()),
        }),
      ),
    }),
    v.null(),
  ),
  handler: async (ctx) => {
    const user = await getCurrentUserOrNull(ctx);
    if (!user) return null;
    const userId = getUserId(user);
    const orgContext = await getActiveOrganizationContextOrNull(ctx);
    const viewerIsStaffAdmin = await isStaffAdmin(ctx, user);
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const membership = resolveProfileMembership(profile ?? {});

    let avatarUrl: string | undefined;
    if (profile?.avatarStorageId) {
      avatarUrl = (await ctx.storage.getUrl(profile.avatarStorageId)) ?? undefined;
    }

    const [onboarding, memberships] = await Promise.all([
      resolveMyOnboardingStatus(ctx, userId),
      ctx.db
        .query("userOrganizationMemberships")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .take(200),
    ]);

    const activeMemberships = memberships.filter((row) => row.active);
    const organizations = (
      await Promise.all(
        activeMemberships.map(async (row) => {
          const [organization, orgProfile] = await Promise.all([
            getOrganizationById(ctx, row.organizationId),
            ctx.db
              .query("organizationProfiles")
              .withIndex("by_organizationId", (q) => q.eq("organizationId", row.organizationId))
              .unique(),
          ]);
          return {
            organizationId: row.organizationId,
            name: organization?.name ?? "Organization",
            slug: organization?.slug ?? "",
            role: row.role,
            organizationType: resolveOrganizationType(organization ?? undefined, orgProfile),
            isAdminPreview: false as boolean | undefined,
          };
        }),
      )
    ).sort((a, b) => a.name.localeCompare(b.name));

    // Surface the admin-preview org in the switcher so they can leave it later.
    if (
      orgContext?.isAdminPreview &&
      !organizations.some((org) => org.organizationId === orgContext.organizationId)
    ) {
      organizations.push({
        organizationId: orgContext.organizationId,
        name: orgContext.organizationName,
        slug: orgContext.organizationSlug,
        role: "admin_preview",
        organizationType: orgContext.organizationType,
        isAdminPreview: true,
      });
      organizations.sort((a, b) => a.name.localeCompare(b.name));
    }

    const activeOrganization =
      (orgContext
        ? organizations.find((org) => org.organizationId === orgContext.organizationId) ??
          (orgContext.isAdminPreview
            ? {
                organizationId: orgContext.organizationId,
                name: orgContext.organizationName,
                slug: orgContext.organizationSlug,
                role: "admin_preview",
                organizationType: orgContext.organizationType,
                isAdminPreview: true as boolean | undefined,
              }
            : undefined)
        : undefined) ??
      organizations[0] ??
      null;

    return {
      viewer: {
        userId,
        role: user.role ?? undefined,
        isAdmin: viewerIsStaffAdmin,
        isCrewOnly: !viewerIsStaffAdmin && orgContext?.organizationType === "arbor_internal",
        status: resolveUserStatus(profile),
        verticals: membership.verticals,
        disciplines: membership.disciplines,
        needsUsualEvenings:
          resolveUserStatus(profile) === "active" &&
          hasCrewSpecialty(membership.disciplines) &&
          resolveParticipationFlags(profile ?? {}).assignableAsCrew &&
          !profile?.usualEveningsSetAt,
      },
      account: {
        name: user.name ?? user.email ?? "User",
        email: user.email ?? "",
        image: (user as { image?: string | null }).image ?? undefined,
        avatarUrl,
      },
      onboarding,
      activeOrganization,
      organizations,
    };
  },
});

export const getActiveOrganization = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    const context = await getActiveOrganizationContextOrNull(ctx);
    if (!context) return null;

    if (context.isAdminPreview) {
      return {
        organizationId: context.organizationId,
        name: context.organizationName,
        slug: context.organizationSlug,
        role: "admin_preview",
        organizationType: context.organizationType,
        isAdminPreview: true,
      };
    }

    const membership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", userId).eq("organizationId", context.organizationId),
      )
      .unique();

    return {
      organizationId: context.organizationId,
      name: context.organizationName,
      slug: context.organizationSlug,
      role: membership?.role ?? "member",
      organizationType: context.organizationType,
      isAdminPreview: false,
    };
  },
});

export const setActiveOrganization = mutation({
  args: { organizationId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    const membership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", userId).eq("organizationId", args.organizationId),
      )
      .unique();
    if (membership?.active) {
      // Real membership — allowed for everyone.
    } else if (await isPortalAdmin(ctx, userId)) {
      await assertAdminMayPreviewOrganization(ctx, args.organizationId);
    } else {
      appError(
        "ACTIVE_ORG_NOT_MEMBER",
        "You are not an active member of this organization.",
      );
    }
    return await withReportableErrors("users.setActiveOrganization", async () => {
    const now = Date.now();
    const existing = await ctx.db
      .query("userActiveOrganizations")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { organizationId: args.organizationId, updatedAt: now });
    } else {
      await ctx.db.insert("userActiveOrganizations", { userId, organizationId: args.organizationId, updatedAt: now });
    }
    return { ok: true };
    });
  },
});

export const listWithRates = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await getAllAuthUsers(ctx);
    const rates = await loadAllCompensationRates(ctx);
    const settings = await loadInvoiceCrewRateSettings(ctx);
    const rateByUserId = new Map(
      rates.map((rate) => [
        rate.userId,
        {
          rateMode: normalizeCompensationRateMode(rate.rateMode),
          customHourlyRateUsd: rate.hourlyRateUsd,
          hourlyRateUsd: resolveUserCompensationHourlyRateUsd(rate, settings),
        },
      ]),
    );
    const profiles = await loadAllAdminProfiles(ctx);
    const profileByUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
    return users
      .map((user) => {
        const id = getUserId(user);
        const rate = rateByUserId.get(id);
        return {
          id,
          name: user.name ?? user.email ?? "Unknown user",
          email: user.email ?? "",
          role: user.role ?? "",
          rateMode: rate?.rateMode ?? null,
          customHourlyRateUsd: rate?.customHourlyRateUsd ?? null,
          hourlyRateUsd: rate?.hourlyRateUsd ?? null,
          payrollMethod: normalizePayrollMethod(profileByUserId.get(id)?.payrollMethod),
        };
      })
      .filter((user) => Boolean(user.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const listUsersForAdmin = query({
  args: {
    organizationId: v.optional(v.string()),
    search: v.optional(v.string()),
    activeOnly: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const users = await getAllAuthUsers(ctx);
    const organizations = await getAllOrganizations(ctx);
    const organizationById = new Map(organizations.map((org) => [getRecordId(org), org]));
    const rates = await loadAllCompensationRates(ctx);
    const settings = await loadInvoiceCrewRateSettings(ctx);
    const rateByUserId = new Map(
      rates.map((rate) => [
        rate.userId,
        {
          rateMode: normalizeCompensationRateMode(rate.rateMode),
          customHourlyRateUsd: rate.hourlyRateUsd,
          hourlyRateUsd: resolveUserCompensationHourlyRateUsd(rate, settings),
        },
      ]),
    );
    const profiles = await loadAllAdminProfiles(ctx);
    const profileByUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
    // Per-user `by_userId` reads, not one eq-less scan: the output needs each
    // user's rows, and a bare `take(5000)` silently dropped memberships once
    // the table outgrew it.
    const membershipsByUserId = await loadOrgMembershipsByUserIds(
      ctx,
      users.map((user) => getUserId(user)),
    );

    const search = args.search?.trim().toLowerCase();
    return users
      .map((user) => {
        const id = getUserId(user);
        const profile = profileByUserId.get(id);
        const rate = rateByUserId.get(id);
        const memberships = (membershipsByUserId.get(id) ?? [])
          .map((membership) => ({
            organizationId: membership.organizationId,
            organizationName:
              organizationById.get(membership.organizationId)?.name ?? membership.organizationId,
            role: membership.role,
            active: membership.active,
          }))
          .sort((a, b) => a.organizationName.localeCompare(b.organizationName));
        const membership = resolveProfileMembership(profile ?? {});
        const participation = resolveParticipationFlags(profile);
        return {
          id,
          name: user.name ?? user.email ?? "Unknown user",
          email: user.email ?? "",
          role: user.role ?? "member",
          status: resolveUserStatus(profile),
          username: profile?.username ?? "",
          phone: profile?.phone ?? "",
          title: profile?.title ?? "",
          verticals: membership.verticals,
          disciplines: membership.disciplines,
          showOnPublicCrewPage: participation.showOnPublicCrewPage,
          publicCrewDescription: profile?.publicCrewDescription ?? "",
          requiresOnboarding: participation.requiresOnboarding,
          includeInTimecards: participation.includeInTimecards,
          assignableAsCrew: participation.assignableAsCrew,
          cartEligible: profile?.cartEligible === true,
          defaultOrganizationId: profile?.defaultOrganizationId ?? "",
          organizationMemberships: memberships,
          rateMode: rate?.rateMode ?? null,
          customHourlyRateUsd: rate?.customHourlyRateUsd ?? null,
          hourlyRateUsd: rate?.hourlyRateUsd ?? null,
          payrollMethod: normalizePayrollMethod(profile?.payrollMethod),
        };
      })
      .filter((user) => {
        if (!user.id) return false;
        if (args.activeOnly && user.status !== "active") return false;
        if (args.organizationId) {
          // Match any membership row, not only `active` ones. Access is governed
          // by `status`; an inactive membership must never hide a person from the
          // admin list entirely (that is what made removed users vanish).
          const inOrg = user.organizationMemberships.some(
            (membership) => membership.organizationId === args.organizationId,
          );
          if (!inOrg) return false;
        }
        if (!search) return true;
        const haystack = [
          user.name,
          user.email,
          user.role,
          user.phone,
          user.verticals.join(" "),
          user.disciplines.join(" "),
          user.organizationMemberships.map((row) => row.organizationName).join(" "),
        ]
          .join(" ")
          .toLowerCase();
        return haystack.includes(search);
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

const PER_MEMBER_PROFILE_READ_LIMIT = 1_000;

/**
 * One organization's members for the directory's organization sheet. Narrower
 * than `listUsersForAdmin` — no rates, profiles of non-members, or cross-org
 * data — so opening a sheet does not subscribe to the whole user directory.
 * Any membership row counts (not only `active`), matching the directory filter.
 */
export const listOrganizationMembersForAdmin = query({
  args: { organizationId: v.string() },
  returns: v.array(
    v.object({
      id: v.string(),
      name: v.string(),
      email: v.string(),
      status: userStatusValue,
      membershipRole: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const memberships = await loadOrgMembershipsForOrganization(ctx, args.organizationId);
    const userIds = [...new Set(memberships.map((membership) => membership.userId))];
    // One read per member is fine for a band or the crew roster, but past
    // ~1,000 it would crowd Convex's 4,096 index-range limit: read every
    // profile in one bounded query instead.
    const [userByKey, profileByUserId] = await Promise.all([
      findAuthUsersByIds(ctx, userIds),
      userIds.length > PER_MEMBER_PROFILE_READ_LIMIT
        ? loadAllAdminProfiles(ctx).then(
            (profiles) => new Map(profiles.map((profile) => [profile.userId, profile])),
          )
        : loadAdminProfilesByUserIds(ctx, userIds),
    ]);
    const seen = new Set<string>();
    const rows: Array<{
      id: string;
      name: string;
      email: string;
      status: ReturnType<typeof resolveUserStatus>;
      membershipRole: string;
    }> = [];
    for (const membership of memberships) {
      const user = userByKey.get(membership.userId);
      const id = user ? getUserId(user) : "";
      if (!user || !id || seen.has(id)) continue;
      seen.add(id);
      rows.push({
        id,
        name: user.name ?? user.email ?? "Unknown user",
        email: user.email ?? "",
        status: resolveUserStatus(profileByUserId.get(membership.userId)),
        membershipRole: membership.role,
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  },
});

/** Applicable email notification toggles for a user, for the admin editor. */
export const getUserEmailPreferences = query({
  args: { userId: v.string() },
  returns: v.array(
    v.object({
      template: v.string(),
      label: v.string(),
      group: v.string(),
      enabled: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await listUserEmailPreferences(ctx, args.userId);
  },
});

export const listInvitationsAdmin = query({
  args: { organizationId: v.optional(v.string()), status: v.optional(invitationStatusValue) },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const orgs = await getAllOrganizations(ctx);
    const orgById = new Map(orgs.map((org) => [getRecordId(org), org]));
    const inviterUsers = await getAllAuthUsers(ctx);
    const inviterById = new Map(inviterUsers.map((user) => [getUserId(user), user]));
    const invites = await getAllInvitations(ctx);
    const pendingInvites = await getAllPendingInvites(ctx);
    const pendingByInvitationId = new Map(
      pendingInvites.map((row) => [row.invitationId, row]),
    );
    const checklistByInvitationId = new Map(
      (await getAllInviteNotionChecklists(ctx)).map((row) => [row.invitationId, row]),
    );
    return invites
      .map((invite) => {
        const inviteId = getRecordId(invite);
        const pending = pendingByInvitationId.get(inviteId);
        const checklist = checklistByInvitationId.get(inviteId);
        return {
          id: inviteId,
          email: invite.email ?? "",
          role: invite.role ?? "member",
          status: invite.status ?? "pending",
          organizationId: invite.organizationId ?? "",
          organizationName: orgById.get(invite.organizationId ?? "")?.name ?? "Unknown organization",
          inviterName:
            inviterById.get(invite.inviterId ?? "")?.name ??
            inviterById.get(invite.inviterId ?? "")?.email ??
            invite.inviterId ??
            "Unknown",
          createdAt: invite.createdAt ?? 0,
          expiresAt: invite.expiresAt ?? 0,
          teams: (pending?.teams ?? []) as string[],
          verticals: (pending?.verticals ?? []) as UserVertical[],
          disciplines: (pending?.disciplines ?? []) as UserDiscipline[],
          notionChecklist: notionChecklistFlags(checklist),
        };
      })
      .filter((invite) => Boolean(invite.id))
      .filter((invite) => (args.organizationId ? invite.organizationId === args.organizationId : true))
      .filter((invite) => (args.status ? invite.status === args.status : true))
      .sort((a, b) => b.createdAt - a.createdAt);
  },
});

export const inviteUserAdmin = mutation({
  args: {
    organizationId: v.string(),
    email: v.string(),
    role: v.optional(v.string()),
    verticals: v.optional(v.array(userVerticalValue)),
    disciplines: v.optional(v.array(userDisciplineValue)),
    inviteKind: v.optional(userInviteKindValue),
    rateMode: v.optional(userCompensationRateModeValue),
    customHourlyRateUsd: v.optional(v.number()),
    payrollMethod: v.optional(payrollMethodValue),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx);
    const adminId = getUserId(admin);
    if (!adminId) throw new Error("Unable to resolve current admin user.");
    const email = args.email.trim().toLowerCase();
    if (!email) appError("INVITE_EMAIL_REQUIRED", "Email is required.");
    // `lib/userVerticals` is shared and stays plain-Error, so validate before
    // the wrapper.
    if (args.verticals !== undefined || args.disciplines !== undefined) {
      assertDisciplinesMatchVerticals(args.verticals ?? [], args.disciplines ?? []);
    }
    return await withReportableErrors("users.inviteUserAdmin", async () => {
    const now = Date.now();
    const expiresAt = now + 14 * 24 * 60 * 60 * 1000;

    const crewInvite = await assertArborCrewInviteCompensation(ctx, args.organizationId, {
      inviteKind: args.inviteKind,
      rateMode: args.rateMode,
      customHourlyRateUsd: args.customHourlyRateUsd,
      payrollMethod: args.payrollMethod,
    });
    const participation: UserParticipationFlags | undefined = crewInvite.isArbor
      ? crewInvite.participation
      : undefined;

    const membershipRole = await normalizeMembershipRole(ctx, args.organizationId, args.role ?? "member");

    // Re-inviting an address that already has a pending invitation in this
    // organization must reuse that row, not mint a second one: the invite list
    // keys off `invitation`, and `resendInviteAdmin` resolves by email, so a
    // duplicate leaves stale accept links and an ambiguous resend target.
    const existingInvites = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "invitation",
      where: [
        { field: "email", value: email },
        { connector: "AND", field: "organizationId", value: args.organizationId },
      ],
      paginationOpts: { cursor: null, numItems: 50 },
    })) as { page?: InvitationRow[] } | null;
    const pendingInvite = (existingInvites?.page ?? []).find((row) => row.status === "pending");

    let invitationId: string;
    if (pendingInvite) {
      invitationId = getRecordId(pendingInvite);
      if (!invitationId) {
        throw new Error("Existing pending invitation is missing an id.");
      }
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "invitation",
          where: [{ field: "_id", value: invitationId }],
          update: {
            role: membershipRole,
            status: "pending",
            expiresAt,
            createdAt: now,
          },
        },
      });
    } else {
      const created = (await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "invitation",
          data: {
            organizationId: args.organizationId,
            email,
            role: membershipRole,
            status: "pending",
            expiresAt,
            createdAt: now,
            inviterId: adminId,
          },
        },
      })) as InvitationRow;
      invitationId = getRecordId(created);
      if (!invitationId) throw new Error("Failed to create invitation.");
    }

    await syncInviteNotionChecklist(
      ctx,
      invitationId,
      crewInvite.isArbor && crewInvite.inviteKind === "crew",
    );

    const existingUser = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as AuthUser | null;
    const existingUserId = existingUser ? getUserId(existingUser) : "";
    if (existingUserId) {
      await ensureUserProfileDefaults(ctx, existingUserId, {
        status: "active",
        verticals: args.verticals ?? [],
        disciplines: args.disciplines ?? [],
        defaultOrganizationId: args.organizationId,
        payrollMethod:
          crewInvite.isArbor && crewInvite.inviteKind === "crew"
            ? crewInvite.payrollMethod
            : undefined,
        requiresOnboarding: participation?.requiresOnboarding,
        includeInTimecards: participation?.includeInTimecards,
        assignableAsCrew: participation?.assignableAsCrew,
        showOnPublicCrewPage: participation?.showOnPublicCrewPage,
      });
      await clearUserBan(ctx, existingUserId);
      await upsertOrgMembership(ctx, {
        userId: existingUserId,
        organizationId: args.organizationId,
        role: membershipRole,
        active: true,
      });
      await syncGlobalRoleFromMemberships(ctx, existingUserId);
      if (crewInvite.isArbor && crewInvite.inviteKind === "crew") {
        await applyCrewCompensationAndPayroll(ctx, {
          userId: existingUserId,
          rateMode: crewInvite.rateMode,
          customHourlyRateUsd: crewInvite.customHourlyRateUsd,
          payrollMethod: crewInvite.payrollMethod,
          updatedByUserId: adminId,
        });
      }
      await ensureOnboardingForOrgMembership(ctx, {
        userId: existingUserId,
        organizationId: args.organizationId,
      });
    }

    if (existingUserId) {
      await markInvitationAccepted(ctx, invitationId);
    }
    await scheduleUserInviteEmail(ctx, {
      invitationId,
      email,
      organizationId: args.organizationId,
      role: membershipRole,
      inviterId: adminId,
      expiresAt,
      verticals: args.verticals,
      disciplines: args.disciplines,
      rateMode:
        crewInvite.isArbor && crewInvite.inviteKind === "crew" ? crewInvite.rateMode : undefined,
      customHourlyRateUsd:
        crewInvite.isArbor && crewInvite.inviteKind === "crew"
          ? crewInvite.customHourlyRateUsd
          : undefined,
      payrollMethod:
        crewInvite.isArbor && crewInvite.inviteKind === "crew"
          ? crewInvite.payrollMethod
          : undefined,
      inviteKind: crewInvite.isArbor ? crewInvite.inviteKind : undefined,
      requiresOnboarding: participation?.requiresOnboarding,
      includeInTimecards: participation?.includeInTimecards,
      assignableAsCrew: participation?.assignableAsCrew,
      showOnPublicCrewPage: participation?.showOnPublicCrewPage,
      isExistingUser: Boolean(existingUserId),
    });

    return { invitationId, email, expiresAt };
    });
  },
});

export const setInviteNotionChecklistItem = mutation({
  args: {
    invitationId: v.string(),
    item: v.union(v.literal("inviteToNotion"), v.literal("addToCrewGroup")),
    done: v.boolean(),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.setInviteNotionChecklistItem", async () => {
      const row = await ctx.db
        .query("inviteNotionChecklists")
        .withIndex("by_invitationId", (q) => q.eq("invitationId", args.invitationId))
        .unique();
      if (!row) {
        appError("INVITE_NOTION_CHECKLIST_NOT_FOUND", "This invitation has no Notion checklist.");
      }
      // Ticking an already-ticked item keeps its original timestamp.
      if ((row[args.item] !== undefined) === args.done) return null;
      await ctx.db.patch(row._id, { [args.item]: args.done ? Date.now() : undefined });
      return null;
    });
  },
});

export const resendInviteAdmin = mutation({
  args: { invitationId: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.resendInviteAdmin", async () => {
    const invite = (await getAllInvitations(ctx)).find(
      (row) => getRecordId(row) === args.invitationId,
    );
    if (!invite) appError("INVITE_NOT_FOUND", "Invitation not found.");
    if (!invite.email) appError("INVITE_MISSING_EMAIL", "Invitation is missing email.");
    const now = Date.now();
    const expiresAt = now + 14 * 24 * 60 * 60 * 1000;
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "invitation",
        where: [{ field: "_id", value: args.invitationId }],
        update: {
          status: "pending",
          createdAt: now,
          expiresAt,
        },
      },
    });
    const pending = await ctx.db
      .query("pendingUserInvites")
      .withIndex("by_invitationId", (q) => q.eq("invitationId", args.invitationId))
      .unique();
    await scheduleUserInviteEmail(ctx, {
      invitationId: args.invitationId,
      email: invite.email,
      organizationId: invite.organizationId ?? "",
      role: invite.role ?? "member",
      inviterId: invite.inviterId ?? "",
      expiresAt,
      verticals: pending?.verticals as UserVertical[] | undefined,
      disciplines: pending?.disciplines as UserDiscipline[] | undefined,
      rateMode: pending?.rateMode,
      customHourlyRateUsd: pending?.customHourlyRateUsd,
      payrollMethod: pending?.payrollMethod,
      inviteKind: pending?.inviteKind,
      requiresOnboarding: pending?.requiresOnboarding,
      includeInTimecards: pending?.includeInTimecards,
      assignableAsCrew: pending?.assignableAsCrew,
      showOnPublicCrewPage: pending?.showOnPublicCrewPage,
      gradYear: pending?.gradYear,
      stanfordPosition: pending?.stanfordPosition,
      isExistingUser: await userExistsForInvite(ctx, invite.email),
      resendKey: String(now),
    });
    return { ok: true, expiresAt };
    });
  },
});

async function userExistsForInvite(ctx: MutationCtx | QueryCtx, email: string) {
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  })) as AuthUser | null;
  return Boolean(user);
}

async function getInvitationById(ctx: MutationCtx | QueryCtx, invitationId: string) {
  // Adapter `_id` lookups call `db.get` and throw on anything that is not a
  // Convex document id. Invitation ids from this app are Convex `_id`s.
  if (!/^[0-9a-z]{32}$/.test(invitationId)) {
    appError("INVITE_NOT_FOUND", "Invitation not found.");
  }
  const invite = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "invitation",
    where: [{ field: "_id", value: invitationId }],
  })) as InvitationRow | null;
  if (!invite) appError("INVITE_NOT_FOUND", "Invitation not found.");
  return invite;
}

const ORGANIZATION_INVITE_EXPIRY_MS = 14 * 24 * 60 * 60 * 1000;

async function findPendingInvitationForOrg(
  ctx: MutationCtx | QueryCtx,
  args: { organizationId: string; email: string },
) {
  const email = args.email.trim().toLowerCase();
  // Indexed by email + organizationId. Status is filtered in TS so a cancelled
  // row for the same address cannot hide a still-pending invitation.
  const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "invitation",
    where: [
      { field: "email", value: email },
      { connector: "AND", field: "organizationId", value: args.organizationId },
    ],
    paginationOpts: { cursor: null, numItems: 50 },
  });
  return (
    ((result?.page ?? []) as InvitationRow[]).find((invite) => invite.status === "pending") ?? null
  );
}

async function requirePendingInviteForActiveOrg(
  ctx: MutationCtx,
  invitationId: string,
) {
  const context = await requireBandContext(ctx);
  const invite = await getInvitationById(ctx, invitationId);
  if (invite.organizationId !== context.organizationId) {
    appError("INVITE_NOT_FOUND", "Invitation not found.");
  }
  if (invite.status !== "pending") {
    appError("INVITE_NOT_PENDING", "Only pending invitations can be updated.");
  }
  return invite;
}

async function resendPendingInvitation(
  ctx: MutationCtx,
  invite: InvitationRow,
  updates?: { bandRole?: string },
) {
  const invitationId = getRecordId(invite);
  const email = (invite.email ?? "").trim().toLowerCase();
  if (!invitationId) appError("INVITE_NOT_FOUND", "Invitation not found.");
  if (!email) appError("INVITE_MISSING_EMAIL", "Invitation is missing email.");

  const now = Date.now();
  const expiresAt = now + ORGANIZATION_INVITE_EXPIRY_MS;
  await ctx.runMutation(components.betterAuth.adapter.updateOne, {
    input: {
      model: "invitation",
      where: [{ field: "_id", value: invitationId }],
      update: {
        status: "pending",
        createdAt: now,
        expiresAt,
      },
    },
  });
  const pending = await ctx.db
    .query("pendingUserInvites")
    .withIndex("by_invitationId", (q) => q.eq("invitationId", invitationId))
    .unique();
  await scheduleUserInviteEmail(ctx, {
    invitationId,
    email,
    organizationId: invite.organizationId ?? "",
    role: invite.role ?? "org_member",
    bandRole: updates?.bandRole ?? pending?.bandRole,
    inviterId: invite.inviterId ?? "",
    expiresAt,
    teams: pending?.teams,
    verticals: pending?.verticals as UserVertical[] | undefined,
    disciplines: pending?.disciplines as UserDiscipline[] | undefined,
    rateMode: pending?.rateMode,
    customHourlyRateUsd: pending?.customHourlyRateUsd,
    payrollMethod: pending?.payrollMethod,
    inviteKind: pending?.inviteKind,
    requiresOnboarding: pending?.requiresOnboarding,
    includeInTimecards: pending?.includeInTimecards,
    assignableAsCrew: pending?.assignableAsCrew,
    showOnPublicCrewPage: pending?.showOnPublicCrewPage,
    gradYear: pending?.gradYear,
    stanfordPosition: pending?.stanfordPosition,
    isExistingUser: await userExistsForInvite(ctx, email),
    resendKey: String(now),
  });
  return { invitationId, email, expiresAt };
}

export const updateInviteAdmin = mutation({
  args: {
    invitationId: v.string(),
    role: v.optional(v.string()),
    verticals: v.optional(v.array(userVerticalValue)),
    disciplines: v.optional(v.array(userDisciplineValue)),
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const invite = await getInvitationById(ctx, args.invitationId);
    if (invite.status !== "pending") {
      throw new Error("Only pending invitations can be edited.");
    }
    if (!invite.email || !invite.organizationId) {
      throw new Error("Invitation is missing required details.");
    }

    if (args.verticals !== undefined || args.disciplines !== undefined) {
      // Partial updates preserve the stored value for the omitted field, so
      // validate against it rather than an empty list.
      const pending = await ctx.db
        .query("pendingUserInvites")
        .withIndex("by_invitationId", (q) => q.eq("invitationId", args.invitationId))
        .unique();
      assertDisciplinesMatchVerticals(
        args.verticals ?? ((pending?.verticals ?? []) as UserVertical[]),
        args.disciplines ?? ((pending?.disciplines ?? []) as UserDiscipline[]),
      );
    }

    const nextRole = await normalizeMembershipRole(
      ctx,
      invite.organizationId,
      args.role ?? invite.role ?? "member",
    );

    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "invitation",
        where: [{ field: "_id", value: args.invitationId }],
        update: {
          role: nextRole,
        },
      },
    });
    await updatePendingInviteDetails(ctx, args.invitationId, {
      role: nextRole,
      verticals: args.verticals,
      disciplines: args.disciplines,
    });

    return { ok: true };
  },
});

export const cancelInviteAdmin = mutation({
  args: { invitationId: v.string() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.cancelInviteAdmin", async () => {
    const invite = await getInvitationById(ctx, args.invitationId);
    if (invite.status !== "pending") {
      appError("INVITE_NOT_PENDING_CANCEL", "Only pending invitations can be cancelled.");
    }
    await markInvitationCancelled(ctx, args.invitationId);
    return { ok: true };
    });
  },
});

export const createUserAdmin = mutation({
  args: {
    organizationId: v.string(),
    name: v.string(),
    email: v.string(),
    tempPassword: v.string(),
    role: v.string(),
    phone: v.optional(v.string()),
    title: v.optional(v.string()),
    verticals: v.optional(v.array(userVerticalValue)),
    disciplines: v.optional(v.array(userDisciplineValue)),
    inviteKind: v.optional(userInviteKindValue),
    rateMode: v.optional(userCompensationRateModeValue),
    customHourlyRateUsd: v.optional(v.number()),
    hourlyRateUsd: v.optional(v.number()),
    payrollMethod: v.optional(payrollMethodValue),
  },
  handler: async (ctx, args) => {
    const membershipRole = await normalizeMembershipRole(ctx, args.organizationId, args.role);
    const adminUser = await requireAdmin(ctx);
    const adminId = getUserId(adminUser) || undefined;
    const email = args.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required.");
    if (args.tempPassword.length < 8) throw new Error("Temporary password must be at least 8 characters.");
    if (args.verticals !== undefined || args.disciplines !== undefined) {
      assertDisciplinesMatchVerticals(args.verticals ?? [], args.disciplines ?? []);
    }
    const now = Date.now();

    const crewInvite = await assertArborCrewInviteCompensation(ctx, args.organizationId, {
      inviteKind: args.inviteKind,
      rateMode:
        args.rateMode ??
        (args.hourlyRateUsd !== undefined || args.customHourlyRateUsd !== undefined
          ? "custom"
          : undefined),
      customHourlyRateUsd: args.customHourlyRateUsd ?? args.hourlyRateUsd,
      payrollMethod: args.payrollMethod,
    });
    const participation: UserParticipationFlags | undefined = crewInvite.isArbor
      ? crewInvite.participation
      : undefined;

    const existing = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as AuthUser | null;
    let userId = existing ? getUserId(existing) : "";
    const globalRole = existing
      ? await resolveGlobalRoleForExistingUser(ctx, userId, {
          organizationId: args.organizationId,
          role: membershipRole,
        })
      : await resolveGlobalRoleForOrganization(ctx, args.organizationId, membershipRole);

    if (!existing) {
      const created = (await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            name: args.name.trim() || email,
            email,
            emailVerified: true,
            role: globalRole,
            createdAt: now,
            updatedAt: now,
          },
        },
      })) as AuthUser;
      userId = getUserId(created);
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "account",
          data: {
            accountId: email,
            providerId: "credential",
            userId,
            password: await hashPassword(args.tempPassword),
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: email }],
          update: {
            name: args.name.trim() || existing.name || email,
            role: globalRole,
            updatedAt: now,
          },
        },
      });
    }

    await ensureUserProfileDefaults(ctx, userId, {
      title: args.title?.trim() || undefined,
      phone: args.phone?.trim() || undefined,
      status: "active",
      verticals: args.verticals ?? [],
      disciplines: args.disciplines ?? [],
      defaultOrganizationId: args.organizationId,
      payrollMethod:
        crewInvite.isArbor && crewInvite.inviteKind === "crew"
          ? crewInvite.payrollMethod
          : args.payrollMethod,
      requiresOnboarding: participation?.requiresOnboarding,
      includeInTimecards: participation?.includeInTimecards,
      assignableAsCrew: participation?.assignableAsCrew,
      showOnPublicCrewPage: participation?.showOnPublicCrewPage,
      // Seed advisor opt-outs only on a fresh profile; never reset an existing
      // user's preferences when an admin re-creates their account.
      emailOptOuts: existing
        ? undefined
        : emailOptOutsForInviteKind(crewInvite.isArbor ? crewInvite.inviteKind : undefined),
    });
    await clearUserBan(ctx, userId);
    await upsertOrgMembership(ctx, {
      userId,
      organizationId: args.organizationId,
      role: membershipRole,
      active: true,
    });
    if (crewInvite.isArbor && crewInvite.inviteKind === "crew") {
      await applyCrewCompensationAndPayroll(ctx, {
        userId,
        rateMode: crewInvite.rateMode,
        customHourlyRateUsd: crewInvite.customHourlyRateUsd,
        payrollMethod: crewInvite.payrollMethod,
        updatedByUserId: adminId,
      });
    } else if (args.hourlyRateUsd !== undefined || args.customHourlyRateUsd !== undefined) {
      await upsertUserCompensationRate(ctx, {
        userId,
        rateMode: args.rateMode ?? "custom",
        hourlyRateUsd: args.customHourlyRateUsd ?? args.hourlyRateUsd ?? 0,
        updatedByUserId: adminId,
      });
    }
    await ensureOnboardingForOrgMembership(ctx, {
      userId,
      organizationId: args.organizationId,
    });
    return { userId, email };
  },
});

function assertCanChangeUserAccess(
  adminUser: AuthUser,
  target: AuthUser,
  allUsers: AuthUser[],
  removing: boolean,
) {
  const adminId = getUserId(adminUser);
  const targetId = getUserId(target);
  if (!targetId) throw new Error("User not found.");
  if (removing && adminId && adminId === targetId) {
    throw new Error("You cannot remove your own access.");
  }
  if (!removing) return;
  if (!isAdmin(target) || target.banned) return;
  const otherActiveAdmins = allUsers.filter((user) => {
    const id = getUserId(user);
    return id && id !== targetId && isAdmin(user) && !user.banned;
  });
  if (otherActiveAdmins.length === 0) {
    throw new Error("Cannot remove the last remaining admin.");
  }
}

export const updateUserAdmin = mutation({
  args: {
    userId: v.string(),
    role: v.optional(v.string()),
    name: v.optional(v.string()),
    username: v.optional(v.string()),
    phone: v.optional(v.string()),
    title: v.optional(v.string()),
    verticals: v.optional(v.array(userVerticalValue)),
    disciplines: v.optional(v.array(userDisciplineValue)),
    showOnPublicCrewPage: v.optional(v.boolean()),
    publicCrewDescription: v.optional(v.string()),
    requiresOnboarding: v.optional(v.boolean()),
    includeInTimecards: v.optional(v.boolean()),
    assignableAsCrew: v.optional(v.boolean()),
    /** Staff-set: may drive the golf cart to move gear. */
    cartEligible: v.optional(v.boolean()),
    /** Full opt-out list; the editor sends every applicable template's state. */
    emailOptOuts: v.optional(v.array(v.string())),
    defaultOrganizationId: v.optional(v.string()),
    rateMode: v.optional(userCompensationRateModeValue),
    customHourlyRateUsd: v.optional(v.number()),
    hourlyRateUsd: v.optional(v.number()),
    payrollMethod: v.optional(payrollMethodValue),
    organizationMemberships: v.optional(
      v.array(
        v.object({
          organizationId: v.string(),
          role: v.union(v.string(), externalOrgRoleValue),
        }),
      ),
    ),
  },
  handler: async (ctx, args) => {
    const adminUser = await requireAdmin(ctx);
    const target = await findAuthUserById(ctx, args.userId);
    if (!target || !target.email) throw new Error("User not found.");
    const now = Date.now();
    if (args.name !== undefined) {
      const name = args.name.trim();
      if (!name) throw new Error("Name is required.");
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: target.email }],
          update: {
            name,
            updatedAt: now,
          },
        },
      });
    }

    const existingProfile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const existingMembership = existingProfile
      ? resolveProfileMembership(existingProfile)
      : { verticals: [], disciplines: [] };
    if (args.verticals !== undefined || args.disciplines !== undefined) {
      assertDisciplinesMatchVerticals(
        args.verticals ?? existingMembership.verticals,
        args.disciplines ?? existingMembership.disciplines,
      );
    }
    if (args.emailOptOuts !== undefined) {
      const unknown = args.emailOptOuts.filter(
        (template) => !isConfigurableEmailTemplate(template),
      );
      if (unknown.length > 0) {
        throw new Error(`Unknown email preference: ${unknown.join(", ")}`);
      }
    }
    const disabledTemplates =
      args.emailOptOuts !== undefined
        ? new Set(args.emailOptOuts)
        : resolveDisabledEmailTemplates(existingProfile);
    await ensureUserProfileDefaults(ctx, args.userId, {
      title: args.title?.trim() ?? existingProfile?.title,
      phone: args.phone ?? existingProfile?.phone,
      verticals: args.verticals ?? existingMembership.verticals,
      disciplines: args.disciplines ?? existingMembership.disciplines,
      showOnPublicCrewPage:
        args.showOnPublicCrewPage !== undefined
          ? args.showOnPublicCrewPage
          : existingProfile?.showOnPublicCrewPage,
      publicCrewDescription:
        args.publicCrewDescription !== undefined
          ? args.publicCrewDescription
          : existingProfile?.publicCrewDescription,
      requiresOnboarding:
        args.requiresOnboarding !== undefined
          ? args.requiresOnboarding
          : existingProfile?.requiresOnboarding,
      includeInTimecards:
        args.includeInTimecards !== undefined
          ? args.includeInTimecards
          : existingProfile?.includeInTimecards,
      assignableAsCrew:
        args.assignableAsCrew !== undefined
          ? args.assignableAsCrew
          : existingProfile?.assignableAsCrew,
      cartEligible: args.cartEligible,
      emailOptOuts: [...disabledTemplates],
      payrollMethod: args.payrollMethod ?? existingProfile?.payrollMethod,
      defaultOrganizationId: args.defaultOrganizationId ?? existingProfile?.defaultOrganizationId,
    });

    // Usernames live on the profile row, which may not have existed until the
    // call above; patch it now so a username set while creating isn't dropped.
    if (args.username !== undefined) {
      const username = normalizeUsername(args.username);
      if (username) await assertUsernameAvailable(ctx, username, args.userId);
      const profileRow = await ctx.db
        .query("userAdminProfiles")
        .withIndex("by_userId", (q) => q.eq("userId", args.userId))
        .unique();
      if (profileRow) {
        await ctx.db.patch(profileRow._id, { username, updatedAt: now });
      }
    }

    const nextFlags = resolveParticipationFlags({
      requiresOnboarding:
        args.requiresOnboarding !== undefined
          ? args.requiresOnboarding
          : existingProfile?.requiresOnboarding,
      includeInTimecards:
        args.includeInTimecards !== undefined
          ? args.includeInTimecards
          : existingProfile?.includeInTimecards,
      assignableAsCrew:
        args.assignableAsCrew !== undefined
          ? args.assignableAsCrew
          : existingProfile?.assignableAsCrew,
      showOnPublicCrewPage:
        args.showOnPublicCrewPage !== undefined
          ? args.showOnPublicCrewPage
          : existingProfile?.showOnPublicCrewPage,
    });
    if (!nextFlags.requiresOnboarding) {
      const defaultOrgId =
        args.defaultOrganizationId ?? existingProfile?.defaultOrganizationId;
      if (defaultOrgId) {
        await ensureOnboardingForOrgMembership(ctx, {
          userId: args.userId,
          organizationId: defaultOrgId,
        });
      }
    }

    if (args.rateMode !== undefined || args.hourlyRateUsd !== undefined || args.customHourlyRateUsd !== undefined) {
      const rateMode =
        args.rateMode ??
        (args.hourlyRateUsd !== undefined || args.customHourlyRateUsd !== undefined ? "custom" : "custom");
      await upsertUserCompensationRate(ctx, {
        userId: args.userId,
        rateMode,
        hourlyRateUsd: args.customHourlyRateUsd ?? args.hourlyRateUsd,
        updatedByUserId: getUserId(adminUser) || undefined,
      });
    }

    if (args.organizationMemberships) {
      for (const membership of args.organizationMemberships) {
        const membershipRole = await normalizeMembershipRole(
          ctx,
          membership.organizationId,
          membership.role,
        );
        // Access is governed by `status`; a normal profile save must never
        // deactivate an org membership. Preserve the existing flag.
        const existingMembershipRow = await ctx.db
          .query("userOrganizationMemberships")
          .withIndex("by_userId_and_organizationId", (q) =>
            q.eq("userId", args.userId).eq("organizationId", membership.organizationId),
          )
          .unique();
        await upsertOrgMembership(ctx, {
          userId: args.userId,
          organizationId: membership.organizationId,
          role: membershipRole,
          active: existingMembershipRow?.active ?? true,
        });
      }
    }
    // The global role caches memberships, so derive it rather than taking
    // `args.role` at its word: "admin" sticks only with an Arbor Live admin
    // membership behind it.
    if (args.organizationMemberships?.length) {
      await syncGlobalRoleFromMemberships(ctx, args.userId);
    } else if (args.role) {
      // An admin-granting membership makes it admin. The no-membership legacy
      // exception only keeps a user who is already cached as admin; it never
      // promotes a member.
      const membershipRole = await resolveGlobalRoleFromActiveMemberships(ctx, args.userId);
      const keepsLegacyAdmin = target.role === "admin" && (await isPortalAdmin(ctx, args.userId));
      const role =
        args.role === "admin" && (membershipRole === "admin" || keepsLegacyAdmin) ? "admin" : "member";
      if (target.role !== role) {
        await ctx.runMutation(components.betterAuth.adapter.updateOne, {
          input: {
            model: "user",
            where: [{ field: "email", value: target.email }],
            update: { role, updatedAt: now },
          },
        });
      }
    }
    return { ok: true };
  },
});

export const setUserStatusAdmin = mutation({
  args: {
    userId: v.string(),
    status: userStatusValue,
  },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    const adminUser = await requireAdmin(ctx);
    const users = await getAllAuthUsers(ctx);
    const target = users.find((user) => getUserId(user) === args.userId);
    if (!target?.email) throw new Error("User not found.");

    const existingProfile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    const previousStatus = resolveUserStatus(existingProfile);

    if (args.status === "alumni" && previousStatus !== "alumni") {
      assertCanChangeUserAccess(adminUser, target, users, true);
    }

    const now = Date.now();
    await setAuthUserBanState(ctx, target.email, isAlumniStatus(args.status), now);

    const existingMembership = existingProfile
      ? resolveProfileMembership(existingProfile)
      : { verticals: [], disciplines: [] };
    await ensureUserProfileDefaults(ctx, args.userId, {
      title: existingProfile?.title,
      phone: existingProfile?.phone,
      status: args.status,
      verticals: existingMembership.verticals,
      disciplines: existingMembership.disciplines,
      showOnPublicCrewPage: existingProfile?.showOnPublicCrewPage,
      publicCrewDescription: existingProfile?.publicCrewDescription,
      defaultOrganizationId: existingProfile?.defaultOrganizationId,
    });

    return { ok: true };
  },
});

/** Inactive crew can bring themselves back the next time they sign in. */
export const reactivateMyAccount = mutation({
  args: {},
  returns: v.object({ ok: v.boolean(), status: userStatusValue }),
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const userId = getUserId(user);
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const status = resolveUserStatus(profile);
    if (status === "alumni") {
      throw new Error("This account was closed. Ask an admin to reactivate it.");
    }
    if (status === "inactive") {
      const membership = resolveProfileMembership(profile ?? {});
      await ensureUserProfileDefaults(ctx, userId, {
        title: profile?.title,
        phone: profile?.phone,
        status: "active",
        verticals: membership.verticals,
        disciplines: membership.disciplines,
        showOnPublicCrewPage: profile?.showOnPublicCrewPage,
        publicCrewDescription: profile?.publicCrewDescription,
        defaultOrganizationId: profile?.defaultOrganizationId,
      });
    }
    return { ok: true, status: "active" as const };
  },
});

export const setCompensationRate = mutation({
  args: {
    userId: v.string(),
    rateMode: userCompensationRateModeValue,
    hourlyRateUsd: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const adminUser = await requireAdmin(ctx);
    return await upsertUserCompensationRate(ctx, {
      userId: args.userId,
      rateMode: args.rateMode,
      hourlyRateUsd: args.hourlyRateUsd,
      updatedByUserId: getUserId(adminUser) || undefined,
    });
  },
});

export const addUserOrganizationMembershipAdmin = mutation({
  args: {
    userId: v.string(),
    organizationId: v.string(),
    role: v.optional(v.union(v.string(), externalOrgRoleValue)),
    active: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.addUserOrganizationMembershipAdmin", async () => {
    const role = await normalizeMembershipRole(ctx, args.organizationId, args.role);
    const existing = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", args.userId).eq("organizationId", args.organizationId),
      )
      .unique();
    if (existing) {
      appError(
        "MEMBERSHIP_EXISTS",
        "Membership already exists for this user and organization.",
      );
    }
    const id = await upsertOrgMembership(ctx, {
      userId: args.userId,
      organizationId: args.organizationId,
      role,
      active: args.active ?? true,
    });
    // Promote only: a new Arbor admin membership grants portal admin. An artist
    // membership never demotes an existing/legacy admin here.
    if (role === "admin") {
      await syncGlobalRoleFromMemberships(ctx, args.userId);
    }
    return { id, role };
    });
  },
});

export const updateUserOrganizationMembershipRoleAdmin = mutation({
  args: {
    userId: v.string(),
    organizationId: v.string(),
    role: v.string(),
  },
  returns: v.object({ role: v.string() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.updateUserOrganizationMembershipRoleAdmin", async () => {
      const role = await normalizeMembershipRole(ctx, args.organizationId, args.role);
      const membership = await ctx.db
        .query("userOrganizationMemberships")
        .withIndex("by_userId_and_organizationId", (q) =>
          q.eq("userId", args.userId).eq("organizationId", args.organizationId),
        )
        .unique();
      if (!membership) {
        appError("MEMBERSHIP_NOT_FOUND", "This person is not a member of that organization.");
      }
      if (membership.role !== role) {
        await ctx.db.patch(membership._id, { role, updatedAt: Date.now() });
        // Arbor admin/member changes portal access; artist roles never do.
        await syncGlobalRoleFromMemberships(ctx, args.userId);
      }
      return { role };
    });
  },
});

export const removeUserOrganizationMembershipAdmin = mutation({
  args: {
    userId: v.string(),
    organizationId: v.string(),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    return await withReportableErrors("users.removeUserOrganizationMembershipAdmin", async () => {
    const existing = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", args.userId).eq("organizationId", args.organizationId),
      )
      .unique();
    if (!existing) {
      appError("MEMBERSHIP_NOT_FOUND", "Membership not found.");
    }
    await ctx.db.delete(existing._id);
    // Removing the last admin-granting membership must demote the global role,
    // or the removed admin keeps portal access with no membership to justify it.
    await syncGlobalRoleFromMemberships(ctx, args.userId);
    return { ok: true };
    });
  },
});

export const sendPasswordResetAdmin = mutation({
  args: { userId: v.string() },
  returns: v.object({ ok: v.boolean(), email: v.string() }),
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const target = await findAuthUserById(ctx, args.userId);
    if (!target?.email) throw new Error("User email not found.");
    await ctx.scheduler.runAfter(0, internal.account.requestPasswordResetInternal, {
      email: target.email,
    });
    return { ok: true, email: target.email };
  },
});

/** Active artist admins of the org, and Arbor staff, may change payout details. */
async function canChangeBandPayout(ctx: QueryCtx | MutationCtx, organizationId: string) {
  const actor = await requireAuth(ctx);
  const actorId = getUserId(actor);
  const actorMembership = await ctx.db
    .query("userOrganizationMemberships")
    .withIndex("by_userId_and_organizationId", (q) =>
      q.eq("userId", actorId).eq("organizationId", organizationId),
    )
    .unique();
  return (
    (actorMembership?.active === true && isArtistOrgAdminRole(actorMembership.role)) ||
    (await isStaffAdmin(ctx, actor))
  );
}

/** Names of the active artist admins, so members know whom to ask about payouts. */
async function listArtistAdminNames(ctx: QueryCtx, organizationId: string) {
  const memberships = await ctx.db
    .query("userOrganizationMemberships")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .take(500);
  const names: string[] = [];
  for (const membership of memberships) {
    if (!membership.active || !isArtistOrgAdminRole(membership.role)) continue;
    const user = await findAuthUserById(ctx, membership.userId);
    names.push(user?.name?.trim() || user?.email || "your artist admin");
  }
  return names.sort((a, b) => a.localeCompare(b));
}

export const getActiveBandProfile = query({
  args: {},
  handler: async (ctx) => {
    const context = await requireBandContext(ctx);
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", context.organizationId))
      .unique();
    const canEditPayout = await canChangeBandPayout(ctx, context.organizationId);
    return {
      organizationId: context.organizationId,
      canEditPayout,
      artistAdminNames: canEditPayout
        ? []
        : await listArtistAdminNames(ctx, context.organizationId),
      name: context.organizationName,
      displayName: profile?.displayName ?? context.organizationName,
      bio: profile?.bio ?? "",
      performerHourlyRateUsd: profile?.performerHourlyRateUsd ?? 0,
      designatedPayeeUserId: profile?.designatedPayeeUserId ?? "",
      designatedPayeeName: profile?.designatedPayeeName ?? "",
      designatedPayeeEmail: profile?.designatedPayeeEmail ?? "",
      designatedPayeeMailingAddress: profile?.designatedPayeeMailingAddress ?? "",
      designatedPayeePayoutMethod:
        profile?.designatedPayeePayoutMethod === "pickup" ||
        profile?.designatedPayeePayoutMethod === "delivery"
          ? profile.designatedPayeePayoutMethod
          : "",
      payeeComplete: isBandPayeeComplete({
        designatedPayeeName: profile?.designatedPayeeName,
        designatedPayeeEmail: profile?.designatedPayeeEmail,
        designatedPayeeMailingAddress: profile?.designatedPayeeMailingAddress,
        designatedPayeePayoutMethod: profile?.designatedPayeePayoutMethod,
      }),
      publicWebsiteUrl: profile?.publicWebsiteUrl ?? "",
      publicInstagramUrl: profile?.publicInstagramUrl ?? "",
      publicYoutubeUrl: profile?.publicYoutubeUrl ?? "",
      publicSpotifyUrl: profile?.publicSpotifyUrl ?? "",
      artistLinks: profile ? buildArtistLinks(profile) : [],
      organizationType: profile?.organizationType,
      publicListing: profile?.publicListing ?? false,
      publicSlug: profile?.publicSlug ?? "",
      publicHeroImageUrl: profile?.publicHeroImageUrl ?? "",
      ...serializeBandListingProfileFields(profile),
    };
  },
});

export const updateActiveBandProfile = mutation({
  args: {
    displayName: v.optional(v.string()),
    bio: v.optional(v.string()),
    performerHourlyRateUsd: v.optional(v.number()),
    designatedPayeeUserId: v.optional(v.string()),
    designatedPayeeName: v.optional(v.string()),
    designatedPayeeEmail: v.optional(v.string()),
    designatedPayeeMailingAddress: v.optional(v.string()),
    designatedPayeePayoutMethod: v.optional(
      v.union(v.literal("pickup"), v.literal("delivery")),
    ),
    publicWebsiteUrl: v.optional(v.string()),
    publicInstagramUrl: v.optional(v.string()),
    publicYoutubeUrl: v.optional(v.string()),
    publicSpotifyUrl: v.optional(v.string()),
    publicListing: v.optional(v.boolean()),
    publicSlug: v.optional(v.string()),
    publicHeroImageUrl: v.optional(v.string()),
    ...bandListingProfilePatchArgs,
  },
  handler: async (ctx, args) => {
    const context = await requireBandContext(ctx);
    if (args.performerHourlyRateUsd !== undefined && args.performerHourlyRateUsd < 0) {
      appError("ORG_PERFORMER_RATE_INVALID", "Performer hourly rate must be 0 or greater.");
    }

    const existing = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", context.organizationId))
      .unique();

    // Who gets paid (and at what rate) is the band admin's call: a regular
    // member setting themselves as payee could then sign and receive payouts.
    // Forms resend these fields on every save, so only a real change counts.
    const text = (value: string | undefined) => value?.trim() || undefined;
    const changesPayout =
      // The profile query reports a missing rate as 0, so 0 resent is no change.
      (args.performerHourlyRateUsd !== undefined &&
        args.performerHourlyRateUsd !== (existing?.performerHourlyRateUsd ?? 0)) ||
      (args.designatedPayeeUserId !== undefined &&
        text(args.designatedPayeeUserId) !== existing?.designatedPayeeUserId) ||
      (args.designatedPayeeName !== undefined &&
        text(args.designatedPayeeName) !== existing?.designatedPayeeName) ||
      (args.designatedPayeeEmail !== undefined &&
        text(args.designatedPayeeEmail)?.toLowerCase() !== existing?.designatedPayeeEmail) ||
      (args.designatedPayeeMailingAddress !== undefined &&
        text(args.designatedPayeeMailingAddress) !== existing?.designatedPayeeMailingAddress) ||
      (args.designatedPayeePayoutMethod !== undefined &&
        args.designatedPayeePayoutMethod !== existing?.designatedPayeePayoutMethod);
    if (changesPayout && !(await canChangeBandPayout(ctx, context.organizationId))) {
      appError("BAND_PAYOUT_ADMIN_REQUIRED", "Only an artist admin can change who gets paid.");
    }

    return await withReportableErrors("users.updateActiveBandProfile", async () => {
    const publicListing = args.publicListing;
    const displayNameForSlug =
      args.displayName !== undefined ? args.displayName : existing?.displayName;
    const publicSlug = resolveBandPublicSlug({
      slugInput: args.publicSlug,
      publicListing,
      displayName: displayNameForSlug ?? context.organizationName,
      existingPublicSlug: existing?.publicSlug,
    });
    if (publicSlug) {
      await assertUniqueBandPublicSlug(ctx, publicSlug, context.organizationId);
    }
    if (publicListing && !publicSlug) {
      appError("ORG_PUBLIC_SLUG_REQUIRED", "Add a public URL slug to list on the artists page.");
    }

    const now = Date.now();
    if (existing) {
      const nextHeroImageUrl =
        args.publicHeroImageUrl !== undefined
          ? normalizeOptionalAssetReference(args.publicHeroImageUrl)
          : existing.publicHeroImageUrl;
      await ctx.db.patch(existing._id, {
        organizationType: args.organizationType ?? existing.organizationType ?? "band",
        // Callers send partial payloads (the onboarding wizard saves one step
        // at a time), so every field here preserves `existing` when omitted.
        displayName:
          args.displayName !== undefined
            ? args.displayName.trim() || undefined
            : existing.displayName,
        bio: args.bio !== undefined ? args.bio.trim() || undefined : existing.bio,
        performerHourlyRateUsd: args.performerHourlyRateUsd ?? existing.performerHourlyRateUsd,
        designatedPayeeUserId:
          args.designatedPayeeUserId !== undefined
            ? args.designatedPayeeUserId.trim() || undefined
            : existing.designatedPayeeUserId,
        designatedPayeeName:
          args.designatedPayeeName !== undefined
            ? args.designatedPayeeName.trim() || undefined
            : existing.designatedPayeeName,
        designatedPayeeEmail:
          args.designatedPayeeEmail !== undefined
            ? args.designatedPayeeEmail.trim().toLowerCase() || undefined
            : existing.designatedPayeeEmail,
        designatedPayeeMailingAddress:
          args.designatedPayeeMailingAddress !== undefined
            ? args.designatedPayeeMailingAddress.trim() || undefined
            : existing.designatedPayeeMailingAddress,
        designatedPayeePayoutMethod:
          args.designatedPayeePayoutMethod !== undefined
            ? args.designatedPayeePayoutMethod
            : existing.designatedPayeePayoutMethod,
        publicWebsiteUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicWebsiteUrl !== undefined
              ? args.publicWebsiteUrl.trim() || undefined
              : existing.publicWebsiteUrl,
        publicInstagramUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicInstagramUrl !== undefined
              ? args.publicInstagramUrl.trim() || undefined
              : existing.publicInstagramUrl,
        publicYoutubeUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicYoutubeUrl !== undefined
              ? args.publicYoutubeUrl.trim() || undefined
              : existing.publicYoutubeUrl,
        publicSpotifyUrl:
          args.artistLinks !== undefined
            ? undefined
            : args.publicSpotifyUrl !== undefined
              ? args.publicSpotifyUrl.trim() || undefined
              : existing.publicSpotifyUrl,
        publicListing: publicListing ?? existing.publicListing,
        publicSlug: publicSlug ?? (publicListing === false ? undefined : existing.publicSlug),
        publicHeroImageUrl: nextHeroImageUrl,
        ...patchBandListingProfileFields(existing, args),
        updatedAt: now,
      });
      if (args.publicHeroImageUrl !== undefined) {
        await releaseReplacedR2Reference(ctx, existing.publicHeroImageUrl, nextHeroImageUrl);
      }
      await stampBandRatesPayeeIfComplete(ctx, context.organizationId);
      await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
        organizationId: context.organizationId,
      });
      return existing._id;
    }
    const profileId = await ctx.db.insert("organizationProfiles", {
      organizationId: context.organizationId,
      organizationType: args.organizationType ?? "band",
      displayName: args.displayName?.trim() || context.organizationName,
      bio: args.bio?.trim() || undefined,
      performerHourlyRateUsd: args.performerHourlyRateUsd,
      designatedPayeeUserId: args.designatedPayeeUserId?.trim() || undefined,
      designatedPayeeName: args.designatedPayeeName?.trim() || undefined,
      designatedPayeeEmail: args.designatedPayeeEmail?.trim().toLowerCase() || undefined,
      designatedPayeeMailingAddress: args.designatedPayeeMailingAddress?.trim() || undefined,
      designatedPayeePayoutMethod: args.designatedPayeePayoutMethod,
      publicWebsiteUrl: args.artistLinks !== undefined ? undefined : args.publicWebsiteUrl?.trim() || undefined,
      publicInstagramUrl: args.artistLinks !== undefined ? undefined : args.publicInstagramUrl?.trim() || undefined,
      publicYoutubeUrl: args.artistLinks !== undefined ? undefined : args.publicYoutubeUrl?.trim() || undefined,
      publicSpotifyUrl: args.artistLinks !== undefined ? undefined : args.publicSpotifyUrl?.trim() || undefined,
      publicListing: publicListing ?? false,
      publicSlug: publicListing ? publicSlug : undefined,
      publicHeroImageUrl: normalizeOptionalAssetReference(args.publicHeroImageUrl),
      ...patchBandListingProfileFields({}, args),
      updatedAt: now,
    });
    await stampBandRatesPayeeIfComplete(ctx, context.organizationId);
    await ctx.runMutation(internal.bandPayments.refreshPendingPayeePaymentsForOrg, {
      organizationId: context.organizationId,
    });
    return profileId;
    });
  },
});

export const listMembersForActiveOrganization = query({
  args: {},
  handler: async (ctx) => {
    const context = await requireBandContext(ctx);
    const allUsers = await getAllAuthUsers(ctx);
    const usersById = new Map(allUsers.map((user) => [getUserId(user), user]));
    const profiles = await loadAllAdminProfiles(ctx);
    const profileByUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", context.organizationId))
      .take(500);
    const imageByUserId = await buildUserProfileImageByUserId(
      ctx,
      memberships.map((membership) => membership.userId),
      usersById,
      profileByUserId,
    );
    return memberships
      .map((membership) => {
        const user = usersById.get(membership.userId);
        const profile = profileByUserId.get(membership.userId);
        return {
          userId: membership.userId,
          name: user?.name ?? user?.email ?? membership.userId,
          email: user?.email ?? "",
          title: profile?.title ?? "",
          bandRole: membership.bandRole ?? "",
          role: membership.role,
          active: membership.active,
          status: resolveUserStatus(profile),
          avatarUrl: imageByUserId.get(membership.userId),
          image: user?.image ?? undefined,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

export const listPendingInvitesForActiveOrganization = query({
  args: {},
  handler: async (ctx) => {
    const context = await requireBandContext(ctx);
    const invites = await getAllInvitations(ctx);
    const pendingMeta = await getAllPendingInvites(ctx);
    const metaByInvitationId = new Map(
      pendingMeta.map((row) => [row.invitationId, row]),
    );
    return invites
      .filter((invite) => invite.organizationId === context.organizationId && invite.status === "pending")
      .map((invite) => {
        const invitationId = getRecordId(invite);
        const meta = metaByInvitationId.get(invitationId);
        return {
          invitationId,
          email: invite.email ?? "",
          role: invite.role ?? "org_member",
          bandRole: meta?.bandRole ?? "",
          expiresAt: invite.expiresAt ?? 0,
        };
      })
      .filter((invite) => Boolean(invite.invitationId))
      .sort((a, b) => a.expiresAt - b.expiresAt);
  },
});

export const inviteMemberToActiveOrganization = mutation({
  args: {
    email: v.string(),
    role: externalOrgRoleValue,
    bandRole: v.optional(v.string()),
  },
  returns: v.object({
    invitationId: v.string(),
    resent: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const context = await requireBandContext(ctx);
    const admin = await requireAuth(ctx);
    const adminId = getUserId(admin);
    if (!(await isStaffAdmin(ctx, admin))) {
      const callerMembership = await ctx.db
        .query("userOrganizationMemberships")
        .withIndex("by_userId_and_organizationId", (q) =>
          q.eq("userId", adminId).eq("organizationId", context.organizationId),
        )
        .unique();
      if (!callerMembership?.active || !isArtistOrgAdminRole(callerMembership.role)) {
        appError("INVITE_BAND_ADMIN_REQUIRED", "Only band admins can invite members.");
      }
    }
    return await withReportableErrors("users.inviteMemberToActiveOrganization", async () => {
    const now = Date.now();
    const email = args.email.trim().toLowerCase();
    if (!email) appError("INVITE_EMAIL_REQUIRED", "Email is required.");
    const existingPending = await findPendingInvitationForOrg(ctx, {
      organizationId: context.organizationId,
      email,
    });
    if (existingPending) {
      const existingRole = existingPending.role ?? "org_member";
      if (args.role !== existingRole) {
        appError(
          "INVITE_PENDING_CONFLICT",
          "This email already has a pending invitation. Remove it before sending a different access level.",
        );
      }
      const submittedBandRole = args.bandRole?.trim();
      const resent = await resendPendingInvitation(
        ctx,
        existingPending,
        submittedBandRole ? { bandRole: submittedBandRole } : undefined,
      );
      await stampBandMembersIfPresent(ctx, context.organizationId);
      return { invitationId: resent.invitationId, resent: true };
    }
    const bandRole = args.bandRole?.trim() || undefined;
    const expiresAt = now + ORGANIZATION_INVITE_EXPIRY_MS;
    const created = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "invitation",
        data: {
          organizationId: context.organizationId,
          email,
          role: args.role,
          status: "pending",
          expiresAt,
          createdAt: now,
          inviterId: adminId,
        },
      },
    });
    const invitationId = getRecordId(created as { id?: string; _id?: string });
    const existingUser = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as AuthUser | null;
    const existingUserId = existingUser ? getUserId(existingUser) : "";
    if (existingUserId) {
      await upsertOrgMembership(ctx, {
        userId: existingUserId,
        organizationId: context.organizationId,
        role: args.role,
        active: true,
        bandRole,
      });
      await syncGlobalRoleFromMemberships(ctx, existingUserId);
      await ensureOnboardingForOrgMembership(ctx, {
        userId: existingUserId,
        organizationId: context.organizationId,
      });
      await markInvitationAccepted(ctx, invitationId);
    }
    await scheduleUserInviteEmail(ctx, {
      invitationId,
      email,
      organizationId: context.organizationId,
      role: args.role,
      bandRole,
      inviterId: adminId,
      expiresAt,
      isExistingUser: Boolean(existingUserId),
    });
    await stampBandMembersIfPresent(ctx, context.organizationId);
    return { invitationId, resent: false };
    });
  },
});

export const resendInviteForActiveOrganization = mutation({
  args: { invitationId: v.string() },
  returns: v.object({
    invitationId: v.string(),
    email: v.string(),
    expiresAt: v.number(),
  }),
  handler: async (ctx, args) => {
    // Invite lookup is an access check (it runs `requireBandContext`) and stays
    // before the wrapper.
    const invite = await requirePendingInviteForActiveOrg(ctx, args.invitationId);
    return await withReportableErrors("users.resendInviteForActiveOrganization", async () => {
      return await resendPendingInvitation(ctx, invite);
    });
  },
});

export const cancelInviteForActiveOrganization = mutation({
  args: { invitationId: v.string() },
  returns: v.object({ ok: v.boolean() }),
  handler: async (ctx, args) => {
    // Invite lookup is an access check (it runs `requireBandContext`) and stays
    // before the wrapper.
    await requirePendingInviteForActiveOrg(ctx, args.invitationId);
    return await withReportableErrors("users.cancelInviteForActiveOrganization", async () => {
      await markInvitationCancelled(ctx, args.invitationId);
      return { ok: true };
    });
  },
});

export const updateMemberBandRole = mutation({
  args: {
    userId: v.string(),
    bandRole: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const context = await requireBandContext(ctx);
    const actor = await requireAuth(ctx);
    const actorId = getUserId(actor);
    const targetUserId = args.userId.trim();
    if (!targetUserId) throw new Error("User is required.");

    const actorMembership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", actorId).eq("organizationId", context.organizationId),
      )
      .unique();
    const isOrgAdmin = isArtistOrgAdminRole(actorMembership?.role) || (await isStaffAdmin(ctx, actor));
    if (actorId !== targetUserId && !isOrgAdmin) {
      throw new Error("Only artist admins can edit another member's role.");
    }

    const membership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", targetUserId).eq("organizationId", context.organizationId),
      )
      .unique();
    if (!membership || !membership.active) {
      throw new Error("Member not found in this artist organization.");
    }
    await ctx.db.patch(membership._id, {
      bandRole: args.bandRole.trim() || undefined,
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const backfillUserAdminDefaults = internalMutation({
  args: {},
  handler: async (ctx) => {
    const defaultOrg = await resolveOrCreateOrganization(ctx, "Arbor Live");
    const now = Date.now();
    const defaultOrgProfile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", defaultOrg.id))
      .unique();
    if (defaultOrgProfile) {
      await ctx.db.patch(defaultOrgProfile._id, {
        organizationType: "arbor_internal",
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("organizationProfiles", {
        organizationId: defaultOrg.id,
        organizationType: "arbor_internal",
        displayName: "Arbor Live",
        updatedAt: now,
      });
    }
    const organizations = await getAllOrganizations(ctx);
    for (const org of organizations) {
      const orgId = getRecordId(org);
      if (!orgId || orgId === defaultOrg.id) continue;
      const existing = await ctx.db
        .query("organizationProfiles")
        .withIndex("by_organizationId", (q) => q.eq("organizationId", orgId))
        .unique();
      if (existing) {
        if (!isArtistOrganizationType(existing.organizationType)) {
          await ctx.db.patch(existing._id, { organizationType: "band", updatedAt: now });
        }
      } else {
        await ctx.db.insert("organizationProfiles", {
          organizationId: orgId,
          organizationType: "band",
          displayName: org.name ?? undefined,
          updatedAt: now,
        });
      }
    }
    const users = await getAllAuthUsers(ctx);
    let touchedProfiles = 0;
    let touchedMemberships = 0;
    for (const user of users) {
      const userId = getUserId(user);
      if (!userId) continue;
      await ensureUserProfileDefaults(ctx, userId, {
        title: undefined,
        verticals: [],
        disciplines: [],
        defaultOrganizationId: defaultOrg.id,
      });
      touchedProfiles += 1;
      // Only fill in a missing default membership. Existing rows are the
      // source of truth (role and active flag), and the cached role is not:
      // "admin" is granted only to a legacy admin with no memberships at all.
      const existingDefault = await ctx.db
        .query("userOrganizationMemberships")
        .withIndex("by_userId_and_organizationId", (q) =>
          q.eq("userId", userId).eq("organizationId", defaultOrg.id),
        )
        .unique();
      if (!existingDefault) {
        const legacyAdmin = user.role === "admin" && (await isPortalAdmin(ctx, userId));
        await upsertOrgMembership(ctx, {
          userId,
          organizationId: defaultOrg.id,
          role: legacyAdmin ? "admin" : "member",
          active: true,
        });
        touchedMemberships += 1;
      }
      const activeOrg = await ctx.db
        .query("userActiveOrganizations")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      if (!activeOrg) {
        await ctx.db.insert("userActiveOrganizations", {
          userId,
          organizationId: defaultOrg.id,
          updatedAt: now,
        });
      }
    }
    return {
      profilesTouched: touchedProfiles,
      membershipsTouched: touchedMemberships,
      defaultOrganizationId: defaultOrg.id,
    };
  },
});
