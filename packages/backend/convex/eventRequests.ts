import { v } from "convex/values";
import { mergeBookingThreads } from "./lib/emailThreadMerge";
import { syncMultiDayGroupForInvoice, syncMultiDayGroupsForInvoices } from "./lib/eventGroups";
import {
  BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH,
  pacificDateAndTimeToMs,
  pacificDayIndexFromAnchor,
} from "@arbor/format";
import { mutation, query } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  clientApprovalStatusValue,
  clientChangeRequestValue,
  openClientChangeRequest,
  type ClientChangeRequest,
} from "./lib/clientChangeRequest";
import { getUserId, requireArborInternalContext, requireAuth, findAuthUsersByIds } from "./lib/auth";
import { normalizeEventStatus } from "./lib/eventStatus";
import { createDraftInvoiceFromBookingRequest, mapGroupTypeToSponsor, mapSponsorTypeToGroupType, NON_STANFORD_INDIVIDUAL_SPONSOR_TYPE, provisionBillingProfileFromRequest } from "./lib/bookingRequestQuote";
import { searchHostOrganizations } from "./lib/hostOrgIdentity";
import { resolveHostLink } from "./lib/hostOrgs";
import {
  approveInvoiceQuote,
  incrementPublicQuoteView,
  loadPublicQuoteView,
  requestInvoiceQuoteChanges,
  updateInvoicePaymentContacts,
} from "./lib/publicQuoteView";
import {
  addPublicEventContact,
  deletePublicEventContact,
  requirePublicEditableEvent,
} from "./lib/publicEventContacts";
import {
  scheduleBookingRequestDeclinedEmail,
  scheduleBookingRequestReceivedEmail,
} from "./email/bookingRequestEmails";
import { enforceRateLimit, HOUR_MS } from "./rateLimit";
import { appError, withReportableErrors } from "./lib/errors";
import { allocateRequestNumber } from "./lib/publicReferenceIds";
import { resolveContactNameParts } from "./lib/contactName";
import { isRequestPublicTokenExpired } from "./lib/requestToken";
import {
  buildPublicBookingDayLoad,
  EVENT_TIMEZONE,
  formatPacificShortDate,
  groupShowSlotsByDay,
  listEventsLinkedToRequest,
  primaryConvertedEventId,
  toPacificDateKey,
  type DayEventPlan,
} from "./lib/bookingDayLoad";
import { resolveVenueLink } from "./lib/venues";
import {
  bookingDeclineReasonCodeValue,
  recordEventRequestStatusTransition,
} from "./lib/statusTransitions";
import type { EventTeam } from "./lib/eventTeams";
import type { ScheduleBlockType } from "./lib/scheduleBlockTypes";

const BOOKING_REQUEST_SETTINGS_KEY = "default";

function authUserDisplayName(
  userByKey: Map<string, { name?: string | null; email?: string | null }>,
  userId: string | undefined,
) {
  if (!userId) return null;
  const user = userByKey.get(userId);
  if (!user) return null;
  return user.name?.trim() || user.email?.trim() || null;
}

async function getOrCreateBookingRequestSettings(ctx: MutationCtx) {
  const existing = await ctx.db
    .query("bookingRequestSettings")
    .withIndex("by_key", (q) => q.eq("key", BOOKING_REQUEST_SETTINGS_KEY))
    .unique();
  if (existing) return existing;
  const now = Date.now();
  const id = await ctx.db.insert("bookingRequestSettings", {
    key: BOOKING_REQUEST_SETTINGS_KEY,
    roundRobinUserIds: [],
    roundRobinCursorIndex: 0,
    updatedAt: now,
  });
  return (await ctx.db.get(id))!;
}

async function assignNextRoundRobinUser(ctx: MutationCtx): Promise<string | undefined> {
  const settings = await getOrCreateBookingRequestSettings(ctx);
  const pool = settings.roundRobinUserIds.filter(Boolean);
  if (pool.length === 0) return undefined;
  const index = ((settings.roundRobinCursorIndex % pool.length) + pool.length) % pool.length;
  const assigneeUserId = pool[index]!;
  await ctx.db.patch(settings._id, {
    roundRobinCursorIndex: (index + 1) % pool.length,
    updatedAt: Date.now(),
  });
  return assigneeUserId;
}

const eventRequestStatusValue = v.union(
  v.literal("submitted"),
  v.literal("action_required"),
  v.literal("pending_client"),
  v.literal("converted"),
  v.literal("declined"),
  /** @deprecated Migrated to action_required. */
  v.literal("in_review"),
);

const showSlotValue = v.object({
  date: v.string(),
  startTime: v.string(),
  endTime: v.string(),
  startAtMs: v.number(),
  endAtMs: v.number(),
  endsNextDay: v.boolean(),
});

const dayLoadEntryValue = v.object({
  count: v.number(),
  level: v.union(v.literal("free"), v.literal("busy"), v.literal("unavailable")),
});

const convertedEventSummaryValue = v.object({
  id: v.id("events"),
  title: v.string(),
  startAt: v.number(),
});

const submitPublicArgs = {
  website: v.optional(v.string()),
  firstName: v.string(),
  lastName: v.string(),
  email: v.string(),
  phone: v.string(),
  organization: v.optional(v.string()),
  sponsorType: v.string(),
  // NOTE: no invoiceContactId here — anonymous callers must never pick the
  // contact record; it is resolved server-side by email.
  invoiceGroupId: v.optional(v.id("invoiceGroups")),
  requestContext: v.optional(v.string()),
  venueId: v.optional(v.id("venues")),
  venueName: v.optional(v.string()),
  venueAddress: v.optional(v.string()),
  eventDateText: v.string(),
  eventStartTimeText: v.string(),
  eventEndTimeText: v.string(),
  earliestSetupText: v.string(),
  eventStartAtMs: v.optional(v.number()),
  eventEndAtMs: v.optional(v.number()),
  setupAtMs: v.optional(v.number()),
  flexibleSetupTime: v.optional(v.boolean()),
  endsNextDay: v.optional(v.boolean()),
  additionalShowDates: v.optional(v.array(v.string())),
  eventScheduleText: v.optional(v.string()),
  showSlots: v.optional(v.array(showSlotValue)),
  eventName: v.string(),
  eventCategory: v.string(),
  crewOrRental: v.string(),
  servicesNeeded: v.array(v.string()),
  productionTier: v.optional(v.string()),
  eventDescription: v.optional(v.string()),
  expectedTurnout: v.number(),
  existingEquipment: v.optional(v.string()),
  lightingPreference: v.optional(v.string()),
  additionalNotes: v.optional(v.string()),
};

