import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import {
  mergeDestination,
  mergeEventThreadsPage,
  mergeThreadWithBooking,
  moveThread,
} from "./lib/emailThreadMerge";

/** The rest of a merge too big for one mutation (`lib/emailThreadMerge.ts`). */
export const continueMerge = internalMutation({
  args: { fromId: v.id("emailThreads"), intoId: v.id("emailThreads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const from = await ctx.db.get(args.fromId);
    if (!from) return null;
    // The destination recorded on the thread wins (a finished target hands its followers on),
    // and one still merging on is followed to its end: every batch lands on the same booking.
    const recorded = await ctx.db.get(from.mergingIntoId ?? args.intoId);
    const into = recorded ? await mergeDestination(ctx, recorded) : null;
    if (!into || into._id === from._id) {
      // The chain is broken: start over from the booking.
      await ctx.db.patch(from._id, { mergingIntoId: undefined });
      await mergeThreadWithBooking(ctx, from._id);
      return null;
    }
    if (from.mergingIntoId && from.mergingIntoId !== into._id) {
      await ctx.db.patch(from._id, { mergingIntoId: into._id });
    }
    await moveThread(ctx, from.mergingIntoId ? { ...from, mergingIntoId: into._id } : from, into);
    return null;
  },
});

/**
 * A page of a long series' events: their threads join the booking's, then
 * the next page is scheduled (`lib/emailThreadMerge.ts`, `mergeBookingThreads`).
 */
export const discoverEventThreads = internalMutation({
  args: {
    invoiceId: v.optional(v.id("invoices")),
    requestId: v.optional(v.id("eventRequests")),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const source = args.invoiceId
      ? { invoiceId: args.invoiceId }
      : args.requestId
        ? { requestId: args.requestId }
        : null;
    if (!source) return null;
    const next = await mergeEventThreadsPage(ctx, source, args.cursor);
    if (next !== null) {
      await ctx.scheduler.runAfter(0, internal.emailThreadMerge.discoverEventThreads, { ...source, cursor: next });
    }
    return null;
  },
});
