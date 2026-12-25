import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { isArborInternalViewer, requireArborInternalContext, requireAuth } from "./lib/auth";
import {
  FILTER_SCAN_WINDOW,
  isActiveFilter,
  listFilter,
  matchesListFilter,
  type ListFilter,
} from "./lib/listFilters";
import { assetIdLookupCandidates, canonicalizeAssetIdTag } from "./lib/assetScan";
import { findItemByOldAssetId, resolveInventoryItemByScan } from "./lib/rentalFulfillment";
import { listOutOnRental, resolveOutForItem, type OutOnRental } from "./lib/rentalOut";
import { appError, withReportableErrors } from "./lib/errors";
import {
  inventoryLifecycleValue,
  lifecycleOf,
  listPreviousAssetIds,
  refreshItemSearchText,
  retirementReasonValue,
} from "./lib/inventoryLifecycle";

const MAX_LIST_LIMIT = 2000;
const MAX_ASSET_ID_LIMIT = 5000;
const MAX_BATCH_ITEMS = 200;
const MAX_CONTAINMENT_DESCENDANTS = 5000;

/** Items without a tag sort/display by serial. */
function itemSortKey(item: { assetId?: string; serialNumber?: string }): string {
  return item.assetId ?? item.serialNumber ?? "";
}

/** A tag is taken by a live item or kept as another item's old tag. */
async function assertAssetIdAvailable(
  ctx: MutationCtx,
  assetId: string,
  selfId?: Id<"inventoryItems">,
) {
  const existing = await ctx.db
    .query("inventoryItems")
    .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
    .unique();
  if (existing && existing._id !== selfId) {
    appError("INVENTORY_ASSET_ID_EXISTS", `Asset ID already exists: ${assetId}`);
  }
  const alias = await ctx.db
    .query("inventoryAssetIdAliases")
    .withIndex("by_assetId", (q) => q.eq("assetId", assetId))
    .first();
  const owner = alias && alias.inventoryItemId !== selfId ? await ctx.db.get(alias.inventoryItemId) : null;
  if (owner) {
    appError(
      "INVENTORY_ASSET_ID_RETIRED",
      `${assetId} is an old tag of ${owner.assetId ?? owner.serialNumber ?? "another item"}, so it can't be reused.`,
    );
  }
}

export async function cascadeLocationToDescendants(
  ctx: MutationCtx,
  rootItemId: Id<"inventoryItems">,
  storageLocationId: Id<"storageLocations"> | undefined,
) {
  const visited = new Set<string>([rootItemId]);
  const queue: Id<"inventoryItems">[] = [rootItemId];
  while (queue.length > 0) {
    const currentId = queue.shift()!;
    const children = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", currentId))
      .collect();

    for (const child of children) {
      // A containment cycle (A in B, B in A) would otherwise loop forever.
      if (visited.has(child._id)) continue;
      visited.add(child._id);
      // `visited` is seeded with the root, so subtract it before comparing.
      if (visited.size - 1 > MAX_CONTAINMENT_DESCENDANTS) {
        throw new Error(
          `Containment cascade exceeded ${MAX_CONTAINMENT_DESCENDANTS} items (possible cycle) at ${child._id}.`,
        );
      }
      await ctx.db.patch(child._id, {
        storageLocationId,
        updatedAt: Date.now(),
      });
      queue.push(child._id);
    }
  }
}

/**
 * List hydration: type + location + parent container only.
 * Do not fan out a per-row `by_containedInAssetId` query — that was O(page)
 * Database I/O on every inventory list subscription. Children are derived on
 * the client from `listSummaries` (which includes `containedInAssetId`).
 */
async function hydrateInventoryItems(ctx: QueryCtx, items: Doc<"inventoryItems">[]) {
  const typeIds = Array.from(new Set(items.map((item) => item.typeId)));
  const locationIds = Array.from(
    new Set(
      items
        .map((item) => item.storageLocationId)
        .filter((id): id is Id<"storageLocations"> => Boolean(id)),
    ),
  );
  const containerIds = Array.from(
    new Set(
      items
        .map((item) => item.containedInAssetId)
        .filter((id): id is Id<"inventoryItems"> => Boolean(id)),
    ),
  );

  const [types, locations, containers] = await Promise.all([
    Promise.all(typeIds.map((id) => ctx.db.get(id))),
    Promise.all(locationIds.map((id) => ctx.db.get(id))),
    Promise.all(containerIds.map((id) => ctx.db.get(id))),
  ]);

  const typeById = new Map(typeIds.map((id, index) => [id, types[index] ?? null]));
  const locationById = new Map(locationIds.map((id, index) => [id, locations[index] ?? null]));
  const containerById = new Map(containerIds.map((id, index) => [id, containers[index] ?? null]));

  return items.map((item) => ({
    ...item,
    type: typeById.get(item.typeId) ?? null,
    location: item.storageLocationId ? (locationById.get(item.storageLocationId) ?? null) : null,
    containedInAsset: item.containedInAssetId
      ? (containerById.get(item.containedInAssetId) ?? null)
      : null,
    containedAssets: [] as Doc<"inventoryItems">[],
  }));
}