const publicRequestShape = {
  _id: v.id("eventRequests"),
  requestNumber: v.string(),
  status: eventRequestStatusValue,
  firstName: v.string(),
  lastName: v.string(),
  email: v.string(),
  organization: v.optional(v.string()),
  sponsorType: v.string(),
  venueName: v.optional(v.string()),
  venueAddress: v.optional(v.string()),
  eventDateText: v.string(),
  eventStartTimeText: v.string(),
  eventEndTimeText: v.string(),
  eventScheduleText: v.optional(v.string()),
  earliestSetupText: v.string(),
  eventName: v.optional(v.string()),
  eventCategory: v.string(),
  crewOrRental: v.optional(v.string()),
  servicesNeeded: v.array(v.string()),
  productionTier: v.optional(v.string()),
  expectedTurnout: v.number(),
  lightingPreference: v.optional(v.string()),
  submittedAt: v.number(),
  convertedEventId: v.optional(v.id("events")),
  linkedInvoiceId: v.optional(v.id("invoices")),
  declineClientMessage: v.optional(v.string()),
  quote: v.optional(
    v.object({
      invoiceNumber: v.string(),
      status: v.union(v.literal("draft"), v.literal("finalized"), v.literal("void")),
      clientApprovalStatus: v.union(
        v.literal("pending"),
        v.literal("approved"),
        v.literal("changes_requested"),
      ),
      readyForClientReview: v.boolean(),
    }),
  ),
};

/**
 * Where the client stands on the linked quote, for staff lists and the detail
 * page: the approval state, and what they asked for if they asked for changes.
 */
type ClientQuoteState = {
  clientApprovalStatus?: "pending" | "approved" | "changes_requested";
  changeRequest?: ClientChangeRequest;
  /** The quote is on the client's portal, so staff can reply to it there. */
  quoteOnPortal?: boolean;
};

async function loadClientQuoteState(ctx: QueryCtx, row: Doc<"eventRequests">): Promise<ClientQuoteState> {
  // Only a request waiting on Arbor can hold an open change request; skipping the
  // rest keeps the inbox from reading (and subscribing to) every open quote.
  if (row.status !== "action_required" && row.status !== "in_review") return {};
  if (!row.linkedInvoiceId) return {};
  const invoice = await ctx.db.get(row.linkedInvoiceId);
  if (!invoice || invoice.status === "void") return {};
  const changeRequest = await openClientChangeRequest(ctx, invoice);
  return {
    clientApprovalStatus: invoice.clientApprovalStatus ?? "pending",
    quoteOnPortal: Boolean(invoice.clientReviewReadyAt),
    ...(changeRequest ? { changeRequest } : {}),
  };
}

function trimOptional(value: string | undefined) {
  const out = value?.trim();
  return out ? out : undefined;
}

function isStanfordEmail(email: string) {
  return /^[^\s@]+@(?:stanford\.edu|alumni\.stanford\.edu)$/i.test(email.trim());
}

function isValidEmail(email: string) {
  return /^[^\s@,;<>"]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(email);
}

function makePublicToken() {
  return `req_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

function makeEventPublicToken() {
  return `evt_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

async function generateUniquePublicToken(ctx: MutationCtx) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const token = makePublicToken();
    const existing = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", token))
      .unique();
    if (!existing) return token;
  }
  throw new Error("Unable to allocate tracking token.");
}

function mapServicesToTeams(
  crewOrRental: string | undefined,
  servicesNeeded: string[],
): EventTeam[] {
  const teams = new Set<EventTeam>();
  const normalizedCrewOrRental = (crewOrRental ?? "").trim();
  if (normalizedCrewOrRental === "Crewed") teams.add("Operations");
  for (const service of servicesNeeded) {
    // Public submit stores crewOrRental inside servicesNeeded; ignore it here.
    if (service === "Crewed" || service === "Rental") continue;
    if (service === "Sound") teams.add("Sound");
    if (service === "Lighting") teams.add("Lighting");
    if (service === "Staging") teams.add("Operations");
    if (service === "Collaboration") teams.add("Design");
    if (service === "Scheduling") teams.add("Operations");
  }
  return Array.from(teams);
}

function inferEventType(crewOrRental: string | undefined, servicesNeeded: string[]) {
  const normalized = (crewOrRental ?? "").trim().toLowerCase();
  const isCrewed = normalized === "crewed" || normalized.startsWith("crewed ");
  if (isCrewed) return "Crewed Event";
  const hasSoundOrLighting = servicesNeeded.some((s) => s === "Sound" || s === "Lighting");
  if (hasSoundOrLighting) return "Dry Rental";
  return "Services Only";
}

function defaultPlaceholderTimes() {
  const dateKey = toPacificDateKey(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const startAt = pacificDateAndTimeToMs(dateKey, "18:00") ?? Date.now() + 30 * 24 * 60 * 60 * 1000;
  const endAt = pacificDateAndTimeToMs(dateKey, "22:00") ?? startAt + 4 * 60 * 60 * 1000;
  return { startAt, endAt };
}

function buildDayEventPlans(
  request: {
    showSlots?: Array<{ date: string; startAtMs: number; endAtMs: number }>;
    eventStartAtMs?: number;
    eventEndAtMs?: number;
  },
): DayEventPlan[] {
  if (request.showSlots?.length) {
    return groupShowSlotsByDay(request.showSlots);
  }
  const placeholder = defaultPlaceholderTimes();
  const startAt = request.eventStartAtMs ?? placeholder.startAt;
  const endAt = request.eventEndAtMs ?? placeholder.endAt;
  return [{ date: toPacificDateKey(startAt), startAt, endAt }];
}

function titleForDayEvent(baseTitle: string, dateKey: string, multiDay: boolean) {
  if (!multiDay) return baseTitle;
  return `${baseTitle} — ${formatPacificShortDate(dateKey)}`;
}

async function seedScheduleBlocksForConvertedEvent(
  ctx: MutationCtx,
  args: {
    eventId: Id<"events">;
    eventType: string;
    dayPlan: DayEventPlan;
    setupAtMs?: number;
    now: number;
  },
) {
  const { eventId, eventType, dayPlan, setupAtMs, now } = args;
  const showStart = dayPlan.startAt;
  const showEnd = dayPlan.endAt;
  const dayIndexFrom = (startsAt: number) => pacificDayIndexFromAnchor(showStart, startsAt);
  const blocks: Array<{
    blockType: ScheduleBlockType;
    label: string;
    dayIndex: number;
    startsAt: number;
    endsAt: number;
  }> = [];

  if (eventType === "Crewed Event") {
    const setupStart = setupAtMs && setupAtMs < showStart ? setupAtMs : showStart - 2 * 60 * 60 * 1000;
    blocks.push({
      blockType: "setup",
      label: "Setup",
      dayIndex: dayIndexFrom(setupStart),
      startsAt: setupStart,
      endsAt: showStart,
    });
    blocks.push({
      blockType: "show",
      label: "Show",
      dayIndex: 0,
      startsAt: showStart,
      endsAt: showEnd,
    });
    const strikeEnd = showEnd + 60 * 60 * 1000;
    blocks.push({
      blockType: "strike",
      label: "Strike",
      dayIndex: dayIndexFrom(showEnd),
      startsAt: showEnd,
      endsAt: strikeEnd,
    });
  } else if (
    eventType === "Dry Rental" ||
    eventType === "Dry Hire" ||
    eventType === "Rental with Crew"
  ) {
    const isDryHire = eventType === "Dry Rental" || eventType === "Dry Hire";
    const deliveryStart = setupAtMs && setupAtMs < showStart ? setupAtMs : showStart - 60 * 60 * 1000;
    blocks.push({
      blockType: "setup",
      label: isDryHire ? "Drop-off Window" : "Setup",
      dayIndex: dayIndexFrom(deliveryStart),
      startsAt: deliveryStart,
      endsAt: showStart,
    });
    blocks.push({
      blockType: "strike",
      label: isDryHire ? "Pickup Window" : "Strike",
      dayIndex: dayIndexFrom(showEnd),
      startsAt: showEnd,
      endsAt: showEnd + 60 * 60 * 1000,
    });
  }

  for (const block of blocks) {
    if (block.endsAt <= block.startsAt) continue;
    await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: block.blockType,
      label: block.label,
      dayIndex: block.dayIndex,
      startsAt: block.startsAt,
      endsAt: block.endsAt,
      createdAt: now,
      updatedAt: now,
    });
  }
}

