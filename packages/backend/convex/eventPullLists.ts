import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireArborInternalContext, requireAuth } from "./lib/auth";
import { appError, withReportableErrors } from "./lib/errors";
import {
  perOccurrencePullQuantity,
  resolveBillableOccurrenceCount,
} from "./lib/invoiceSeries";
import { listFulfillmentPackageBom } from "./lib/packageBom";

const pullListLineKindValue = v.union(v.literal("type"), v.literal("package"));

const pullListSourceValue = v.union(
  v.literal("manual"),
  v.literal("invoice_package"),
  v.literal("invoice_type"),
);

const pullListItemInput = v.object({
  id: v.optional(v.id("eventPullListItems")),
  lineKind: pullListLineKindValue,
  typeId: v.optional(v.id("inventoryTypes")),
  packageId: v.optional(v.id("inventoryPackages")),
  label: v.optional(v.string()),
  quantityRequired: v.number(),
  quantityPulled: v.number(),
  quantityCheckedOut: v.number(),
  source: v.optional(pullListSourceValue),
  sourcePackageId: v.optional(v.id("inventoryPackages")),
  sourceInvoiceLineKey: v.optional(v.string()),
  excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
  sortOrder: v.number(),
  notes: v.optional(v.string()),
});

const RENTAL_EVENT_TYPES = new Set(["Dry Hire", "Dry Rental", "Rental with Crew"]);

function resolveLineKind(item: {
  lineKind?: "type" | "package";
  packageId?: Id<"inventoryPackages">;
  typeId?: Id<"inventoryTypes">;
}): "type" | "package" {
  if (item.lineKind) return item.lineKind;
  if (item.packageId) return "package";
  return "type";
}

function summarizePullList(items: Doc<"eventPullListItems">[]) {
  const totalLines = items.length;
  const totalPieces = items.reduce((sum, item) => sum + item.quantityRequired, 0);
  return { totalLines, totalPieces };
}

async function loadPackageContents(
  ctx: QueryCtx | MutationCtx,
  packageId: Id<"inventoryPackages">,
  excludedTypeIds?: Id<"inventoryTypes">[],
) {
  const rows = await listFulfillmentPackageBom(ctx, packageId);
  const excludedSet = new Set(excludedTypeIds ?? []);
  const contents = await Promise.all(
    rows
      .filter((row) => !excludedSet.has(row.typeId))
      .map(async (row) => {
        const type = await ctx.db.get(row.typeId);
        return {
          typeId: row.typeId,
          typeName: type?.name ?? "Unknown type",
          quantity: row.quantity,
        };
      }),
  );
  return contents.sort((a, b) => a.typeName.localeCompare(b.typeName));
}

export async function enrichPullListItems(ctx: QueryCtx | MutationCtx, items: Doc<"eventPullListItems">[]) {
  return Promise.all(
    items.map(async (item) => {
      const lineKind = resolveLineKind(item);
      if (lineKind === "package" && item.packageId) {
        const pkg = await ctx.db.get(item.packageId);
        const packageContents = await loadPackageContents(ctx, item.packageId, item.excludedTypeIds);
        return {
          ...item,
          lineKind: "package" as const,
          packageName: pkg?.name ?? item.label,
          packageContents,
          typeCategory: "Packages",
        };
      }
      const type = item.typeId ? await ctx.db.get(item.typeId) : null;
      return {
        ...item,
        lineKind: "type" as const,
        typeName: type?.name ?? item.label,
        typeCategory: type?.category ?? "Other",
      };
    }),
  );
}

type ScaffoldRow =
  | {
      lineKind: "package";
      packageId: Id<"inventoryPackages">;
      label: string;
      quantityRequired: number;
      source: "invoice_package";
      sourcePackageId: Id<"inventoryPackages">;
      sourceInvoiceLineKey: string;
      excludedTypeIds?: Id<"inventoryTypes">[];
    }
  | {
      lineKind: "type";
      typeId: Id<"inventoryTypes">;
      label: string;
      quantityRequired: number;
      source: "invoice_type";
      sourceInvoiceLineKey: string;
    };

