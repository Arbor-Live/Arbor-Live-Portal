import {
  addDaysToDateKey,
  addPacificCalendarDays,
  pacificDateAndTimeToMs,
  pacificDateKey,
  payPeriodForDate,
} from "@arbor/format";
import { v } from "convex/values";
import { customAlphabet } from "nanoid";
import { hashPassword } from "better-auth/crypto";
import { api, components, internal } from "./_generated/api";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  loadInvoiceCrewRateSettings,
  normalizeCompensationRateMode,
  normalizePayrollMethod,
  resolveUserCompensationHourlyRateUsd,
} from "./lib/crewCompensation";
import { resolveProfileMembership, userVerticalValue } from "./lib/userVerticals";
import { resolveUserStatus } from "./lib/userStatus";
import { assertE2eHelpersEnabled } from "./lib/e2eGuard";
import { artistOrganizationTypeValue } from "./lib/organizationType";
import { getOrCreateThreadForBooking } from "./lib/emailThreads";
import { buildItemSearchText, inventoryLifecycleValue, lifecycleOf } from "./lib/inventoryLifecycle";
import { emailTemplateValue } from "./lib/emailTemplateValue";
import { recordInAppNotification } from "./lib/inAppNotifications";
import { recordInvoiceRevision, snapshotInvoice } from "./lib/invoiceRevisions";
import { findAuthUsersByIds } from "./lib/auth";
import {
  assertUsernameAvailable,
  normalizeUsername,
  usernameFromEmail,
} from "./lib/username";
import { deleteEventRecord, deleteInvoiceRecord } from "./lib/bookingChainDelete";
import { syncMultiDayGroupForInvoice } from "./lib/eventGroups";
import { listEventsLinkedToRequest } from "./lib/bookingDayLoad";
import { inviteAcceptUrl, SITE_URL } from "./email/constants";
import { enqueueDebouncedEmail, enqueueEmail } from "./email/enqueue";
import { scheduleUserInviteEmail } from "./email/invitations";
import {
  scheduleBookingQuoteReadyEmail,
  scheduleBookingRequestReceivedEmail,
} from "./email/bookingRequestEmails";
import { ensurePostMortemFeedbackRow } from "./postMortemFeedback";
import {
  allocateBandPaymentConfirmationToken,
  allocateRequestNumber,
} from "./lib/publicReferenceIds";
import { listFulfillmentPackageBom } from "./lib/packageBom";
import { eventStatusValue } from "./lib/eventStatus";
import { syncNeedBlocks, syncParticipationBlocks } from "./lib/runOfShow";
import { syncEventBandsCost } from "./lib/bookingPriceSync";
import { eventCrewSpan, nightKeyForEvent } from "./lib/crewNights";

const makeToken = customAlphabet("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz", 24);
const makeInvoiceSuffix = customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  7,
);

function getId(record: unknown): string | null {
  if (!record || typeof record !== "object") return null;
  const candidate = record as { id?: unknown; _id?: unknown };
  if (typeof candidate.id === "string") return candidate.id;
  if (typeof candidate._id === "string") return candidate._id;
  return null;
}


/**
 * Test-only: upsert a known admin user/password for Playwright login.
 * Gated by E2E_HELPERS=true and localhost SITE_URL.
 */
export const ensureAdmin = mutation({
  args: {
    email: v.string(),
    password: v.string(),
    name: v.optional(v.string()),
  },
  returns: v.object({
    ok: v.literal(true),
    email: v.string(),
    userId: v.string(),
    organizationId: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const name = (args.name ?? "E2E Admin").trim() || "E2E Admin";
    if (!email) throw new Error("Email is required.");
    if (args.password.length < 8) throw new Error("Password must be at least 8 characters.");

    const now = Date.now();
    const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    });

    let userId = getId(existingUser);
    if (!existingUser) {
      const createdUser = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            name,
            email,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            role: "admin",
          },
        },
      });
      userId = getId(createdUser);
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: email }],
          update: { role: "admin", name, updatedAt: now, emailVerified: true },
        },
      });
    }
    if (!userId) throw new Error("Unable to resolve e2e admin user id.");

    const passwordHash = await hashPassword(args.password);
    const existingCredentialAccount = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "account",
      where: [
        { field: "providerId", value: "credential" },
        { connector: "AND", field: "accountId", value: email },
      ],
    });
    if (!existingCredentialAccount) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "account",
          data: {
            accountId: email,
            providerId: "credential",
            userId,
            password: passwordHash,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "account",
          where: [
            { field: "providerId", value: "credential" },
            { connector: "AND", field: "accountId", value: email },
          ],
          update: { password: passwordHash, updatedAt: now },
        },
      });
    }

    const existingOrg = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "organization",
      where: [{ field: "slug", value: "arbor-live" }],
    });
    let organizationId = getId(existingOrg);
    if (!organizationId) {
      const createdOrg = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "organization",
          data: { name: "Arbor Live", slug: "arbor-live", createdAt: now },
        },
      });
      organizationId = getId(createdOrg);
    }
    if (!organizationId) throw new Error("Unable to resolve Arbor Live organization.");

    const existingMember = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "member",
      where: [
        { field: "organizationId", value: organizationId },
        { connector: "AND", field: "userId", value: userId },
      ],
    });
    if (!existingMember) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "member",
          data: {
            organizationId,
            userId,
            role: "admin",
            createdAt: now,
          },
        },
      });
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "member",
          where: [
            { field: "organizationId", value: organizationId },
            { connector: "AND", field: "userId", value: userId },
          ],
          update: { role: "admin" },
        },
      });
    }

    const existingOrgProfile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique();
    if (existingOrgProfile) {
      await ctx.db.patch(existingOrgProfile._id, {
        organizationType: "arbor_internal",
        displayName: existingOrgProfile.displayName ?? "Arbor Live",
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("organizationProfiles", {
        organizationId,
        organizationType: "arbor_internal",
        displayName: "Arbor Live",
        updatedAt: now,
      });
    }

    const existingAppMembership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", userId!).eq("organizationId", organizationId!),
      )
      .unique();
    if (existingAppMembership) {
      await ctx.db.patch(existingAppMembership._id, {
        role: "admin",
        active: true,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOrganizationMemberships", {
        userId,
        organizationId,
        role: "admin",
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const existingUserProfile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingUserProfile) {
      await ctx.db.patch(existingUserProfile._id, {
        status: "active",
        defaultOrganizationId: organizationId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userAdminProfiles", {
        userId,
        status: "active",
        verticals: [],
        disciplines: [],
        defaultOrganizationId: organizationId,
        createdAt: now,
        updatedAt: now,
      });
    }

    const existingActiveOrg = await ctx.db
      .query("userActiveOrganizations")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingActiveOrg) {
      await ctx.db.patch(existingActiveOrg._id, {
        organizationId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userActiveOrganizations", {
        userId,
        organizationId,
        updatedAt: now,
      });
    }

    const existingOnboarding = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingOnboarding) {
      await ctx.db.patch(existingOnboarding._id, {
        status: "waived",
        waivedAt: now,
        waivedByUserId: userId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOnboarding", {
        userId,
        flow: "crew",
        status: "waived",
        waivedAt: now,
        waivedByUserId: userId,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { ok: true as const, email, userId, organizationId };
  },
});

/**
 * Test-only: create a pending invite token without going through the admin UI.
 */
export const createPendingInvite = mutation({
  args: {
    email: v.string(),
    organizationId: v.optional(v.string()),
  },
  returns: v.object({
    url: v.string(),
    token: v.string(),
    email: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required.");
    const now = Date.now();
    const expiresAt = now + 14 * 24 * 60 * 60 * 1000;

    let organizationId = args.organizationId?.trim() || "";
    if (!organizationId) {
      const existingOrg = await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "organization",
        where: [{ field: "slug", value: "arbor-live" }],
      });
      organizationId = getId(existingOrg) ?? "";
    }
    if (!organizationId) throw new Error("Arbor Live organization not found.");

    const created = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "invitation",
        data: {
          organizationId,
          email,
          role: "member",
          status: "pending",
          expiresAt,
          createdAt: now,
          inviterId: "e2e-inviter",
        },
      },
    });
    const invitationId = getId(created);
    if (!invitationId) throw new Error("Failed to create invitation.");

    const token = makeToken();
    await ctx.db.insert("pendingUserInvites", {
      invitationId,
      token,
      email,
      organizationId,
      role: "member",
      verticals: [],
      disciplines: [],
      expiresAt,
      createdAt: now,
    });

    return {
      email,
      token,
      url: inviteAcceptUrl(token),
    };
  },
});

/**
 * Test-only: resolve the accept-invite URL for a pending invite email.
 * Gated by E2E_HELPERS=true and localhost SITE_URL.
 */
export const getInviteAcceptUrl = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      url: v.string(),
      token: v.string(),
      expiresAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const rows = await ctx.db.query("pendingUserInvites").order("desc").take(100);
    const match = rows.find((row) => row.email === email);
    if (!match) return null;
    return {
      url: inviteAcceptUrl(match.token),
      token: match.token,
      expiresAt: match.expiresAt,
    };
  },
});

async function insertPendingPublicQuote(
  ctx: MutationCtx,
  args?: { clientGroupName?: string },
) {
  const now = Date.now();
  const publicApprovalToken = makeToken();
  const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
  const invoiceId = await ctx.db.insert("invoices", {
    invoiceNumber,
    status: "draft",
    issueDate: new Date(now).toISOString().slice(0, 10),
    managerUserId: "e2e-manager",
    managerName: "E2E Admin",
    managerEmail: "e2e-admin@arborlive.test",
    clientGroupName: args?.clientGroupName?.trim() || "E2E Quote Client",
    clientContactName: "E2E Contact",
    clientEmail: "e2e-client@example.com",
    equipmentPricingMode: "nonSubsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    discountAmountUsd: 0,
    equipmentSubtotalUsd: 100,
    externalRentalsSubtotalUsd: 0,
    artistsSubtotalUsd: 0,
    crewSubtotalUsd: 0,
    feesSubtotalUsd: 0,
    subtotalUsd: 100,
    totalUsd: 100,
    clientApprovalStatus: "pending",
    publicApprovalToken,
    publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
    // The client has it: an unsent quote's link doesn't open.
    clientReviewReadyAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("invoiceLineItems", {
    invoiceId,
    section: "equipment_type",
    order: 0,
    label: "E2E Smoke Line",
    quantity: 1,
    rateUsd: 100,
    amountUsd: 100,
    createdAt: now,
    updatedAt: now,
  });
  return {
    invoiceId,
    invoiceNumber,
    publicApprovalToken,
    path: `/event/${publicApprovalToken}`,
  };
}

/**
 * Test-only: mint a minimal draft invoice with a public approval token.
 * Gated by E2E_HELPERS=true and localhost SITE_URL.
 */
export const seedMinimalPublicQuote = mutation({
  args: {
    clientGroupName: v.optional(v.string()),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    invoiceNumber: v.string(),
    publicApprovalToken: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    return await insertPendingPublicQuote(ctx, args);
  },
});

function futureEventWindow(daysAhead = 14) {
  const dateKey = pacificDateKey(addPacificCalendarDays(Date.now(), daysAhead));
  const startAt = pacificDateAndTimeToMs(dateKey, "18:00")!;
  const endAt = pacificDateAndTimeToMs(dateKey, "22:00")!;
  return { startAt, endAt, dateKey };
}

async function insertSubmittedBookingRequest(ctx: MutationCtx, eventName?: string) {
  const now = Date.now();
  const { startAt, endAt, dateKey } = futureEventWindow(18);
  const requestNumber = await allocateRequestNumber(ctx);
  const publicToken = makeToken();
  const resolvedEventName = eventName?.trim() || `E2E Booking ${now}`;
  const eventDateText = dateKey;
  const eventStartTimeText = "18:00";
  const eventEndTimeText = "22:00";
  const setupAtMs = startAt - 2 * 60 * 60 * 1000;

  const requestId = await ctx.db.insert("eventRequests", {
    status: "submitted",
    requestNumber,
    publicToken,
    firstName: "E2E",
    lastName: "Requester",
    email: "e2e.requester@stanford.edu",
    phone: "6505550100",
    organization: "E2E Test Org",
    sponsorType: "Large Voluntary Student Organization",
    venueName: "E2E Venue",
    eventDateText,
    eventStartTimeText,
    eventEndTimeText,
    earliestSetupText: "2 hours before",
    eventStartAtMs: startAt,
    eventEndAtMs: endAt,
    setupAtMs,
    flexibleSetupTime: true,
    showSlots: [
      {
        date: dateKey,
        startTime: "18:00",
        endTime: "22:00",
        startAtMs: startAt,
        endAtMs: endAt,
        endsNextDay: false,
      },
    ],
    eventName: resolvedEventName,
    eventCategory: "Concert / Showcase",
    crewOrRental: "Crewed",
    servicesNeeded: ["Sound"],
    expectedTurnout: 80,
    submittedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  return {
    requestId,
    requestNumber,
    publicToken,
    eventName: resolvedEventName,
    startAt,
    endAt,
  };
}

/**
 * Test-only: latest email notification for assertions (invite/quote/etc.).
 */
export const getLatestEmailNotification = query({
  args: {
    to: v.optional(v.string()),
    template: v.optional(v.string()),
    afterCreatedAt: v.optional(v.number()),
  },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("emailNotifications"),
      template: v.string(),
      status: v.union(v.literal("queued"), v.literal("sent"), v.literal("failed")),
      to: v.string(),
      cc: v.array(v.string()),
      subject: v.string(),
      resendId: v.optional(v.string()),
      error: v.optional(v.string()),
      createdAt: v.number(),
      sentAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const to = args.to?.trim().toLowerCase();
    const rows = await ctx.db.query("emailNotifications").order("desc").take(200);
    const match = rows.find((row) => {
      if (to && row.to.toLowerCase() !== to) return false;
      if (args.template && row.template !== args.template) return false;
      if (args.afterCreatedAt !== undefined && row.createdAt < args.afterCreatedAt) return false;
      return true;
    });
    if (!match) return null;
    return {
      id: match._id,
      template: match.template,
      status: match.status,
      to: match.to,
      cc: match.cc ?? [],
      subject: match.subject,
      resendId: match.resendId,
      error: match.error,
      createdAt: match.createdAt,
      sentAt: match.sentAt,
    };
  },
});

export const getInvoiceApprovalState = query({
  args: { token: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      invoiceId: v.id("invoices"),
      invoiceNumber: v.string(),
      clientApprovalStatus: v.union(
        v.literal("pending"),
        v.literal("approved"),
        v.literal("changes_requested"),
      ),
      publicApprovalToken: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice?.publicApprovalToken) return null;
    return {
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      clientApprovalStatus: invoice.clientApprovalStatus ?? "pending",
      publicApprovalToken: invoice.publicApprovalToken,
    };
  },
});

/**
 * Test-only: create invite + enqueue real Resend delivery to a delivered+ address.
 */
export const sendInviteEmail = mutation({
  args: {
    email: v.string(),
    organizationId: v.optional(v.string()),
  },
  returns: v.object({
    email: v.string(),
    token: v.string(),
    url: v.string(),
    invitationId: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    if (!email.endsWith("@arborlive.test") && !email.endsWith("@resend.dev")) {
      throw new Error("sendInviteEmail requires an @arborlive.test (mock) or @resend.dev address.");
    }
    const now = Date.now();
    const expiresAt = now + 14 * 24 * 60 * 60 * 1000;

    let organizationId = args.organizationId?.trim() || "";
    if (!organizationId) {
      const existingOrg = await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "organization",
        where: [{ field: "slug", value: "arbor-live" }],
      });
      organizationId = getId(existingOrg) ?? "";
    }
    if (!organizationId) throw new Error("Arbor Live organization not found.");

    // Prefer a real Better Auth user as inviter so getInviterName can resolve.
    const adminUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: "e2e-admin@arborlive.test" }],
    });
    const inviterId = getId(adminUser);
    if (!inviterId) {
      throw new Error("e2e-admin@arborlive.test missing; run ensureAdmin first.");
    }

    const created = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "invitation",
        data: {
          organizationId,
          email,
          role: "member",
          status: "pending",
          expiresAt,
          createdAt: now,
          inviterId,
        },
      },
    });
    const invitationId = getId(created);
    if (!invitationId) throw new Error("Failed to create invitation.");

    await scheduleUserInviteEmail(ctx, {
      invitationId,
      email,
      organizationId,
      role: "member",
      inviterId,
      expiresAt,
      isExistingUser: false,
      resendKey: `e2e:${now}`,
    });

    const pending = await ctx.db
      .query("pendingUserInvites")
      .withIndex("by_invitationId", (q) => q.eq("invitationId", invitationId))
      .unique();
    if (!pending) throw new Error("Pending invite token missing after schedule.");

    return {
      email,
      invitationId,
      token: pending.token,
      url: inviteAcceptUrl(pending.token),
    };
  },
});

/**
 * Test-only: enqueue a lightweight smoke email through the normal queue → Resend path.
 */
export const enqueueSmokeEmail = mutation({
  args: {
    to: v.string(),
    subject: v.optional(v.string()),
  },
  returns: v.object({ notificationId: v.id("emailNotifications") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const to = args.to.trim().toLowerCase();
    if (!to.endsWith("@arborlive.test") && !to.endsWith("@resend.dev")) {
      throw new Error("enqueueSmokeEmail requires an @arborlive.test (mock) or @resend.dev address.");
    }
    const subject = args.subject?.trim() || `E2E smoke ${Date.now()}`;
    const notificationId = await enqueueEmail(ctx, {
      template: "email_verification",
      to,
      subject,
      idempotencyKey: `e2e_smoke:${to}:${Date.now()}`,
      payload: {
        verificationUrl: "http://localhost:3000/sign-in",
        recipientEmail: to,
      },
    });
    if (!notificationId) throw new Error("Failed to queue smoke email.");
    return { notificationId };
  },
});

/**
 * Test-only: run the real client booking-email enqueue paths for a seeded
 * request ("Request received", then "Your quote is ready") so the booking
 * thread shows both outbound messages.
 */
export const enqueueBookingEmails = mutation({
  args: { requestId: v.id("eventRequests"), invoiceId: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const request = await ctx.db.get(args.requestId);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!request || !invoice) throw new Error("Request or invoice not found.");
    // Without a public token both enqueues return early, so the helper would half-succeed.
    if (!request.publicToken) throw new Error("Seeded request needs a publicToken.");
    await scheduleBookingRequestReceivedEmail(ctx, request);
    const clientReadyMessage = invoice.clientReadyMessage?.trim() || "Your quote is ready to review.";
    const clientReviewReadyAt = invoice.clientReviewReadyAt ?? Date.now();
    await ctx.db.patch(invoice._id, { clientReadyMessage, clientReviewReadyAt });
    await scheduleBookingQuoteReadyEmail(ctx, {
      request,
      invoice: { ...invoice, clientReadyMessage, clientReviewReadyAt },
    });
    return null;
  },
});

/**
 * Test-only: queue a mention email whose recipient account also gets an
 * in-app notification linking to `path`. With `debounceMs`, the notification
 * stays pending (hidden) until the window closes.
 */
export const enqueueInAppNotificationEmail = mutation({
  args: {
    to: v.string(),
    path: v.string(),
    title: v.optional(v.string()),
    debounceMs: v.optional(v.number()),
    /**
     * Another in-app template (default: a comment mention emailed through the
     * queue). Non-mention templates are recorded straight into the bell with
     * date + venue, without an email.
     */
    template: v.optional(emailTemplateValue),
    dateRangeLabel: v.optional(v.string()),
    venueName: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const to = args.to.trim().toLowerCase();
    if (!to.endsWith("@arborlive.test")) {
      throw new Error("enqueueInAppNotificationEmail requires an @arborlive.test address.");
    }
    const nonce = Date.now();
    const url = `${SITE_URL}${args.path}`;
    const subject = args.title?.trim() || `You were mentioned: E2E ${nonce}`;
    const idempotencyKey = `e2e_in_app:${to}:${nonce}`;
    const debounce =
      args.debounceMs !== undefined
        ? { key: `e2e_in_app:${to}`, delayMs: args.debounceMs }
        : undefined;

    if (args.template && args.template !== "comment_mention") {
      // Other templates go straight to the bell: building a full email payload
      // per template isn't worth it for a seed. Every link field the in-app
      // mapping reads is set, so any in-app template gets its click-through.
      const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
        model: "user",
        where: [{ field: "email", value: to }],
      });
      const userId = getId(user);
      if (!userId) throw new Error("User not found.");
      await recordInAppNotification(ctx, {
        userId,
        template: args.template,
        subject,
        idempotencyKey,
        debounce,
        payload: {
          eventUrl: url,
          reviewUrl: url,
          invoiceUrl: url,
          portalUrl: url,
          reportUrl: url,
          requestsUrl: url,
          dashboardUrl: url,
          dashboardUsersUrl: url,
          onboardingUrl: url,
          signUrl: url,
          payeeSettingsUrl: url,
          albumPortalUrl: url,
          showUrl: url,
          url,
          dateRangeLabel: args.dateRangeLabel,
          venueName: args.venueName,
        },
      });
      return null;
    }

    const email = {
      template: "comment_mention" as const,
      to,
      subject,
      idempotencyKey,
      payload: {
        authorName: "E2E Bot",
        subjectKindLabel: "Damage report",
        subjectTitle: "E2E",
        contextRows: [],
        commentSnippet: "Can you take a look?",
        url,
        ctaLabel: "Open",
      },
    };
    if (debounce) {
      await enqueueDebouncedEmail(ctx, {
        ...email,
        debounceKey: debounce.key,
        debounceMs: debounce.delayMs,
      });
    } else {
      await enqueueEmail(ctx, email);
    }
    return null;
  },
});

/** Test-only: delete a user's notification-center rows (bounded batch). */
export const clearNotifications = mutation({
  args: { email: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email.trim().toLowerCase() }],
    });
    const userId = getId(user);
    if (!userId) throw new Error("User not found.");
    let deleted = 0;
    for (const status of ["pending", "delivered"] as const) {
      const rows = await ctx.db
        .query("notifications")
        .withIndex("by_userId_and_status_and_createdAt", (q) =>
          q.eq("userId", userId).eq("status", status),
        )
        .take(200);
      for (const row of rows) {
        await ctx.db.delete(row._id);
        deleted += 1;
      }
    }
    return deleted;
  },
});

/** Test-only: forget a user's Home Screen install and nudge so the flow can rerun. */
export const resetAppInstall = mutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email.trim().toLowerCase() }],
    });
    const userId = getId(user);
    if (!userId) throw new Error("User not found.");
    const installs = await ctx.db
      .query("appInstalls")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(10);
    for (const row of installs) await ctx.db.delete(row._id);
    const nudges = await ctx.db
      .query("notifications")
      .withIndex("by_userId_and_dedupeKey", (q) =>
        q.eq("userId", userId).eq("dedupeKey", "app_install"),
      )
      .take(10);
    for (const row of nudges) await ctx.db.delete(row._id);
    return null;
  },
});

/** Test-only: register a push device so delivery can be exercised without a browser. */
export const seedPushSubscription = mutation({
  args: { email: v.string(), endpoint: v.string(), p256dh: v.string(), auth: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email.trim().toLowerCase() }],
    });
    const userId = getId(user);
    if (!userId) throw new Error("User not found.");
    await ctx.db.insert("pushSubscriptions", {
      userId,
      endpoint: args.endpoint,
      p256dh: args.p256dh,
      auth: args.auth,
      createdAt: Date.now(),
    });
    return null;
  },
});

/** Test-only: push devices registered for a user (endpoints only). */
export const listPushEndpoints = query({
  args: { email: v.string() },
  returns: v.array(v.string()),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: args.email.trim().toLowerCase() }],
    });
    const userId = getId(user);
    if (!userId) return [];
    const rows = await ctx.db
      .query("pushSubscriptions")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(20);
    return rows.map((row) => row.endpoint);
  },
});

/**
 * Test-only: ensure a Better Auth user plus a profile phone so contact surfaces
 * that resolve leads by `events.eventManagerUserId` / `dayOfLeadUserId` find a
 * complete name/email/phone. Emails follow the prunable `e2e.*` pattern.
 */
async function ensureE2eContactUser(
  ctx: MutationCtx,
  args: { name: string; email: string; phone: string },
): Promise<string> {
  const email = args.email.trim().toLowerCase();
  const now = Date.now();
  const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  });
  let userId = getId(existingUser);
  if (!existingUser) {
    const created = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "user",
        data: {
          name: args.name,
          email,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
          role: "user",
        },
      },
    });
    userId = getId(created);
  }
  if (!userId) throw new Error("Unable to resolve e2e contact user id.");

  const existingProfile = await ctx.db
    .query("userAdminProfiles")
    .withIndex("by_userId", (q) => q.eq("userId", userId!))
    .unique();
  if (existingProfile) {
    await ctx.db.patch(existingProfile._id, { phone: args.phone, updatedAt: now });
  } else {
    await ctx.db.insert("userAdminProfiles", {
      userId,
      status: "active",
      phone: args.phone,
      createdAt: now,
      updatedAt: now,
    });
  }
  return userId;
}

export const seedCrewedEventWithSchedule = mutation({
  args: {
    title: v.optional(v.string()),
    /**
     * Also seed the venue + event-manager contact that
     * `assertTraineeIntroReady` requires before a trainee can be assigned.
     */
    traineeReady: v.optional(v.boolean()),
    /** Event lifecycle status; defaults to tentative (no public event page). */
    status: v.optional(eventStatusValue),
    /** Adds a published marketing design with this caption (website-visible). */
    marketingCaption: v.optional(v.string()),
    /** Poster for that design; an http(s) URL is stored as-is. */
    marketingImageUrl: v.optional(v.string()),
    /** Seeds one open artist position on the event. */
    openPosition: v.optional(v.boolean()),
    /** Also seeds an open "Opener" (live band) position, for multi-slot bills. */
    openerPosition: v.optional(v.boolean()),
    /** Days from today (default 16), and Pacific `HH:mm` show times (default 18:00–22:00). */
    daysAhead: v.optional(v.number()),
    startTime: v.optional(v.string()),
    endTime: v.optional(v.string()),
    /** Adds a one-hour "Early setup" section before setup. */
    earlySetup: v.optional(v.boolean()),
    /** Adds a 3:00–4:30 PM setup section this many days before the event, on another night. */
    setupDaysBefore: v.optional(v.number()),
    /** Marks the event as overtime (crew paid 1.5×, then double time). */
    otPremium: v.optional(v.boolean()),
  },
  returns: v.object({
    eventId: v.id("events"),
    title: v.string(),
    path: v.string(),
    schedulePath: v.string(),
    blockIds: v.array(v.id("eventScheduleBlocks")),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const window = futureEventWindow(args.daysAhead ?? 16);
    const startAt = args.startTime
      ? pacificDateAndTimeToMs(window.dateKey, args.startTime)!
      : window.startAt;
    let endAt = args.endTime ? pacificDateAndTimeToMs(window.dateKey, args.endTime)! : window.endAt;
    if (endAt <= startAt) endAt = addPacificCalendarDays(endAt, 1);
    const title = args.title?.trim() || `E2E Seeded Event ${now}`;
    const eventId = await ctx.db.insert("events", {
      title,
      status: args.status ?? "tentative",
      visibility: "public",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      // Match crew discipline names used by availability filtering.
      teamsInterested: ["Sound"],
      ...(args.otPremium ? { otPremium: true } : {}),
      createdAt: now,
      updatedAt: now,
    });

    const showStart = startAt;
    const showEnd = endAt;
    const setupStart = showStart - 2 * 60 * 60 * 1000;
    const setupEnd = showStart;
    const strikeStart = showEnd;
    const strikeEnd = showEnd + 60 * 60 * 1000;
    const blocks = [
      ...(args.earlySetup
        ? [
            {
              blockType: "setup" as const,
              label: "Early setup",
              startsAt: setupStart - 60 * 60 * 1000,
              endsAt: setupStart,
            },
          ]
        : []),
      { blockType: "setup" as const, label: "Setup", startsAt: setupStart, endsAt: setupEnd },
      { blockType: "show" as const, label: "Show", startsAt: showStart, endsAt: showEnd },
      { blockType: "strike" as const, label: "Strike", startsAt: strikeStart, endsAt: strikeEnd },
      ...(args.setupDaysBefore
        ? [
            {
              blockType: "setup" as const,
              label: "Setup",
              startsAt: pacificDateAndTimeToMs(addDaysToDateKey(window.dateKey, -args.setupDaysBefore), "15:00")!,
              endsAt: pacificDateAndTimeToMs(addDaysToDateKey(window.dateKey, -args.setupDaysBefore), "16:30")!,
            },
          ]
        : []),
    ];
    const blockIds: Id<"eventScheduleBlocks">[] = [];
    for (const block of blocks) {
      const blockId = await ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType: block.blockType,
        label: block.label,
        dayIndex: 0,
        startsAt: block.startsAt,
        endsAt: block.endsAt,
        createdAt: now,
        updatedAt: now,
      });
      blockIds.push(blockId);
    }

    if (args.marketingCaption) {
      await ctx.db.insert("eventMarketingDesigns", {
        eventId,
        status: "published",
        caption: args.marketingCaption,
        imageUrl: args.marketingImageUrl,
        createdByUserId: "e2e",
        createdAt: now,
        updatedAt: now,
      });
    }

    if (args.openPosition) {
      await ctx.db.insert("eventArtistNeeds", {
        eventId,
        sortOrder: now,
        label: "Headliner",
        artistTypes: [],
        genres: "indie, jazz",
        status: "open",
        createdByUserId: "e2e",
        createdAt: now,
        updatedAt: now,
      });
    }
    if (args.openerPosition) {
      await ctx.db.insert("eventArtistNeeds", {
        eventId,
        sortOrder: now + 1,
        label: "Opener",
        artistTypes: ["band"],
        status: "open",
        createdByUserId: "e2e",
        createdAt: now,
        updatedAt: now,
      });
    }

    if (args.traineeReady) {
      const venueName = `E2E Trainee Venue ${now}`;
      const venueId = await ctx.db.insert("venues", {
        name: venueName,
        path: venueName,
        kind: "indoor",
        venueType: "Test Venue",
        address: "450 Serra Mall, Stanford, CA 94305",
        createdAt: now,
        updatedAt: now,
      });
      const managerUserId = await ensureE2eContactUser(ctx, {
        name: "E2E Event Manager",
        email: `e2e.manager.${now}@arborlive.test`,
        phone: "6505550100",
      });
      await ctx.db.patch(eventId, {
        venueId,
        venueName,
        eventManagerUserId: managerUserId,
        updatedAt: now,
      });
    }

    return {
      eventId,
      title,
      path: `/dashboard/events/${eventId}`,
      schedulePath: `/dashboard/events/${eventId}/schedule`,
      blockIds,
    };
  },
});

