import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  getUserId,
  requireArborInternalContext,
  requireAuth,
} from "./lib/auth";
import {
  eventDashboardUrl,
  formatEventDateRange,
  subjectForTemplate,
} from "./email/constants";
import { enqueueEmail } from "./email/enqueue";
import {
  expandPullListNeeds,
  findCompletedReturn,
  getActiveFulfillment,
  getClientEmailForEvent,
  getLatestCompletedOutbound,
  isActiveRentedOutbound,
  isMissingUnit,
  listItemWithDescendants,
  listPickHints,
  listUnitsForFulfillment,
  missingClientEmailWarning,
  formatScannedAssetLabel,
  requireEvent,
  resolveInventoryItemByScan,
  syncPullListProgressFromUnits,
  typeLabel,
  withContentsSuffix,
} from "./lib/rentalFulfillment";
import { normalizeAssetScanInput } from "./lib/assetScan";
import { appError, withReportableErrors } from "./lib/errors";

const outboundStatusValue = v.union(
  v.literal("pending"),
  v.literal("scanned"),
  v.literal("replace"),
  v.literal("no_tag"),
  v.literal("removed"),
);

const returnStatusValue = v.union(
  v.literal("pending"),
  v.literal("scanned"),
  v.literal("no_tag"),
  v.literal("missing"),
  v.literal("damaged"),
  v.literal("manual"),
);

const clientNotifyValidator = v.object({
  email: v.union(v.string(), v.null()),
  name: v.optional(v.string()),
  canNotify: v.boolean(),
});

const unitValidator = v.object({
  _id: v.id("eventRentalUnits"),
  _creationTime: v.number(),
  eventId: v.id("events"),
  fulfillmentId: v.id("eventRentalFulfillments"),
  pullListItemId: v.optional(v.id("eventPullListItems")),
  inventoryItemId: v.optional(v.id("inventoryItems")),
  assetId: v.optional(v.string()),
  typeId: v.optional(v.id("inventoryTypes")),
  label: v.string(),
  outboundStatus: outboundStatusValue,
  returnStatus: v.optional(returnStatusValue),
  damageReportId: v.optional(v.id("damageReports")),
  addedAfterCompletion: v.optional(v.boolean()),
  createdAt: v.number(),
  updatedAt: v.number(),
});

const needSummaryValidator = v.object({
  pullListItemId: v.id("eventPullListItems"),
  typeId: v.id("inventoryTypes"),
  label: v.string(),
  quantityRequired: v.number(),
  quantityFulfilled: v.number(),
  quantityPending: v.number(),
});

async function requireCrew(ctx: Parameters<typeof requireAuth>[0]) {
  await requireAuth(ctx);
  await requireArborInternalContext(ctx);
}

async function ensurePendingUnitsForOutbound(
  ctx: MutationCtx,
  eventId: Id<"events">,
  fulfillmentId: Id<"eventRentalFulfillments">,
) {
  const existing = await listUnitsForFulfillment(ctx, fulfillmentId);
  if (existing.length > 0) return existing;

  const needs = await expandPullListNeeds(ctx, eventId);
  const now = Date.now();
  const created: Doc<"eventRentalUnits">[] = [];
  for (const need of needs) {
    for (let i = 0; i < need.quantity; i += 1) {
      const id = await ctx.db.insert("eventRentalUnits", {
        eventId,
        fulfillmentId,
        pullListItemId: need.pullListItemId,
        typeId: need.typeId,
        label: need.label,
        outboundStatus: "pending",
        createdAt: now,
        updatedAt: now,
      });
      const row = await ctx.db.get(id);
      if (row) created.push(row);
    }
  }
  return created;
}

/** The label a unit was first built with from its pull-list line (see `expandPullListNeeds`). */
async function pullListLabelForUnit(ctx: MutationCtx, unit: Doc<"eventRentalUnits">) {
  const line = unit.pullListItemId ? await ctx.db.get(unit.pullListItemId) : null;
  if (!line) return await typeLabel(ctx, unit.typeId, unit.label);
  const lineKind = line.lineKind ?? (line.packageId ? "package" : "type");
  if (lineKind === "type") return line.label;
  return await typeLabel(ctx, unit.typeId, line.label);
}

function summarizeNeeds(
  needs: Awaited<ReturnType<typeof expandPullListNeeds>>,
  units: Doc<"eventRentalUnits">[],
) {
  return needs.map((need) => {
    const matching = units.filter(
      (unit) =>
        unit.pullListItemId === need.pullListItemId &&
        unit.typeId === need.typeId &&
        unit.outboundStatus !== "removed",
    );
    const fulfilled = matching.filter((unit) => unit.outboundStatus !== "pending").length;
    return {
      pullListItemId: need.pullListItemId,
      typeId: need.typeId,
      label: need.label,
      quantityRequired: need.quantity,
      quantityFulfilled: Math.min(need.quantity, fulfilled),
      quantityPending: Math.max(0, need.quantity - fulfilled),
    };
  });
}

async function clientNotifyForEvent(ctx: Parameters<typeof requireAuth>[0], event: Doc<"events">) {
  const client = await getClientEmailForEvent(ctx, event);
  return {
    email: client?.email ?? null,
    name: client?.name,
    canNotify: Boolean(client?.email),
  };
}

async function enqueueOutboundPackedEmail(
  ctx: MutationCtx,
  event: Doc<"events">,
  fulfillment: Doc<"eventRentalFulfillments">,
  units: Doc<"eventRentalUnits">[],
  opts?: { forceResend?: boolean },
) {
  const client = await getClientEmailForEvent(ctx, event);
  if (!client) {
    return {
      emailSent: false as const,
      emailWarning: missingClientEmailWarning("outbound"),
    };
  }

  const rented = units.filter((unit) => isActiveRentedOutbound(unit.outboundStatus));
  const mode = event.rentalFulfillmentMode === "will_call" ? "will_call" : "delivery";
  const summaryLines = rented.map((unit) =>
    unit.assetId ? `${unit.label} (${unit.assetId})` : `${unit.label} (no tag)`,
  );
  const baseKey = `rental_outbound_packed:${fulfillment._id}`;
  await enqueueEmail(ctx, {
    template: "rental_outbound_packed",
    to: client.email,
    subject: subjectForTemplate("rental_outbound_packed", event.title),
    eventId: event._id,
    idempotencyKey: opts?.forceResend ? `${baseKey}:resend:${Date.now()}` : baseKey,
    payload: {
      recipientName: client.name,
      eventTitle: event.title,
      venueName: event.venueName,
      dateRangeLabel: formatEventDateRange(event.startAt, event.endAt, event.timezone),
      fulfillmentMode: mode,
      itemSummaries: summaryLines,
      eventUrl: eventDashboardUrl(event._id),
    },
  });

  return { emailSent: true as const, emailWarning: undefined };
}