async function buildScaffoldRowsFromInvoice(
  ctx: QueryCtx | MutationCtx,
  invoiceId: Id<"invoices">,
  billableOccurrenceCount: number,
): Promise<ScaffoldRow[]> {
  const lineItems = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .take(500);

  const equipmentLines = lineItems.filter(
    (line) => line.section === "equipment_package" || line.section === "equipment_type",
  );
  if (equipmentLines.length === 0) return [];

  const merged = new Map<string, ScaffoldRow>();

  for (const line of equipmentLines) {
    const { qty: quantityRequired } = perOccurrencePullQuantity(
      Math.max(0, line.quantity),
      line.equipmentQuantityBasis,
      billableOccurrenceCount,
    );
    if (quantityRequired <= 0) continue;

    if (line.section === "equipment_package" && line.packageId) {
      const pkg = await ctx.db.get(line.packageId);
      if (!pkg) continue;
      const key = `package:${line.packageId}`;
      const existing = merged.get(key);
      if (existing && existing.lineKind === "package") {
        existing.quantityRequired += quantityRequired;
        // Multiple invoice lines for the same package: only exclude types every
        // contributing line agrees to exclude, so a need isn't dropped entirely.
        if (line.excludedTypeIds?.length) {
          const existingExcluded = new Set(existing.excludedTypeIds ?? []);
          const lineExcluded = new Set(line.excludedTypeIds);
          existing.excludedTypeIds = [...existingExcluded].filter((id) => lineExcluded.has(id));
        } else {
          existing.excludedTypeIds = [];
        }
      } else {
        merged.set(key, {
          lineKind: "package",
          packageId: line.packageId,
          label: pkg.name,
          quantityRequired,
          source: "invoice_package",
          sourcePackageId: line.packageId,
          sourceInvoiceLineKey: `pkg:${line._id}`,
          excludedTypeIds: line.excludedTypeIds?.length ? [...line.excludedTypeIds] : undefined,
        });
      }
    } else if (line.section === "equipment_type" && line.typeId) {
      const type = await ctx.db.get(line.typeId);
      if (!type) continue;
      const key = `type:${line.typeId}`;
      const existing = merged.get(key);
      if (existing && existing.lineKind === "type") {
        existing.quantityRequired += quantityRequired;
      } else {
        merged.set(key, {
          lineKind: "type",
          typeId: line.typeId,
          label: type.name,
          quantityRequired,
          source: "invoice_type",
          sourceInvoiceLineKey: `type:${line._id}`,
        });
      }
    }
  }

  return Array.from(merged.values());
}

async function validatePullListItemInput(
  ctx: MutationCtx,
  item: {
    lineKind: "type" | "package";
    typeId?: Id<"inventoryTypes">;
    packageId?: Id<"inventoryPackages">;
    label?: string;
    quantityRequired: number;
  },
) {
  const quantityRequired = Math.max(0, Math.floor(item.quantityRequired));
  if (item.lineKind === "package") {
    if (!item.packageId) appError("PULL_LIST_PACKAGE_REQUIRED", "Package lines require a package.");
    const pkg = await ctx.db.get(item.packageId);
    if (!pkg) appError("PULL_LIST_PACKAGE_NOT_FOUND", "Inventory package not found.");
    return {
      lineKind: "package" as const,
      packageId: item.packageId,
      typeId: undefined,
      label: item.label?.trim() || pkg.name,
      quantityRequired,
    };
  }
  if (!item.typeId) appError("PULL_LIST_TYPE_REQUIRED", "Type lines require an inventory type.");
  const type = await ctx.db.get(item.typeId);
  if (!type) appError("PULL_LIST_TYPE_NOT_FOUND", "Inventory type not found.");
  return {
    lineKind: "type" as const,
    typeId: item.typeId,
    packageId: undefined,
    label: item.label?.trim() || type.name,
    quantityRequired,
  };
}