// Public (unauthenticated) lookup used by the booking wizard to autofill a
// returning requester's contact details. Returning last name and phone here is
// deliberate and accepted: the query only runs for a Stanford-format email,
// and that person's name/phone are already discoverable in the public Stanford
// directory. Contact IDs and group billing details beyond name/type are still
// not exposed.
export const lookupContactByEmail = query({
  args: { email: v.string() },
  returns: v.union(
    v.object({
      found: v.literal(true),
      firstName: v.string(),
      lastName: v.string(),
      phone: v.string(),
      groups: v.array(
        v.object({
          groupId: v.id("invoiceGroups"),
          groupName: v.string(),
          groupType: v.string(),
          sponsorType: v.string(),
        }),
      ),
    }),
    v.object({ found: v.literal(false) }),
  ),
  handler: async (ctx, args) => {
    const email = args.email.trim().toLowerCase();
    if (!isStanfordEmail(email)) {
      return { found: false as const };
    }

    const person = await ctx.db
      .query("invoicePeople")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();

    const contacts = person
      ? await ctx.db
          .query("invoiceContacts")
          .withIndex("by_personId", (q) => q.eq("personId", person._id))
          .take(50)
      : await ctx.db
          .query("invoiceContacts")
          .withIndex("by_email", (q) => q.eq("email", email))
          .take(20);

    const activeContacts = contacts.filter((row) => row.active);
    if (!activeContacts.length && !person) {
      return { found: false as const };
    }
    if (!activeContacts.length && person) {
      return {
        found: true as const,
        firstName: person.firstName?.trim() ?? "",
        lastName: person.lastName?.trim() ?? "",
        phone: person.phone?.trim() ?? "",
        groups: [],
      };
    }

    // Prefer the contact record with the most complete details for autofill.
    const primary = [...activeContacts].sort((a, b) => {
      const score = (row: (typeof activeContacts)[number]) => {
        const { firstName, lastName } = resolveContactNameParts(row);
        return (
          (firstName ? 1 : 0) + (lastName ? 1 : 0) + (row.phone?.trim() ? 1 : 0)
        );
      };
      return score(b) - score(a);
    })[0]!;
    const fromPerson = person
      ? {
          firstName: person.firstName?.trim() ?? "",
          lastName: person.lastName?.trim() ?? "",
          phone: person.phone?.trim() ?? "",
        }
      : null;
    const { firstName, lastName } = resolveContactNameParts(primary);
    const groups = (
      await Promise.all(
        activeContacts.map(async (contact) => {
          if (!contact.groupId) return null;
          const group = await ctx.db.get(contact.groupId);
          if (!group || !group.active) return null;
          return {
            groupId: group._id,
            groupName: group.name,
            groupType: group.type,
            sponsorType: mapGroupTypeToSponsor(group.type),
          };
        }),
      )
    ).filter((row): row is NonNullable<typeof row> => Boolean(row));

    const uniqueGroups = Array.from(new Map(groups.map((group) => [group.groupId, group])).values());

    return {
      found: true as const,
      firstName: fromPerson?.firstName || firstName,
      lastName: fromPerson?.lastName || lastName,
      phone: fromPerson?.phone || primary.phone?.trim() || "",
      groups: uniqueGroups,
    };
  },
});

export const searchHostOrganizationsPublic = query({
  args: {
    query: v.string(),
    limit: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      groupId: v.id("invoiceGroups"),
      name: v.string(),
      type: v.string(),
      sponsorType: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    const query = args.query.trim();
    if (query.length < 2) return [];
    const limit = Math.max(1, Math.min(args.limit ?? 12, 30));
    const groups = await searchHostOrganizations(ctx, query, limit);
    return groups.map((group) => ({
      groupId: group._id,
      name: group.name,
      type: group.type,
      sponsorType: mapGroupTypeToSponsor(group.type),
    }));
  },
});

export const getPublicBookingDayLoad = query({
  args: {
    rangeStart: v.string(),
    rangeEnd: v.string(),
  },
  returns: v.record(v.string(), dayLoadEntryValue),
  handler: async (ctx, args) => {
    return await buildPublicBookingDayLoad(ctx, args.rangeStart.trim(), args.rangeEnd.trim());
  },
});