async function enqueueReturnProcessedEmail(
  ctx: MutationCtx,
  event: Doc<"events">,
  returnSession: Doc<"eventRentalFulfillments">,
  units: Doc<"eventRentalUnits">[],
  opts?: { forceResend?: boolean },
) {
  const client = await getClientEmailForEvent(ctx, event);
  if (!client) {
    return {
      emailSent: false as const,
      emailWarning: missingClientEmailWarning("return"),
    };
  }

  const exceptions = units.filter(
    (unit) => unit.returnStatus === "missing" || unit.returnStatus === "damaged",
  );
  const baseKey = `rental_return_processed:${returnSession._id}`;
  await enqueueEmail(ctx, {
    template: "rental_return_processed",
    to: client.email,
    subject: subjectForTemplate("rental_return_processed", event.title),
    eventId: event._id,
    idempotencyKey: opts?.forceResend ? `${baseKey}:resend:${Date.now()}` : baseKey,
    payload: {
      recipientName: client.name,
      eventTitle: event.title,
      venueName: event.venueName,
      dateRangeLabel: formatEventDateRange(event.startAt, event.endAt, event.timezone),
      exceptionItems: exceptions.map((unit) => ({
        label: unit.label,
        assetId: unit.assetId,
        status: unit.returnStatus === "damaged" ? "damaged" : "missing",
      })),
      eventUrl: eventDashboardUrl(event._id),
    },
  });

  return { emailSent: true as const, emailWarning: undefined };
}

export const resolveAssetScan = query({
  args: { raw: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      inventoryItemId: v.id("inventoryItems"),
      assetId: v.string(),
      typeId: v.id("inventoryTypes"),
      label: v.string(),
      typeName: v.string(),
      hasChildren: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    const item = await resolveInventoryItemByScan(ctx, args.raw);
    if (!item) return null;
    const type = await ctx.db.get(item.typeId);
    const children = await ctx.db
      .query("inventoryItems")
      .withIndex("by_containedInAssetId", (q) => q.eq("containedInAssetId", item._id))
      .take(1);
    return {
      inventoryItemId: item._id,
      assetId: item.assetId,
      typeId: item.typeId,
      label: type?.name ?? item.assetId,
      typeName: type?.name ?? item.assetId,
      hasChildren: children.length > 0,
    };
  },
});

export const getFulfillmentSummary = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    outboundInProgress: v.boolean(),
    outboundCompleted: v.boolean(),
    returnInProgress: v.boolean(),
    returnCompleted: v.boolean(),
    activeRentedCount: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    await requireEvent(ctx, args.eventId);
    // Single by_eventId read instead of 3–4 direction-scoped queries.
    const fulfillments = await ctx.db
      .query("eventRentalFulfillments")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(20);
    const outboundActive = fulfillments.find(
      (row) => row.direction === "outbound" && row.status === "in_progress",
    );
    const outboundDone = fulfillments
      .filter((row) => row.direction === "outbound" && row.status === "completed")
      .sort((a, b) => (b.completedAt ?? b.startedAt) - (a.completedAt ?? a.startedAt))[0];
    const returnActive = fulfillments.find(
      (row) => row.direction === "return" && row.status === "in_progress",
    );
    const returnCompleted = fulfillments.some(
      (row) => row.direction === "return" && row.status === "completed",
    );
    // Prefer units for the completed outbound (rented set) over scanning all event units.
    const units = outboundDone
      ? await listUnitsForFulfillment(ctx, outboundDone._id)
      : outboundActive
        ? await listUnitsForFulfillment(ctx, outboundActive._id)
        : [];
    const activeRentedCount = units.filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    ).length;
    return {
      outboundInProgress: Boolean(outboundActive),
      outboundCompleted: Boolean(outboundDone),
      returnInProgress: Boolean(returnActive),
      returnCompleted,
      activeRentedCount,
    };
  },
});