/**
 * Materialize an approved borrow request's equipment onto an event's pull list.
 * Rows are `manual` so they survive invoice re-scaffolding, matching how staff
 * add extras by hand. Tag scanning happens later in rental fulfillment.
 */
export async function insertPullListItemsFromLines(
  ctx: MutationCtx,
  eventId: Id<"events">,
  lines: Array<{
    lineKind: "type" | "package";
    typeId?: Id<"inventoryTypes">;
    packageId?: Id<"inventoryPackages">;
    label?: string;
    quantity: number;
  }>,
) {
  const existing = await ctx.db
    .query("eventPullListItems")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(500);
  const maxSort = existing.reduce((max, row) => Math.max(max, row.sortOrder), -1);
  const now = Date.now();
  let sortOrder = maxSort + 1;
  for (const line of lines) {
    const validated = await validatePullListItemInput(ctx, {
      lineKind: line.lineKind,
      typeId: line.typeId,
      packageId: line.packageId,
      label: line.label,
      quantityRequired: line.quantity,
    });
    await ctx.db.insert("eventPullListItems", {
      eventId,
      lineKind: validated.lineKind,
      typeId: validated.typeId,
      packageId: validated.packageId,
      label: validated.label,
      quantityRequired: validated.quantityRequired,
      quantityPulled: 0,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder,
      createdAt: now,
      updatedAt: now,
    });
    sortOrder += 1;
  }
}

/**
 * Compares invoice equipment lines vs this event's non-manual pull-list rows
 * (rows scaffolded from the invoice). Manual rows are staff extras and are
 * intentionally excluded from the comparison. Used to surface an out-of-sync
 * indicator and to gate the "update the other side to match?" confirm flow.
 */
export const getInvoiceSyncStatus = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    hasInvoice: v.boolean(),
    invoiceId: v.optional(v.id("invoices")),
    /** null = could not verify (the invoice→pull-list mapping threw). */
    inSync: v.union(v.boolean(), v.null()),
    verifyError: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event || !event.invoiceId) {
      return { hasInvoice: false, inSync: true };
    }

    // Series invoices and multi-day booking invoices (sibling day-events sharing
    // one invoice) both need the occurrence count so "total" qty splits per day.
    // A lone single-day event resolves to 1.
    const billableOccurrenceCount = Math.max(
      1,
      await resolveBillableOccurrenceCount(ctx, event.invoiceId),
    );

    let expectedRows: ScaffoldRow[];
    try {
      expectedRows = await buildScaffoldRowsFromInvoice(ctx, event.invoiceId, billableOccurrenceCount);
    } catch (error) {
      // Do not coerce to [] — that reported a broken mapping as "in sync".
      return {
        hasInvoice: true,
        invoiceId: event.invoiceId,
        inSync: null,
        verifyError:
          error instanceof Error
            ? error.message
            : "Could not build expected equipment rows from the invoice.",
      };
    }
    const expectedByKey = new Map<string, number>();
    for (const row of expectedRows) {
      const key = row.lineKind === "package" ? `package:${row.packageId}` : `type:${row.typeId}`;
      expectedByKey.set(key, (expectedByKey.get(key) ?? 0) + row.quantityRequired);
    }

    const pullItems = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const actualByKey = new Map<string, number>();
    for (const item of pullItems) {
      if ((item.source ?? "manual") === "manual") continue;
      const lineKind = resolveLineKind(item);
      const key = lineKind === "package" ? `package:${item.packageId}` : `type:${item.typeId}`;
      actualByKey.set(key, (actualByKey.get(key) ?? 0) + item.quantityRequired);
    }

    const keys = new Set([...expectedByKey.keys(), ...actualByKey.keys()]);
    let inSync = true;
    for (const key of keys) {
      if ((expectedByKey.get(key) ?? 0) !== (actualByKey.get(key) ?? 0)) {
        inSync = false;
        break;
      }
    }

    return { hasInvoice: true, invoiceId: event.invoiceId, inSync };
  },
});

export const listByEvent = query({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const items = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const sorted = items.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt - b.createdAt);
    return enrichPullListItems(ctx, sorted);
  },
});

