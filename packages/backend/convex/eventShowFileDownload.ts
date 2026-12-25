"use node";

import { v } from "convex/values";
import type { FunctionReturnType } from "convex/server";
import {
  buildShowPackage,
  checkStartingFile,
  fileStem,
  loadStartingBlueprint,
  type PatchPlan,
  type ShowBandInput,
  type ShowTarget,
  type WingSnap,
} from "@arbor/show-file/node";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { action, type ActionCtx } from "./_generated/server";

type EventRiderRow = FunctionReturnType<typeof api.bandRiders.listForEvent>[number];

const targetValidator = v.optional(
  v.union(
    v.literal("wing"),
    v.literal("x32"),
    v.literal("x32-ms"),
    v.literal("xair"),
    v.literal("xair-ms"),
  ),
);

const previewRowValidator = v.object({
  span: v.string(),
  name: v.string(),
  patch: v.string(),
  stereo: v.boolean(),
  phantom: v.boolean(),
  bands: v.array(v.string()),
});

/**
 * The starting file this event builds from (its own, else its venue's), or
 * undefined for Arbor's built-in Default.snap. A stored file that no longer
 * reads as a snapshot falls back to the built-in one, with a warning.
 */
async function startingTemplate(
  ctx: ActionCtx,
  eventId: Id<"events">,
): Promise<{ template?: WingSnap; warnings: string[] }> {
  const storageId = await ctx.runQuery(internal.showTemplates.effectiveStorageId, { eventId });
  if (!storageId) return { warnings: [] };
  const blob = await ctx.storage.get(storageId);
  const check = blob ? checkStartingFile(await blob.text()) : null;
  if (!check?.ok) {
    return { warnings: ["The starting file couldn't be read, so Arbor's default was used."] };
  }
  return { template: loadStartingBlueprint(check.snap), warnings: [] };
}

/** One FX slot in the generated file (`@arbor/show-file` `FxRackSlot`). */
const fxRackSlotValidator = v.object({
  slot: v.number(),
  model: v.union(v.string(), v.null()),
  name: v.string(),
  purpose: v.string(),
  state: v.union(v.literal("active"), v.literal("loaded"), v.literal("free"), v.literal("desk")),
  detail: v.union(v.string(), v.null()),
  feeds: v.array(v.string()),
  feedNote: v.union(v.string(), v.null()),
  returns: v.union(v.string(), v.null()),
  premium: v.union(v.boolean(), v.null()),
});

/** The desk's FX rack as the night file holds it (`@arbor/show-file` `FxRack`). */
const fxRackValidator = v.object({
  target: v.union(
    v.literal("wing"),
    v.literal("x32"),
    v.literal("x32-ms"),
    v.literal("xair"),
    v.literal("xair-ms"),
  ),
  desk: v.union(v.literal("wing"), v.literal("x32"), v.literal("xair")),
  summary: v.string(),
  slots: v.array(fxRackSlotValidator),
  notes: v.array(v.string()),
});

/** Riders with inputs, in show order, as the show-file builders consume them. */
function bandsFromRows(rows: EventRiderRow[]): ShowBandInput[] {
  const bands: ShowBandInput[] = [];
  for (const row of rows) {
    if (!row.rider || row.rider.inputs.length === 0) continue;
    bands.push({
      bandName: row.bandName,
      fileStem: fileStem(row.bandName),
      role: row.role,
      inputs: row.rider.inputs,
      // Monitor buses are placed from the plot: which mix each wedge feeds.
      stage: row.rider.stage,
      items: row.rider.items,
      monitorMixes: row.rider.monitorMixes,
    });
  }
  return bands;
}

export const downloadByEventId = action({
  args: {
    eventId: v.id("events"),
    /** Desk to build for. Defaults to the WING. */
    target: targetValidator,
  },
  returns: v.object({
    bytes: v.bytes(),
    fileName: v.string(),
    warnings: v.array(v.string()),
    /** Set when the saved starting file could not be used. Always worth showing. */
    startingFileWarning: v.union(v.null(), v.string()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    bytes: ArrayBuffer;
    fileName: string;
    warnings: string[];
    startingFileWarning: string | null;
  }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("You must be signed in.");

    const detail = await ctx.runQuery(api.events.get, {
      id: args.eventId,
      detail: "schedule",
    });
    if (!detail?.event) throw new Error("Event not found.");

    const rows: EventRiderRow[] = await ctx.runQuery(api.bandRiders.listForEvent, {
      eventId: args.eventId,
    });
    const bands = bandsFromRows(rows);

    const plan: PatchPlan | null = await ctx.runQuery(api.eventPatchPlan.get, {
      eventId: args.eventId,
    });

    const starting = await startingTemplate(ctx, args.eventId);
    const result = buildShowPackage({
      eventName: detail.event.title,
      bands,
      plan: plan ?? undefined,
      template: starting.template,
      target: args.target as ShowTarget | undefined,
    });

    const bytes = new ArrayBuffer(result.zipBytes.byteLength);
    new Uint8Array(bytes).set(result.zipBytes);

    return {
      bytes,
      fileName: result.fileName,
      startingFileWarning: starting.warnings[0] ?? null,
      warnings: [...starting.warnings, ...result.warnings],
    };
  },
});

/**
 * The same build as the download, without the archive: warnings plus a
 * channel-by-channel view and the FX rack, so the crew can read the report
 * before downloading.
 */
export const previewByEventId = action({
  args: {
    eventId: v.id("events"),
    target: targetValidator,
  },
  returns: v.object({
    target: v.union(
      v.literal("wing"),
      v.literal("x32"),
      v.literal("x32-ms"),
      v.literal("xair"),
      v.literal("xair-ms"),
    ),
    warnings: v.array(v.string()),
    scenes: v.array(v.string()),
    preview: v.array(previewRowValidator),
    /** Every FX slot the night file holds, explained (the Studio's FX view). */
    fxRack: fxRackValidator,
  }),
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("You must be signed in.");

    const detail = await ctx.runQuery(api.events.get, {
      id: args.eventId,
      detail: "schedule",
    });
    if (!detail?.event) throw new Error("Event not found.");

    const rows: EventRiderRow[] = await ctx.runQuery(api.bandRiders.listForEvent, {
      eventId: args.eventId,
    });
    const bands = bandsFromRows(rows);

    const plan: PatchPlan | null = await ctx.runQuery(api.eventPatchPlan.get, {
      eventId: args.eventId,
    });

    const starting = await startingTemplate(ctx, args.eventId);
    const result = buildShowPackage({
      eventName: detail.event.title,
      bands,
      plan: plan ?? undefined,
      template: starting.template,
      target: args.target as ShowTarget | undefined,
      archive: false,
    });

    return {
      target: result.target,
      warnings: [...starting.warnings, ...result.warnings],
      scenes: result.sceneNames,
      preview: result.preview,
      fxRack: result.fxRack,
    };
  },
});
