import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import schema from "./schema";
import { getUserId, requireArborInternalContext, requireAuth } from "./lib/auth";
import { appError, withReportableErrors } from "./lib/errors";
import { requireEventEditAccess } from "./lib/eventAccess";
import {
  calculateCrewCost,
  crewCostNeighborEventIds,
  repriceCrewCostEvents,
  syncEventCrewCostUsd,
} from "./lib/crewCost";
import {
  loadInvoiceCrewRateSettings,
  resolveOpenSlotHourlyRateUsd,
} from "./lib/crewCompensation";
import { getUserOtForecast } from "./lib/otForecast";
import { scheduleCrewScheduledEmails } from "./email/triggers";
import { bumpInviteSequence } from "./email/inviteSequence";
import { isSectionBlockType } from "./lib/scheduleBlockTypes";
import { isShiftFilled, isTraineeShift } from "./lib/crewShiftKinds";
import { normalizeEventStatus } from "./lib/eventStatus";
import { loadNightRows } from "./lib/crewNightAnswers";
import { nightKeyForEvent } from "./lib/crewNights";
import { isHashEvent, requireHashCrewEdit } from "./lib/hashEvent";
import { loadMyEventShift, myEventShiftValue } from "./lib/myEventShift";

function hoursBetween(start: number, end: number) {
  return Number(((end - start) / 3_600_000).toFixed(2));
}

const computedCrewCostValue = v.object({
  totalCostUsd: v.number(),
  bufferedTotalCostUsd: v.number(),
  bufferPercent: v.number(),
  totalRegularHours: v.number(),
  totalOvertimeHours: v.number(),
  regularMultiplier: v.number(),
  overtimeMultiplier: v.number(),
  otPremium: v.boolean(),
  byUser: v.array(
    v.object({
      userId: v.string(),
      name: v.string(),
      rateUsd: v.number(),
      regularHours: v.number(),
      overtimeHours: v.number(),
      costUsd: v.number(),
    }),
  ),
  byScheduleBlock: v.array(
    v.object({
      scheduleBlockId: v.optional(v.id("eventScheduleBlocks")),
      blockLabel: v.string(),
      blockType: v.optional(v.string()),
      startsAt: v.number(),
      regularHours: v.number(),
      overtimeHours: v.number(),
      subtotalUsd: v.number(),
      rows: v.array(
        v.object({
          shiftId: v.id("eventCrewShifts"),
          userId: v.optional(v.string()),
          name: v.string(),
          role: v.string(),
          startsAt: v.number(),
          endsAt: v.number(),
          /** Billed hours: the shift's hours less time an earlier shift already counts. */
          totalHours: v.number(),
          coveredHours: v.number(),
          regularHours: v.number(),
          overtimeHours: v.number(),
          baseRateUsd: v.number(),
          regularRateUsd: v.number(),
          overtimeMultiplier: v.number(),
          overtimeRateUsd: v.number(),
          subtotalUsd: v.number(),
          missingRate: v.boolean(),
        }),
      ),
    }),
  ),
  missingRateUsers: v.array(v.string()),
  missingRateOpenSlotCount: v.number(),
});

export const listByEvent = query({
  args: { eventId: v.id("events") },
  returns: v.array(schema.doc("eventCrewShifts")),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(500);
  },
});

/** The viewer's own shift on one event, for the crew "Your shift" card. `null` when they have none. */
export const getMyShiftForEvent = query({
  args: { eventId: v.id("events") },
  returns: v.union(v.null(), myEventShiftValue),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) return null;
    return await loadMyEventShift(ctx, event, getUserId(user));
  },
});

export const getComputedCrewCost = query({
  args: { eventId: v.id("events") },
  returns: computedCrewCostValue,
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await calculateCrewCost(ctx, args.eventId);
  },
});

