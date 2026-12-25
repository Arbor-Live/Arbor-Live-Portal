import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { mergeThreadWithBooking, moveThread } from "./lib/emailThreadMerge";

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