export const getOutboundWorkspace = query({
  args: { eventId: v.id("events") },
  returns: v.union(
    v.null(),
    v.object({
      fulfillmentId: v.id("eventRentalFulfillments"),
      status: v.union(v.literal("in_progress"), v.literal("completed")),
      units: v.array(unitValidator),
      needs: v.array(needSummaryValidator),
      pendingCount: v.number(),
      clientNotify: clientNotifyValidator,
      clientEmailAlreadyQueued: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    const event = await requireEvent(ctx, args.eventId);
    const active = await getActiveFulfillment(ctx, args.eventId, "outbound");
    const completed = active ? null : await getLatestCompletedOutbound(ctx, args.eventId);
    const fulfillment = active ?? completed;
    if (!fulfillment) return null;
    const units = await listUnitsForFulfillment(ctx, fulfillment._id);
    // Needs are only used while packing; skip pull-list expansion on completed outbound.
    const needs =
      fulfillment.status === "in_progress"
        ? summarizeNeeds(await expandPullListNeeds(ctx, args.eventId), units)
        : [];
    const existingEmail =
      fulfillment.status === "completed"
        ? await ctx.db
            .query("emailNotifications")
            .withIndex("by_idempotencyKey", (q) =>
              q.eq("idempotencyKey", `rental_outbound_packed:${fulfillment._id}`),
            )
            .unique()
        : null;
    return {
      fulfillmentId: fulfillment._id,
      status: fulfillment.status,
      units,
      needs,
      pendingCount: units.filter((unit) => unit.outboundStatus === "pending").length,
      clientNotify: await clientNotifyForEvent(ctx, event),
      clientEmailAlreadyQueued: Boolean(
        existingEmail && (existingEmail.status === "queued" || existingEmail.status === "sent"),
      ),
    };
  },
});

export const getOutboundPickHints = query({
  args: { typeIds: v.array(v.id("inventoryTypes")) },
  returns: v.array(
    v.object({
      typeId: v.id("inventoryTypes"),
      locationPath: v.union(v.string(), v.null()),
      tags: v.array(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await listPickHints(ctx, args.typeIds.slice(0, 100));
  },
});

export const getReturnWorkspace = query({
  args: { eventId: v.id("events") },
  returns: v.union(
    v.null(),
    v.object({
      fulfillmentId: v.id("eventRentalFulfillments"),
      status: v.union(v.literal("in_progress"), v.literal("completed")),
      eventTitle: v.string(),
      units: v.array(unitValidator),
      missingUnits: v.array(
        v.object({
          unitId: v.id("eventRentalUnits"),
          label: v.string(),
          assetId: v.optional(v.string()),
          inventoryItemId: v.optional(v.id("inventoryItems")),
          retired: v.boolean(),
        }),
      ),
      pendingCount: v.number(),
      clientNotify: clientNotifyValidator,
      clientEmailAlreadyQueued: v.boolean(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    const event = await requireEvent(ctx, args.eventId);
    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) return null;

    const returnActive = await getActiveFulfillment(ctx, args.eventId, "return");
    const returnRows = await ctx.db
      .query("eventRentalFulfillments")
      .withIndex("by_eventId_and_direction", (q) =>
        q.eq("eventId", args.eventId).eq("direction", "return"),
      )
      .take(20);
    const returnCompleted = returnRows.find((row) => row.status === "completed");
    // Not started yet — return null so the sheet shows "Start return" instead of a
    // false "completed" receipt (status previously defaulted to "completed").
    if (!returnActive && !returnCompleted) return null;

    const rented = (await listUnitsForFulfillment(ctx, outbound._id)).filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    );
    const status = returnActive ? ("in_progress" as const) : ("completed" as const);
    const fulfillmentId = (returnActive ?? returnCompleted)!._id;
    const units = rented.map((unit) => ({
      ...unit,
      returnStatus: unit.returnStatus ?? ("pending" as const),
    }));
    const existingEmail = await ctx.db
      .query("emailNotifications")
      .withIndex("by_idempotencyKey", (q) =>
        q.eq("idempotencyKey", `rental_return_processed:${fulfillmentId}`),
      )
      .unique();
    const missingUnits =
      status === "completed"
        ? await Promise.all(
            units.filter(isMissingUnit).map(async (unit) => {
              const item = unit.inventoryItemId ? await ctx.db.get(unit.inventoryItemId) : null;
              return {
                unitId: unit._id,
                label: unit.label,
                assetId: unit.assetId,
                inventoryItemId: unit.inventoryItemId,
                retired: item?.lifecycle === "retired",
              };
            }),
          )
        : [];
    return {
      fulfillmentId,
      status,
      eventTitle: event.title,
      units,
      missingUnits,
      pendingCount: units.filter((unit) => (unit.returnStatus ?? "pending") === "pending").length,
      clientNotify: await clientNotifyForEvent(ctx, event),
      clientEmailAlreadyQueued: Boolean(
        existingEmail && (existingEmail.status === "queued" || existingEmail.status === "sent"),
      ),
    };
  },
});

export const listRentedEquipment = query({
  args: { eventId: v.id("events") },
  returns: v.array(unitValidator),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    await requireEvent(ctx, args.eventId);
    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) return [];
    const units = await listUnitsForFulfillment(ctx, outbound._id);
    return units.filter((unit) => isActiveRentedOutbound(unit.outboundStatus));
  },
});

export const startOutbound = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({ fulfillmentId: v.id("eventRentalFulfillments") }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.startOutbound", async () => {
    await requireEvent(ctx, args.eventId);
    const existing = await getActiveFulfillment(ctx, args.eventId, "outbound");
    if (existing) {
      await ensurePendingUnitsForOutbound(ctx, args.eventId, existing._id);
      return { fulfillmentId: existing._id };
    }
    const completed = await getLatestCompletedOutbound(ctx, args.eventId);
    if (completed) {
      appError("OUTBOUND_ALREADY_COMPLETED", "Outbound already completed for this event. Start a return instead.");
    }
    const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
      eventId: args.eventId,
      direction: "outbound",
      status: "in_progress",
      startedAt: Date.now(),
    });
    await ensurePendingUnitsForOutbound(ctx, args.eventId, fulfillmentId);
    return { fulfillmentId };
    });
  },
});

const packResultValidator = v.object({
  unitId: v.id("eventRentalUnits"),
  unitIds: v.array(v.id("eventRentalUnits")),
  addedToRental: v.boolean(),
  addedLabels: v.array(v.string()),
  assetId: v.string(),
  label: v.string(),
  checkedOffCount: v.number(),
  addedCount: v.number(),
  skippedAlreadyCount: v.number(),
});

function unresolvedScanError(raw: string): never {
  const normalized = normalizeAssetScanInput(raw);
  appError(
    "ASSET_SCAN_UNRESOLVED",
    normalized
      ? `No inventory item matches “${normalized}”. Check the tag and try again.`
      : "Couldn’t read that scan. Try typing the asset tag (for example ALE-0041).",
  );
}

/**
 * Pack a scanned asset (and everything nested inside it) onto an outbound
 * fulfillment. Matches an open pull-list line when there is one; otherwise the
 * unit is added as an extra, which `addedLabels` reports so the client can say
 * so instead of confirming it like a normal check-off.
 */
