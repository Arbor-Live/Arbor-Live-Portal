import { v, type Infer } from "convex/values";
import { MAX_STARTING_FILE_BYTES, checkStartingFile } from "@arbor/show-file";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type QueryCtx,
} from "./_generated/server";
import { hasVerticalOrAdmin, requireArborInternalContext, requireAuth } from "./lib/auth";
import { requireEventEditAccess } from "./lib/eventAccess";
import { deleteShowTemplateFile } from "./lib/showTemplateFile";
import { showTemplateValue } from "./schema";

/**
 * Show-file starting points: a crew's own WING snapshot used as the blueprint
 * instead of Arbor's built-in Default.snap. An event's own file wins; else the
 * venue's, walking up parent venues (a room inherits its building's desk);
 * else the built-in one.
 */

const targetValue = v.union(
  v.object({ kind: v.literal("event"), eventId: v.id("events") }),
  v.object({ kind: v.literal("venue"), venueId: v.id("venues") }),
);
type Target = Infer<typeof targetValue>;
type ShowTemplate = Infer<typeof showTemplateValue>;

const infoValue = v.object({
  fileName: v.string(),
  uploadedAt: v.number(),
  uploadedByName: v.optional(v.string()),
  summary: showTemplateValue.fields.summary,
  notes: v.array(v.string()),
});

const info = (template: ShowTemplate) => ({
  fileName: template.fileName,
  uploadedAt: template.uploadedAt,
  ...(template.uploadedByName ? { uploadedByName: template.uploadedByName } : {}),
  summary: template.summary,
  notes: template.notes,
});

/** Parent venues are a short chain; this only guards a cycle in bad data. */
const MAX_VENUE_DEPTH = 8;

/** The event's venue and the places it sits inside, nearest first. */
async function venueChain(ctx: QueryCtx, venueId: Id<"venues"> | undefined): Promise<Doc<"venues">[]> {
  const chain: Doc<"venues">[] = [];
  let current = venueId ? await ctx.db.get(venueId) : null;
  while (current && chain.length < MAX_VENUE_DEPTH) {
    chain.push(current);
    current = current.parentId ? await ctx.db.get(current.parentId) : null;
  }
  return chain;
}

/** Whether the viewer may set a venue's starting file (it affects every show there). */
async function canSetVenueTemplate(ctx: QueryCtx): Promise<boolean> {
  const user = await requireAuth(ctx);
  return await hasVerticalOrAdmin(ctx, user, "Operations");
}