export const getPublicRequestByToken = query({
  args: { token: v.string() },
  returns: v.union(v.object(publicRequestShape), v.null()),
  handler: async (ctx, args) => {
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request) return null;
    if (isRequestPublicTokenExpired(request)) return null;

    let quote: {
      invoiceNumber: string;
      status: "draft" | "finalized" | "void";
      clientApprovalStatus: "pending" | "approved" | "changes_requested";
      readyForClientReview: boolean;
    } | undefined;
    if (request.linkedInvoiceId) {
      const invoice = await ctx.db.get(request.linkedInvoiceId);
      if (invoice) {
        quote = {
          invoiceNumber: invoice.invoiceNumber,
          status: invoice.status,
          clientApprovalStatus: invoice.clientApprovalStatus ?? "pending",
          readyForClientReview: Boolean(invoice.clientReviewReadyAt),
        };
      }
    }

    return {
      _id: request._id,
      requestNumber: request.requestNumber ?? `LEGACY-${request._id}`,
      status: request.status,
      firstName: request.firstName,
      lastName: request.lastName,
      email: request.email,
      organization: request.organization,
      sponsorType: request.sponsorType,
      venueName: request.venueName,
      venueAddress: request.venueAddress,
      eventDateText: request.eventDateText,
      eventStartTimeText: request.eventStartTimeText,
      eventEndTimeText: request.eventEndTimeText,
      eventScheduleText: request.eventScheduleText,
      earliestSetupText: request.earliestSetupText,
      eventName: request.eventName,
      eventCategory: request.eventCategory,
      crewOrRental: request.crewOrRental,
      servicesNeeded: request.servicesNeeded,
      productionTier: request.productionTier,
      expectedTurnout: request.expectedTurnout,
      lightingPreference: request.lightingPreference,
      submittedAt: request.submittedAt,
      convertedEventId: request.convertedEventId,
      linkedInvoiceId: request.linkedInvoiceId,
      declineClientMessage:
        request.status === "declined" ? request.declineClientMessage : undefined,
      quote,
    };
  },
});

export const getPublicRequestQuoteByToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) return null;
    if (isRequestPublicTokenExpired(request)) return null;

    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) return null;

    return await loadPublicQuoteView(ctx, invoice);
  },
});

export const recordPublicQuoteViewByRequestToken = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestQuoteView:${args.token}`, { limit: 120, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) return null;
    if (isRequestPublicTokenExpired(request)) return null;
    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) return null;
    return await withReportableErrors("eventRequests.recordPublicQuoteViewByRequestToken", async () => {
      await incrementPublicQuoteView(ctx, invoice);
      return null;
    });
  },
});

export const approveQuoteByRequestToken = mutation({
  args: {
    token: v.string(),
    signedName: v.string(),
    clientIsPaymentSubmitter: v.boolean(),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
    /** The version and total the client's page showed (see `QuoteSeen`). */
    seenVersion: v.optional(v.union(v.number(), v.null())),
    seenTotalUsd: v.optional(v.number()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (isRequestPublicTokenExpired(request)) {
      appError("REQUEST_LINK_EXPIRED", "This request link has expired.");
    }

    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
      appError("QUOTE_NOT_READY_FOR_REVIEW", "Quote is not ready for review yet.");
    }
    return await withReportableErrors("eventRequests.approveQuoteByRequestToken", async () => {
      await approveInvoiceQuote(ctx, invoice, args);
      return { ok: true as const };
    });
  },
});

export const requestQuoteChangesByRequestToken = mutation({
  args: {
    token: v.string(),
    note: v.string(),
    seenVersion: v.optional(v.union(v.number(), v.null())),
    seenTotalUsd: v.optional(v.number()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (isRequestPublicTokenExpired(request)) {
      appError("REQUEST_LINK_EXPIRED", "This request link has expired.");
    }

    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
      appError("QUOTE_NOT_READY_FOR_REVIEW", "Quote is not ready for review yet.");
    }
    return await withReportableErrors("eventRequests.requestQuoteChangesByRequestToken", async () => {
      await requestInvoiceQuoteChanges(ctx, invoice, args.note, {
        seenVersion: args.seenVersion,
        seenTotalUsd: args.seenTotalUsd,
      });
      return { ok: true as const };
    });
  },
});

export const updatePaymentContactsByRequestToken = mutation({
  args: {
    token: v.string(),
    clientIsPaymentSubmitter: v.optional(v.boolean()),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (isRequestPublicTokenExpired(request)) {
      appError("REQUEST_LINK_EXPIRED", "This request link has expired.");
    }

    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
      appError("QUOTE_NOT_READY_FOR_REVIEW", "Quote is not ready for review yet.");
    }
    return await withReportableErrors("eventRequests.updatePaymentContactsByRequestToken", async () => {
      const { token: _token, ...contactArgs } = args;
      await updateInvoicePaymentContacts(ctx, invoice, contactArgs);
      return { ok: true as const };
    });
  },
});

/** Client-facing event contacts: view any time, add/delete once the quote is approved. */
export const addEventContactByRequestToken = mutation({
  args: {
    token: v.string(),
    eventId: v.id("events"),
    name: v.string(),
    position: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestToken:${args.token}`, { limit: 60, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (isRequestPublicTokenExpired(request)) {
      appError("REQUEST_LINK_EXPIRED", "This request link has expired.");
    }
    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
      appError("QUOTE_NOT_READY_FOR_REVIEW", "Quote is not ready for review yet.");
    }
    await requirePublicEditableEvent(ctx, invoice, args.eventId);
    return await withReportableErrors("eventRequests.addEventContactByRequestToken", async () => {
      await addPublicEventContact(ctx, args.eventId, {
        name: args.name,
        position: args.position,
        email: args.email,
        phone: args.phone,
      });
      return { ok: true as const };
    });
  },
});

export const deleteEventContactByRequestToken = mutation({
  args: {
    token: v.string(),
    eventId: v.id("events"),
    contactId: v.id("eventContacts"),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `requestToken:${args.token}`, { limit: 60, windowMs: HOUR_MS });
    // The request token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const request = await ctx.db
      .query("eventRequests")
      .withIndex("by_publicToken", (q) => q.eq("publicToken", args.token))
      .unique();
    if (!request?.linkedInvoiceId) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (isRequestPublicTokenExpired(request)) {
      appError("REQUEST_LINK_EXPIRED", "This request link has expired.");
    }
    const invoice = await ctx.db.get(request.linkedInvoiceId);
    if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
      appError("QUOTE_NOT_READY_FOR_REVIEW", "Quote is not ready for review yet.");
    }
    await requirePublicEditableEvent(ctx, invoice, args.eventId);
    return await withReportableErrors("eventRequests.deleteEventContactByRequestToken", async () => {
      await deletePublicEventContact(ctx, args.eventId, args.contactId);
      return { ok: true as const };
    });
  },
});