async function packOutboundFromScan(
  ctx: MutationCtx,
  event: Doc<"events">,
  fulfillment: Doc<"eventRentalFulfillments">,
  raw: string,
  opts: { afterCompletion?: boolean } = {},
) {
  const root = await resolveInventoryItemByScan(ctx, raw);
  if (!root) unresolvedScanError(raw);

  if (root.lifecycle === "retired") {
    appError("ASSET_RETIRED", `${root.assetId} is retired and can't go out. Reinstate it in Inventory first.`);
  }
  if (root.lifecycle === "in_repair") {
    appError("ASSET_IN_REPAIR", `${root.assetId} is in repair and can't go out. Mark it back in service first.`);
  }

  // Always expand packouts/containers: root + every nested contained asset
  // that can go out (a case can hold units in repair, or retired with it).
  const bundle = (await listItemWithDescendants(ctx, root._id)).filter(
    (item) => item.lifecycle !== "retired" && item.lifecycle !== "in_repair",
  );
  let units = await listUnitsForFulfillment(ctx, fulfillment._id);
  const now = Date.now();
  const scannedLabel = await formatScannedAssetLabel(ctx, root);
  const subject = withContentsSuffix(scannedLabel, bundle.length > 1);

  const touchedUnitIds: Id<"eventRentalUnits">[] = [];
  const addedLabels: string[] = [];
  let checkedOffCount = 0;
  let addedCount = 0;
  let skippedAlreadyCount = 0;
  let alreadyUnitId: Id<"eventRentalUnits"> | null = null;

  for (const item of bundle) {
    const already = units.find(
      (unit) =>
        unit.inventoryItemId === item._id &&
        unit.outboundStatus !== "removed" &&
        unit.outboundStatus !== "pending",
    );
    if (already) {
      skippedAlreadyCount += 1;
      alreadyUnitId ??= already._id;
      continue;
    }

    const pendingMatch =
      units.find(
        (unit) =>
          unit.outboundStatus === "pending" &&
          unit.typeId === item.typeId &&
          !unit.inventoryItemId,
      ) ??
      units.find(
        (unit) => unit.outboundStatus === "pending" && unit.typeId === item.typeId,
      );

    // Mid-pack, a unit already settled as sent-without-tag or removed is the same
    // physical item being scanned late, so it takes the scan instead of doubling up.
    const settledMatch =
      pendingMatch ??
      (fulfillment.status === "in_progress"
        ? units.find(
            (unit) =>
              unit.pullListItemId &&
              unit.typeId === item.typeId &&
              !unit.inventoryItemId &&
              (unit.outboundStatus === "no_tag" || unit.outboundStatus === "removed"),
          )
        : undefined);

    const label = await typeLabel(ctx, item.typeId, item.assetId ?? "(no tag)");

    if (settledMatch) {
      const matched = settledMatch;
      await ctx.db.patch(matched._id, {
        inventoryItemId: item._id,
        assetId: item.assetId,
        typeId: item.typeId,
        label,
        outboundStatus: "scanned",
        updatedAt: now,
      });
      checkedOffCount += 1;
      touchedUnitIds.push(matched._id);
      units = units.map((unit) =>
        unit._id === matched._id
          ? {
              ...unit,
              inventoryItemId: item._id,
              assetId: item.assetId,
              typeId: item.typeId,
              label,
              outboundStatus: "scanned" as const,
              updatedAt: now,
            }
          : unit,
      );
      continue;
    }

    const unitId = await ctx.db.insert("eventRentalUnits", {
      eventId: event._id,
      fulfillmentId: fulfillment._id,
      inventoryItemId: item._id,
      assetId: item.assetId,
      typeId: item.typeId,
      label,
      outboundStatus: "scanned",
      addedAfterCompletion: opts.afterCompletion ? true : undefined,
      createdAt: now,
      updatedAt: now,
    });
    addedCount += 1;
    addedLabels.push(label);
    touchedUnitIds.push(unitId);
    const created = await ctx.db.get(unitId);
    if (created) units = [...units, created];
  }

  if (checkedOffCount + addedCount === 0) {
    appError("OUTBOUND_PACK_UNRESOLVED",
      skippedAlreadyCount > 0
        ? `${subject} ${bundle.length > 1 ? "are" : "is"} already packed.`
        : `Couldn’t pack ${subject}. Try scanning again.`,
    );
  }

  await syncPullListProgressFromUnits(ctx, event._id, units);

  const rootLabel = await typeLabel(ctx, root.typeId, root.assetId);
  return {
    unitId: touchedUnitIds[0] ?? alreadyUnitId!,
    unitIds: touchedUnitIds,
    addedToRental: addedCount > 0,
    addedLabels,
    assetId: root.assetId,
    label: rootLabel,
    checkedOffCount,
    addedCount,
    skippedAlreadyCount,
  };
}

export const scanOutboundAsset = mutation({
  args: {
    eventId: v.id("events"),
    raw: v.string(),
  },
  returns: packResultValidator,
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.scanOutboundAsset", async () => {
      const event = await requireEvent(ctx, args.eventId);
      const fulfillment = await getActiveFulfillment(ctx, args.eventId, "outbound");
      if (!fulfillment) appError("OUTBOUND_NOT_STARTED", "Start outbound fulfillment first.");
      return await packOutboundFromScan(ctx, event, fulfillment, args.raw);
    });
  },
});

/** A forgotten item scanned onto a delivery that was already completed, until the return closes. */
export const addToCompletedOutbound = mutation({
  args: {
    eventId: v.id("events"),
    raw: v.string(),
  },
  returns: packResultValidator,
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.addToCompletedOutbound", async () => {
      const event = await requireEvent(ctx, args.eventId);
      const fulfillment = await getLatestCompletedOutbound(ctx, args.eventId);
      if (!fulfillment) appError("OUTBOUND_NONE_COMPLETED", "No completed delivery to add to.");
      if (await findCompletedReturn(ctx, args.eventId)) {
        appError("RETURN_ALREADY_COMPLETED", "The return is already completed, so this delivery can't change.");
      }
      return await packOutboundFromScan(ctx, event, fulfillment, args.raw, { afterCompletion: true });
    });
  },
});