type InventoryItemFilters = {
  search?: string;
  category?: ListFilter;
  type?: ListFilter;
  location?: ListFilter;
  container?: ListFilter;
  tag?: ListFilter;
  lifecycle?: ListFilter;
  damage?: ListFilter;
  out?: ListFilter;
};

/**
 * `location` uses `"none"` for unassigned; `container`, `tag` and `damage`
 * (`open` / `none`) are yes/no chips; `lifecycle` absent on a row is `active`;
 * `out` (`out` / `in`) is whether a rental has it right now.
 */
function matchesInventoryFilters(
  item: Doc<"inventoryItems"> & {
    type: { category: string; model: string; name: string } | null;
  },
  args: InventoryItemFilters,
  outOn: ReadonlyMap<Id<"inventoryItems">, OutOnRental>,
) {
  if (!item.type) return false;
  if (!matchesListFilter(args.category, [item.type.category])) return false;
  if (!matchesListFilter(args.type, [item.typeId])) return false;
  if (!matchesListFilter(args.location, [item.storageLocationId ?? "none"])) return false;
  if (!matchesListFilter(args.container, [item.containedInAssetId ? "inside" : "top"])) return false;
  if (!matchesListFilter(args.tag, [item.assetId ? "tagged" : "serial_only"])) return false;
  if (!matchesListFilter(args.lifecycle, [lifecycleOf(item)])) return false;
  if (!matchesListFilter(args.damage, [(item.openDamageCount ?? 0) > 0 ? "open" : "none"])) return false;
  if (!matchesListFilter(args.out, [outOn.has(item._id) ? "out" : "in"])) return false;
  const loweredSearch = args.search?.trim().toLowerCase();
  if (!loweredSearch) return true;
  return (
    (item.searchText ?? "").includes(loweredSearch) ||
    (item.assetId ?? "").toLowerCase().includes(loweredSearch) ||
    (item.serialNumber ?? "").toLowerCase().includes(loweredSearch) ||
    item.type.model.toLowerCase().includes(loweredSearch) ||
    item.type.name.toLowerCase().includes(loweredSearch)
  );
}

/**
 * Paginated inventory list for the items manager.
 *
 * None of the filters can use an items-table index (category lives on the
 * type; search spans assetId, serial, and type fields). Filtering the paginated
 * page hid newer rows — same failure inventoryTypes.list had. Filtered reads
 * scan the table a `FILTER_SCAN_WINDOW` at a time on the client's cursor,
 * filter with light type lookups, then hydrate only the matches
 * (type/location/parent — not per-row children). Unfiltered reads still
 * paginate normally.
 *
 * Each filter is a filter-bar chip (`is` / `is not` any of several values).
 */
export const list = query({
  args: {
    paginationOpts: paginationOptsValidator,
    search: v.optional(v.string()),
    category: listFilter,
    type: listFilter,
    location: listFilter,
    container: listFilter,
    tag: listFilter,
    lifecycle: listFilter,
    damage: listFilter,
    out: listFilter,
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);

    const hasInMemoryFilter =
      Boolean(args.search?.trim()) ||
      [
        args.category,
        args.type,
        args.location,
        args.container,
        args.tag,
        args.lifecycle,
        args.damage,
        args.out,
      ].some(isActiveFilter);
    // Rentals belong to staff; everyone else sees every unit as in.
    const outOn: ReadonlyMap<Id<"inventoryItems">, OutOnRental> =
      isActiveFilter(args.out) && (await isArborInternalViewer(ctx)) ? (await listOutOnRental(ctx)).out : new Map();

    if (hasInMemoryFilter) {
      const scanned = await ctx.db
        .query("inventoryItems")
        .paginate({ ...args.paginationOpts, numItems: FILTER_SCAN_WINDOW });
      const typeIds = Array.from(new Set(scanned.page.map((item) => item.typeId)));
      const types = await Promise.all(typeIds.map((id) => ctx.db.get(id)));
      const typeById = new Map(typeIds.map((id, index) => [id, types[index] ?? null]));

      const matched = scanned.page
        .filter((item) =>
          matchesInventoryFilters({ ...item, type: typeById.get(item.typeId) ?? null }, args, outOn),
        )
        .sort((a, b) => itemSortKey(a).localeCompare(itemSortKey(b)));

      const page = await hydrateInventoryItems(ctx, matched);
      return { ...scanned, page };
    }

    const result = await ctx.db.query("inventoryItems").paginate(args.paginationOpts);
    const hydrated = await hydrateInventoryItems(ctx, result.page);
    const page = hydrated
      .filter((item) => matchesInventoryFilters(item, args, outOn))
      .sort((a, b) => itemSortKey(a).localeCompare(itemSortKey(b)));
    return { ...result, page };
  },
});

