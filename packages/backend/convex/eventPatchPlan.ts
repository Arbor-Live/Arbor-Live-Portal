import { v, type Infer } from "convex/values";
import { patchPlanKey } from "@arbor/show-file";
import { mutation, query } from "./_generated/server";
import { requireArborInternalContext } from "./lib/auth";
import { requireEventEditAccess } from "./lib/eventAccess";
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

/**
 * Save the plan. `expected` is the plan the caller last saw; when someone else
 * saved in between, nothing is written and their plan comes back, so the caller
 * can merge and try again instead of overwriting it.
 */
export const set = mutation({
  args: {
    eventId: v.id("events"),
    plan: patchPlanValue,
    expected: v.union(v.null(), patchPlanValue),
  },
  returns: v.union(
    v.object({ saved: v.literal(true) }),
    v.object({ saved: v.literal(false), current: v.union(v.null(), patchPlanValue) }),
  ),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const event = await requireEventEditAccess(ctx, args.eventId);
    assertPlanBounds(args.plan);
    if (patchPlanKey(event.patchPlan) !== patchPlanKey(args.expected)) {
      return { saved: false as const, current: event.patchPlan ?? null };
    }

    await ctx.db.patch(args.eventId, {
      patchPlan: args.plan,
      updatedAt: Date.now(),
    });
    return { saved: true as const };
  },
});

/** Two boxes hold 32 sockets; anything far past that is a runaway client. */
const MAX_ROW_EDITS = 200;
const MAX_CUSTOM_INPUTS = 48;
/** One entry per vocal row; a night never has anywhere near this many. */
const MAX_VOCAL_FX = 64;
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
  if ((plan.faders?.custom?.length ?? 0) > 24) throw new Error("Too many faders.");
  for (const ref of plan.faders?.custom ?? []) {
    if ((ref.kind === "channel" ? ref.key : ref.kind === "dca" ? ref.group : "").length > 200) {
      throw new Error("Fader entry is too long.");
    }
  }
  const vocalFx = plan.fx?.vocals ?? [];
  if (vocalFx.length > MAX_VOCAL_FX) throw new Error("Too many vocal FX settings.");
  for (const entry of vocalFx) {
    if (entry.key.length > 200) throw new Error("Vocal FX setting is too long.");
  }
  for (const input of custom) {
    if (input.id.length > 64 || input.name.length > MAX_NAME || (input.bands?.length ?? 0) > 50) {
      throw new Error("Write-in input is too long.");
    }
  }
}
