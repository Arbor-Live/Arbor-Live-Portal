import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { mergeEventThreadsPage, mergeThreadWithBooking, moveThread } from "./lib/emailThreadMerge";

/** The rest of a merge too big for one mutation (`lib/emailThreadMerge.ts`). */
export const continueMerge = internalMutation({
  args: { fromId: v.id("emailThreads"), intoId: v.id("emailThreads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const [from, into] = await Promise.all([ctx.db.get(args.fromId), ctx.db.get(args.intoId)]);
    if (!from) return null;
    if (!into || into.mergingIntoId) {
      // The target merged (or is merging) on into a third thread meanwhile: start over from the booking.
      await ctx.db.patch(from._id, { mergingIntoId: undefined });
      await mergeThreadWithBooking(ctx, from._id);
      return null;
    }
    await moveThread(ctx, from, into);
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
