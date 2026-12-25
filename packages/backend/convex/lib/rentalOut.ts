import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { lifecycleOf } from "./inventoryLifecycle";

/** Where a unit is right now, when a rental took it (or the case it's in) off the shelf. */
export type OutOnRental = {
  eventId: Id<"events">;
  eventTitle: string;
  /** When the delivery was completed. */
  since: number;
  /** Set when the unit has no rental of its own and is riding in this case. */
  viaItemId?: Id<"inventoryItems">;
  viaLabel?: string;
};

/**
 * Read budget for `listOutOnRental`, worst case. Candidates are packed rows
 * whose return is unset or pending: at most 300 + 100 = 400 items. Per item:
 * 1 item get, 1 unit query (RECENT_UNITS rows) and 1 query for what's packed
 * inside it. Fulfillments (at most RECENT_UNITS per item) and events (1 per
 * item) are each read once through shared maps. Walking into nested cases adds
 * at most CONTAINED_TOTAL more queries. Calls: 400 + 400 + 1600 + 400 + 400 +
 * 500 = 3700 (limit 4096). Documents: 400 candidates + 400 items + 1600 units
 * + 1600 fulfillments + 400 events + 500 contained = 4900 (limit 16384).
 */
const RECENT_UNITS = 4;
export const OUT_CAP_UNRETURNED = 300;
export const OUT_CAP_PENDING = 100;
const MAX_CONTAINER_HOPS = 5;
const CONTAINED_PER_CASE = 200;
const CONTAINED_TOTAL = 500;

export type PackedUnit = {
  unit: Doc<"eventRentalUnits">;
  fulfillment: Doc<"eventRentalFulfillments"> | null;
};

/**
 * The rental that last took the unit out. Only units scanned onto a delivery
 * that was completed count (gear that's merely staged is still where it was),
 * and the latest delivery wins by when it completed: rows are created when
 * packing starts, so row order says nothing about which rental has the unit.
 * Out until that rental's return is processed; any other return outcome puts
 * it back on the books. `missing` is not "out": a missing-unit marker is a
 * separate signal.
 */
export function pickOutUnit(rows: PackedUnit[]): { unit: Doc<"eventRentalUnits">; since: number } | null {
  let latest: { unit: Doc<"eventRentalUnits">; since: number } | null = null;
  for (const { unit, fulfillment } of rows) {
    if (unit.outboundStatus !== "scanned" || !unit.inventoryItemId) continue;
    if (fulfillment?.status !== "completed") continue;
    const since = fulfillment.completedAt ?? unit.updatedAt;
    if (!latest || since > latest.since) latest = { unit, since };
  }
  if (!latest) return null;
  return (latest.unit.returnStatus ?? "pending") === "pending" ? latest : null;
}

/** Fulfillments and events each read once per call, however many units share them. */
function sharedLookups(ctx: QueryCtx) {
  const fulfillments = new Map<string, Promise<Doc<"eventRentalFulfillments"> | null>>();
  const events = new Map<string, Promise<Doc<"events"> | null>>();
  return {
    fulfillment(id: Id<"eventRentalFulfillments">) {
      if (!fulfillments.has(id)) fulfillments.set(id, ctx.db.get(id));
      return fulfillments.get(id)!;
    },
    event(id: Id<"events">) {
      if (!events.has(id)) events.set(id, ctx.db.get(id));
      return events.get(id)!;
    },
  };
}
type Lookups = ReturnType<typeof sharedLookups>;

/** The rental the unit itself is out on, not counting a case it may ride in. */
async function resolveOwn(ctx: QueryCtx, lookups: Lookups, itemId: Id<"inventoryItems">) {
  const units = await ctx.db
    .query("eventRentalUnits")
    .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", itemId))
    .order("desc")
    .take(RECENT_UNITS);
  if (units.length === 0) return null;
  const fulfillments = await Promise.all(units.map((unit) => lookups.fulfillment(unit.fulfillmentId)));
  const out = pickOutUnit(units.map((unit, index) => ({ unit, fulfillment: fulfillments[index] ?? null })));
  if (!out) return null;
  const event = await lookups.event(out.unit.eventId);
  if (!event) return null;
  return { eventId: event._id, eventTitle: event.title, since: out.since } satisfies OutOnRental;
}

