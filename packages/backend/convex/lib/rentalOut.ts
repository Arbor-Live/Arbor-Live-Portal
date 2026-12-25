import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { lifecycleOf } from "./inventoryLifecycle";

/** Where a unit is right now: the rental that took it and hasn't had it returned. */
export type OutOnRental = {
  eventId: Id<"events">;
  eventTitle: string;
  /** When the delivery was completed. */
  since: number;
};

/** A unit with no open rental of its own, packed in a case that is out. Only a fact about the case. */
export type InOutCase = { caseItemId: Id<"inventoryItems">; caseLabel?: string; eventId: Id<"events">; eventTitle: string };

/**
 * Rows read per unit. Packing creates rows for every staged delivery, so a real
 * rental can sit under several abandoned ones: the list reads a few rows and
 * trusts its candidate when history is cut off; one unit reads far more.
 */
const ROWS_PER_UNIT_IN_LIST = 10;
const ROWS_PER_UNIT = 50;

/**
 * Candidate rows read, unset and pending returns together. Read budget for
 * `listOutOnRental` at this cap: 2 candidate queries, then per item 1 item get
 * and 1 row query (300 + 300), and each distinct delivery and event once
 * through shared maps, stopped at MAX_DELIVERIES: 2 + 600 + 400 + 400 = 1402
 * calls. Documents: 301 candidates + 300 items + 3000 rows + 400 + 400 = 4401.
 * `inventoryItems.list` with the Out filter adds its scan, then type, location
 * and container gets (assuming at most 500 types, 200 locations and 500
 * containers in view): 1 + 500 + 500 + 200 + 500 = 1701 calls and 2000
 * documents plus those gets. Together about 3100 calls (limit 4096) and 8100
 * documents (limit 16384).
 */
export const OUT_CAP = 300;
const MAX_DELIVERIES = 400;

export type PackedUnit = {
  unit: Doc<"eventRentalUnits">;
  fulfillment: Doc<"eventRentalFulfillments"> | null;
};

const returnProcessed = (unit: Doc<"eventRentalUnits">) =>
  unit.returnStatus !== undefined && unit.returnStatus !== "pending";

/**
 * The rental the unit is out on, from its own rows (newest first). The latest
 * delivery that completed with the unit scanned and no return processed is the
 * candidate; the unit is back only if a delivery completed after it has a
 * return processed for the unit. Gear still being packed isn't out, and a unit
 * marked `missing` counts as processed (that marker is a separate signal).
 */
export function pickOutUnit(rows: PackedUnit[]): { unit: Doc<"eventRentalUnits">; since: number } | null {
  let candidate: { unit: Doc<"eventRentalUnits">; since: number } | null = null;
  const delivered: Array<{ unit: Doc<"eventRentalUnits">; since: number }> = [];
  for (const { unit, fulfillment } of rows) {
    if (unit.outboundStatus !== "scanned" || !unit.inventoryItemId) continue;
    if (fulfillment?.status !== "completed") continue;
    const entry = { unit, since: fulfillment.completedAt ?? fulfillment.startedAt };
    delivered.push(entry);
    if (!returnProcessed(unit) && (!candidate || entry.since > candidate.since)) candidate = entry;
  }
  if (!candidate) return null;
  const since = candidate.since;
  return delivered.some((row) => row.since > since && returnProcessed(row.unit)) ? null : candidate;
}

const SKIPPED = "skipped" as const;

/** Fulfillments and events each read once, however many units share them; deliveries stop at the cap (then `SKIPPED`). */
function sharedLookups(ctx: QueryCtx, maxDeliveries = Infinity) {
  const fulfillments = new Map<string, Promise<Doc<"eventRentalFulfillments"> | null>>();
  const events = new Map<string, Promise<Doc<"events"> | null>>();
  const lookups = {
    capped: false,
    fulfillment(id: Id<"eventRentalFulfillments">): Promise<Doc<"eventRentalFulfillments"> | null | typeof SKIPPED> {
      if (!fulfillments.has(id)) {
        if (fulfillments.size >= maxDeliveries) {
          lookups.capped = true;
          return Promise.resolve(SKIPPED);
        }
        fulfillments.set(id, ctx.db.get(id));
      }
      return fulfillments.get(id)!;
    },
    event(id: Id<"events">) {
      if (!events.has(id)) events.set(id, ctx.db.get(id));
      return events.get(id)!;
    },
  };
  return lookups;
}
type Lookups = ReturnType<typeof sharedLookups>;