/**
 * Light rows for pickers/filters (packages manager). Bounded — not a full catalog dump.
 */
export const listSummaries = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const limit = Math.min(Math.max(args.limit ?? 1000, 1), MAX_LIST_LIMIT);
    const items = await ctx.db.query("inventoryItems").take(limit);
    const typeIds = Array.from(new Set(items.map((item) => item.typeId)));
    const types = await Promise.all(typeIds.map((id) => ctx.db.get(id)));
    const typeById = new Map(typeIds.map((id, index) => [id, types[index] ?? null]));

    return items
      .map((item) => ({
        _id: item._id,
        assetId: item.assetId,
        serialNumber: item.serialNumber,
        typeId: item.typeId,
        containedInAssetId: item.containedInAssetId,
        lifecycle: lifecycleOf(item),
        type: typeById.get(item.typeId) ?? null,
      }))
      .sort((a, b) => itemSortKey(a).localeCompare(itemSortKey(b)));
  },
});

/** Cheap assetId → id map for CSV import / duplicate checks. */
export const listAssetIds = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const limit = Math.min(Math.max(args.limit ?? MAX_ASSET_ID_LIMIT, 1), MAX_ASSET_ID_LIMIT);
    const items = await ctx.db.query("inventoryItems").take(limit);
    return items.map((item) => ({
      _id: item._id,
      assetId: item.assetId,
    }));
  },
});

/** Tags units used to carry before a relabel. They stay reserved, so a "next free tag" must skip them too. */
export const listAssetIdAliases = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const aliases = await ctx.db.query("inventoryAssetIdAliases").take(MAX_ASSET_ID_LIMIT);
    return aliases.map((alias) => alias.assetId);
  },
});

export const create = mutation({
  args: {
    assetId: v.optional(v.string()),
    serialNumber: v.optional(v.string()),
    typeId: v.id("inventoryTypes"),
    storageLocationId: v.optional(v.id("storageLocations")),
    containedInAssetId: v.optional(v.id("inventoryItems")),
    condition: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.create", async () => {
    const assetId = args.assetId ? canonicalizeAssetIdTag(args.assetId) : "";
    if (!assetId && !args.serialNumber?.trim()) {
      appError("INVENTORY_IDENTITY_REQUIRED", "Add an Asset ID or Serial Number.");
    }
    if (assetId) await assertAssetIdAvailable(ctx, assetId);

    const type = await ctx.db.get(args.typeId);
    if (!type) appError("INVENTORY_TYPE_NOT_FOUND", "Inventory type not found.");

    if (args.storageLocationId) {
      const location = await ctx.db.get(args.storageLocationId);
      if (!location) appError("INVENTORY_STORAGE_LOCATION_NOT_FOUND", "Storage location not found.");
    }
    let inheritedContainerLocationId: Id<"storageLocations"> | undefined;
    if (args.containedInAssetId) {
      const container = await ctx.db.get(args.containedInAssetId);
      if (!container) appError("INVENTORY_CONTAINER_NOT_FOUND", "Container asset not found.");
      inheritedContainerLocationId = container.storageLocationId;
    }
    const effectiveStorageLocationId = inheritedContainerLocationId ?? args.storageLocationId;

    const now = Date.now();
    const id = await ctx.db.insert("inventoryItems", {
      assetId: assetId || undefined,
      serialNumber: args.serialNumber?.trim(),
      typeId: args.typeId,
      storageLocationId: effectiveStorageLocationId,
      containedInAssetId: args.containedInAssetId,
      condition: args.condition?.trim() || undefined,
      notes: args.notes?.trim(),
      createdAt: now,
      updatedAt: now,
    });
    await refreshItemSearchText(ctx, id);
    return id;
    });
  },
});

/**
 * Create multiple inventory items of one type in a single atomic mutation
 * (create-asset wizard). Containment is referenced by assetId so sibling tags
 * can nest inside each other before any of them exist in the DB. Items may omit
 * an Asset ID (serial-only), but then cannot declare or be referenced by
 * containment, since edges are keyed by tag.
 *
 * Each item may declare its container either directly (`containedInAssetId`) or
 * via `contains` on another item; both express the same relationship and must
 * agree. Containers/children may be items being created in this batch or
 * existing items (resolved through the same scan candidates as the scanner).
 * Cycles and "one container per child" conflicts are rejected up front.
 */
