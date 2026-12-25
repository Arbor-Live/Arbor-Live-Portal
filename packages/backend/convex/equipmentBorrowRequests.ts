import { v } from "convex/values";
import {
  BORROW_COURTESY_TERM_KEYS,
  BORROW_COURTESY_VERSION,
  pacificDateKey,
  PORTAL_TIMEZONE,
} from "@arbor/format";
import { mutation, query } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  getUserId,
  isStaffAdmin,
  requireActiveOrganizationContext,
  requireAdmin,
  requireArborInternalContext,
  requireAuth,
  type ActiveOrganizationContext,
} from "./lib/auth";
import { isArtistOrganizationType } from "./lib/organizationType";
import { borrowRequestInput, createBorrowRequest } from "./lib/borrowRequests";
import { insertPullListItemsFromLines } from "./eventPullLists";
import { scheduleEquipmentBorrowRequestDecidedEmail } from "./email/equipmentBorrowRequestEmails";

/** Borrow requests are low-volume; one page covers a review queue and a member's history. */
const LIST_TAKE = 200;

export const borrowRequestStatusValue = v.union(
  v.literal("submitted"),
  v.literal("approved"),
  v.literal("rejected"),
  v.literal("cancelled"),
);

/**
 * Arbor staff and artists (bands / DJs) can both ask to borrow gear and follow
 * their own requests. Reviewing stays Arbor-internal and admin-only.
 */
async function requireBorrowerContext(ctx: QueryCtx | MutationCtx): Promise<ActiveOrganizationContext> {
  const context = await requireActiveOrganizationContext(ctx);
  if (context.organizationType !== "arbor_internal" && !isArtistOrganizationType(context.organizationType)) {
    throw new Error("Borrow requests aren't available in this organization.");
  }
  return context;
}

async function hasAcceptedCourtesy(ctx: QueryCtx | MutationCtx, userId: string) {
  const row = await ctx.db
    .query("borrowCourtesyAcceptances")
    .withIndex("by_userId_and_version", (q) => q.eq("userId", userId).eq("version", BORROW_COURTESY_VERSION))
    .first();
  return row !== null;
}

function displayNameForUser(user: { name?: string | null; email?: string | null }) {
  const name = user.name?.trim();
  if (name) return name;
  const email = user.email?.trim();
  if (email) return email;
  return "Crew member";
}

function buildEventNotes(request: Doc<"equipmentBorrowRequests">) {
  const requester = request.requesterOrganizationName
    ? `${request.requesterName} (${request.requesterOrganizationName})`
    : request.requesterName;
  const parts = [`Borrow request ${request.requestNumber} from ${requester}.`];
  if (request.agreement) {
    parts.push(
      `Loan agreement e-signed by ${request.agreement.signedName} (${request.agreement.signedEmail}) — no Arbor Live support; borrower is fully liable for the equipment.`,
    );
  }
  if (request.usedOffCampus !== undefined) {
    parts.push(`Used off campus: ${request.usedOffCampus ? "Yes" : "No"}.`);
  }
  if (request.notes?.trim()) parts.push(request.notes.trim());
  return parts.join("\n");
}

export const submit = mutation({
  args: borrowRequestInput.fields,
  returns: v.object({
    id: v.id("equipmentBorrowRequests"),
    requestNumber: v.string(),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const context = await requireBorrowerContext(ctx);
    if (context.isAdminPreview) {
      throw new Error("Switch back to Arbor Live to request gear; you're previewing this artist.");
    }
    const artistOrganization = isArtistOrganizationType(context.organizationType) ? context : null;
    if (artistOrganization && !(await hasAcceptedCourtesy(ctx, getUserId(user)))) {
      throw new Error("Agree to the borrowing courtesy terms before you send a request.");
    }

    return await createBorrowRequest(ctx, args, {
      userId: getUserId(user),
      name: displayNameForUser(user),
      email: user.email?.trim().toLowerCase() ?? "",
      organizationId: artistOrganization?.organizationId,
      organizationName: artistOrganization?.organizationName,
    });
  },
});

/** Whether the viewer still has to agree to the courtesy terms. Only artists do, once per terms version. */
export const courtesyStatus = query({
  args: {},
  returns: v.object({ mustAccept: v.boolean() }),
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const context = await requireBorrowerContext(ctx);
    if (!isArtistOrganizationType(context.organizationType) || context.isAdminPreview) {
      return { mustAccept: false };
    }
    return { mustAccept: !(await hasAcceptedCourtesy(ctx, getUserId(user))) };
  },
});

