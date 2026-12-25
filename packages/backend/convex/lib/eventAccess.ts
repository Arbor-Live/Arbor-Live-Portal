import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { getUserId, hasOperationsAccess, requireAuth, type AuthUser } from "./auth";
import { appError } from "./errors";
import { listEventsLinkedToInvoice } from "./invoiceEvents";

export function isEventLead(
  userId: string,
  event: Pick<Doc<"events">, "dayOfLeadUserId" | "eventManagerUserId">,
): boolean {
  if (userId === event.dayOfLeadUserId) return true;
  if (userId === event.eventManagerUserId) return true;
  return false;
}

/**
 * Who may edit an event: admins and the Operations team edit every event
 * (details, Run of Show, crew, lineup); anyone else only events they lead.
 */
export async function canEditEventForUser(
  ctx: QueryCtx | MutationCtx,
  user: AuthUser,
  event: Pick<Doc<"events">, "dayOfLeadUserId" | "eventManagerUserId">,
): Promise<boolean> {
  const userId = getUserId(user);
  if (userId && isEventLead(userId, event)) return true;
  return await hasOperationsAccess(ctx, user);
}

export async function canEditEvent(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
): Promise<boolean> {
  const user = await requireAuth(ctx);
  return await canEditEventForUser(ctx, user, event);
}

/**
 * A group (series or multi-day booking) is open to whoever may edit it or any of
 * its days. Days are looked up by lead through an index, so a lead of the 201st
 * day counts as much as a lead of the first.
 */
export async function canEditEventGroupForUser(
  ctx: QueryCtx | MutationCtx,
  user: AuthUser,
  group: Pick<Doc<"eventSeries">, "_id" | "dayOfLeadUserId" | "eventManagerUserId">,
): Promise<boolean> {
  const userId = getUserId(user);
  if (userId && (isEventLead(userId, group) || (await leadsAnyDayOf(ctx, userId, group._id)))) return true;
  return await hasOperationsAccess(ctx, user);
}

async function leadsAnyDayOf(ctx: QueryCtx | MutationCtx, userId: string, seriesId: Id<"eventSeries">) {
  const [managed, led] = await Promise.all([
    ctx.db
      .query("events")
      .withIndex("by_seriesId_and_eventManagerUserId", (q) =>
        q.eq("seriesId", seriesId).eq("eventManagerUserId", userId),
      )
      .first(),
    ctx.db
      .query("events")
      .withIndex("by_seriesId_and_dayOfLeadUserId", (q) => q.eq("seriesId", seriesId).eq("dayOfLeadUserId", userId))
      .first(),
  ]);
  return managed !== null || led !== null;
}

/**
 * For writes to a series or multi-day booking: whoever may edit it or any of its days.
 * Linking its quote also merges its email conversations, which can't be undone.
 */
export async function requireEventGroupEditAccess(
  ctx: QueryCtx | MutationCtx,
  group: Doc<"eventSeries">,
) {
  const user = await requireAuth(ctx);
  if (!(await canEditEventGroupForUser(ctx, user, group))) {
    appError("EVENT_EDIT_FORBIDDEN", "You do not have permission to edit this event.");
  }
}

/** An invoice's figures are open to whoever may edit an event it bills. */
export async function canSeeInvoiceForUser(
  ctx: QueryCtx | MutationCtx,
  user: AuthUser,
  invoiceId: Id<"invoices">,
): Promise<boolean> {
  if (await hasOperationsAccess(ctx, user)) return true;
  const userId = getUserId(user);
  const events = await listEventsLinkedToInvoice(ctx, invoiceId);
  return events.some((event) => isEventLead(userId, event));
}

export async function requireEventEditAccess(ctx: QueryCtx | MutationCtx, eventId: Id<"events">) {
  await requireAuth(ctx);
  const event = await ctx.db.get(eventId);
  if (!event) appError("EVENT_NOT_FOUND", "Event not found.");
  const canEdit = await canEditEvent(ctx, event);
  if (!canEdit) {
    appError("EVENT_EDIT_FORBIDDEN", "You do not have permission to edit this event.");
  }
  return event;
}