export const createMany = mutation({
  args: {
    typeId: v.id("inventoryTypes"),
    items: v.array(
      v.object({
        assetId: v.optional(v.string()),
        serialNumber: v.optional(v.string()),
        storageLocationId: v.optional(v.id("storageLocations")),
        containedInAssetId: v.optional(v.string()),
        condition: v.optional(v.string()),
        notes: v.optional(v.string()),
        contains: v.optional(v.array(v.string())),
      }),
    ),
  },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.createMany", async () => {
    if (args.items.length === 0) return { created: 0 };
    if (args.items.length > MAX_BATCH_ITEMS) {
      appError("INVENTORY_BATCH_LIMIT", `Cannot create more than ${MAX_BATCH_ITEMS} items at once.`);
    }
    const type = await ctx.db.get(args.typeId);
    if (!type) appError("INVENTORY_TYPE_NOT_FOUND", "Inventory type not found.");

    // 1. Validate fields, reject duplicate assetIds within the batch and in the DB.
    const normalizedItems = args.items.map((item) => ({
      ...item,
      assetId: item.assetId ? canonicalizeAssetIdTag(item.assetId) : undefined,
      serialNumber: item.serialNumber?.trim(),
      condition: item.condition?.trim() || undefined,
      notes: item.notes?.trim(),
      containedInAssetId: item.containedInAssetId
        ? canonicalizeAssetIdTag(item.containedInAssetId)
        : undefined,
      contains: item.contains?.map((entry) => canonicalizeAssetIdTag(entry)).filter(Boolean),
    }));
    const seen = new Set<string>();
    for (const item of normalizedItems) {
      if (item.storageLocationId) {
        const location = await ctx.db.get(item.storageLocationId);
        if (!location) appError("INVENTORY_STORAGE_LOCATION_NOT_FOUND", "Storage location not found.");
      }
      if (!item.assetId && !item.serialNumber) {
        appError("INVENTORY_BATCH_IDENTITY_REQUIRED", "Every asset needs an Asset ID or Serial Number.");
      }
      if (!item.assetId) continue;
      const key = item.assetId.toLowerCase();
      if (seen.has(key)) {
        appError("INVENTORY_BATCH_DUPLICATE_ASSET_ID", `Duplicate asset ID in batch: ${item.assetId}`);
      }
      seen.add(key);
      await assertAssetIdAvailable(ctx, item.assetId);
    }

    // 2. Insert all items without containment, remembering in-batch ids.
    const now = Date.now();
    const insertedIds: Id<"inventoryItems">[] = [];
    const idByAssetId = new Map<string, Id<"inventoryItems">>();
    const inBatchIds = new Set<Id<"inventoryItems">>();
    const ownLocationById = new Map<Id<"inventoryItems">, Id<"storageLocations"> | undefined>();
    for (const item of normalizedItems) {
      const id = await ctx.db.insert("inventoryItems", {
        assetId: item.assetId,
        serialNumber: item.serialNumber,
        typeId: args.typeId,
        storageLocationId: item.storageLocationId,
        containedInAssetId: undefined,
        condition: item.condition,
        notes: item.notes,
        createdAt: now,
        updatedAt: now,
      });
      insertedIds.push(id);
      if (item.assetId) idByAssetId.set(item.assetId.toLowerCase(), id);
      ownLocationById.set(id, item.storageLocationId);
      inBatchIds.add(id);
    }

    // 3. Collapse containment declarations into a single child → container map.
    const childKeyToContainerKey = new Map<string, string>();
    const setEdge = (childRaw: string, containerRaw: string) => {
      const child = canonicalizeAssetIdTag(childRaw);
      const container = canonicalizeAssetIdTag(containerRaw);
      if (!child || !container) return;
      if (child.toLowerCase() === container.toLowerCase()) {
        appError("INVENTORY_ASSET_SELF_CONTAIN", "An asset cannot contain itself.");
      }
      const previous = childKeyToContainerKey.get(child.toLowerCase());
      if (previous && previous !== container.toLowerCase()) {
        appError("INVENTORY_ASSET_TWO_CONTAINERS", `Asset "${child}" is assigned to two containers.`);
      }
      childKeyToContainerKey.set(child.toLowerCase(), container.toLowerCase());
    };
    for (const item of normalizedItems) {
      // Containment is referenced by tag, so both sides of an edge need an ID.
      const label = item.assetId ?? item.serialNumber ?? "asset";
      if (item.containedInAssetId && !item.assetId) {
        appError(
          "INVENTORY_NESTING_ASSET_ID_REQUIRED",
          `“${label}” needs an Asset ID before it can be placed inside another asset.`,
        );
      }
      if ((item.contains?.length ?? 0) > 0 && !item.assetId) {
        appError(
          "INVENTORY_CONTAIN_ASSET_ID_REQUIRED",
          `“${label}” needs an Asset ID before it can contain other assets.`,
        );
      }
      if (item.containedInAssetId) setEdge(item.assetId!, item.containedInAssetId);
      for (const childRef of item.contains ?? []) setEdge(childRef, item.assetId!);
    }

    // 4. Resolve every edge to an _id (in-batch first, then existing items).
    const existingByKey = new Map<string, Doc<"inventoryItems"> | null>();
    const findExisting = async (raw: string): Promise<Doc<"inventoryItems"> | null> => {
      for (const candidate of assetIdLookupCandidates(raw)) {
        const key = candidate.toLowerCase();
        const cached = existingByKey.get(key);
        if (cached !== undefined) {
          if (cached) return cached;
        } else {
          const found = await ctx.db
            .query("inventoryItems")
            .withIndex("by_assetId", (q) => q.eq("assetId", candidate))
            .unique();
          existingByKey.set(key, found ?? null);
          if (found) return found;
        }
      }
      return null;
    };
    const resolvedEdges: { childId: Id<"inventoryItems">; containerId: Id<"inventoryItems"> }[] =
      [];
    for (const [childKey, containerKey] of childKeyToContainerKey) {
      const childId = idByAssetId.get(childKey) ?? (await findExisting(childKey))?._id;
      const containerId =
        idByAssetId.get(containerKey) ?? (await findExisting(containerKey))?._id;
      if (!childId) appError("INVENTORY_BATCH_ASSET_NOT_FOUND", `Referenced asset not found: ${childKey}`);
      if (!containerId) {
        appError("INVENTORY_BATCH_CONTAINER_NOT_FOUND", `Container asset not found: ${containerKey}`);
      }
      resolvedEdges.push({ childId, containerId });
    }

    // 5. Cycle check — following parent pointers upward from a container must
    //    never reach the child being nested inside it.
    const containerIdByChildId = new Map<Id<"inventoryItems">, Id<"inventoryItems">>();
    for (const edge of resolvedEdges) containerIdByChildId.set(edge.childId, edge.containerId);
    for (const edge of resolvedEdges) {
      let pointer: Id<"inventoryItems"> | undefined = edge.containerId;
      let hops = 0;
      while (pointer) {
        if (pointer === edge.childId) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        if (++hops > MAX_BATCH_ITEMS) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        const next: Id<"inventoryItems"> | undefined =
          containerIdByChildId.get(pointer) ?? (await ctx.db.get(pointer))?.containedInAssetId;
        pointer = next;
      }
    }

    // 6. Effective storage location: a contained item inherits its container's
    //    location (same semantics as create/update), following chains in-batch
    //    and across existing items.
    const finalLocationMemo = new Map<Id<"inventoryItems">, Id<"storageLocations"> | undefined>();
    const finalLocation = async (
      id: Id<"inventoryItems">,
    ): Promise<Id<"storageLocations"> | undefined> => {
      const cached = finalLocationMemo.get(id);
      if (cached !== undefined) return cached;
      finalLocationMemo.set(id, undefined);
      const containerId = containerIdByChildId.get(id);
      let location: Id<"storageLocations"> | undefined;
      if (containerId) {
        location = await finalLocation(containerId);
      } else if (inBatchIds.has(id)) {
        location = ownLocationById.get(id);
      } else {
        const doc = await ctx.db.get(id);
        location = doc?.containedInAssetId
          ? await finalLocation(doc.containedInAssetId)
          : doc?.storageLocationId;
      }
      finalLocationMemo.set(id, location);
      return location;
    };

    // 7. Apply containment + effective locations to every item touched.
    for (const [index, item] of normalizedItems.entries()) {
      const id = insertedIds[index]!;
      await ctx.db.patch(id, {
        containedInAssetId: containerIdByChildId.get(id),
        storageLocationId: await finalLocation(id),
        updatedAt: Date.now(),
      });
    }
    for (const edge of resolvedEdges) {
      if (inBatchIds.has(edge.childId)) continue;
      await ctx.db.patch(edge.childId, {
        containedInAssetId: edge.containerId,
        storageLocationId: await finalLocation(edge.childId),
        updatedAt: Date.now(),
      });
    }

    // 8. Propagate locations to descendants of everything we re-parented.
    const cascadeTargets = new Set<Id<"inventoryItems">>();
    for (const edge of resolvedEdges) {
      cascadeTargets.add(edge.childId);
      cascadeTargets.add(edge.containerId);
    }
    for (const id of cascadeTargets) {
      await cascadeLocationToDescendants(ctx, id, await finalLocation(id));
    }
    for (const id of insertedIds) await refreshItemSearchText(ctx, id);

    return { created: normalizedItems.length };
    });
  },
});

