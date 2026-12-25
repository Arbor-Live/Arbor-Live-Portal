import { v } from "convex/values";
import { query } from "./_generated/server";
import { requireArborInternalContext, requireAuth } from "./lib/auth";
import { appError } from "./lib/errors";
import { checkAvailability, sumTypeNeeds } from "./lib/inventoryAvailability";

/** A pull list reads at most this many lines, so it can never send more. */
const MAX_LINES = 500;

const needLineValue = v.object({
  lineKind: v.optional(v.union(v.literal("type"), v.literal("package"))),
  typeId: v.optional(v.id("inventoryTypes")),
  packageId: v.optional(v.id("inventoryPackages")),
  excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
  quantity: v.number(),
});

/**
 * Types the given lines ask for that Arbor can't cover on those dates: owned
 * active units minus what other events' pull lists already claim. Pass an
 * `eventId` to check against that event's own dates (and not count its own
 * pull list), or `startAt` and `endAt` for a borrow request. Only shortfalls
 * come back, each with the events behind it; callers warn and never block.
 */
export const check = query({
  args: {
    eventId: v.optional(v.id("events")),
    startAt: v.optional(v.number()),
    endAt: v.optional(v.number()),
    lines: v.array(needLineValue),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    if (args.lines.length > MAX_LINES) {
      appError("AVAILABILITY_TOO_MANY_LINES", `Too many lines to check (max ${MAX_LINES}, got ${args.lines.length}).`);
    }

    const event = args.eventId ? await ctx.db.get(args.eventId) : null;
    const startAt = event?.startAt ?? args.startAt;
    const endAt = event?.endAt ?? args.endAt;
    if (startAt === undefined || endAt === undefined) return { shortages: [], truncated: false };

    const needs = await sumTypeNeeds(ctx, args.lines);
    const { types, truncated } = await checkAvailability(ctx, {
      window: { startAt, endAt },
      needs,
      excludeEventId: event?._id,
    });
    return {
      shortages: types
        .filter((type) => type.needed > type.free)
        .sort((a, b) => a.typeName.localeCompare(b.typeName)),
      truncated,
    };
  },
});