export const upsertShifts = mutation({
  args: {
    eventId: v.id("events"),
    shifts: v.array(
      v.object({
        id: v.optional(v.id("eventCrewShifts")),
        scheduleBlockId: v.optional(v.id("eventScheduleBlocks")),
        expenseReportId: v.optional(v.id("eventExpenseReports")),
        role: v.string(),
        personName: v.optional(v.string()),
        userId: v.optional(v.string()),
        crewApplicationId: v.optional(v.id("crewApplications")),
        callTime: v.optional(v.number()),
        startsAt: v.number(),
        endsAt: v.number(),
        timesOverridden: v.optional(v.boolean()),
        estimatedHourlyRateUsd: v.optional(v.number()),
        postedToExpense: v.boolean(),
        notes: v.optional(v.string()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    await requireEventEditAccess(ctx, args.eventId);
    return await withReportableErrors("eventCrew.upsertShifts", async () => {
    const event = await ctx.db.get(args.eventId);
    const shifts =
      event && isHashEvent(event) ? await requireHashCrewEdit(ctx, args.eventId, args.shifts) : args.shifts;
    if (!shifts) return null;
    for (const shift of shifts) {
      if (shift.endsAt <= shift.startsAt) {
        appError("SHIFT_END_BEFORE_START", "Shift end must be after shift start.");
      }
      if (shift.expenseReportId) {
        const report = await ctx.db.get(shift.expenseReportId);
        if (!report || report.eventId !== args.eventId) {
          appError("SHIFT_EXPENSE_REPORT_INVALID", "Shift has invalid expense report link.");
        }
      }
      if (shift.scheduleBlockId) {
        const block = await ctx.db.get(shift.scheduleBlockId);
        if (!block || block.eventId !== args.eventId) {
          appError("SHIFT_SCHEDULE_BLOCK_INVALID", "Shift has invalid schedule block link.");
        }
      }
    }

    const existing = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const existingIds = new Set(existing.map((row) => row._id));
    const existingById = new Map(existing.map((row) => [row._id, row]));
    for (const shift of shifts) {
      if (shift.id && !existingIds.has(shift.id)) {
        appError("SHIFT_NOT_ON_EVENT", "Crew shift does not belong to this event.");
      }
    }
    const previousShifts = existing.map((row) => ({
      scheduleBlockId: row.scheduleBlockId,
      role: row.role,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      userId: row.userId,
      crewApplicationId: row.crewApplicationId,
    }));
    // Events sharing someone's time before the edit get re-priced even if they stop overlapping.
    const previousNeighborEventIds = await crewCostNeighborEventIds(ctx, args.eventId);
    const keepIds = new Set(shifts.map((s) => s.id).filter(Boolean));
    for (const row of existing) {
      if (!keepIds.has(row._id)) await ctx.db.delete(row._id);
    }

    const now = Date.now();
    const crewRateSettings = await loadInvoiceCrewRateSettings(ctx);
    for (const shift of shifts) {
      const hours = hoursBetween(shift.startsAt, shift.endsAt);
      const postedToExpense = shift.postedToExpense && !!shift.expenseReportId;
      const userId = shift.userId?.trim() || undefined;
      // Editors that don't know about trainees (e.g. the invoice crew section)
      // send the row back without its application link or call time. Keep them,
      // or the trainee turns into a billed open slot.
      const previous = shift.id ? existingById.get(shift.id) : undefined;
      const crewApplicationId =
        shift.crewApplicationId ?? (userId ? undefined : previous?.crewApplicationId);
      const callTime = shift.callTime ?? previous?.callTime;
      const isTrainee = isTraineeShift({ userId, crewApplicationId });
      const timesOverridden = shift.timesOverridden === true ? true : undefined;
      // Open slots: stamp an estimate from global Normal/Lead when the client
      // didn't send one (common when rates were 0 at edit time, or omitted).
      const estimatedHourlyRateUsd = isTrainee
        ? undefined
        : userId
        ? shift.estimatedHourlyRateUsd !== undefined && shift.estimatedHourlyRateUsd > 0
          ? shift.estimatedHourlyRateUsd
          : undefined
        : (() => {
            const rate = resolveOpenSlotHourlyRateUsd(
              shift.estimatedHourlyRateUsd,
              crewRateSettings,
            );
            return rate > 0 ? rate : undefined;
          })();
      if (shift.id) {
        await ctx.db.patch(shift.id, {
          scheduleBlockId: shift.scheduleBlockId,
          expenseReportId: shift.expenseReportId,
          role: shift.role.trim(),
          personName: shift.personName?.trim() || undefined,
          userId,
          crewApplicationId,
          callTime,
          startsAt: shift.startsAt,
          endsAt: shift.endsAt,
          hours,
          timesOverridden,
          // A pending move was asked of the person holding the slot, not whoever takes it.
          needsConfirmation: userId === previous?.userId ? previous?.needsConfirmation : undefined,
          estimatedHourlyRateUsd,
          postedToExpense,
          notes: shift.notes?.trim() || undefined,
          updatedAt: now,
        });
      } else {
        await ctx.db.insert("eventCrewShifts", {
          eventId: args.eventId,
          scheduleBlockId: shift.scheduleBlockId,
          expenseReportId: shift.expenseReportId,
          role: shift.role.trim(),
          personName: shift.personName?.trim() || undefined,
          userId,
          crewApplicationId,
          callTime,
          startsAt: shift.startsAt,
          endsAt: shift.endsAt,
          hours,
          timesOverridden,
          estimatedHourlyRateUsd,
          postedToExpense,
          notes: shift.notes?.trim() || undefined,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    const reports = await ctx.db
      .query("eventExpenseReports")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(100);
    for (const report of reports) {
      const reportShifts = await ctx.db
        .query("eventCrewShifts")
        .withIndex("by_expenseReportId", (q) => q.eq("expenseReportId", report._id))
        .take(500);
      const totalHours = Number(reportShifts.reduce((acc, row) => acc + row.hours, 0).toFixed(2));
      await ctx.db.patch(report._id, {
        totalHours,
        updatedAt: now,
      });
    }

    await syncEventCrewCostUsd(ctx, args.eventId, now, { previousNeighborEventIds });
    const inviteSequence = await bumpInviteSequence(ctx, args.eventId);
    await scheduleCrewScheduledEmails(
      ctx,
      args.eventId,
      previousShifts,
      shifts.map((shift) => ({
        scheduleBlockId: shift.scheduleBlockId,
        role: shift.role.trim(),
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        userId: shift.userId?.trim() || undefined,
        crewApplicationId:
          shift.crewApplicationId ??
          (shift.userId?.trim() || !shift.id
            ? undefined
            : existingById.get(shift.id)?.crewApplicationId),
      })),
      inviteSequence,
    );
    return null;
    });
  },
});

/**
 * Delete the event's empty crew slots that sit on no section, among its first
 * 500 shifts. A shift with someone on it is never deleted, linked or not: it
 * stays for staff to move onto a section. Trainees stay too. Returns the ids
 * deleted and the shifts still on the event, so an open editor can drop the
 * first from its draft and take the saved version of a slot it expected to
 * lose (someone was put on it elsewhere).
 */
export const deleteUnassignedShifts = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    deletedShiftIds: v.array(v.id("eventCrewShifts")),
    keptShifts: v.array(schema.doc("eventCrewShifts")),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    await requireEventEditAccess(ctx, args.eventId);
    return await withReportableErrors("eventCrew.deleteUnassignedShifts", async () => {
    const existing = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    // Crew belong to sections; a shift on a moment (soundcheck, set, …) is unlinked.
    const blockIds = new Set(
      blocks.filter((block) => isSectionBlockType(block.blockType)).map((block) => block._id),
    );
    // Unlinked includes shifts with no block and shifts whose block was deleted
    // (dangling `scheduleBlockId`) — both are invisible on the timeline.
    // Trainees span sections on purpose ("entire event", "first 8 hours").
    const unlinked = existing.filter(
      (row) =>
        !isTraineeShift(row) && (!row.scheduleBlockId || !blockIds.has(row.scheduleBlockId)),
    );
    const emptySlots = unlinked.filter((row) => !isShiftFilled(row));
    for (const row of emptySlots) {
      await ctx.db.delete(row._id);
    }

    const now = Date.now();
    const reports = await ctx.db
      .query("eventExpenseReports")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(100);
    for (const report of reports) {
      const reportShifts = await ctx.db
        .query("eventCrewShifts")
        .withIndex("by_expenseReportId", (q) => q.eq("expenseReportId", report._id))
        .take(500);
      const totalHours = Number(reportShifts.reduce((acc, row) => acc + row.hours, 0).toFixed(2));
      await ctx.db.patch(report._id, {
        totalHours,
        updatedAt: now,
      });
    }

    await syncEventCrewCostUsd(ctx, args.eventId, now);

    const deleted = new Set(emptySlots.map((row) => row._id));
    return {
      deletedShiftIds: [...deleted],
      keptShifts: existing.filter((row) => !deleted.has(row._id)),
    };
    });
  },
});

export const getOtForecastForUser = query({
  args: {
    userId: v.string(),
    eventId: v.id("events"),
    shifts: v.array(v.object({ startsAt: v.number(), endsAt: v.number() })),
  },
  returns: v.object({
    hasOt: v.boolean(),
    hasDt: v.boolean(),
    otDays: v.array(v.object({ dayKey: v.string(), hours: v.number() })),
    dtDays: v.array(v.object({ dayKey: v.string(), hours: v.number() })),
    otWeeks: v.array(v.object({ weekKey: v.string(), hours: v.number() })),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await getUserOtForecast(ctx, args.userId, args.eventId, args.shifts.slice(0, 100));
  },
});

const CONFLICT_USER_CAP = 80;
const CONFLICT_LOOKBACK_MS = 24 * 3_600_000;

/**
 * Other events' shifts for these people that overlap this event's schedule.
 * The schedule UI checks each section against them to flag double-booking.
 *
 * `userIds` is the caller's extra people (draft shift assignees, known on first
 * render). Everyone who answered this event's availability is folded in here,
 * so the client does not have to wait for a summary query to pass them — that
 * kept the conflicts query behind a render waterfall.
 */
export const listCrewConflictsForEvent = query({
  args: {
    eventId: v.id("events"),
    userIds: v.array(v.string()),
  },
  returns: v.object({
    conflicts: v.array(
      v.object({
        userId: v.string(),
        eventId: v.id("events"),
        eventTitle: v.string(),
        startsAt: v.number(),
        endsAt: v.number(),
        /** The other shift itself, so crew lines can count shared time once (`crewCountableHours`). */
        shiftId: v.id("eventCrewShifts"),
        shiftCreationTime: v.number(),
        hours: v.number(),
      }),
    ),
    /** People past the cap the overlap scan never reached. */
    uncheckedUserIds: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) return { conflicts: [], uncheckedUserIds: [] };

    const blocks = await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", args.eventId))
      .take(200);
    // Shifts can run outside the event and its sections (custom times); the
    // span covers them so billing sees every overlap.
    const ownShifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const spanStart = Math.min(
      event.startAt,
      ...blocks.map((block) => block.startsAt),
      ...ownShifts.map((shift) => shift.startsAt),
    );
    const spanEnd = Math.max(
      event.endAt,
      ...blocks.map((block) => block.endsAt),
      ...ownShifts.map((shift) => shift.endsAt),
    );

    // Anyone who answered this event's night is a candidate on the board.
    const responses = await loadNightRows(ctx, nightKeyForEvent(event));
    // The board's own assignees are checked first; responders fill whatever
    // room is left under the cap, so a long responder list can't push an
    // assignee out and hide their double booking.
    const assigneeIds = [...new Set(args.userIds.map((id) => id.trim()).filter(Boolean))].sort();
    const assigneeSet = new Set(assigneeIds);
    const responderIds = [...new Set(responses.map((response) => response.userId))]
      .filter((id) => !assigneeSet.has(id))
      .sort();
    const allUserIds = [...assigneeIds, ...responderIds];
    const userIds = allUserIds.slice(0, CONFLICT_USER_CAP);
    const uncheckedUserIds = allUserIds.slice(CONFLICT_USER_CAP);
    const perUser = await Promise.all(
      userIds.map((userId) =>
        ctx.db
          .query("eventCrewShifts")
          .withIndex("by_userId_and_startsAt", (q) =>
            q
              .eq("userId", userId)
              .gte("startsAt", spanStart - CONFLICT_LOOKBACK_MS)
              .lte("startsAt", spanEnd),
          )
          .take(50),
      ),
    );
    const overlapping = perUser
      .flat()
      .filter(
        (shift) =>
          shift.eventId !== args.eventId && shift.endsAt > spanStart && shift.startsAt < spanEnd,
      );

    const eventIds = Array.from(new Set(overlapping.map((shift) => shift.eventId)));
    const otherEvents = new Map(
      (await Promise.all(eventIds.map((id) => ctx.db.get(id))))
        .filter((row): row is NonNullable<typeof row> => row !== null)
        .map((row) => [row._id, row]),
    );

    const conflicts = overlapping.flatMap((shift) => {
      const other = otherEvents.get(shift.eventId);
      if (!other || normalizeEventStatus(other.status) === "cancelled" || !shift.userId) return [];
      return [
        {
          userId: shift.userId,
          eventId: shift.eventId,
          eventTitle: other.title,
          startsAt: shift.startsAt,
          endsAt: shift.endsAt,
          shiftId: shift._id,
          shiftCreationTime: shift._creationTime,
          hours: shift.hours,
        },
      ];
    });
    return { conflicts, uncheckedUserIds };
  },
});

/** Continues re-pricing events that share crew time once one mutation's cap is reached. */
export const repriceCrewCostBatch = internalMutation({
  args: { eventIds: v.array(v.id("events")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await repriceCrewCostEvents(ctx, args.eventIds, Date.now());
    return null;
  },
});
