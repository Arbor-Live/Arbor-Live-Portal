import { v } from "convex/values";
import { mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireArborInternalContext } from "./lib/auth";
import { appError, withReportableErrors } from "./lib/errors";
import { lifecycleOf } from "./lib/inventoryLifecycle";
import { resolveInventoryItemByScan } from "./lib/rentalFulfillment";
import { resolveOutForItem } from "./lib/rentalOut";
import { cascadeLocationToDescendants } from "./inventoryItems";

/** One call moves at most this many units, so a transaction stays well inside Convex's write limits. */
export const MAX_BULK_ITEMS = 100;
const MAX_CONTAINMENT_HOPS = 1000;

/** Where a unit sits: its storage location and the container it is in. */
const slotValue = v.object({
  storageLocationId: v.optional(v.id("storageLocations")),
  containedInAssetId: v.optional(v.id("inventoryItems")),
});

/** One unit a move changed: where it was and where the move left it, so an undo can tell whether it is still there. */
const placedValue = v.object({
  id: v.id("inventoryItems"),
  before: slotValue,
  after: slotValue,
});

const skippedValue = v.object({ id: v.id("inventoryItems"), reason: v.string() });

const bulkResultValue = v.object({
  moved: v.array(placedValue),
  skipped: v.array(skippedValue),
});

type Slot = { storageLocationId?: Id<"storageLocations">; containedInAssetId?: Id<"inventoryItems"> };
type Placed = { id: Id<"inventoryItems">; before: Slot; after: Slot };
type Skipped = { id: Id<"inventoryItems">; reason: string };

type Target =
  | { kind: "location"; storageLocationId: Id<"storageLocations"> }
  | { kind: "container"; container: Doc<"inventoryItems"> };

function slotOf(item: Pick<Doc<"inventoryItems">, "storageLocationId" | "containedInAssetId">): Slot {
  return { storageLocationId: item.storageLocationId, containedInAssetId: item.containedInAssetId };
}

function sameSlot(a: Slot, b: Slot) {
  return (
    (a.storageLocationId ?? null) === (b.storageLocationId ?? null) &&
    (a.containedInAssetId ?? null) === (b.containedInAssetId ?? null)
  );
}

function itemLabel(item: Pick<Doc<"inventoryItems">, "assetId" | "serialNumber">) {
  return item.assetId ?? item.serialNumber ?? "This item";
}

function dedupeBounded(ids: Id<"inventoryItems">[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) appError("INVENTORY_BULK_EMPTY", "Pick at least one item.");
  if (unique.length > MAX_BULK_ITEMS) {
    appError("INVENTORY_BULK_TOO_MANY", `Change up to ${MAX_BULK_ITEMS} items at a time.`);
  }
  return unique;
}

/** True when `ancestorId` is `startId` or sits anywhere above it in the containment chain. */
async function isInContainmentChain(
  ctx: MutationCtx,
  startId: Id<"inventoryItems">,
  ancestorId: Id<"inventoryItems">,
) {
  let pointer: Id<"inventoryItems"> | undefined = startId;
  for (let hops = 0; pointer && hops <= MAX_CONTAINMENT_HOPS; hops += 1) {
    if (pointer === ancestorId) return true;
    const next: Doc<"inventoryItems"> | null = await ctx.db.get(pointer);
    pointer = next?.containedInAssetId;
  }
  return false;
}

/**
 * Put units in a storage location or inside a container. A unit that was
 * nested in a case leaves it (it is now on the shelf), unless the case really
 * moves in the same batch and carries it. A case refused as a cycle carries
 * nothing. Retired units are left alone.
 */