export const submitPublic = mutation({
  args: submitPublicArgs,
  returns: v.object({
    id: v.id("eventRequests"),
    publicToken: v.string(),
    requestNumber: v.string(),
  }),
  handler: async (ctx, args) => {
    if (args.website?.trim()) {
      appError("REQUEST_SUBMIT_BLOCKED", "Unable to submit request.");
    }
    const firstName = args.firstName.trim();
    const lastName = args.lastName.trim();
    const email = args.email.trim().toLowerCase();
    const phone = args.phone.trim();
    if (!isValidEmail(email)) {
      appError("REQUEST_EMAIL_INVALID", "Please use a valid email address.");
    }
    if (!firstName || !lastName || !phone) {
      appError("REQUEST_CONTACT_REQUIRED", "Contact information is required.");
    }
    if (!args.eventDateText.trim() || !args.eventStartTimeText.trim() || !args.eventEndTimeText.trim()) {
      appError("REQUEST_TIMING_REQUIRED", "Event timing is required.");
    }
    if (
      args.eventStartAtMs !== undefined &&
      args.eventEndAtMs !== undefined &&
      args.eventEndAtMs <= args.eventStartAtMs
    ) {
      appError("EVENT_END_BEFORE_START", "Event end time must be after start time.");
    }
    if (!args.earliestSetupText.trim() && !args.flexibleSetupTime) {
      appError("REQUEST_SETUP_TIME_REQUIRED", "Earliest setup availability is required.");
    }
    if (!args.eventCategory.trim()) {
      appError("REQUEST_EVENT_TYPE_REQUIRED", "Event type is required.");
    }
    const eventName = args.eventName.trim();
    if (!eventName) {
      appError("REQUEST_EVENT_NAME_REQUIRED", "Event name is required.");
    }
    if (!args.crewOrRental.trim()) {
      appError("REQUEST_CREW_OR_RENTAL_REQUIRED", "Please select crewed or rental.");
    }
    const hasLightingService = args.servicesNeeded.includes("Lighting");
    if (hasLightingService && !args.lightingPreference?.trim()) {
      appError(
        "REQUEST_LIGHTING_PREFERENCE_REQUIRED",
        "Lighting preference is required when lighting is selected.",
      );
    }
    if (!Number.isFinite(args.expectedTurnout) || args.expectedTurnout <= 0) {
      appError("REQUEST_TURNOUT_INVALID", "Expected turnout must be a positive number.");
    }
    if (args.expectedTurnout >= 200) {
      // Major events are allowed but flagged in notes for staff follow-up.
    }

    const organization = trimOptional(args.organization);
    const isNonStanfordSponsorType =
      args.sponsorType.trim() === NON_STANFORD_INDIVIDUAL_SPONSOR_TYPE;
    if (isStanfordEmail(email)) {
      if (isNonStanfordSponsorType) {
        appError(
          "REQUEST_SPONSOR_TYPE_NON_STANFORD_ONLY",
          "Stanford emails can't use the non-Stanford sponsor type.",
        );
      }
    } else if (!isNonStanfordSponsorType || args.invoiceGroupId || organization) {
      // Keeps outside addresses off group billing. The address is unverified, so
      // this doesn't stop someone typing a Stanford address they don't own.
      appError(
        "REQUEST_NON_STANFORD_INDIVIDUAL_ONLY",
        "Non-Stanford emails can only request as an individual.",
      );
    }
    const groupType = mapSponsorTypeToGroupType(args.sponsorType);
    if (groupType !== "individual" && !args.invoiceGroupId && !organization) {
      appError(
        "REQUEST_ORGANIZATION_REQUIRED",
        "Organization or group name is required for non-individual requests.",
      );
    }

    // Throttle before the first billing-table write. Per-email caps a single
    // submitter; the global key is a backstop against a spray of addresses.
    // The limiter stays outside the reportable wrapper: a throttled caller is
    // not an incident. Validation above it runs first so form errors never
    // burn the submitter's small hourly cap.
    await enforceRateLimit(ctx, `submitPublic:${email}`, { limit: 5, windowMs: HOUR_MS });
    await enforceRateLimit(ctx, "submitPublic:global", { limit: 60, windowMs: HOUR_MS });

    return await withReportableErrors("eventRequests.submitPublic", async () => {
    const billingProfile = await provisionBillingProfileFromRequest(ctx, {
      organization,
      sponsorType: args.sponsorType.trim(),
      invoiceGroupId: args.invoiceGroupId,
      firstName,
      lastName,
      email,
      phone,
    });

    const now = Date.now();
    const requestNumber = await allocateRequestNumber(ctx);
    const publicToken = await generateUniquePublicToken(ctx);

    // Public booking collects freeform venue text; staff links a real venue later.
    const venueLink = args.venueId
      ? await resolveVenueLink(ctx, args.venueId)
      : {
          venueId: undefined,
          venueName: trimOptional(args.venueName),
          venueAddress: trimOptional(args.venueAddress),
        };
    const id = await ctx.db.insert("eventRequests", {
      status: "submitted",
      requestNumber,
      publicToken,
      firstName,
      lastName,
      email,
      phone,
      organization,
      sponsorType: args.sponsorType.trim(),
      invoiceContactId: billingProfile.invoiceContactId,
      invoiceGroupId: billingProfile.invoiceGroupId,
      requestContext: trimOptional(args.requestContext),
      venueId: venueLink.venueId,
      venueName: venueLink.venueName,
      venueAddress: venueLink.venueAddress,
      eventDateText: args.eventDateText.trim(),
      eventStartTimeText: args.eventStartTimeText.trim(),
      eventEndTimeText: args.eventEndTimeText.trim(),
      earliestSetupText: args.earliestSetupText.trim(),
      eventStartAtMs: args.eventStartAtMs,
      eventEndAtMs: args.eventEndAtMs,
      setupAtMs: args.setupAtMs,
      flexibleSetupTime: args.flexibleSetupTime,
      endsNextDay: args.endsNextDay,
      additionalShowDates: args.additionalShowDates,
      eventScheduleText: trimOptional(args.eventScheduleText),
      showSlots: args.showSlots,
      eventName,
      eventCategory: args.eventCategory.trim(),
      crewOrRental: args.crewOrRental.trim(),
      servicesNeeded: args.servicesNeeded,
      productionTier: trimOptional(args.productionTier),
      eventDescription: trimOptional(args.eventDescription),
      expectedTurnout: args.expectedTurnout,
      existingEquipment: trimOptional(args.existingEquipment),
      lightingPreference: trimOptional(args.lightingPreference),
      additionalNotes: trimOptional(args.additionalNotes),
      assigneeUserId: await assignNextRoundRobinUser(ctx),
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const inserted = await ctx.db.get(id);
    if (inserted) {
      await scheduleBookingRequestReceivedEmail(ctx, inserted);
    }

    return { id, publicToken, requestNumber };
    });
  },
});

export const list = query({
  args: {
    status: v.optional(eventRequestStatusValue),
    includeTerminal: v.optional(v.boolean()),
  },
  returns: v.array(
    v.object({
      _id: v.id("eventRequests"),
      _creationTime: v.number(),
      requestNumber: v.string(),
      status: eventRequestStatusValue,
      firstName: v.string(),
      lastName: v.string(),
      email: v.string(),
      phone: v.string(),
      organization: v.optional(v.string()),
      sponsorType: v.string(),
      venueName: v.optional(v.string()),
      eventDateText: v.string(),
      eventName: v.optional(v.string()),
      expectedTurnout: v.number(),
      eventCategory: v.string(),
      submittedAt: v.number(),
      assigneeUserId: v.optional(v.string()),
      assigneeName: v.union(v.string(), v.null()),
      convertedEventId: v.optional(v.id("events")),
      convertedEventIds: v.optional(v.array(v.id("events"))),
      clientApprovalStatus: v.optional(clientApprovalStatusValue),
      changeRequest: v.optional(clientChangeRequestValue),
      quoteOnPortal: v.optional(v.boolean()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const includeTerminal = args.includeTerminal === true;
    // Open statuses read oldest first: that's the queue order, and they stay
    // small. Converted and declined only grow, so they read newest first, or a
    // request closed today would fall outside the window behind years of history.
    const byStatus = (status: Doc<"eventRequests">["status"]) => {
      const terminal = status === "converted" || status === "declined";
      return ctx.db
        .query("eventRequests")
        .withIndex("by_status_and_submittedAt", (q) => q.eq("status", status))
        .order(terminal ? "desc" : "asc")
        .take(100);
    };
    let rows: Doc<"eventRequests">[];
    if (args.status) {
      rows = await byStatus(args.status);
    } else {
      // Legacy rows may still say in_review until the migration finishes.
      const open = (
        await Promise.all(
          (["submitted", "action_required", "pending_client", "in_review"] as const).map(byStatus),
        )
      ).flat();
      const closed = includeTerminal
        ? (await Promise.all((["converted", "declined"] as const).map(byStatus))).flat()
        : [];
      rows = [...open, ...closed].sort((a, b) => a.submittedAt - b.submittedAt);
    }
    const assigneeIds = rows.map((row) => row.assigneeUserId).filter(Boolean) as string[];
    const userByKey = await findAuthUsersByIds(ctx, assigneeIds);
    const quoteStates = await Promise.all(rows.map((row) => loadClientQuoteState(ctx, row)));
    return rows.map((row, index) => ({
      ...quoteStates[index],
      _id: row._id,
      _creationTime: row._creationTime,
      requestNumber: row.requestNumber ?? `LEGACY-${row._id}`,
      status: row.status,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      phone: row.phone,
      organization: row.organization,
      sponsorType: row.sponsorType,
      venueName: row.venueName,
      eventDateText: row.eventDateText,
      eventName: row.eventName,
      expectedTurnout: row.expectedTurnout,
      eventCategory: row.eventCategory,
      submittedAt: row.submittedAt,
      assigneeUserId: row.assigneeUserId,
      assigneeName: authUserDisplayName(userByKey, row.assigneeUserId),
      convertedEventId: row.convertedEventId,
      convertedEventIds: row.convertedEventIds,
    }));
  },
});

export const getBookingRequestSettings = query({
  args: {},
  returns: v.object({
    roundRobinUserIds: v.array(v.string()),
    roundRobinCursorIndex: v.number(),
  }),
  handler: async (ctx) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const row = await ctx.db
      .query("bookingRequestSettings")
      .withIndex("by_key", (q) => q.eq("key", BOOKING_REQUEST_SETTINGS_KEY))
      .unique();
    return {
      roundRobinUserIds: row?.roundRobinUserIds ?? [],
      roundRobinCursorIndex: row?.roundRobinCursorIndex ?? 0,
    };
  },
});

export const updateBookingRequestSettings = mutation({
  args: {
    roundRobinUserIds: v.array(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRequests.updateBookingRequestSettings", async () => {
    const settings = await getOrCreateBookingRequestSettings(ctx);
    const uniqueIds = [...new Set(args.roundRobinUserIds.map((id) => id.trim()).filter(Boolean))];
    const cursor =
      uniqueIds.length === 0
        ? 0
        : Math.min(settings.roundRobinCursorIndex, uniqueIds.length - 1);
    await ctx.db.patch(settings._id, {
      roundRobinUserIds: uniqueIds,
      roundRobinCursorIndex: cursor,
      updatedAt: Date.now(),
    });
    return { ok: true as const };
    });
  },
});

export const setAssignee = mutation({
  args: {
    id: v.id("eventRequests"),
    assigneeUserId: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRequests.setAssignee", async () => {
    const request = await ctx.db.get(args.id);
    if (!request) appError("REQUEST_NOT_FOUND", "Request not found.");
    const assigneeUserId = args.assigneeUserId?.trim() || undefined;
    if (assigneeUserId) {
      const users = await findAuthUsersByIds(ctx, [assigneeUserId]);
      if (!users.has(assigneeUserId)) appError("REQUEST_ASSIGNEE_NOT_FOUND", "Assignee user not found.");
    }
    await ctx.db.patch(args.id, {
      assigneeUserId,
      updatedAt: Date.now(),
    });
    return { ok: true as const };
    });
  },
});

/** Internal staff notes, editable in any status (the client never sees them). */
export const setStaffNotes = mutation({
  args: {
    id: v.id("eventRequests"),
    staffNotes: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRequests.setStaffNotes", async () => {
    const request = await ctx.db.get(args.id);
    if (!request) appError("REQUEST_NOT_FOUND", "Request not found.");
    await ctx.db.patch(args.id, {
      staffNotes: trimOptional(args.staffNotes),
      updatedAt: Date.now(),
    });
    return null;
    });
  },
});