export const setOutboundDisposition = mutation({
  args: {
    unitId: v.id("eventRentalUnits"),
    // "replace" stays accepted for tabs opened before `replaceOutboundUnit` shipped:
    // it records an untagged replacement, as it always did.
    status: v.union(v.literal("replace"), v.literal("no_tag"), v.literal("removed")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.setOutboundDisposition", async () => {
    const unit = await ctx.db.get(args.unitId);
    if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
    const fulfillment = await ctx.db.get(unit.fulfillmentId);
    if (!fulfillment || fulfillment.direction !== "outbound" || fulfillment.status !== "in_progress") {
      appError("OUTBOUND_NOT_IN_PROGRESS", "Outbound fulfillment is not in progress.");
    }
    if (unit.outboundStatus === "scanned") {
      appError("OUTBOUND_SCANNED_IMMUTABLE", "Scanned units cannot be reassigned with a disposition.");
    }
    const now = Date.now();
    const clearsTag = args.status === "no_tag" || args.status === "replace" || unit.outboundStatus === "replace";
    await ctx.db.patch(unit._id, {
      outboundStatus: args.status,
      inventoryItemId: clearsTag ? undefined : unit.inventoryItemId,
      assetId: clearsTag ? undefined : unit.assetId,
      label: unit.outboundStatus === "replace" ? await pullListLabelForUnit(ctx, unit) : unit.label,
      updatedAt: now,
    });
    await syncPullListProgressFromUnits(
      ctx,
      unit.eventId,
      await listUnitsForFulfillment(ctx, unit.fulfillmentId),
    );
    return null;
    });
  },
});

/**
 * "Replace" for a unit that went out as a substitute. Scanning the substitute's
 * tag is optional: without `raw` it behaves like the plain disposition.
 */
export const replaceOutboundUnit = mutation({
  args: {
    unitId: v.id("eventRentalUnits"),
    raw: v.optional(v.string()),
  },
  returns: v.object({ assetId: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.replaceOutboundUnit", async () => {
      const unit = await ctx.db.get(args.unitId);
      if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
      const fulfillment = await ctx.db.get(unit.fulfillmentId);
      if (!fulfillment || fulfillment.direction !== "outbound" || fulfillment.status !== "in_progress") {
        appError("OUTBOUND_NOT_IN_PROGRESS", "Outbound fulfillment is not in progress.");
      }
      if (unit.outboundStatus !== "pending") {
        appError("OUTBOUND_UNIT_NOT_PENDING", "Undo this item first to change what happened to it.");
      }

      const raw = args.raw?.trim();
      let substitute: Doc<"inventoryItems"> | null = null;
      if (raw) {
        substitute = await resolveInventoryItemByScan(ctx, raw);
        if (!substitute) unresolvedScanError(raw);
        if (substitute.lifecycle === "retired") {
          appError("ASSET_RETIRED", `${substitute.assetId} is retired and can't go out. Reinstate it in Inventory first.`);
        }
        if (substitute.lifecycle === "in_repair") {
          appError("ASSET_IN_REPAIR", `${substitute.assetId} is in repair and can't go out. Mark it back in service first.`);
        }
        const siblings = await listUnitsForFulfillment(ctx, fulfillment._id);
        const taken = siblings.find(
          (row) =>
            row._id !== unit._id &&
            row.inventoryItemId === substitute!._id &&
            row.outboundStatus !== "pending" &&
            row.outboundStatus !== "removed",
        );
        if (taken) {
          appError("OUTBOUND_PACK_UNRESOLVED", `${substitute.assetId} is already packed on this delivery.`);
        }
      }

      // The line keeps its type so pull-list counts hold; the label names what actually went.
      const label = substitute
        ? await typeLabel(ctx, substitute.typeId, substitute.assetId ?? unit.label)
        : unit.label;
      await ctx.db.patch(unit._id, {
        outboundStatus: "replace",
        inventoryItemId: substitute?._id,
        assetId: substitute?.assetId,
        label,
        updatedAt: Date.now(),
      });
      await syncPullListProgressFromUnits(
        ctx,
        unit.eventId,
        await listUnitsForFulfillment(ctx, unit.fulfillmentId),
      );
      return { assetId: substitute?.assetId ?? null };
    });
  },
});

/** One tap for the common case: everything left on the list went out, or stayed behind, unscanned. */
export const resolveRemainingOutbound = mutation({
  args: {
    eventId: v.id("events"),
    status: v.union(v.literal("no_tag"), v.literal("removed")),
  },
  returns: v.object({ resolvedCount: v.number() }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.resolveRemainingOutbound", async () => {
      await requireEvent(ctx, args.eventId);
      const fulfillment = await getActiveFulfillment(ctx, args.eventId, "outbound");
      if (!fulfillment) appError("OUTBOUND_NOT_IN_PROGRESS", "No outbound fulfillment in progress.");
      const units = await listUnitsForFulfillment(ctx, fulfillment._id);
      const pending = units.filter((unit) => unit.outboundStatus === "pending");
      const now = Date.now();
      for (const unit of pending) {
        await ctx.db.patch(unit._id, {
          outboundStatus: args.status,
          inventoryItemId: undefined,
          assetId: undefined,
          updatedAt: now,
        });
      }
      await syncPullListProgressFromUnits(
        ctx,
        args.eventId,
        await listUnitsForFulfillment(ctx, fulfillment._id),
      );
      return { resolvedCount: pending.length };
    });
  },
});

/** Reset a scanned or dispositioned outbound unit back to pending (or delete extras added by scan). */
export const undoOutboundUnit = mutation({
  args: { unitId: v.id("eventRentalUnits") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.undoOutboundUnit", async () => {
    const unit = await ctx.db.get(args.unitId);
    if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
    const fulfillment = await ctx.db.get(unit.fulfillmentId);
    if (!fulfillment || fulfillment.direction !== "outbound") {
      appError("OUTBOUND_NOT_IN_PROGRESS", "Outbound fulfillment is not in progress.");
    }
    if (fulfillment.status !== "in_progress") {
      // After the delivery closes, only an extra added through `addToCompletedOutbound` can
      // come back off, and only while nothing has happened to it on the return.
      if (unit.pullListItemId || (await findCompletedReturn(ctx, unit.eventId))) {
        appError("OUTBOUND_NOT_IN_PROGRESS", "Outbound fulfillment is not in progress.");
      }
      if (!unit.addedAfterCompletion) {
        appError(
          "OUTBOUND_NOT_IN_PROGRESS",
          "This item went out with the delivery, so it can't be undone here.",
        );
      }
      if ((unit.returnStatus ?? "pending") !== "pending" || unit.damageReportId) {
        appError(
          "OUTBOUND_UNIT_HAS_RETURN",
          "This item already has a return status. Undo that on the return first.",
        );
      }
    }
    if (unit.outboundStatus === "pending") {
      return null;
    }

    // Extra units created by scanning assets not on the pull list: remove them entirely.
    if (!unit.pullListItemId) {
      await ctx.db.delete(unit._id);
      await syncPullListProgressFromUnits(
        ctx,
        unit.eventId,
        await listUnitsForFulfillment(ctx, unit.fulfillmentId),
      );
      return null;
    }

    const now = Date.now();
    await ctx.db.patch(unit._id, {
      outboundStatus: "pending",
      inventoryItemId: undefined,
      assetId: undefined,
      label: await pullListLabelForUnit(ctx, unit),
      updatedAt: now,
    });
    await syncPullListProgressFromUnits(
      ctx,
      unit.eventId,
      await listUnitsForFulfillment(ctx, unit.fulfillmentId),
    );
    return null;
    });
  },
});