/** What the Studio shows: which starting file this event builds from, and why. */
export const forEvent = query({
  args: { eventId: v.id("events") },
  returns: v.object({
    source: v.union(v.literal("event"), v.literal("venue"), v.literal("builtin")),
    /** The file in use, or null for Arbor's built-in one. */
    active: v.union(v.null(), infoValue),
    /** The venue the file in use comes from, when it is a venue's. */
    activeVenueName: v.union(v.null(), v.string()),
    /** The venue and the places it sits inside, nearest first, with their own files. */
    venues: v.array(
      v.object({
        venueId: v.id("venues"),
        name: v.string(),
        fileName: v.union(v.null(), v.string()),
      }),
    ),
    canSetVenue: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    const chain = await venueChain(ctx, event.venueId);
    const house = chain.find((venue) => venue.showTemplate);
    const template = event.showTemplate ?? house?.showTemplate;
    return {
      source: event.showTemplate ? "event" : house ? "venue" : "builtin",
      active: template ? info(template) : null,
      activeVenueName: !event.showTemplate && house ? house.name : null,
      venues: chain.map((venue) => ({
        venueId: venue._id,
        name: venue.name,
        fileName: venue.showTemplate?.fileName ?? null,
      })),
      canSetVenue: await canSetVenueTemplate(ctx),
    } as const;
  },
});

/** The storage file the event's show file builds from, or null for the built-in one. */
export const effectiveStorageId = internalQuery({
  args: { eventId: v.id("events") },
  returns: v.union(v.null(), v.id("_storage")),
  handler: async (ctx, args) => {
    const event = await ctx.db.get(args.eventId);
    if (!event) return null;
    if (event.showTemplate) return event.showTemplate.storageId;
    const chain = await venueChain(ctx, event.venueId);
    return chain.find((venue) => venue.showTemplate)?.showTemplate?.storageId ?? null;
  },
});

async function assertCanSet(ctx: QueryCtx, target: Target): Promise<void> {
  await requireArborInternalContext(ctx);
  if (target.kind === "event") {
    await requireEventEditAccess(ctx, target.eventId);
    return;
  }
  if (!(await ctx.db.get(target.venueId))) throw new Error("Venue not found.");
  if (!(await canSetVenueTemplate(ctx))) {
    throw new Error("Only Operations or an admin can set a venue's starting file.");
  }
}

export const generateUploadUrl = mutation({
  args: { target: targetValue },
  returns: v.string(),
  handler: async (ctx, args) => {
    await assertCanSet(ctx, args.target);
    return await ctx.storage.generateUploadUrl();
  },
});

/** An upload is attached right after it lands; anything older is not this upload. */
const UPLOAD_WINDOW_MS = 60 * 60 * 1000;

/** Whether an event or venue already starts from this stored file. */
async function isAttached(ctx: QueryCtx, storageId: Id<"_storage">): Promise<boolean> {
  const event = await ctx.db
    .query("events")
    .withIndex("by_showTemplateStorageId", (q) => q.eq("showTemplate.storageId", storageId))
    .first();
  if (event) return true;
  const venue = await ctx.db
    .query("venues")
    .withIndex("by_showTemplateStorageId", (q) => q.eq("showTemplate.storageId", storageId))
    .first();
  return venue !== null;
}

/**
 * Whether the caller may set the target, and whether the stored file is a fresh
 * upload nothing uses yet. `attach` deletes files that fail its check, and a
 * replaced file is deleted too, so one file must never serve two places.
 */
export const checkUpload = internalQuery({
  args: { target: targetValue, storageId: v.id("_storage") },
  returns: v.object({
    uploadedByName: v.union(v.null(), v.string()),
    upload: v.union(v.literal("ok"), v.literal("missing"), v.literal("too_big")),
  }),
  handler: async (ctx, args) => {
    await assertCanSet(ctx, args.target);
    const user = await requireAuth(ctx);
    const file = await ctx.db.system.get(args.storageId);
    const fresh =
      file !== null &&
      Date.now() - file._creationTime < UPLOAD_WINDOW_MS &&
      !(await isAttached(ctx, args.storageId));
    return {
      uploadedByName: user.name?.trim() || null,
      upload: !fresh ? "missing" : file.size > MAX_STARTING_FILE_BYTES ? "too_big" : "ok",
    } as const;
  },
});

export const save = internalMutation({
  args: { target: targetValue, template: showTemplateValue },
  returns: v.null(),
  handler: async (ctx, args) => {
    const id = args.target.kind === "event" ? args.target.eventId : args.target.venueId;
    const doc = await ctx.db.get(id);
    if (!doc) throw new Error("Not found.");
    const previous = doc.showTemplate?.storageId;
    await ctx.db.patch(id, { showTemplate: args.template, updatedAt: Date.now() });
    if (previous && previous !== args.template.storageId) await deleteShowTemplateFile(ctx, previous);
    return null;
  },
});

/**
 * Check an uploaded file is a full WING snapshot and make it the starting
 * point. A file that isn't one is deleted and the reason returned — never
 * saved half-understood.
 */
export const attach = action({
  args: { target: targetValue, storageId: v.id("_storage"), fileName: v.string() },
  returns: v.union(
    v.object({ ok: v.literal(true), notes: v.array(v.string()) }),
    v.object({ ok: v.literal(false), error: v.string() }),
  ),
  handler: async (
    ctx,
    args,
  ): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }> => {
    const { uploadedByName, upload } = await ctx.runQuery(internal.showTemplates.checkUpload, {
      target: args.target,
      storageId: args.storageId,
    });
    const blob = upload === "missing" ? null : await ctx.storage.get(args.storageId);
    if (!blob) return { ok: false as const, error: "The upload didn't arrive. Try again." };
    if (upload === "too_big") {
      await ctx.storage.delete(args.storageId);
      return { ok: false as const, error: "That file is too big to be a WING snapshot." };
    }
    const check = checkStartingFile(await blob.text());
    if (!check.ok) {
      await ctx.storage.delete(args.storageId);
      return { ok: false as const, error: check.error };
    }
    await ctx.runMutation(internal.showTemplates.save, {
      target: args.target,
      template: {
        storageId: args.storageId,
        fileName: args.fileName.trim().slice(0, 120) || "starting.snap",
        uploadedAt: Date.now(),
        ...(uploadedByName ? { uploadedByName } : {}),
        summary: check.summary,
        notes: check.notes,
      },
    });
    return { ok: true as const, notes: check.notes };
  },
});

/** Go back to the venue's (or the built-in) starting file. */
export const clear = mutation({
  args: { target: targetValue },
  returns: v.null(),
  handler: async (ctx, args) => {
    await assertCanSet(ctx, args.target);
    const id = args.target.kind === "event" ? args.target.eventId : args.target.venueId;
    const doc = await ctx.db.get(id);
    const storageId = doc?.showTemplate?.storageId;
    if (!doc || !storageId) return null;
    await ctx.db.patch(id, { showTemplate: undefined, updatedAt: Date.now() });
    await deleteShowTemplateFile(ctx, storageId);
    return null;
  },
});
