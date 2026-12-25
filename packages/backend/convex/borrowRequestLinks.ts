import { customAlphabet } from "nanoid";
import { v, type Infer } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internal } from "./_generated/api";
import {
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { getUserId, requireOperationsAccess } from "./lib/auth";
import { borrowRequestInput, createBorrowRequest } from "./lib/borrowRequests";
import { normalizePlainAddress } from "./lib/emailAddresses";
import { appError } from "./lib/errors";

/**
 * One-time links that let someone without an account submit a borrow request.
 * The Operations team creates and sends them; whoever holds an open link can
 * search gear names and submit once. After that the link only shows that one
 * request's status.
 */

const LINK_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const LIST_TAKE = 30;

/** 24 characters is ~122 bits: the token is the only credential, so it can't be guessable. */
const linkToken = customAlphabet("0123456789ABCDEFGHJKLMNPQRSTUVWXYZ", 24);

const MAX_LABEL = 120;
const MAX_NAME = 120;
const MAX_EMAIL = 254;
const MAX_PURPOSE = 200;
const MAX_NOTES = 2000;

const MIN_SEARCH_CHARS = 2;
const SEARCH_LIMIT = 40;
const MAX_TYPES_SCANNED = 1200;
const MAX_PACKAGES_SCANNED = 500;

const linkStatusValue = v.union(
  v.literal("open"),
  v.literal("used"),
  v.literal("revoked"),
  v.literal("expired"),
);
const gearKindValue = v.union(v.literal("type"), v.literal("package"));
const gearOptionValue = v.object({
  id: v.string(),
  label: v.string(),
  description: v.optional(v.string()),
});
type GearOption = Infer<typeof gearOptionValue>;

async function findLink(ctx: QueryCtx | MutationCtx, token: string) {
  return await ctx.db
    .query("borrowRequestLinks")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();
}

async function isOpenLink(ctx: QueryCtx, token: string) {
  return (await findLink(ctx, token))?.status === "open";
}

function typeOption(type: Doc<"inventoryTypes">): GearOption {
  return { id: type._id, label: `${type.name} · ${type.model}`, description: type.category };
}

function packageOption(pkg: Doc<"inventoryPackages">): GearOption {
  return { id: pkg._id, label: pkg.name };
}

// --- Operations team ---

export const create = mutation({
  args: { label: v.optional(v.string()) },
  returns: v.object({ token: v.string() }),
  handler: async (ctx, args) => {
    const user = await requireOperationsAccess(ctx);
    const label = args.label?.trim() || undefined;
    if (label && label.length > MAX_LABEL) {
      appError("BORROW_LINK_LABEL", `Keep the name under ${MAX_LABEL} characters.`);
    }

    const token = linkToken();
    const now = Date.now();
    const expiresAt = now + LINK_TTL_MS;
    const id = await ctx.db.insert("borrowRequestLinks", {
      token,
      status: "open",
      label,
      createdByUserId: getUserId(user),
      createdByUserName: user.name?.trim() || user.email?.trim() || "Arbor Live",
      createdAt: now,
      expiresAt,
    });
    await ctx.scheduler.runAt(expiresAt, internal.borrowRequestLinks.expire, { id });
    return { token };
  },
});

export const list = query({
  args: {},
  returns: v.array(
    v.object({
      _id: v.id("borrowRequestLinks"),
      token: v.string(),
      status: linkStatusValue,
      label: v.optional(v.string()),
      createdByUserName: v.string(),
      createdAt: v.number(),
      expiresAt: v.number(),
      requestNumber: v.optional(v.string()),
    }),
  ),
  handler: async (ctx) => {
    await requireOperationsAccess(ctx);
    const links = await ctx.db.query("borrowRequestLinks").order("desc").take(LIST_TAKE);
    return await Promise.all(
      links.map(async (link) => {
        const request = link.borrowRequestId ? await ctx.db.get(link.borrowRequestId) : null;
        return {
          _id: link._id,
          token: link.token,
          status: link.status,
          label: link.label,
          createdByUserName: link.createdByUserName,
          createdAt: link.createdAt,
          expiresAt: link.expiresAt,
          requestNumber: request?.requestNumber,
        };
      }),
    );
  },
});

export const revoke = mutation({
  args: { id: v.id("borrowRequestLinks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const link = await ctx.db.get(args.id);
    if (!link) appError("BORROW_LINK_NOT_FOUND", "Borrow link not found.");
    if (link.status !== "open") {
      appError("BORROW_LINK_CLOSED", "This link can't be used anymore, so there's nothing to revoke.");
    }
    await ctx.db.patch(link._id, { status: "revoked" });
    return null;
  },
});

/** Scheduled when a link is created, so queries never have to read the clock. */
export const expire = internalMutation({
  args: { id: v.id("borrowRequestLinks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const link = await ctx.db.get(args.id);
    if (link?.status === "open") await ctx.db.patch(link._id, { status: "expired" });
    return null;
  },
});

// --- Public: the token is the credential. Return explicit projections only. ---

export const getByToken = query({
  args: { token: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      status: linkStatusValue,
      request: v.union(
        v.null(),
        v.object({
          requestNumber: v.string(),
          status: v.string(),
          purpose: v.string(),
          startAt: v.number(),
          endAt: v.number(),
          lines: v.array(v.object({ label: v.string(), quantity: v.number() })),
          reviewNote: v.optional(v.string()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const link = await findLink(ctx, args.token);
    if (!link) return null;
    const request = link.borrowRequestId ? await ctx.db.get(link.borrowRequestId) : null;
    return {
      status: link.status,
      request: request
        ? {
            requestNumber: request.requestNumber,
            status: request.status,
            purpose: request.purpose,
            startAt: request.startAt,
            endAt: request.endAt,
            lines: request.lines.map(({ label, quantity }) => ({ label, quantity })),
            reviewNote: request.reviewNote,
          }
        : null,
    };
  },
});

/**
 * Gear names for the form's pickers, without prices or stock. Empty rather
 * than an error once the link closes: the form is still subscribed at the
 * moment it submits.
 */
export const searchGear = query({
  args: { token: v.string(), kind: gearKindValue, search: v.string() },
  returns: v.array(gearOptionValue),
  handler: async (ctx, args) => {
    const needle = args.search.trim().toLowerCase();
    if (needle.length < MIN_SEARCH_CHARS || !(await isOpenLink(ctx, args.token))) return [];

    if (args.kind === "package") {
      const packages = await ctx.db.query("inventoryPackages").take(MAX_PACKAGES_SCANNED);
      return packages
        .filter((pkg) => pkg.active && pkg.name.toLowerCase().includes(needle))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, SEARCH_LIMIT)
        .map(packageOption);
    }
    const types = await ctx.db.query("inventoryTypes").take(MAX_TYPES_SCANNED);
    return types
      .filter((type) =>
        [type.name, type.model, type.manufacturer, type.category].some((field) =>
          field?.toLowerCase().includes(needle),
        ),
      )
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, SEARCH_LIMIT)
      .map(typeOption);
  },
});

/** The picked gear's label, for when it isn't in the current search results. */
export const getGear = query({
  args: { token: v.string(), kind: gearKindValue, id: v.string() },
  returns: v.union(v.null(), gearOptionValue),
  handler: async (ctx, args) => {
    if (!(await isOpenLink(ctx, args.token))) return null;
    if (args.kind === "package") {
      const id = ctx.db.normalizeId("inventoryPackages", args.id);
      const pkg = id ? await ctx.db.get(id) : null;
      return pkg?.active ? packageOption(pkg) : null;
    }
    const id = ctx.db.normalizeId("inventoryTypes", args.id);
    const type = id ? await ctx.db.get(id) : null;
    return type ? typeOption(type) : null;
  },
});

/** Submit the link's one request. Reading and closing the link in one transaction keeps it single-use. */
export const submit = mutation({
  args: {
    token: v.string(),
    name: v.string(),
    email: v.string(),
    request: borrowRequestInput,
  },
  returns: v.object({ requestNumber: v.string() }),
  handler: async (ctx, args) => {
    const link = await findLink(ctx, args.token);
    if (!link) appError("BORROW_LINK_NOT_FOUND", "This borrow link isn't valid.");
    if (link.status === "used") {
      appError("BORROW_LINK_USED", "This borrow link was already used. Ask Arbor Live for a new one.");
    }
    if (link.status !== "open" || link.expiresAt <= Date.now()) {
      appError("BORROW_LINK_CLOSED", "This borrow link no longer works. Ask Arbor Live for a new one.");
    }

    const name = args.name.trim();
    if (name.length < 2 || name.length > MAX_NAME) appError("BORROW_NAME", "Enter your name.");
    const email = normalizePlainAddress(args.email);
    if (!email || email.length > MAX_EMAIL) appError("BORROW_EMAIL", "Enter a valid email address.");
    if (args.request.purpose.length > MAX_PURPOSE) {
      appError("BORROW_PURPOSE", `Keep the purpose under ${MAX_PURPOSE} characters.`);
    }
    if ((args.request.notes?.length ?? 0) > MAX_NOTES) {
      appError("BORROW_NOTES", `Keep the notes under ${MAX_NOTES} characters.`);
    }
    if (args.request.agreement.signedName.length > MAX_NAME) {
      appError("BORROW_AGREEMENT_SIGNATURE", `Keep your signature under ${MAX_NAME} characters.`);
    }

    const { id, requestNumber } = await createBorrowRequest(ctx, args.request, { name, email, link });
    await ctx.db.patch(link._id, { status: "used", usedAt: Date.now(), borrowRequestId: id });
    return { requestNumber };
  },
});