export const completeOutbound = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    emailSent: v.boolean(),
    emailWarning: v.optional(v.string()),
    rentedCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRentalFulfillment.completeOutbound", async () => {
    const event = await requireEvent(ctx, args.eventId);
    const fulfillment = await getActiveFulfillment(ctx, args.eventId, "outbound");
    if (!fulfillment) appError("OUTBOUND_NOT_IN_PROGRESS", "No outbound fulfillment in progress.");

    const units = await listUnitsForFulfillment(ctx, fulfillment._id);
    const pending = units.filter((unit) => unit.outboundStatus === "pending");
    if (pending.length > 0) {
      appError("OUTBOUND_ITEMS_PENDING",
        `Resolve ${pending.length} unchecked item${pending.length === 1 ? "" : "s"} (sent without scanning, replaced or not sent) before completing.`,
      );
    }

    const now = Date.now();
    await ctx.db.patch(fulfillment._id, {
      status: "completed",
      completedAt: now,
      completedByUserId: getUserId(user),
    });
    await syncPullListProgressFromUnits(ctx, args.eventId, units);

    // Rentals print after the delivery is processed, so the brief reflects what
    // was actually pulled/scanned rather than the planned pull list.
    await ctx.scheduler.runAfter(0, internal.printJobs.enqueueForEvent, {
      eventId: args.eventId,
    });

    const rented = units.filter((unit) => isActiveRentedOutbound(unit.outboundStatus));
    const emailResult = await enqueueOutboundPackedEmail(ctx, event, fulfillment, units);
    return {
      emailSent: emailResult.emailSent,
      emailWarning: emailResult.emailSent
        ? undefined
        : `Delivery completed, but the client was not emailed. ${emailResult.emailWarning ?? ""}`.trim(),
      rentedCount: rented.length,
    };
    });
  },
});

export const resendOutboundClientEmail = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    emailSent: v.boolean(),
    emailWarning: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.resendOutboundClientEmail", async () => {
    const event = await requireEvent(ctx, args.eventId);
    const fulfillment = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!fulfillment) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound to notify for.");
    const units = await listUnitsForFulfillment(ctx, fulfillment._id);
    return await enqueueOutboundPackedEmail(ctx, event, fulfillment, units, {
      forceResend: true,
    });
    });
  },
});

export const startReturn = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({ fulfillmentId: v.id("eventRentalFulfillments") }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.startReturn", async () => {
    await requireEvent(ctx, args.eventId);
    const existing = await getActiveFulfillment(ctx, args.eventId, "return");
    if (existing) return { fulfillmentId: existing._id };

    const returnRows = await ctx.db
      .query("eventRentalFulfillments")
      .withIndex("by_eventId_and_direction", (q) =>
        q.eq("eventId", args.eventId).eq("direction", "return"),
      )
      .take(20);
    if (returnRows.some((row) => row.status === "completed")) {
      appError("RETURN_ALREADY_COMPLETED", "Return already completed for this event.");
    }

    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) appError("RETURN_NEEDS_COMPLETED_OUTBOUND", "Complete outbound delivery before starting a return.");

    const rented = (await listUnitsForFulfillment(ctx, outbound._id)).filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    );
    if (!rented.length) appError("RETURN_NOTHING_RENTED", "No rented equipment to return.");

    // Workspace treats missing returnStatus as "pending" — no per-unit patches needed
    // (those writes were saturating subscriptions right as Start return ran).
    const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
      eventId: args.eventId,
      direction: "return",
      status: "in_progress",
      startedAt: Date.now(),
    });

    return { fulfillmentId };
    });
  },
});

export const scanReturnAsset = mutation({
  args: {
    eventId: v.id("events"),
    raw: v.string(),
  },
  returns: v.object({
    unitId: v.id("eventRentalUnits"),
    assetId: v.string(),
    label: v.string(),
    checkedInCount: v.number(),
    skippedAlreadyCount: v.number(),
    skippedNotOnListCount: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.scanReturnAsset", async () => {
    await requireEvent(ctx, args.eventId);
    const returnSession = await getActiveFulfillment(ctx, args.eventId, "return");
    if (!returnSession) appError("RETURN_NOT_STARTED", "Start return fulfillment first.");

    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound found.");

    const root = await resolveInventoryItemByScan(ctx, args.raw);
    if (!root) {
      const normalized = normalizeAssetScanInput(args.raw);
      appError("ASSET_SCAN_UNRESOLVED",
        normalized
          ? `No inventory item matches “${normalized}”. Check the tag and try again.`
          : "Couldn’t read that scan. Try typing the asset tag (for example ALE-0041).",
      );
    }

    // Always expand packouts/containers: root + every nested contained asset.
    const bundle = await listItemWithDescendants(ctx, root._id);
    const units = (await listUnitsForFulfillment(ctx, outbound._id)).filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    );
    const now = Date.now();
    const scannedLabel = await formatScannedAssetLabel(ctx, root);
    const subject = withContentsSuffix(scannedLabel, bundle.length > 1);

    let primaryUnitId: Id<"eventRentalUnits"> | null = null;
    let primaryLabel = root.assetId;
    let checkedInCount = 0;
    let skippedAlreadyCount = 0;
    let skippedNotOnListCount = 0;

    for (const item of bundle) {
      const match = units.find((unit) => unit.inventoryItemId === item._id);
      if (!match) {
        skippedNotOnListCount += 1;
        continue;
      }
      const matchStatus = match.returnStatus ?? "pending";
      if (matchStatus !== "pending" && matchStatus !== "missing") {
        skippedAlreadyCount += 1;
        if (!primaryUnitId) {
          primaryUnitId = match._id;
          primaryLabel = match.label;
        }
        continue;
      }
      await ctx.db.patch(match._id, {
        returnStatus: "scanned",
        updatedAt: now,
      });
      checkedInCount += 1;
      if (!primaryUnitId) {
        primaryUnitId = match._id;
        primaryLabel = match.label;
      }
    }

    if (!primaryUnitId || checkedInCount === 0) {
      if (skippedAlreadyCount > 0) {
        appError("RETURN_ALREADY_CHECKED_IN",
          bundle.length > 1
            ? `${subject} are already checked in.`
            : `${subject} is already checked in.`,
        );
      }
      if (skippedNotOnListCount > 0) {
        appError("RETURN_NOT_ON_LIST",
          bundle.length > 1
            ? `${subject} aren’t on this return — they weren’t packed for this rental (or went out as “no tag”). Use Remaining to mark No tag / Missing instead of scanning.`
            : `${subject} isn’t on this return — it wasn’t packed for this rental (or went out as “no tag”). Use Remaining to mark No tag / Missing instead of scanning.`,
        );
      }
      appError("RETURN_CHECKIN_UNRESOLVED", `Couldn’t check in ${subject}. Try scanning again.`);
    }

    return {
      unitId: primaryUnitId,
      assetId: root.assetId,
      label: primaryLabel,
      checkedInCount,
      skippedAlreadyCount,
      skippedNotOnListCount,
    };
    });
  },
});