export const update = mutation({
  args: {
    id: v.id("inventoryItems"),
    assetId: v.optional(v.string()),
    serialNumber: v.optional(v.string()),
    typeId: v.id("inventoryTypes"),
    storageLocationId: v.optional(v.id("storageLocations")),
    containedInAssetId: v.optional(v.id("inventoryItems")),
    condition: v.optional(v.string()),
    notes: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.update", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");

    const assetId = args.assetId ? canonicalizeAssetIdTag(args.assetId) : "";
    if (!assetId && !args.serialNumber?.trim()) {
      appError("INVENTORY_IDENTITY_REQUIRED", "Add an Asset ID or Serial Number.");
    }
    if (assetId) await assertAssetIdAvailable(ctx, assetId, args.id);

    const type = await ctx.db.get(args.typeId);
    if (!type) appError("INVENTORY_TYPE_NOT_FOUND", "Inventory type not found.");

    if (args.storageLocationId) {
      const location = await ctx.db.get(args.storageLocationId);
      if (!location) appError("INVENTORY_STORAGE_LOCATION_NOT_FOUND", "Storage location not found.");
    }
    if (args.containedInAssetId === args.id) {
      appError("INVENTORY_SELF_CONTAIN", "Asset cannot contain itself.");
    }
    let inheritedContainerLocationId: Id<"storageLocations"> | undefined;
    if (args.containedInAssetId) {
      const container = await ctx.db.get(args.containedInAssetId);
      if (!container) appError("INVENTORY_CONTAINER_NOT_FOUND", "Container asset not found.");
      inheritedContainerLocationId = container.storageLocationId;
      let pointer: Id<"inventoryItems"> | undefined = args.containedInAssetId;
      while (pointer) {
        if (pointer === args.id) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        const next: Doc<"inventoryItems"> | null = await ctx.db.get(pointer);
        pointer = next?.containedInAssetId;
      }
    }
    const effectiveStorageLocationId = inheritedContainerLocationId ?? args.storageLocationId;

    await ctx.db.patch(args.id, {
      assetId: assetId || undefined,
      serialNumber: args.serialNumber?.trim(),
      typeId: args.typeId,
      storageLocationId: effectiveStorageLocationId,
      containedInAssetId: args.containedInAssetId,
      condition: args.condition?.trim() || undefined,
      notes: args.notes?.trim(),
      updatedAt: Date.now(),
    });

    await cascadeLocationToDescendants(ctx, args.id, effectiveStorageLocationId);
    await refreshItemSearchText(ctx, args.id);
    });
  },
});

