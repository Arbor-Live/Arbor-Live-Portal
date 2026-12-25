import { v, type Infer } from "convex/values";
import { readDeskFile } from "@arbor/show-file";
import { api, internal } from "./_generated/api";
import { action, internalQuery } from "./_generated/server";
import { resolveStoredR2AssetUrl } from "./inventoryR2";
import { appError } from "./lib/errors";
import { parseStoredR2Asset } from "./lib/inventoryUpload";

/** Console saves the Show File Studio can read back (WING snapshot, X32 scene). */
const READABLE_DESK_FILE = /\.(snap|scn)$/i;
/** A full WING snapshot is about 1 MB of JSON; far past that is not one. */
const MAX_DESK_FILE_BYTES = 8 * 1024 * 1024;

const deskFileValue = v.object({
  artifactId: v.id("eventArtifacts"),
  title: v.string(),
  fileName: v.string(),
  createdAt: v.number(),
});

const deskKindValue = v.union(v.literal("wing"), v.literal("x32"));
const deskSocketValue = v.object({
  socket: v.number(),
  name: v.string(),
  color: v.optional(v.number()),
  phantom: v.optional(v.boolean()),
  stereo: v.optional(v.boolean()),
});

function deskFileName(linkUrl: string | undefined): string | null {
  const parsed = parseStoredR2Asset(linkUrl);
  if (parsed?.kind !== "r2") return null;
  const base = parsed.key.split("/").pop() ?? "";
  return READABLE_DESK_FILE.test(base) ? base : null;
}

/** The event's uploaded desk files, newest first. */
export const listForEvent = internalQuery({
  args: { eventId: v.id("events") },
  returns: v.array(deskFileValue),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("eventArtifacts")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .order("desc")
      .take(200);
    const files = [];
    for (const row of rows) {
      if (!row.active) continue;
      const fileName = deskFileName(row.linkUrl);
      if (!fileName) continue;
      files.push({ artifactId: row._id, title: row.title, fileName, createdAt: row.createdAt });
    }
    return files;
  },
});

export const artifactLink = internalQuery({
  args: { eventId: v.id("events"), artifactId: v.id("eventArtifacts") },
  returns: v.union(v.null(), v.object({ linkUrl: v.string(), fileName: v.string() })),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.artifactId);
    if (!row || row.eventId !== args.eventId || !row.active || !row.linkUrl) return null;
    const fileName = deskFileName(row.linkUrl);
    return fileName ? { linkUrl: row.linkUrl, fileName } : null;
  },
});

/** Desk files on the event's Files that the Studio can import. */
export const list = action({
  args: { eventId: v.id("events") },
  returns: v.array(deskFileValue),
  handler: async (ctx, args): Promise<Array<typeof deskFileValue.type>> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("You must be signed in.");
    await ctx.runQuery(api.eventPatchPlan.get, { eventId: args.eventId });
    return await ctx.runQuery(internal.eventDeskFiles.listForEvent, { eventId: args.eventId });
  },
});

/**
 * What an uploaded desk file says is on each socket, read server-side (no
 * bucket CORS to depend on, and no megabyte of JSON sent to the browser). Only
 * the event's own R2 uploads — never an arbitrary URL.
 */
export const read = action({
  args: { eventId: v.id("events"), artifactId: v.id("eventArtifacts") },
  returns: v.object({ fileName: v.string(), kind: deskKindValue, sockets: v.array(deskSocketValue) }),
  handler: async (
    ctx,
    args,
  ): Promise<{ fileName: string; kind: Infer<typeof deskKindValue>; sockets: Infer<typeof deskSocketValue>[] }> => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("You must be signed in.");
    await ctx.runQuery(api.eventPatchPlan.get, { eventId: args.eventId });
    const link = await ctx.runQuery(internal.eventDeskFiles.artifactLink, args);
    if (!link) throw new Error("That file isn't a desk file on this event.");
    const url = await resolveStoredR2AssetUrl(link.linkUrl, { expiresIn: 120 });
    if (!url) throw new Error("Couldn't find that file in storage.");
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Couldn't download that file (${response.status}).`);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_DESK_FILE_BYTES) throw new Error("That desk file is too big to read.");
    const text = await response.text();
    if (text.length > MAX_DESK_FILE_BYTES) throw new Error("That desk file is too big to read.");
    try {
      const desk = readDeskFile(text);
      return {
        fileName: link.fileName,
        kind: desk.kind,
        sockets: [...desk.sockets].map(([socket, entry]) => ({ socket, ...entry })),
      };
    } catch (error) {
      return appError("DESK_FILE_UNREADABLE", error instanceof Error ? error.message : "Couldn't read that file.");
    }
  },
});
