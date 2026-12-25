import { v } from "convex/values";
import { mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireArborInternalContext } from "./lib/auth";
import { appError, withReportableErrors } from "./lib/errors";
import { lifecycleOf } from "./lib/inventoryLifecycle";
import { resolveInventoryItemByScan } from "./lib/rentalFulfillment";
import { cascadeLocationToDescendants } from "./inventoryItems";

/** One call moves at most this many units, so a transaction stays well inside Convex's write limits. */
export const MAX_BULK_ITEMS = 100;
const MAX_CONTAINMENT_HOPS = 1000;

/** Where a unit was before it moved: what an undo puts back. */
const placementValue = v.object({
  id: v.id("inventoryItems"),
  storageLocationId: v.optional(v.id("storageLocations")),
  containedInAssetId: v.optional(v.id("inventoryItems")),
});

const skippedValue = v.object({ id: v.id("inventoryItems"), reason: v.string() });

const bulkResultValue = v.object({
  moved: v.array(placementValue),
  skipped: v.array(skippedValue),
});

type Placement = { id: Id<"inventoryItems">; storageLocationId?: Id<"storageLocations">; containedInAssetId?: Id<"inventoryItems"> };
type Skipped = { id: Id<"inventoryItems">; reason: string };

type Target =
  | { kind: "location"; storageLocationId: Id<"storageLocations"> }
  | { kind: "container"; container: Doc<"inventoryItems"> };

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
 * nested in a case leaves it (it is now on the shelf), unless the case moves
 * in the same batch and carries it. Retired units are left alone.
 */
async function placeItems(
  ctx: MutationCtx,
  ids: Id<"inventoryItems">[],
  target: Target,
): Promise<{ moved: Placement[]; skipped: Skipped[] }> {
  const unique = dedupeBounded(ids);
  const loaded = await Promise.all(unique.map((id) => ctx.db.get(id)));
  const movable = new Set<Id<"inventoryItems">>();
  const skipped: Skipped[] = [];
  for (const [index, item] of loaded.entries()) {
    const id = unique[index]!;
    if (!item) skipped.push({ id, reason: "Item not found." });
    else if (lifecycleOf(item) === "retired") {
      skipped.push({ id, reason: `${itemLabel(item)} is retired. Reinstate it first.` });
    } else movable.add(id);
  }

  const moved: Placement[] = [];
  const now = Date.now();
  for (const item of loaded) {
    if (!item || !movable.has(item._id)) continue;
    const before: Placement = {
      id: item._id,
      storageLocationId: item.storageLocationId,
      containedInAssetId: item.containedInAssetId,
    };

    const carriedByCase = item.containedInAssetId ? movable.has(item.containedInAssetId) : false;

    if (target.kind === "container") {
      const { container } = target;
      if (await isInContainmentChain(ctx, container._id, item._id)) {
        skipped.push({
          id: item._id,
          reason:
            container._id === item._id
              ? `${itemLabel(item)} can't go inside itself.`
              : `${itemLabel(item)} holds ${itemLabel(container)}, so it can't go inside it.`,
        });
        continue;
      }
      if (!carriedByCase) {
        const storageLocationId = container.storageLocationId ?? item.storageLocationId;
        await ctx.db.patch(item._id, {
          containedInAssetId: container._id,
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
    moved.push(before);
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
 * the tag and files the unit there in one round trip.
 */
export const moveScanned = mutation({
  args: {
    raw: v.string(),
    storageLocationId: v.id("storageLocations"),
  },
  returns: v.union(
    v.object({ status: v.literal("not_found") }),
    v.object({ status: v.literal("skipped"), reason: v.string() }),
    v.object({
      status: v.literal("moved"),
      id: v.id("inventoryItems"),
      label: v.string(),
      previous: placementValue,
      alreadyThere: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.moveScanned", async () => {
      await requireLocation(ctx, args.storageLocationId);
      const scanned = await resolveInventoryItemByScan(ctx, args.raw);
      if (!scanned) return { status: "not_found" as const };
      const alreadyThere =
        scanned.storageLocationId === args.storageLocationId && !scanned.containedInAssetId;
      const result = await placeItems(ctx, [scanned._id], {
        kind: "location",
        storageLocationId: args.storageLocationId,
      });
      const previous = result.moved[0];
      if (!previous) {
        return { status: "skipped" as const, reason: result.skipped[0]?.reason ?? "Couldn't move it." };
      }
      return {
        status: "moved" as const,
        id: scanned._id,
        label: itemLabel(scanned),
        previous,
        alreadyThere,
      };
    });
  },
});

/** Undo a move: put units back where `moved` says they were. */
export const restorePlacement = mutation({
  args: { entries: v.array(placementValue) },
  returns: v.object({ restored: v.number() }),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryBulk.restorePlacement", async () => {
      if (args.entries.length > MAX_BULK_ITEMS) {
        appError("INVENTORY_BULK_TOO_MANY", `Change up to ${MAX_BULK_ITEMS} items at a time.`);
      }
      let restored = 0;
      const now = Date.now();
      for (const entry of args.entries) {
        const item = await ctx.db.get(entry.id);
        if (!item) continue;
        const container = entry.containedInAssetId ? await ctx.db.get(entry.containedInAssetId) : null;
        const nestable =
          container !== null && !(await isInContainmentChain(ctx, container._id, item._id));
        // A shelf that was deleted since is no longer a place to go back to.
        const shelf = entry.storageLocationId ? await ctx.db.get(entry.storageLocationId) : null;
        const storageLocationId = nestable
          ? (container.storageLocationId ?? shelf?._id)
          : (shelf?._id ?? undefined);
        await ctx.db.patch(item._id, {
          containedInAssetId: nestable ? container._id : undefined,
          storageLocationId,
          updatedAt: now,
        });
        await cascadeLocationToDescendants(ctx, item._id, storageLocationId);
        restored += 1;
      }
      return { restored };
    });
  },
});
