import { v, type Infer } from "convex/values";
import { checkStartingFile } from "@arbor/show-file";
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

async function venueChainTemplate(
  ctx: QueryCtx,
  venueId: Id<"venues"> | undefined,
): Promise<{ venue: Doc<"venues">; template: ShowTemplate } | null> {
  let current = venueId ? await ctx.db.get(venueId) : null;
  for (let depth = 0; current && depth < MAX_VENUE_DEPTH; depth++) {
    if (current.showTemplate) return { venue: current, template: current.showTemplate };
    current = current.parentId ? await ctx.db.get(current.parentId) : null;
  }
  return null;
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
    event: v.union(v.null(), infoValue),
    venue: v.union(
      v.null(),
      v.object({
        venueId: v.id("venues"),
        venueName: v.string(),
        /** The venue (this one or a parent) whose file applies, if any. */
        from: v.union(v.null(), v.object({ venueId: v.id("venues"), venueName: v.string() })),
        template: v.union(v.null(), infoValue),
      }),
    ),
    canSetVenue: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    const venueDoc = event.venueId ? await ctx.db.get(event.venueId) : null;
    const inherited = await venueChainTemplate(ctx, event.venueId);
    const source = event.showTemplate ? "event" : inherited ? "venue" : "builtin";
    return {
      source,
      event: event.showTemplate ? info(event.showTemplate) : null,
      venue: venueDoc
        ? {
            venueId: venueDoc._id,
            venueName: venueDoc.path || venueDoc.name,
            from: inherited
              ? { venueId: inherited.venue._id, venueName: inherited.venue.path || inherited.venue.name }
              : null,
            template: inherited ? info(inherited.template) : null,
          }
        : null,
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
    return (await venueChainTemplate(ctx, event.venueId))?.template.storageId ?? null;
  },
});

async function assertCanSet(ctx: QueryCtx, target: Target): Promise<void> {
  await requireArborInternalContext(ctx);
  if (target.kind === "event") {
    if (!(await ctx.db.get(target.eventId))) throw new Error("Event not found.");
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

export const checkCanSet = internalQuery({
  args: { target: targetValue },
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, args) => {
    await assertCanSet(ctx, args.target);
    const user = await requireAuth(ctx);
    return user.name?.trim() || null;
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
    if (previous && previous !== args.template.storageId) await ctx.storage.delete(previous);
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
  handler: async (ctx, args) => {
    const uploadedByName = await ctx.runQuery(internal.showTemplates.checkCanSet, { target: args.target });
    const blob = await ctx.storage.get(args.storageId);
    if (!blob) return { ok: false as const, error: "The upload didn't arrive. Try again." };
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
    await ctx.storage.delete(storageId);
    return null;
  },
});