export const upsertItems = mutation({
  args: {
    eventId: v.id("events"),
    items: v.array(pullListItemInput),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventPullLists.upsertItems", async () => {
    const event = await ctx.db.get(args.eventId);
    if (!event) appError("EVENT_NOT_FOUND", "Event not found.");

    const existing = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const existingById = new Map(existing.map((row) => [row._id, row]));
    const keptIds = new Set<Id<"eventPullListItems">>();
    const now = Date.now();

    for (const item of args.items) {
      if (item.quantityRequired < 0) {
        appError("PULL_LIST_QUANTITY_NEGATIVE", "Quantity required cannot be negative.");
      }
      const validated = await validatePullListItemInput(ctx, {
        lineKind: item.lineKind,
        typeId: item.typeId,
        packageId: item.packageId,
        label: item.label,
        quantityRequired: item.quantityRequired,
      });
      const source = item.source ?? "manual";

      const patch = {
        lineKind: validated.lineKind,
        typeId: validated.typeId,
        packageId: validated.packageId,
        label: validated.label,
        quantityRequired: validated.quantityRequired,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source,
        sourcePackageId: item.sourcePackageId,
        sourceInvoiceLineKey: item.sourceInvoiceLineKey,
        excludedTypeIds:
          validated.lineKind === "package" && item.excludedTypeIds?.length
            ? item.excludedTypeIds
            : undefined,
        sortOrder: item.sortOrder,
        notes: item.notes?.trim() || undefined,
        updatedAt: now,
      };

      if (item.id && existingById.has(item.id)) {
        keptIds.add(item.id);
        await ctx.db.patch(item.id, patch);
        continue;
      }

      const id = await ctx.db.insert("eventPullListItems", {
        eventId: args.eventId,
        ...patch,
        createdAt: now,
      });
      keptIds.add(id);
    }

    for (const row of existing) {
      if (!keptIds.has(row._id)) {
        await ctx.db.delete(row._id);
      }
    }

    return summarizePullList(
      (
        await ctx.db
          .query("eventPullListItems")
          .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
          .take(500)
      ),
    );
    });
  },
});

export const removeItem = mutation({
  args: { id: v.id("eventPullListItems") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventPullLists.removeItem", async () => {
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("PULL_LIST_ITEM_NOT_FOUND", "Pull list item not found.");
    await ctx.db.delete(args.id);
    });
  },
});

const MAX_QUANTITY_UPDATES = 200;

function scaffoldKey(row: {
  lineKind?: "type" | "package";
  packageId?: Id<"inventoryPackages">;
  typeId?: Id<"inventoryTypes">;
}) {
  return resolveLineKind(row) === "package" ? `package:${row.packageId}` : `type:${row.typeId}`;
}

export type ScaffoldPreview = {
  /** Invoice-sourced lines that "Load from invoice" deletes and rebuilds. */
  replaced: number;
  /** Lines staff added by hand; they stay. */
  kept: number;
  /** Lines the invoice will put on the list. */
  added: number;
  /** Replaced lines whose quantity was changed from what the invoice says; it goes back to the invoice's. */
  quantityReset: number;
  /** Replaced lines carrying a note, which goes with the line. */
  notesLost: number;
};

/** What "Load from invoice" will do to `existing`, given the rows the invoice yields. */
export function summarizeScaffoldReplacement(
  existing: Doc<"eventPullListItems">[],
  scaffoldRows: ScaffoldRow[],
): ScaffoldPreview {
  const invoiceSourced = existing.filter((row) => (row.source ?? "manual") !== "manual");
  const currentByKey = new Map<string, number>();
  for (const row of invoiceSourced) {
    const key = scaffoldKey(row);
    currentByKey.set(key, (currentByKey.get(key) ?? 0) + row.quantityRequired);
  }
  const expectedByKey = new Map<string, number>();
  for (const row of scaffoldRows) {
    const key = scaffoldKey(row);
    expectedByKey.set(key, (expectedByKey.get(key) ?? 0) + row.quantityRequired);
  }
  let quantityReset = 0;
  for (const [key, expected] of expectedByKey) {
    const current = currentByKey.get(key);
    if (current !== undefined && current !== expected) quantityReset += 1;
  }
  return {
    replaced: invoiceSourced.length,
    kept: existing.length - invoiceSourced.length,
    added: scaffoldRows.length,
    quantityReset,
    notesLost: invoiceSourced.filter((row) => row.notes?.trim()).length,
  };
}