/**
 * Test-only: a public, listable show so Playwright can hit `/events/:id`
 * (newsletter + calendar section, per-event ICS).
 */
export const seedPublicShowPage = mutation({
  args: {
    title: v.optional(v.string()),
  },
  returns: v.object({
    eventId: v.id("events"),
    title: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const { startAt, endAt } = futureEventWindow(21);
    const title = args.title?.trim() || `E2E Public Show ${now}`;
    const eventId = await ctx.db.insert("events", {
      title,
      status: "ready",
      visibility: "public",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Memorial Church",
      eventType: "Crewed Event",
      createdAt: now,
      updatedAt: now,
    });
    return {
      eventId,
      title,
      path: `/events/${eventId}`,
    };
  },
});

export const seedApprovablePublicQuote = mutation({
  args: {
    clientGroupName: v.optional(v.string()),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    invoiceNumber: v.string(),
    publicApprovalToken: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    return await insertPendingPublicQuote(ctx, args);
  },
});

/**
 * Test-only: approved quote linked to an event (payment proof eligible).
 */
export const seedApprovedQuoteWithLinkedEvent = mutation({
  args: {
    clientGroupName: v.optional(v.string()),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    invoiceNumber: v.string(),
    publicApprovalToken: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const { startAt, endAt } = futureEventWindow(12);
    const publicApprovalToken = makeToken();
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: args.clientGroupName?.trim() || "E2E Paid Client",
      clientContactName: "E2E Contact",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 100,
      totalUsd: 100,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      publicApprovalToken,
      publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Approved Line",
      quantity: 1,
      rateUsd: 100,
      amountUsd: 100,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: `E2E Payment Event ${now}`,
      status: "ready",
      visibility: "public",
      publicToken: makeToken(),
      invoiceId,
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });
    return {
      invoiceId,
      eventId,
      invoiceNumber,
      publicApprovalToken,
      path: `/event/${publicApprovalToken}`,
    };
  },
});

/**
 * Test-only: a client-approved invoice whose due date passed `dueDaysAgo` days
 * ago, after an event that ended 40 days ago. `firstFinalizedDaysAgo` records an
 * earlier final version (finalized, then reopened); `finalizedDaysAgo` leaves it
 * finalized now, so payment is open.
 */
export const seedPastDueInvoice = mutation({
  args: {
    clientGroupName: v.string(),
    dueDaysAgo: v.number(),
    firstFinalizedDaysAgo: v.optional(v.number()),
    finalizedDaysAgo: v.optional(v.number()),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    invoiceNumber: v.string(),
    dueDate: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const dueDate = pacificDateKey(addPacificCalendarDays(now, -args.dueDaysAgo));
    const publicApprovalToken = makeToken();
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: pacificDateKey(addPacificCalendarDays(now, -70)),
      dueDate,
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: args.clientGroupName,
      clientContactName: "E2E Contact",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 200,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 200,
      totalUsd: 200,
      clientApprovalStatus: "approved",
      approvedAt: now - 70 * day,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      ...(args.finalizedDaysAgo != null
        ? { billingFinalizedAt: now - args.finalizedDaysAgo * day, billingFinalizedByName: "E2E Admin" }
        : {}),
      publicApprovalToken,
      publicApprovalTokenExpiresAt: now + 14 * day,
      createdAt: now - 70 * day,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Past Due Line",
      quantity: 1,
      rateUsd: 200,
      amountUsd: 200,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("events", {
      title: `E2E Past Due Event ${now}`,
      status: "ready",
      visibility: "public",
      publicToken: makeToken(),
      invoiceId,
      startAt: now - 40 * day - 4 * 60 * 60 * 1000,
      endAt: now - 40 * day,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now - 70 * day,
      updatedAt: now,
    });
    const invoice = await ctx.db.get(invoiceId);
    const snapshot = await snapshotInvoice(ctx, invoice!);
    await recordInvoiceRevision(ctx, invoiceId, snapshot, { kind: "approved", at: now - 70 * day });
    if (args.firstFinalizedDaysAgo != null) {
      await recordInvoiceRevision(ctx, invoiceId, snapshot, { kind: "final", at: now - args.firstFinalizedDaysAgo * day });
    }
    if (args.finalizedDaysAgo != null && args.finalizedDaysAgo !== args.firstFinalizedDaysAgo) {
      await recordInvoiceRevision(ctx, invoiceId, snapshot, { kind: "final", at: now - args.finalizedDaysAgo * day });
    }
    return { invoiceId, invoiceNumber, dueDate, path: `/event/${publicApprovalToken}` };
  },
});

/**
 * Test-only: one approved invoice per payment state, for the Payments tab, the
 * invoice list and the Ops Center: waiting, past due (day 5 and day 29),
 * overdue (day 31 and a year old, outside the 90-day event window), an
 * estimate whose payment isn't open yet, an approved quote ready to finalize,
 * and one received. Names carry `label` so a spec can find its own rows.
 */
export const seedPaymentTrackingSet = mutation({
  args: { label: v.string() },
  returns: v.array(
    v.object({ name: v.string(), invoiceId: v.id("invoices"), invoiceNumber: v.string() }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const cases: {
      name: string;
      totalUsd: number;
      dueInDays?: number;
      open: boolean;
      eventEndedDaysAgo: number;
      paidDaysAgo?: number;
    }[] = [
      { name: "waiting", totalUsd: 1200, dueInDays: 14, open: true, eventEndedDaysAgo: 3 },
      { name: "past-due-5", totalUsd: 800, dueInDays: -5, open: true, eventEndedDaysAgo: 30 },
      { name: "past-due-29", totalUsd: 640, dueInDays: -29, open: true, eventEndedDaysAgo: 60 },
      { name: "overdue-31", totalUsd: 500, dueInDays: -31, open: true, eventEndedDaysAgo: 70 },
      { name: "overdue-year-old", totalUsd: 950, dueInDays: -380, open: true, eventEndedDaysAgo: 400 },
      { name: "not-open-estimate", totalUsd: 2100, dueInDays: 20, open: false, eventEndedDaysAgo: -20 },
      { name: "ready-to-finalize", totalUsd: 760, dueInDays: undefined, open: false, eventEndedDaysAgo: 2 },
      { name: "received", totalUsd: 430, dueInDays: -10, open: true, eventEndedDaysAgo: 25, paidDaysAgo: 4 },
    ];
    const out: { name: string; invoiceId: Id<"invoices">; invoiceNumber: string }[] = [];
    for (const c of cases) {
      const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
      const eventEnd = now - c.eventEndedDaysAgo * day;
      const invoiceId = await ctx.db.insert("invoices", {
        invoiceNumber,
        status: "finalized",
        issueDate: pacificDateKey(addPacificCalendarDays(eventEnd, -14)),
        ...(c.dueInDays !== undefined
          ? { dueDate: pacificDateKey(addPacificCalendarDays(now, c.dueInDays)) }
          : {}),
        managerUserId: "e2e-manager",
        managerName: "E2E Admin",
        managerEmail: "e2e-admin@arborlive.test",
        clientGroupName: `${args.label} ${c.name}`,
        clientContactName: "E2E Contact",
        clientEmail: "e2e-client@example.com",
        equipmentPricingMode: "nonSubsidized",
        crewRateMode: "normal",
        discountType: "amount",
        discountValue: 0,
        discountAmountUsd: 0,
        equipmentSubtotalUsd: c.totalUsd,
        externalRentalsSubtotalUsd: 0,
        artistsSubtotalUsd: 0,
        crewSubtotalUsd: 0,
        feesSubtotalUsd: 0,
        subtotalUsd: c.totalUsd,
        totalUsd: c.totalUsd,
        clientApprovalStatus: "approved",
        approvedAt: eventEnd - 30 * day,
        clientApprovalSignedName: "E2E Signer",
        clientIsPaymentSubmitter: true,
        ...(c.open ? { billingFinalizedAt: eventEnd + day } : {}),
        ...(c.paidDaysAgo !== undefined
          ? { paymentReceivedAt: now - c.paidDaysAgo * day, paymentReceivedByUserId: "e2e-manager" }
          : {}),
        publicApprovalToken: makeToken(),
        publicApprovalTokenExpiresAt: now + 14 * day,
        createdAt: eventEnd - 30 * day,
        updatedAt: now,
      });
      await ctx.db.insert("events", {
        title: `${args.label} ${c.name} show`,
        status: "ready",
        visibility: "internal",
        invoiceId,
        startAt: eventEnd - 4 * 60 * 60 * 1000,
        endAt: eventEnd,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: false,
        createdAt: eventEnd - 30 * day,
        updatedAt: now,
      });
      out.push({ name: c.name, invoiceId, invoiceNumber });
    }
    return out;
  },
});

/**
 * Test-only: a client-approved quote with a discount and stamped crew lines
 * (crew names in the labels). Approved at $1,000 − $40 = $960, with its
 * approved version pinned, and still an estimate so the editor can change it.
 * `crewName` lets a spec stress long names in the approved-change dialog.
 */
export const seedApprovedQuoteWithDiscountAndCrew = mutation({
  args: {
    clientGroupName: v.optional(v.string()),
    crewName: v.optional(v.string()),
  },
  returns: v.object({ invoiceId: v.id("invoices"), invoiceNumber: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const crewName = args.crewName?.trim() || "E2E Crew Member";
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "draft",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: args.clientGroupName?.trim() || "E2E Discount Client",
      clientContactName: "E2E Contact",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 40,
      discountAmountUsd: 40,
      equipmentSubtotalUsd: 0,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 440,
      crewSubtotalUsd: 560,
      feesSubtotalUsd: 0,
      subtotalUsd: 1000,
      totalUsd: 960,
      clientApprovalStatus: "approved",
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      publicApprovalToken: makeToken(),
      publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });
    const lines = [
      { section: "artist" as const, label: "E2E House Band", quantity: 1, rateUsd: 440 },
      {
        section: "crew" as const,
        label: `Load-in — Sound (${crewName} (Lead))`,
        quantity: 10,
        rateUsd: 40,
        memberCount: 2,
        performanceHours: 5,
      },
      {
        section: "crew" as const,
        label: `Show — Sound (${crewName})`,
        quantity: 4,
        rateUsd: 40,
        memberCount: 1,
        performanceHours: 4,
      },
    ];
    for (const [order, line] of lines.entries()) {
      await ctx.db.insert("invoiceLineItems", {
        invoiceId,
        order,
        ...line,
        amountUsd: line.quantity * line.rateUsd,
        ...(line.section === "crew" ? { crewSource: "manual" as const } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }
    const invoice = await ctx.db.get(invoiceId);
    if (!invoice) throw new Error("Seeded invoice vanished.");
    const snapshot = await snapshotInvoice(ctx, invoice);
    const { revisionId } = await recordInvoiceRevision(ctx, invoiceId, snapshot, {
      kind: "approved",
      at: now - 60_000,
      actorName: "E2E Signer",
    });
    await ctx.db.patch(invoiceId, { approvedRevisionId: revisionId, approvedTotalUsd: snapshot.totalUsd });
    return { invoiceId, invoiceNumber };
  },
});

/**
 * Test-only: submitted booking request ready for staff convert.
 */
export const seedSubmittedBookingRequest = mutation({
  args: {
    eventName: v.optional(v.string()),
    status: v.optional(
      v.union(
        v.literal("submitted"),
        v.literal("action_required"),
        v.literal("pending_client"),
        v.literal("converted"),
        v.literal("declined"),
      ),
    ),
  },
  returns: v.object({
    requestId: v.id("eventRequests"),
    requestNumber: v.string(),
    publicToken: v.string(),
    path: v.string(),
    trackPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const seeded = await insertSubmittedBookingRequest(ctx, args.eventName);
    if (args.status && args.status !== "submitted") {
      const now = Date.now();
      const patch: {
        status: typeof args.status;
        updatedAt: number;
        declinedAt?: number;
        declineReasonCode?: "capacity";
        reviewedAt?: number;
        reviewedByUserId?: string;
        convertedAt?: number;
      } = { status: args.status, updatedAt: now };
      if (args.status === "declined") {
        patch.declinedAt = now;
        patch.declineReasonCode = "capacity";
      }
      if (args.status === "action_required" || args.status === "pending_client") {
        patch.reviewedAt = now;
        patch.reviewedByUserId = "e2e-manager";
      }
      if (args.status === "converted") {
        patch.reviewedAt = now;
        patch.reviewedByUserId = "e2e-manager";
        patch.convertedAt = now;
      }
      await ctx.db.patch(seeded.requestId, patch);
    }
    return {
      requestId: seeded.requestId,
      requestNumber: seeded.requestNumber,
      publicToken: seeded.publicToken,
      path: `/dashboard/ops-center/requests/${seeded.requestId}`,
      trackPath: `/request/track/${seeded.publicToken}`,
    };
  },
});

/**
 * Test-only: converted booking request with quote already on the request track portal.
 * Avoids the heavy invoice-editor UI path that flakes under anonymous CI Convex limits.
 */
/**
 * Crew lines shaped like the invoice editor saves them (one per shift, labeled
 * `[Day N — ]Section — Role (Person)`), plus one hand-entered people × hours
 * row. Headcount changes by phase: 4 on load-in, 2 on the show, 3 on strike.
 */
function e2eCrewQuoteLines(layout: "single_day" | "multi_day") {
  const lead = "Maximiliano Fernández-Castellanos (Lead)";
  const phases: Array<{ label: string; hours: number; rateUsd: number }> = [
    { label: `Load-in — Sound engineer (${lead})`, hours: 3, rateUsd: 35 },
    { label: "Load-in — Sound engineer (Priya Natarajan)", hours: 3, rateUsd: 25 },
    { label: "Load-in — Stagehand (Jordan Lee)", hours: 3, rateUsd: 22 },
    { label: "Load-in — Stagehand (Open slot)", hours: 3, rateUsd: 22 },
    { label: `Show — Sound engineer (${lead})`, hours: 4.5, rateUsd: 35 },
    { label: "Show — Lighting tech (Sam Okafor)", hours: 4.5, rateUsd: 25 },
    { label: "Strike — Sound engineer (Priya Natarajan)", hours: 2, rateUsd: 25 },
    { label: "Strike — Stagehand (Jordan Lee)", hours: 2, rateUsd: 22 },
    { label: "Strike — Stagehand (Open slot)", hours: 2, rateUsd: 22 },
  ];
  const days = layout === "multi_day" ? ["Day 1 — ", "Day 2 — "] : [""];
  const lines: Array<{
    label: string;
    quantity: number;
    rateUsd: number;
    amountUsd: number;
    memberCount?: number;
    performanceHours?: number;
    crewSource?: "manual";
  }> = [];
  for (const prefix of days) {
    for (const phase of phases) {
      lines.push({
        label: `${prefix}${phase.label}`,
        quantity: phase.hours,
        rateUsd: phase.rateUsd,
        amountUsd: Number((phase.hours * phase.rateUsd).toFixed(2)),
      });
    }
  }
  lines.push({
    label: "Extra hands for load-out",
    quantity: 3,
    rateUsd: 22,
    amountUsd: 66,
    memberCount: 2,
    performanceHours: 1.5,
    crewSource: "manual",
  });
  return lines;
}

export const seedBookingReadyForTrackApprove = mutation({
  args: {
    eventName: v.optional(v.string()),
    /** Bill a realistic, phased crew section on the quote. */
    crew: v.optional(v.union(v.literal("single_day"), v.literal("multi_day"))),
  },
  returns: v.object({
    requestId: v.id("eventRequests"),
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    requestNumber: v.string(),
    publicToken: v.string(),
    trackPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const seeded = await insertSubmittedBookingRequest(ctx, args.eventName);
    const crewLines = args.crew ? e2eCrewQuoteLines(args.crew) : [];
    const crewSubtotalUsd = Number(crewLines.reduce((sum, line) => sum + line.amountUsd, 0).toFixed(2));
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: seeded.eventName,
      clientContactName: "E2E Requester",
      clientEmail: "e2e.requester@stanford.edu",
      clientPhone: "6505550100",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd,
      feesSubtotalUsd: 0,
      subtotalUsd: 100 + crewSubtotalUsd,
      totalUsd: 100 + crewSubtotalUsd,
      clientApprovalStatus: "pending",
      sourceEventRequestId: seeded.requestId,
      clientReviewReadyAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Track Quote Line",
      quantity: 1,
      rateUsd: 100,
      amountUsd: 100,
      createdAt: now,
      updatedAt: now,
    });
    for (const [index, line] of crewLines.entries()) {
      await ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "crew",
        order: index + 1,
        ...line,
        createdAt: now,
        updatedAt: now,
      });
    }
    const eventId = await ctx.db.insert("events", {
      title: seeded.eventName,
      status: "tentative",
      visibility: "public",
      publicToken: makeToken(),
      startAt: seeded.startAt,
      endAt: seeded.endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      category: "Concert / Showcase",
      host: "E2E Test Org",
      expectedTurnout: 80,
      invoiceId,
      sourceEventRequestId: seeded.requestId,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(seeded.requestId, {
      status: "pending_client",
      convertedEventId: eventId,
      convertedEventIds: [eventId],
      linkedInvoiceId: invoiceId,
      reviewedByUserId: "e2e-manager",
      reviewedAt: now,
      updatedAt: now,
    });
    return {
      requestId: seeded.requestId,
      invoiceId,
      eventId,
      requestNumber: seeded.requestNumber,
      publicToken: seeded.publicToken,
      trackPath: `/request/track/${seeded.publicToken}`,
    };
  },
});

/**
 * Test-only: booking request whose quote the client already approved.
 * Request status is terminal `converted`.
 */
export const seedBookingClientApproved = mutation({
  args: {
    eventName: v.optional(v.string()),
  },
  returns: v.object({
    requestId: v.id("eventRequests"),
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    requestNumber: v.string(),
    publicToken: v.string(),
    trackPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const seeded = await insertSubmittedBookingRequest(ctx, args.eventName);
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: seeded.eventName,
      clientContactName: "E2E Requester",
      clientEmail: "e2e.requester@stanford.edu",
      clientPhone: "6505550100",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 100,
      totalUsd: 100,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now,
      clientApprovalSignedName: "E2E Approver",
      clientIsPaymentSubmitter: true,
      sourceEventRequestId: seeded.requestId,
      clientReviewReadyAt: now - 60_000,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Approved Quote Line",
      quantity: 1,
      rateUsd: 100,
      amountUsd: 100,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: seeded.eventName,
      status: "logistics",
      visibility: "public",
      publicToken: makeToken(),
      startAt: seeded.startAt,
      endAt: seeded.endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      category: "Concert / Showcase",
      host: "E2E Test Org",
      expectedTurnout: 80,
      invoiceId,
      sourceEventRequestId: seeded.requestId,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(seeded.requestId, {
      status: "converted",
      convertedEventId: eventId,
      convertedEventIds: [eventId],
      linkedInvoiceId: invoiceId,
      reviewedByUserId: "e2e-manager",
      reviewedAt: now,
      convertedAt: now,
      updatedAt: now,
    });
    return {
      requestId: seeded.requestId,
      invoiceId,
      eventId,
      requestNumber: seeded.requestNumber,
      publicToken: seeded.publicToken,
      trackPath: `/request/track/${seeded.publicToken}`,
    };
  },
});
/**
 * Test-only: a completed (ended) event linked to a finalized invoice, with a
 * public photo album, for the post-event portal section (album link + feedback
 * form). `portal` selects which public portal the invoice is reachable through.
 */
export const seedPastLinkedEventForFeedback = mutation({
  args: {
    portal: v.optional(v.union(v.literal("quote"), v.literal("request"))),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    invoiceNumber: v.string(),
    path: v.string(),
    albumShareUrl: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const portal = args.portal ?? "quote";
    const now = Date.now();
    const { startAt, endAt } = futureEventWindow(-2);
    const albumShareUrl = `https://photos.arbor.st/share/e2e-${makeInvoiceSuffix()}`;

    const insertEventAndAlbum = async (invoiceId: Id<"invoices">) => {
      const eventId = await ctx.db.insert("events", {
        title: `E2E Past Event ${now}`,
        status: "completed",
        visibility: "public",
        publicToken: makeToken(),
        invoiceId,
        startAt,
        endAt,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: true,
        venueName: "E2E Past Venue",
        eventType: "Crewed Event",
        teamsInterested: ["Sound"],
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("immichAlbumLinks", {
        entityType: "event",
        entityId: eventId,
        immichAlbumId: `e2e-album-${eventId}`,
        albumName: "E2E Past Event Album",
        shareUrl: albumShareUrl,
        createdAt: now,
        updatedAt: now,
      });
      return eventId;
    };

    if (portal === "quote") {
      const publicApprovalToken = makeToken();
      const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
      const invoiceId = await ctx.db.insert("invoices", {
        invoiceNumber,
        status: "finalized",
        issueDate: new Date(now).toISOString().slice(0, 10),
        managerUserId: "e2e-manager",
        managerName: "E2E Admin",
        managerEmail: "e2e-admin@arborlive.test",
        clientGroupName: "E2E Past Client",
        clientContactName: "E2E Contact",
        clientEmail: "e2e-client@example.com",
        equipmentPricingMode: "nonSubsidized",
        crewRateMode: "normal",
        discountType: "amount",
        discountValue: 0,
        discountAmountUsd: 0,
        equipmentSubtotalUsd: 100,
        externalRentalsSubtotalUsd: 0,
        artistsSubtotalUsd: 0,
        crewSubtotalUsd: 0,
        feesSubtotalUsd: 0,
        subtotalUsd: 100,
        totalUsd: 100,
        clientApprovalStatus: "approved",
        // Seeds are settled invoices: payment is open (#406).
        billingFinalizedAt: Date.now(),
        approvedAt: now - 60_000,
        clientApprovalSignedName: "E2E Signer",
        clientIsPaymentSubmitter: true,
        publicApprovalToken,
        publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
        clientReviewReadyAt: now - 24 * 60 * 60 * 1000,
        createdAt: now,
        updatedAt: now,
      });
      const eventId = await insertEventAndAlbum(invoiceId);
      return {
        invoiceId,
        eventId,
        invoiceNumber,
        path: `/event/${publicApprovalToken}`,
        albumShareUrl,
      };
    }

    const seeded = await insertSubmittedBookingRequest(ctx);
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: seeded.eventName,
      clientContactName: "E2E Requester",
      clientEmail: "e2e.requester@stanford.edu",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 100,
      totalUsd: 100,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      sourceEventRequestId: seeded.requestId,
      clientReviewReadyAt: now - 24 * 60 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await insertEventAndAlbum(invoiceId);
    await ctx.db.patch(seeded.requestId, {
      status: "converted",
      convertedEventId: eventId,
      convertedEventIds: [eventId],
      linkedInvoiceId: invoiceId,
      reviewedByUserId: "e2e-manager",
      reviewedAt: now,
      convertedAt: now,
      updatedAt: now,
    });
    return {
      invoiceId,
      eventId,
      invoiceNumber,
      path: `/request/track/${seeded.publicToken}`,
      albumShareUrl,
    };
  },
});

const feedbackDaySeedValue = v.object({
  eventId: v.id("events"),
  title: v.string(),
  albumShareUrl: v.string(),
});

/**
 * Test-only: two completed sibling day-events on one invoice, each with its
 * own public album, for the multi-day post-event portal section.
 */
export const seedPastMultiDayEventsForFeedback = mutation({
  args: {
    portal: v.optional(v.union(v.literal("quote"), v.literal("request"))),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    invoiceNumber: v.string(),
    path: v.string(),
    days: v.array(feedbackDaySeedValue),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const portal = args.portal ?? "quote";
    const now = Date.now();
    const day1 = futureEventWindow(-3);
    const day2 = futureEventWindow(-2);

    const insertDay = async (
      invoiceId: Id<"invoices">,
      title: string,
      startAt: number,
      endAt: number,
    ) => {
      const albumShareUrl = `https://photos.arbor.st/share/e2e-${makeInvoiceSuffix()}`;
      const eventId = await ctx.db.insert("events", {
        title,
        status: "completed",
        visibility: "public",
        publicToken: makeToken(),
        invoiceId,
        startAt,
        endAt,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: true,
        venueName: "E2E Past Venue",
        eventType: "Crewed Event",
        teamsInterested: ["Sound"],
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("immichAlbumLinks", {
        entityType: "event",
        entityId: eventId,
        immichAlbumId: `e2e-album-${eventId}`,
        albumName: `${title} Album`,
        shareUrl: albumShareUrl,
        createdAt: now,
        updatedAt: now,
      });
      return { eventId, title, albumShareUrl };
    };

    const insertDays = async (invoiceId: Id<"invoices">, eventName: string) => {
      const first = await insertDay(
        invoiceId,
        `${eventName} — Day 1`,
        day1.startAt,
        day1.endAt,
      );
      const second = await insertDay(
        invoiceId,
        `${eventName} — Day 2`,
        day2.startAt,
        day2.endAt,
      );
      return [first, second];
    };

    if (portal === "quote") {
      const publicApprovalToken = makeToken();
      const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
      const invoiceId = await ctx.db.insert("invoices", {
        invoiceNumber,
        status: "finalized",
        issueDate: new Date(now).toISOString().slice(0, 10),
        managerUserId: "e2e-manager",
        managerName: "E2E Admin",
        managerEmail: "e2e-admin@arborlive.test",
        clientGroupName: "E2E Past Client",
        clientContactName: "E2E Contact",
        clientEmail: "e2e-client@example.com",
        equipmentPricingMode: "nonSubsidized",
        crewRateMode: "normal",
        discountType: "amount",
        discountValue: 0,
        discountAmountUsd: 0,
        equipmentSubtotalUsd: 100,
        externalRentalsSubtotalUsd: 0,
        artistsSubtotalUsd: 0,
        crewSubtotalUsd: 0,
        feesSubtotalUsd: 0,
        subtotalUsd: 100,
        totalUsd: 100,
        clientApprovalStatus: "approved",
        // Seeds are settled invoices: payment is open (#406).
        billingFinalizedAt: Date.now(),
        approvedAt: now - 60_000,
        clientApprovalSignedName: "E2E Signer",
        clientIsPaymentSubmitter: true,
        publicApprovalToken,
        publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
        clientReviewReadyAt: now - 24 * 60 * 60 * 1000,
        createdAt: now,
        updatedAt: now,
      });
      const days = await insertDays(invoiceId, `E2E Past Event ${now}`);
      return {
        invoiceId,
        invoiceNumber,
        path: `/event/${publicApprovalToken}`,
        days,
      };
    }

    const seeded = await insertSubmittedBookingRequest(ctx);
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: seeded.eventName,
      clientContactName: "E2E Requester",
      clientEmail: "e2e.requester@stanford.edu",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 100,
      totalUsd: 100,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      sourceEventRequestId: seeded.requestId,
      clientReviewReadyAt: now - 24 * 60 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });
    const days = await insertDays(invoiceId, seeded.eventName);
    await ctx.db.patch(seeded.requestId, {
      status: "converted",
      convertedEventId: days[0]!.eventId,
      convertedEventIds: days.map((day) => day.eventId),
      linkedInvoiceId: invoiceId,
      reviewedByUserId: "e2e-manager",
      reviewedAt: now,
      convertedAt: now,
      updatedAt: now,
    });
    return {
      invoiceId,
      invoiceNumber,
      path: `/request/track/${seeded.publicToken}`,
      days,
    };
  },
});

/**
 * Test-only: a completed event with a submitted feedback row in range, for the
 * Insights Feedback tab. Returns the values the UI should surface verbatim.
 */
export const seedEventFeedbackForInsights = mutation({
  args: {},
  returns: v.object({
    eventTitle: v.string(),
    invoiceNumber: v.string(),
    comments: v.string(),
    rating: v.number(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = `E2E Feedback Event ${now}`;
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: "E2E Feedback Client",
      clientContactName: "E2E Contact",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 100,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 100,
      totalUsd: 100,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "completed",
      visibility: "public",
      publicToken: makeToken(),
      invoiceId,
      startAt: now - 2 * 24 * 60 * 60 * 1000,
      endAt: now - 2 * 24 * 60 * 60 * 1000 + 3 * 60 * 60 * 1000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Feedback Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });
    const comments = `E2E full feedback ${now} — the crew was fantastic and the setup ran early. Would book again.`;
    await ctx.db.insert("eventFeedback", {
      eventId,
      invoiceId,
      sourceToken: makeToken(),
      portal: "quote",
      rating: 5,
      comments,
      submittedAt: now,
      createdAt: now,
    });
    return { eventTitle, invoiceNumber, comments, rating: 5 };
  },
});

/**
 * Test-only: a past event with a minted post-mortem form for a day-of lead, so
 * the public post-mortem page can be exercised. Returns the public path.
 */
async function ensureE2eLeadUser(ctx: MutationCtx): Promise<{ userId: string; name: string }> {
  const now = Date.now();
  const email = "e2e-lead@arborlive.test";
  const name = "E2E Lead";
  const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email }],
  });
  let userId = getId(existingUser);
  if (!existingUser) {
    const createdUser = await ctx.runMutation(components.betterAuth.adapter.create, {
      input: {
        model: "user",
        data: {
          name,
          email,
          emailVerified: true,
          createdAt: now,
          updatedAt: now,
          role: "user",
        },
      },
    });
    userId = getId(createdUser);
  }
  if (!userId) throw new Error("Unable to resolve e2e lead user id.");
  return { userId, name };
}

export const seedPostMortemForm = mutation({
  args: {},
  returns: v.object({
    eventId: v.id("events"),
    path: v.string(),
    eventTitle: v.string(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = `E2E Post-mortem Event ${now}`;
    const { startAt, endAt } = futureEventWindow(-2);
    const { userId } = await ensureE2eLeadUser(ctx);
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "completed",
      visibility: "internal",
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Post-mortem Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      dayOfLeadUserId: userId,
      createdAt: now,
      updatedAt: now,
    });
    const row = await ensurePostMortemFeedbackRow(ctx, eventId, userId);
    return { eventId, path: `/postmortem/${row.token}`, eventTitle };
  },
});

/**
 * Test-only: a completed event with a submitted post-mortem row in range, for
 * the Insights Feedback tab. Returns the values the UI should surface verbatim.
 */
export const seedPostMortemForInsights = mutation({
  args: {},
  returns: v.object({
    eventTitle: v.string(),
    leadName: v.string(),
    rating: v.number(),
    peakTurnout: v.number(),
    whatWentWell: v.string(),
    whatCouldImprove: v.string(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = `E2E Post-mortem Event ${now}`;
    const { startAt, endAt } = futureEventWindow(-2);
    const { userId, name } = await ensureE2eLeadUser(ctx);
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "completed",
      visibility: "internal",
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Post-mortem Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      dayOfLeadUserId: userId,
      createdAt: now,
      updatedAt: now,
    });
    const whatWentWell = `E2E went well ${now} — clear call times and a sharp crew.`;
    const whatCouldImprove = `E2E improvement ${now} — patch panels could use better labeling.`;
    const row = await ensurePostMortemFeedbackRow(ctx, eventId, userId);
    await ctx.db.patch(row._id, {
      rating: 4,
      peakTurnout: 1400,
      whatWentWell,
      whatCouldImprove,
      submittedAt: now,
    });
    return {
      eventTitle,
      leadName: name,
      rating: 4,
      peakTurnout: 1400,
      whatWentWell,
      whatCouldImprove,
    };
  },
});

/**
 * Test-only: delete every rider for a band org so rider-creation tests are not
 * blocked by the per-band rider cap left behind by previous runs.
 */
export const clearBandRiders = mutation({
  args: { organizationId: v.string() },
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db
      .query("bandRiders")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .take(100);
    for (const row of rows) {
      await ctx.db.delete(row._id);
    }
    return { deleted: rows.length };
  },
});

/**
 * Test-only: upsert a crew member with Sound discipline for availability flows.
 */
export const ensureCrewUser = mutation({
  args: {
    email: v.string(),
    password: v.string(),
    name: v.optional(v.string()),
    username: v.optional(v.string()),
    /** `["Operations"]` makes an Operations-team member; defaults to Crew (Sound). */
    verticals: v.optional(v.array(userVerticalValue)),
    /** Marks the person cart eligible (`userAdminProfiles.cartEligible`). */
    cartEligible: v.optional(v.boolean()),
  },
  returns: v.object({
    ok: v.literal(true),
    email: v.string(),
    userId: v.string(),
    organizationId: v.string(),
    username: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const name = (args.name ?? "E2E Crew").trim() || "E2E Crew";
    const verticals = args.verticals ?? ["Crew"];
    const disciplines: Array<"Sound"> = verticals.includes("Crew") ? ["Sound"] : [];
    if (!email) throw new Error("Email is required.");
    if (args.password.length < 8) throw new Error("Password must be at least 8 characters.");

    const now = Date.now();
    const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    });

    let userId = getId(existingUser);
    if (!existingUser) {
      const createdUser = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            name,
            email,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            role: "user",
          },
        },
      });
      userId = getId(createdUser);
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: email }],
          update: {
            name,
            updatedAt: now,
            emailVerified: true,
            // Clear any ban left behind by a remove-access spec that failed
            // before it reactivated. Otherwise the next run starts with a user
            // the app treats as signed-out, and every later step fails for a
            // reason that has nothing to do with the code under test.
            banned: false,
            banReason: null,
            banExpires: null,
          },
        },
      });
    }
    if (!userId) throw new Error("Unable to resolve e2e crew user id.");

    const passwordHash = await hashPassword(args.password);
    const existingCredentialAccount = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "account",
      where: [
        { field: "providerId", value: "credential" },
        { connector: "AND", field: "accountId", value: email },
      ],
    });
    if (!existingCredentialAccount) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "account",
          data: {
            accountId: email,
            providerId: "credential",
            userId,
            password: passwordHash,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "account",
          where: [
            { field: "providerId", value: "credential" },
            { connector: "AND", field: "accountId", value: email },
          ],
          update: { password: passwordHash, updatedAt: now },
        },
      });
    }

    const existingOrg = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "organization",
      where: [{ field: "slug", value: "arbor-live" }],
    });
    const organizationId = getId(existingOrg);
    if (!organizationId) throw new Error("Arbor Live organization not found. Run ensureAdmin first.");

    const existingMember = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "member",
      where: [
        { field: "organizationId", value: organizationId },
        { connector: "AND", field: "userId", value: userId },
      ],
    });
    if (!existingMember) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "member",
          data: {
            organizationId,
            userId,
            role: "member",
            createdAt: now,
          },
        },
      });
    }

    const existingAppMembership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", userId!).eq("organizationId", organizationId),
      )
      .unique();
    if (existingAppMembership) {
      await ctx.db.patch(existingAppMembership._id, {
        role: "member",
        active: true,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOrganizationMemberships", {
        userId,
        organizationId,
        role: "member",
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const desiredUsername =
      normalizeUsername(args.username) ??
      normalizeUsername(usernameFromEmail(email) ?? "e2e_crew");
    let assignedUsername: string | undefined;
    if (desiredUsername) {
      try {
        await assertUsernameAvailable(ctx, desiredUsername, userId);
        assignedUsername = desiredUsername;
      } catch {
        // Another profile already owns this handle — keep theirs; this crew
        // user can still be mentioned by display name as a fallback.
        const own = await ctx.db
          .query("userAdminProfiles")
          .withIndex("by_userId", (q) => q.eq("userId", userId!))
          .unique();
        assignedUsername = own?.username;
      }
    }

    const existingUserProfile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingUserProfile) {
      await ctx.db.patch(existingUserProfile._id, {
        status: "active",
        verticals,
        disciplines,
        defaultOrganizationId: organizationId,
        ...(assignedUsername ? { username: assignedUsername } : {}),
        ...(args.cartEligible !== undefined ? { cartEligible: args.cartEligible } : {}),
        updatedAt: now,
      });
      if (!assignedUsername && existingUserProfile.username) {
        assignedUsername = existingUserProfile.username;
      }
    } else {
      await ctx.db.insert("userAdminProfiles", {
        userId,
        status: "active",
        verticals,
        disciplines,
        defaultOrganizationId: organizationId,
        username: assignedUsername,
        cartEligible: args.cartEligible,
        createdAt: now,
        updatedAt: now,
      });
    }

    const existingActiveOrg = await ctx.db
      .query("userActiveOrganizations")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingActiveOrg) {
      await ctx.db.patch(existingActiveOrg._id, {
        organizationId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userActiveOrganizations", {
        userId,
        organizationId,
        updatedAt: now,
      });
    }

    const existingOnboarding = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingOnboarding) {
      await ctx.db.patch(existingOnboarding._id, {
        status: "waived",
        waivedAt: now,
        waivedByUserId: userId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOnboarding", {
        userId,
        flow: "crew",
        status: "waived",
        waivedAt: now,
        waivedByUserId: userId,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { ok: true as const, email, userId, organizationId, username: assignedUsername };
  },
});