export const remove = mutation({
  args: { id: v.id("inventoryItems") },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.remove", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");
    const children = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", args.id))
      .first();
    if (children) {
      appError("INVENTORY_ITEM_HAS_CHILDREN", "Cannot delete an asset that contains other assets.");
    }
    // Deleting frees its old tags; its lifecycle history goes with it. Both
    // are per-item and small, so every row goes in this transaction.
    for await (const alias of ctx.db
      .query("inventoryAssetIdAliases")
      .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", args.id))) {
      await ctx.db.delete(alias._id);
    }
    for await (const entry of ctx.db
      .query("inventoryItemHistory")
      .withIndex("by_inventoryItemId_and_at", (q) => q.eq("inventoryItemId", args.id))) {
      await ctx.db.delete(entry._id);
    }
    await ctx.db.delete(args.id);
    });
  },
});

export const setContainer = mutation({
  args: {
    id: v.id("inventoryItems"),
    containedInAssetId: v.optional(v.id("inventoryItems")),
  },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.setContainer", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");
    if (args.containedInAssetId === args.id) {
      appError("INVENTORY_SELF_CONTAIN", "Asset cannot contain itself.");
    }
    let inheritedContainerLocationId: Id<"storageLocations"> | undefined;
    if (args.containedInAssetId) {
      const container = await ctx.db.get(args.containedInAssetId);
      if (!container) appError("INVENTORY_CONTAINER_NOT_FOUND", "Container asset not found.");
      inheritedContainerLocationId = container.storageLocationId;
      let pointer: Id<"inventoryItems"> | undefined = args.containedInAssetId;
      while (pointer) {
        if (pointer === args.id) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        const next: Doc<"inventoryItems"> | null = await ctx.db.get(pointer);
        pointer = next?.containedInAssetId;
      }
    }
    await ctx.db.patch(args.id, {
      containedInAssetId: args.containedInAssetId,
      storageLocationId: inheritedContainerLocationId ?? existing.storageLocationId,
      updatedAt: Date.now(),
    });

    await cascadeLocationToDescendants(
      ctx,
      args.id,
      inheritedContainerLocationId ?? existing.storageLocationId,
    );
    });
  },
});

/**
 * Replace the full set of assets contained inside `containerId` (the "Contains"
 * editor). Removed children are un-nested but keep their location; added
 * children inherit the container's location. Cycle-safe like update/setContainer.
 */