async function resolveFromRows(
  ctx: QueryCtx,
  lookups: Lookups,
  itemId: Id<"inventoryItems">,
  rowLimit: number,
  known: Doc<"eventRentalUnits">[] = [],
): Promise<{ rental: OutOnRental | null; units: Doc<"eventRentalUnits">[] }> {
  const recent = await ctx.db
    .query("eventRentalUnits")
    .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", itemId))
    .order("desc")
    .take(rowLimit);
  // Rows already in hand count even when staged rows pushed them out of the recent few.
  const units = [...recent, ...known.filter((row) => !recent.some((other) => other._id === row._id))];
  const fulfillments = await Promise.all(units.map((unit) => lookups.fulfillment(unit.fulfillmentId)));
  // A delivery the cap skipped may hold this unit's return, so don't call it out.
  if (fulfillments.includes(SKIPPED)) return { rental: null, units };
  const out = pickOutUnit(
    units.map((unit, index) => ({ unit, fulfillment: fulfillments[index] as Doc<"eventRentalFulfillments"> | null })),
  );
  const event = out ? await lookups.event(out.unit.eventId) : null;
  return { rental: out && event ? { eventId: event._id, eventTitle: event.title, since: out.since } : null, units };
}

/**
 * One unit for the item panel and the QR bar: whether its own rental rows say
 * it's out, and, only when they don't, whether the case it's packed in is out
 * (one hop). The unit itself never reads "out" because of its case. Retired
 * units are never out.
 */
export async function resolveOutForItem(
  ctx: QueryCtx,
  item: Doc<"inventoryItems">,
): Promise<{ out: OutOnRental | null; inOutCase: InOutCase | null }> {
  if (lifecycleOf(item) === "retired") return { out: null, inOutCase: null };
  const lookups = sharedLookups(ctx);
  const own = await resolveFromRows(ctx, lookups, item._id, ROWS_PER_UNIT);
  if (own.rental || !item.containedInAssetId) return { out: own.rental, inOutCase: null };
  const parent = await ctx.db.get(item.containedInAssetId);
  if (!parent || lifecycleOf(parent) === "retired") return { out: null, inOutCase: null };
  const viaCase = (await resolveFromRows(ctx, lookups, parent._id, ROWS_PER_UNIT)).rental;
  // A unit that came back, or went missing or damaged, on that same rental is not riding in the case.
  if (!viaCase || own.units.some((unit) => unit.eventId === viaCase.eventId && returnProcessed(unit))) {
    return { out: null, inOutCase: null };
  }
  return {
    out: null,
    inOutCase: {
      caseItemId: parent._id,
      caseLabel: parent.assetId ?? parent.serialNumber,
      eventId: viaCase.eventId,
      eventTitle: viaCase.eventTitle,
    },
  };
}

/**
 * Every unit out on a rental, by its own rows, for the items list. `truncated`
 * when a cap was hit, so the oldest gear out may be missing.
 */
export async function listOutOnRental(
  ctx: QueryCtx,
): Promise<{ out: Map<Id<"inventoryItems">, OutOnRental>; truncated: boolean }> {
  const unset = await ctx.db
    .query("eventRentalUnits")
    .withIndex("by_outboundStatus_and_returnStatus", (q) => q.eq("outboundStatus", "scanned").eq("returnStatus", undefined))
    .order("desc")
    .take(OUT_CAP + 1);
  const pending =
    unset.length > OUT_CAP
      ? []
      : await ctx.db
          .query("eventRentalUnits")
          .withIndex("by_outboundStatus_and_returnStatus", (q) =>
            q.eq("outboundStatus", "scanned").eq("returnStatus", "pending"),
          )
          .order("desc")
          .take(OUT_CAP + 1 - unset.length);
  const candidates = [...unset, ...pending];
  const candidatesByItem = new Map<Id<"inventoryItems">, Doc<"eventRentalUnits">[]>();
  for (const unit of candidates.slice(0, OUT_CAP)) {
    if (!unit.inventoryItemId) continue;
    candidatesByItem.set(unit.inventoryItemId, [...(candidatesByItem.get(unit.inventoryItemId) ?? []), unit]);
  }

  const lookups = sharedLookups(ctx, MAX_DELIVERIES);
  const out = new Map<Id<"inventoryItems">, OutOnRental>();
  await Promise.all(
    [...candidatesByItem].map(async ([itemId, known]) => {
      const item = await ctx.db.get(itemId);
      if (!item || lifecycleOf(item) === "retired") return;
      const { rental } = await resolveFromRows(ctx, lookups, itemId, ROWS_PER_UNIT_IN_LIST, known);
      if (rental) out.set(itemId, rental);
    }),
  );
  return { out, truncated: candidates.length > OUT_CAP || lookups.capped };
}