/**
 * Test-only: mark a crew user free for the whole night of an event (every
 * event that night reads it as "yes").
 */
export const seedCrewYesResponse = mutation({
  args: {
    eventId: v.id("events"),
    userId: v.string(),
  },
  returns: v.object({ responseId: v.id("crewAvailabilityNights") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found");
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(200);
    const nightKey = nightKeyForEvent(event);
    const fields = {
      userId: args.userId,
      nightKey,
      status: "free" as const,
      windows: [eventCrewSpan(event, blocks)],
      notes: "E2E seeded yes",
      source: "answer" as const,
      respondedAt: now,
      updatedAt: now,
    };
    const existing = await ctx.db
      .query("crewAvailabilityNights")
      .withIndex("by_userId_and_nightKey", (q) => q.eq("userId", args.userId).eq("nightKey", nightKey))
      .unique();
    if (existing) {
      await ctx.db.replace(existing._id, { ...fields, createdAt: existing.createdAt });
      return { responseId: existing._id };
    }
    return { responseId: await ctx.db.insert("crewAvailabilityNights", { ...fields, createdAt: now }) };
  },
});

/** Test-only: forget a user's usual evenings and night answers in a window (to re-ask). */
export const resetCrewAvailability = mutation({
  args: { userId: v.string(), clearNights: v.optional(v.boolean()) },
  returns: v.object({ deletedNights: v.number() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (profile) {
      await ctx.db.patch(profile._id, { usualEvenings: undefined, usualEveningsSetAt: undefined });
    }
    let deletedNights = 0;
    if (args.clearNights) {
      for (const row of await ctx.db
        .query("crewAvailabilityNights")
        .withIndex("by_userId_and_nightKey", (q) => q.eq("userId", args.userId))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedNights += 1;
      }
    }
    return { deletedNights };
  },
});

/** Test-only: set a portal user's profile phone (hover cards, brief, contacts). */
export const setProfilePhone = mutation({
  args: { userId: v.string(), phone: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const [profile] = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .take(1);
    if (profile) {
      await ctx.db.patch(profile._id, { phone: args.phone, updatedAt: now });
    } else {
      await ctx.db.insert("userAdminProfiles", {
        userId: args.userId,
        status: "active",
        phone: args.phone,
        createdAt: now,
        updatedAt: now,
      });
    }
    return null;
  },
});

/**
 * Test-only: assign a crew user to every schedule block (avoids heavy schedule UI under local Convex).
 */
export const seedAssignCrewToAllBlocks = mutation({
  args: {
    eventId: v.id("events"),
    userId: v.string(),
    personName: v.optional(v.string()),
  },
  returns: v.object({
    shiftIds: v.array(v.id("eventCrewShifts")),
    blockCount: v.number(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(50);
    if (blocks.length === 0) throw new Error("Event has no schedule blocks.");

    const existing = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(200);
    for (const row of existing) {
      await ctx.db.delete(row._id);
    }

    const personName = args.personName?.trim() || "E2E Crew";
    const shiftIds: Id<"eventCrewShifts">[] = [];
    for (const block of blocks) {
      const hours = Number(((block.endsAt - block.startsAt) / 3_600_000).toFixed(2));
      const shiftId = await ctx.db.insert("eventCrewShifts", {
        eventId: args.eventId,
        scheduleBlockId: block._id,
        role: block.label || block.blockType || "Crew",
        personName,
        userId: args.userId,
        startsAt: block.startsAt,
        endsAt: block.endsAt,
        hours,
        postedToExpense: false,
        notes: "E2E seeded assignment",
        createdAt: now,
        updatedAt: now,
      });
      shiftIds.push(shiftId);
    }
    return { shiftIds, blockCount: blocks.length };
  },
});

/** Test-only: an event with one crew shift placed relative to the current time. */
export const seedOnShiftEvent = internalMutation({
  args: {
    userId: v.string(),
    title: v.string(),
    venueName: v.optional(v.string()),
    startOffsetMinutes: v.number(),
    endOffsetMinutes: v.number(),
    status: v.optional(eventStatusValue),
  },
  returns: v.object({ eventId: v.id("events") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const startsAt = now + args.startOffsetMinutes * 60_000;
    const endsAt = now + args.endOffsetMinutes * 60_000;
    const eventId = await ctx.db.insert("events", {
      title: args.title,
      venueName: args.venueName,
      status: args.status ?? "ready",
      visibility: "internal",
      startAt: startsAt,
      endAt: endsAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      role: "FOH",
      userId: args.userId,
      startsAt,
      endsAt,
      hours: (endsAt - startsAt) / 3_600_000,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });
    return { eventId };
  },
});

/**
 * Test-only: a crewed event in a nested venue (address and maps link inherited
 * from the parent). Setup 5 to 7 PM, Show 7 to 11 PM, Strike 12:15 AM the next
 * day. The viewer works Setup and Strike (Strike's call time is 11:45 PM the
 * night before), a teammate works the Show, and a day-of lead has a phone.
 * `crowded` adds a second "Setup" the next morning and a long Show crew.
 * Removed by `clearOnShiftEvent` (its venues stay).
 */
export const seedCrewShiftCardEvent = internalMutation({
  args: {
    userId: v.string(),
    teammateUserId: v.string(),
    leadUserId: v.string(),
    title: v.string(),
    /** Leaves the viewer off the crew, to prove they get no card. */
    viewerOffCrew: v.optional(v.boolean()),
    crowded: v.optional(v.boolean()),
  },
  returns: v.object({ eventId: v.id("events") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const minute = 60 * 1000;
    const dayKey = pacificDateKey(now + 3 * 24 * 60 * minute);
    const at = (offsetDays: number, time: string) =>
      pacificDateAndTimeToMs(addDaysToDateKey(dayKey, offsetDays), time)!;
    const setupStart = at(0, "17:00");
    const showStart = at(0, "19:00");
    const showEnd = at(0, "23:00");
    const strikeStart = at(1, "00:15");
    const strikeEnd = at(1, "01:15");
    const building = await ctx.db.insert("venues", {
      name: "E2E Hall",
      path: `E2E Hall ${now}`,
      kind: "building",
      venueType: "concert hall",
      address: "327 Lasuen St, Stanford, CA",
      googleMapsUrl: "https://maps.example/e2e-hall",
      createdAt: now,
      updatedAt: now,
    });
    const venueId = await ctx.db.insert("venues", {
      name: "Studio",
      parentId: building,
      path: `E2E Hall ${now} > Studio`,
      kind: "indoor",
      venueType: "studio",
      createdAt: now,
      updatedAt: now,
    });
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.leadUserId))
      .unique();
    if (profile) await ctx.db.patch(profile._id, { phone: "650-555-0142" });
    else {
      await ctx.db.insert("userAdminProfiles", {
        userId: args.leadUserId,
        phone: "650-555-0142",
        createdAt: now,
        updatedAt: now,
      });
    }
    const eventId = await ctx.db.insert("events", {
      title: args.title,
      venueId,
      venueName: `E2E Hall ${now} > Studio`,
      status: "ready",
      visibility: "internal",
      startAt: setupStart,
      endAt: strikeEnd,
      timezone: "America/Los_Angeles",
      spansMultipleDays: true,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      dayOfLeadUserId: args.leadUserId,
      createdAt: now,
      updatedAt: now,
    });
    const addBlock = (blockType: "setup" | "show" | "strike", label: string, startsAt: number, endsAt: number, dayIndex: number) =>
      ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType,
        label,
        dayIndex,
        startsAt,
        endsAt,
        createdAt: now,
        updatedAt: now,
      });
    const setup = await addBlock("setup", "Setup", setupStart, showStart, 0);
    const show = await addBlock("show", "Show", showStart, showEnd, 0);
    const strike = await addBlock("strike", "Strike", strikeStart, strikeEnd, 1);
    const shifts: Array<{
      userId: string;
      personName?: string;
      scheduleBlockId: Id<"eventScheduleBlocks">;
      role: string;
      startsAt: number;
      endsAt: number;
      callTime?: number;
    }> = [
      { userId: args.userId, scheduleBlockId: setup, role: "Stagehand", startsAt: setupStart, endsAt: showStart, callTime: setupStart - 30 * minute },
      { userId: args.userId, scheduleBlockId: strike, role: "Load-out", startsAt: strikeStart, endsAt: strikeEnd, callTime: strikeStart - 30 * minute },
      { userId: args.teammateUserId, scheduleBlockId: show, role: "Monitors", startsAt: showStart, endsAt: showEnd },
    ];
    if (args.crowded) {
      const setupTwo = await addBlock("setup", "Setup", at(1, "10:00"), at(1, "12:00"), 1);
      const names = ["Avery Chen", "Bo Alvarez", "Casey Morgan", "Dev Patel", "Eli Brooks", "Fern Okafor", "Gus Lindqvist", "Hana Kim", "Ines Duarte", "Jules Park"];
      names.forEach((personName, index) => {
        shifts.push({
          userId: `e2e-crowd-${index}`,
          personName,
          scheduleBlockId: show,
          role: ["FOH", "A2", "Lights", "Camera", "Stage"][index % 5]!,
          startsAt: showStart,
          endsAt: showEnd,
        });
      });
      names.slice(0, 4).forEach((personName, index) => {
        shifts.push({
          userId: `e2e-crowd-${index}`,
          personName,
          scheduleBlockId: setupTwo,
          role: "Stagehand",
          startsAt: at(1, "10:00"),
          endsAt: at(1, "12:00"),
        });
      });
    }
    for (const shift of shifts.filter((row) => !(args.viewerOffCrew && row.userId === args.userId))) {
      await ctx.db.insert("eventCrewShifts", {
        eventId,
        hours: (shift.endsAt - shift.startsAt) / (60 * minute),
        postedToExpense: false,
        createdAt: now,
        updatedAt: now,
        ...shift,
      });
    }
    return { eventId };
  },
});

/** Test-only: removes a `seedOnShiftEvent` fixture so it stops showing on crew home. */
export const clearOnShiftEvent = internalMutation({
  args: { eventId: v.id("events") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(50);
    for (const shift of shifts) await ctx.db.delete(shift._id);
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(50);
    for (const block of blocks) await ctx.db.delete(block._id);
    await ctx.db.delete(args.eventId);
    return null;
  },
});

/**
 * Test-only: reproduce the "blocks gone, shifts remain" state that left shifts
 * with a dangling `scheduleBlockId` invisible on the schedule tab. Seeds one
 * open (unassigned) shift per schedule block, then deletes every block without
 * touching the shifts.
 */
export const seedOrphanedOpenShifts = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    shiftCount: v.number(),
    deletedBlockCount: v.number(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(50);

    const existing = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(200);
    for (const row of existing) {
      await ctx.db.delete(row._id);
    }

    for (const block of blocks) {
      const hours = Number(((block.endsAt - block.startsAt) / 3_600_000).toFixed(2));
      await ctx.db.insert("eventCrewShifts", {
        eventId: args.eventId,
        scheduleBlockId: block._id,
        role: block.label || block.blockType || "Crew",
        startsAt: block.startsAt,
        endsAt: block.endsAt,
        hours,
        postedToExpense: false,
        notes: "E2E seeded orphaned open shift",
        createdAt: now,
        updatedAt: now,
      });
    }

    for (const block of blocks) {
      await ctx.db.delete(block._id);
    }

    return { shiftCount: blocks.length, deletedBlockCount: blocks.length };
  },
});

/**
 * Test-only: a weekly series with staffed days and a template that has moved
 * on from them. The first occurrence is over, the next two are upcoming. Every
 * day has Setup (first crew member), Show (second) and Strike (first, plus an
 * open slot, or the second crew member with `fullyStaffed`). The template
 * starts Setup an hour earlier, and the crew template has one slot per shift.
 */
export const seedStaffedSeries = mutation({
  args: {
    title: v.string(),
    crew: v.array(v.object({ userId: v.string(), name: v.string() })),
    fullyStaffed: v.optional(v.boolean()),
  },
  returns: v.object({
    seriesId: v.id("eventSeries"),
    runOfShowTemplatePath: v.string(),
    crewTemplatePath: v.string(),
    days: v.array(v.object({ eventId: v.id("events"), schedulePath: v.string() })),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const [setupCrew, showCrew] = args.crew;
    if (!setupCrew || !showCrew) throw new Error("seedStaffedSeries needs two crew members.");
    const now = Date.now();
    const HOUR = 3_600_000;
    const windows = [-7, 7, 14].map((daysAhead) => futureEventWindow(daysAhead));
    const showMs = windows[0]!.endAt - windows[0]!.startAt;
    const sections = [
      { blockType: "setup" as const, label: "Setup", offsetMs: -2 * HOUR, durationMs: 2 * HOUR },
      { blockType: "show" as const, label: "Show", offsetMs: 0, durationMs: showMs },
      { blockType: "strike" as const, label: "Strike", offsetMs: showMs, durationMs: HOUR },
    ];
    const templateSections = sections.map((section) =>
      section.label === "Setup" ? { ...section, offsetMs: -3 * HOUR, durationMs: 3 * HOUR } : section,
    );
    const seriesId = await ctx.db.insert("eventSeries", {
      kind: "recurring",
      title: args.title,
      status: "active",
      anchorStartAt: windows[0]!.startAt,
      anchorEndAt: windows[0]!.endAt,
      intervalWeeks: 1,
      occurrenceCount: windows.length,
      timezone: "America/Los_Angeles",
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      blockTemplates: templateSections.map((section) => ({
        blockType: section.blockType,
        label: section.label,
        dayIndex: 0,
        offsetMs: section.offsetMs,
        durationMs: section.durationMs,
      })),
      shiftTemplates: templateSections.flatMap((section, blockTemplateIndex) =>
        Array.from({ length: section.label === "Strike" ? 2 : 1 }, () => ({
          role: section.label,
          blockTemplateIndex,
          offsetMs: section.offsetMs,
          durationMs: section.durationMs,
        })),
      ),
      createdAt: now,
      updatedAt: now,
    });
    const days: Array<{ eventId: Id<"events">; schedulePath: string }> = [];
    for (const [occurrenceIndex, window] of windows.entries()) {
      const eventId = await ctx.db.insert("events", {
        title: args.title,
        status: "tentative",
        visibility: "public",
        publicToken: makeToken(),
        seriesId,
        occurrenceIndex,
        seriesDetached: false,
        startAt: window.startAt,
        endAt: window.endAt,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: true,
        eventType: "Crewed Event",
        teamsInterested: ["Sound"],
        createdAt: now,
        updatedAt: now,
      });
      for (const section of sections) {
        const startsAt = window.startAt + section.offsetMs;
        const endsAt = startsAt + section.durationMs;
        const scheduleBlockId = await ctx.db.insert("eventScheduleBlocks", {
          eventId,
          blockType: section.blockType,
          label: section.label,
          dayIndex: 0,
          startsAt,
          endsAt,
          createdAt: now,
          updatedAt: now,
        });
        const onSection = [
          section.label === "Show" ? showCrew : setupCrew,
          ...(section.label === "Strike" ? [args.fullyStaffed ? showCrew : undefined] : []),
        ];
        for (const person of onSection) {
          await ctx.db.insert("eventCrewShifts", {
            eventId,
            scheduleBlockId,
            role: section.label,
            personName: person?.name,
            userId: person?.userId,
            startsAt,
            endsAt,
            hours: Number((section.durationMs / HOUR).toFixed(2)),
            postedToExpense: false,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      days.push({ eventId, schedulePath: `/dashboard/events/${eventId}/schedule` });
    }
    return {
      seriesId,
      runOfShowTemplatePath: `/dashboard/events/series/${seriesId}/run-of-show`,
      crewTemplatePath: `/dashboard/events/series/${seriesId}/crew`,
      days,
    };
  },
});

/**
 * Test-only: an event's crew as the board shows it, in start order: who is on
 * which section, and when.
 */
export const getEventCrewBySection = query({
  args: { eventId: v.id("events") },
  returns: v.array(
    v.object({
      userId: v.union(v.string(), v.null()),
      section: v.union(v.string(), v.null()),
      startsAt: v.number(),
      endsAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(200);
    const rows = [];
    for (const shift of shifts) {
      const block = shift.scheduleBlockId ? await ctx.db.get(shift.scheduleBlockId) : null;
      rows.push({
        userId: shift.userId?.trim() || null,
        section: block?.label ?? null,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
      });
    }
    return rows;
  },
});

export const getEventCrewAssignmentState = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    shiftCount: v.number(),
    assignedUserIds: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(200);
    const assignedUserIds = Array.from(
      new Set(
        shifts
          .map((shift) => shift.userId?.trim())
          .filter((userId): userId is string => Boolean(userId)),
      ),
    );
    return { shiftCount: shifts.length, assignedUserIds };
  },
});

/**
 * Test-only: booking request conversion state for staff convert assertions.
 */
export const getBookingRequestState = query({
  args: { requestId: v.id("eventRequests") },
  returns: v.union(
    v.null(),
    v.object({
      status: v.string(),
      convertedEventId: v.union(v.id("events"), v.null()),
      linkedInvoiceId: v.union(v.id("invoices"), v.null()),
      requestNumber: v.union(v.string(), v.null()),
      declineReasonCode: v.union(v.string(), v.null()),
      declinedAt: v.union(v.number(), v.null()),
      convertedAt: v.union(v.number(), v.null()),
      reviewedAt: v.union(v.number(), v.null()),
      reviewedByUserId: v.union(v.string(), v.null()),
      staffNotes: v.union(v.string(), v.null()),
      assigneeUserId: v.union(v.string(), v.null()),
      assigneeName: v.union(v.string(), v.null()),
      eventType: v.union(v.string(), v.null()),
      startAt: v.union(v.number(), v.null()),
      endAt: v.union(v.number(), v.null()),
      requestStartAt: v.union(v.number(), v.null()),
      requestEndAt: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const request = await ctx.db.get(args.requestId);
    if (!request) return null;
    const event = request.convertedEventId ? await ctx.db.get(request.convertedEventId) : null;
    const userByKey = request.assigneeUserId
      ? await findAuthUsersByIds(ctx, [request.assigneeUserId])
      : new Map<string, { name?: string | null; email?: string | null }>();
    const assignee = request.assigneeUserId ? userByKey.get(request.assigneeUserId) : undefined;
    return {
      status: request.status,
      convertedEventId: request.convertedEventId ?? null,
      linkedInvoiceId: request.linkedInvoiceId ?? null,
      requestNumber: request.requestNumber ?? null,
      declineReasonCode: request.declineReasonCode ?? null,
      declinedAt: request.declinedAt ?? null,
      convertedAt: request.convertedAt ?? null,
      reviewedAt: request.reviewedAt ?? null,
      reviewedByUserId: request.reviewedByUserId ?? null,
      staffNotes: request.staffNotes ?? null,
      assigneeUserId: request.assigneeUserId ?? null,
      assigneeName:
        request.assigneeUserId && assignee
          ? (assignee.name?.trim() || assignee.email?.trim() || null)
          : null,
      eventType: event?.eventType ?? null,
      startAt: event?.startAt ?? null,
      endAt: event?.endAt ?? null,
      requestStartAt: request.eventStartAtMs ?? null,
      requestEndAt: request.eventEndAtMs ?? null,
    };
  },
});

/**
 * Test-only: delete a booking-request fixture and its children directly through
 * `ctx.db` (not the product mutations). Used for afterAll cleanup — the product
 * delete guards are what the specs assert, so cleanup must not depend on
 * behaviour a failing run may have left half-applied.
 */
export const deleteBookingRequestFixture = mutation({
  args: { requestId: v.id("eventRequests") },
  returns: v.object({
    deleted: v.boolean(),
    deletedEvents: v.number(),
    deletedInvoice: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const request = await ctx.db.get(args.requestId);
    if (!request) return { deleted: false, deletedEvents: 0, deletedInvoice: false };
    let deletedEvents = 0;
    if (request.linkedInvoiceId) {
      await deleteInvoiceRecord(ctx, request.linkedInvoiceId);
    }
    for (const event of await listEventsLinkedToRequest(ctx, request)) {
      await deleteEventRecord(ctx, event._id);
      deletedEvents += 1;
    }
    const transitions = await ctx.db
      .query("statusTransitions")
      .withIndex("by_entityType_and_entityId", (q) =>
        q.eq("entityType", "eventRequest").eq("entityId", args.requestId),
      )
      .take(200);
    for (const row of transitions) {
      await ctx.db.delete(row._id);
    }
    await ctx.db.delete(args.requestId);
    return { deleted: true, deletedEvents, deletedInvoice: Boolean(request.linkedInvoiceId) };
  },
});

/**
 * Test-only: round-robin settings row, read without auth.
 */
export const getBookingRequestSettingsState = query({
  args: {},
  returns: v.object({
    roundRobinUserIds: v.array(v.string()),
    roundRobinCursorIndex: v.number(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const row = await ctx.db
      .query("bookingRequestSettings")
      .withIndex("by_key", (q) => q.eq("key", "default"))
      .unique();
    return {
      roundRobinUserIds: row?.roundRobinUserIds ?? [],
      roundRobinCursorIndex: row?.roundRobinCursorIndex ?? 0,
    };
  },
});

/**
 * Test-only: overwrite the round-robin rotation. Used to restore the default
 * (empty) rotation after the settings spec, so a failed run cannot leave the
 * shared `default` row pointed at a fixture user.
 */
export const setBookingRequestRotationState = mutation({
  args: { roundRobinUserIds: v.array(v.string()) },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const existing = await ctx.db
      .query("bookingRequestSettings")
      .withIndex("by_key", (q) => q.eq("key", "default"))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        roundRobinUserIds: args.roundRobinUserIds,
        roundRobinCursorIndex: 0,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("bookingRequestSettings", {
        key: "default",
        roundRobinUserIds: args.roundRobinUserIds,
        roundRobinCursorIndex: 0,
        updatedAt: now,
      });
    }
    return { ok: true as const };
  },
});

/**
 * Test-only: existence of a request and its cascade-delete children.
 */
export const getBookingRequestDeleteState = query({
  args: { requestId: v.id("eventRequests") },
  returns: v.object({
    requestExists: v.boolean(),
    invoiceExists: v.boolean(),
    eventExists: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const request = await ctx.db.get(args.requestId);
    if (!request) {
      return { requestExists: false, invoiceExists: false, eventExists: false };
    }
    const invoice = request.linkedInvoiceId ? await ctx.db.get(request.linkedInvoiceId) : null;
    const events = await listEventsLinkedToRequest(ctx, request);
    return {
      requestExists: true,
      invoiceExists: Boolean(invoice),
      eventExists: events.length > 0,
    };
  },
});

/**
 * Test-only: resolve a Better Auth user id by email.
 */
export const getUserIdByEmail = query({
  args: { email: v.string() },
  returns: v.object({ userId: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    });
    return { userId: getId(existingUser) };
  },
});

/**
 * Test-only: Dry Hire event with inventory type, asset, and pull-list line for fulfillment UI.
 */
export const seedDryHireWithPullList = mutation({
  args: {
    title: v.optional(v.string()),
    assetId: v.optional(v.string()),
  },
  returns: v.object({
    eventId: v.id("events"),
    title: v.string(),
    typeId: v.id("inventoryTypes"),
    typeName: v.string(),
    inventoryItemId: v.id("inventoryItems"),
    assetId: v.string(),
    pullListItemId: v.id("eventPullListItems"),
    path: v.string(),
    equipmentPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const { startAt, endAt } = futureEventWindow(10);
    const title = args.title?.trim() || `E2E Dry Hire ${now}`;
    const assetId = args.assetId?.trim() || `E2E-ALE-${String(now).slice(-6)}`;

    const typeName = `E2E Mic ${now}`;
    const type = { name: typeName, category: "misc", model: "E2E-MIC-1" };
    const typeId = await ctx.db.insert("inventoryTypes", {
      ...type,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    const inventoryItemId = await ctx.db.insert("inventoryItems", {
      assetId,
      typeId,
      searchText: buildItemSearchText({ assetId }, type, []),
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title,
      status: "tentative",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Dry Hire",
      rentalFulfillmentMode: "delivery",
      teamsInterested: [],
      createdAt: now,
      updatedAt: now,
    });
    const pullListItemId = await ctx.db.insert("eventPullListItems", {
      eventId,
      lineKind: "type",
      typeId,
      label: "E2E Mic",
      quantityRequired: 1,
      quantityPulled: 0,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    });

    return {
      eventId,
      title,
      typeId,
      typeName,
      inventoryItemId,
      assetId,
      pullListItemId,
      path: `/dashboard/events/${eventId}`,
      equipmentPath: `/dashboard/events/${eventId}/equipment`,
    };
  },
});

export const getRentalFulfillmentState = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    outboundCompleted: v.boolean(),
    returnCompleted: v.boolean(),
    scannedAssetIds: v.array(v.string()),
    unitCount: v.number(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const fulfillments = await ctx.db
      .query("eventRentalFulfillments")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(20);
    const outboundCompleted = fulfillments.some(
      (row) => row.direction === "outbound" && row.status === "completed",
    );
    const returnCompleted = fulfillments.some(
      (row) => row.direction === "return" && row.status === "completed",
    );
    const units = await ctx.db
      .query("eventRentalUnits")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(100);
    const scannedAssetIds = units
      .map((unit) => unit.assetId?.trim())
      .filter((id): id is string => Boolean(id));
    return {
      outboundCompleted,
      returnCompleted,
      scannedAssetIds,
      unitCount: units.length,
    };
  },
});

/**
 * Test-only: open damage report for triage UI (skips wizard photo/scan).
 */
export const seedOpenDamageReport = mutation({
  args: {
    assetId: v.optional(v.string()),
    reportedByUserId: v.optional(v.string()),
  },
  returns: v.object({
    reportId: v.id("damageReports"),
    inventoryItemId: v.id("inventoryItems"),
    assetId: v.string(),
    typeId: v.id("inventoryTypes"),
    /** Comment-thread subject id for `comments` with `subjectType: "damage_batch"`. */
    batchId: v.string(),
    queuePath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const assetId = args.assetId?.trim() || `E2E-DMG-${String(now).slice(-6)}`;
    const type = { name: `E2E Damaged ${now}`, category: "misc", model: "E2E-DMG-1" };
    const typeId = await ctx.db.insert("inventoryTypes", {
      ...type,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    // Matches what `damageReports.create` leaves: in repair, one open report.
    const inventoryItemId = await ctx.db.insert("inventoryItems", {
      assetId,
      typeId,
      lifecycle: "in_repair",
      openDamageCount: 1,
      searchText: buildItemSearchText({ assetId }, type, []),
      createdAt: now,
      updatedAt: now,
    });
    const batchId = crypto.randomUUID();
    const reportId = await ctx.db.insert("damageReports", {
      inventoryItemId,
      assetId,
      typeId,
      batchId,
      scope: "this_only",
      scopedItemIds: [inventoryItemId],
      operability: "needs_repair",
      severity: 3,
      notes: "E2E seeded damage",
      status: "open",
      reportedByUserId: args.reportedByUserId?.trim() || "e2e-reporter",
      reportedAt: now,
      updatedAt: now,
    });
    return {
      reportId,
      inventoryItemId,
      assetId,
      typeId,
      batchId,
      queuePath: "/dashboard/inventory/damage",
    };
  },
});

export const getDamageReportState = query({
  args: { reportId: v.id("damageReports") },
  returns: v.union(
    v.null(),
    v.object({
      status: v.string(),
      assetId: v.optional(v.string()),
      severity: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const report = await ctx.db.get(args.reportId);
    if (!report) return null;
    return {
      status: report.status,
      assetId: report.assetId,
      severity: report.severity,
    };
  },
});

/**
 * Test-only: band payee user with active band org for e-sign flows.
 */
export const ensureBandPayeeUser = mutation({
  args: {
    email: v.string(),
    password: v.string(),
    name: v.optional(v.string()),
    bandName: v.optional(v.string()),
    /** Override to get a band org isolated from the shared e-sign fixture. */
    orgSlug: v.optional(v.string()),
    /** Defaults to org_admin; org_member seeds a plain member who cannot set the payee. */
    membershipRole: v.optional(v.union(v.literal("org_admin"), v.literal("org_member"))),
    /** Defaults to "band"; pass dj / singer_songwriter / other to seed another artist type. */
    organizationType: v.optional(artistOrganizationTypeValue),
  },
  returns: v.object({
    ok: v.literal(true),
    email: v.string(),
    userId: v.string(),
    organizationId: v.string(),
    bandName: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const name = (args.name ?? "E2E Band Payee").trim() || "E2E Band Payee";
    const bandName = (args.bandName ?? "E2E Test Band").trim() || "E2E Test Band";
    const membershipRole = args.membershipRole ?? "org_admin";
    if (!email) throw new Error("Email is required.");
    if (args.password.length < 8) throw new Error("Password must be at least 8 characters.");

    const now = Date.now();
    const existingUser = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    });

    let userId = getId(existingUser);
    if (!existingUser) {
      const createdUser = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            name,
            email,
            emailVerified: true,
            createdAt: now,
            updatedAt: now,
            role: "user",
          },
        },
      });
      userId = getId(createdUser);
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "user",
          where: [{ field: "email", value: email }],
          update: { name, updatedAt: now, emailVerified: true },
        },
      });
    }
    if (!userId) throw new Error("Unable to resolve e2e band user id.");

    const passwordHash = await hashPassword(args.password);
    const existingCredentialAccount = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "account",
      where: [
        { field: "providerId", value: "credential" },
        { connector: "AND", field: "accountId", value: email },
      ],
    });
    if (!existingCredentialAccount) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "account",
          data: {
            accountId: email,
            providerId: "credential",
            userId,
            password: passwordHash,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    } else {
      await ctx.runMutation(components.betterAuth.adapter.updateOne, {
        input: {
          model: "account",
          where: [
            { field: "providerId", value: "credential" },
            { connector: "AND", field: "accountId", value: email },
          ],
          update: { password: passwordHash, updatedAt: now },
        },
      });
    }

    const slug = args.orgSlug?.trim() || "e2e-test-band";
    const existingOrg = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "organization",
      where: [{ field: "slug", value: slug }],
    });
    let organizationId = getId(existingOrg);
    if (!organizationId) {
      const createdOrg = await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "organization",
          data: { name: bandName, slug, createdAt: now },
        },
      });
      organizationId = getId(createdOrg);
    }
    if (!organizationId) throw new Error("Unable to resolve e2e band organization.");

    const existingMember = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "member",
      where: [
        { field: "organizationId", value: organizationId },
        { connector: "AND", field: "userId", value: userId },
      ],
    });
    if (!existingMember) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "member",
          data: {
            organizationId,
            userId,
            role: membershipRole === "org_admin" ? "owner" : "member",
            createdAt: now,
          },
        },
      });
    }

    const existingAppMembership = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId_and_organizationId", (q) =>
        q.eq("userId", userId!).eq("organizationId", organizationId!),
      )
      .unique();
    if (existingAppMembership) {
      await ctx.db.patch(existingAppMembership._id, {
        role: membershipRole,
        active: true,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOrganizationMemberships", {
        userId,
        organizationId,
        role: membershipRole,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }

    const existingOrgProfile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId!))
      .unique();
    const payeePatch = {
      organizationType: args.organizationType ?? ("band" as const),
      displayName: bandName,
      designatedPayeeUserId: userId,
      designatedPayeeName: name,
      designatedPayeeEmail: email,
      designatedPayeeMailingAddress: "450 Serra Mall, Stanford, CA 94305",
      designatedPayeePayoutMethod: "pickup" as const,
      updatedAt: now,
    };
    if (existingOrgProfile) {
      await ctx.db.patch(existingOrgProfile._id, payeePatch);
    } else {
      await ctx.db.insert("organizationProfiles", {
        organizationId,
        ...payeePatch,
      });
    }

    const existingActiveOrg = await ctx.db
      .query("userActiveOrganizations")
      .withIndex("by_userId", (q) => q.eq("userId", userId!))
      .unique();
    if (existingActiveOrg) {
      await ctx.db.patch(existingActiveOrg._id, {
        organizationId,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userActiveOrganizations", {
        userId,
        organizationId,
        updatedAt: now,
      });
    }

    const existingOnboarding = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId!))
      .unique();
    if (existingOnboarding) {
      await ctx.db.patch(existingOnboarding._id, {
        status: "waived",
        waivedAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("organizationOnboarding", {
        organizationId,
        status: "waived",
        waivedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    return { ok: true as const, email, userId, organizationId, bandName };
  },
});

/**
 * Test-only: technical rider for a band org (admin or band self-service fixtures).
 */
export const seedBandRider = mutation({
  args: {
    organizationId: v.string(),
    name: v.optional(v.string()),
    status: v.optional(v.union(v.literal("draft"), v.literal("published"))),
    isDefault: v.optional(v.boolean()),
  },
  returns: v.object({
    riderId: v.id("bandRiders"),
    name: v.string(),
    status: v.string(),
    isDefault: v.boolean(),
    organizationId: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const name = args.name?.trim() || `E2E Rider ${now}`;
    const status = args.status ?? "published";
    const isDefault = args.isDefault ?? true;

    if (isDefault) {
      const existingDefaults = await ctx.db
        .query("bandRiders")
        .withIndex("by_organizationId_and_isDefault", (q) =>
          q.eq("organizationId", args.organizationId).eq("isDefault", true),
        )
        .take(50);
      for (const rider of existingDefaults) {
        await ctx.db.patch(rider._id, { isDefault: false });
      }
    }

    const riderId = await ctx.db.insert("bandRiders", {
      organizationId: args.organizationId,
      name,
      status,
      isDefault,
      stage: { widthFt: 24, depthFt: 12 },
      items: [
        {
          id: `e2e-item-${now}`,
          symbol: "vocal_mic",
          label: "Lead Vocal",
          xFt: 12,
          yFt: 8,
          rotation: 0,
          scale: 1,
        },
      ],
      inputs: [
        {
          id: `e2e-in-${now}`,
          channel: 1,
          source: "Lead Vocal",
          inputType: "mic",
          stand: "tall_boom",
          phantom: false,
          providedBy: "arbor",
          stageItemId: `e2e-item-${now}`,
        },
      ],
      monitorMixes: [
        {
          id: `e2e-mix-${now}`,
          mixNumber: 1,
          label: "Vocals",
          type: "wedge",
          sends: 1,
        },
      ],
      backline: [],
      performerCount: 1,
      setLengthMinutes: 45,
      createdByUserId: "e2e-helpers",
      updatedByUserId: "e2e-helpers",
      createdAt: now,
      updatedAt: now,
    });

    return {
      riderId,
      name,
      status,
      isDefault,
      organizationId: args.organizationId,
    };
  },
});

/**
 * Test-only: event with a linked band and that band's default rider.
 */
export const seedEventWithBandRider = mutation({
  args: {
    organizationId: v.string(),
    eventTitle: v.optional(v.string()),
    riderName: v.optional(v.string()),
  },
  returns: v.object({
    eventId: v.id("events"),
    riderId: v.id("bandRiders"),
    eventTitle: v.string(),
    riderName: v.string(),
    organizationId: v.string(),
    eventPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = args.eventTitle?.trim() || `E2E Rider Event ${now}`;
    const endAt = now + 4 * 60 * 60 * 1000;
    const startAt = now + 60 * 60 * 1000;

    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      venueName: "E2E Stage",
      createdAt: now,
      updatedAt: now,
    });

    await ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: args.organizationId,
      role: "headliner",
      createdAt: now,
      updatedAt: now,
    });

    const riderName = args.riderName?.trim() || `E2E Rider ${now}`;
    const existingDefaults = await ctx.db
      .query("bandRiders")
      .withIndex("by_organizationId_and_isDefault", (q) =>
        q.eq("organizationId", args.organizationId).eq("isDefault", true),
      )
      .take(50);
    for (const rider of existingDefaults) {
      await ctx.db.patch(rider._id, { isDefault: false });
    }

    const riderId = await ctx.db.insert("bandRiders", {
      organizationId: args.organizationId,
      name: riderName,
      status: "published",
      isDefault: true,
      stage: { widthFt: 24, depthFt: 12 },
      items: [
        {
          id: `e2e-item-${now}`,
          symbol: "vocal_mic",
          label: "Lead Vocal",
          xFt: 12,
          yFt: 8,
          rotation: 0,
          scale: 1,
        },
      ],
      inputs: [
        {
          id: `e2e-in-${now}`,
          channel: 1,
          source: "Lead Vocal",
          inputType: "mic",
          stand: "tall_boom",
          phantom: false,
          providedBy: "arbor",
          stageItemId: `e2e-item-${now}`,
        },
      ],
      monitorMixes: [
        {
          id: `e2e-mix-${now}`,
          mixNumber: 1,
          label: "Vocals",
          type: "wedge",
          sends: 1,
        },
      ],
      backline: [],
      performerCount: 1,
      setLengthMinutes: 45,
      createdByUserId: "e2e-helpers",
      updatedByUserId: "e2e-helpers",
      createdAt: now,
      updatedAt: now,
    });

    return {
      eventId,
      riderId,
      eventTitle,
      riderName,
      organizationId: args.organizationId,
      eventPath: `/dashboard/events/${eventId}`,
    };
  },
});