export const acceptCourtesy = mutation({
  args: { version: v.string(), acceptedTermKeys: v.array(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    const context = await requireBorrowerContext(ctx);
    if (!isArtistOrganizationType(context.organizationType) || context.isAdminPreview) {
      throw new Error("Only artists agree to the borrowing courtesy terms.");
    }
    if (args.version !== BORROW_COURTESY_VERSION) {
      throw new Error("The borrowing terms were updated. Reload the page and review them again.");
    }
    const accepted = new Set(args.acceptedTermKeys);
    if (BORROW_COURTESY_TERM_KEYS.some((key) => !accepted.has(key))) {
      throw new Error("Tick both boxes to agree.");
    }
    const userId = getUserId(user);
    if (await hasAcceptedCourtesy(ctx, userId)) return null;
    await ctx.db.insert("borrowCourtesyAcceptances", {
      userId,
      version: BORROW_COURTESY_VERSION,
      organizationId: context.organizationId,
      acceptedAt: Date.now(),
    });
    return null;
  },
});

/**
 * Where an approved request's gear is, read off the Dry Rental event it
 * booked: when the pickup and the return were completed, and the event's own
 * end, which staff may have moved since the request was made. Anything else
 * (not approved, or no scan flow run yet) leaves them unset.
 */
async function withLoanProgress<T extends Doc<"equipmentBorrowRequests">>(ctx: QueryCtx, rows: T[]) {
  return await Promise.all(
    rows.map(async (row) => {
      const eventId = row.status === "approved" ? row.convertedEventId : undefined;
      const [event, fulfillments] = eventId
        ? await Promise.all([
            ctx.db.get(eventId),
            ctx.db
              .query("eventRentalFulfillments")
              .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
              .take(20),
          ])
        : [null, []];
      const completedAt = (direction: "outbound" | "return") =>
        fulfillments.find((entry) => entry.direction === direction && entry.status === "completed")?.completedAt;
      return {
        ...row,
        pickedUpAt: completedAt("outbound"),
        returnedAt: completedAt("return"),
        returnDueAt: event?.endAt,
      };
    }),
  );
}

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    await requireBorrowerContext(ctx);
    const rows = await ctx.db
      .query("equipmentBorrowRequests")
      .withIndex("by_requesterUserId_and_createdAt", (q) => q.eq("requesterUserId", getUserId(user)))
      .order("desc")
      .take(LIST_TAKE);
    return await withLoanProgress(ctx, rows);
  },
});

export const list = query({
  args: {
    status: v.optional(borrowRequestStatusValue),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    await requireArborInternalContext(ctx);
    const rows = args.status
      ? await ctx.db
          .query("equipmentBorrowRequests")
          .withIndex("by_status_and_createdAt", (q) => q.eq("status", args.status!))
          .order("desc")
          .take(LIST_TAKE)
      : await ctx.db
          .query("equipmentBorrowRequests")
          .withIndex("by_createdAt")
          .order("desc")
          .take(LIST_TAKE);
    return await withLoanProgress(ctx, rows);
  },
});

/**
 * One request for the detail panel (`?request=<id>` deep links). Admins can
 * open any request; everyone else only their own. Null when the id is
 * malformed, the request is gone, or it isn't the viewer's to see. Takes a
 * plain string because the id comes straight from the URL.
 */