async function placeItems(
  ctx: MutationCtx,
  ids: Id<"inventoryItems">[],
  target: Target,
): Promise<{ moved: Placed[]; skipped: Skipped[] }> {
  const unique = dedupeBounded(ids);
  const loaded = await Promise.all(unique.map((id) => ctx.db.get(id)));
  const skipped: Skipped[] = [];
  const carriers = new Set<Id<"inventoryItems">>();
  for (const [index, item] of loaded.entries()) {
    const id = unique[index]!;
    if (!item) {
      skipped.push({ id, reason: "Item not found." });
    } else if (lifecycleOf(item) === "retired") {
      skipped.push({ id, reason: `${itemLabel(item)} is retired. Reinstate it first.` });
    } else if (target.kind === "container" && (await isInContainmentChain(ctx, target.container._id, id))) {
      skipped.push({
        id,
        reason:
          target.container._id === id
            ? `${itemLabel(item)} can't go inside itself.`
            : `${itemLabel(item)} holds ${itemLabel(target.container)}, so it can't go inside it.`,
      });
    } else {
      carriers.add(id);
    }
  }

  const movedIds: Id<"inventoryItems">[] = [];
  const now = Date.now();
  for (const item of loaded) {
    if (!item || !carriers.has(item._id)) continue;
    const carriedByCase = item.containedInAssetId ? carriers.has(item.containedInAssetId) : false;

    if (target.kind === "container") {
      if (!carriedByCase) {
        const storageLocationId = target.container.storageLocationId ?? item.storageLocationId;
        await ctx.db.patch(item._id, {
          containedInAssetId: target.container._id,
          storageLocationId,
          updatedAt: now,
        });
        await cascadeLocationToDescendants(ctx, item._id, storageLocationId);
      }
    } else {
      await ctx.db.patch(item._id, {
        storageLocationId: target.storageLocationId,
        containedInAssetId: carriedByCase ? item.containedInAssetId : undefined,
        updatedAt: now,
      });
      await cascadeLocationToDescendants(ctx, item._id, target.storageLocationId);
    }
    movedIds.push(item._id);
  }

  // Read the end state last: a case moving later in the batch can still shift its contents' location.
  const moved: Placed[] = [];
  for (const item of loaded) {
    if (!item || !movedIds.includes(item._id)) continue;
    const final = await ctx.db.get(item._id);
    moved.push({ id: item._id, before: slotOf(item), after: final ? slotOf(final) : slotOf(item) });
  }
  return { moved, skipped };
}

async function requireLocation(ctx: MutationCtx, id: Id<"storageLocations">) {
  const location = await ctx.db.get(id);
  if (!location) appError("INVENTORY_STORAGE_LOCATION_NOT_FOUND", "Storage location not found.");
  return location;
}

/** Move many units to one storage location in one step. */
export const moveMany = mutation({
  args: {
    ids: v.array(v.id("inventoryItems")),
    storageLocationId: v.id("storageLocations"),
  },
  returns: bulkResultValue,
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.moveMany", async () => {
      await requireLocation(ctx, args.storageLocationId);
      return await placeItems(ctx, args.ids, {
        kind: "location",
        storageLocationId: args.storageLocationId,
      });
    });
  },
});

/** Put many units inside one container; they take its location. */
export const putManyInContainer = mutation({
  args: {
    ids: v.array(v.id("inventoryItems")),
    containerId: v.id("inventoryItems"),
  },
  returns: bulkResultValue,
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.putManyInContainer", async () => {
      const container = await ctx.db.get(args.containerId);
      if (!container) appError("INVENTORY_CONTAINER_NOT_FOUND", "Container asset not found.");
      if (lifecycleOf(container) === "retired") {
        appError("INVENTORY_CONTAINER_RETIRED", `${itemLabel(container)} is retired and can't hold anything.`);
      }
      return await placeItems(ctx, args.ids, { kind: "container", container });
    });
  },
});

/**
 * Move mode: a tag was scanned while a storage location is selected. Resolves
 * the tag and files the unit there in one round trip. A unit that is already
 * there is reported and left alone, so there is nothing to undo.
 */
export const moveScanned = mutation({
  args: {
    raw: v.string(),
    storageLocationId: v.id("storageLocations"),
  },
  returns: v.union(
    v.object({ status: v.literal("not_found") }),
    v.object({ status: v.literal("skipped"), reason: v.string() }),
    v.object({ status: v.literal("already_there"), id: v.id("inventoryItems"), label: v.string() }),
    v.object({
      status: v.literal("moved"),
      id: v.id("inventoryItems"),
      label: v.string(),
      entry: placedValue,
      /** The rental it is still out on: only its home changed, the return is processed on the event. */
      outOnRental: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.moveScanned", async () => {
      await requireLocation(ctx, args.storageLocationId);
      const scanned = await resolveInventoryItemByScan(ctx, args.raw);
      if (!scanned) return { status: "not_found" as const };
      const label = itemLabel(scanned);
      if (lifecycleOf(scanned) === "retired") {
        return { status: "skipped" as const, reason: `${label} is retired. Reinstate it first.` };
      }
      if (scanned.storageLocationId === args.storageLocationId && !scanned.containedInAssetId) {
        return { status: "already_there" as const, id: scanned._id, label };
      }
      const result = await placeItems(ctx, [scanned._id], {
        kind: "location",
        storageLocationId: args.storageLocationId,
      });
      const entry = result.moved[0];
      if (!entry) {
        return { status: "skipped" as const, reason: result.skipped[0]?.reason ?? "Couldn't move it." };
      }
      const { out } = await resolveOutForItem(ctx, scanned);
      return { status: "moved" as const, id: scanned._id, label, entry, outOnRental: out?.eventTitle };
    });
  },
});