/**
 * Test-only: ended event + band payment ready for signature-request / e-sign.
 */
export const seedBandPaymentForEsign = mutation({
  args: {
    organizationId: v.string(),
    payeeUserId: v.string(),
    payeeName: v.string(),
    payeeEmail: v.string(),
    status: v.optional(
      v.union(
        v.literal("pending_email"),
        v.literal("awaiting_confirmation"),
        v.literal("confirmed"),
      ),
    ),
    eventTitle: v.optional(v.string()),
  },
  returns: v.object({
    paymentId: v.id("eventBandPayments"),
    eventId: v.id("events"),
    confirmationToken: v.string(),
    status: v.string(),
    eventTitle: v.string(),
    adminPath: v.string(),
    bandPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const status = args.status ?? "pending_email";
    const eventTitle = args.eventTitle?.trim() || `E2E Band Pay ${now}`;
    const endAt = now - 2 * 24 * 60 * 60 * 1000;
    const startAt = endAt - 4 * 60 * 60 * 1000;
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      venueName: "E2E Stage",
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: args.organizationId,
      role: "headliner",
      createdAt: now,
      updatedAt: now,
    });
    const confirmationToken = await allocateBandPaymentConfirmationToken(ctx);
    const paymentId = await ctx.db.insert("eventBandPayments", {
      eventId,
      organizationId: args.organizationId,
      pricingMode: "fixed_total",
      totalUsd: 250,
      designatedPayeeUserId: args.payeeUserId,
      designatedPayeeName: args.payeeName.trim(),
      designatedPayeeEmail: args.payeeEmail.trim().toLowerCase(),
      designatedPayeeMailingAddress: "450 Serra Mall, Stanford, CA 94305",
      designatedPayeePayoutMethod: "pickup" as const,
      status,
      confirmationToken,
      confirmationEmailSentAt: status === "pending_email" ? undefined : now - 60_000,
      confirmationSentByUserId: status === "pending_email" ? undefined : "e2e-manager",
      confirmationSentByName: status === "pending_email" ? undefined : "E2E Admin",
      confirmationSentByEmail:
        status === "pending_email" ? undefined : "e2e-admin@arborlive.test",
      confirmedAt: status === "confirmed" ? now - 30_000 : undefined,
      signatureTypedName: status === "confirmed" ? args.payeeName.trim() : undefined,
      createdAt: now,
      updatedAt: now,
    });
    return {
      paymentId,
      eventId,
      confirmationToken,
      status,
      eventTitle,
      adminPath: "/dashboard/ops-center/artist-payouts",
      bandPath: "/dashboard/artists/payments",
    };
  },
});

/**
 * Test-only: upcoming event with optional band participation (no assignment email —
 * inserts participation directly). Use for band-home show list coverage.
 */
export const seedUpcomingBandShow = mutation({
  args: {
    organizationId: v.optional(v.string()),
    eventTitle: v.optional(v.string()),
    role: v.optional(
      v.union(v.literal("headliner"), v.literal("support"), v.literal("other")),
    ),
    /** Run-of-show windows, so artist-facing display can be asserted. */
    setStartsAt: v.optional(v.number()),
    setEndsAt: v.optional(v.number()),
    soundcheckStartsAt: v.optional(v.number()),
    soundcheckEndsAt: v.optional(v.number()),
  },
  returns: v.object({
    eventId: v.id("events"),
    eventTitle: v.string(),
    eventPath: v.string(),
    organizationId: v.union(v.string(), v.null()),
    linked: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = args.eventTitle?.trim() || `E2E Upcoming Show ${now}`;
    const startAt = now + 2 * 60 * 60 * 1000;
    const endAt = startAt + 3 * 60 * 60 * 1000;
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      venueName: "E2E Stage",
      createdAt: now,
      updatedAt: now,
    });

    const organizationId = args.organizationId?.trim() || null;
    if (organizationId) {
      await ctx.db.insert("eventBandParticipations", {
        eventId,
        organizationId,
        role: args.role ?? "headliner",
        setStartsAt: args.setStartsAt,
        setEndsAt: args.setEndsAt,
        soundcheckStartsAt: args.soundcheckStartsAt,
        soundcheckEndsAt: args.soundcheckEndsAt,
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      eventId,
      eventTitle,
      eventPath: `/dashboard/events/${eventId}`,
      organizationId,
      linked: Boolean(organizationId),
    };
  },
});

/**
 * Test-only: an upcoming show with two timed positions — "Opener" filled by
 * the platform act `organizationId`, "Headliner" by an outside act — so staff
 * can swap them.
 */
export const seedLineupForSwap = mutation({
  args: {
    organizationId: v.string(),
    eventTitle: v.string(),
    externalArtistName: v.string(),
  },
  returns: v.object({ eventId: v.id("events"), eventPath: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const startAt = now + 24 * 60 * 60 * 1000;
    const hour = 60 * 60 * 1000;
    const eventId = await ctx.db.insert("events", {
      title: args.eventTitle,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt: startAt + 4 * hour,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      venueName: "E2E Stage",
      createdAt: now,
      updatedAt: now,
    });
    const openerId = await ctx.db.insert("eventArtistNeeds", {
      eventId,
      sortOrder: 0,
      label: "Opener",
      artistTypes: ["band"],
      status: "open",
      createdAt: now,
      updatedAt: now,
    });
    const headlinerId = await ctx.db.insert("eventArtistNeeds", {
      eventId,
      sortOrder: 1,
      label: "Headliner",
      artistTypes: ["band"],
      status: "open",
      externalArtistName: args.externalArtistName,
      setStartsAt: startAt + 2 * hour,
      setEndsAt: startAt + 3 * hour,
      createdAt: now,
      updatedAt: now,
    });
    const participationId = await ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: args.organizationId,
      role: "support",
      needId: openerId,
      setStartsAt: startAt + hour,
      setEndsAt: startAt + 2 * hour,
      createdAt: now,
      updatedAt: now,
    });
    await syncParticipationBlocks(ctx, participationId);
    await syncNeedBlocks(ctx, headlinerId);
    return { eventId, eventPath: `/dashboard/events/${eventId}` };
  },
});

/**
 * Test-only: an upcoming event on the marketing design board, assigned to
 * `assigneeUserId`, with doors / show blocks and a two-act bill (one outside
 * act with a set time, one open position).
 */
export const seedPosterWork = mutation({
  args: {
    eventTitle: v.string(),
    /** Omit for an unassigned event. */
    assigneeUserId: v.optional(v.string()),
    externalArtistName: v.string(),
    /** Optional variety for local demos; defaults match the e2e spec. */
    daysOut: v.optional(v.number()),
    visibility: v.optional(v.union(v.literal("public"), v.literal("internal"))),
    status: v.optional(v.union(v.literal("tentative"), v.literal("ready"))),
    venueName: v.optional(v.string()),
    design: v.optional(
      v.object({
        status: v.union(v.literal("draft"), v.literal("ready"), v.literal("published")),
        imageUrl: v.string(),
        caption: v.optional(v.string()),
      }),
    ),
  },
  returns: v.object({ eventId: v.id("events") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const startAt = now + (args.daysOut ?? 3) * 24 * hour;
    const eventId = await ctx.db.insert("events", {
      title: args.eventTitle,
      status: args.status ?? "ready",
      visibility: args.visibility ?? "internal",
      publicToken: makeToken(),
      startAt,
      endAt: startAt + 5 * hour,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Design"],
      venueName: args.venueName ?? "E2E Poster Hall",
      host: "E2E Poster Host",
      createdAt: now,
      updatedAt: now,
    });
    for (const [blockType, label, from, to] of [
      ["doors", "Doors", 1, 1.25],
      ["show", "Show", 1.5, 4.5],
    ] as const) {
      await ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType,
        label,
        dayIndex: 0,
        startsAt: startAt + from * hour,
        endsAt: startAt + to * hour,
        createdAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.insert("eventArtistNeeds", {
      eventId,
      sortOrder: 0,
      label: "Headliner",
      artistTypes: ["band"],
      status: "open",
      externalArtistName: args.externalArtistName,
      setStartsAt: startAt + 3 * hour,
      setEndsAt: startAt + 4 * hour,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventArtistNeeds", {
      eventId,
      sortOrder: 1,
      label: "Opener",
      artistTypes: ["dj"],
      status: "open",
      createdAt: now,
      updatedAt: now,
    });
    if (args.assigneeUserId || args.design) {
      await ctx.db.insert("eventMarketingDesigns", {
        eventId,
        assigneeUserId: args.assigneeUserId,
        status: args.design?.status ?? "draft",
        imageUrl: args.design?.imageUrl,
        caption: args.design?.caption,
        publishedAt: args.design?.status === "published" ? now : undefined,
        createdByUserId: args.assigneeUserId ?? "e2e",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { eventId };
  },
});

/** Test-only: attach a draft (upcoming) payout to an existing event + org. */
export const seedDraftBandPayment = mutation({
  args: {
    eventId: v.id("events"),
    organizationId: v.string(),
    totalUsd: v.optional(v.number()),
  },
  returns: v.object({
    paymentId: v.id("eventBandPayments"),
    confirmationToken: v.string(),
    status: v.literal("draft"),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    const now = Date.now();
    const confirmationToken = await allocateBandPaymentConfirmationToken(ctx);
    const paymentId = await ctx.db.insert("eventBandPayments", {
      eventId: args.eventId,
      organizationId: args.organizationId,
      pricingMode: "fixed_total",
      totalUsd: args.totalUsd ?? 400,
      status: "draft",
      confirmationToken,
      createdAt: now,
      updatedAt: now,
    });
    await syncEventBandsCost(ctx, args.eventId);
    return { paymentId, confirmationToken, status: "draft" as const };
  },
});

/** Test-only: force a payment into a queue status (local smoke). */
export const setBandPaymentStatus = mutation({
  args: {
    paymentId: v.id("eventBandPayments"),
    status: v.union(
      v.literal("draft"),
      v.literal("pending_onboarding"),
      v.literal("pending_payee"),
      v.literal("pending_email"),
      v.literal("awaiting_confirmation"),
      v.literal("confirmed"),
      v.literal("paid"),
      v.literal("cancelled"),
    ),
  },
  returns: v.object({ paymentId: v.id("eventBandPayments"), status: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const payment = await ctx.db.get(args.paymentId);
    if (!payment) throw new Error("Band payment not found.");
    await ctx.db.patch(payment._id, { status: args.status, updatedAt: Date.now() });
    return { paymentId: payment._id, status: args.status };
  },
});

export const getBandPaymentState = query({
  args: { paymentId: v.id("eventBandPayments") },
  returns: v.union(
    v.null(),
    v.object({
      status: v.string(),
      confirmationToken: v.string(),
      servicePaymentNumber: v.union(v.string(), v.null()),
      signatureTypedName: v.union(v.string(), v.null()),
      totalUsd: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const payment = await ctx.db.get(args.paymentId);
    if (!payment) return null;
    return {
      status: payment.status,
      confirmationToken: payment.confirmationToken,
      servicePaymentNumber: payment.servicePaymentNumber ?? null,
      signatureTypedName: payment.signatureTypedName ?? null,
      totalUsd: payment.totalUsd,
    };
  },
});

/**
 * Test-only: mark a confirmed band payment paid without the heavy payouts queue UI.
 */
export const markBandPaymentPaid = mutation({
  args: {
    paymentId: v.id("eventBandPayments"),
    servicePaymentNumber: v.string(),
  },
  returns: v.object({
    status: v.literal("paid"),
    servicePaymentNumber: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const payment = await ctx.db.get(args.paymentId);
    if (!payment) throw new Error("Band payment not found.");
    if (payment.status !== "confirmed") {
      throw new Error(`Expected confirmed payment, got ${payment.status}.`);
    }
    const servicePaymentNumber = args.servicePaymentNumber.trim();
    if (!servicePaymentNumber) throw new Error("Service payment number is required.");
    const now = Date.now();
    await ctx.db.patch(payment._id, {
      status: "paid",
      servicePaymentNumber,
      paidAt: now,
      paidByUserId: "e2e-manager",
      paidByName: "E2E Admin",
      paidByEmail: "e2e-admin@arborlive.test",
      bandNotifiedAt: now,
      updatedAt: now,
    });
    return { status: "paid" as const, servicePaymentNumber };
  },
});

export const getLatestCrewApplicationByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      applicationId: v.id("crewApplications"),
      status: v.string(),
      name: v.string(),
      email: v.string(),
      vertical: v.string(),
      discipline: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const rows = await ctx.db.query("crewApplications").order("desc").take(50);
    const match = rows.find((row) => row.email === email);
    if (!match) return null;
    return {
      applicationId: match._id,
      status: match.status,
      name: match.name,
      email: match.email,
      vertical: match.vertical,
      discipline: match.discipline,
    };
  },
});

/**
 * Test-only: latest booking request for a Stanford email (public wizard submit).
 */
export const getLatestBookingRequestByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      requestId: v.id("eventRequests"),
      status: v.string(),
      requestNumber: v.union(v.string(), v.null()),
      publicToken: v.union(v.string(), v.null()),
      eventName: v.union(v.string(), v.null()),
      email: v.string(),
      path: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const rows = await ctx.db
      .query("eventRequests")
      .withIndex("by_email", (q) => q.eq("email", email))
      .order("desc")
      .take(20);
    const match = rows[0];
    if (!match) return null;
    return {
      requestId: match._id,
      status: match.status,
      requestNumber: match.requestNumber ?? null,
      publicToken: match.publicToken ?? null,
      eventName: match.eventName ?? null,
      email: match.email,
      path: `/dashboard/ops-center/requests/${match._id}`,
    };
  },
});

/**
 * Test-only: invoice editor / payment state by id.
 */
export const getInvoiceEditorState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      invoiceId: v.id("invoices"),
      invoiceNumber: v.string(),
      status: v.string(),
      publicApprovalToken: v.union(v.string(), v.null()),
      publicPath: v.union(v.string(), v.null()),
      paymentReceivedAt: v.union(v.number(), v.null()),
      paymentReceivedAmountUsd: v.union(v.number(), v.null()),
      paymentReceivedReference: v.union(v.string(), v.null()),
      paymentUndoneAt: v.union(v.number(), v.null()),
      clientApprovalStatus: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    const token = invoice.publicApprovalToken ?? null;
    return {
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      publicApprovalToken: token,
      publicPath: token ? `/event/${token}` : null,
      paymentReceivedAt: invoice.paymentReceivedAt ?? null,
      paymentReceivedAmountUsd: invoice.paymentReceivedAmountUsd ?? null,
      paymentReceivedReference: invoice.paymentReceivedReference ?? null,
      paymentUndoneAt: invoice.paymentUndoneAt ?? null,
      clientApprovalStatus: invoice.clientApprovalStatus ?? null,
    };
  },
});

/**
 * Test-only: latest band application by contact email.
 */
export const getLatestBandApplicationByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      applicationId: v.id("bandApplications"),
      status: v.string(),
      contactName: v.string(),
      contactEmail: v.string(),
      bandDisplayName: v.string(),
      organizationId: v.union(v.string(), v.null()),
      declineReason: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const rows = await ctx.db
      .query("bandApplications")
      .withIndex("by_contactEmail", (q) => q.eq("contactEmail", email))
      .order("desc")
      .take(20);
    const match = rows[0];
    if (!match) return null;
    return {
      applicationId: match._id,
      status: match.status,
      contactName: match.contactName,
      contactEmail: match.contactEmail,
      bandDisplayName: match.bandDisplayName,
      organizationId: match.organizationId ?? null,
      declineReason: match.declineReason ?? null,
    };
  },
});

/**
 * Test-only: event venue linkage after VenuePicker save.
 */
export const getEventVenueState = query({
  args: { eventId: v.id("events") },
  returns: v.union(
    v.null(),
    v.object({
      eventId: v.id("events"),
      title: v.string(),
      venueId: v.union(v.id("venues"), v.null()),
      venueName: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const event = await ctx.db.get(args.eventId);
    if (!event) return null;
    return {
      eventId: event._id,
      title: event.title,
      venueId: event.venueId ?? null,
      venueName: event.venueName ?? null,
    };
  },
});

/**
 * Test-only: resolve venue by exact name (most recent).
 */
export const getLatestVenueByName = query({
  args: { name: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      venueId: v.id("venues"),
      name: v.string(),
      path: v.string(),
      kind: v.string(),
      venueType: v.string(),
      address: v.union(v.string(), v.null()),
      googleMapsUrl: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const name = args.name.trim();
    const rows = await ctx.db.query("venues").order("desc").take(100);
    const match = rows.find((row) => row.name === name);
    if (!match) return null;
    return {
      venueId: match._id,
      name: match.name,
      path: match.path,
      kind: match.kind,
      venueType: match.venueType,
      address: match.address ?? null,
      googleMapsUrl: match.googleMapsUrl ?? null,
    };
  },
});

/**
 * Test-only: drop Better Auth JWKS so keys regenerate under the current secret.
 * Needed after accidental BETTER_AUTH_SECRET rotation against a shared deployment.
 */
export const clearAuthJwks = mutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "jwks",
      paginationOpts: { cursor: null, numItems: 100 },
    });
    const list = Array.isArray(rows)
      ? rows
      : Array.isArray((rows as { page?: unknown[] })?.page)
        ? ((rows as { page: unknown[] }).page ?? [])
        : [];
    let deleted = 0;
    for (const row of list) {
      const id = getId(row);
      if (!id) continue;
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: {
          model: "jwks",
          where: [{ field: "_id", value: id }],
        },
      });
      deleted += 1;
    }
    return { deleted };
  },
});

/* ------------------------------------------------------------------ *
 * Batch 4 — hiring completion (crew triage, crew/band onboarding)
 * ------------------------------------------------------------------ */

/**
 * Test-only: submitted crew application ready for admin triage
 * (trainee / convert / turn away) without driving the public apply form.
 */
