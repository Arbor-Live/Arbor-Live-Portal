import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/** Where a unit is right now, when a rental took it off the shelf. */
export type OutOnRental = {
  eventId: Id<"events">;
  eventTitle: string;
  /** When the delivery was completed. */
  since: number;
};

/** A unit's rental rows to read: its newest few decide where it is. */
const RECENT_UNITS = 10;
/**
 * Provisional: rows whose return was never processed stay in the candidate set
 * for good, so a long-running portal can pass this. Past it, the oldest
 * unreturned gear drops out of the Out filter (its item panel stays right).
 * Revisit with a flag on the item if that starts to happen.
 */
const MAX_OUT_CANDIDATES = 1000;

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

/** The rental a unit is out on, if its delivery was completed and the return isn't processed. */
export async function resolveOutOnRental(
  ctx: QueryCtx,
  itemId: Id<"inventoryItems">,
): Promise<OutOnRental | null> {
  const units = await ctx.db
    .query("eventRentalUnits")
    .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", itemId))
    .order("desc")
    .take(RECENT_UNITS);
  if (units.length === 0) return null;
  const fulfillmentIds = [...new Set(units.map((unit) => unit.fulfillmentId))];
  const fulfillments = new Map(
    (await Promise.all(fulfillmentIds.map((id) => ctx.db.get(id)))).flatMap((row) => (row ? [[row._id, row] as const] : [])),
  );
  const out = pickOutUnit(units.map((unit) => ({ unit, fulfillment: fulfillments.get(unit.fulfillmentId) ?? null })));
  if (!out) return null;
  const event = await ctx.db.get(out.unit.eventId);
  if (!event) return null;
  return { eventId: event._id, eventTitle: event.title, since: out.since };
}

/** Every unit currently out on a rental, for the items list's Out filter. */
export async function listOutOnRental(ctx: QueryCtx): Promise<Map<Id<"inventoryItems">, OutOnRental>> {
  const [noReturn, pendingReturn] = await Promise.all(
    [undefined, "pending" as const].map((returnStatus) =>
      ctx.db
        .query("eventRentalUnits")
        .withIndex("by_outboundStatus_and_returnStatus", (q) =>
          q.eq("outboundStatus", "scanned").eq("returnStatus", returnStatus),
        )
        .order("desc")
        .take(MAX_OUT_CANDIDATES),
    ),
  );
  const itemIds = new Set<Id<"inventoryItems">>();
  for (const unit of [...noReturn!, ...pendingReturn!]) {
    if (unit.inventoryItemId) itemIds.add(unit.inventoryItemId);
  }
  const out = new Map<Id<"inventoryItems">, OutOnRental>();
  await Promise.all(
    [...itemIds].map(async (itemId) => {
      const resolved = await resolveOutOnRental(ctx, itemId);
      if (resolved) out.set(itemId, resolved);
    }),
  );
  return out;
}
