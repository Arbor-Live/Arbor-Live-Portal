import { pacificDateKey } from "@arbor/format";
import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  findAuthUsersByIds,
  getUserId,
  requireAdmin,
  requireArborInternalContext,
  requireAuth,
  requireOperationsAccess,
} from "./lib/auth";
import { appError, withReportableErrors } from "./lib/errors";
import { canEditEventForUser, requireEventEditAccess } from "./lib/eventAccess";
import {
  eventStatusValue,
  normalizeEventStatus,
  syncEventStatusForLinkedInvoice,
} from "./lib/eventStatus";
import { computeSeriesCostSummary } from "./lib/eventSeriesCosts";
import { listEventsByInvoiceId } from "./lib/invoiceEvents";
import {
  detachInvoiceFromAdditionalLinks,
  listAdditionalInvoiceIds,
  loadLinkedInvoiceSummaries,
  normalizeAdditionalInvoiceIds,
  replaceAdditionalInvoiceLinks,
  splitPrimaryAndAdditional,
} from "./lib/eventInvoiceLinks";
import { invoiceHasPrimaryEvent, markUnsourcedCrewLinesAsSchedule } from "./lib/quoteFromEvent";
import { listSiblingDayEvents } from "./lib/siblingDays";
import { RENTAL_EVENT_TYPES, enrichPullListItems, summarizePullList } from "./eventPullLists";
import { deleteEventRecord } from "./lib/bookingChainDelete";
import {
  editedSharedDayFields,
  propagateInvoiceIdToSeriesOccurrences,
  propagateSharedDayFields,
  propagateOverviewToSeriesOccurrences,
  type SeriesEditScope,
  type SeriesOverviewAffectedOccurrence,
  type SeriesOverviewOverride,
} from "./lib/eventSeriesGeneration";
import { isMultiDayGroup } from "./lib/eventGroupKind";
import {
  dissolveMultiDayGroupsForInvoice,
  findMultiDayGroupForInvoice,
  syncMultiDayGroupForInvoice,
  syncMultiDayGroupsForInvoices,
} from "./lib/eventGroups";
import { listGroupDays } from "./lib/eventGroupTemplates";
import { resolveSeriesMetadataForInvoice } from "./lib/invoiceSeries";
import { assertNoOpenMicOverlap } from "./lib/openMicAddon";
import { isHashEvent, requireHashEventEdit, requireHashStatusUnchanged } from "./lib/hashEvent";
import {
  DEFAULT_EVENT_VISIBILITY,
  eventVisibilityValue,
} from "./lib/eventVisibility";
import { EVENT_TIMEZONE } from "./email/constants";
import { scheduleEventCancelledEmails } from "./email/triggers";
import { scheduleGolfCartEventReadyEmails } from "./email/golfCartEmails";
import { resolveStoredR2AssetUrl } from "./inventoryR2";
import { resolveVenueLink } from "./lib/venues";
import {
  resolveAdditionalHostGroupIds,
  resolveEventPrimaryHostLink,
} from "./lib/hostOrgs";
import { buildUserProfileImageByUserId } from "./lib/userProfileImage";
import {
  eventCancelReasonCodeValue,
  recordEventStatusTransition,
} from "./lib/statusTransitions";
import { eventTeamValue } from "./lib/eventTeams";
import { isActBlock } from "./lib/runOfShow";
import { loadOverlappingOtherEventShifts } from "./lib/crewShiftOverlap";
import { syncCrewCostAfterStatusChange } from "./lib/crewCost";

const eventTypeValue = v.union(
  v.literal("Crewed Event"),
  v.literal("Rental with Crew"),
  v.literal("Dry Hire"),
  v.literal("Dry Rental"),
  v.literal("Services Only"),
);

const rentalFulfillmentModeValue = v.union(v.literal("delivery"), v.literal("will_call"));

const seriesEditScopeValue = v.union(v.literal("this"), v.literal("future"), v.literal("all"));

function trimOptional(value: string | undefined) {
  const out = value?.trim();
  return out ? out : undefined;
}