export const seedSubmittedCrewApplication = mutation({
  args: {
    name: v.optional(v.string()),
    email: v.optional(v.string()),
  },
  returns: v.object({
    applicationId: v.id("crewApplications"),
    name: v.string(),
    email: v.string(),
    queuePath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const name = args.name?.trim() || `E2E Triage Applicant ${now}`;
    const email =
      args.email?.trim().toLowerCase() || `e2e.triage.${now}@stanford.edu`;

    const applicationId = await ctx.db.insert("crewApplications", {
      status: "submitted",
      name,
      email,
      phone: "6505550199",
      heardAboutUs: "E2E test suite",
      experience: "E2E test suite",
      vertical: "Crew",
      discipline: "Sound",
      crewAvailabilityDays: ["friday"],
      stanfordPosition: "undergrad",
      gradYear: 2028,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    return {
      applicationId,
      name,
      email,
      queuePath: "/dashboard/users/crew-applications",
    };
  },
});

/**
 * Test-only: a trainee assigned to a crewed event. With `trainingEnded` the
 * event (and their trainee shift) was two days ago, so the queue shows them
 * under "Decision needed"; otherwise it's two weeks out.
 */
export const seedTraineeApplication = mutation({
  args: { name: v.string(), trainingEnded: v.boolean() },
  returns: v.object({ applicationId: v.id("crewApplications"), eventId: v.id("events") }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const startAt = args.trainingEnded ? now - 48 * hour : now + 14 * 24 * hour;
    const endAt = startAt + 4 * hour;
    const eventId = await ctx.db.insert("events", {
      title: `E2E Training Event ${now}`,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });
    const applicationId = await ctx.db.insert("crewApplications", {
      status: "trainee",
      name: args.name,
      email: `e2e.trainee.${now}@stanford.edu`,
      phone: "6505550199",
      heardAboutUs: "E2E test suite",
      vertical: "Crew",
      discipline: "Sound",
      stanfordPosition: "undergrad",
      submittedAt: now - 30 * 24 * hour,
      reviewedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      role: "Trainee",
      personName: args.name,
      crewApplicationId: applicationId,
      callTime: startAt,
      startsAt: startAt,
      endsAt: endAt,
      hours: 4,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });
    return { applicationId, eventId };
  },
});

/**
 * Test-only: crew application triage state (status + trainee shift + convert).
 */
export const getCrewApplicationState = query({
  args: { applicationId: v.id("crewApplications") },
  returns: v.union(
    v.null(),
    v.object({
      applicationId: v.id("crewApplications"),
      status: v.string(),
      name: v.string(),
      email: v.string(),
      reviewedAt: v.union(v.number(), v.null()),
      convertedUserId: v.union(v.string(), v.null()),
      assigneeUserId: v.union(v.string(), v.null()),
      outreachStage: v.union(v.string(), v.null()),
      traineeShiftCount: v.number(),
      traineeShiftEventIds: v.array(v.id("events")),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const application = await ctx.db.get(args.applicationId);
    if (!application) return null;
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_crewApplicationId", (q) =>
        q.eq("crewApplicationId", args.applicationId),
      )
      .take(50);
    return {
      applicationId: application._id,
      status: application.status,
      name: application.name,
      email: application.email,
      reviewedAt: application.reviewedAt ?? null,
      convertedUserId: application.convertedUserId ?? null,
      assigneeUserId: application.assigneeUserId ?? null,
      outreachStage: application.outreachStage ?? null,
      traineeShiftCount: shifts.length,
      traineeShiftEventIds: shifts.map((shift) => shift.eventId),
    };
  },
});

/**
 * Test-only: put a crew user's onboarding back to not_started so the wizard
 * runs from the top. `ensureCrewUser` waives onboarding for other specs.
 */
export const resetCrewOnboarding = mutation({
  args: { userId: v.string() },
  returns: v.object({ ok: v.literal(true), userId: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();

    if (row) {
      await ctx.db.patch(row._id, {
        status: "not_started",
        profileCompletedAt: undefined,
        whatsappAcknowledgedAt: undefined,
        instagramAcknowledgedAt: undefined,
        hasFederalWorkStudy: undefined,
        fwsAcknowledgedAt: undefined,
        narcanCompletedAt: undefined,
        soberMonitorCompletedAt: undefined,
        emergencySopsAcknowledgedAt: undefined,
        crewExpectationsAcknowledgedAt: undefined,
        liftingCompletedAt: undefined,
        hasValidDriversLicense: undefined,
        cartTrainingCompletedAt: undefined,
        studentId: undefined,
        employmentStartDate: undefined,
        hasOtherCampusEmployment: undefined,
        otherCampusEmploymentHours: undefined,
        i9AcknowledgedAt: undefined,
        timecardAcknowledgedAt: undefined,
        contractorPayAcknowledgedAt: undefined,
        agreedToOnboardingDocAt: undefined,
        signatureLegalName: undefined,
        signatureUserAgent: undefined,
        completedAt: undefined,
        waivedAt: undefined,
        waivedByUserId: undefined,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userOnboarding", {
        userId: args.userId,
        flow: "crew",
        status: "not_started",
        createdAt: now,
        updatedAt: now,
      });
    }

    // Stanford path is what the Playwright wizard spec walks; keep it deterministic.
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (profile) {
      await ctx.db.patch(profile._id, {
        payrollMethod: "stanford",
        stanfordPosition: undefined,
        updatedAt: now,
      });
    }

    return { ok: true as const, userId: args.userId };
  },
});

/**
 * Test-only: crew onboarding completion state for wizard assertions.
 */
export const getCrewOnboardingState = query({
  args: { userId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.string(),
      status: v.string(),
      signatureLegalName: v.union(v.string(), v.null()),
      completedAt: v.union(v.number(), v.null()),
      hasFederalWorkStudy: v.union(v.boolean(), v.null()),
      timecardAcknowledged: v.boolean(),
      narcanCompleted: v.boolean(),
      studentId: v.union(v.string(), v.null()),
      i9Acknowledged: v.boolean(),
      stanfordPosition: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const row = await ctx.db
      .query("userOnboarding")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!row) return null;
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    return {
      userId: row.userId,
      status: row.status,
      signatureLegalName: row.signatureLegalName ?? null,
      completedAt: row.completedAt ?? null,
      hasFederalWorkStudy: row.hasFederalWorkStudy ?? null,
      timecardAcknowledged: Boolean(row.timecardAcknowledgedAt),
      narcanCompleted: Boolean(row.narcanCompletedAt),
      studentId: row.studentId ?? null,
      i9Acknowledged: Boolean(row.i9AcknowledgedAt),
      stanfordPosition: profile?.stanfordPosition ?? null,
    };
  },
});

/**
 * Test-only: put a band org's onboarding back to not_started and clear the
 * profile fields the wizard fills, so `/onboarding/artist` runs from the top.
 */
export const resetBandOnboarding = mutation({
  args: { organizationId: v.string() },
  returns: v.object({ ok: v.literal(true), organizationId: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();

    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (row) {
      await ctx.db.patch(row._id, {
        status: "not_started",
        identityCompletedAt: undefined,
        heroCompletedAt: undefined,
        socialsCompletedAt: undefined,
        ratesPayeeCompletedAt: undefined,
        membersCompletedAt: undefined,
        paymentExplainedAt: undefined,
        soloAcknowledgedAt: undefined,
        completedAt: undefined,
        waivedAt: undefined,
        waivedByUserId: undefined,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("organizationOnboarding", {
        organizationId: args.organizationId,
        status: "not_started",
        createdAt: now,
        updatedAt: now,
      });
    }

    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (profile) {
      await ctx.db.patch(profile._id, {
        performerHourlyRateUsd: undefined,
        updatedAt: now,
      });
    }

    return { ok: true as const, organizationId: args.organizationId };
  },
});

/**
 * Test-only: band onboarding completion state plus the rate the wizard saved.
 */
export const getBandOnboardingState = query({
  args: { organizationId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.string(),
      status: v.string(),
      identityCompleted: v.boolean(),
      ratesPayeeCompleted: v.boolean(),
      paymentExplained: v.boolean(),
      soloAcknowledged: v.boolean(),
      completedAt: v.union(v.number(), v.null()),
      displayName: v.union(v.string(), v.null()),
      performerHourlyRateUsd: v.union(v.number(), v.null()),
      designatedPayeeName: v.union(v.string(), v.null()),
      designatedPayeePayoutMethod: v.union(v.literal("pickup"), v.literal("delivery"), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const row = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!row) return null;
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    const payoutMethod = profile?.designatedPayeePayoutMethod;
    return {
      organizationId: row.organizationId,
      status: row.status,
      identityCompleted: Boolean(row.identityCompletedAt),
      ratesPayeeCompleted: Boolean(row.ratesPayeeCompletedAt),
      paymentExplained: Boolean(row.paymentExplainedAt),
      soloAcknowledged: Boolean(row.soloAcknowledgedAt),
      completedAt: row.completedAt ?? null,
      displayName: profile?.displayName ?? null,
      performerHourlyRateUsd: profile?.performerHourlyRateUsd ?? null,
      designatedPayeeName: profile?.designatedPayeeName ?? null,
      designatedPayeePayoutMethod:
        payoutMethod === "pickup" || payoutMethod === "delivery" ? payoutMethod : null,
    };
  },
});

/* ------------------------------------------------------------------ *
 * Batch 5 — ops depth (pull list, damage create, scheduling, series)
 * ------------------------------------------------------------------ */

/**
 * Test-only: persisted pull-list lines after the Equipment tab editor saves.
 */
export const getPullListState = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    lineCount: v.number(),
    totalPieces: v.number(),
    lines: v.array(
      v.object({
        id: v.id("eventPullListItems"),
        label: v.string(),
        lineKind: v.string(),
        quantityRequired: v.number(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(200);
    return {
      lineCount: rows.length,
      totalPieces: rows.reduce((sum, row) => sum + row.quantityRequired, 0),
      lines: rows.map((row) => ({
        id: row._id,
        label: row.label,
        lineKind: row.lineKind ?? (row.packageId ? "package" : "type"),
        quantityRequired: row.quantityRequired,
      })),
    };
  },
});

/**
 * Test-only: newest damage report for an asset tag (damage wizard create).
 */
export const getLatestDamageReportByAssetId = query({
  args: { assetId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      reportId: v.id("damageReports"),
      status: v.string(),
      assetId: v.string(),
      severity: v.union(v.number(), v.null()),
      operability: v.union(v.string(), v.null()),
      notes: v.union(v.string(), v.null()),
      eventId: v.union(v.id("events"), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const assetId = args.assetId.trim();
    const item = await ctx.db
      .query("inventoryItems")
      .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
      .unique();
    if (!item) return null;
    const rows = await ctx.db
      .query("damageReports")
      .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", item._id))
      .order("desc")
      .take(20);
    const match = rows[0];
    if (!match) return null;
    return {
      reportId: match._id,
      status: match.status,
      assetId,
      severity: match.severity ?? null,
      operability: match.operability ?? null,
      notes: match.notes ?? null,
      eventId: match.eventId ?? null,
    };
  },
});

/**
 * Test-only: read a band organization profile by org display name.
 */
export const getBandOrganizationProfileByDisplayName = query({
  args: { displayName: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.string(),
      displayName: v.optional(v.string()),
      bio: v.optional(v.string()),
      performerHourlyRateUsd: v.optional(v.number()),
      publicListing: v.optional(v.boolean()),
      publicSlug: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const org = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_displayName", (q) => q.eq("displayName", args.displayName))
      .first();
    if (!org) return null;
    return {
      organizationId: org.organizationId,
      displayName: org.displayName,
      bio: org.bio,
      performerHourlyRateUsd: org.performerHourlyRateUsd,
      publicListing: org.publicListing,
      publicSlug: org.publicSlug,
    };
  },
});

/**
 * Test-only: read a band organization profile by org id.
 */
/** Test-only: set an artist's booking contact, listed members and listing (artist directory). */
export const setArtistBookingContact = mutation({
  args: {
    organizationId: v.string(),
    mainContactName: v.optional(v.string()),
    mainContactEmail: v.optional(v.string()),
    mainContactPhone: v.optional(v.string()),
    bandMembers: v.optional(v.array(v.string())),
    oneLiner: v.optional(v.string()),
    publicListing: v.optional(v.boolean()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!profile) throw new Error("Artist profile not found. Run ensureBandPayeeUser first.");
    await ctx.db.patch(profile._id, {
      mainContactName: args.mainContactName,
      mainContactEmail: args.mainContactEmail,
      mainContactPhone: args.mainContactPhone,
      bandMembers: args.bandMembers,
      oneLiner: args.oneLiner,
      publicListing: args.publicListing,
      updatedAt: Date.now(),
    });
    return { ok: true as const };
  },
});

export const getBandOrganizationProfileByOrgId = query({
  args: { organizationId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      organizationId: v.string(),
      displayName: v.optional(v.string()),
      bio: v.optional(v.string()),
      performerHourlyRateUsd: v.optional(v.number()),
      publicListing: v.optional(v.boolean()),
      publicSlug: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const org = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", args.organizationId))
      .unique();
    if (!org) return null;
    return {
      organizationId: org.organizationId,
      displayName: org.displayName,
      bio: org.bio,
      performerHourlyRateUsd: org.performerHourlyRateUsd,
      publicListing: org.publicListing,
      publicSlug: org.publicSlug,
    };
  },
});

/**
 * Test-only: count of schedule blocks for a given event.
 */
export const getEventScheduleBlockCount = query({
  args: { eventId: v.id("events") },
  returns: v.object({ count: v.number() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .collect();
    return { count: blocks.length };
  },
});

/**
 * Test-only: schedule block info (type + label per block) for a given event.
 */
export const getOccurrenceScheduleBlocks = query({
  args: { eventId: v.id("events") },
  returns: v.array(
    v.object({ blockType: v.string(), label: v.string() }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .collect();
    return blocks.map((b) => ({ blockType: b.blockType, label: b.label }));
  },
});

/**
 * Test-only: a two-day booking (one draft invoice, two upcoming day events),
 * grouped the way a real booking is (`syncMultiDayGroupForInvoice`).
 */
export const seedMultiDayBooking = mutation({
  args: { title: v.string() },
  returns: v.object({
    invoiceId: v.id("invoices"),
    groupId: v.id("eventSeries"),
    eventIds: v.array(v.id("events")),
    startAts: v.array(v.number()),
    groupPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber: `ALINV-${makeInvoiceSuffix()}`,
      status: "draft",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: "E2E Multi-day Client",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 0,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 0,
      totalUsd: 0,
      publicApprovalToken: makeToken(),
      clientApprovalStatus: "pending",
      createdAt: now,
      updatedAt: now,
    });
    const eventIds: Id<"events">[] = [];
    const startAts: number[] = [];
    for (const [index, daysAhead] of [20, 21].entries()) {
      const window = futureEventWindow(daysAhead);
      startAts.push(window.startAt);
      eventIds.push(
        await ctx.db.insert("events", {
          title: `${args.title} — Day ${index + 1}`,
          // Day 2 differs from Day 1 so tests can tell an edit stayed on one day.
          status: index === 0 ? "tentative" : "ready",
          notes: index === 0 ? undefined : "Day 2 notes",
          visibility: "public",
          publicToken: makeToken(),
          invoiceId,
          startAt: window.startAt,
          endAt: window.endAt,
          timezone: "America/Los_Angeles",
          spansMultipleDays: false,
          setupOnly: false,
          strikeOnly: false,
          requiresShowWindow: true,
          venueName: "E2E Multi-day Venue",
          eventType: "Crewed Event",
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    const groupId = await syncMultiDayGroupForInvoice(ctx, invoiceId, now);
    if (!groupId) throw new Error("Expected a multi-day group.");
    return {
      invoiceId,
      groupId,
      eventIds,
      startAts,
      groupPath: `/dashboard/events/series/${groupId}`,
    };
  },
});

/** Test-only: the event fields group edits can touch. */
export const getEventFields = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    title: v.string(),
    status: v.string(),
    notes: v.union(v.string(), v.null()),
    teamsInterested: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    return {
      title: event.title,
      status: event.status,
      notes: event.notes ?? null,
      teamsInterested: event.teamsInterested ?? [],
    };
  },
});

/** Test-only: an event's positions (label + template key). */
export const getEventPositions = query({
  args: { eventId: v.id("events") },
  returns: v.array(v.object({ label: v.string(), templateKey: v.union(v.string(), v.null()) })),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db
      .query("eventArtistNeeds")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(100);
    return rows.map((row) => ({ label: row.label ?? "", templateKey: row.templateKey ?? null }));
  },
});

/**
 * Test-only: series shape behind an occurrence event (recurring create).
 */
export const getEventSeriesStateByEventId = query({
  args: { eventId: v.id("events") },
  returns: v.union(
    v.null(),
    v.object({
      seriesId: v.id("eventSeries"),
      title: v.string(),
      kind: v.union(v.literal("recurring"), v.literal("multi_day")),
      intervalWeeks: v.optional(v.number()),
      updatedAt: v.number(),
      occurrenceCount: v.number(),
      occurrenceTitles: v.array(v.string()),
      occurrenceIds: v.array(v.id("events")),
      seriesPath: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const event = await ctx.db.get(args.eventId);
    if (!event?.seriesId) return null;
    const series = await ctx.db.get(event.seriesId);
    if (!series) return null;
    const occurrences = await ctx.db
      .query("events")
      .withIndex("by_seriesId_and_occurrenceIndex", (q) => q.eq("seriesId", series._id))
      .take(100);
    return {
      seriesId: series._id,
      title: series.title,
      kind: series.kind,
      intervalWeeks: series.intervalWeeks,
      updatedAt: series.updatedAt,
      occurrenceCount: occurrences.length,
      occurrenceTitles: occurrences.map((row) => row.title),
      occurrenceIds: occurrences.map((row) => row._id),
      seriesPath: `/dashboard/events/series/${series._id}`,
    };
  },
});

/* ------------------------------------------------------------------ *
 * Batch 6 — secondary surfaces (timecards, short links, public pages)
 * ------------------------------------------------------------------ */

/**
 * Test-only: a finished crew shift inside the current pay period, so it shows
 * on `/dashboard/timecards/mine` and the admin overview. Timecards are derived
 * from `eventCrewShifts` — there is no timecard row to seed directly.
 */
export const seedTimecardShift = mutation({
  args: {
    userId: v.string(),
    title: v.optional(v.string()),
  },
  returns: v.object({
    eventId: v.id("events"),
    shiftId: v.id("eventCrewShifts"),
    title: v.string(),
    hours: v.number(),
    periodLabel: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const title = args.title?.trim() || `E2E Timecard Event ${now}`;
    const period = payPeriodForDate(now);

    // Keep the whole shift inside the current period so both the crew view and
    // the admin overview (which defaults to period index 0) pick it up.
    const endsAt = Math.min(now - 60_000, period.endMs - 60_000);
    const startsAt = Math.max(endsAt - 3 * 60 * 60 * 1000, period.startMs + 60_000);
    const hours = Math.max(0, (endsAt - startsAt) / (60 * 60 * 1000));

    const eventId = await ctx.db.insert("events", {
      title,
      status: "completed",
      visibility: "internal",
      publicToken: makeToken(),
      startAt: startsAt,
      endAt: endsAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });

    const shiftId = await ctx.db.insert("eventCrewShifts", {
      eventId,
      role: "Sound",
      userId: args.userId,
      startsAt,
      endsAt,
      hours,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });

    return { eventId, shiftId, title, hours, periodLabel: period.label };
  },
});

/**
 * Test-only: an event that ended `hoursAgo` hours ago with a show shift for the
 * user, so it owes them a review and photos in post-event work.
 */
export const seedEndedShowShift = internalMutation({
  args: {
    userId: v.string(),
    title: v.optional(v.string()),
    hoursAgo: v.optional(v.number()),
    venueName: v.optional(v.string()),
  },
  returns: v.object({ eventId: v.id("events"), title: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const title = args.title?.trim() || `E2E Ended Show ${now}`;
    const endAt = now - (args.hoursAgo ?? 2) * 60 * 60 * 1000;
    const startAt = endAt - 3 * 60 * 60 * 1000;
    const eventId = await ctx.db.insert("events", {
      title,
      status: "completed",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      ...(args.venueName ? { venueName: args.venueName } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const scheduleBlockId = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "show",
      label: "Show",
      dayIndex: 0,
      startsAt: startAt,
      endsAt: endAt,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      scheduleBlockId,
      role: "Sound",
      userId: args.userId,
      startsAt: startAt,
      endsAt: endAt,
      hours: 3,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });
    return { eventId, title };
  },
});

/** Test-only: mark every evening as usually free or rarely free. */
export const seedUsualEvenings = internalMutation({
  args: { userId: v.string(), level: v.union(v.literal("usually"), v.literal("rarely")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", args.userId))
      .unique();
    if (!profile) throw new Error("Profile not found");
    const { level } = args;
    await ctx.db.patch(profile._id, {
      usualEvenings: {
        monday: level,
        tuesday: level,
        wednesday: level,
        thursday: level,
        friday: level,
        saturday: level,
        sunday: level,
      },
      usualEveningsSetAt: Date.now(),
    });
    return null;
  },
});

/** Test-only: clear a user's ended show shifts, so Home's post-event cards start from none. */
export const clearCrewShifts = internalMutation({
  args: { userId: v.string() },
  returns: v.object({ deletedShifts: v.number() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_userId_and_startsAt", (q) => q.eq("userId", args.userId))
      .take(500);
    for (const shift of shifts) await ctx.db.delete(shift._id);
    return { deletedShifts: shifts.length };
  },
});

/**
 * Test-only: short link lookup by slug for CRUD assertions.
 */
export const getShortLinkBySlug = query({
  args: { slug: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      shortLinkId: v.id("shortLinks"),
      slug: v.string(),
      destinationUrl: v.string(),
      label: v.union(v.string(), v.null()),
      enabled: v.boolean(),
      expiryMode: v.string(),
      clickCount: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const slug = args.slug.trim().toLowerCase();
    const match = await ctx.db
      .query("shortLinks")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!match) return null;
    return {
      shortLinkId: match._id,
      slug: match.slug,
      destinationUrl: match.destinationUrl,
      label: match.label ?? null,
      enabled: match.enabled,
      expiryMode: match.expiryMode,
      clickCount: match.clickCount,
    };
  },
});

/**
 * Test-only: standalone inventory item with an asset tag for the public
 * lost-and-found page at `/e/{assetId}`.
 */
export const seedLostFoundAsset = mutation({
  args: { assetId: v.optional(v.string()) },
  returns: v.object({
    inventoryItemId: v.id("inventoryItems"),
    typeId: v.id("inventoryTypes"),
    assetId: v.string(),
    typeName: v.string(),
    publicPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const assetId = args.assetId?.trim() || `E2E-LF-${String(now).slice(-6)}`;
    const typeName = `E2E Lost Found Type ${now}`;

    const type = { name: typeName, category: "misc", model: "E2E-LF-1" };
    const typeId = await ctx.db.insert("inventoryTypes", {
      ...type,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    const inventoryItemId = await ctx.db.insert("inventoryItems", {
      assetId,
      typeId,
      searchText: buildItemSearchText({ assetId }, type, []),
      createdAt: now,
      updatedAt: now,
    });

    return {
      inventoryItemId,
      typeId,
      assetId,
      typeName,
      publicPath: `/e/${assetId}`,
    };
  },
});

/**
 * Test-only: delete events seeded by the e2e suite, plus everything hanging off
 * them.
 *
 * Seeded events cluster on identical `startAt` values, and several product
 * queries page with `.take(150)`/`.take(200)`. Once enough runs accumulate, the
 * newest seeded event sorts past the cap and specs start failing on a shared
 * deployment for reasons that have nothing to do with the code under test.
 *
 * Only touches rows whose event title starts with the e2e prefix, and only ones
 * older than `olderThanHours` so a concurrently running suite is left alone.
 */
export const pruneE2eSeedData = mutation({
  args: {
    olderThanHours: v.optional(v.number()),
    limit: v.optional(v.number()),
    /** Report what would be deleted without deleting it. */
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    scannedEvents: v.number(),
    matchedEvents: v.number(),
    deletedEvents: v.number(),
    deletedRequests: v.number(),
    deletedChildren: v.number(),
    dryRun: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const olderThanHours = args.olderThanHours ?? 2;
    const limit = Math.min(args.limit ?? 200, 500);
    const dryRun = args.dryRun ?? false;
    const cutoff = Date.now() - olderThanHours * 60 * 60 * 1000;

    const candidates = await ctx.db.query("events").withIndex("by_createdAt").take(2000);
    const doomed = candidates
      .filter((event) => event.title.startsWith("E2E ") && event.createdAt < cutoff)
      .slice(0, limit);

    if (dryRun) {
      return {
        scannedEvents: candidates.length,
        matchedEvents: doomed.length,
        deletedEvents: 0,
        deletedRequests: 0,
        deletedChildren: 0,
        dryRun: true,
      };
    }

    let deletedChildren = 0;
    for (const event of doomed) {
      // Unrolled rather than looped over a table-name array: Convex cannot infer
      // a shared `by_eventId` index across a union of table names.
      for (const row of await ctx.db
        .query("eventScheduleBlocks")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventCrewShifts")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventCrewAvailabilityResponses")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventPullListItems")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventArtifacts")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventExpenseReports")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventBandParticipations")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventBandPayments")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventRentalFulfillments")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventRentalUnits")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventPaymentProofSubmissions")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("eventMarketingDesigns")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }
      for (const row of await ctx.db
        .query("damageReports")
        .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
        .take(500)) {
        await ctx.db.delete(row._id);
        deletedChildren += 1;
      }

      await ctx.db.delete(event._id);
    }

    // Prune stale E2E booking requests. The event pass above deletes the events
    // a converted request spawned, but leaves the request and its draft invoice
    // orphaned — and `eventRequests.list` pages with `.take(100)`, so orphaned
    // requests eventually push freshly seeded ones out of the inbox the same way
    // accumulated events broke `crew-availability-assign`. Bounded smaller than
    // the event pass: each request cascades into an invoice + event, so a pass
    // here is heavier per row.
    const requestRows = await ctx.db.query("eventRequests").order("asc").take(2000);
    const doomedRequests = requestRows
      .filter(
        (row) =>
          row.createdAt < cutoff &&
          (row.eventName?.startsWith("E2E ") ?? false) &&
          (row.status === "converted" || row.status === "declined"),
      )
      .slice(0, Math.min(limit, 25));
    let deletedRequests = 0;
    let deletedEventCount = doomed.length;
    for (const request of doomedRequests) {
      if (request.linkedInvoiceId) {
        const invoice = await ctx.db.get(request.linkedInvoiceId);
        if (invoice && (invoice.clientGroupName?.startsWith("E2E ") ?? false)) {
          await deleteInvoiceRecord(ctx, invoice._id);
          deletedChildren += 1;
        }
      }
      for (const event of await listEventsLinkedToRequest(ctx, request)) {
        await deleteEventRecord(ctx, event._id);
        deletedEventCount += 1;
        deletedChildren += 1;
      }
      await ctx.db.delete(request._id);
      deletedRequests += 1;
    }

    return {
      scannedEvents: candidates.length,
      matchedEvents: doomed.length,
      deletedEvents: deletedEventCount,
      deletedRequests,
      deletedChildren,
      dryRun: false,
    };
  },
});

/**
 * Test-only: prune stale stamped E2E users (invite-created accounts like
 * `e2e.crew.<ts>@arborlive.test`) so they never accumulate on a shared
 * deployment. Unlike the stable per-purpose accounts, these carry a timestamp
 * and were created by specs that must use a fresh identity (one-time invites);
 * if they pile up they pollute every name-keyed picker — the mention menu's
 * `extractMentionedUserIds` resolves a `@Name` token to *every* candidate with
 * that name, so two dozen "E2E Crew" members turn one mention into a
 * "You can mention at most 20 people" refusal.
 *
 * Stable accounts (`e2e-admin@`, `e2e-crew@`, `e2e-access-target@`, …) contain
 * no timestamp and are never touched.
 */
export const pruneStaleE2eUsers = mutation({
  args: {
    olderThanHours: v.optional(v.number()),
    limit: v.optional(v.number()),
    /** Report what would be deleted without deleting it. */
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    scannedUsers: v.number(),
    matchedUsers: v.number(),
    deletedUsers: v.number(),
    dryRun: v.boolean(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const olderThanHours = args.olderThanHours ?? 2;
    const limit = Math.min(args.limit ?? 50, 200);
    const dryRun = args.dryRun ?? false;
    const cutoff = Date.now() - olderThanHours * 60 * 60 * 1000;

    const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "user",
      paginationOpts: { cursor: null, numItems: 2000 },
    });
    const users = (result?.page ?? []) as Array<{
      id?: string;
      _id?: string;
      email?: string;
      name?: string | null;
      createdAt?: number;
    }>;

    const stamped = users.filter((user) => {
      const email = (user.email ?? "").toLowerCase();
      if (!/^e2e\.[a-z0-9.]+\.\d{9,}@(?:arborlive\.test|stanford\.edu)$/.test(email)) return false;
      return (user.createdAt ?? 0) < cutoff;
    });

    if (dryRun) {
      return {
        scannedUsers: users.length,
        matchedUsers: stamped.length,
        deletedUsers: 0,
        dryRun: true,
      };
    }

    // Unrolled rather than looped over a table-name array: Convex cannot infer
    // a shared `by_userId` index across a union of table names.
    const deleteByUserId = async (userId: string) => {
      for (const row of await ctx.db.query("userCompensationRates").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("userAdminProfiles").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("userOrganizationMemberships").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("userActiveOrganizations").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("userOnboarding").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("dashboardPreferences").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("eventCrewShifts").withIndex("by_userId_and_startsAt", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("eventCrewMediaStatus").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("eventCrewAvailabilityResponses").withIndex("by_userId", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
      for (const row of await ctx.db.query("crewAvailabilityNights").withIndex("by_userId_and_nightKey", (q) => q.eq("userId", userId)).take(500)) {
        await ctx.db.delete(row._id);
      }
    };

    let deletedUsers = 0;
    for (const user of stamped.slice(0, limit)) {
      const userId = getId(user);
      if (!userId) continue;

      await deleteByUserId(userId);

      // Best-effort Better Auth cascade — never block the prune on it.
      for (const [model, field] of [
        ["account", "userId"],
        ["session", "userId"],
      ] as const) {
        await ctx
          .runMutation(components.betterAuth.adapter.deleteMany as any, {
            input: { model, where: [{ field, value: userId }] },
          })
          .catch(() => undefined);
      }
      await ctx
        .runMutation(components.betterAuth.adapter.deleteOne as any, {
          input: { model: "user", where: [{ field: "_id", value: userId }] },
        })
        .catch(() => undefined);
      deletedUsers += 1;
    }

    return {
      scannedUsers: users.length,
      matchedUsers: stamped.length,
      deletedUsers,
      dryRun: false,
    };
  },
});

/* -------------------------------------------------------------------------- */
/* Batch 8: invoice editor, billing entities, payment proof                    */
/* -------------------------------------------------------------------------- */

const e2eInvoiceLineValidator = v.object({
  section: v.string(),
  order: v.number(),
  label: v.string(),
  provider: v.union(v.string(), v.null()),
  quantity: v.number(),
  rateUsd: v.number(),
  amountUsd: v.number(),
  feeDefinitionId: v.union(v.id("invoiceFeeDefinitions"), v.null()),
});

/**
 * Test-only: server-side totals plus the persisted line items.
 *
 * The editor computes a draft total in the browser (`computeInvoiceDraftTotals`)
 * while the server recomputes independently in `invoices.computeTotals`. Specs
 * assert against this, not the DOM, so a divergence between the two shows up as
 * a failure instead of a passing test that only ever read one of them.
 */
/** An invoice's approval and its versions, oldest first. */
export const getInvoiceRevisionsState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      clientApprovalStatus: v.string(),
      totalUsd: v.number(),
      approvedTotalUsd: v.union(v.number(), v.null()),
      revisions: v.array(
        v.object({
          number: v.number(),
          kind: v.string(),
          totalUsd: v.number(),
          note: v.union(v.string(), v.null()),
          recordedLate: v.boolean(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    const revisions = await ctx.db
      .query("invoiceRevisions")
      .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", args.invoiceId))
      .take(50);
    return {
      clientApprovalStatus: invoice.clientApprovalStatus ?? "pending",
      totalUsd: invoice.totalUsd,
      approvedTotalUsd: invoice.approvedTotalUsd ?? null,
      revisions: revisions.map((revision) => ({
        number: revision.number,
        kind: revision.kind,
        totalUsd: revision.totalUsd,
        note: revision.note ?? null,
        recordedLate: Boolean(revision.recordedLate),
      })),
    };
  },
});

export const getInvoiceTotalsState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      invoiceNumber: v.string(),
      status: v.string(),
      discountType: v.string(),
      discountValue: v.number(),
      discountAmountUsd: v.number(),
      discountWarning: v.union(v.string(), v.null()),
      equipmentSubtotalUsd: v.number(),
      externalRentalsSubtotalUsd: v.number(),
      artistsSubtotalUsd: v.number(),
      crewSubtotalUsd: v.number(),
      feesSubtotalUsd: v.number(),
      subtotalUsd: v.number(),
      totalUsd: v.number(),
      lineItems: v.array(e2eInvoiceLineValidator),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    const lines = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.invoiceId))
      .take(200);
    return {
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      discountType: invoice.discountType,
      discountValue: invoice.discountValue,
      discountAmountUsd: invoice.discountAmountUsd,
      discountWarning: invoice.discountWarning ?? null,
      equipmentSubtotalUsd: invoice.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: invoice.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: invoice.artistsSubtotalUsd,
      crewSubtotalUsd: invoice.crewSubtotalUsd,
      feesSubtotalUsd: invoice.feesSubtotalUsd,
      subtotalUsd: invoice.subtotalUsd,
      totalUsd: invoice.totalUsd,
      lineItems: lines
        .sort((a, b) => a.order - b.order)
        .map((line) => ({
          section: line.section,
          order: line.order,
          label: line.label,
          provider: line.provider ?? null,
          quantity: line.quantity,
          rateUsd: line.rateUsd,
          amountUsd: line.amountUsd,
          feeDefinitionId: line.feeDefinitionId ?? null,
        })),
    };
  },
});

/**
 * Test-only: comment threads for mention/notification regressions. Subject ids
 * are plain strings, so damage threads pass the report's `batchId`.
 */
export const getCommentsState = query({
  args: {
    subjectType: v.union(
      v.literal("event"),
      v.literal("damage_batch"),
      v.literal("event_request"),
    ),
    subjectId: v.string(),
  },
  returns: v.array(
    v.object({
      body: v.string(),
      authorUserId: v.string(),
      mentionedUserIds: v.array(v.string()),
      createdAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db
      .query("comments")
      .withIndex("by_subject_and_createdAt", (q) =>
        q.eq("subjectType", args.subjectType).eq("subjectId", args.subjectId),
      )
      .order("asc")
      .take(100);
    return rows.map((row) => ({
      body: row.body,
      authorUserId: row.authorUserId,
      mentionedUserIds: row.mentionedUserIds,
      createdAt: row.createdAt,
    }));
  },
});

/**
 * Test-only: review/approval state for the two mutually exclusive editor cards.
 *
 * `invoice-editor.tsx` renders "Request portal" when `sourceEventRequestId` is
 * set and "Quote approval" otherwise, and the backend enforces the same split
 * (`markReadyForClientReview` and `regeneratePublicApprovalToken` each reject
 * the other kind). Specs read `isRequestLinked` to assert they seeded the shape
 * the flow under test actually requires.
 */
export const getInvoiceReviewState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      invoiceNumber: v.string(),
      status: v.string(),
      isRequestLinked: v.boolean(),
      clientReviewReadyAt: v.union(v.number(), v.null()),
      clientReadyMessage: v.union(v.string(), v.null()),
      clientApprovalStatus: v.union(v.string(), v.null()),
      clientApprovalSignedName: v.union(v.string(), v.null()),
      approvedAt: v.union(v.number(), v.null()),
      publicApprovalToken: v.union(v.string(), v.null()),
      requestTrackPath: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    const request = invoice.sourceEventRequestId
      ? await ctx.db.get(invoice.sourceEventRequestId)
      : null;
    return {
      invoiceNumber: invoice.invoiceNumber,
      status: invoice.status,
      isRequestLinked: Boolean(invoice.sourceEventRequestId),
      clientReviewReadyAt: invoice.clientReviewReadyAt ?? null,
      clientReadyMessage: invoice.clientReadyMessage ?? null,
      clientApprovalStatus: invoice.clientApprovalStatus ?? null,
      clientApprovalSignedName: invoice.clientApprovalSignedName ?? null,
      approvedAt: invoice.approvedAt ?? null,
      publicApprovalToken: invoice.publicApprovalToken ?? null,
      requestTrackPath: request ? `/request/track/${request.publicToken}` : null,
    };
  },
});

/**
 * Test-only: put a standalone quote in the client's hands the way quotes were
 * shared before sends were recorded: sent, with no `sent` version. Specs that
 * only need a client who can open the link use it, so their version numbers
 * start at the approval. The send flows themselves are driven through the UI
 * in `quote-send-lifecycle.spec.ts`.
 */
export const markQuoteSentUnversioned = mutation({
  args: { invoiceId: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.sourceEventRequestId) throw new Error("Request-linked quotes are sent from the request portal.");
    await ctx.db.patch(invoice._id, { clientReviewReadyAt: Date.now() });
    return null;
  },
});

/**
 * Test-only: make the named terms templates the defaults for new quotes,
 * creating any that don't exist. Clears the flag on every other template so a
 * spec starts from a known set.
 */
export const setDefaultInvoiceTerms = mutation({
  args: {
    labels: v.array(v.string()),
    /** Templates that must exist but stay non-default, for a spec that ticks one by hand. */
    alsoEnsure: v.optional(v.array(v.string())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const templates = await ctx.db.query("invoiceTerms").take(200);
    for (const template of templates) {
      const isDefault = args.labels.includes(template.label);
      if (Boolean(template.isDefault) !== isDefault || (isDefault && !template.active)) {
        await ctx.db.patch(template._id, { isDefault, ...(isDefault ? { active: true } : {}) });
      }
    }
    for (const label of [...args.labels, ...(args.alsoEnsure ?? [])]) {
      if (templates.some((template) => template.label === label)) continue;
      await ctx.db.insert("invoiceTerms", {
        label,
        version: "v1",
        markdown: `${label}: payment and cancellation terms.`,
        active: true,
        ...(args.labels.includes(label) ? { isDefault: true } : {}),
        createdAt: now,
        updatedAt: now,
      });
    }
    return null;
  },
});

/**
 * Test-only: booking-request-linked quote that has NOT been sent for review yet.
 *
 * Deliberately separate from `seedBookingReadyForTrackApprove`, which seeds
 * `clientReviewReadyAt` already set and therefore renders "Withdraw". The
 * send-for-review spec needs to start from the "Ready for review" state.
 */
export const seedRequestLinkedDraftQuote = mutation({
  args: {
    eventName: v.optional(v.string()),
    /** Leave the quote with no terms template, the way drafts made before default terms were. */
    withoutTerms: v.optional(v.boolean()),
  },
  returns: v.object({
    requestId: v.id("eventRequests"),
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    invoiceNumber: v.string(),
    requestNumber: v.string(),
    publicToken: v.string(),
    trackPath: v.string(),
    editorPath: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const seeded = await insertSubmittedBookingRequest(ctx, args.eventName);
    // Sending to the client requires at least one terms template on the quote.
    let termsId = (
      await ctx.db
        .query("invoiceTerms")
        .withIndex("by_active", (q) => q.eq("active", true))
        .take(1)
    )[0]?._id;
    if (!termsId) {
      termsId = await ctx.db.insert("invoiceTerms", {
        label: "E2E Default Terms",
        version: "v1",
        markdown: "E2E default payment and cancellation terms.",
        active: true,
        createdAt: now,
        updatedAt: now,
      });
    }
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "draft",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: seeded.eventName,
      clientContactName: "E2E Requester",
      clientEmail: "e2e.requester@stanford.edu",
      clientPhone: "6505550100",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 250,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 250,
      totalUsd: 250,
      termsIds: args.withoutTerms ? undefined : [termsId],
      clientApprovalStatus: "pending",
      sourceEventRequestId: seeded.requestId,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Request Quote Line",
      quantity: 1,
      rateUsd: 250,
      amountUsd: 250,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: seeded.eventName,
      status: "tentative",
      visibility: "public",
      publicToken: makeToken(),
      startAt: seeded.startAt,
      endAt: seeded.endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      venueName: "E2E Venue",
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      category: "Concert / Showcase",
      host: "E2E Test Org",
      expectedTurnout: 80,
      invoiceId,
      sourceEventRequestId: seeded.requestId,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(seeded.requestId, {
      status: "action_required",
      convertedEventId: eventId,
      convertedEventIds: [eventId],
      linkedInvoiceId: invoiceId,
      reviewedByUserId: "e2e-manager",
      reviewedAt: now,
      updatedAt: now,
    });
    return {
      requestId: seeded.requestId,
      invoiceId,
      eventId,
      invoiceNumber,
      requestNumber: seeded.requestNumber,
      publicToken: seeded.publicToken,
      trackPath: `/request/track/${seeded.publicToken}`,
      editorPath: `/dashboard/ops-center/invoices/${invoiceId}`,
    };
  },
});

/**
 * Test-only: approved quote + linked event + an ACTIVE payment proof submission.
 *
 * `financial-hub-payments-client.tsx` only renders "Invalidate proof" and
 * "Attach receipt" when `row.submission && !row.paymentReceivedAt`, and
 * `listByQueue` only surfaces invoices whose approval status is `approved` and
 * whose event is within the 90-day lookback — so all three have to be seeded
 * together for those buttons to exist at all.
 */
export const seedInvoiceWithProofSubmission = mutation({
  args: {
    clientGroupName: v.optional(v.string()),
  },
  returns: v.object({
    invoiceId: v.id("invoices"),
    eventId: v.id("events"),
    submissionId: v.id("eventPaymentProofSubmissions"),
    invoiceNumber: v.string(),
    paymentReference: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const { startAt, endAt } = futureEventWindow(10);
    const invoiceNumber = `ALINV-${makeInvoiceSuffix()}`;
    const paymentReference = `E2E-REF-${makeInvoiceSuffix()}`;
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber,
      status: "finalized",
      issueDate: new Date(now).toISOString().slice(0, 10),
      managerUserId: "e2e-manager",
      managerName: "E2E Admin",
      managerEmail: "e2e-admin@arborlive.test",
      clientGroupName: args.clientGroupName?.trim() || "E2E Proof Client",
      clientContactName: "E2E Contact",
      clientEmail: "e2e-client@example.com",
      equipmentPricingMode: "nonSubsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 400,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 400,
      totalUsd: 400,
      clientApprovalStatus: "approved",
      // Seeds are settled invoices: payment is open (#406).
      billingFinalizedAt: Date.now(),
      approvedAt: now - 60_000,
      clientApprovalSignedName: "E2E Signer",
      clientIsPaymentSubmitter: true,
      publicApprovalToken: makeToken(),
      publicApprovalTokenExpiresAt: now + 14 * 24 * 60 * 60 * 1000,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_type",
      order: 0,
      label: "E2E Proof Line",
      quantity: 1,
      rateUsd: 400,
      amountUsd: 400,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: `E2E Proof Event ${now}`,
      status: "ready",
      visibility: "public",
      publicToken: makeToken(),
      invoiceId,
      startAt,
      endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      createdAt: now,
      updatedAt: now,
    });
    const submissionId = await ctx.db.insert("eventPaymentProofSubmissions", {
      eventId,
      invoiceId,
      paymentMethod: "ijournal",
      paymentReference,
      financeContactEmail: "e2e-finance@example.com",
      status: "active",
      submittedAt: now,
      createdAt: now,
    });
    return { invoiceId, eventId, submissionId, invoiceNumber, paymentReference };
  },
});

/**
 * Test-only: payment proof submissions plus receipt state for one invoice.
 */
export const getPaymentProofState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.object({
    hasReceipt: v.boolean(),
    paymentReceivedAt: v.union(v.number(), v.null()),
    submissions: v.array(
      v.object({
        submissionId: v.id("eventPaymentProofSubmissions"),
        status: v.union(v.string(), v.null()),
        paymentReference: v.string(),
        invalidationNote: v.union(v.string(), v.null()),
        invalidatedAt: v.union(v.number(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    const submissions = await ctx.db
      .query("eventPaymentProofSubmissions")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", args.invoiceId))
      .take(20);
    return {
      hasReceipt: Boolean(invoice?.paymentReceiptStorageFileId),
      paymentReceivedAt: invoice?.paymentReceivedAt ?? null,
      submissions: submissions.map((row) => ({
        submissionId: row._id,
        status: row.status ?? null,
        paymentReference: row.paymentReference,
        invalidationNote: row.invalidationNote ?? null,
        invalidatedAt: row.invalidatedAt ?? null,
      })),
    };
  },
});

/**
 * Test-only: host org by exact name, with its linked contacts.
 *
 * Scoped by the name the spec seeded rather than "the newest group" — the
 * shared deployment accumulates rows across runs and across worktrees.
 */
export const getInvoiceGroupByName = query({
  args: { name: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      groupId: v.id("invoiceGroups"),
      name: v.string(),
      type: v.string(),
      active: v.boolean(),
      equipmentPricingMode: v.string(),
      contacts: v.array(
        v.object({
          contactId: v.id("invoiceContacts"),
          email: v.union(v.string(), v.null()),
          active: v.boolean(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const group = await ctx.db
      .query("invoiceGroups")
      .withIndex("by_name", (q) => q.eq("name", args.name.trim()))
      .first();
    if (!group) return null;
    const contacts = await ctx.db
      .query("invoiceContacts")
      .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
      .take(100);
    return {
      groupId: group._id,
      name: group.name,
      type: group.type,
      active: group.active,
      equipmentPricingMode: group.equipmentPricingMode ?? "subsidized",
      contacts: contacts.map((row) => ({
        contactId: row._id,
        email: row.email ?? null,
        active: row.active,
      })),
    };
  },
});

/** Test-only: create a host org with normalizedName (for booking search specs). */
export const seedInvoiceGroup = mutation({
  args: {
    name: v.string(),
    type: v.optional(
      v.union(
        v.literal("vso"),
        v.literal("house"),
        v.literal("department"),
        v.literal("individual"),
      ),
    ),
    alias: v.optional(v.string()),
  },
  returns: v.id("invoiceGroups"),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const name = args.name.trim();
    const groupId = await ctx.db.insert("invoiceGroups", {
      name,
      normalizedName: name.trim().toLowerCase().replace(/\s+/g, " "),
      type: args.type ?? "department",
      equipmentPricingMode: "subsidized",
      active: true,
      createdAt: now,
      updatedAt: now,
      lastUsedAt: now,
    });
    const alias = args.alias?.trim();
    if (alias) {
      await ctx.db.insert("invoiceGroupAliases", {
        groupId,
        alias,
        normalizedAlias: alias.toLowerCase().replace(/\s+/g, " "),
        source: "manual",
        createdAt: now,
      });
    }
    return groupId;
  },
});

/**
 * Test-only: the billing identity denormalized onto an invoice.
 *
 * `invoices.createDraft` copies the selected host/contact into
 * `clientGroupName` / `clientContactName` alongside the `groupId` / `contactId`
 * references, so a spec that only checked the ids would miss the snapshot
 * fields the PDF and public quote page actually render.
 */
export const getInvoiceClientState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      hasGroupId: v.boolean(),
      hasContactId: v.boolean(),
      clientGroupName: v.union(v.string(), v.null()),
      clientGroupType: v.union(v.string(), v.null()),
      clientContactName: v.union(v.string(), v.null()),
      clientEmail: v.union(v.string(), v.null()),
      equipmentPricingMode: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    return {
      hasGroupId: Boolean(invoice.groupId),
      hasContactId: Boolean(invoice.contactId),
      clientGroupName: invoice.clientGroupName ?? null,
      clientGroupType: invoice.clientGroupType ?? null,
      clientContactName: invoice.clientContactName ?? null,
      clientEmail: invoice.clientEmail ?? null,
      equipmentPricingMode: invoice.equipmentPricingMode,
    };
  },
});

/* ------------------------------------------------------------------ *
 * Batch 9 — users, access, and rates
 * ------------------------------------------------------------------ */

async function findAuthOrganizationNames(ctx: QueryCtx | MutationCtx) {
  const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "organization",
    paginationOpts: { cursor: null, numItems: 200 },
  });
  const rows = (result?.page ?? []) as Array<{ id?: string; _id?: string; name?: string }>;
  const byId = new Map<string, string>();
  for (const row of rows) {
    const id = getId(row);
    if (id) byId.set(id, row.name ?? id);
  }
  return byId;
}

/**
 * Test-only: everything the Users admin table can change about one user.
 *
 * `authRole` is the field that actually decides admin-ness — `requireAdmin`
 * compares `user.role === "admin"` on the better-auth row, and the client
 * `AdminOnlyGuard` reads the same value through `getSessionShell`. The app-side
 * `userOrganizationMemberships.role` is a separate value that the Users row
 * writes at the same time, so both are returned: a spec that only checked one
 * could pass while the other never moved.
 */
export const getUserAdminStateByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      userId: v.string(),
      name: v.string(),
      email: v.string(),
      authRole: v.string(),
      banned: v.boolean(),
      active: v.boolean(),
      status: v.string(),
      title: v.string(),
      phone: v.string(),
      verticals: v.array(v.string()),
      disciplines: v.array(v.string()),
      defaultOrganizationId: v.string(),
      payrollMethod: v.string(),
      rateMode: v.union(v.string(), v.null()),
      storedHourlyRateUsd: v.union(v.number(), v.null()),
      effectiveHourlyRateUsd: v.union(v.number(), v.null()),
      memberships: v.array(
        v.object({
          organizationId: v.string(),
          organizationName: v.string(),
          role: v.string(),
          active: v.boolean(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as {
      id?: string;
      _id?: string;
      name?: string;
      email?: string;
      role?: string;
      banned?: boolean;
    } | null;
    if (!user) return null;
    const userId = getId(user);
    if (!userId) return null;

    const profile = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const membership = resolveProfileMembership(profile ?? {});
    const rate = await ctx.db
      .query("userCompensationRates")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const settings = await loadInvoiceCrewRateSettings(ctx);
    const orgNames = await findAuthOrganizationNames(ctx);
    const memberships = await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .take(50);

    return {
      userId,
      name: user.name ?? "",
      email: user.email ?? email,
      authRole: user.role ?? "",
      banned: Boolean(user.banned),
      active: resolveUserStatus(profile) === "active",
      status: resolveUserStatus(profile),
      title: profile?.title ?? "",
      phone: profile?.phone ?? "",
      verticals: membership.verticals as string[],
      disciplines: membership.disciplines as string[],
      defaultOrganizationId: profile?.defaultOrganizationId ?? "",
      payrollMethod: normalizePayrollMethod(profile?.payrollMethod),
      rateMode: rate ? normalizeCompensationRateMode(rate.rateMode) : null,
      // The raw stored number. For a pinned (normal/lead) user this is 0 and the
      // effective rate comes from the global settings instead.
      storedHourlyRateUsd: rate ? rate.hourlyRateUsd : null,
      effectiveHourlyRateUsd: rate
        ? resolveUserCompensationHourlyRateUsd(rate, settings)
        : null,
      memberships: memberships.map((row) => ({
        organizationId: row.organizationId,
        organizationName: orgNames.get(row.organizationId) ?? row.organizationId,
        role: row.role,
        active: row.active,
      })),
    };
  },
});

/**
 * Test-only: the invitation for an email, plus the app-side pending row.
 *
 * The invite lives in two places — a better-auth `invitation` (status/role) and
 * a `pendingUserInvites` row (token, verticals, rate, payroll). Cancelling
 * deletes the second and only flips the status on the first, so `pending*`
 * fields are nullable rather than optional.
 */
export const getInvitationStateByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      invitationId: v.string(),
      email: v.string(),
      status: v.string(),
      role: v.string(),
      organizationId: v.string(),
      expiresAt: v.number(),
      pendingRole: v.union(v.string(), v.null()),
      pendingVerticals: v.array(v.string()),
      pendingDisciplines: v.array(v.string()),
      pendingRateMode: v.union(v.string(), v.null()),
      pendingCustomHourlyRateUsd: v.union(v.number(), v.null()),
      pendingPayrollMethod: v.union(v.string(), v.null()),
      hasPendingToken: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "invitation",
      paginationOpts: { cursor: null, numItems: 2000 },
    });
    const rows = (result?.page ?? []) as Array<{
      id?: string;
      _id?: string;
      email?: string;
      status?: string;
      role?: string;
      organizationId?: string;
      expiresAt?: number;
      createdAt?: number;
    }>;
    const matches = rows.filter((row) => (row.email ?? "").toLowerCase() === email);
    if (matches.length === 0) return null;
    const invite = matches.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
    const invitationId = getId(invite);
    if (!invitationId) return null;

    const pending = await ctx.db
      .query("pendingUserInvites")
      .withIndex("by_invitationId", (q) => q.eq("invitationId", invitationId))
      .unique();

    return {
      invitationId,
      email: invite.email ?? email,
      status: invite.status ?? "",
      role: invite.role ?? "",
      organizationId: invite.organizationId ?? "",
      expiresAt: invite.expiresAt ?? 0,
      pendingRole: pending?.role ?? null,
      pendingVerticals: (pending?.verticals ?? []) as string[],
      pendingDisciplines: (pending?.disciplines ?? []) as string[],
      pendingRateMode: pending?.rateMode ?? null,
      pendingCustomHourlyRateUsd: pending?.customHourlyRateUsd ?? null,
      pendingPayrollMethod: pending?.payrollMethod ?? null,
      hasPendingToken: Boolean(pending?.token),
    };
  },
});

/**
 * Test-only: every invitation row for an email, newest first.
 *
 * `getInvitationStateByEmail` returns only the latest match, so it cannot see a
 * duplicate. `inviteUserAdmin` must reuse one pending row per
 * (email, organization) — this is what asserts that.
 */
export const listInvitationsByEmail = query({
  args: { email: v.string() },
  returns: v.array(
    v.object({
      invitationId: v.string(),
      status: v.string(),
      role: v.string(),
      organizationId: v.string(),
      createdAt: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "invitation",
      paginationOpts: { cursor: null, numItems: 2000 },
    });
    const rows = (result?.page ?? []) as Array<{
      id?: string;
      _id?: string;
      email?: string;
      status?: string;
      role?: string;
      organizationId?: string;
      createdAt?: number;
    }>;
    const matches: Array<{
      invitationId: string;
      status: string;
      role: string;
      organizationId: string;
      createdAt: number;
    }> = [];
    for (const row of rows) {
      if ((row.email ?? "").toLowerCase() !== email) continue;
      const invitationId = getId(row);
      if (!invitationId) continue;
      matches.push({
        invitationId,
        status: row.status ?? "",
        role: row.role ?? "",
        organizationId: row.organizationId ?? "",
        createdAt: row.createdAt ?? 0,
      });
    }
    return matches.sort((a, b) => b.createdAt - a.createdAt);
  },
});

/**
 * Test-only: read the global crew rates without writing them.
 *
 * `invoiceSettings.update` writes these globally, which on the shared e2e
 * deployment re-prices every other worktree's crew lines — so the rates spec
 * reads them here and asserts a pinned user resolves to them, instead of
 * setting them.
 */
export const getGlobalCrewRates = query({
  args: {},
  returns: v.object({
    normalRateUsd: v.number(),
    leadRateUsd: v.number(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const settings = await loadInvoiceCrewRateSettings(ctx);
    return {
      normalRateUsd: Math.max(0, settings?.crewNormalRateUsd ?? 0),
      leadRateUsd: Math.max(0, settings?.crewLeadRateUsd ?? settings?.crewOtRateUsd ?? 0),
    };
  },
});

/**
 * Test-only: drop the invitations for an email so the invite spec does not
 * accumulate a row per run on the shared deployment. `listInvitationsAdmin`
 * pages with `.take(2000)`, and `resendInviteAdmin` updates by email rather
 * than by id, so stale duplicates for one address are actively harmful.
 */
export const deleteInvitationsByEmail = mutation({
  args: { email: v.string() },
  returns: v.object({ deletedInvitations: v.number(), deletedPending: v.number() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required.");
    const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "invitation",
      paginationOpts: { cursor: null, numItems: 2000 },
    });
    const rows = (result?.page ?? []) as Array<{ id?: string; _id?: string; email?: string }>;
    let deletedInvitations = 0;
    let deletedPending = 0;
    for (const row of rows) {
      if ((row.email ?? "").toLowerCase() !== email) continue;
      const invitationId = getId(row);
      if (!invitationId) continue;
      const pending = await ctx.db
        .query("pendingUserInvites")
        .withIndex("by_invitationId", (q) => q.eq("invitationId", invitationId))
        .unique();
      if (pending) {
        await ctx.db.delete(pending._id);
        deletedPending += 1;
      }
      const checklist = await ctx.db
        .query("inviteNotionChecklists")
        .withIndex("by_invitationId", (q) => q.eq("invitationId", invitationId))
        .unique();
      if (checklist) await ctx.db.delete(checklist._id);
      await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
        input: {
          model: "invitation",
          where: [{ field: "_id", value: invitationId }],
        },
      });
      deletedInvitations += 1;
    }
    return { deletedInvitations, deletedPending };
  },
});

/**
 * Test-only: force a user's better-auth role.
 *
 * Cleanup only. The promote spec grants admin through the UI (that grant is the
 * thing under test) and demotes the same way, but if it fails in between, an
 * extra admin would be left on the shared deployment for every later run.
 */
export const setAuthUserRole = mutation({
  args: {
    email: v.string(),
    role: v.union(v.literal("admin"), v.literal("member"), v.literal("user")),
  },
  returns: v.object({ ok: v.literal(true), userId: v.string(), role: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const user = await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    });
    const userId = getId(user);
    if (!userId) throw new Error(`No user for ${email}.`);
    await ctx.runMutation(components.betterAuth.adapter.updateOne, {
      input: {
        model: "user",
        where: [{ field: "email", value: email }],
        update: { role: args.role, updatedAt: Date.now() },
      },
    });
    return { ok: true as const, userId, role: args.role };
  },
});

/* -------------------------------------------------------------------------- */
/* Inventory catalog (Batch 10)                                               */
/*                                                                            */
/* The catalog is the one data model every other spec seeds against, and its  */
/* fixtures are not events, so `pruneE2eSeedData` cannot reach them. Each      */
/* catalog spec therefore names what it creates and hands those names back to  */
/* `deleteInventoryCatalogFixtures` in an `afterAll`.                          */
/* -------------------------------------------------------------------------- */

const inventoryResourceLink = v.object({ title: v.string(), url: v.string() });

/**
 * Test-only: idempotent category upsert.
 *
 * `inventoryTypes.create` refuses a category that is missing or inactive, so a
 * spec that drives the type form needs its category to exist first. The
 * shared deployment normally has the defaults, but a fresh anonymous CI
 * deployment does not — and a spec failing on "Unknown or inactive category
 * key" reads as a broken form rather than a missing fixture.
 */
export const ensureInventoryCategory = mutation({
  args: {
    key: v.string(),
    label: v.optional(v.string()),
    publicBucket: v.optional(
      v.union(
        v.literal("lighting"),
        v.literal("sound"),
        v.literal("environmental"),
        v.literal("staging"),
        v.literal("misc"),
      ),
    ),
  },
  returns: v.object({ categoryId: v.id("inventoryCategories"), key: v.string(), label: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const key = args.key.trim().toLowerCase();
    if (!key) throw new Error("Category key is required.");
    const label = args.label?.trim() || key;
    const now = Date.now();
    const existing = await ctx.db
      .query("inventoryCategories")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        active: true,
        publicBucket: args.publicBucket ?? existing.publicBucket,
        updatedAt: now,
      });
      return { categoryId: existing._id, key, label: existing.label };
    }
    const categoryId = await ctx.db.insert("inventoryCategories", {
      key,
      label,
      publicBucket: args.publicBucket,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    return { categoryId, key, label };
  },
});

/** Test-only: idempotent capability upsert (same reasoning as the category). */
export const ensureInventoryCapability = mutation({
  args: { key: v.string(), label: v.optional(v.string()) },
  returns: v.object({ capabilityId: v.id("capabilityDefinitions"), key: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const key = args.key.trim().toLowerCase();
    if (!key) throw new Error("Capability key is required.");
    const now = Date.now();
    const existing = await ctx.db
      .query("capabilityDefinitions")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { active: true, updatedAt: now });
      return { capabilityId: existing._id, key };
    }
    const capabilityId = await ctx.db.insert("capabilityDefinitions", {
      key,
      label: args.label?.trim() || key,
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    return { capabilityId, key };
  },
});

/** Test-only: a catalog type for specs whose subject is something else. */
export const seedInventoryType = mutation({
  args: {
    name: v.string(),
    model: v.optional(v.string()),
    manufacturer: v.optional(v.string()),
    category: v.optional(v.string()),
    msrpUsd: v.optional(v.number()),
    subsidizedRentalPriceUsd: v.optional(v.number()),
    nonSubsidizedRentalPriceUsd: v.optional(v.number()),
    publicListing: v.optional(v.boolean()),
    publicProfile: v.optional(v.boolean()),
    capabilities: v.optional(v.array(v.string())),
  },
  returns: v.object({ typeId: v.id("inventoryTypes"), name: v.string(), model: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const name = args.name.trim();
    const model = args.model?.trim() || `${name} Model`;
    const typeId = await ctx.db.insert("inventoryTypes", {
      name,
      model,
      manufacturer: args.manufacturer?.trim(),
      category: (args.category ?? "misc").trim().toLowerCase(),
      msrpUsd: args.msrpUsd,
      subsidizedRentalPriceUsd: args.subsidizedRentalPriceUsd,
      nonSubsidizedRentalPriceUsd: args.nonSubsidizedRentalPriceUsd,
      rentalPriceUsd: args.nonSubsidizedRentalPriceUsd,
      manualUrls: [],
      capabilities: args.capabilities ?? [],
      publicListing: args.publicListing ?? false,
      publicProfile: args.publicProfile ?? false,
      createdAt: now,
      updatedAt: now,
    });
    return { typeId, name, model };
  },
});

/** Test-only: a storage location, optionally nested under an existing path. */
export const seedStorageLocation = mutation({
  args: { name: v.string(), parentPath: v.optional(v.string()) },
  returns: v.object({
    locationId: v.id("storageLocations"),
    name: v.string(),
    path: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const name = args.name.trim();
    let path = name;
    let parentId: Id<"storageLocations"> | undefined;
    const parentPath = args.parentPath?.trim();
    if (parentPath) {
      const parent = await ctx.db
        .query("storageLocations")
        .withIndex("by_path", (q) => q.eq("path", parentPath))
        .first();
      if (!parent) throw new Error(`No storage location at path "${parentPath}".`);
      parentId = parent._id;
      path = `${parent.path} > ${name}`;
    }
    const locationId = await ctx.db.insert("storageLocations", {
      name,
      parentId,
      path,
      createdAt: now,
      updatedAt: now,
    });
    return { locationId, name, path };
  },
});

/** Test-only: an inventory item pinned to a seeded type. */
export const seedInventoryItem = mutation({
  args: {
    assetId: v.string(),
    typeName: v.string(),
    serialNumber: v.optional(v.string()),
    storageLocationPath: v.optional(v.string()),
  },
  returns: v.object({ itemId: v.id("inventoryItems"), assetId: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const assetId = args.assetId.trim();
    const type = await ctx.db
      .query("inventoryTypes")
      .withIndex("by_name", (q) => q.eq("name", args.typeName.trim()))
      .first();
    if (!type) throw new Error(`No inventory type named "${args.typeName}".`);
    let storageLocationId: Id<"storageLocations"> | undefined;
    const locationPath = args.storageLocationPath?.trim();
    if (locationPath) {
      const location = await ctx.db
        .query("storageLocations")
        .withIndex("by_path", (q) => q.eq("path", locationPath))
        .first();
      if (!location) throw new Error(`No storage location at path "${locationPath}".`);
      storageLocationId = location._id;
    }
    const serialNumber = args.serialNumber?.trim();
    const itemId = await ctx.db.insert("inventoryItems", {
      assetId,
      serialNumber,
      typeId: type._id,
      storageLocationId,
      searchText: buildItemSearchText({ assetId, serialNumber }, type, []),
      createdAt: now,
      updatedAt: now,
    });
    return { itemId, assetId };
  },
});

/**
 * Test-only: everything the types manager writes, read back by name.
 *
 * `linkedItemCount` and `packageLineCount` are the two things
 * `inventoryTypes.remove` refuses on, so a spec asserting the refusal can show
 * *why* the row survived rather than just that it did.
 */
export const getInventoryTypeByName = query({
  args: { name: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      typeId: v.id("inventoryTypes"),
      name: v.string(),
      model: v.string(),
      manufacturer: v.union(v.string(), v.null()),
      category: v.string(),
      description: v.union(v.string(), v.null()),
      tips: v.union(v.string(), v.null()),
      msrpUsd: v.union(v.number(), v.null()),
      subsidizedRentalPriceUsd: v.union(v.number(), v.null()),
      nonSubsidizedRentalPriceUsd: v.union(v.number(), v.null()),
      rentalPriceUsd: v.union(v.number(), v.null()),
      capabilities: v.array(v.string()),
      manualUrls: v.array(inventoryResourceLink),
      gdtfUrls: v.array(inventoryResourceLink),
      publicListing: v.boolean(),
      publicProfile: v.boolean(),
      publicSlug: v.union(v.string(), v.null()),
      linkedItemCount: v.number(),
      packageLineCount: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const type = await ctx.db
      .query("inventoryTypes")
      .withIndex("by_name", (q) => q.eq("name", args.name.trim()))
      .first();
    if (!type) return null;
    const linkedItems = await ctx.db
      .query("inventoryItems")
      .withIndex("by_typeId", (q) => q.eq("typeId", type._id))
      .take(50);
    const packageLines = await ctx.db
      .query("inventoryPackageItems")
      .withIndex("by_typeId", (q) => q.eq("typeId", type._id))
      .take(50);
    return {
      typeId: type._id,
      name: type.name,
      model: type.model,
      manufacturer: type.manufacturer ?? null,
      category: type.category,
      description: type.description ?? null,
      tips: type.tips ?? null,
      msrpUsd: type.msrpUsd ?? null,
      subsidizedRentalPriceUsd: type.subsidizedRentalPriceUsd ?? null,
      nonSubsidizedRentalPriceUsd: type.nonSubsidizedRentalPriceUsd ?? null,
      rentalPriceUsd: type.rentalPriceUsd ?? null,
      capabilities: type.capabilities,
      manualUrls: type.manualUrls,
      gdtfUrls: type.categoryMetadata?.lighting?.gdtfUrls ?? [],
      publicListing: Boolean(type.publicListing),
      publicProfile: Boolean(type.publicProfile),
      publicSlug: type.publicSlug ?? null,
      linkedItemCount: linkedItems.length,
      packageLineCount: packageLines.length,
    };
  },
});

/**
 * Test-only: a package and its fulfillment BOM, read back by name.
 *
 * Content units store per-option line qty separately from unit qty; callers
 * assert the fulfillment-equivalent totals (single-option units × scale),
 * matching quotes/pull lists. Exclusive units are omitted until #116.
 */
export const getInventoryPackageByName = query({
  args: { name: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      packageId: v.id("inventoryPackages"),
      name: v.string(),
      description: v.union(v.string(), v.null()),
      active: v.boolean(),
      packagePriceCents: v.number(),
      subsidizedPackagePriceUsd: v.union(v.number(), v.null()),
      nonSubsidizedPackagePriceUsd: v.union(v.number(), v.null()),
      publicListing: v.boolean(),
      publicBucket: v.union(v.string(), v.null()),
      publicSlug: v.union(v.string(), v.null()),
      items: v.array(
        v.object({
          typeId: v.id("inventoryTypes"),
          typeName: v.string(),
          quantity: v.number(),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const pkg = await ctx.db
      .query("inventoryPackages")
      .withIndex("by_name", (q) => q.eq("name", args.name.trim()))
      .first();
    if (!pkg) return null;
    const bom = await listFulfillmentPackageBom(ctx, pkg._id);
    const items = [];
    for (const line of bom) {
      const type = await ctx.db.get(line.typeId);
      items.push({
        typeId: line.typeId,
        typeName: type?.name ?? "(missing type)",
        quantity: line.quantity,
      });
    }
    items.sort((a, b) => a.typeName.localeCompare(b.typeName));
    return {
      packageId: pkg._id,
      name: pkg.name,
      description: pkg.description ?? null,
      active: pkg.active,
      packagePriceCents: pkg.packagePriceCents,
      subsidizedPackagePriceUsd: pkg.subsidizedPackagePriceUsd ?? null,
      nonSubsidizedPackagePriceUsd: pkg.nonSubsidizedPackagePriceUsd ?? null,
      publicListing: Boolean(pkg.publicListing),
      publicBucket: pkg.publicBucket ?? null,
      publicSlug: pkg.publicSlug ?? null,
      items,
    };
  },
});

/**
 * Test-only: an inventory item plus the containment/location edges around it.
 *
 * `inventoryItems.update` cascades the effective storage location down every
 * contained asset, and prefers the container's location over the one submitted
 * on the form. Both of those are invisible from the item's own row, so the
 * children come back with their resolved paths.
 */
export const getInventoryItemByAssetId = query({
  args: { assetId: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      itemId: v.id("inventoryItems"),
      assetId: v.string(),
      serialNumber: v.union(v.string(), v.null()),
      typeName: v.union(v.string(), v.null()),
      condition: v.union(v.string(), v.null()),
      lifecycle: inventoryLifecycleValue,
      openDamageCount: v.number(),
      notes: v.union(v.string(), v.null()),
      storageLocationPath: v.union(v.string(), v.null()),
      containedInAssetId: v.union(v.string(), v.null()),
      contains: v.array(
        v.object({
          assetId: v.optional(v.string()),
          storageLocationPath: v.union(v.string(), v.null()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const item = await ctx.db
      .query("inventoryItems")
      .withIndex("by_assetId", (q) => q.eq("assetId", args.assetId.trim()))
      .first();
    if (!item?.assetId) return null;
    const type = await ctx.db.get(item.typeId);
    const location = item.storageLocationId ? await ctx.db.get(item.storageLocationId) : null;
    const container = item.containedInAssetId ? await ctx.db.get(item.containedInAssetId) : null;
    const children = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", item._id))
      .take(50);
    const contains = [];
    for (const child of children) {
      const childLocation = child.storageLocationId
        ? await ctx.db.get(child.storageLocationId)
        : null;
      contains.push({
        assetId: child.assetId,
        storageLocationPath: childLocation?.path ?? null,
      });
    }
    contains.sort((a, b) =>
      (a.assetId ?? "").localeCompare(b.assetId ?? ""),
    );
    return {
      itemId: item._id,
      assetId: item.assetId,
      serialNumber: item.serialNumber ?? null,
      typeName: type?.name ?? null,
      condition: item.condition ?? null,
      lifecycle: lifecycleOf(item),
      openDamageCount: item.openDamageCount ?? 0,
      notes: item.notes ?? null,
      storageLocationPath: location?.path ?? null,
      containedInAssetId: container?.assetId ?? null,
      contains,
    };
  },
});

/**
 * Test-only: a storage location by *name*, not path.
 *
 * Looking it up by path would make "the path was composed correctly" circular —
 * the query would only find the row if the assertion already held.
 */
export const getStorageLocationByName = query({
  args: { name: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      locationId: v.id("storageLocations"),
      name: v.string(),
      path: v.string(),
      parentPath: v.union(v.string(), v.null()),
      childPaths: v.array(v.string()),
      linkedItemCount: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const name = args.name.trim();
    const candidates = await ctx.db.query("storageLocations").withIndex("by_path").take(2000);
    const location = candidates.find((row) => row.name === name);
    if (!location) return null;
    const parent = location.parentId ? await ctx.db.get(location.parentId) : null;
    const children = await ctx.db
      .query("storageLocations")
      .withIndex("by_parentId", (q) => q.eq("parentId", location._id))
      .take(50);
    const linkedItems = await ctx.db
      .query("inventoryItems")
      .withIndex("by_storageLocationId", (q) => q.eq("storageLocationId", location._id))
      .take(50);
    return {
      locationId: location._id,
      name: location.name,
      path: location.path,
      parentPath: parent?.path ?? null,
      childPaths: children.map((row) => row.path).sort(),
      linkedItemCount: linkedItems.length,
    };
  },
});

/**
 * Test-only: what the *public* catalog queries expose for a named row.
 *
 * Deliberately reads `publicInventory` rather than the tables. The public
 * `/types` and `/packages` pages are statically rendered with `revalidate =
 * 3600` and refresh through an on-demand `/api/revalidate` call that needs
 * `REVALIDATE_SECRET`, which the e2e stack does not set — so a freshly toggled
 * type will not show up on the rendered page inside a test run. The query is
 * the real contract; the pages get a separate render smoke.
 *
 * The explicit handler return type is load-bearing, not decoration: calling
 * `ctx.runQuery(api.…)` from a module that `api` itself contains makes the
 * inferred type circular, and TypeScript gives up with TS7022/TS7023 on every
 * expression in the body.
 */
type PublicInventoryListing = {
  type: {
    bucket: string;
    name: string;
    publicProfileEnabled: boolean;
    capabilities: string[];
    description: string | null;
    tips: string | null;
    manualCount: number;
    publicSlug: string | null;
  } | null;
  package: {
    bucket: string;
    name: string;
    description: string | null;
    publicSlug: string | null;
  } | null;
};

export const getPublicInventoryListing = query({
  args: {
    typeName: v.optional(v.string()),
    packageName: v.optional(v.string()),
  },
  returns: v.object({
    type: v.union(
      v.null(),
      v.object({
        bucket: v.string(),
        name: v.string(),
        publicProfileEnabled: v.boolean(),
        capabilities: v.array(v.string()),
        description: v.union(v.string(), v.null()),
        tips: v.union(v.string(), v.null()),
        manualCount: v.number(),
        publicSlug: v.union(v.string(), v.null()),
      }),
    ),
    package: v.union(
      v.null(),
      v.object({
        bucket: v.string(),
        name: v.string(),
        description: v.union(v.string(), v.null()),
        publicSlug: v.union(v.string(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, args): Promise<PublicInventoryListing> => {
    assertE2eHelpersEnabled();
    const typeName = args.typeName?.trim();
    const packageName = args.packageName?.trim();

    let type: PublicInventoryListing["type"] = null;
    if (typeName) {
      const rows: Array<{
        bucket: string;
        type: {
          name: string;
          capabilities: string[];
          description?: string;
          publicProfileEnabled: boolean;
          tips?: string;
          manualUrls?: Array<{ title: string; url: string }>;
          publicSlug?: string;
        };
      }> = await ctx.runQuery(api.publicInventory.listPublicTypes, {});
      const row = rows.find((entry) => entry.type.name === typeName);
      if (row) {
        type = {
          bucket: row.bucket,
          name: row.type.name,
          publicProfileEnabled: row.type.publicProfileEnabled,
          capabilities: row.type.capabilities,
          description: row.type.description ?? null,
          tips: row.type.tips ?? null,
          manualCount: row.type.manualUrls?.length ?? 0,
          publicSlug: row.type.publicSlug ?? null,
        };
      }
    }

    let pkg: PublicInventoryListing["package"] = null;
    if (packageName) {
      const rows: Array<{
        bucket: string;
        package: { name: string; description?: string; publicSlug?: string };
      }> = await ctx.runQuery(api.publicInventory.listPublicPackages, {});
      const row = rows.find((entry) => entry.package.name === packageName);
      if (row) {
        pkg = {
          bucket: row.bucket,
          name: row.package.name,
          description: row.package.description ?? null,
          publicSlug: row.package.publicSlug ?? null,
        };
      }
    }

    return { type, package: pkg };
  },
});

/**
 * Test-only: drop the catalog rows a spec named, in dependency order.
 *
 * `pruneE2eSeedData` only knows about events, and catalog rows are read with
 * `.take(500)`/`.take(1500)` caps that a per-run leak would eventually push the
 * newest fixture out of. Deleting is done through `ctx.db` rather than the
 * product mutations on purpose: the product guards ("cannot delete a type with
 * linked items") are the thing under test, and cleanup must not depend on the
 * behaviour a failing spec may have left half-applied.
 */
export const deleteInventoryCatalogFixtures = mutation({
  args: {
    assetIds: v.optional(v.array(v.string())),
    packageNames: v.optional(v.array(v.string())),
    typeNames: v.optional(v.array(v.string())),
    locationNames: v.optional(v.array(v.string())),
    categoryKeys: v.optional(v.array(v.string())),
    capabilityKeys: v.optional(v.array(v.string())),
  },
  returns: v.object({
    deletedItems: v.number(),
    deletedPackages: v.number(),
    deletedPackageLines: v.number(),
    deletedTypes: v.number(),
    deletedLocations: v.number(),
    deletedCategories: v.number(),
    deletedCapabilities: v.number(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    let deletedItems = 0;
    let deletedPackages = 0;
    let deletedPackageLines = 0;
    let deletedTypes = 0;
    let deletedLocations = 0;
    let deletedCategories = 0;
    let deletedCapabilities = 0;

    // Items first: a type or location still referenced by one cannot go away
    // cleanly, and a contained asset must lose its container before the
    // container row disappears.
    for (const rawAssetId of args.assetIds ?? []) {
      const assetId = rawAssetId.trim();
      if (!assetId) continue;
      const item = await ctx.db
        .query("inventoryItems")
        .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
        .first();
      if (!item) continue;
      for (const child of await ctx.db
        .query("inventoryItems")
        .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", item._id))
        .take(100)) {
        await ctx.db.patch(child._id, { containedInAssetId: undefined, updatedAt: Date.now() });
      }
      await ctx.db.delete(item._id);
      deletedItems += 1;
    }

    for (const rawName of args.packageNames ?? []) {
      const name = rawName.trim();
      if (!name) continue;
      const pkg = await ctx.db
        .query("inventoryPackages")
        .withIndex("by_name", (q) => q.eq("name", name))
        .first();
      if (!pkg) continue;
      for (const line of await ctx.db
        .query("inventoryPackageItems")
        .withIndex("by_packageId", (q) => q.eq("packageId", pkg._id))
        .take(200)) {
        await ctx.db.delete(line._id);
        deletedPackageLines += 1;
      }
      const groups = await ctx.db
        .query("inventoryPackageOptionGroups")
        .withIndex("by_packageId", (q) => q.eq("packageId", pkg._id))
        .take(40);
      for (const group of groups) {
        for (const option of await ctx.db
          .query("inventoryPackageOptions")
          .withIndex("by_optionGroupId", (q) => q.eq("optionGroupId", group._id))
          .take(40)) {
          await ctx.db.delete(option._id);
        }
        await ctx.db.delete(group._id);
      }
      await ctx.db.delete(pkg._id);
      deletedPackages += 1;
    }

    for (const rawName of args.typeNames ?? []) {
      const name = rawName.trim();
      if (!name) continue;
      const type = await ctx.db
        .query("inventoryTypes")
        .withIndex("by_name", (q) => q.eq("name", name))
        .first();
      if (!type) continue;
      for (const line of await ctx.db
        .query("inventoryPackageItems")
        .withIndex("by_typeId", (q) => q.eq("typeId", type._id))
        .take(200)) {
        await ctx.db.delete(line._id);
        deletedPackageLines += 1;
      }
      for (const item of await ctx.db
        .query("inventoryItems")
        .withIndex("by_typeId", (q) => q.eq("typeId", type._id))
        .take(100)) {
        await ctx.db.delete(item._id);
        deletedItems += 1;
      }
      await ctx.db.delete(type._id);
      deletedTypes += 1;
    }

    // Deepest paths first, so a parent is never deleted out from under a child.
    const locationNames = new Set((args.locationNames ?? []).map((name) => name.trim()));
    if (locationNames.size) {
      const candidates = await ctx.db.query("storageLocations").withIndex("by_path").take(2000);
      const doomed = candidates
        .filter((row) => locationNames.has(row.name))
        .sort((a, b) => b.path.length - a.path.length);
      for (const location of doomed) {
        for (const item of await ctx.db
          .query("inventoryItems")
          .withIndex("by_storageLocationId", (q) => q.eq("storageLocationId", location._id))
          .take(100)) {
          await ctx.db.patch(item._id, {
            storageLocationId: undefined,
            updatedAt: Date.now(),
          });
        }
        await ctx.db.delete(location._id);
        deletedLocations += 1;
      }
    }

    for (const rawKey of args.categoryKeys ?? []) {
      const key = rawKey.trim().toLowerCase();
      if (!key) continue;
      const category = await ctx.db
        .query("inventoryCategories")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (!category) continue;
      await ctx.db.delete(category._id);
      deletedCategories += 1;
    }

    for (const rawKey of args.capabilityKeys ?? []) {
      const key = rawKey.trim().toLowerCase();
      if (!key) continue;
      const capability = await ctx.db
        .query("capabilityDefinitions")
        .withIndex("by_key", (q) => q.eq("key", key))
        .unique();
      if (!capability) continue;
      await ctx.db.delete(capability._id);
      deletedCapabilities += 1;
    }

    return {
      deletedItems,
      deletedPackages,
      deletedPackageLines,
      deletedTypes,
      deletedLocations,
      deletedCategories,
      deletedCapabilities,
    };
  },
});

/**
 * Test-only: bounded catalog sizes.
 *
 * The admin catalog lists are capped (`inventoryTypes.listOptions` takes 1500,
 * `inventoryPackages.list` takes 500, `inventoryItems.listSummaries` takes
 * 1000). A spec that seeds a row and then cannot find it in a picker is almost
 * always looking at one of those caps rather than at a broken selector, so the
 * numbers are worth being able to read directly.
 */
export const getInventoryCatalogCounts = query({
  args: {},
  returns: v.object({
    types: v.number(),
    items: v.number(),
    packages: v.number(),
    locations: v.number(),
    categories: v.number(),
    capabilities: v.number(),
    truncated: v.boolean(),
  }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const cap = 4000;
    const types = await ctx.db.query("inventoryTypes").take(cap);
    const items = await ctx.db.query("inventoryItems").take(cap);
    const packages = await ctx.db.query("inventoryPackages").take(cap);
    const locations = await ctx.db.query("storageLocations").take(cap);
    const categories = await ctx.db.query("inventoryCategories").take(cap);
    const capabilities = await ctx.db.query("capabilityDefinitions").take(cap);
    return {
      types: types.length,
      items: items.length,
      packages: packages.length,
      locations: locations.length,
      categories: categories.length,
      capabilities: capabilities.length,
      truncated: [types, items, packages, locations].some((rows) => rows.length === cap),
    };
  },
});

/* -------------------------------------------------------------------------- */
/* Batch 14: invoice managers, fee definitions, terms templates                */
/* -------------------------------------------------------------------------- */

function normalizeFeeDefinitionKey(raw: string) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Test-only: a fee definition by its normalized key.
 *
 * `invoiceFeeDefinitions.create` normalizes the key before storing, so lookups
 * normalize too — otherwise a spec that created "E2E Fee 1" via the UI could not
 * find it by the same string it typed.
 */
export const getInvoiceFeeDefinitionByKey = query({
  args: { key: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("invoiceFeeDefinitions"),
      key: v.string(),
      label: v.string(),
      description: v.union(v.string(), v.null()),
      defaultAmountUsd: v.union(v.number(), v.null()),
      active: v.boolean(),
      sortOrder: v.union(v.number(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const row = await ctx.db
      .query("invoiceFeeDefinitions")
      .withIndex("by_key", (q) => q.eq("key", normalizeFeeDefinitionKey(args.key)))
      .unique();
    if (!row) return null;
    return {
      id: row._id,
      key: row.key,
      label: row.label,
      description: row.description ?? null,
      defaultAmountUsd: row.defaultAmountUsd ?? null,
      active: row.active,
      sortOrder: row.sortOrder ?? null,
    };
  },
});

/**
 * Test-only: a terms template by its label.
 */
export const getInvoiceTermsTemplateByLabel = query({
  args: { label: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      id: v.id("invoiceTerms"),
      label: v.string(),
      version: v.string(),
      markdown: v.string(),
      active: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const row = await ctx.db
      .query("invoiceTerms")
      .withIndex("by_label", (q) => q.eq("label", args.label.trim()))
      .first();
    if (!row) return null;
    return {
      id: row._id,
      label: row.label,
      version: row.version,
      markdown: row.markdown,
      active: row.active,
    };
  },
});

/**
 * Test-only: which terms templates an invoice references, plus its
 * additional-terms free text. `termsIds` is the normalized view — the legacy
 * single `termsId` column is folded in so a spec reads one shape.
 */
export const getInvoiceTermsState = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.null(),
    v.object({
      termsIds: v.array(v.id("invoiceTerms")),
      additionalTermsMarkdown: v.union(v.string(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    return {
      termsIds: invoice.termsIds?.length
        ? invoice.termsIds
        : invoice.termsId
          ? [invoice.termsId]
          : [],
      additionalTermsMarkdown: invoice.additionalTermsMarkdown ?? null,
    };
  },
});

/**
 * Test-only: overwrite a user's invoice-manager profile fields (title/phone).
 *
 * The managers roster edits these through `users.updateUserAdmin`; the spec
 * asserts the write with `getUserAdminStateByEmail`, then calls this to restore
 * the shared admin row to its empty default — a failed run must not leave a
 * fixture title on the account other worktrees sign in as.
 */
export const setUserAdminProfileFields = mutation({
  args: {
    email: v.string(),
    title: v.optional(v.string()),
    phone: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const email = args.email.trim().toLowerCase();
    const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
      model: "user",
      where: [{ field: "email", value: email }],
    })) as { id?: string; _id?: string } | null;
    const userId = getId(user);
    if (!userId) throw new Error("User not found.");
    const now = Date.now();
    const existing = await ctx.db
      .query("userAdminProfiles")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        title: args.title?.trim() || undefined,
        phone: args.phone?.trim() || undefined,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userAdminProfiles", {
        userId,
        title: args.title?.trim() || undefined,
        phone: args.phone?.trim() || undefined,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
    return { ok: true as const };
  },
});

/**
 * Test-only: delete fee-definition and terms-template fixtures directly through
 * `ctx.db` (not the product mutations), plus any draft invoices a spec created.
 *
 * Invoices first — a line item may carry `feeDefinitionId` and an invoice may
 * carry `termsIds`, so the referencing rows go away before the definitions they
 * point at, matching how the product's own delete guards would be exercised if
 * the fixtures were still in a state the UI could reach.
 */
export const deleteInvoiceSettingsFixtures = mutation({
  args: {
    feeKeys: v.optional(v.array(v.string())),
    termLabels: v.optional(v.array(v.string())),
    invoiceIds: v.optional(v.array(v.id("invoices"))),
  },
  returns: v.object({
    deletedInvoices: v.number(),
    deletedFees: v.number(),
    deletedTerms: v.number(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    let deletedInvoices = 0;
    for (const invoiceId of args.invoiceIds ?? []) {
      const invoice = await ctx.db.get(invoiceId);
      if (!invoice) continue;
      await deleteInvoiceRecord(ctx, invoiceId);
      deletedInvoices += 1;
    }
    let deletedFees = 0;
    for (const rawKey of args.feeKeys ?? []) {
      const key = rawKey.trim();
      if (!key) continue;
      const row = await ctx.db
        .query("invoiceFeeDefinitions")
        .withIndex("by_key", (q) => q.eq("key", normalizeFeeDefinitionKey(key)))
        .unique();
      if (!row) continue;
      await ctx.db.delete(row._id);
      deletedFees += 1;
    }
    let deletedTerms = 0;
    for (const rawLabel of args.termLabels ?? []) {
      const label = rawLabel.trim();
      if (!label) continue;
      const rows = await ctx.db
        .query("invoiceTerms")
        .withIndex("by_label", (q) => q.eq("label", label))
        .take(50);
      for (const row of rows) {
        await ctx.db.delete(row._id);
        deletedTerms += 1;
      }
    }
    return { deletedInvoices, deletedFees, deletedTerms };
  },
});

/** Test-only: register an enabled printer so print jobs can be enqueued. */
export const seedPrinter = mutation({
  args: { queueName: v.optional(v.string()) },
  returns: v.object({ printerId: v.id("printers"), queueName: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const queueName = args.queueName?.trim() || "e2e-wh1";
    const now = Date.now();
    const existing = await ctx.db
      .query("printers")
      .withIndex("by_queueName", (q) => q.eq("queueName", queueName))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        enabled: true,
        lastSeenAt: now,
        lastSeenStatus: "idle",
        updatedAt: now,
      });
      return { printerId: existing._id, queueName };
    }
    const printerId = await ctx.db.insert("printers", {
      queueName,
      name: queueName,
      enabled: true,
      lastSeenAt: now,
      lastSeenStatus: "idle",
      createdAt: now,
      updatedAt: now,
    });
    return { printerId, queueName };
  },
});

/** Test-only: exercise the real enqueue path for one event. */
export const enqueueBriefForEvent = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({ jobId: v.union(v.id("printJobs"), v.null()) }),
  handler: async (ctx, args): Promise<{ jobId: Id<"printJobs"> | null }> => {
    assertE2eHelpersEnabled();
    const jobId = await ctx.runMutation(internal.printJobs.enqueueForEvent, {
      eventId: args.eventId,
    });
    return { jobId };
  },
});

/** Test-only: printers and jobs for print-queue assertions. */
export const getPrintQueueState = query({
  args: { eventId: v.optional(v.id("events")) },
  returns: v.object({
    printers: v.array(
      v.object({
        queueName: v.string(),
        enabled: v.boolean(),
        lastSeenAt: v.optional(v.number()),
      }),
    ),
    jobs: v.array(
      v.object({
        _id: v.id("printJobs"),
        eventId: v.id("events"),
        status: v.string(),
        kind: v.string(),
        copies: v.number(),
        error: v.optional(v.string()),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const printers = await ctx.db.query("printers").take(50);
    const eventId = args.eventId;
    const jobs = eventId
      ? await ctx.db
          .query("printJobs")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(50)
      : await ctx.db.query("printJobs").take(50);
    return {
      printers: printers.map((printer) => ({
        queueName: printer.queueName,
        enabled: printer.enabled,
        lastSeenAt: printer.lastSeenAt,
      })),
      jobs: jobs.map((job) => ({
        _id: job._id,
        eventId: job.eventId,
        status: job.status,
        kind: job.kind ?? "brief",
        copies: job.copies ?? 1,
        error: job.error,
      })),
    };
  },
});

/** A borrowable inventory type for the borrow-request specs. */
export const seedBorrowableInventoryType = mutation({
  args: { name: v.string() },
  returns: v.object({ typeId: v.id("inventoryTypes"), name: v.string() }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const typeId = await ctx.db.insert("inventoryTypes", {
      name: args.name,
      category: "misc",
      model: "E2E-BORROW-1",
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    return { typeId, name: args.name };
  },
});

/** Clears every borrowing courtesy acceptance so a spec sees the first-visit gate. */
export const resetBorrowCourtesyAcceptances = mutation({
  args: {},
  returns: v.object({ deleted: v.number() }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db.query("borrowCourtesyAcceptances").take(500);
    for (const row of rows) await ctx.db.delete(row._id);
    return { deleted: rows.length };
  },
});

export const getLatestBorrowRequestByPurpose = query({
  args: { purpose: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      requestId: v.id("equipmentBorrowRequests"),
      status: v.string(),
      convertedEventId: v.union(v.id("events"), v.null()),
      agreementSignedName: v.union(v.string(), v.null()),
      agreementTermKeys: v.array(v.string()),
      requesterOrganizationName: v.union(v.string(), v.null()),
      usedOffCampus: v.union(v.boolean(), v.null()),
    }),
  ),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const rows = await ctx.db
      .query("equipmentBorrowRequests")
      .withIndex("by_createdAt")
      .order("desc")
      .take(50);
    const match = rows.find((row) => row.purpose === args.purpose);
    if (!match) return null;
    return {
      requestId: match._id,
      status: match.status,
      convertedEventId: match.convertedEventId ?? null,
      agreementSignedName: match.agreement?.signedName ?? null,
      agreementTermKeys: match.agreement?.terms.map((term) => term.key) ?? [],
      requesterOrganizationName: match.requesterOrganizationName ?? null,
      usedOffCampus: match.usedOffCampus ?? null,
    };
  },
});

/**
 * A connected Ring camera with recorded clips spread over the last few days.
 * The token is fake, so playing a clip shows the "couldn't load" state.
 * Pass storage ids (from `generateRingThumbnailUploadUrl`) to give clips thumbnails.
 */
export const seedRingCamera = mutation({
  args: {
    clipCount: v.optional(v.number()),
    thumbnailStorageIds: v.optional(v.array(v.id("_storage"))),
  },
  returns: v.object({ clipIds: v.array(v.id("ringClips")) }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    for (const clip of await ctx.db.query("ringClips").take(500)) {
      await ctx.db.delete("ringClips", clip._id);
    }
    const existing = await ctx.db.query("ringConnection").first();
    if (existing) await ctx.db.delete("ringConnection", existing._id);
    await ctx.db.insert("ringConnection", {
      refreshToken: "e2e-fake-refresh-token",
      hardwareId: "e2e-hardware-id",
      status: "connected",
      camera: {
        deviceId: 4242,
        name: "Loading dock",
        locationId: "e2e-location",
        model: "stickup_cam_v4",
        batteryPercent: 78,
        online: true,
      },
      syncedThrough: now,
      lastSyncedAt: now - 2 * 60 * 1000,
      connectedByUserId: "e2e",
      createdAt: now,
      updatedAt: now,
    });
    const kinds = ["motion", "motion", "ding", "motion", "live", "motion", "other"] as const;
    const thumbnails = args.thumbnailStorageIds ?? [];
    const clipIds: Id<"ringClips">[] = [];
    const count = args.clipCount ?? 18;
    for (let index = 0; index < count; index += 1) {
      const kind = kinds[index % kinds.length];
      clipIds.push(
        await ctx.db.insert("ringClips", {
          dingId: `e2e-ding-${index}`,
          deviceId: 4242,
          kind,
          rawKind: kind === "live" ? "on_demand" : kind === "other" ? "alarm" : kind,
          // Roughly every five hours, newest first.
          createdAt: now - (index * 5 + 0.5) * 60 * 60 * 1000,
          durationSec: index === 0 ? undefined : 18 + ((index * 7) % 40),
          personDetected: kind === "ding" || index % 3 === 0,
          thumbnailStorageId: thumbnails.length ? thumbnails[index % thumbnails.length] : undefined,
        }),
      );
    }
    return { clipIds };
  },
});

export const generateRingThumbnailUploadUrl = mutation({
  args: {},
  returns: v.object({ uploadUrl: v.string() }),
  handler: async (ctx) => {
    assertE2eHelpersEnabled();
    return { uploadUrl: await ctx.storage.generateUploadUrl() };
  },
});

/**
 * Test-only: an event staff have planned but not billed. It has a host with
 * one billing contact, a staffed-open Run of Show (setup and show sections,
 * one open crew slot on setup), one pull-list row, and, when a band is given,
 * a priced headliner with a draft payout. `days: 2` makes a multi-day booking
 * whose invoice is gone, so its Budget tab offers to create one.
 */
export const seedEventReadyToQuote = mutation({
  args: {
    title: v.string(),
    days: v.optional(v.union(v.literal(1), v.literal(2))),
    bandOrganizationId: v.optional(v.string()),
    /** Shared by events seeded in the same test, so their quotes bill one host. */
    hostName: v.optional(v.string()),
    /** No crew, gear or lineup: a quote created from it has nothing to fill in. */
    bare: v.optional(v.boolean()),
  },
  returns: v.object({
    eventIds: v.array(v.id("events")),
    groupId: v.union(v.id("eventSeries"), v.null()),
    hostName: v.string(),
    contactEmail: v.string(),
    gearName: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const hour = 60 * 60 * 1000;
    const hostName = args.hostName?.trim() || `${args.title} Host`;
    const contactEmail = "e2e-quote-contact@example.com";
    const normalizedName = hostName.toLowerCase().replace(/\s+/g, " ");
    const existingHost = await ctx.db
      .query("invoiceGroups")
      .withIndex("by_normalizedName", (q) => q.eq("normalizedName", normalizedName))
      .first();
    const hostGroupId =
      existingHost?._id ??
      (await ctx.db.insert("invoiceGroups", {
        name: hostName,
        normalizedName,
        type: "vso",
        equipmentPricingMode: "subsidized",
        active: true,
        createdAt: now,
        updatedAt: now,
        lastUsedAt: now,
      }));
    if (!existingHost) {
      await ctx.db.insert("invoiceContacts", {
        groupId: hostGroupId,
        firstName: "Jordan",
        lastName: "Rivera",
        email: contactEmail,
        phone: "650-555-0100",
        active: true,
        lastUsedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }
    const gearName = `${args.title} Speaker`;
    const typeId = await ctx.db.insert("inventoryTypes", {
      name: gearName,
      category: "speakers",
      model: "E2E-12",
      subsidizedRentalPriceUsd: 20,
      nonSubsidizedRentalPriceUsd: 40,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });

    const dayCount = args.days ?? 1;
    const windows = Array.from({ length: dayCount }, (_, index) => futureEventWindow(24 + index));
    const groupId =
      dayCount > 1
        ? await ctx.db.insert("eventSeries", {
            kind: "multi_day",
            title: args.title,
            status: "active",
            anchorStartAt: windows[0]!.startAt,
            anchorEndAt: windows[0]!.endAt,
            timezone: "America/Los_Angeles",
            requiresShowWindow: true,
            venueName: "E2E Quote Venue",
            eventType: "Crewed Event",
            hostGroupId,
            host: hostName,
            createdAt: now,
            updatedAt: now,
          })
        : null;

    const eventIds: Id<"events">[] = [];
    for (const [index, window] of windows.entries()) {
      const eventId = await ctx.db.insert("events", {
        title: dayCount > 1 ? `${args.title} — Day ${index + 1}` : args.title,
        status: "tentative",
        visibility: "internal",
        publicToken: makeToken(),
        startAt: window.startAt,
        endAt: window.endAt,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: true,
        venueName: "E2E Quote Venue",
        eventType: "Crewed Event",
        hostGroupId,
        host: hostName,
        ...(groupId ? { seriesId: groupId, occurrenceIndex: index } : {}),
        createdAt: now,
        updatedAt: now,
      });
      eventIds.push(eventId);
      if (args.bare) continue;
      const setupId = await ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType: "setup",
        label: "Setup",
        dayIndex: 0,
        startsAt: window.startAt - 2 * hour,
        endsAt: window.startAt,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType: "show",
        label: "Show",
        dayIndex: 0,
        startsAt: window.startAt,
        endsAt: window.endAt,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("eventCrewShifts", {
        eventId,
        scheduleBlockId: setupId,
        role: "Sound",
        startsAt: window.startAt - 2 * hour,
        endsAt: window.startAt,
        hours: 2,
        postedToExpense: false,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("eventPullListItems", {
        eventId,
        lineKind: "type",
        typeId,
        label: gearName,
        quantityRequired: 2,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source: "manual",
        sortOrder: 0,
        createdAt: now,
        updatedAt: now,
      });
      if (args.bandOrganizationId && index === 0) {
        const needId = await ctx.db.insert("eventArtistNeeds", {
          eventId,
          sortOrder: 0,
          label: "Headliner",
          artistTypes: ["band"],
          status: "open",
          price: { pricingMode: "fixed_total", totalUsd: 500 },
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("eventBandParticipations", {
          eventId,
          organizationId: args.bandOrganizationId,
          role: "headliner",
          needId,
          createdAt: now,
          updatedAt: now,
        });
        // An explicitly priced act has its payout started, as the Lineup does.
        await ctx.db.insert("eventBandPayments", {
          eventId,
          organizationId: args.bandOrganizationId,
          pricingMode: "fixed_total",
          totalUsd: 500,
          status: "draft",
          confirmationToken: await allocateBandPaymentConfirmationToken(ctx),
          createdAt: now,
          updatedAt: now,
        });
        await syncEventBandsCost(ctx, eventId);
      }
    }
    return { eventIds, groupId, hostName, contactEmail, gearName };
  },
});

/** Test-only: how an event is billed, and the lines its primary invoice has saved. */
export const getEventBillingState = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    invoiceId: v.union(v.id("invoices"), v.null()),
    groupId: v.union(v.id("eventSeries"), v.null()),
    extraInvoiceIds: v.array(v.id("invoices")),
    invoice: v.union(
      v.null(),
      v.object({
        invoiceNumber: v.string(),
        clientGroupName: v.union(v.string(), v.null()),
        clientEmail: v.union(v.string(), v.null()),
        dueDate: v.union(v.string(), v.null()),
        totalUsd: v.number(),
        linkedEventIds: v.array(v.id("events")),
      }),
    ),
    lines: v.array(
      v.object({
        section: v.string(),
        label: v.string(),
        quantity: v.number(),
        amountUsd: v.number(),
        crewSource: v.union(v.string(), v.null()),
      }),
    ),
    /** The event's own pull list and bill: linking a quote must leave both alone. */
    pullRows: v.array(v.object({ label: v.string(), quantityRequired: v.number(), source: v.string() })),
    bookedActs: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    const pullRows = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(100);
    const participations = await ctx.db
      .query("eventBandParticipations")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(50);
    const invoice = event.invoiceId ? await ctx.db.get(event.invoiceId) : null;
    const extras = await ctx.db
      .query("eventInvoiceLinks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(20);
    const lines = invoice
      ? await ctx.db
          .query("invoiceLineItems")
          .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoice._id))
          .take(200)
      : [];
    const linkedEvents = invoice
      ? await ctx.db
          .query("events")
          .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoice._id))
          .take(50)
      : [];
    return {
      invoiceId: invoice?._id ?? null,
      groupId: event.seriesId ?? null,
      extraInvoiceIds: extras.map((link) => link.invoiceId),
      invoice: invoice
        ? {
            invoiceNumber: invoice.invoiceNumber,
            clientGroupName: invoice.clientGroupName ?? null,
            clientEmail: invoice.clientEmail ?? null,
            dueDate: invoice.dueDate ?? null,
            totalUsd: invoice.totalUsd,
            linkedEventIds: linkedEvents
              .sort((a, b) => a.startAt - b.startAt)
              .map((linked) => linked._id),
          }
        : null,
      lines: lines.map((line) => ({
        section: line.section,
        label: line.label,
        quantity: line.quantity,
        amountUsd: line.amountUsd,
        crewSource: line.crewSource ?? null,
      })),
      pullRows: pullRows.map((row) => ({
        label: row.label,
        quantityRequired: row.quantityRequired,
        source: row.source,
      })),
      bookedActs: participations.map((row) => row.organizationId),
    };
  },
});

type SeedInput = {
  source: string;
  sourceKey?: string;
  inputType?: "mic" | "di" | "line" | "wireless" | "playback";
  stereo?: boolean;
};

const SHOW_FILE_NIGHT: Array<{
  name: string;
  role: "headliner" | "support" | "other";
  inputs: SeedInput[];
  mixes: Array<{ label: string; type: "wedge" | "iem" }>;
}> = [
  {
    name: "The Larks",
    role: "support",
    inputs: [
      { source: "Lead vox", sourceKey: "vox.lead" },
      { source: "BV", sourceKey: "vox.bgv" },
      { source: "Kick", sourceKey: "drum.kick" },
      { source: "Snare", sourceKey: "drum.snare.top" },
      { source: "OH", sourceKey: "drum.oh", stereo: true },
      { source: "Bass", sourceKey: "bass", inputType: "di" },
      { source: "Guitar", sourceKey: "gtr" },
      { source: "Keys", sourceKey: "keys", inputType: "di", stereo: true },
    ],
    mixes: [
      { label: "Vocals", type: "wedge" },
      { label: "Drums", type: "wedge" },
    ],
  },
  {
    name: "Paper Moons",
    role: "other",
    inputs: [
      { source: "Jo vox", sourceKey: "vox.lead" },
      { source: "Kick", sourceKey: "drum.kick" },
      { source: "Snare", sourceKey: "drum.snare.top" },
      { source: "Floor tom", sourceKey: "drum.tom.floor" },
      { source: "OH", sourceKey: "drum.oh", stereo: true },
      { source: "Bass", sourceKey: "bass", inputType: "di" },
      { source: "Gtr 1", sourceKey: "gtr" },
      { source: "Gtr 2", sourceKey: "gtr" },
      { source: "Tenor sax", sourceKey: "wind.sax.tenor" },
    ],
    mixes: [
      { label: "Jo", type: "wedge" },
      { label: "Sax", type: "wedge" },
    ],
  },
  {
    name: "Maya & the Tides",
    role: "headliner",
    inputs: [
      { source: "Maya", sourceKey: "vox.lead" },
      { source: "BV", sourceKey: "vox.bgv" },
      { source: "Kick", sourceKey: "drum.kick" },
      { source: "Snare", sourceKey: "drum.snare.top" },
      { source: "Rack tom", sourceKey: "drum.tom.rack" },
      { source: "Floor tom", sourceKey: "drum.tom.floor" },
      { source: "OH", sourceKey: "drum.oh", stereo: true },
      { source: "Bass", sourceKey: "bass", inputType: "di" },
      { source: "Acoustic", sourceKey: "gtr.acoustic", inputType: "di" },
      { source: "Keys", sourceKey: "keys", inputType: "di", stereo: true },
      { source: "Tracks", sourceKey: "pb", inputType: "playback", stereo: true },
    ],
    mixes: [
      { label: "Maya", type: "iem" },
      { label: "Band", type: "wedge" },
    ],
  },
];

/**
 * Test-only: a three-band night with realistic riders (shared kit, stereo keys
 * and overheads, a sax, tracks) for the Show File Studio.
 */
export const seedShowFileNight = mutation({
  args: { eventTitle: v.optional(v.string()) },
  returns: v.object({
    eventId: v.id("events"),
    eventPath: v.string(),
    eventTitle: v.string(),
    /** The building; the event sits in a room inside it. */
    venueId: v.id("venues"),
    roomId: v.id("venues"),
    venueName: v.string(),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const now = Date.now();
    const eventTitle = args.eventTitle?.trim() || `Show File Night ${now}`;
    const startAt = now + 3 * 24 * 60 * 60 * 1000;
    // A building with a room in it, so a house file set on the building is
    // inherited by the room the show is in.
    const buildingName = `E2E Cellar ${now}`;
    const venueId = await ctx.db.insert("venues", {
      name: buildingName,
      path: buildingName,
      kind: "building",
      venueType: "Club",
      createdAt: now,
      updatedAt: now,
    });
    const roomId = await ctx.db.insert("venues", {
      name: "Main room",
      parentId: venueId,
      path: `${buildingName} > Main room`,
      kind: "indoor",
      venueType: "Club",
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: eventTitle,
      status: "ready",
      visibility: "internal",
      publicToken: makeToken(),
      startAt,
      endAt: startAt + 5 * 60 * 60 * 1000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      venueId: roomId,
      venueName: `${buildingName} > Main room`,
      createdAt: now,
      updatedAt: now,
    });

    for (const [index, band] of SHOW_FILE_NIGHT.entries()) {
      const organizationId = `e2e-showfile-${now}-${index}`;
      await ctx.db.insert("organizationProfiles", {
        organizationId,
        organizationType: "band",
        displayName: band.name,
        updatedAt: now,
      });
      await ctx.db.insert("eventBandParticipations", {
        eventId,
        organizationId,
        role: band.role,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("bandRiders", {
        organizationId,
        name: `${band.name} rider`,
        status: "published",
        isDefault: true,
        stage: { widthFt: 24, depthFt: 12 },
        items: [],
        inputs: band.inputs.map((input, channel) => ({
          id: `sf-${index}-${channel}`,
          channel: channel + 1,
          source: input.source,
          ...(input.sourceKey ? { sourceKey: input.sourceKey } : {}),
          inputType: input.inputType ?? "mic",
          stand: "none" as const,
          phantom: false,
          providedBy: "arbor" as const,
          ...(input.stereo ? { stereo: true } : {}),
        })),
        monitorMixes: band.mixes.map((mix, mixIndex) => ({
          id: `sf-mix-${index}-${mixIndex}`,
          mixNumber: mixIndex + 1,
          label: mix.label,
          type: mix.type,
          sends: 1,
        })),
        backline: [],
        performerCount: band.inputs.length,
        setLengthMinutes: 45,
        createdByUserId: "e2e-helpers",
        updatedByUserId: "e2e-helpers",
        createdAt: now,
        updatedAt: now,
      });
    }

    return {
      eventId,
      eventPath: `/dashboard/events/${eventId}`,
      eventTitle,
      venueId,
      roomId,
      venueName: buildingName,
    };
  },
});

type SeedEmail = {
  direction: "inbound" | "outbound";
  fromEmail: string;
  fromName?: string;
  to: string[];
  cc?: string[];
  body: string;
  minutesAgo: number;
  attachments?: string[];
  /** Inbound mail defaults to having named the booking's address. */
  matchedBy?: "address" | "sender";
};

/** Test-only: put `emails` on the booking's thread as if they had been received or sent. */
/** The thread `seedThreadEmails` made for a seeded message, from its id; null for unmatched mail. */
function seededThreadId(ctx: MutationCtx, resendEmailId: string) {
  const owner = /^seed_([^_]+)_\d+_\d+$/.exec(resendEmailId)?.[1];
  return owner ? ctx.db.normalizeId("emailThreads", owner) : null;
}

async function seedThreadEmails(
  ctx: MutationCtx,
  ref: { requestId: Id<"eventRequests"> },
  subject: string,
  emails: SeedEmail[],
) {
  const thread = await getOrCreateThreadForBooking(ctx, ref);
  const now = Date.now();
  // A thread created just now carries "now"; only real messages count.
  let last = thread.messageCount > 0 ? thread.lastMessageAt : 0;
  for (const [index, email] of emails.entries()) {
    const receivedAt = now - email.minutesAgo * 60_000;
    last = Math.max(last, receivedAt);
    await ctx.db.insert("emailMessages", {
      threadId: thread._id,
      direction: email.direction,
      resendEmailId: `seed_${thread._id}_${index}_${now}`,
      messageId: `seed-${thread._id}-${index}-${now}@arbor.test`,
      references: [],
      fromEmail: email.fromEmail,
      fromName: email.fromName,
      to: email.to,
      cc: email.cc ?? [],
      subject: index === 0 ? subject : `Re: ${subject}`,
      bodyText: email.body,
      attachments: (email.attachments ?? []).map((filename) => ({ filename })),
      matchedBy: email.direction === "inbound" ? (email.matchedBy ?? "address") : undefined,
      receivedAt,
    });
  }
  await ctx.db.patch(thread._id, {
    subject,
    lastMessageAt: last,
    messageCount: thread.messageCount + emails.length,
  });
  return thread._id;
}

/**
 * Test-only: a lived-in inbox for screenshots and e2e. Three bookings with
 * real back-and-forth (CCs added mid-thread, attachments), a reply on its way
 * out, a failed reply, and two emails that matched no booking. `assigneeEmail`
 * makes one booking the viewer's ("Mine").
 */
export const seedEmailInbox = mutation({
  args: {
    assigneeEmail: v.optional(v.string()),
    /** Appended to every booking name and unmatched subject, so a spec finds its own rows. */
    label: v.optional(v.string()),
    /** Remove what an earlier run seeded first (test deployments only; scans a few hundred rows). */
    reset: v.optional(v.boolean()),
  },
  returns: v.object({
    requestIds: v.array(v.id("eventRequests")),
    requestNumbers: v.array(v.string()),
    threadIds: v.array(v.id("emailThreads")),
    unmatchedIds: v.array(v.id("emailMessages")),
  }),
  handler: async (ctx, args) => {
    assertE2eHelpersEnabled();
    const label = args.label?.trim() ? ` ${args.label.trim()}` : "";
    // Lena's address is per label: a retried spec must not see the bookings of the run before.
    const lenaSlug = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const lenaEmail = lenaSlug ? `lena.park.${lenaSlug}@stanford.edu` : "lena.park@stanford.edu";
    if (args.reset) {
      const rows = await ctx.db.query("emailMessages").take(500);
      const threads = new Set<Id<"emailThreads">>();
      // Other bookings' threads a seeded email was moved onto: they stay, minus that email.
      const keptThreads = new Map<Id<"emailThreads">, number>();
      for (const row of rows) {
        if (!row.resendEmailId.startsWith("seed_")) continue;
        // The thread the seeder made is in the id (`seed_<threadId>_…`), not wherever the
        // message is now: staff may have filed or moved it onto someone else's booking.
        const ownerId = seededThreadId(ctx, row.resendEmailId);
        if (ownerId) threads.add(ownerId);
        if (row.threadId && row.threadId !== ownerId) {
          keptThreads.set(row.threadId, (keptThreads.get(row.threadId) ?? 0) + 1);
        }
        await ctx.db.delete(row._id);
      }
      for (const [threadId, removed] of keptThreads) {
        if (threads.has(threadId)) continue;
        const thread = await ctx.db.get(threadId);
        if (!thread) continue;
        const latest = await ctx.db
          .query("emailMessages")
          .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", threadId))
          .order("desc")
          .first();
        await ctx.db.patch(threadId, {
          messageCount: Math.max(0, thread.messageCount - removed),
          lastMessageAt: latest?.receivedAt ?? thread.lastMessageAt,
        });
      }
      for (const threadId of threads) {
        const thread = await ctx.db.get(threadId);
        for (const status of ["queued", "failed"] as const) {
          const notifications = await ctx.db
            .query("emailNotifications")
            .withIndex("by_booking_threadId_and_status", (q) =>
              q.eq("booking.threadId", threadId).eq("status", status),
            )
            .take(50);
          for (const notification of notifications) await ctx.db.delete(notification._id);
        }
        if (thread?.requestId && (await ctx.db.get(thread.requestId))) {
          await ctx.db.delete(thread.requestId);
        }
        if (thread) await ctx.db.delete(thread._id);
      }
      const lenas = await ctx.db
        .query("eventRequests")
        .withIndex("by_email", (q) => q.eq("email", lenaEmail))
        .take(20);
      for (const request of lenas) await ctx.db.delete(request._id);
    }
    const assignee = args.assigneeEmail
      ? await ctx.runQuery(components.betterAuth.adapter.findOne, {
          model: "user",
          where: [{ field: "email", value: args.assigneeEmail.trim().toLowerCase() }],
        })
      : null;
    const assigneeUserId = (assignee as { _id?: string } | null)?._id;

    const gala = await insertSubmittedBookingRequest(ctx, `Spring Gala at Bing Concert Hall${label}`);
    await ctx.db.patch(gala.requestId, {
      firstName: "Maya",
      lastName: "Rivera",
      email: "maya.rivera@stanford.edu",
      organization: "Stanford Dance Marathon",
      ...(assigneeUserId ? { assigneeUserId } : {}),
    });
    const galaAddress = `${gala.requestNumber.toLowerCase()}@arbor.st`;
    const galaThread = await seedThreadEmails(ctx, gala, `Arbor Live booking: Spring Gala (${gala.requestNumber})`, [
      {
        direction: "outbound",
        fromEmail: "bookings@arbor.st",
        fromName: "Eduardo at Arbor Live",
        to: ["maya.rivera@stanford.edu"],
        cc: ["arborlive@stanford.edu"],
        body: "Hi Maya,\n\nThanks for reaching out about the Spring Gala! We'd love to help. Could you share the run of show and how many performers need mics?\n\nBest,\nEduardo",
        minutesAgo: 60 * 50,
      },
      {
        direction: "inbound",
        fromEmail: "maya.rivera@stanford.edu",
        fromName: "Maya Rivera",
        to: [galaAddress],
        cc: ["jordan.lee@stanford.edu"],
        body: "Hi Eduardo!\n\nLooping in Jordan, our production lead, who has the run of show. We have 6 performers, 4 need wireless mics.\n\nMaya",
        minutesAgo: 60 * 30,
        attachments: ["Spring Gala run of show.pdf"],
      },
      {
        direction: "outbound",
        fromEmail: "bookings@arbor.st",
        fromName: "Eduardo at Arbor Live",
        to: ["maya.rivera@stanford.edu"],
        cc: ["jordan.lee@stanford.edu", "arborlive@stanford.edu"],
        body: "Perfect, thanks both. 4 wireless is no problem. We'll put the quote together today.",
        minutesAgo: 60 * 26,
      },
      {
        direction: "inbound",
        fromEmail: "jordan.lee@stanford.edu",
        fromName: "Jordan Lee",
        to: ["bookings@arbor.st", "maya.rivera@stanford.edu"],
        cc: [galaAddress, "sam.okafor@stanford.edu", "venue-ops@bing.stanford.edu"],
        body: "Hey team, adding Sam (our treasurer, for the invoice) and Bing's venue ops so load-in timing lines up.\n\nCan you confirm load-in at 2pm? Bing needs the dock schedule by Friday.\n\nThanks!\nJordan",
        minutesAgo: 42,
        attachments: ["bing-dock-schedule.xlsx", "stage-plot.png"],
      },
    ]);

    const openMic = await insertSubmittedBookingRequest(ctx, `Coffee House Open Mic${label}`);
    await ctx.db.patch(openMic.requestId, {
      firstName: "Priya",
      lastName: "Natarajan",
      email: "priya.n@stanford.edu",
      organization: "The Coffee House",
    });
    const openMicAddress = `${openMic.requestNumber.toLowerCase()}@arbor.st`;
    const openMicThread = await seedThreadEmails(
      ctx,
      openMic,
      `Arbor Live booking: Coffee House Open Mic (${openMic.requestNumber})`,
      [
        {
          direction: "inbound",
          fromEmail: "priya.n@stanford.edu",
          fromName: "Priya Natarajan",
          to: [openMicAddress],
          body: "Hello! Is a small PA with two vocal mics and a DI for keys available on the 14th? It's a cozy room, maybe 40 people.",
          minutesAgo: 60 * 5,
        },
        {
          // A fresh email to the general address, filed by who sent it.
          direction: "inbound",
          fromEmail: "priya.n@stanford.edu",
          fromName: "Priya Natarajan",
          to: ["hello@arbor.st"],
          body: "Oh, and one more thing: could we borrow a music stand or two?",
          minutesAgo: 60 * 4,
          matchedBy: "sender",
        },
      ],
    );
    const now = Date.now();
    await ctx.db.insert("emailNotifications", {
      template: "booking_reply",
      status: "queued",
      to: "priya.n@stanford.edu",
      cc: ["arborlive@stanford.edu"],
      subject: "Re: Arbor Live booking: Coffee House Open Mic",
      booking: { threadId: openMicThread, from: '"Eduardo at Arbor Live" <bookings@arbor.st>' },
      idempotencyKey: `seed_pending_${openMicThread}_${now}`,
      payload: {
        body: "Hi Priya, yes! The 14th works. A small PA with two vocal mics and a DI is our open-mic kit. I'll send a quote shortly.",
        senderName: "Eduardo",
      },
      createdAt: now - 20_000,
    });

    const formal = await insertSubmittedBookingRequest(ctx, `Winter Formal${label}`);
    await ctx.db.patch(formal.requestId, {
      firstName: "Alex",
      lastName: "Chen",
      email: "alex.chen@stanford.edu",
      organization: "Class of 2027",
    });
    const formalThread = await seedThreadEmails(
      ctx,
      formal,
      `Arbor Live booking: Winter Formal (${formal.requestNumber})`,
      [
        {
          direction: "inbound",
          fromEmail: "alex.chen@stanford.edu",
          fromName: "Alex Chen",
          to: [`${formal.requestNumber.toLowerCase()}@arbor.st`],
          body: "Hi, we're finalizing the budget. Is the DJ package still $850?",
          minutesAgo: 60 * 72,
        },
        {
          direction: "outbound",
          fromEmail: "bookings@arbor.st",
          fromName: "Eduardo at Arbor Live",
          to: ["alex.chen@stanford.edu"],
          cc: ["arborlive@stanford.edu"],
          body: "Hi Alex, yes, $850 including lighting. The quote is attached.",
          minutesAgo: 60 * 70,
          attachments: ["Arbor Live quote ALINV-WINTER1.pdf"],
        },
      ],
    );
    await ctx.db.insert("emailNotifications", {
      template: "booking_reply",
      status: "failed",
      to: "alex.chen@stanford.edu",
      cc: ["arborlive@stanford.edu", "dean-office@stanford"],
      subject: "Re: Arbor Live booking: Winter Formal",
      booking: { threadId: formalThread, from: '"Eduardo at Arbor Live" <bookings@arbor.st>' },
      idempotencyKey: `seed_failed_${formalThread}_${now}`,
      payload: { body: "Following up on the quote. Does the Dean's office need a copy too?" },
      error: "[Resend] invalid_cc_address: dean-office@stanford",
      createdAt: now - 60 * 60_000,
    });

    // Lena has two bookings coming up, so that email is offered for both, not filed. The
    // address is per label (see lenaEmail above).
    const lenaRequestIds: Id<"eventRequests">[] = [];
    for (const [name, date] of [
      [`A Cappella Showcase${label}`, "March 3"],
      [`Spring Choir Concert${label}`, "April 12"],
    ] as const) {
      const request = await insertSubmittedBookingRequest(ctx, name);
      await ctx.db.patch(request.requestId, {
        firstName: "Lena",
        lastName: "Park",
        email: lenaEmail,
        eventDateText: date,
      });
      lenaRequestIds.push(request.requestId);
    }

    const unmatchedIds: Id<"emailMessages">[] = [];
    for (const [index, unmatched] of [
      {
        fromEmail: lenaEmail,
        fromName: "Lena Park",
        subject: `Sound for our a cappella showcase?${label}`,
        body: "Hi! Found this address on an old flyer. We have a showcase on March 3 in Dinkelspiel. Can Arbor Live do sound? Our request number is ALREQ-",
      },
      {
        fromEmail: "newsletter@audio-gear-weekly.com",
        fromName: "Audio Gear Weekly",
        subject: `This week: 10 wireless systems under $500${label}`,
        body: "Our editors tested the newest wireless mic systems so you don't have to.",
      },
    ].entries()) {
      const unmatchedId = await ctx.db.insert("emailMessages", {
        direction: "inbound",
        resendEmailId: `seed_unmatched_${index}_${now}`,
        references: [],
        fromEmail: unmatched.fromEmail,
        fromName: unmatched.fromName,
        to: ["hello@arbor.st"],
        cc: [],
        subject: unmatched.subject,
        bodyText: unmatched.body,
        attachments: [],
        receivedAt: now - (index + 1) * 3 * 60 * 60_000,
      });
      unmatchedIds.push(unmatchedId);
    }

    return {
      requestIds: [gala.requestId, openMic.requestId, formal.requestId, ...lenaRequestIds],
      requestNumbers: [gala.requestNumber, openMic.requestNumber, formal.requestNumber],
      threadIds: [galaThread, openMicThread, formalThread],
      unmatchedIds,
    };
  },
});