export const get = query({
  args: { id: v.id("eventRequests") },
  returns: v.union(
    v.object({
      _id: v.id("eventRequests"),
      _creationTime: v.number(),
      requestNumber: v.string(),
      publicToken: v.string(),
      status: eventRequestStatusValue,
      firstName: v.string(),
      lastName: v.string(),
      email: v.string(),
      phone: v.string(),
      organization: v.optional(v.string()),
      sponsorType: v.string(),
      invoiceContactId: v.optional(v.id("invoiceContacts")),
      invoiceGroupId: v.optional(v.id("invoiceGroups")),
      requestContext: v.optional(v.string()),
      venueId: v.optional(v.id("venues")),
      venueName: v.optional(v.string()),
      venueAddress: v.optional(v.string()),
      eventDateText: v.string(),
      eventStartTimeText: v.string(),
      eventEndTimeText: v.string(),
      eventScheduleText: v.optional(v.string()),
      earliestSetupText: v.string(),
      eventStartAtMs: v.optional(v.number()),
      eventEndAtMs: v.optional(v.number()),
      setupAtMs: v.optional(v.number()),
      flexibleSetupTime: v.optional(v.boolean()),
      endsNextDay: v.optional(v.boolean()),
      additionalShowDates: v.optional(v.array(v.string())),
      showSlots: v.optional(v.array(showSlotValue)),
      eventName: v.optional(v.string()),
      eventCategory: v.string(),
      crewOrRental: v.optional(v.string()),
      servicesNeeded: v.array(v.string()),
      productionTier: v.optional(v.string()),
      eventDescription: v.optional(v.string()),
      expectedTurnout: v.number(),
      existingEquipment: v.optional(v.string()),
      lightingPreference: v.optional(v.string()),
      additionalNotes: v.optional(v.string()),
      convertedEventId: v.optional(v.id("events")),
      convertedEventIds: v.optional(v.array(v.id("events"))),
      convertedEvents: v.array(convertedEventSummaryValue),
      linkedInvoiceId: v.optional(v.id("invoices")),
      clientApprovalStatus: v.optional(clientApprovalStatusValue),
      changeRequest: v.optional(clientChangeRequestValue),
      quoteOnPortal: v.optional(v.boolean()),
      reviewedByUserId: v.optional(v.string()),
      staffNotes: v.optional(v.string()),
      reviewedAt: v.optional(v.number()),
      convertedAt: v.optional(v.number()),
      declinedAt: v.optional(v.number()),
      declineReasonCode: v.optional(bookingDeclineReasonCodeValue),
      declineReasonNote: v.optional(v.string()),
      declineClientMessage: v.optional(v.string()),
      assigneeUserId: v.optional(v.string()),
      assigneeName: v.union(v.string(), v.null()),
      submittedAt: v.number(),
      createdAt: v.number(),
      updatedAt: v.number(),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const row = await ctx.db.get(args.id);
    if (!row) return null;
    const convertedEvents = (await listEventsLinkedToRequest(ctx, row)).map((event) => ({
      id: event._id,
      title: event.title,
      startAt: event.startAt,
    }));
    const userByKey = await findAuthUsersByIds(
      ctx,
      row.assigneeUserId ? [row.assigneeUserId] : [],
    );
    return {
      ...row,
      ...(await loadClientQuoteState(ctx, row)),
      requestNumber: row.requestNumber ?? `LEGACY-${row._id}`,
      publicToken: row.publicToken ?? "",
      convertedEvents,
      assigneeName: authUserDisplayName(userByKey, row.assigneeUserId),
    };
  },
});

export const getByLinkedInvoiceId = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(
    v.object({
      _id: v.id("eventRequests"),
      requestNumber: v.string(),
      publicToken: v.string(),
      status: eventRequestStatusValue,
      firstName: v.string(),
      lastName: v.string(),
      email: v.string(),
      phone: v.string(),
      organization: v.optional(v.string()),
      sponsorType: v.string(),
      venueName: v.optional(v.string()),
      venueAddress: v.optional(v.string()),
      eventDateText: v.string(),
      eventStartTimeText: v.string(),
      eventEndTimeText: v.string(),
      eventScheduleText: v.optional(v.string()),
      earliestSetupText: v.string(),
      eventName: v.optional(v.string()),
      flexibleSetupTime: v.optional(v.boolean()),
      eventCategory: v.string(),
      crewOrRental: v.optional(v.string()),
      servicesNeeded: v.array(v.string()),
      productionTier: v.optional(v.string()),
      eventDescription: v.optional(v.string()),
      expectedTurnout: v.number(),
      existingEquipment: v.optional(v.string()),
      lightingPreference: v.optional(v.string()),
      additionalNotes: v.optional(v.string()),
      convertedEventId: v.optional(v.id("events")),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const row = await ctx.db
      .query("eventRequests")
      .withIndex("by_linkedInvoiceId", (q) => q.eq("linkedInvoiceId", args.invoiceId))
      .unique();
    if (!row) return null;
    return {
      _id: row._id,
      requestNumber: row.requestNumber ?? `LEGACY-${row._id}`,
      publicToken: row.publicToken ?? "",
      status: row.status,
      firstName: row.firstName,
      lastName: row.lastName,
      email: row.email,
      phone: row.phone,
      organization: row.organization,
      sponsorType: row.sponsorType,
      venueName: row.venueName,
      venueAddress: row.venueAddress,
      eventDateText: row.eventDateText,
      eventStartTimeText: row.eventStartTimeText,
      eventEndTimeText: row.eventEndTimeText,
      eventScheduleText: row.eventScheduleText,
      earliestSetupText: row.earliestSetupText,
      eventName: row.eventName,
      flexibleSetupTime: row.flexibleSetupTime,
      eventCategory: row.eventCategory,
      crewOrRental: row.crewOrRental,
      servicesNeeded: row.servicesNeeded,
      productionTier: row.productionTier,
      eventDescription: row.eventDescription,
      expectedTurnout: row.expectedTurnout,
      existingEquipment: row.existingEquipment,
      lightingPreference: row.lightingPreference,
      additionalNotes: row.additionalNotes,
      convertedEventId: row.convertedEventId,
    };
  },
});

export const updateStatus = mutation({
  args: {
    id: v.id("eventRequests"),
    status: v.union(v.literal("action_required"), v.literal("declined")),
    staffNotes: v.optional(v.string()),
    declineReasonCode: v.optional(bookingDeclineReasonCodeValue),
    declineReasonNote: v.optional(v.string()),
    declineClientMessage: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRequests.updateStatus", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("REQUEST_NOT_FOUND", "Request not found.");
    if (existing.status === "converted") {
      appError("REQUEST_ALREADY_CONVERTED", "Converted requests cannot be updated.");
    }
    if (existing.status === "declined" && args.status !== "declined") {
      appError("REQUEST_DECLINED_FINAL", "Declined requests cannot be reopened from here.");
    }
    if (args.status === "declined" && !args.declineReasonCode) {
      appError("REQUEST_DECLINE_REASON_REQUIRED", "Select a decline reason.");
    }
    const clientMessage = trimOptional(args.declineClientMessage);
    if (
      args.status === "declined" &&
      clientMessage &&
      clientMessage.length > BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH
    ) {
      appError(
        "REQUEST_DECLINE_MESSAGE_TOO_LONG",
        `Keep the message to the client under ${BOOKING_DECLINE_CLIENT_MESSAGE_MAX_LENGTH} characters.`,
      );
    }
    const now = Date.now();
    const actorUserId = getUserId(user);
    const patch: {
      status: "action_required" | "declined";
      staffNotes?: string;
      reviewedByUserId: string;
      updatedAt: number;
      reviewedAt?: number;
      declinedAt?: number;
      declineReasonCode?: typeof args.declineReasonCode;
      declineReasonNote?: string;
      declineClientMessage?: string;
    } = {
      status: args.status,
      staffNotes: trimOptional(args.staffNotes),
      reviewedByUserId: actorUserId,
      updatedAt: now,
    };
    if (args.status === "action_required") {
      patch.reviewedAt = existing.reviewedAt ?? now;
    }
    if (args.status === "declined") {
      patch.declinedAt = now;
      patch.declineReasonCode = args.declineReasonCode;
      patch.declineReasonNote = trimOptional(args.declineReasonNote);
      patch.declineClientMessage = clientMessage;
    }
    await ctx.db.patch(args.id, patch);
    await recordEventRequestStatusTransition(ctx, args.id, existing.status, args.status, {
      actorUserId,
      at: now,
      reasonCode: args.declineReasonCode,
      reasonNote: trimOptional(args.declineReasonNote),
    });
    if (args.status === "declined" && existing.status !== "declined") {
      const updated = await ctx.db.get(args.id);
      if (updated) await scheduleBookingRequestDeclinedEmail(ctx, updated);
    }
    return null;
    });
  },
});

