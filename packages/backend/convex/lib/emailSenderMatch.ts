import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { BOOKING_CC_EMAIL } from "../email/constants";
import { listEventsLinkedToRequest } from "./bookingDayLoad";
import { bookingsAddress } from "./bookingEmail";
import { inboundEmailDomain, normalizePlainAddress } from "./emailAddresses";
import type { BookingRef } from "./emailThreads";
import { normalizeEventStatus } from "./eventStatus";
import { listEventsLinkedToInvoice } from "./invoiceEvents";

/**
 * A client who writes to the bookings address without naming their booking
 * (a fresh email instead of a reply) is still recognisable by who they are:
 * the address they booked with. One live booking under that address is theirs;
 * more than one is staff's call, so those are offered, not filed.
 */

/** Records read per sender when filing an email; a client past this has a history, not one booking. */
export const SENDER_SCAN_LIMIT = 20;
/** An event this recent is still being wrapped up (payment, files, thanks). */
const RECENT_EVENT_MS = 7 * 24 * 60 * 60 * 1000;
/** An open request or quote this old has gone quiet; a new email is likely a new booking. */
const OPEN_BOOKING_MS = 180 * 24 * 60 * 60 * 1000;

export type SenderBooking = {
  ref: BookingRef;
  /** What `emailInbox.fileEmail` takes: the ALREQ or ALINV number. */
  reference: string;
  label: string;
  detail: string;
  /** Upcoming, recently finished, or a request or quote still being worked on. */
  live: boolean;
  createdAt: number;
};

/** Our own addresses: their mail is never a client writing about their booking. */
function isTeamAddress(address: string) {
  return (
    address === BOOKING_CC_EMAIL.trim().toLowerCase() ||
    address === bookingsAddress().toLowerCase() ||
    address.endsWith(`@${inboundEmailDomain()}`)
  );
}

function hasLiveEvent(events: Doc<"events">[], now: number) {
  return events.some(
    (event) => normalizeEventStatus(event.status) !== "cancelled" && event.endAt >= now - RECENT_EVENT_MS,
  );
}

async function requestBooking(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"eventRequests">,
  now: number,
): Promise<SenderBooking | null> {
  if (!request.requestNumber) return null;
  const events = await listEventsLinkedToRequest(ctx as QueryCtx, request);
  const live =
    request.status !== "declined" &&
    (events.length > 0
      ? hasLiveEvent(events, now)
      : request.status !== "converted" && (request.submittedAt ?? request._creationTime) >= now - OPEN_BOOKING_MS);
  return {
    ref: { requestId: request._id },
    reference: request.requestNumber,
    label: request.eventName?.trim() || `${request.firstName} ${request.lastName}`.trim(),
    detail: request.eventDateText.trim(),
    live,
    createdAt: request._creationTime,
  };
}

/** A quote made without a request is a booking of its own; one from a request is that request's. */
async function standaloneQuoteBooking(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  now: number,
): Promise<SenderBooking | null> {
  if (invoice.status === "void" || invoice.sourceEventRequestId) return null;
  const fromRequest = await ctx.db
    .query("eventRequests")
    .withIndex("by_linkedInvoiceId", (q) => q.eq("linkedInvoiceId", invoice._id))
    .first();
  if (fromRequest) return null;
  const events = await listEventsLinkedToInvoice(ctx, invoice._id);
  const live =
    events.length > 0
      ? hasLiveEvent(events, now)
      : invoice.paymentReceivedAt === undefined && invoice._creationTime >= now - OPEN_BOOKING_MS;
  return {
    ref: { invoiceId: invoice._id },
    reference: invoice.invoiceNumber,
    label: invoice.clientGroupName?.trim() || invoice.clientContactName?.trim() || invoice.invoiceNumber,
    detail: events[0]?.title?.trim() || `Quote ${invoice.issueDate}`,
    live,
    createdAt: invoice._creationTime,
  };
}

/**
 * The sender's bookings (requests, and quotes made without one), live ones
 * first, then newest first. Our own addresses have none. `limit` caps the
 * records read per kind.
 */
export async function bookingsForSender(
  ctx: QueryCtx | MutationCtx,
  fromEmail: string,
  now: number,
  limit = SENDER_SCAN_LIMIT,
): Promise<SenderBooking[]> {
  return (await scanSender(ctx, fromEmail, now, limit)).bookings;
}

/** `complete` is false when the sender has more records than were read. */
async function scanSender(
  ctx: QueryCtx | MutationCtx,
  fromEmail: string,
  now: number,
  limit: number,
): Promise<{ bookings: SenderBooking[]; complete: boolean }> {
  const address = normalizePlainAddress(fromEmail);
  if (!address || isTeamAddress(address)) return { bookings: [], complete: true };
  const spellings = [...new Set([address, fromEmail.trim()])];

  const requests = new Map<string, Doc<"eventRequests">>();
  const invoices = new Map<string, Doc<"invoices">>();
  let complete = true;
  for (const email of spellings) {
    const [requestRows, invoiceRows] = await Promise.all([
      ctx.db
        .query("eventRequests")
        .withIndex("by_email", (q) => q.eq("email", email))
        .order("desc")
        .take(limit),
      ctx.db
        .query("invoices")
        .withIndex("by_clientEmail", (q) => q.eq("clientEmail", email))
        .order("desc")
        .take(limit),
    ]);
    if (requestRows.length === limit || invoiceRows.length === limit) complete = false;
    for (const row of requestRows) requests.set(row._id, row);
    for (const row of invoiceRows) invoices.set(row._id, row);
  }

  const bookings: SenderBooking[] = [];
  for (const request of requests.values()) {
    const booking = await requestBooking(ctx, request, now);
    if (booking) bookings.push(booking);
  }
  for (const invoice of invoices.values()) {
    const booking = await standaloneQuoteBooking(ctx, invoice, now);
    if (booking) bookings.push(booking);
  }
  bookings.sort((a, b) => Number(b.live) - Number(a.live) || b.createdAt - a.createdAt);
  return { bookings, complete };
}

/**
 * The sender's one live booking, or null when they have none or several, or
 * have more records than one scan reads: an unread one could be live too.
 */
export async function liveBookingForSender(
  ctx: MutationCtx,
  fromEmail: string,
  now: number,
): Promise<BookingRef | null> {
  const scan = await scanSender(ctx, fromEmail, now, SENDER_SCAN_LIMIT);
  if (!scan.complete) return null;
  const live = scan.bookings.filter((booking) => booking.live);
  return live.length === 1 ? live[0]!.ref : null;
}