export const setReturnDisposition = mutation({
  args: {
    unitId: v.id("eventRentalUnits"),
    status: v.union(
      v.literal("no_tag"),
      v.literal("missing"),
      v.literal("damaged"),
      v.literal("manual"),
    ),
    damageReportId: v.optional(v.id("damageReports")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.setReturnDisposition", async () => {
    const unit = await ctx.db.get(args.unitId);
    if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
    const returnSession = await getActiveFulfillment(ctx, unit.eventId, "return");
    if (!returnSession) appError("RETURN_NOT_IN_PROGRESS", "Return fulfillment is not in progress.");
    if (!isActiveRentedOutbound(unit.outboundStatus)) {
      appError("UNIT_NOT_RENTED", "Unit is not part of the active rented set.");
    }
    if (args.status === "damaged" && !args.damageReportId) {
      appError("DAMAGE_REPORT_REQUIRED", "Damaged disposition requires a damage report.");
    }
    await ctx.db.patch(unit._id, {
      returnStatus: args.status,
      damageReportId: args.damageReportId,
      updatedAt: Date.now(),
    });
    return null;
    });
  },
});

/** Reset a checked-in or dispositioned return unit back to pending. */
export const undoReturnUnit = mutation({
  args: { unitId: v.id("eventRentalUnits") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.undoReturnUnit", async () => {
    const unit = await ctx.db.get(args.unitId);
    if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
    const returnSession = await getActiveFulfillment(ctx, unit.eventId, "return");
    if (!returnSession) appError("RETURN_NOT_IN_PROGRESS", "Return fulfillment is not in progress.");
    if (!isActiveRentedOutbound(unit.outboundStatus)) {
      appError("UNIT_NOT_RENTED", "Unit is not part of the active rented set.");
    }
    if ((unit.returnStatus ?? "pending") === "pending") {
      return null;
    }
    await ctx.db.patch(unit._id, {
      returnStatus: "pending",
      damageReportId: undefined,
      updatedAt: Date.now(),
    });
    return null;
    });
  },
});

/** Bulk close-out for a return: everything left either came back or didn't. */
export const resolveRemainingReturn = mutation({
  args: {
    eventId: v.id("events"),
    outcome: v.union(v.literal("came_back"), v.literal("missing")),
    /** Limit to units that went out without a tag (nothing to scan). */
    onlyUntagged: v.optional(v.boolean()),
  },
  returns: v.object({ resolvedCount: v.number() }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.resolveRemainingReturn", async () => {
      await requireEvent(ctx, args.eventId);
      const returnSession = await getActiveFulfillment(ctx, args.eventId, "return");
      if (!returnSession) appError("RETURN_NOT_IN_PROGRESS", "Return fulfillment is not in progress.");
      const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
      if (!outbound) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound found.");
      const pending = (await listUnitsForFulfillment(ctx, outbound._id)).filter(
        (unit) =>
          isActiveRentedOutbound(unit.outboundStatus) &&
          (unit.returnStatus ?? "pending") === "pending" &&
          (!args.onlyUntagged || !unit.inventoryItemId),
      );
      const now = Date.now();
      for (const unit of pending) {
        await ctx.db.patch(unit._id, {
          returnStatus:
            args.outcome === "missing" ? "missing" : unit.inventoryItemId ? "manual" : "no_tag",
          updatedAt: now,
        });
      }
      return { resolvedCount: pending.length };
    });
  },
});

async function requireMissingAfterReturn(ctx: MutationCtx, unit: Doc<"eventRentalUnits">) {
  if (!isMissingUnit(unit)) appError("RETURN_UNIT_NOT_MISSING", "That unit isn't marked missing.");
  if (!(await findCompletedReturn(ctx, unit.eventId))) {
    appError("RETURN_NOT_COMPLETED", "The return hasn't been completed yet.");
  }
}

/** A unit marked missing at return turned up, with or without its tag. */
export const markMissingFound = mutation({
  args: { unitId: v.id("eventRentalUnits") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.markMissingFound", async () => {
      const unit = await ctx.db.get(args.unitId);
      if (!unit) appError("RENTAL_UNIT_NOT_FOUND", "Rental unit not found.");
      await requireMissingAfterReturn(ctx, unit);
      const item = unit.inventoryItemId ? await ctx.db.get(unit.inventoryItemId) : null;
      if (item?.lifecycle === "retired") {
        appError("ASSET_RETIRED", `${unit.assetId ?? unit.label} was retired. Reinstate it in Inventory first.`);
      }
      await ctx.db.patch(unit._id, { returnStatus: "manual", updatedAt: Date.now() });
      return null;
    });
  },
});