export const get = query({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireBorrowerContext(ctx);
    const id = ctx.db.normalizeId("equipmentBorrowRequests", args.id);
    if (!id) return null;
    const request = await ctx.db.get(id);
    if (!request) return null;
    const isMine = request.requesterUserId === getUserId(user);
    if (!isMine && !(await isStaffAdmin(ctx, user))) return null;
    const [withProgress] = await withLoanProgress(ctx, [request]);
    return { request: withProgress!, isMine };
  },
});

export const approve = mutation({
  args: {
    id: v.id("equipmentBorrowRequests"),
    reviewNote: v.optional(v.string()),
  },
  returns: v.object({ eventId: v.id("events") }),
  handler: async (ctx, args) => {
    const user = await requireAdmin(ctx);
    await requireArborInternalContext(ctx);
    const request = await ctx.db.get(args.id);
    if (!request) throw new Error("Borrow request not found.");
    if (request.status !== "submitted") {
      throw new Error("Only submitted requests can be approved.");
    }

    const now = Date.now();
    const eventId = await ctx.db.insert("events", {
      title: request.purpose,
      status: "logistics",
      visibility: "internal",
      startAt: request.startAt,
      endAt: request.endAt,
      timezone: PORTAL_TIMEZONE,
      spansMultipleDays: pacificDateKey(request.startAt) !== pacificDateKey(request.endAt),
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      venueId: request.venueId,
      venueName: request.venueName,
      eventType: "Dry Rental",
      teamsInterested: ["Operations"],
      rentalFulfillmentMode: "will_call",
      notes: buildEventNotes(request),
      createdAt: now,
      updatedAt: now,
    });

    await insertPullListItemsFromLines(
      ctx,
      eventId,
      request.lines.map((line) => ({
        lineKind: line.lineKind,
        typeId: line.typeId,
        packageId: line.packageId,
        label: line.label,
        quantity: line.quantity,
      })),
    );

    await ctx.db.patch(args.id, {
      status: "approved",
      reviewedByUserId: getUserId(user),
      reviewedByUserName: displayNameForUser(user),
      reviewedAt: now,
      reviewNote: args.reviewNote?.trim() || undefined,
      convertedEventId: eventId,
      updatedAt: now,
    });

    await scheduleEquipmentBorrowRequestDecidedEmail(ctx, {
      request,
      approved: true,
      reviewNote: args.reviewNote?.trim() || undefined,
    });

    return { eventId };
  },
});

export const reject = mutation({
  args: {
    id: v.id("equipmentBorrowRequests"),
    reviewNote: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAdmin(ctx);
    await requireArborInternalContext(ctx);
    const request = await ctx.db.get(args.id);
    if (!request) throw new Error("Borrow request not found.");
    if (request.status !== "submitted") {
      throw new Error("Only submitted requests can be rejected.");
    }

    const now = Date.now();
    const reviewNote = args.reviewNote?.trim() || undefined;
    await ctx.db.patch(args.id, {
      status: "rejected",
      reviewedByUserId: getUserId(user),
      reviewedByUserName: displayNameForUser(user),
      reviewedAt: now,
      reviewNote,
      updatedAt: now,
    });

    await scheduleEquipmentBorrowRequestDecidedEmail(ctx, {
      request,
      approved: false,
      reviewNote,
    });

    return null;
  },
});

export const cancel = mutation({
  args: { id: v.id("equipmentBorrowRequests") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireBorrowerContext(ctx);
    const request = await ctx.db.get(args.id);
    if (!request) throw new Error("Borrow request not found.");
    if (request.requesterUserId !== getUserId(user)) {
      throw new Error("You can only cancel your own borrow requests.");
    }
    if (request.status !== "submitted") {
      throw new Error("Only submitted requests can be cancelled.");
    }
    await ctx.db.patch(args.id, { status: "cancelled", updatedAt: Date.now() });
    return null;
  },
});
