import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { requireArborInternalContext, requireAuth } from "./lib/auth";
import { crewTimeChangeValue, nameCrewTimeChanges, type CrewTimeChange } from "./lib/crewTimeChanges";
import { isMultiDayGroup } from "./lib/eventGroupKind";
import {
  captureDaySections,
  listDaySetupTargets,
  listGroupDays,
  selectDaysForSetupApply,
} from "./lib/eventGroupTemplates";
import {
  eventSeriesBlockTemplateValue,
  groupDayStartAt,
  planSectionReplacement,
  type EventSeriesBlockTemplate,
} from "./lib/eventSeriesGeneration";

/**
 * Whose shift times a template apply would change, for staff to see before
 * running it. One query per apply in `eventSeries.ts`; the answer goes back to
 * it as `crewTimesShown`. An apply that can't run (no template, no days)
 * changes nobody's times here and gives its own error.
 *
 * `now` picks the days an apply reaches, so callers pass the current time.
 */

async function crewTimeChangesOn(
  ctx: QueryCtx,
  days: ReadonlyArray<Pick<Doc<"events">, "_id" | "startAt">>,
  blockTemplates: EventSeriesBlockTemplate[] | undefined,
): Promise<CrewTimeChange[]> {
  if (!blockTemplates || blockTemplates.length === 0) return [];
  const plans = await Promise.all(
    days.map((day) => planSectionReplacement(ctx, day._id, day.startAt, blockTemplates)),
  );
  return await nameCrewTimeChanges(
    ctx,
    plans.flatMap((plan) => plan.crewTimeChanges),
  );
}

/** For `regenerateFutureBlocks` and `regenerateFutureShifts`. */
export const forTemplateApply = query({
  args: {
    id: v.id("eventSeries"),
    scope: v.union(v.literal("this"), v.literal("future"), v.literal("all")),
    fromOccurrenceIndex: v.number(),
    /** Sections about to be saved. Left out, the group's own are applied. */
    blockTemplates: v.optional(v.array(eventSeriesBlockTemplateValue)),
    now: v.number(),
  },
  returns: v.array(crewTimeChangeValue),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const group = await ctx.db.get(args.id);
    if (!group) return [];
    const days = selectDaysForSetupApply(
      await listGroupDays(ctx, group._id),
      args.scope,
      args.fromOccurrenceIndex,
      args.now,
    );
    return await crewTimeChangesOn(ctx, days, args.blockTemplates ?? group.blockTemplates);
  },
});

/** For `applyDaySetup` with the schedule part. */
export const forDaySetup = query({
  args: {
    eventId: v.id("events"),
    scope: v.union(v.literal("future"), v.literal("all")),
    now: v.number(),
  },
  returns: v.array(crewTimeChangeValue),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const day = await ctx.db.get(args.eventId);
    const group = day?.seriesId ? await ctx.db.get(day.seriesId) : null;
    if (!day || !group || !isMultiDayGroup(group)) return [];
    const targets = await listDaySetupTargets(ctx, group._id, day, args.scope, args.now);
    const { blockTemplates } = await captureDaySections(ctx, day);
    return await crewTimeChangesOn(ctx, targets, blockTemplates);
  },
});

/** For `reattachOccurrence` ("Reset to template"). */
export const forReset = query({
  args: { eventId: v.id("events") },
  returns: v.array(crewTimeChangeValue),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    const group = event?.seriesId ? await ctx.db.get(event.seriesId) : null;
    if (!event || !group) return [];
    const day = { _id: event._id, startAt: groupDayStartAt(group, event) };
    return await crewTimeChangesOn(ctx, [day], group.blockTemplates);
  },
});
