import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx } from "./_generated/server";
import { requireArborInternalContext, requireAuth, requireOperationsAccess } from "./lib/auth";
import { deleteShowTemplateFile } from "./lib/showTemplateFile";
import {
  assertValidVenueType,
  DEFAULT_CIRCUIT_AMPERAGE,
  DEFAULT_CIRCUIT_VOLTAGE,
  type VenueKind,
} from "./lib/venueTypes";
import {
  buildVenuePath,
  isVenueDescendant,
  normalizeNicknames,
  normalizeVenueName,
  resolveInheritedVenueFields,
  syncDenormalizedVenueName,
} from "./lib/venues";
import {
  collectKeysFromVenue,
  diffReleasedR2Keys,
  releaseR2KeysIfUnreferenced,
} from "./lib/r2Lifecycle";

const venueKindValue = v.union(v.literal("building"), v.literal("indoor"), v.literal("outdoor"));

const circuitValue = v.object({
  label: v.string(),
  voltage: v.number(),
  amperage: v.number(),
});

const documentationLinkValue = v.object({
  title: v.string(),
  url: v.string(),
});

const venueFileValue = v.object({
  title: v.string(),
  r2Key: v.string(),
  fileName: v.string(),
  contentType: v.string(),
});

function trimOptional(value: string | undefined) {
  const out = value?.trim();
  return out ? out : undefined;
}