/** Scan a unit that was marked missing when the return closed. A case brings its contents. */
export const lateCheckInReturnAsset = mutation({
  args: {
    eventId: v.id("events"),
    raw: v.string(),
  },
  returns: v.object({
    assetId: v.string(),
    label: v.string(),
    checkedInCount: v.number(),
  }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.lateCheckInReturnAsset", async () => {
      await requireEvent(ctx, args.eventId);
      if (!(await findCompletedReturn(ctx, args.eventId))) {
        appError("RETURN_NOT_COMPLETED", "The return hasn't been completed yet.");
      }
      const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
      if (!outbound) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound found.");

      const root = await resolveInventoryItemByScan(ctx, args.raw);
      if (!root) unresolvedScanError(args.raw);
      if (root.lifecycle === "retired") {
        appError("ASSET_RETIRED", `${root.assetId} was retired. Reinstate it in Inventory first.`);
      }
      const bundle = (await listItemWithDescendants(ctx, root._id)).filter(
        (item) => item.lifecycle !== "retired",
      );
      const units = (await listUnitsForFulfillment(ctx, outbound._id)).filter(
        (unit) => isActiveRentedOutbound(unit.outboundStatus) && unit.inventoryItemId,
      );
      const now = Date.now();
      let checkedInCount = 0;
      let label = root.assetId;
      let alreadyIn = false;
      for (const item of bundle) {
        const match = units.find((unit) => unit.inventoryItemId === item._id);
        if (!match) continue;
        if (!isMissingUnit(match)) {
          alreadyIn = true;
          continue;
        }
        await ctx.db.patch(match._id, { returnStatus: "scanned", updatedAt: now });
        if (checkedInCount === 0) label = match.label;
        checkedInCount += 1;
      }
      if (checkedInCount === 0) {
        const subject = await formatScannedAssetLabel(ctx, root);
        appError(
          "RETURN_NOT_MISSING",
          alreadyIn
            ? `${subject} was already checked in.`
            : `${subject} wasn’t marked missing on this return.`,
        );
      }
      return { assetId: root.assetId, label, checkedInCount };
    });
  },
});

/** The "missing from <event>" chip on an item: its latest rental ended with it unreturned. */
export const getMissingForItem = query({
  args: { inventoryItemId: v.id("inventoryItems") },
  returns: v.union(
    v.null(),
    v.object({
      unitId: v.id("eventRentalUnits"),
      eventId: v.id("events"),
      eventTitle: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    const item = await ctx.db.get(args.inventoryItemId);
    if (!item || item.lifecycle === "retired") return null;
    const rows = await ctx.db
      .query("eventRentalUnits")
      .withIndex("by_inventoryItemId", (q) => q.eq("inventoryItemId", args.inventoryItemId))
      .order("desc")
      .take(50);
    const rented = rows.filter((unit) => isActiveRentedOutbound(unit.outboundStatus));
    const wentOutAt = new Map<Id<"eventRentalFulfillments">, number>();
    for (const unit of rented) {
      if (wentOutAt.has(unit.fulfillmentId)) continue;
      const fulfillment = await ctx.db.get(unit.fulfillmentId);
      wentOutAt.set(unit.fulfillmentId, fulfillment?.completedAt ?? fulfillment?.startedAt ?? 0);
    }
    const latest = rented.sort(
      (a, b) => (wentOutAt.get(b.fulfillmentId) ?? 0) - (wentOutAt.get(a.fulfillmentId) ?? 0),
    )[0];
    if (!latest || !isMissingUnit(latest)) return null;
    if (!(await findCompletedReturn(ctx, latest.eventId))) return null;
    const event = await ctx.db.get(latest.eventId);
    if (!event) return null;
    return { unitId: latest._id, eventId: event._id, eventTitle: event.title };
  },
});

export const completeReturn = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    emailSent: v.boolean(),
    emailWarning: v.optional(v.string()),
    missingCount: v.number(),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("eventRentalFulfillment.completeReturn", async () => {
    const event = await requireEvent(ctx, args.eventId);
    const returnSession = await getActiveFulfillment(ctx, args.eventId, "return");
    if (!returnSession) appError("RETURN_NOT_IN_PROGRESS", "No return fulfillment in progress.");

    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound found.");

    const units = (await listUnitsForFulfillment(ctx, outbound._id)).filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    );
    const pending = units.filter((unit) => (unit.returnStatus ?? "pending") === "pending");
    if (pending.length > 0) {
      appError("RETURN_ITEMS_PENDING",
        `Resolve ${pending.length} unchecked item${pending.length === 1 ? "" : "s"} before completing the return.`,
      );
    }

    const now = Date.now();
    await ctx.db.patch(returnSession._id, {
      status: "completed",
      completedAt: now,
      completedByUserId: getUserId(user),
    });

    const emailResult = await enqueueReturnProcessedEmail(ctx, event, returnSession, units);
    return {
      emailSent: emailResult.emailSent,
      emailWarning: emailResult.emailSent
        ? undefined
        : `Return completed, but the client was not emailed. ${emailResult.emailWarning ?? ""}`.trim(),
      missingCount: units.filter(isMissingUnit).length,
    };
    });
  },
});

export const resendReturnClientEmail = mutation({
  args: { eventId: v.id("events") },
  returns: v.object({
    emailSent: v.boolean(),
    emailWarning: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    await requireCrew(ctx);
    return await withReportableErrors("eventRentalFulfillment.resendReturnClientEmail", async () => {
    const event = await requireEvent(ctx, args.eventId);
    const outbound = await getLatestCompletedOutbound(ctx, args.eventId);
    if (!outbound) appError("OUTBOUND_NONE_COMPLETED", "No completed outbound found.");
    const returnRows = await ctx.db
      .query("eventRentalFulfillments")
      .withIndex("by_eventId_and_direction", (q) =>
        q.eq("eventId", args.eventId).eq("direction", "return"),
      )
      .take(20);
    const returnSession = returnRows.find((row) => row.status === "completed");
    if (!returnSession) appError("RETURN_NONE_COMPLETED", "No completed return to notify for.");
    const units = (await listUnitsForFulfillment(ctx, outbound._id)).filter((unit) =>
      isActiveRentedOutbound(unit.outboundStatus),
    );
    return await enqueueReturnProcessedEmail(ctx, event, returnSession, units, {
      forceResend: true,
    });
    });
  },
});