function makePublicToken() {
  return `evt_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

function resolveRentalFulfillmentMode(
  eventType: string | undefined,
  rentalFulfillmentMode: "delivery" | "will_call" | "pickup" | undefined,
) {
  if (!eventType || !RENTAL_EVENT_TYPES.has(eventType)) return undefined;
  if (rentalFulfillmentMode === "pickup") return "delivery";
  return rentalFulfillmentMode;
}

/**
 * Event picker options. The only consumer is `EventSelect`, which renders a
 * handful of fields, so return a slim projection instead of 200 full docs.
 */
export const list = query({
  args: {
    status: v.optional(eventStatusValue),
    query: v.optional(v.string()),
    linkedInvoiceOnly: v.optional(v.boolean()),
  },
  returns: v.array(
    v.object({
      _id: v.id("events"),
      title: v.string(),
      startAt: v.number(),
      venueName: v.optional(v.string()),
      status: eventStatusValue,
      eventType: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const filterStatus = args.status ? normalizeEventStatus(args.status) : undefined;
    // `.order("desc")` matters: the default ascending order would take the
    // 200 *oldest* events, so newly created ones would never show up here.
    const baseRows = await ctx.db
      .query("events")
      .withIndex("by_createdAt")
      .order("desc")
      .take(200);
    const q = args.query?.trim().toLowerCase();
    const rows = baseRows
      .map((row) => ({ ...row, status: normalizeEventStatus(row.status) }))
      .filter((row) => {
        // Nobody links a hash to a damage report, a short link or a trainee.
        if (isHashEvent(row)) return false;
        if (filterStatus && row.status !== filterStatus) return false;
        if (args.linkedInvoiceOnly && !row.invoiceId) return false;
        if (!q) return true;
        const haystack = [row.title, row.venueName, row.eventType, row.host, ...(row.teamsInterested ?? [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      })
      .sort((a, b) => b.startAt - a.startAt);
    return rows.map((row) => ({
      _id: row._id,
      title: row.title,
      startAt: row.startAt,
      venueName: row.venueName,
      status: row.status,
      eventType: row.eventType,
    }));
  },
});

const SERIES_POSITION_PAGE = 200;
/** A weekly series this long would run a decade; past it, positions fall back to the index. */
const SERIES_POSITION_MAX_PAGES = 5;

/**
 * A series' occurrences in order, read in pages by `occurrenceIndex` so a
 * long series (over 200 days) still gets a list position for every day.
 */
async function listSeriesOccurrencesForPositions(ctx: QueryCtx, seriesId: Id<"eventSeries">) {
  const occurrences: Doc<"events">[] = [];
  let afterIndex = -1;
  for (let page = 0; page < SERIES_POSITION_MAX_PAGES; page += 1) {
    const batch = await ctx.db
      .query("events")
      .withIndex("by_seriesId_and_occurrenceIndex", (q) =>
        q.eq("seriesId", seriesId).gt("occurrenceIndex", afterIndex),
      )
      .take(SERIES_POSITION_PAGE);
    occurrences.push(...batch);
    if (batch.length < SERIES_POSITION_PAGE) break;
    afterIndex = batch[batch.length - 1]!.occurrenceIndex ?? afterIndex;
  }
  return occurrences;
}

/** Recent events for calendar/board/upcoming — keep fan-out takes tight. */
const DASHBOARD_EVENT_TAKE = 150;
/** Events scanned in a date window before filters; only the 150 kept fan out. */
const DASHBOARD_WINDOW_SCAN = 1000;
const DASHBOARD_BLOCK_TAKE = 40;
const DASHBOARD_SHIFT_TAKE = 200;
const DASHBOARD_PULL_LIST_TAKE = 200;

export const listForDashboard = query({
  args: {
    status: v.optional(eventStatusValue),
    query: v.optional(v.string()),
    linkedInvoiceOnly: v.optional(v.boolean()),
    /** Cancelled events are hidden unless explicitly requested. */
    includeCancelled: v.optional(v.boolean()),
    /**
     * Only events starting in `[startMs, endMs]` (a quarter, say). Without a
     * window the list is the most recently created events.
     */
    startMs: v.optional(v.number()),
    endMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const filterStatus = args.status ? normalizeEventStatus(args.status) : undefined;
    const { startMs, endMs } = args;
    const windowed = startMs !== undefined && endMs !== undefined;
    // A window (a quarter) is scanned whole and filtered before the cap, so
    // the kept events are the period's first matching ones and `truncated`
    // says when there were more. Without one: the most recently created.
    const baseRows = windowed
      ? await ctx.db
          .query("events")
          .withIndex("by_startAt", (q) => q.gte("startAt", startMs).lte("startAt", endMs))
          .take(DASHBOARD_WINDOW_SCAN)
      : await ctx.db.query("events").withIndex("by_createdAt").order("desc").take(DASHBOARD_EVENT_TAKE);
    const q = args.query?.trim().toLowerCase();
    const rows = baseRows
      .map((row) => ({ ...row, status: normalizeEventStatus(row.status) }))
      .filter((row) => {
        if (filterStatus) {
          if (row.status !== filterStatus) return false;
        } else if (!args.includeCancelled && row.status === "cancelled") {
          return false;
        }
        if (args.linkedInvoiceOnly && !row.invoiceId) return false;
        if (!q) return true;
        const haystack = [row.title, row.venueName, row.eventType, row.host, ...(row.teamsInterested ?? [])]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return haystack.includes(q);
      });

    const truncated = windowed && (rows.length > DASHBOARD_EVENT_TAKE || baseRows.length >= DASHBOARD_WINDOW_SCAN);
    const sortedRows = rows
      .slice(0, DASHBOARD_EVENT_TAKE)
      .sort((a, b) => b.startAt - a.startAt);

    const perEventBlocks = await Promise.all(
      sortedRows.map((row) =>
        ctx.db
          .query("eventScheduleBlocks")
          .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", row._id))
          .take(DASHBOARD_BLOCK_TAKE),
      ),
    );
    const perEventShifts = await Promise.all(
      sortedRows.map((row) =>
        ctx.db
          .query("eventCrewShifts")
          .withIndex("by_eventId", (q) => q.eq("eventId", row._id))
          .take(DASHBOARD_SHIFT_TAKE),
      ),
    );
    const perEventPullList = await Promise.all(
      sortedRows.map((row) =>
        ctx.db
          .query("eventPullListItems")
          .withIndex("by_eventId", (q) => q.eq("eventId", row._id))
          .take(DASHBOARD_PULL_LIST_TAKE),
      ),
    );

    const seriesIds = Array.from(
      new Set(sortedRows.map((row) => row.seriesId).filter((id): id is NonNullable<typeof id> => Boolean(id))),
    );
    const seriesById = new Map<
      string,
      {
        title: string;
        occurrenceCount?: number;
        totalOccurrences: number;
        /** 1-based list position by event id; only when skipped weeks leave index gaps. */
        positionById?: Map<string, number>;
      }
    >();
    await Promise.all(
      seriesIds.map(async (seriesId) => {
        const series = await ctx.db.get(seriesId);
        if (!series) return;
        // Prefer denormalized occurrenceCount — avoid scanning siblings when set.
        let totalOccurrences = series.occurrenceCount;
        let positionById: Map<string, number> | undefined;
        // Academic skips leave gaps in occurrenceIndex, so number by list position.
        if (totalOccurrences === undefined || series.academicSkipMode !== undefined) {
          const occurrences = await listSeriesOccurrencesForPositions(ctx, seriesId);
          totalOccurrences ??= occurrences.length;
          if (series.academicSkipMode !== undefined) {
            positionById = new Map(occurrences.map((occurrence, index) => [occurrence._id, index + 1]));
          }
        }
        seriesById.set(seriesId, {
          title: series.title,
          occurrenceCount: series.occurrenceCount,
          totalOccurrences,
          positionById,
        });
      }),
    );

    const allUserIds = Array.from(
      new Set(
        perEventShifts
          .flat()
          .map((shift) => shift.userId?.trim())
          .filter((userId): userId is string => Boolean(userId)),
      ),
    );

    // Fetch every referenced crew member in a single batched call via the
    // shared _id-first helper (avoids unindexed `field: "id"` scans).
    const userByKey = await findAuthUsersByIds(ctx, allUserIds);
    const imageByUserId = await buildUserProfileImageByUserId(ctx, allUserIds, userByKey);

    const venueKindById = new Map<Id<"venues">, Doc<"venues">["kind"]>();
    const venueIds = new Set<Id<"venues">>();
    for (const row of sortedRows) if (row.venueId) venueIds.add(row.venueId);
    await Promise.all(
      [...venueIds].map(async (venueId) => {
        const venue = await ctx.db.get(venueId);
        if (venue) venueKindById.set(venueId, venue.kind);
      }),
    );

    const events = sortedRows.map((row, index) => {
      const blocks = perEventBlocks[index] ?? [];
      const shifts = perEventShifts[index] ?? [];
      const pullListItems = perEventPullList[index] ?? [];
      const eventUserIds = Array.from(
        new Set(
          shifts
            .map((shift) => shift.userId?.trim())
            .filter((userId): userId is string => Boolean(userId)),
        ),
      );
      const assignedCrew = eventUserIds.map((userId) => {
        const user = userByKey.get(userId);
        return {
          userId,
          name: user?.name ?? user?.email ?? userId,
          email: user?.email ?? "",
          image: imageByUserId.get(userId) ?? user?.image ?? undefined,
        };
      });
      const setupBlock = blocks.find((block) => block.blockType === "setup");
      const showBlock = blocks.find((block) => block.blockType === "show");
      const strikeBlock = blocks.find((block) => block.blockType === "strike");
      const blockSummaries = blocks
        .sort((a, b) => a.startsAt - b.startsAt)
        .map((block) => ({
          blockType: block.blockType,
          label: block.label,
          startsAt: block.startsAt,
          endsAt: block.endsAt,
        }));
      const seriesInfo = row.seriesId ? seriesById.get(row.seriesId) : undefined;
      const occurrenceNumber =
        seriesInfo?.positionById?.get(row._id) ??
        (row.occurrenceIndex !== undefined ? row.occurrenceIndex + 1 : undefined);
      return {
        ...row,
        venueKind: row.venueId ? venueKindById.get(row.venueId) : undefined,
        seriesTitle: seriesInfo?.title,
        occurrenceLabel:
          seriesInfo && occurrenceNumber !== undefined
            ? `${occurrenceNumber} of ${seriesInfo.totalOccurrences}`
            : undefined,
        assignedCrewCount: eventUserIds.length,
        assignedCrew,
        pullListSummary: summarizePullList(pullListItems),
        scheduleSummary: {
          setupAt: setupBlock?.startsAt,
          showAt: showBlock?.startsAt ?? row.startAt,
          strikeAt: strikeBlock?.startsAt,
          blocks: blockSummaries,
        },
      };
    });
    return { events, truncated };
  },
});

export const get = query({
  args: {
    id: v.id("events"),
    /** `schedule` skips pull-list/artifact enrichment used only by other tabs. */
    detail: v.optional(v.union(v.literal("full"), v.literal("schedule"))),
  },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.id);
    if (!event) return null;
    const detail = args.detail ?? "full";
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.id))
      .take(500);
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.id))
      .take(500);
    const canEdit = await canEditEventForUser(ctx, user, event);

    const linkedInvoices = await loadLinkedInvoiceSummaries(ctx, event);
    const venueKind = event.venueId ? (await ctx.db.get(event.venueId))?.kind : undefined;

    if (detail === "schedule") {
      return {
        venueKind,
        canEdit,
        event: { ...event, status: normalizeEventStatus(event.status) },
        linkedInvoices,
        series: null,
        blocks,
        shifts,
        artifacts: [],
        expenseReports: [],
        pullListItems: [],
      };
    }

    const artifacts = await ctx.db
      .query("eventArtifacts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.id))
      .take(500);
    const enrichedArtifacts = await Promise.all(
      artifacts.map(async (row) => ({
        ...row,
        fileUrl: row.linkUrl ? await resolveStoredR2AssetUrl(row.linkUrl) : undefined,
      })),
    );
    const expenseReports = await ctx.db
      .query("eventExpenseReports")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.id))
      .take(100);
    const pullListItems = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.id))
      .take(500);
    const sortedPullList = pullListItems.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    const enrichedPullList = await enrichPullListItems(ctx, sortedPullList);
    return {
      canEdit,
      event: { ...event, status: normalizeEventStatus(event.status) },
      linkedInvoices,
      series:
        event.seriesId !== undefined
          ? await (async () => {
              const series = await ctx.db.get(event.seriesId!);
              if (!series) return null;
              const siblings = await ctx.db
                .query("events")
                .withIndex("by_seriesId_and_occurrenceIndex", (q) => q.eq("seriesId", event.seriesId!))
                .take(200);
              // Past the first 200 days, page through for this day's position.
              const positionSiblings = siblings.some((sibling) => sibling._id === event._id)
                ? siblings
                : await listSeriesOccurrencesForPositions(ctx, event.seriesId!);
              const costSummary = computeSeriesCostSummary(series, siblings);
              const multiDay = isMultiDayGroup(series);
              return {
                _id: series._id,
                kind: multiDay ? ("multi_day" as const) : ("recurring" as const),
                title: series.title,
                status: series.status,
                intervalWeeks: series.intervalWeeks,
                totalOccurrences: multiDay
                  ? siblings.length
                  : (series.occurrenceCount ?? siblings.length),
                occurrenceIndex: event.occurrenceIndex,
                /** 0-based position among the group's days (indexes can skip weeks). */
                occurrencePosition: Math.max(
                  0,
                  positionSiblings.findIndex((sibling) => sibling._id === event._id),
                ),
                seriesDetached: event.seriesDetached ?? false,
                invoiceId: series.invoiceId,
                budgetUsd: series.budgetUsd,
                occurrenceBandsCostUsd: series.occurrenceBandsCostUsd,
                occurrenceExternalRentalsCostUsd: series.occurrenceExternalRentalsCostUsd,
                occurrenceOtherCostUsd: series.occurrenceOtherCostUsd,
                seriesBandsCostUsd: series.seriesBandsCostUsd,
                seriesExternalRentalsCostUsd: series.seriesExternalRentalsCostUsd,
                seriesOtherCostUsd: series.seriesOtherCostUsd,
                costSummary,
              };
            })()
          : null,
      blocks,
      shifts,
      artifacts: enrichedArtifacts,
      expenseReports,
      pullListItems: enrichedPullList,
      venueKind,
    };
  },
});

export const getByInvoiceId = query({
  args: { invoiceId: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const linkedEvents = await listEventsByInvoiceId(ctx, args.invoiceId);
    const event = linkedEvents[0];
    if (!event) return null;

    const eventIds = linkedEvents.map((row) => row._id);
    const blocks = (
      await Promise.all(
        eventIds.map((eventId) =>
          ctx.db
            .query("eventScheduleBlocks")
            .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
            .take(500),
        ),
      )
    ).flat();
    const shifts = (
      await Promise.all(
        eventIds.map((eventId) =>
          ctx.db
            .query("eventCrewShifts")
            .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
            .take(500),
        ),
      )
    ).flat();
    // The crew's shifts on other (live) events that overlap these days, so crew
    // lines count a person's shared time once (`crewCountableHours`).
    const otherShifts = await loadOverlappingOtherEventShifts(ctx, new Set(eventIds), shifts);
    const otherEventIds = [...new Set(otherShifts.map((shift) => shift.eventId))];
    const otherEvents = await Promise.all(otherEventIds.map((id) => ctx.db.get(id)));
    const liveOtherEventIds = new Set(
      otherEventIds.filter((_, index) => {
        const other = otherEvents[index];
        return other && normalizeEventStatus(other.status) !== "cancelled";
      }),
    );
    const otherEventShifts = otherShifts
      .filter((shift) => liveOtherEventIds.has(shift.eventId))
      .map((shift) => ({
        _id: shift._id,
        _creationTime: shift._creationTime,
        eventId: shift.eventId,
        userId: shift.userId,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        hours: shift.hours,
      }));

    return {
      _id: event._id,
      title: linkedEvents.length > 1 ? `${event.title} (+${linkedEvents.length - 1} more)` : event.title,
      status: event.status,
      startAt: event.startAt,
      endAt: linkedEvents[linkedEvents.length - 1]?.endAt ?? event.endAt,
      blocks,
      shifts,
      otherEventShifts,
      linkedEvents: linkedEvents.map((row) => ({
        _id: row._id,
        title: row.title,
        status: row.status,
        startAt: row.startAt,
        endAt: row.endAt,
        otPremium: row.otPremium === true,
      })),
      series: await resolveSeriesMetadataForInvoice(ctx, args.invoiceId),
      // How many billed days have gear on their pull list. The quote editor
      // says so while the quote bills no equipment; pull lists are never read
      // into a quote.
      daysWithPullListGear: (
        await Promise.all(
          linkedEvents
            .filter((row) => normalizeEventStatus(row.status) !== "cancelled")
            .map((row) =>
              ctx.db
                .query("eventPullListItems")
                .withIndex("by_eventId", (q) => q.eq("eventId", row._id))
                .first(),
            ),
        )
      ).filter((item) => item !== null).length,
      // Summed across all linked occurrences — used for the net-profit surface
      // on non-series invoices (series invoices use eventSeries.get's
      // projected costSummary instead, which accounts for recurring costs).
      crewCostUsd: linkedEvents.reduce((sum, row) => sum + (row.crewCostUsd ?? 0), 0),
      bandsCostUsd: linkedEvents.reduce((sum, row) => sum + (row.bandsCostUsd ?? 0), 0),
      externalRentalsCostUsd: linkedEvents.reduce((sum, row) => sum + (row.externalRentalsCostUsd ?? 0), 0),
      otherCostUsd: linkedEvents.reduce((sum, row) => sum + (row.otherCostUsd ?? 0), 0),
    };
  },
});

/** Days for the day picker: the event's group, else events sharing its invoice / request. */
export const listSiblingDays = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) return [];
    const group = event.seriesId ? await ctx.db.get(event.seriesId) : null;
    // A group's days (multi-day booking or recurring series) are its members;
    // ungrouped events fall back to the invoice/request siblings.
    const siblings = group
      ? await listGroupDays(ctx, group._id)
      : await listSiblingDayEvents(ctx, event);
    return siblings.map((row, index) => ({
      _id: row._id,
      title: row.title,
      status: row.status,
      startAt: row.startAt,
      endAt: row.endAt,
      dayNumber: index + 1,
    }));
  },
});

export const create = mutation({
  args: {
    title: v.string(),
    status: v.optional(eventStatusValue),
    visibility: v.optional(eventVisibilityValue),
    invoiceId: v.optional(v.id("invoices")),
    additionalInvoiceIds: v.optional(v.array(v.id("invoices"))),
    startAt: v.number(),
    endAt: v.number(),
    requiresShowWindow: v.optional(v.boolean()),
    venueId: v.optional(v.id("venues")),
    venueName: v.optional(v.string()),
    eventType: v.optional(eventTypeValue),
    teamsInterested: v.optional(v.array(eventTeamValue)),
    category: v.optional(v.string()),
    hostGroupId: v.optional(v.id("invoiceGroups")),
    host: v.optional(v.string()),
    additionalHostGroupIds: v.optional(v.array(v.id("invoiceGroups"))),
    expectedTurnout: v.optional(v.number()),
    budgetUsd: v.optional(v.number()),
    dayOfLeadUserId: v.optional(v.string()),
    eventManagerUserId: v.optional(v.string()),
    operationsLeadUserId: v.optional(v.string()),
    crewCostUsd: v.optional(v.number()),
    externalRentalsCostUsd: v.optional(v.number()),
    otherCostUsd: v.optional(v.number()),
    rentalFulfillmentMode: v.optional(rentalFulfillmentModeValue),
    notes: v.optional(v.string()),
    openMicEnabled: v.optional(v.boolean()),
    openMicNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    return await withReportableErrors("events.create", async () => {
    if (args.endAt <= args.startAt) {
      appError("EVENT_END_BEFORE_START", "Event end time must be after start time.");
    }
    const now = Date.now();
    const spansMultipleDays = pacificDateKey(args.startAt) !== pacificDateKey(args.endAt);
    const initialStatus = normalizeEventStatus(args.status);
    const openMicEnabled = args.openMicEnabled === true;
    if (openMicEnabled) {
      await assertNoOpenMicOverlap(ctx, null, args.startAt, args.endAt);
    }
    const venueLink = await resolveVenueLink(ctx, args.venueId);
    const invoiceSplit =
      args.additionalInvoiceIds !== undefined
        ? splitPrimaryAndAdditional(args.invoiceId, args.additionalInvoiceIds)
        : { primary: args.invoiceId, additional: [] as Id<"invoices">[] };
    const hostLink = await resolveEventPrimaryHostLink(ctx, {
      invoiceId: invoiceSplit.primary,
      hostGroupId: args.hostGroupId,
    });
    const additionalHostGroupIds = await resolveAdditionalHostGroupIds(
      ctx,
      hostLink.hostGroupId,
      args.additionalHostGroupIds,
    );
    const eventId = await ctx.db.insert("events", {
      title: args.title.trim(),
      status: initialStatus,
      visibility: args.visibility ?? DEFAULT_EVENT_VISIBILITY,
      invoiceId: invoiceSplit.primary,
      publicToken: makePublicToken(),
      startAt: args.startAt,
      endAt: args.endAt,
      timezone: EVENT_TIMEZONE,
      spansMultipleDays,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: args.requiresShowWindow ?? true,
      venueId: venueLink.venueId,
      venueName: venueLink.venueName,
      eventType: args.eventType,
      teamsInterested: args.teamsInterested && args.teamsInterested.length > 0 ? args.teamsInterested : undefined,
      category: trimOptional(args.category),
      hostGroupId: hostLink.hostGroupId,
      host: hostLink.host,
      additionalHostGroupIds,
      expectedTurnout: args.expectedTurnout,
      budgetUsd: args.budgetUsd,
      dayOfLeadUserId: trimOptional(args.dayOfLeadUserId),
      eventManagerUserId: trimOptional(args.eventManagerUserId),
      operationsLeadUserId: trimOptional(args.operationsLeadUserId),
      crewCostUsd: args.crewCostUsd,
      externalRentalsCostUsd: args.externalRentalsCostUsd,
      otherCostUsd: args.otherCostUsd,
      rentalFulfillmentMode: resolveRentalFulfillmentMode(args.eventType, args.rentalFulfillmentMode),
      notes: trimOptional(args.notes),
      openMicEnabled,
      openMicStatus: openMicEnabled ? "scheduled" : undefined,
      openMicNotes: trimOptional(args.openMicNotes),
      createdAt: now,
      updatedAt: now,
    });
    if (invoiceSplit.primary) {
      await syncEventStatusForLinkedInvoice(ctx, eventId, invoiceSplit.primary, initialStatus);
      // Another day on a booking's invoice: it joins (or forms) the booking's group.
      await syncMultiDayGroupForInvoice(ctx, invoiceSplit.primary, now);
    }
    if (args.additionalInvoiceIds !== undefined) {
      await replaceAdditionalInvoiceLinks(ctx, eventId, invoiceSplit.additional);
    }
    return eventId;
    });
  },
});

/**
 * Update args that only describe this day and never detach it from its series.
 * Notes aside, none of these are restored by a reset to the template.
 */
const PER_DAY_UPDATE_KEYS = new Set<string>([
  "id",
  "editScope",
  "status",
  "visibility",
  "additionalInvoiceIds",
  "joinBooking",
  "actualTurnout",
  "crewCostUsd",
  "otPremium",
  "needsCart",
  "crewCostBufferPercent",
  "notes",
  "openMicEnabled",
  "openMicNotes",
]);

export const update = mutation({
  args: {
    id: v.id("events"),
    editScope: v.optional(seriesEditScopeValue),
    title: v.optional(v.string()),
    status: v.optional(eventStatusValue),
    visibility: v.optional(eventVisibilityValue),
    invoiceId: v.optional(v.union(v.id("invoices"), v.null())),
    additionalInvoiceIds: v.optional(v.array(v.id("invoices"))),
    /** The user chose to bill this event as a day of the booking its new primary invoice already bills. */
    joinBooking: v.optional(v.boolean()),
    startAt: v.optional(v.number()),
    endAt: v.optional(v.number()),
    requiresShowWindow: v.optional(v.boolean()),
    venueId: v.optional(v.union(v.id("venues"), v.null())),
    venueName: v.optional(v.string()),
    eventType: v.optional(eventTypeValue),
    teamsInterested: v.optional(v.array(eventTeamValue)),
    category: v.optional(v.string()),
    hostGroupId: v.optional(v.union(v.id("invoiceGroups"), v.null())),
    host: v.optional(v.string()),
    additionalHostGroupIds: v.optional(v.union(v.array(v.id("invoiceGroups")), v.null())),
    expectedTurnout: v.optional(v.number()),
    actualTurnout: v.optional(v.number()),
    budgetUsd: v.optional(v.number()),
    dayOfLeadUserId: v.optional(v.union(v.string(), v.null())),
    eventManagerUserId: v.optional(v.union(v.string(), v.null())),
    operationsLeadUserId: v.optional(v.union(v.string(), v.null())),
    crewCostUsd: v.optional(v.number()),
    externalRentalsCostUsd: v.optional(v.number()),
    otherCostUsd: v.optional(v.number()),
    rentalFulfillmentMode: v.optional(rentalFulfillmentModeValue),
    otPremium: v.optional(v.boolean()),
    /** Cart event: setup and strike each need someone cart eligible. */
    needsCart: v.optional(v.boolean()),
    crewCostBufferPercent: v.optional(v.number()),
    notes: v.optional(v.string()),
    openMicEnabled: v.optional(v.boolean()),
    openMicNotes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    await requireEventEditAccess(ctx, args.id);
    return await withReportableErrors("events.update", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("EVENT_NOT_FOUND", "Event not found.");
    if (isHashEvent(existing)) await requireHashEventEdit(ctx, existing, args);
    const startAt = args.startAt ?? existing.startAt;
    const endAt = args.endAt ?? existing.endAt;
    if (endAt <= startAt) appError("EVENT_END_BEFORE_START", "Event end time must be after start time.");
    const spansMultipleDays = pacificDateKey(startAt) !== pacificDateKey(endAt);
    const nextEventType = args.eventType ?? existing.eventType;
    const nextRentalFulfillmentMode =
      args.rentalFulfillmentMode !== undefined
        ? resolveRentalFulfillmentMode(nextEventType, args.rentalFulfillmentMode)
        : resolveRentalFulfillmentMode(nextEventType, existing.rentalFulfillmentMode);
    let nextInvoiceId = args.invoiceId === undefined ? existing.invoiceId : (args.invoiceId ?? undefined);
    let nextAdditionalInvoiceIds: Id<"invoices">[] | undefined;
    if (args.additionalInvoiceIds !== undefined && args.invoiceId === null) {
      // Cleared on purpose with extras kept: the event bills on those invoices
      // without being a day of any of their bookings, so none is promoted.
      nextAdditionalInvoiceIds = normalizeAdditionalInvoiceIds(args.additionalInvoiceIds, undefined);
    } else if (args.additionalInvoiceIds !== undefined) {
      const split = splitPrimaryAndAdditional(nextInvoiceId, args.additionalInvoiceIds);
      nextInvoiceId = split.primary;
      nextAdditionalInvoiceIds = split.additional;
    } else if (args.invoiceId === null) {
      // A clear with no replacement list still needs one primary when extras exist.
      const split = splitPrimaryAndAdditional(undefined, await listAdditionalInvoiceIds(ctx, args.id));
      nextInvoiceId = split.primary;
      nextAdditionalInvoiceIds = split.additional;
    }
    // Taking an invoice that already bills other events makes this a day of
    // their booking. That is the user's call (the Billing tab asks), so a save
    // that doesn't carry it is refused rather than grouping the events unasked.
    if (nextInvoiceId && nextInvoiceId !== existing.invoiceId && args.joinBooking !== true) {
      const billed = await listEventsByInvoiceId(ctx, nextInvoiceId);
      const formsBooking = billed.some(
        (other) =>
          other._id !== args.id && !(existing.seriesId && other.seriesId === existing.seriesId),
      );
      if (formsBooking) {
        appError(
          "EVENT_INVOICE_BILLS_ANOTHER_EVENT",
          "This invoice already bills another event. Reload the page, then choose whether to bill them as days of one booking or keep this event separate.",
        );
      }
    }
    const nextStatus = normalizeEventStatus(args.status ?? existing.status);
    const prevStatus = normalizeEventStatus(existing.status);
    const now = Date.now();
    const nextOpenMicEnabled =
      args.openMicEnabled !== undefined ? args.openMicEnabled === true : existing.openMicEnabled === true;
    // Enforce the runner overlap rule whenever Open Mic ends up enabled and
    // either the add-on is being toggled on or the event is being moved while
    // enabled. Use the post-patch start/end so a move can't dodge the check.
    if (
      nextOpenMicEnabled &&
      (args.openMicEnabled === true || args.startAt !== undefined || args.endAt !== undefined)
    ) {
      await assertNoOpenMicOverlap(ctx, args.id, startAt, endAt);
    }
    // When Open Mic is first toggled on and the runner status has never been
    // set, seed it to "scheduled" so the public sign-up window opens
    // immediately. Toggling off leaves the runner status untouched (queries
    // gate on openMicEnabled), so re-enabling restores the previous state.
    const nextOpenMicStatus =
      nextOpenMicEnabled && !existing.openMicStatus
        ? ("scheduled" as const)
        : existing.openMicStatus;
    const venueLink =
      args.venueId !== undefined
        ? await resolveVenueLink(ctx, args.venueId)
        : { venueId: existing.venueId, venueName: existing.venueName, venueAddress: undefined };
    const hostLink = await resolveEventPrimaryHostLink(ctx, {
      // null means the primary was cleared. undefined would fall back to the old invoice.
      invoiceId: nextInvoiceId ?? (args.invoiceId === null ? null : undefined),
      hostGroupId: args.hostGroupId,
      existingInvoiceId: existing.invoiceId,
      existingHostGroupId: existing.hostGroupId,
      existingHost: existing.host,
    });
    const additionalHostGroupIds =
      args.additionalHostGroupIds !== undefined
        ? await resolveAdditionalHostGroupIds(
            ctx,
            hostLink.hostGroupId,
            args.additionalHostGroupIds ?? [],
          )
        : await resolveAdditionalHostGroupIds(
            ctx,
            hostLink.hostGroupId,
            existing.additionalHostGroupIds,
          );
    const patch = {
      title: args.title?.trim() ?? existing.title,
      status: nextStatus,
      visibility: args.visibility ?? existing.visibility,
      invoiceId: nextInvoiceId,
      startAt,
      endAt,
      timezone: EVENT_TIMEZONE,
      spansMultipleDays,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: args.requiresShowWindow ?? existing.requiresShowWindow,
      venueId: venueLink.venueId,
      venueName: venueLink.venueName,
      eventType: args.eventType ?? existing.eventType,
      teamsInterested: args.teamsInterested ?? existing.teamsInterested,
      category: args.category?.trim() ?? existing.category,
      hostGroupId: hostLink.hostGroupId,
      host: hostLink.host,
      additionalHostGroupIds,
      expectedTurnout: args.expectedTurnout ?? existing.expectedTurnout,
      actualTurnout: args.actualTurnout ?? existing.actualTurnout,
      budgetUsd: args.budgetUsd ?? existing.budgetUsd,
      dayOfLeadUserId: args.dayOfLeadUserId?.trim() ?? existing.dayOfLeadUserId,
      eventManagerUserId: args.eventManagerUserId?.trim() ?? existing.eventManagerUserId,
      operationsLeadUserId: args.operationsLeadUserId?.trim() ?? existing.operationsLeadUserId,
      crewCostUsd: args.crewCostUsd ?? existing.crewCostUsd,
      externalRentalsCostUsd: args.externalRentalsCostUsd ?? existing.externalRentalsCostUsd,
      otherCostUsd: args.otherCostUsd ?? existing.otherCostUsd,
      rentalFulfillmentMode: nextRentalFulfillmentMode,
      otPremium: args.otPremium ?? existing.otPremium,
      needsCart: args.needsCart ?? existing.needsCart,
      crewCostBufferPercent: args.crewCostBufferPercent ?? existing.crewCostBufferPercent,
      notes: args.notes?.trim() ?? existing.notes,
      openMicEnabled: nextOpenMicEnabled,
      // When Open Mic is enabled and there's no runner status yet, seed
      // "scheduled". When disabled, preserve the previous status so a
      // later re-enable restores the runner's operational state.
      openMicStatus: nextOpenMicEnabled
        ? (nextOpenMicStatus ?? existing.openMicStatus)
        : existing.openMicStatus,
      openMicNotes: args.openMicNotes !== undefined ? trimOptional(args.openMicNotes) : existing.openMicNotes,
      updatedAt: now,
    };

    const scope = (args.editScope ?? "this") as SeriesEditScope;
    const hasSeries = Boolean(existing.seriesId);

    let affectedOccurrences: SeriesOverviewAffectedOccurrence[] = [{ id: args.id, prevStatus: existing.status, invoiceId: nextInvoiceId }];

    // An explicit clear must drop the field outright: `patch` ignores
    // `undefined`, and a retained value would propagate to occurrences.
    const clearDayOfLead = args.dayOfLeadUserId === null || args.dayOfLeadUserId === "";
    const clearManager = args.eventManagerUserId === null || args.eventManagerUserId === "";
    const clearOperationsLead =
      args.operationsLeadUserId === null || args.operationsLeadUserId === "";

    const group = existing.seriesId ? await ctx.db.get(existing.seriesId) : null;
    const multiDayGroup = group !== null && isMultiDayGroup(group);

    const propagateToOtherDays = hasSeries && existing.seriesId && scope !== "this" && multiDayGroup;
    if (propagateToOtherDays && existing.seriesId) {
      // A multi-day booking's days keep their own title, times and costs: this
      // day takes the whole edit now; its shared fields reach the other days
      // below, once explicit clears have landed on it.
      await ctx.db.patch(args.id, patch);
      if (args.invoiceId !== undefined) {
        if (scope === "all" && group) {
          if (!nextInvoiceId) {
            // No invoice, no booking: the days become plain events.
            await dissolveMultiDayGroupsForInvoice(ctx, existing.invoiceId ?? group.invoiceId!);
          } else if (!(await findMultiDayGroupForInvoice(ctx, nextInvoiceId))) {
            // The whole booking moves: the group (and its templates) moves with
            // it. Onto an invoice that already has a booking, the sync merges
            // these days into that one instead.
            await ctx.db.patch(existing.seriesId, { invoiceId: nextInvoiceId, updatedAt: now });
          }
        }
        await propagateInvoiceIdToSeriesOccurrences(
          ctx,
          existing.seriesId,
          nextInvoiceId,
          existing.occurrenceIndex ?? 0,
          scope,
          now,
        );
      }
    } else if (hasSeries && existing.seriesId && scope !== "this") {
      const series = group;
      if (!series) appError("EVENT_SERIES_NOT_FOUND", "Linked event series not found.");
      const referenceIndex = existing.occurrenceIndex ?? 0;
      const nextAnchorStartAt =
        referenceIndex === 0 && args.startAt !== undefined ? args.startAt : series.anchorStartAt;
      const nextAnchorEndAt =
        referenceIndex === 0 && args.endAt !== undefined
          ? args.endAt
          : args.startAt !== undefined && args.endAt !== undefined && referenceIndex === 0
            ? args.endAt
            : series.anchorEndAt;

      await ctx.db.patch(existing.seriesId, {
        title: patch.title,
        anchorStartAt: nextAnchorStartAt,
        anchorEndAt: nextAnchorEndAt,
        requiresShowWindow: patch.requiresShowWindow,
        venueId: patch.venueId,
        venueName: patch.venueName,
        eventType: patch.eventType,
        teamsInterested: patch.teamsInterested,
        category: patch.category,
        hostGroupId: patch.hostGroupId,
        host: patch.host,
        additionalHostGroupIds: patch.additionalHostGroupIds,
        expectedTurnout: patch.expectedTurnout,
        budgetUsd: patch.budgetUsd,
        occurrenceExternalRentalsCostUsd:
          args.externalRentalsCostUsd !== undefined
            ? args.externalRentalsCostUsd
            : series.occurrenceExternalRentalsCostUsd,
        occurrenceOtherCostUsd:
          args.otherCostUsd !== undefined ? args.otherCostUsd : series.occurrenceOtherCostUsd,
        dayOfLeadUserId: patch.dayOfLeadUserId,
        eventManagerUserId: patch.eventManagerUserId,
        operationsLeadUserId: patch.operationsLeadUserId,
        rentalFulfillmentMode: patch.rentalFulfillmentMode,
        notes: patch.notes,
        ...(args.invoiceId !== undefined ? { invoiceId: nextInvoiceId } : {}),
        updatedAt: now,
      });
      if (clearDayOfLead || clearManager || clearOperationsLead) {
        const cleared = await ctx.db.get(existing.seriesId);
        if (cleared) {
          const next = { ...cleared };
          if (clearDayOfLead) delete next.dayOfLeadUserId;
          if (clearManager) delete next.eventManagerUserId;
          if (clearOperationsLead) delete next.operationsLeadUserId;
          await ctx.db.replace(existing.seriesId, next);
        }
      }
      const updatedSeries = await ctx.db.get(existing.seriesId);
      if (!updatedSeries) appError("EVENT_SERIES_NOT_FOUND", "Linked event series not found.");
      const overrides: SeriesOverviewOverride = {
        status: nextStatus,
        visibility: patch.visibility,
      };
      if (patch.otPremium !== undefined) overrides.otPremium = patch.otPremium;
      if (args.needsCart !== undefined) overrides.needsCart = args.needsCart;
      if (patch.crewCostBufferPercent !== undefined) {
        overrides.crewCostBufferPercent = patch.crewCostBufferPercent;
      }
      const propagated = await propagateOverviewToSeriesOccurrences(
        ctx,
        updatedSeries,
        referenceIndex,
        scope,
        now,
        overrides,
      );
      const propagatedIds = new Set(propagated.map((o) => o.id));
      if (!propagatedIds.has(args.id)) {
        await ctx.db.patch(args.id, { ...overrides, updatedAt: now });
      }
      affectedOccurrences = [...affectedOccurrences, ...propagated];
      if (args.invoiceId !== undefined) {
        await propagateInvoiceIdToSeriesOccurrences(
          ctx,
          existing.seriesId,
          nextInvoiceId,
          referenceIndex,
          scope,
          now,
        );
      }
      // Open Mic is a per-occurrence add-on, not part of the series template.
      // Apply it directly to the reference occurrence so the admin's toggle
      // isn't silently dropped when saving with a non-"this" series scope.
      if (args.openMicEnabled !== undefined || args.openMicNotes !== undefined) {
        await ctx.db.patch(args.id, {
          openMicEnabled: patch.openMicEnabled,
          openMicStatus: patch.openMicStatus,
          openMicNotes: patch.openMicNotes,
          updatedAt: now,
        });
      }
    } else {
      // Editing only per-day fields isn't an override of the template.
      const editsTemplateFields = Object.entries(args).some(
        ([key, value]) =>
          value !== undefined && !PER_DAY_UPDATE_KEYS.has(key),
      );
      await ctx.db.patch(args.id, {
        ...patch,
        // Editing one day of a multi-day booking is normal, not an override.
        seriesDetached:
          hasSeries && scope === "this" && !multiDayGroup && editsTemplateFields
            ? true
            : existing.seriesDetached,
      });
    }

    if (clearDayOfLead || clearManager || clearOperationsLead) {
      const updated = await ctx.db.get(args.id);
      if (updated) {
        const next = { ...updated };
        if (clearDayOfLead) delete next.dayOfLeadUserId;
        if (clearManager) delete next.eventManagerUserId;
        if (clearOperationsLead) delete next.operationsLeadUserId;
        await ctx.db.replace(args.id, next);
      }
    }

    if (propagateToOtherDays && existing.seriesId) {
      const editedDay = await ctx.db.get(args.id);
      if (editedDay) {
        // Only what this edit set: re-saving a venue must not reset every
        // other day's status or visibility.
        const overrides: SeriesOverviewOverride = {};
        if (args.status !== undefined) overrides.status = nextStatus;
        if (args.visibility !== undefined) overrides.visibility = patch.visibility;
        if (args.needsCart !== undefined) overrides.needsCart = args.needsCart;
        const propagated = await propagateSharedDayFields(
          ctx,
          existing.seriesId,
          editedDay,
          scope,
          now,
          overrides,
          editedSharedDayFields(args),
        );
        affectedOccurrences = [...affectedOccurrences, ...propagated];
      }
    }

    // Additional invoices stay on this occurrence. The primary still propagates
    // with the series scope above.
    if (nextAdditionalInvoiceIds !== undefined) {
      await replaceAdditionalInvoiceLinks(ctx, args.id, nextAdditionalInvoiceIds);
    } else if (args.invoiceId !== undefined && nextInvoiceId) {
      await detachInvoiceFromAdditionalLinks(ctx, args.id, nextInvoiceId);
    }

    // Moving a day between invoices (or its date) reshapes the bookings' groups.
    // Cancelled days don't count toward a booking, so status reshapes it too.
    if (args.invoiceId !== undefined || args.startAt !== undefined || prevStatus !== nextStatus) {
      await syncMultiDayGroupsForInvoices(ctx, [existing.invoiceId, nextInvoiceId], now);
    }
    if (
      existing.invoiceId &&
      existing.invoiceId !== nextInvoiceId &&
      !(await invoiceHasPrimaryEvent(ctx, existing.invoiceId))
    ) {
      await markUnsourcedCrewLinesAsSchedule(ctx, existing.invoiceId, now);
    }

    if (prevStatus !== nextStatus) {
      await recordEventStatusTransition(ctx, args.id, prevStatus, nextStatus, {
        actorUserId: getUserId(user),
        at: now,
      });
    }

    const seen = new Set<Id<"events">>();
    for (const occ of affectedOccurrences) {
      if (seen.has(occ.id)) continue;
      seen.add(occ.id);
      // Days a multi-day edit only touched keep their own status.
      const occStatus = occ.nextStatus ?? nextStatus;
      if (occ.invoiceId) {
        await syncEventStatusForLinkedInvoice(ctx, occ.id, occ.invoiceId, occStatus);
      }

      if (occStatus === "cancelled" && normalizeEventStatus(occ.prevStatus) !== "cancelled") {
        await scheduleEventCancelledEmails(ctx, occ.id, now);
      }
      if (occStatus === "ready" && normalizeEventStatus(occ.prevStatus) !== "ready") {
        await scheduleGolfCartEventReadyEmails(ctx, occ.id, now);
      }
      await syncCrewCostAfterStatusChange(ctx, occ.id, occ.prevStatus, occStatus, now);
    }
    });
  },
});

export const setStatus = mutation({
  args: {
    id: v.id("events"),
    status: eventStatusValue,
    cancelReasonCode: v.optional(eventCancelReasonCodeValue),
    cancelReasonNote: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    await requireEventEditAccess(ctx, args.id);
    return await withReportableErrors("events.setStatus", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("EVENT_NOT_FOUND", "Event not found.");
    if (isHashEvent(existing)) requireHashStatusUnchanged(existing, args.status);
    const wasCancelled = normalizeEventStatus(existing.status) === "cancelled";
    const prevStatus = normalizeEventStatus(existing.status);
    const nextStatus = normalizeEventStatus(args.status);
    const now = Date.now();
    const patch: {
      status: typeof nextStatus;
      updatedAt: number;
      cancelReasonCode?: typeof args.cancelReasonCode;
      cancelReasonNote?: string;
    } = {
      status: nextStatus,
      updatedAt: now,
    };
    if (nextStatus === "cancelled" && !wasCancelled) {
      patch.cancelReasonCode = args.cancelReasonCode;
      patch.cancelReasonNote = args.cancelReasonNote?.trim() || undefined;
    }
    await ctx.db.patch(args.id, patch);
    if (prevStatus !== nextStatus) {
      await recordEventStatusTransition(ctx, args.id, prevStatus, nextStatus, {
        actorUserId: getUserId(user),
        at: now,
        reasonCode: args.cancelReasonCode,
        reasonNote: args.cancelReasonNote?.trim() || undefined,
      });
    }
    if (nextStatus === "cancelled" && !wasCancelled) {
      await scheduleEventCancelledEmails(ctx, args.id, now);
    }
    if (nextStatus === "ready" && prevStatus !== "ready") {
      await scheduleGolfCartEventReadyEmails(ctx, args.id, now);
    }
    await syncCrewCostAfterStatusChange(ctx, args.id, prevStatus, nextStatus, now);
    // Cancelled days don't count toward a multi-day booking.
    if (prevStatus !== nextStatus && existing.invoiceId) {
      await syncMultiDayGroupForInvoice(ctx, existing.invoiceId, now);
    }
    });
  },
});

/**
 * Assign or clear the operations lead from the Open positions board. Any Arbor
 * internal member may set it — the same gate as the position edits on that
 * board — so whoever fills lineups can flag who owns each event.
 */
export const setOperationsLead = mutation({
  args: {
    id: v.id("events"),
    operationsLeadUserId: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("events.setOperationsLead", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("EVENT_NOT_FOUND", "Event not found.");
    // `patch` ignores undefined, so `replace` is required to clear the field.
    const next = { ...existing, updatedAt: Date.now() };
    const lead = args.operationsLeadUserId?.trim();
    if (lead) next.operationsLeadUserId = lead;
    else delete next.operationsLeadUserId;
    await ctx.db.replace(args.id, next);
    return null;
    });
  },
});

export const deleteEvent = mutation({
  args: { id: v.id("events") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("events.deleteEvent", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("EVENT_NOT_FOUND", "Event not found.");
    if (normalizeEventStatus(existing.status) !== "cancelled") {
      appError("EVENT_DELETE_REQUIRES_CANCELLED", "Only cancelled events can be deleted.");
    }
    await deleteEventRecord(ctx, args.id);
    });
  },
});

export const duplicate = mutation({
  args: { id: v.id("events") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    await requireEventEditAccess(ctx, args.id);
    return await withReportableErrors("events.duplicate", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("EVENT_NOT_FOUND", "Event not found.");
    if (isHashEvent(existing)) appError("HASH_NO_DUPLICATE", "Add another hash from Hashing.");
    const now = Date.now();
    const newId = await ctx.db.insert("events", {
      title: `${existing.title} (Copy)`,
      status: "tentative",
      visibility: existing.visibility,
      invoiceId: existing.invoiceId,
      publicToken: makePublicToken(),
      startAt: existing.startAt,
      endAt: existing.endAt,
      timezone: EVENT_TIMEZONE,
      spansMultipleDays: existing.spansMultipleDays,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: existing.requiresShowWindow,
      venueId: existing.venueId,
      venueName: existing.venueName,
      eventType: existing.eventType,
      teamsInterested: existing.teamsInterested,
      category: existing.category,
      hostGroupId: existing.hostGroupId,
      host: existing.host,
      expectedTurnout: existing.expectedTurnout,
      budgetUsd: existing.budgetUsd,
      dayOfLeadUserId: existing.dayOfLeadUserId,
      eventManagerUserId: existing.eventManagerUserId,
      operationsLeadUserId: existing.operationsLeadUserId,
      crewCostUsd: existing.crewCostUsd,
      externalRentalsCostUsd: existing.externalRentalsCostUsd,
      otherCostUsd: existing.otherCostUsd,
      rentalFulfillmentMode: existing.rentalFulfillmentMode,
      // Same venue, same way of moving gear.
      needsCart: existing.needsCart,
      notes: existing.notes,
      emailSummaryBlocks: existing.emailSummaryBlocks,
      openMicEnabled: existing.openMicEnabled,
      openMicStatus: existing.openMicEnabled ? "scheduled" : undefined,
      openMicNotes: existing.openMicNotes,
      createdAt: now,
      updatedAt: now,
    });
    const pullListItems = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.id))
      .take(500);
    for (const item of pullListItems) {
      await ctx.db.insert("eventPullListItems", {
        eventId: newId,
        lineKind: item.lineKind ?? (item.packageId ? "package" : "type"),
        typeId: item.typeId,
        packageId: item.packageId,
        label: item.label,
        quantityRequired: item.quantityRequired,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source: item.source,
        sourcePackageId: item.sourcePackageId,
        sourceInvoiceLineKey: item.sourceInvoiceLineKey,
        excludedTypeIds: item.excludedTypeIds,
        sortOrder: item.sortOrder,
        notes: item.notes,
        createdAt: now,
        updatedAt: now,
      });
    }
    const additionalInvoiceIds = (await listAdditionalInvoiceIds(ctx, args.id)).filter(
      (invoiceId) => invoiceId !== existing.invoiceId,
    );
    if (additionalInvoiceIds.length > 0) {
      await replaceAdditionalInvoiceLinks(ctx, newId, additionalInvoiceIds);
    }
    await syncEventStatusForLinkedInvoice(ctx, newId, existing.invoiceId, "tentative");
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.id))
      .take(500);
    for (const block of blocks) {
      // Acts are not duplicated, so neither are their soundcheck/set blocks.
      if (isActBlock(block)) continue;
      await ctx.db.insert("eventScheduleBlocks", {
        eventId: newId,
        blockType: block.blockType,
        label: block.label,
        dayIndex: block.dayIndex,
        startsAt: block.startsAt,
        endsAt: block.endsAt,
        notes: block.notes,
        createdAt: now,
        updatedAt: now,
      });
    }
    if (existing.invoiceId) {
      await syncMultiDayGroupForInvoice(ctx, existing.invoiceId, now);
    }
    return newId;
    });
  },
});