async function loadScaffoldInputs(ctx: QueryCtx | MutationCtx, eventId: Id<"events">) {
  const event = await ctx.db.get(eventId);
  if (!event) appError("EVENT_NOT_FOUND", "Event not found.");
  if (!event.invoiceId) {
    appError("PULL_LIST_NEEDS_INVOICE", "Link an invoice to this event before scaffolding.");
  }
  // Match getInvoiceSyncStatus: split "total" quantities across sibling days /
  // series occurrences so sync comparison stays stable after scaffolding.
  const billableOccurrenceCount = Math.max(1, await resolveBillableOccurrenceCount(ctx, event.invoiceId));
  const scaffoldRows = await buildScaffoldRowsFromInvoice(ctx, event.invoiceId, billableOccurrenceCount);
  const existing = await ctx.db
    .query("eventPullListItems")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(500);
  return { scaffoldRows, existing };
}

/** What "Load from invoice" would replace and keep, so the UI can say so before it does. */
export const getScaffoldPreview = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    replaced: v.number(),
    kept: v.number(),
    added: v.number(),
    quantityReset: v.number(),
    notesLost: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const { scaffoldRows, existing } = await loadScaffoldInputs(ctx, args.eventId);
    return summarizeScaffoldReplacement(existing, scaffoldRows);
  },
});

/**
 * Add one line without touching the rest of the list (`upsertItems` replaces
 * the whole list, so a stale client could delete rows). Also how an undone
 * removal comes back, with its original quantity, source and place.
 */
export const addItem = mutation({
  args: {
    eventId: v.id("events"),
    item: v.object({
      lineKind: pullListLineKindValue,
      typeId: v.optional(v.id("inventoryTypes")),
      packageId: v.optional(v.id("inventoryPackages")),
      label: v.optional(v.string()),
      quantityRequired: v.number(),
      source: v.optional(pullListSourceValue),
      sourcePackageId: v.optional(v.id("inventoryPackages")),
      sourceInvoiceLineKey: v.optional(v.string()),
      excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
      sortOrder: v.optional(v.number()),
      notes: v.optional(v.string()),
    }),
  },
  returns: v.id("eventPullListItems"),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventPullLists.addItem", async () => {
      const event = await ctx.db.get(args.eventId);
      if (!event) appError("EVENT_NOT_FOUND", "Event not found.");
      if (!Number.isFinite(args.item.quantityRequired) || args.item.quantityRequired < 1) {
        appError("PULL_LIST_QUANTITY_INVALID", "Quantity must be at least 1.");
      }
      const validated = await validatePullListItemInput(ctx, args.item);
      const existing = await ctx.db
        .query("eventPullListItems")
        .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
        .take(500);
      // Putting a removed invoice line back must not double it once the invoice has been loaded again.
      if ((args.item.source ?? "manual") !== "manual") {
        const key = scaffoldKey(validated);
        if (existing.some((row) => (row.source ?? "manual") !== "manual" && scaffoldKey(row) === key)) {
          appError("PULL_LIST_LINE_EXISTS", "That invoice line is already on the list.");
        }
      }
      const sortOrder =
        args.item.sortOrder ?? existing.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1;
      const now = Date.now();
      return await ctx.db.insert("eventPullListItems", {
        eventId: args.eventId,
        lineKind: validated.lineKind,
        typeId: validated.typeId,
        packageId: validated.packageId,
        label: validated.label,
        quantityRequired: validated.quantityRequired,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source: args.item.source ?? "manual",
        sourcePackageId: args.item.sourcePackageId,
        sourceInvoiceLineKey: args.item.sourceInvoiceLineKey,
        excludedTypeIds:
          validated.lineKind === "package" && args.item.excludedTypeIds?.length
            ? args.item.excludedTypeIds
            : undefined,
        sortOrder,
        notes: args.item.notes?.trim() || undefined,
        createdAt: now,
        updatedAt: now,
      });
    });
  },
});

