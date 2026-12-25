import { v, type Infer } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireArborInternalContext } from "./lib/auth";
import { patchPlanValue } from "./schema";

/**
 * Which stage box each instrument group plugs into for one event. Drives both
 * the patch views and the generated Wing show file, so the download always
 * matches what the crew sees on screen.
 */
export const get = query({
  args: { eventId: v.id("events") },
  returns: v.union(v.null(), patchPlanValue),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    return event?.patchPlan ?? null;
  },
});

export const set = mutation({
  args: { eventId: v.id("events"), plan: patchPlanValue },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    assertPlanBounds(args.plan);

    await ctx.db.patch(args.eventId, {
      patchPlan: args.plan,
      updatedAt: Date.now(),
    });
    return null;
  },
});

/** Two boxes hold 32 sockets; anything far past that is a runaway client. */
const MAX_ROW_EDITS = 200;
const MAX_CUSTOM_INPUTS = 48;
const MAX_NAME = 64;

function assertPlanBounds(plan: Infer<typeof patchPlanValue>): void {
  const rows = plan.edits?.rows ?? [];
  const custom = plan.edits?.custom ?? [];
  if (rows.length > MAX_ROW_EDITS) throw new Error("Too many patch edits.");
  if (custom.length > MAX_CUSTOM_INPUTS) throw new Error("Too many write-in inputs.");
  for (const edit of rows) {
    if (edit.key.length > 200 || (edit.name?.length ?? 0) > MAX_NAME) {
      throw new Error("Patch edit is too long.");
    }
  }
  for (const input of custom) {
    if (input.id.length > 64 || input.name.length > MAX_NAME || (input.bands?.length ?? 0) > 50) {
      throw new Error("Write-in input is too long.");
    }
  }
}