export const convertToEvent = mutation({
  args: { id: v.id("eventRequests") },
  returns: v.object({
    eventId: v.id("events"),
    eventIds: v.array(v.id("events")),
    invoiceId: v.id("invoices"),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRequests.convertToEvent", async () => {
    const request = await ctx.db.get(args.id);
    if (!request) appError("REQUEST_NOT_FOUND", "Request not found.");

    const existingPrimaryEventId = primaryConvertedEventId(request);
    if (existingPrimaryEventId && request.linkedInvoiceId) {
      const existingEvents = await listEventsLinkedToRequest(ctx, request);
      const eventIds = existingEvents.map((event) => event._id);
      return {
        eventId: existingPrimaryEventId,
        eventIds: eventIds.length > 0 ? eventIds : [existingPrimaryEventId],
        invoiceId: request.linkedInvoiceId,
      };
    }

    const managerUserId = getUserId(user);
    const managerName = user.name?.trim() || user.email || "Arbor Live";
    const dayPlans = buildDayEventPlans(request);
    if (dayPlans.length === 0) {
      const placeholder = defaultPlaceholderTimes();
      const startAt = request.eventStartAtMs ?? placeholder.startAt;
      const endAt = request.eventEndAtMs ?? placeholder.endAt;
      dayPlans.push({ date: toPacificDateKey(startAt), startAt, endAt });
    }
    const { invoiceId } = await createDraftInvoiceFromBookingRequest(ctx, {
      request,
      managerUserId,
      managerName,
      managerEmail: user.email,
      firstDayMs: dayPlans[0]?.startAt,
    });
    const teamsInterested = mapServicesToTeams(request.crewOrRental, request.servicesNeeded);
    const eventType = inferEventType(request.crewOrRental, request.servicesNeeded);
    const baseTitle =
      request.eventName?.trim() ||
      request.venueName?.trim() ||
      `${request.eventCategory} — ${request.firstName} ${request.lastName}`;
    const hostLink = await resolveHostLink(ctx, request.invoiceGroupId);
    const host =
      hostLink.host ??
      (request.organization?.trim() ? request.organization.trim() : request.sponsorType);
    const multiDay = dayPlans.length > 1;
    const now = Date.now();

    if (existingPrimaryEventId) {
      const existingEvents = await listEventsLinkedToRequest(ctx, request);
      const previousInvoiceIds = existingEvents.map((event) => event.invoiceId);
      for (const event of existingEvents) {
        await ctx.db.patch(event._id, {
          invoiceId,
          updatedAt: now,
        });
      }
      // The days left their old quote: its booking group goes, the new one forms.
      await syncMultiDayGroupsForInvoices(ctx, [...previousInvoiceIds, invoiceId], now);
      const nextStatus =
        request.status === "converted" || request.status === "declined"
          ? request.status
          : "action_required";
      await ctx.db.patch(args.id, {
        status: nextStatus,
        linkedInvoiceId: invoiceId,
        convertedEventIds: existingEvents.map((event) => event._id),
        convertedEventId: existingEvents[0]?._id ?? existingPrimaryEventId,
        reviewedByUserId: managerUserId,
        reviewedAt: request.reviewedAt ?? now,
        updatedAt: now,
      });
      if (nextStatus !== request.status) {
        await recordEventRequestStatusTransition(ctx, args.id, request.status, nextStatus, {
          actorUserId: managerUserId,
          at: now,
        });
      }
      const eventIds = existingEvents.map((event) => event._id);
      // The request, its quote and its events are one booking: one email conversation.
      await mergeBookingThreads(ctx, { requestId: args.id });
      return {
        eventId: eventIds[0] ?? existingPrimaryEventId,
        eventIds: eventIds.length > 0 ? eventIds : [existingPrimaryEventId],
        invoiceId,
      };
    }

    const eventIds: Id<"events">[] = [];
    for (const dayPlan of dayPlans) {
      const eventId = await ctx.db.insert("events", {
        title: titleForDayEvent(baseTitle, dayPlan.date, multiDay),
        status: normalizeEventStatus("tentative"),
        visibility: "public",
        publicToken: makeEventPublicToken(),
        startAt: dayPlan.startAt,
        endAt: dayPlan.endAt,
        timezone: EVENT_TIMEZONE,
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: true,
        venueId: request.venueId,
        venueName: request.venueName,
        eventType: eventType as
          | "Crewed Event"
          | "Rental with Crew"
          | "Dry Hire"
          | "Dry Rental"
          | "Services Only"
          | undefined,
        rentalFulfillmentMode: eventType === "Dry Rental" ? "delivery" : undefined,
        teamsInterested: teamsInterested.length > 0 ? teamsInterested : undefined,
        category: request.eventCategory,
        hostGroupId: hostLink.hostGroupId,
        host,
        expectedTurnout: request.expectedTurnout,
        invoiceId,
        sourceEventRequestId: request._id,
        createdAt: now,
        updatedAt: now,
      });
      eventIds.push(eventId);
      await seedScheduleBlocksForConvertedEvent(ctx, {
        eventId,
        eventType,
        dayPlan,
        setupAtMs: request.setupAtMs,
        now,
      });
    }

    // A request with several days becomes a multi-day group on its invoice.
    await syncMultiDayGroupForInvoice(ctx, invoiceId, now);

    await ctx.db.patch(args.id, {
      status: "action_required",
      convertedEventId: eventIds[0],
      convertedEventIds: eventIds,
      linkedInvoiceId: invoiceId,
      reviewedByUserId: managerUserId,
      reviewedAt: request.reviewedAt ?? now,
      updatedAt: now,
    });
    await recordEventRequestStatusTransition(ctx, args.id, request.status, "action_required", {
      actorUserId: managerUserId,
      at: now,
    });

    await mergeBookingThreads(ctx, { requestId: args.id });

    return {
      eventId: eventIds[0]!,
      eventIds,
      invoiceId,
    };
    });
  },
});