/**
 * Undo a move. A unit goes back only if it still sits where the move left it;
 * one that was moved again, retired or deleted since is left alone and
 * reported. Every entry is judged before any is undone, so a case and its
 * contents restore in either order. A container that is retired now is not
 * nested into: the unit goes back on its old shelf.
 */
export const restorePlacement = mutation({
  args: { entries: v.array(placedValue) },
  returns: v.object({
    restored: v.array(v.id("inventoryItems")),
    skipped: v.array(skippedValue),
  }),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.restorePlacement", async () => {
      if (args.entries.length > MAX_BULK_ITEMS) {
        appError("INVENTORY_BULK_TOO_MANY", `Change up to ${MAX_BULK_ITEMS} items at a time.`);
      }
      const entries = [...new Map(args.entries.map((entry) => [entry.id, entry])).values()];
      const current = await Promise.all(entries.map((entry) => ctx.db.get(entry.id)));
      const skipped: Skipped[] = [];
      const plan: { entry: Placed; item: Doc<"inventoryItems"> }[] = [];
      for (const [index, entry] of entries.entries()) {
        const item = current[index];
        if (!item) skipped.push({ id: entry.id, reason: "It was deleted since, so there is nothing to put back." });
        else if (lifecycleOf(item) === "retired") {
          skipped.push({ id: entry.id, reason: `${itemLabel(item)} is retired now, so it stays as is.` });
        } else if (!sameSlot(slotOf(item), entry.after)) {
          skipped.push({ id: entry.id, reason: `${itemLabel(item)} was moved again since, so it stays where it is.` });
        } else plan.push({ entry, item });
      }

      // A container goes back before what it holds, so its location cascade can't undo a unit restored first.
      const planIds = new Set(plan.map(({ entry }) => entry.id));
      const depthOf = (entry: Placed) => {
        let depth = 0;
        let pointer = entry.before.containedInAssetId;
        const seen = new Set<Id<"inventoryItems">>();
        while (pointer && planIds.has(pointer) && !seen.has(pointer)) {
          seen.add(pointer);
          depth += 1;
          pointer = plan.find((candidate) => candidate.entry.id === pointer)?.entry.before.containedInAssetId;
        }
        return depth;
      };
      const ordered = [...plan].sort((a, b) => depthOf(a.entry) - depthOf(b.entry));

      const restored: Id<"inventoryItems">[] = [];
      const now = Date.now();
      for (const { entry, item } of ordered) {
        const container = entry.before.containedInAssetId ? await ctx.db.get(entry.before.containedInAssetId) : null;
        const nestable =
          container !== null &&
          lifecycleOf(container) !== "retired" &&
          !(await isInContainmentChain(ctx, container._id, item._id));
        // A shelf that was deleted since is no longer a place to go back to.
        const shelf = entry.before.storageLocationId ? await ctx.db.get(entry.before.storageLocationId) : null;
        const target: Slot = {
          containedInAssetId: nestable ? container._id : undefined,
          storageLocationId: nestable ? (container.storageLocationId ?? shelf?._id) : shelf?._id,
        };
        const fresh = await ctx.db.get(item._id);
        if (fresh && !sameSlot(slotOf(fresh), target)) {
          await ctx.db.patch(item._id, { ...target, updatedAt: now });
          await cascadeLocationToDescendants(ctx, item._id, target.storageLocationId);
        }
        // Count it only if something about it really changed, whether by its own patch or its case's.
        const final = await ctx.db.get(item._id);
        if (final && !sameSlot(slotOf(final), slotOf(item))) restored.push(item._id);
        else {
          skipped.push({
            id: item._id,
            reason: entry.before.containedInAssetId
              ? `${itemLabel(item)} stays with its case.`
              : `${itemLabel(item)} is already there.`,
          });
        }
      }
      return { restored, skipped };
    });
  },
});