/**
 * Change quantities on existing lines: the autosave path. Only the named rows
 * are patched, so a save never adds, removes or resets anything else.
 */
export const setQuantities = mutation({
  args: {
    eventId: v.id("events"),
    updates: v.array(
      v.object({ id: v.id("eventPullListItems"), quantityRequired: v.number() }),
    ),
  },
  returns: v.object({ totalLines: v.number(), totalPieces: v.number() }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventPullLists.setQuantities", async () => {
      if (args.updates.length > MAX_QUANTITY_UPDATES) {
        appError("PULL_LIST_TOO_MANY_UPDATES", `Change up to ${MAX_QUANTITY_UPDATES} lines at a time.`);
      }
      const latest = new Map(args.updates.map((update) => [update.id, update.quantityRequired]));
      const now = Date.now();
      for (const [id, quantityRequired] of latest) {
        if (!Number.isFinite(quantityRequired) || quantityRequired < 1) {
          appError("PULL_LIST_QUANTITY_INVALID", "Quantity must be at least 1.");
        }
        const row = await ctx.db.get(id);
        // A line removed elsewhere (another tab, a reload from the invoice) has nothing left to save.
        if (!row) continue;
        if (row.eventId !== args.eventId) {
          appError("PULL_LIST_ITEM_NOT_FOUND", "Pull list item not found.");
        }
        await ctx.db.patch(id, { quantityRequired: Math.floor(quantityRequired), updatedAt: now });
      }
      return summarizePullList(
        await ctx.db
          .query("eventPullListItems")
          .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
          .take(500),
      );
    });
  },
});

export const scaffoldFromInvoice = mutation({
  args: { eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventPullLists.scaffoldFromInvoice", async () => {
    const { scaffoldRows, existing } = await loadScaffoldInputs(ctx, args.eventId);

    // Always drop non-manual rows first. An invoice with no equipment lines
    // should clear invoice-sourced pull list rows (not throw) so "sync to
    // match invoice" works when equipment was removed.
    for (const row of existing) {
      if (row.source !== "manual") {
        await ctx.db.delete(row._id);
      }
    }

    const manualRows = existing.filter((row) => row.source === "manual");
    const maxSort = manualRows.reduce((max, row) => Math.max(max, row.sortOrder), -1);
    const now = Date.now();

    let sortOrder = maxSort + 1;
    for (const row of scaffoldRows) {
      if (row.lineKind === "package") {
        await ctx.db.insert("eventPullListItems", {
          eventId: args.eventId,
          lineKind: "package",
          packageId: row.packageId,
          label: row.label,
          quantityRequired: row.quantityRequired,
          quantityPulled: 0,
          quantityCheckedOut: 0,
          source: row.source,
          sourcePackageId: row.sourcePackageId,
          sourceInvoiceLineKey: row.sourceInvoiceLineKey,
          excludedTypeIds: row.excludedTypeIds?.length ? row.excludedTypeIds : undefined,
          sortOrder,
          createdAt: now,
          updatedAt: now,
        });
      } else {
        await ctx.db.insert("eventPullListItems", {
          eventId: args.eventId,
          lineKind: "type",
          typeId: row.typeId,
          label: row.label,
          quantityRequired: row.quantityRequired,
          quantityPulled: 0,
          quantityCheckedOut: 0,
          source: row.source,
          sourceInvoiceLineKey: row.sourceInvoiceLineKey,
          sortOrder,
          createdAt: now,
          updatedAt: now,
        });
      }
      sortOrder += 1;
    }

    const items = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    return {
      insertedCount: scaffoldRows.length,
      summary: summarizePullList(items),
    };
    });
  },
});

export { summarizePullList, RENTAL_EVENT_TYPES };
