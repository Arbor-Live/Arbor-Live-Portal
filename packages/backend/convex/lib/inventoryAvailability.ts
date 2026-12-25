import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { lifecycleOf } from "./inventoryLifecycle";
import { listFulfillmentPackageBom } from "./packageBom";

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * Provisional: the longest an event is assumed to run, so a window only reads
 * events that started up to this long before it. Borrow loans have no length
 * limit; one longer than this is missed. Revisit with an `endAt` index.
 */
const EVENT_LOOKBACK_MS = 90 * DAY_MS;
/** Provisional: events read per check. Hitting it sets `truncated` rather than guessing. */
const MAX_EVENTS_IN_WINDOW = 600;
/** Provisional: more units of one type than Arbor owns of any model. */
const MAX_UNITS_PER_TYPE = 2000;
const MAX_PULL_LIST_LINES = 500;

export type Window = { startAt: number; endAt: number };

/** One line of gear someone wants: a type, or a package that stands for its contents. */
export type NeedLine = {
  lineKind?: "type" | "package";
  typeId?: Id<"inventoryTypes">;
  packageId?: Id<"inventoryPackages">;
  /** Package lines: contents the line leaves out. */
  excludedTypeIds?: Id<"inventoryTypes">[];
  quantity: number;
};

export type Claim = {
  eventId: Id<"events">;
  title: string;
  startAt: number;
  endAt: number;
  quantity: number;
};

export type TypeAvailability = {
  typeId: Id<"inventoryTypes">;
  typeName: string;
  needed: number;
  /** Active units: not retired, not in repair. */
  owned: number;
  /** The most other events' pull lists hold at once in the window. */
  claimed: number;
  free: number;
  conflicts: Claim[];
};

/** Two spans overlap when each starts before the other ends; touching ends don't count. */
export function windowsOverlap(a: Window, b: Window) {
  return a.startAt < b.endAt && a.endAt > b.startAt;
}

/**
 * The most gear the claims hold at once, clipped to the window. Shows that run
 * back to back share the same units, so they don't add up. Claims that end as
 * another starts never count together.
 */
export function peakClaimed(claims: Claim[], window: Window) {
  let peak = 0;
  for (const claim of claims) {
    const at = Math.max(claim.startAt, window.startAt);
    const holding = claims
      .filter((other) => other.startAt <= at && other.endAt > at)
      .reduce((sum, other) => sum + other.quantity, 0);
    peak = Math.max(peak, holding);
  }
  return peak;
}

/** Total gear per type that a set of lines asks for, packages expanded to their contents. */
export async function sumTypeNeeds(ctx: QueryCtx, lines: NeedLine[]): Promise<Map<Id<"inventoryTypes">, number>> {
  const needs = new Map<Id<"inventoryTypes">, number>();
  const add = (typeId: Id<"inventoryTypes">, quantity: number) => {
    if (quantity > 0) needs.set(typeId, (needs.get(typeId) ?? 0) + quantity);
  };
  for (const line of lines) {
    const quantity = Math.max(0, Math.floor(line.quantity));
    const kind = line.lineKind ?? (line.packageId ? "package" : "type");
    if (kind === "type") {
      if (line.typeId) add(line.typeId, quantity);
      continue;
    }
    if (!line.packageId) continue;
    const excluded = new Set(line.excludedTypeIds ?? []);
    for (const row of await listFulfillmentPackageBom(ctx, line.packageId)) {
      if (!excluded.has(row.typeId)) add(row.typeId, quantity * Math.max(0, row.quantity));
    }
  }
  return needs;
}

async function sumEventNeeds(ctx: QueryCtx, eventId: Id<"events">) {
  const lines = await ctx.db
    .query("eventPullListItems")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(MAX_PULL_LIST_LINES);
  return await sumTypeNeeds(
    ctx,
    lines.map((line) => ({
      lineKind: line.lineKind,
      typeId: line.typeId,
      packageId: line.packageId,
      excludedTypeIds: line.excludedTypeIds,
      quantity: line.quantityRequired,
    })),
  );
}

/** Units Arbor can send out today: owned, and neither retired nor in repair. */
export async function countActiveUnits(ctx: QueryCtx, typeId: Id<"inventoryTypes">) {
  const units = await ctx.db
    .query("inventoryItems")
    .withIndex("by_typeId", (q) => q.eq("typeId", typeId))
    .take(MAX_UNITS_PER_TYPE);
  return units.filter((unit) => lifecycleOf(unit) === "active").length;
}

/**
 * What other events' pull lists claim, by type, over a window. Any event type
 * counts (pull lists don't need scanning) except cancelled ones. An approved
 * borrow request is claimed through the Dry Rental event it books.
 */
export async function listClaims(
  ctx: QueryCtx,
  window: Window,
  typeIds: Set<Id<"inventoryTypes">>,
  excludeEventId?: Id<"events">,
): Promise<{ claims: Map<Id<"inventoryTypes">, Claim[]>; truncated: boolean }> {
  const candidates = await ctx.db
    .query("events")
    .withIndex("by_startAt", (q) =>
      q.gte("startAt", window.startAt - EVENT_LOOKBACK_MS).lt("startAt", window.endAt),
    )
    .order("desc")
    .take(MAX_EVENTS_IN_WINDOW + 1);
  const truncated = candidates.length > MAX_EVENTS_IN_WINDOW;
  const overlapping = candidates
    .slice(0, MAX_EVENTS_IN_WINDOW)
    .filter(
      (event: Doc<"events">) =>
        event._id !== excludeEventId && event.status !== "cancelled" && windowsOverlap(event, window),
    );

  const claims = new Map<Id<"inventoryTypes">, Claim[]>();
  await Promise.all(
    overlapping.map(async (event) => {
      const needs = await sumEventNeeds(ctx, event._id);
      for (const [typeId, quantity] of needs) {
        if (!typeIds.has(typeId)) continue;
        const list = claims.get(typeId) ?? [];
        list.push({
          eventId: event._id,
          title: event.title,
          startAt: event.startAt,
          endAt: event.endAt,
          quantity,
        });
        claims.set(typeId, list);
      }
    }),
  );
  for (const list of claims.values()) list.sort((a, b) => a.startAt - b.startAt);
  return { claims, truncated };
}

/**
 * For each type: how many Arbor owns, how many other events claim in the
 * window, and how many are left. A warning, never a block: callers show the
 * shortfall and carry on.
 */
export async function checkAvailability(
  ctx: QueryCtx,
  options: { window: Window; needs: Map<Id<"inventoryTypes">, number>; excludeEventId?: Id<"events"> },
): Promise<{ types: TypeAvailability[]; truncated: boolean }> {
  const typeIds = new Set(options.needs.keys());
  if (typeIds.size === 0) return { types: [], truncated: false };
  const [{ claims, truncated }, owned, types] = await Promise.all([
    listClaims(ctx, options.window, typeIds, options.excludeEventId),
    Promise.all([...typeIds].map((typeId) => countActiveUnits(ctx, typeId))),
    Promise.all([...typeIds].map((typeId) => ctx.db.get(typeId))),
  ]);
  const ids = [...typeIds];
  return {
    truncated,
    types: ids.map((typeId, index) => {
      const conflicts = claims.get(typeId) ?? [];
      const claimed = peakClaimed(conflicts, options.window);
      return {
        typeId,
        typeName: types[index]?.name ?? "Unknown type",
        needed: options.needs.get(typeId) ?? 0,
        owned: owned[index]!,
        claimed,
        free: Math.max(0, owned[index]! - claimed),
        conflicts,
      };
    }),
  };
}
