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
/** Provisional: far more units are out at once than Arbor owns of most types. */
const MAX_OUT_CANDIDATES = 500;

/**
 * The rental row that says where a unit is. `units` is newest first; the first
 * one that was actually packed (scanned onto a rental) decides. Out until its
 * return is processed; any other return outcome puts it back on the books.
 * `missing` is not "out": a missing-unit marker is a separate signal.
 */
export function pickOutUnit(units: Doc<"eventRentalUnits">[]): Doc<"eventRentalUnits"> | null {
  const latest = units.find((unit) => unit.outboundStatus === "scanned" && unit.inventoryItemId);
  if (!latest) return null;
  return (latest.returnStatus ?? "pending") === "pending" ? latest : null;
}

/**
 * The rental a unit is out on, if its delivery was completed and the return
 * hasn't been processed. Gear that's only packed (delivery still in progress)
 * is still where it was.
 */
export async function resolveOutOnRental(
  ctx: QueryCtx,
  itemId: Id<"inventoryItems">,
): Promise<OutOnRental | null> {
  const units = await ctx.db
    .query("eventRentalUnits")
    .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", itemId))
    .order("desc")
    .take(RECENT_UNITS);
  const unit = pickOutUnit(units);
  if (!unit) return null;
  const [fulfillment, event] = await Promise.all([ctx.db.get(unit.fulfillmentId), ctx.db.get(unit.eventId)]);
  if (!fulfillment || fulfillment.status !== "completed" || !event) return null;
  return {
    eventId: event._id,
    eventTitle: event.title,
    since: fulfillment.completedAt ?? unit.updatedAt,
  };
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