export const replaceContainedAssets = mutation({
  args: {
    containerId: v.id("inventoryItems"),
    childIds: v.array(v.id("inventoryItems")),
  },
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    return await withReportableErrors("inventoryItems.replaceContainedAssets", async () => {
    const container = await ctx.db.get(args.containerId);
    if (!container) appError("INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");

    const childIds = Array.from(new Set(args.childIds));
    if (childIds.includes(args.containerId)) {
      appError("INVENTORY_ASSET_SELF_CONTAIN", "An asset cannot contain itself.");
    }

    for (const childId of childIds) {
      const child = await ctx.db.get(childId);
      if (!child) appError("INVENTORY_ITEM_NOT_FOUND", "Inventory item not found.");
    }

    const currentChildren = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", args.containerId))
      .take(MAX_BATCH_ITEMS);
    const currentIds = new Set(currentChildren.map((child) => child._id));

    for (const child of currentChildren) {
      if (childIds.includes(child._id)) continue;
      await ctx.db.patch(child._id, {
        containedInAssetId: undefined,
        updatedAt: Date.now(),
      });
      await cascadeLocationToDescendants(ctx, child._id, child.storageLocationId);
    }

    for (const childId of childIds) {
      if (currentIds.has(childId)) continue;
      let pointer: Id<"inventoryItems"> | undefined = container.containedInAssetId;
      let hops = 0;
      while (pointer) {
        if (pointer === childId) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        if (++hops > MAX_BATCH_ITEMS) {
          appError("INVENTORY_CONTAINMENT_CYCLE", "Cannot create cyclical asset containment.");
        }
        const next = await ctx.db.get(pointer);
        pointer = next?.containedInAssetId;
      }
      await ctx.db.patch(childId, {
        containedInAssetId: args.containerId,
        storageLocationId: container.storageLocationId,
        updatedAt: Date.now(),
      });
      await cascadeLocationToDescendants(ctx, childId, container.storageLocationId);
    }
    });
  },
});

/**
 * Direct children of a container, hydrated with type/location (Contains editor).
 * Bounded like listSummaries.
 */
/**
 * One item, hydrated like a list row, for the items side panel. Takes a plain
 * string so a stale or mistyped `?item=` link reads as "not found".
 */
export const get = query({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const id = ctx.db.normalizeId("inventoryItems", args.id);
    if (!id) return null;
    const item = await ctx.db.get(id);
    if (!item) return null;
    const [row] = await hydrateInventoryItems(ctx, [item]);
    if (!row) return null;
    const [previousAssetIds, replacement] = await Promise.all([
      listPreviousAssetIds(ctx, item._id),
      item.retirement?.replacementItemId ? ctx.db.get(item.retirement.replacementItemId) : null,
    ]);
    const resolved = (await isArborInternalViewer(ctx)) ? await resolveOutForItem(ctx, item) : null;
    return {
      ...row,
      lifecycle: lifecycleOf(item),
      outOnRental: resolved?.out ?? null,
      outInCase: resolved?.inOutCase ?? null,
      previousAssetIds,
      replacementItem: replacement
        ? { _id: replacement._id, assetId: replacement.assetId, serialNumber: replacement.serialNumber }
        : null,
    };
  },
});

const MIN_ITEM_SEARCH_CHARS = 2;
const MAX_ITEM_SEARCH_RESULTS = 20;

const itemSearchResultValue = v.object({
  _id: v.id("inventoryItems"),
  assetId: v.optional(v.string()),
  serialNumber: v.optional(v.string()),
  typeName: v.string(),
  typeModel: v.optional(v.string()),
  manufacturer: v.optional(v.string()),
  lifecycle: inventoryLifecycleValue,
  retirementReason: v.optional(retirementReasonValue),
  openDamageCount: v.number(),
  locationPath: v.optional(v.string()),
});

function toSearchResult(row: Awaited<ReturnType<typeof hydrateInventoryItems>>[number]) {
  return {
    _id: row._id,
    assetId: row.assetId,
    serialNumber: row.serialNumber,
    typeName: row.type?.name ?? "Unknown type",
    typeModel: row.type?.model,
    manufacturer: row.type?.manufacturer,
    lifecycle: lifecycleOf(row),
    retirementReason: row.retirement?.reason,
    openDamageCount: row.openDamageCount ?? 0,
    locationPath: row.location?.path,
  };
}

/**
 * Units matching typed text: an exact tag, link or old tag first, then
 * full-text matches on tags, serial and type. Retired units come last and
 * only when asked for. Shared by the item pickers and the ⌘K palette.
 */