const itemLabel = (item: Doc<"inventoryItems">) => item.assetId ?? item.serialNumber;

/**
 * The rental a unit is out on: its own, else the one of the nearest case it's
 * packed inside (a few hops, cycle-safe). Retired units are never out.
 */
export async function resolveOutForItem(ctx: QueryCtx, item: Doc<"inventoryItems">): Promise<OutOnRental | null> {
  if (lifecycleOf(item) === "retired") return null;
  const lookups = sharedLookups(ctx);
  const own = await resolveOwn(ctx, lookups, item._id);
  if (own) return own;
  const seen = new Set<Id<"inventoryItems">>([item._id]);
  let current = item;
  for (let hop = 0; hop < MAX_CONTAINER_HOPS; hop += 1) {
    const parentId = current.containedInAssetId;
    if (!parentId || seen.has(parentId)) return null;
    seen.add(parentId);
    const parent = await ctx.db.get(parentId);
    if (!parent || lifecycleOf(parent) === "retired") return null;
    const viaParent = await resolveOwn(ctx, lookups, parent._id);
    if (viaParent) return { ...viaParent, viaItemId: parent._id, viaLabel: itemLabel(parent) };
    current = parent;
  }
  return null;
}

/**
 * Every unit out on a rental right now, and the units riding in a case that is.
 * `truncated` when a cap was hit, so the oldest gear out may be missing.
 */
export async function listOutOnRental(
  ctx: QueryCtx,
): Promise<{ out: Map<Id<"inventoryItems">, OutOnRental>; truncated: boolean }> {
  const [unreturned, pending] = await Promise.all(
    (
      [
        [undefined, OUT_CAP_UNRETURNED],
        ["pending" as const, OUT_CAP_PENDING],
      ] as const
    ).map(([returnStatus, cap]) =>
      ctx.db
        .query("eventRentalUnits")
        .withIndex("by_outboundStatus_and_returnStatus", (q) =>
          q.eq("outboundStatus", "scanned").eq("returnStatus", returnStatus),
        )
        .order("desc")
        .take(cap),
    ),
  );
  let truncated = unreturned.length >= OUT_CAP_UNRETURNED || pending.length >= OUT_CAP_PENDING;
  const itemIds = new Set<Id<"inventoryItems">>();
  for (const unit of [...unreturned, ...pending]) {
    if (unit.inventoryItemId) itemIds.add(unit.inventoryItemId);
  }

  const lookups = sharedLookups(ctx);
  const out = new Map<Id<"inventoryItems">, OutOnRental>();
  const cases: Array<{ item: Doc<"inventoryItems">; rental: OutOnRental }> = [];
  await Promise.all(
    [...itemIds].map(async (itemId) => {
      const item = await ctx.db.get(itemId);
      if (!item || lifecycleOf(item) === "retired") return;
      const rental = await resolveOwn(ctx, lookups, itemId);
      if (!rental) return;
      out.set(itemId, rental);
      cases.push({ item, rental });
    }),
  );

  // Units packed inside an out case go with it unless they're out on a rental of their own.
  let budget = CONTAINED_TOTAL;
  await Promise.all(
    cases.map(async ({ item, rental }) => {
      const queue: Array<{ id: Id<"inventoryItems">; depth: number }> = [{ id: item._id, depth: 0 }];
      const seen = new Set<Id<"inventoryItems">>([item._id]);
      while (queue.length > 0) {
        const { id, depth } = queue.shift()!;
        if (depth >= MAX_CONTAINER_HOPS) continue;
        const contained = await ctx.db
          .query("inventoryItems")
          .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", id))
          .take(Math.min(CONTAINED_PER_CASE, Math.max(budget, 0)));
        if (contained.length >= CONTAINED_PER_CASE || budget <= 0) truncated = true;
        budget -= contained.length;
        for (const child of contained) {
          if (seen.has(child._id)) continue;
          seen.add(child._id);
          queue.push({ id: child._id, depth: depth + 1 });
          if (out.has(child._id) || lifecycleOf(child) === "retired") continue;
          out.set(child._id, { ...rental, viaItemId: item._id, viaLabel: itemLabel(item) });
        }
      }
    }),
  );
  return { out, truncated };
}