function normalizeCircuits(
  circuits:
    | Array<{ label: string; voltage: number; amperage: number }>
    | undefined,
) {
  if (!circuits) return undefined;
  const cleaned = circuits
    .map((circuit) => ({
      label: circuit.label.trim(),
      voltage: circuit.voltage || DEFAULT_CIRCUIT_VOLTAGE,
      amperage: circuit.amperage || DEFAULT_CIRCUIT_AMPERAGE,
    }))
    .filter((circuit) => circuit.label.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeLinks(links: Array<{ title: string; url: string }> | undefined) {
  if (!links) return undefined;
  const cleaned = links
    .map((link) => ({
      title: link.title.trim() || "Link",
      url: link.url.trim(),
    }))
    .filter((link) => link.url.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeFiles(
  files:
    | Array<{ title: string; r2Key: string; fileName: string; contentType: string }>
    | undefined,
) {
  if (!files) return undefined;
  const cleaned = files
    .map((file) => ({
      title: file.title.trim() || file.fileName.trim() || "File",
      r2Key: file.r2Key.trim(),
      fileName: file.fileName.trim(),
      contentType: file.contentType.trim() || "application/octet-stream",
    }))
    .filter((file) => file.r2Key.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

const venueFieldsArgs = {
  name: v.string(),
  nicknames: v.optional(v.array(v.string())),
  parentId: v.optional(v.id("venues")),
  kind: venueKindValue,
  venueType: v.string(),
  capacity: v.optional(v.number()),
  address: v.optional(v.string()),
  googleMapsUrl: v.optional(v.string()),
  notesJson: v.optional(v.string()),
  circuits: v.optional(v.array(circuitValue)),
  documentationLinks: v.optional(v.array(documentationLinkValue)),
  files: v.optional(v.array(venueFileValue)),
  contactName: v.optional(v.string()),
  contactEmail: v.optional(v.string()),
  contactPhone: v.optional(v.string()),
};

export const list = query({
  args: {},
  handler: async (ctx) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const venues = await ctx.db.query("venues").withIndex("by_path").take(500);
    return venues.sort((a, b) => a.path.localeCompare(b.path));
  },
});

export const get = query({
  args: { id: v.id("venues") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await ctx.db.get(args.id);
  },
});

/** Full venue details for event page sheet (arbor staff, including crew). */
export const getDetails = query({
  args: { id: v.id("venues") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const venue = await ctx.db.get(args.id);
    if (!venue) return null;

    const inherited = await resolveInheritedVenueFields(ctx, venue.parentId);
    const ownContact = Boolean(
      venue.contactName?.trim() || venue.contactEmail?.trim() || venue.contactPhone?.trim(),
    );
    const address = venue.address?.trim()
      ? { value: venue.address, sourcePath: venue.path, inherited: false as const }
      : inherited.address
        ? {
            value: inherited.address.value,
            sourcePath: inherited.address.source.path,
            inherited: true as const,
          }
        : null;
    const googleMapsUrl = venue.googleMapsUrl?.trim()
      ? { value: venue.googleMapsUrl, sourcePath: venue.path, inherited: false as const }
      : inherited.googleMapsUrl
        ? {
            value: inherited.googleMapsUrl.value,
            sourcePath: inherited.googleMapsUrl.source.path,
            inherited: true as const,
          }
        : null;

    const contacts = [
      ...(inherited.contact
        ? [
            {
              contactName: inherited.contact.contactName,
              contactEmail: inherited.contact.contactEmail,
              contactPhone: inherited.contact.contactPhone,
              sourcePath: inherited.contact.source.path,
              inherited: true as const,
            },
          ]
        : []),
      ...(ownContact
        ? [
            {
              contactName: venue.contactName,
              contactEmail: venue.contactEmail,
              contactPhone: venue.contactPhone,
              sourcePath: venue.path,
              inherited: false as const,
            },
          ]
        : []),
    ];

    const documentationLinks = [
      ...inherited.documentationLinks.map((link) => ({
        title: link.title,
        url: link.url,
        sourcePath: link.source.path,
        inherited: true as const,
      })),
      ...(venue.documentationLinks ?? []).map((link) => ({
        ...link,
        sourcePath: venue.path,
        inherited: false as const,
      })),
    ];

    const files = [
      ...inherited.files.map((file) => ({
        title: file.title,
        r2Key: file.r2Key,
        fileName: file.fileName,
        contentType: file.contentType,
        sourcePath: file.source.path,
        inherited: true as const,
      })),
      ...(venue.files ?? []).map((file) => ({
        ...file,
        sourcePath: venue.path,
        inherited: false as const,
      })),
    ];

    return {
      _id: venue._id,
      name: venue.name,
      path: venue.path,
      kind: venue.kind,
      venueType: venue.venueType,
      nicknames: venue.nicknames ?? [],
      capacity: venue.capacity,
      /** Effective address (own, else nearest ancestor). */
      address: address?.value,
      addressMeta: address,
      googleMapsUrl: googleMapsUrl?.value,
      googleMapsUrlMeta: googleMapsUrl,
      notesJson: venue.notesJson,
      circuits: venue.circuits ?? [],
      contacts,
      documentationLinks,
      files,
      /** Own-only contact fields (edit surfaces). */
      contactName: venue.contactName,
      contactEmail: venue.contactEmail,
      contactPhone: venue.contactPhone,
      parentId: venue.parentId,
    };
  },
});

/** Limited fields for pickers (staff + public booking). Prefer searchOptions. */
export const listForPicker = query({
  args: {
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.limit ?? 300, 1), 500);
    const venues = await ctx.db.query("venues").withIndex("by_path").take(limit);
    return venues
      .map((venue) => ({
        _id: venue._id,
        name: venue.name,
        path: venue.path,
        kind: venue.kind,
        venueType: venue.venueType,
        nicknames: venue.nicknames ?? [],
        address: venue.address,
        googleMapsUrl: venue.googleMapsUrl,
        parentId: venue.parentId,
      }))
      .sort((a, b) => a.path.localeCompare(b.path));
  },
});

const MIN_VENUE_SEARCH_CHARS = 2;

function toVenuePickerOption(venue: Doc<"venues">) {
  return {
    _id: venue._id,
    name: venue.name,
    path: venue.path,
    kind: venue.kind,
    venueType: venue.venueType,
    nicknames: venue.nicknames ?? [],
    address: venue.address,
    googleMapsUrl: venue.googleMapsUrl,
    parentId: venue.parentId,
  };
}

function matchesVenueSearch(
  venue: {
    name: string;
    path: string;
    nicknames?: string[];
    address?: string;
  },
  lowered: string,
) {
  if (venue.name.toLowerCase().includes(lowered)) return true;
  if (venue.path.toLowerCase().includes(lowered)) return true;
  if ((venue.address ?? "").toLowerCase().includes(lowered)) return true;
  return (venue.nicknames ?? []).some((nickname) => nickname.toLowerCase().includes(lowered));
}

/** Search-on-demand venue picker (public booking + staff). Empty until user types. */
export const searchOptions = query({
  args: {
    search: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const lowered = args.search.trim().toLowerCase();
    if (lowered.length < MIN_VENUE_SEARCH_CHARS) return [];
    const limit = Math.min(Math.max(args.limit ?? 40, 1), 60);
    const candidates = await ctx.db.query("venues").withIndex("by_path").take(500);
    return candidates
      .filter((venue) => matchesVenueSearch(venue, lowered))
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, limit)
      .map(toVenuePickerOption);
  },
});

export const getOptionsByIds = query({
  args: {
    ids: v.array(v.id("venues")),
  },
  handler: async (ctx, args) => {
    const uniqueIds = Array.from(new Set(args.ids)).slice(0, 50);
    const rows = await Promise.all(uniqueIds.map((id) => ctx.db.get(id)));
    return rows
      .filter((row): row is Doc<"venues"> => Boolean(row))
      .map(toVenuePickerOption);
  },
});

export const create = mutation({
  args: venueFieldsArgs,
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const name = normalizeVenueName(args.name);
    if (!name) throw new Error("Venue name is required.");
    const kind = args.kind as VenueKind;
    assertValidVenueType(kind, args.venueType.trim());

    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent) throw new Error("Parent venue not found.");
    }

    const path = await buildVenuePath(ctx, name, args.parentId);
    const now = Date.now();

    return await ctx.db.insert("venues", {
      name,
      nicknames: normalizeNicknames(args.nicknames),
      parentId: args.parentId,
      path,
      kind,
      venueType: args.venueType.trim(),
      capacity: args.capacity,
      address: trimOptional(args.address),
      googleMapsUrl: trimOptional(args.googleMapsUrl),
      notesJson: trimOptional(args.notesJson),
      circuits: normalizeCircuits(args.circuits),
      documentationLinks: normalizeLinks(args.documentationLinks),
      files: normalizeFiles(args.files),
      contactName: trimOptional(args.contactName),
      contactEmail: trimOptional(args.contactEmail),
      contactPhone: trimOptional(args.contactPhone),
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = mutation({
  args: {
    id: v.id("venues"),
    ...venueFieldsArgs,
    parentId: v.optional(v.union(v.id("venues"), v.null())),
  },
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Venue not found.");

    const name = normalizeVenueName(args.name);
    if (!name) throw new Error("Venue name is required.");
    const kind = args.kind as VenueKind;
    assertValidVenueType(kind, args.venueType.trim());

    const parentId =
      args.parentId === null ? undefined : (args.parentId ?? existing.parentId);

    if (parentId === args.id) {
      throw new Error("Venue cannot be its own parent.");
    }
    if (parentId && (await isVenueDescendant(ctx, parentId, args.id))) {
      throw new Error("Cannot move venue under one of its descendants.");
    }

    const path = await buildVenuePath(ctx, name, parentId);
    const now = Date.now();

    const nextFiles = normalizeFiles(args.files);

    await ctx.db.patch(args.id, {
      name,
      nicknames: normalizeNicknames(args.nicknames),
      parentId,
      path,
      kind,
      venueType: args.venueType.trim(),
      capacity: args.capacity,
      address: trimOptional(args.address),
      googleMapsUrl: trimOptional(args.googleMapsUrl),
      notesJson: trimOptional(args.notesJson),
      circuits: normalizeCircuits(args.circuits),
      documentationLinks: normalizeLinks(args.documentationLinks),
      files: nextFiles,
      contactName: trimOptional(args.contactName),
      contactEmail: trimOptional(args.contactEmail),
      contactPhone: trimOptional(args.contactPhone),
      updatedAt: now,
    });
    await releaseR2KeysIfUnreferenced(
      ctx,
      diffReleasedR2Keys(collectKeysFromVenue(existing), collectKeysFromVenue({ files: nextFiles })),
    );

    const oldPrefix = existing.path;
    if (oldPrefix !== path) {
      const queue: Id<"venues">[] = [args.id];
      const visited = new Set<string>([args.id]);
      while (queue.length > 0) {
        const parentId = queue.shift()!;
        const children = await ctx.db
          .query("venues")
          .withIndex("by_parentId", (q) => q.eq("parentId", parentId))
          .collect();
        for (const child of children) {
          if (visited.has(child._id)) continue;
          visited.add(child._id);
          const nextPath = child.path.replace(oldPrefix, path);
          await ctx.db.patch(child._id, {
            path: nextPath,
            updatedAt: now,
          });
          await syncDenormalizedVenueName(ctx, child._id, nextPath);
          queue.push(child._id);
        }
      }
      await syncDenormalizedVenueName(ctx, args.id, path);
    } else if (existing.name !== name) {
      await syncDenormalizedVenueName(ctx, args.id, path);
    }
  },
});

export const remove = mutation({
  args: { id: v.id("venues") },
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Venue not found.");

    const child = await ctx.db
      .query("venues")
      .withIndex("by_parentId", (q) => q.eq("parentId", args.id))
      .first();
    if (child) {
      throw new Error("Cannot delete venue with child venues. Re-parent or delete children first.");
    }

    const linkedEvent = await ctx.db
      .query("events")
      .withIndex("by_venueId", (q) => q.eq("venueId", args.id))
      .first();
    if (linkedEvent) {
      throw new Error("Cannot delete venue used by events. Clear venue on those events first.");
    }

    const linkedSeries = await ctx.db
      .query("eventSeries")
      .withIndex("by_venueId", (q) => q.eq("venueId", args.id))
      .first();
    if (linkedSeries) {
      throw new Error("Cannot delete venue used by event series.");
    }

    const keysToRelease = collectKeysFromVenue(existing);
    await ctx.db.delete(args.id);
    await releaseR2KeysIfUnreferenced(ctx, keysToRelease);
    if (existing.showTemplate) await deleteShowTemplateFile(ctx, existing.showTemplate.storageId);
  },
});

/** Compact create used by the venue picker dialog. */
/** Set just a venue's address and maps link (blank clears them, so a nested space inherits its parent's). */
export const setLocation = mutation({
  args: {
    id: v.id("venues"),
    address: v.optional(v.string()),
    googleMapsUrl: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const venue = await ctx.db.get(args.id);
    if (!venue) throw new Error("Venue not found.");
    await ctx.db.patch(args.id, {
      address: trimOptional(args.address),
      googleMapsUrl: trimOptional(args.googleMapsUrl),
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const createQuick = mutation({
  args: {
    name: v.string(),
    nicknames: v.optional(v.array(v.string())),
    parentId: v.optional(v.id("venues")),
    kind: venueKindValue,
    venueType: v.string(),
    address: v.optional(v.string()),
    googleMapsUrl: v.optional(v.string()),
  },
  returns: v.id("venues"),
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const name = normalizeVenueName(args.name);
    if (!name) throw new Error("Venue name is required.");
    const kind = args.kind as VenueKind;
    assertValidVenueType(kind, args.venueType.trim());

    if (args.parentId) {
      const parent = await ctx.db.get(args.parentId);
      if (!parent) throw new Error("Parent venue not found.");
    }

    const path = await buildVenuePath(ctx, name, args.parentId);
    const now = Date.now();
    return await ctx.db.insert("venues", {
      name,
      nicknames: normalizeNicknames(args.nicknames),
      parentId: args.parentId,
      path,
      kind,
      venueType: args.venueType.trim(),
      address: trimOptional(args.address),
      googleMapsUrl: trimOptional(args.googleMapsUrl),
      createdAt: now,
      updatedAt: now,
    });
  },
});