export async function searchInventoryItems(
  ctx: QueryCtx,
  text: string,
  options: { limit: number; includeRetired: boolean },
) {
  const trimmed = text.trim().slice(0, 100);
  if (trimmed.length < MIN_ITEM_SEARCH_CHARS) return [];
  const [exact, matches] = await Promise.all([
    resolveInventoryItemByScan(ctx, trimmed),
    ctx.db
      .query("inventoryItems")
      .withSearchIndex("search_searchText", (q) => q.search("searchText", trimmed))
      .take(options.limit * 2),
  ]);
  const seen = new Set<string>();
  const rows: Doc<"inventoryItems">[] = [];
  for (const row of [...(exact ? [exact] : []), ...matches]) {
    if (seen.has(row._id)) continue;
    seen.add(row._id);
    if (!options.includeRetired && lifecycleOf(row) === "retired") continue;
    rows.push(row);
  }
  // Stable: keeps relevance order within each group.
  rows.sort((a, b) => Number(lifecycleOf(a) === "retired") - Number(lifecycleOf(b) === "retired"));
  const shown = rows.slice(0, options.limit);
  const hydrated = await hydrateInventoryItems(ctx, shown);
  return hydrated.map(toSearchResult);
}

/** Search-on-demand item picker (damage wizard, retire's "replaced by"). */
export const search = query({
  args: {
    search: v.string(),
    includeRetired: v.optional(v.boolean()),
    limit: v.optional(v.number()),
  },
  returns: v.array(itemSearchResultValue),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    return await searchInventoryItems(ctx, args.search, {
      limit: Math.min(Math.max(args.limit ?? 12, 1), MAX_ITEM_SEARCH_RESULTS),
      includeRetired: args.includeRetired ?? false,
    });
  },
});

/** One picked item in the picker's result shape, so a preselected value shows its label. */
export const getSearchResult = query({
  args: { id: v.id("inventoryItems") },
  returns: v.union(v.null(), itemSearchResultValue),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const item = await ctx.db.get(args.id);
    if (!item) return null;
    const [row] = await hydrateInventoryItems(ctx, [item]);
    if (!row) return null;
    return toSearchResult(row);
  },
});

export const getChildren = query({
  args: { id: v.id("inventoryItems") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const children = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", args.id))
      .take(MAX_LIST_LIMIT);
    return hydrateInventoryItems(ctx, children).then((rows) =>
      rows.sort((a, b) => itemSortKey(a).localeCompare(itemSortKey(b))),
    );
  },
});

/**
 * Resolve a scanned / typed asset tag to an existing inventory item so the
 * items table can scroll to and select it. Reuses the full scan resolution
 * (bare tags, arbor.st/e/…, short links).
 */
export const resolveByScan = query({
  args: { raw: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      _id: v.id("inventoryItems"),
      assetId: v.string(),
      serialNumber: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    const item = await resolveInventoryItemByScan(ctx, args.raw);
    if (!item) return null;
    return { _id: item._id, assetId: item.assetId, serialNumber: item.serialNumber };
  },
});

/**
 * Every unit out on a rental right now, by its own rental rows, for the items
 * list rows. One lookup however many rows are loaded. `truncated` when a cap
 * was hit and some gear that's out may still show as in. Staff only; empty for
 * everyone else.
 */
export const listOut = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isArborInternalViewer(ctx))) return { rows: [], truncated: false };
    const { out, truncated } = await listOutOnRental(ctx);
    return { rows: [...out].map(([itemId, rental]) => ({ itemId, ...rental })), truncated };
  },
});

/**
 * What the QR page (`/e/<assetId>`) offers signed-in Arbor staff on top of the
 * public finder page: the unit to open, where it lives, and the rental it's
 * out on. Null for everyone else, anonymous visitors included, so the finder
 * page stays as the public sees it. Never throws for a missing session.
 */
export const staffFinderContext = query({
  args: { assetId: v.string() },
  handler: async (ctx, args) => {
    if (!(await isArborInternalViewer(ctx))) return null;
    // The same lookup the public page does (tag, then an old tag), so staff see
    // the bar exactly where the finder page resolves; short links need the wall clock.
    let item: Doc<"inventoryItems"> | null = null;
    for (const candidate of assetIdLookupCandidates(args.assetId.trim())) {
      item = await ctx.db
        .query("inventoryItems")
        .withIndex("by_assetId", (q) => q.eq("assetId", candidate))
        .unique();
      if (item) break;
    }
    if (!item) {
      for (const candidate of assetIdLookupCandidates(args.assetId.trim())) {
        item = await findItemByOldAssetId(ctx, candidate);
        if (item) break;
      }
    }
    if (!item?.assetId) return null;
    const [type, location, resolved] = await Promise.all([
      ctx.db.get(item.typeId),
      item.storageLocationId ? ctx.db.get(item.storageLocationId) : null,
      resolveOutForItem(ctx, item),
    ]);
    return {
      itemId: item._id,
      assetId: item.assetId,
      typeName: type?.name ?? "Unknown type",
      lifecycle: lifecycleOf(item),
      openDamageCount: item.openDamageCount ?? 0,
      locationPath: location?.path ?? null,
      outOnRental: resolved.out,
      outInCase: resolved.inOutCase,
    };
  },
});
