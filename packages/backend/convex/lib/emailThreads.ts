import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { appError } from "./errors";
import { hasStoredLines } from "./invoiceRevisions";
import type { QuoteAttachmentPayload } from "../email/quoteAttachment";
import { loadSentQuoteCopy } from "./quoteClientCopy";
import { quoteSentAt } from "./quoteSendState";
import { normalizePlainAddress } from "./emailAddresses";
import {
  findBookingThreads,
  mergeDestination,
  mergeThreadsInto,
  primaryThread,
  threadsOfBooking,
} from "./emailThreadMerge";

/**
 * A booking is the request, its invoice and its events, joined by
 * `invoices.sourceEventRequestId`, `eventRequests.linkedInvoiceId`,
 * `events.invoiceId` (the primary invoice) and `events.sourceEventRequestId`.
 * Every one of them shows the same thread.
 */
export type BookingRefs = {
  requestId?: Id<"eventRequests">;
  invoiceId?: Id<"invoices">;
  eventId?: Id<"events">;
};

export type BookingRef =
  | { requestId: Id<"eventRequests"> }
  | { invoiceId: Id<"invoices"> }
  | { eventId: Id<"events"> };

/** Threads read per record when looking one up; more than one means a merge is pending. */
const LOOKUP_LIMIT = 5;

/** Two passes reach event → invoice → request; more would only repeat reads. */
const RESOLVE_PASSES = 2;

/** Booking docs a caller already holds, so resolving the booking does not read them again. */
export type LoadedBookingDocs = {
  request?: Doc<"eventRequests"> | null;
  invoice?: Doc<"invoices"> | null;
  event?: Doc<"events"> | null;
};

type BookingTable = "eventRequests" | "invoices" | "events";

/** Reads each request, invoice and event at most once per resolution. */
export function bookingDocCache(ctx: QueryCtx | MutationCtx, loaded: LoadedBookingDocs = {}) {
  const docs = new Map<string, Doc<BookingTable> | null>();
  for (const doc of [loaded.request, loaded.invoice, loaded.event]) {
    if (doc) docs.set(doc._id, doc);
  }
  return {
    async get<T extends BookingTable>(id: Id<T>): Promise<Doc<T> | null> {
      if (docs.has(id)) return docs.get(id) as Doc<T> | null;
      const doc = await ctx.db.get(id);
      docs.set(id, doc as Doc<BookingTable> | null);
      return doc;
    },
  };
}

export type BookingDocCache = ReturnType<typeof bookingDocCache>;

/** The request a quote was made for, whichever side holds the link. */
export async function requestOfQuote(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<Id<"eventRequests"> | undefined> {
  if (invoice.sourceEventRequestId) return invoice.sourceEventRequestId;
  const request = await ctx.db
    .query("eventRequests")
    .withIndex("by_linkedInvoiceId", (q) => q.eq("linkedInvoiceId", invoice._id))
    .first();
  return request?._id;
}

function sameEmail(a: string | undefined, b: string | undefined) {
  const left = a?.trim().toLowerCase();
  return Boolean(left) && left === b?.trim().toLowerCase();
}

/**
 * Whether `next` is a live quote that takes the place of the voided `previous`:
 * one for the same client (the same billing contact, else the same email). A
 * quote re-issued after a void is the same booking, even billed to someone new.
 */
export function replacesVoidQuote(previous: Doc<"invoices">, next: Doc<"invoices">) {
  if (previous._id === next._id || previous.status !== "void" || next.status === "void") return false;
  if (previous.contactId && next.contactId) return previous.contactId === next.contactId;
  return sameEmail(previous.clientEmail, next.clientEmail);
}

/**
 * Whether `invoiceId` is another booking's quote than `requestId`'s. An event
 * keeps naming the request it came from after staff move it onto another
 * quote, so the event alone doesn't join the two. A quote made for another
 * (live) request is that booking's, even for the same client. A quote of no
 * request is this booking's if it names the request's client or billing
 * contact, or replaces the request's voided quote. Merging is permanent, so
 * when in doubt the two stay apart.
 */
async function isAnotherClientsQuote(
  ctx: QueryCtx | MutationCtx,
  requestId: Id<"eventRequests">,
  invoiceId: Id<"invoices">,
  cache: BookingDocCache,
) {
  const [request, invoice] = [await cache.get(requestId), await cache.get(invoiceId)];
  if (!request || !invoice) return false;
  const quoteRequest = await requestOfQuote(ctx, invoice);
  if (quoteRequest === requestId) return false;
  if (quoteRequest && (await cache.get(quoteRequest))) return true;
  if (sameEmail(request.email, invoice.clientEmail)) return false;
  if (request.invoiceContactId && request.invoiceContactId === invoice.contactId) return false;
  const ownQuote = request.linkedInvoiceId
    ? await cache.get(request.linkedInvoiceId)
    : await ctx.db
        .query("invoices")
        .withIndex("by_sourceEventRequestId", (q) => q.eq("sourceEventRequestId", requestId))
        .first();
  return !(ownQuote && replacesVoidQuote(ownQuote, invoice));
}

/**
 * Every known `{requestId, invoiceId, eventId}` for the booking `ref` belongs
 * to. A booking can have several events; the thread tracks the first one found,
 * and the other events reach it through the request or invoice.
 */
export async function resolveBookingRefs(
  ctx: QueryCtx | MutationCtx,
  ref: BookingRef,
  cache: BookingDocCache = bookingDocCache(ctx),
): Promise<BookingRefs> {
  const refs: BookingRefs = {
    requestId: "requestId" in ref ? ref.requestId : undefined,
    invoiceId: "invoiceId" in ref ? ref.invoiceId : undefined,
    eventId: "eventId" in ref ? ref.eventId : undefined,
  };

  for (let pass = 0; pass < RESOLVE_PASSES; pass += 1) {
    const before = `${refs.requestId}|${refs.invoiceId}|${refs.eventId}`;

    if (refs.requestId) {
      const request = await cache.get(refs.requestId);
      refs.invoiceId ??= request?.linkedInvoiceId;
      if (!refs.invoiceId) {
        const invoice = await ctx.db
          .query("invoices")
          .withIndex("by_sourceEventRequestId", (q) =>
            q.eq("sourceEventRequestId", refs.requestId),
          )
          .first();
        refs.invoiceId = invoice?._id;
      }
      if (!refs.eventId) {
        const event = await ctx.db
          .query("events")
          .withIndex("by_sourceEventRequestId", (q) =>
            q.eq("sourceEventRequestId", refs.requestId),
          )
          .first();
        refs.eventId = event?._id ?? request?.convertedEventId;
      }
    }

    if (refs.invoiceId) {
      if (!refs.requestId) {
        const invoice = await cache.get(refs.invoiceId);
        refs.requestId = invoice?.sourceEventRequestId;
        if (!refs.requestId) {
          const request = await ctx.db
            .query("eventRequests")
            .withIndex("by_linkedInvoiceId", (q) => q.eq("linkedInvoiceId", refs.invoiceId))
            .first();
          refs.requestId = request?._id;
        }
      }
      if (!refs.eventId) {
        const event = await ctx.db
          .query("events")
          .withIndex("by_invoiceId", (q) => q.eq("invoiceId", refs.invoiceId))
          .first();
        refs.eventId = event?._id;
      }
    }

    if (refs.eventId) {
      const event = await cache.get(refs.eventId);
      // The event's quote, unless the event moved there from this request's booking.
      if (!refs.invoiceId && event?.invoiceId) {
        const foreign =
          refs.requestId !== undefined &&
          (await isAnotherClientsQuote(ctx, refs.requestId, event.invoiceId, cache));
        if (!foreign) refs.invoiceId = event.invoiceId;
      }
      const source = event?.sourceEventRequestId;
      if (!refs.requestId && source) {
        const foreign =
          refs.invoiceId !== undefined &&
          (await isAnotherClientsQuote(ctx, source, refs.invoiceId, cache));
        if (!foreign) refs.requestId = source;
      }
    }

    if (before === `${refs.requestId}|${refs.invoiceId}|${refs.eventId}`) break;
  }

  return refs;
}

/**
 * The booking's thread, looked up by any id it is known by. Other bookings'
 * threads (`threadsOfBooking`) and threads emptying into another are skipped.
 */
export async function findThreadForBooking(
  ctx: QueryCtx | MutationCtx,
  refs: BookingRefs,
  cache: BookingDocCache = bookingDocCache(ctx),
): Promise<Doc<"emailThreads"> | null> {
  const { requestId, invoiceId, eventId } = refs;
  const lookups = await Promise.all([
    requestId
      ? ctx.db
          .query("emailThreads")
          .withIndex("by_requestId", (q) => q.eq("requestId", requestId))
          .take(LOOKUP_LIMIT)
      : [],
    invoiceId
      ? ctx.db
          .query("emailThreads")
          .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
          .take(LOOKUP_LIMIT)
      : [],
    eventId
      ? ctx.db
          .query("emailThreads")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(LOOKUP_LIMIT)
      : [],
  ]);
  const candidates = new Map<Id<"emailThreads">, Doc<"emailThreads">>();
  for (const thread of lookups.flat()) {
    if (!thread.mergingIntoId) candidates.set(thread._id, thread);
  }
  const threads = await threadsOfBooking(ctx, [...candidates.values()], refs, cache);
  return primaryThread(threads, refs) ?? null;
}

/**
 * The thread's ids, with the gaps filled from `refs`. A stored record
 * is replaced only when it was deleted and the booking resolves to another one.
 * A live one stays, since change requests from the thread file against the
 * thread's quote.
 */
async function currentThreadRefs(
  thread: BookingRefs | null,
  refs: BookingRefs,
  cache: BookingDocCache,
): Promise<BookingRefs> {
  async function pick<T extends BookingTable>(stored?: Id<T>, resolved?: Id<T>) {
    if (!stored || !resolved || stored === resolved) return stored ?? resolved;
    return (await cache.get(stored)) ? stored : resolved;
  }
  // A voided quote also gives way to the one that replaced it.
  async function pickQuote(stored?: Id<"invoices">, resolved?: Id<"invoices">) {
    const [previous, next] = [stored && (await cache.get(stored)), resolved && (await cache.get(resolved))];
    return previous && next && replacesVoidQuote(previous, next) ? resolved : await pick(stored, resolved);
  }
  return {
    requestId: await pick(thread?.requestId, refs.requestId),
    invoiceId: await pickQuote(thread?.invoiceId, refs.invoiceId),
    eventId: await pick(thread?.eventId, refs.eventId),
  };
}

/**
 * The booking's thread, created on first use. Ids learned since the thread was
 * made (an invoice created after the request) are patched in, so the same
 * booking always converges on one row.
 */
export async function getOrCreateThreadForBooking(
  ctx: MutationCtx,
  ref: BookingRef,
  cache: BookingDocCache = bookingDocCache(ctx),
): Promise<Doc<"emailThreads">> {
  return await getOrCreateThreadForRefs(ctx, await resolveBookingRefs(ctx, ref, cache), cache);
}

/**
 * `getOrCreateThreadForBooking` for ids the caller already resolved. `extra`
 * are more of the booking's threads the caller found (on events past the
 * first look), merged with the rest.
 */
export async function getOrCreateThreadForRefs(
  ctx: MutationCtx,
  refs: BookingRefs,
  cache: BookingDocCache,
  extra: Doc<"emailThreads">[] = [],
): Promise<Doc<"emailThreads">> {
  // A split booking (threads picked up before its records were linked) merges here.
  const found = await findBookingThreads(ctx, refs, cache);
  const threads = [...found, ...extra.filter((thread) => !found.some((known) => known._id === thread._id))];
  let primary = primaryThread(threads, refs);
  if (primary?.mergingIntoId) {
    // Every thread found is emptying elsewhere: the booking's mail goes where that ends up only
    // if that thread is this booking's (an event moved to a quote with no thread yet leaves its
    // old thread merging into the old booking). Otherwise the booking starts its own thread,
    // rather than adopting one whose mail is on its way to someone else's.
    const end = await mergeDestination(ctx, primary);
    primary = end ? (await threadsOfBooking(ctx, [end], refs, cache))[0] : undefined;
  }
  const existing =
    primary && threads.length > 1 ? await mergeThreadsInto(ctx, primary, threads) : primary;
  if (!existing) {
    const now = Date.now();
    const threadId = await ctx.db.insert("emailThreads", {
      ...refs,
      lastMessageAt: now,
      messageCount: 0,
      createdAt: now,
    });
    const created = await ctx.db.get(threadId);
    if (!created) throw new Error("emailThreads insert vanished");
    return created;
  }

  const current = await currentThreadRefs(existing, refs, cache);
  const patch: BookingRefs = {};
  if (current.requestId !== existing.requestId) patch.requestId = current.requestId;
  if (current.invoiceId !== existing.invoiceId) patch.invoiceId = current.invoiceId;
  if (current.eventId !== existing.eventId) patch.eventId = current.eventId;
  if (Object.keys(patch).length === 0) return existing;
  await ctx.db.patch(existing._id, patch);
  return { ...existing, ...patch };
}

/** How a staff query or mutation names a booking: exactly one of these (`bookingRefFromArgs`). */
export const bookingRecordArgs = {
  requestId: v.optional(v.id("eventRequests")),
  invoiceId: v.optional(v.id("invoices")),
  eventId: v.optional(v.id("events")),
};

/** The one booking record a staff query or mutation names; anything else is a caller bug. */
export function bookingRefFromArgs(args: {
  requestId?: Id<"eventRequests">;
  invoiceId?: Id<"invoices">;
  eventId?: Id<"events">;
}): BookingRef {
  const given = [args.requestId, args.invoiceId, args.eventId].filter(Boolean).length;
  if (given === 1) {
    if (args.requestId) return { requestId: args.requestId };
    if (args.invoiceId) return { invoiceId: args.invoiceId };
    if (args.eventId) return { eventId: args.eventId };
  }
  return appError("EMAIL_THREAD_REF", "Pass exactly one of requestId, invoiceId or eventId.");
}

/** Any one record the thread tracks reaches the whole booking. */
export function threadBookingRef(thread: Doc<"emailThreads">): BookingRef | null {
  if (thread.requestId) return { requestId: thread.requestId };
  if (thread.invoiceId) return { invoiceId: thread.invoiceId };
  if (thread.eventId) return { eventId: thread.eventId };
  return null;
}

/**
 * The booking's request and invoice, and the addresses that count as the client.
 * The invoice is the thread's own first (`thread.invoiceId`), then the request's
 * `linkedInvoiceId`, then whichever the caller named, so the page that shows a
 * message and the action that uses it always read the same quote.
 */
export async function loadBookingParties(
  ctx: QueryCtx | MutationCtx,
  refs: BookingRefs,
  thread: Pick<Doc<"emailThreads">, "invoiceId"> | null,
) {
  const request = refs.requestId ? await ctx.db.get(refs.requestId) : null;
  const invoiceId = thread?.invoiceId ?? request?.linkedInvoiceId ?? refs.invoiceId;
  const invoice = invoiceId ? await ctx.db.get(invoiceId) : null;
  const clientEmails = new Set(
    [request?.email, invoice?.clientEmail].flatMap((email) =>
      email?.trim() ? [email.trim().toLowerCase()] : [],
    ),
  );
  return { request, invoice, clientEmails };
}

/**
 * Which booking a reply is written for, for the composer's saved draft and the
 * send's check that it still goes where it was written. A quote counts as the
 * request it was made from (its `sourceEventRequestId`, or the request linked
 * to it), so a request's draft survives being quoted. It never counts as the
 * request an event came from: an event moved onto another request's quote is
 * that booking now, even for the same client. Then the quote, the request, and
 * last the event.
 */
export function bookingScope(
  request: Doc<"eventRequests"> | null,
  invoice: Doc<"invoices"> | null,
  refs: BookingRefs,
): string {
  if (invoice) {
    const own =
      invoice.sourceEventRequestId ?? (request?.linkedInvoiceId === invoice._id ? request._id : undefined);
    return own ? `request:${own}` : `quote:${invoice._id}`;
  }
  if (request) return `request:${request._id}`;
  return refs.eventId ? `event:${refs.eventId}` : "none";
}

/** The address staff reply to: the request's contact, else the invoice's, whichever is a usable address. */
export function clientReplyAddress(
  request: Doc<"eventRequests"> | null,
  invoice: Doc<"invoices"> | null,
) {
  for (const raw of [request?.email, invoice?.clientEmail]) {
    const address = raw ? normalizePlainAddress(raw) : null;
    if (address) return address;
  }
  return null;
}

/** A change-request note longer than this is cut; the full email stays on the thread. */
export const MAX_CHANGE_NOTE_CHARS = 2000;

/** `text` trimmed to at most `max` characters, cut at a word boundary with a trailing `…`. */
export function truncateOnWord(text: string, max: number) {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  let cut = trimmed.slice(0, max - 1);
  if (!/\s/.test(trimmed[max - 1]!)) {
    const lastSpace = cut.search(/\s\S*$/);
    if (lastSpace > 0) cut = cut.slice(0, lastSpace);
  }
  // A cut through a surrogate pair would leave an invalid string.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/** The booking has a quote that isn't void. */
function hasCurrentQuote(invoice: Doc<"invoices"> | null): invoice is Doc<"invoices"> {
  return Boolean(invoice && invoice.status !== "void");
}

/**
 * The quote a reply can carry as a PDF, or why it can carry none. A quote with no lines would
 * arrive empty. The PDF shows the version the client was last sent, not edits still waiting to
 * be sent (`loadClientQuoteCopy`), so that version is the one that needs lines.
 */
export async function attachableQuote(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices"> | null,
): Promise<{ invoice: Doc<"invoices"> } | { invoice: null; code: string; message: string }> {
  if (!hasCurrentQuote(invoice)) {
    return { invoice: null, code: "EMAIL_REPLY_NO_QUOTE", message: "This booking has no quote to attach." };
  }
  const sent = await loadSentQuoteCopy(ctx, invoice);
  if (sent && sent.lines.length === 0) {
    return {
      invoice: null,
      code: "QUOTE_NO_LINES",
      message: "The version of this quote the client has is empty. Send them the updated quote, then attach it.",
    };
  }
  if (!sent && !(await hasStoredLines(ctx, invoice._id))) {
    return {
      invoice: null,
      code: "QUOTE_NO_LINES",
      message: "This quote has no lines yet. Open it to add them, then attach it.",
    };
  }
  return { invoice };
}

/** Whose quote it is, by the address on it; empty when it has none. */
export function quoteClientEmail(invoice: Doc<"invoices">) {
  return invoice.clientEmail?.trim().toLowerCase() ?? "";
}

/**
 * Refuses a reply's quote that can no longer go out with it. The PDF is built from the quote as
 * it is when the email leaves, minutes later after a failed try or days later when staff try
 * again: it must still have something to show, and still be the same client's.
 */
export async function requireReplyQuote(
  ctx: QueryCtx | MutationCtx,
  payload: Pick<QuoteAttachmentPayload, "invoiceId" | "quoteClientEmail">,
) {
  const attachable = await attachableQuote(ctx, payload.invoiceId ? await ctx.db.get(payload.invoiceId) : null);
  if (!attachable.invoice) appError(attachable.code, attachable.message);
  // Replies queued before the address was recorded have none to compare.
  if (payload.quoteClientEmail !== undefined && payload.quoteClientEmail !== quoteClientEmail(attachable.invoice)) {
    appError(
      "EMAIL_REPLY_QUOTE_CLIENT_CHANGED",
      "The client's email on this quote has changed since. Write a new reply, so the quote goes to the right person.",
    );
  }
}

/**
 * Why a client message cannot become a change request, or null when it can.
 * One rule set for the button (`getForRecord`) and the action (`makeChangeRequest`).
 */
export function changeRequestBlocker(args: {
  message: Doc<"emailMessages">;
  invoice: Doc<"invoices"> | null;
  clientEmails: ReadonlySet<string>;
}): { code: string; message: string } | null {
  const { message, invoice, clientEmails } = args;
  if (message.changeRequestedAt) {
    return { code: "EMAIL_CHANGE_ALREADY_REQUESTED", message: "This message is already a change request." };
  }
  if (message.direction !== "inbound" || !message.threadId) {
    return { code: "EMAIL_CHANGE_NOT_INBOUND", message: "Only a client's reply can become a change request." };
  }
  if (!hasCurrentQuote(invoice)) {
    return { code: "EMAIL_CHANGE_NO_QUOTE", message: "This booking has no quote to change." };
  }
  const sentAt = quoteSentAt(invoice);
  if (sentAt === null) {
    return { code: "EMAIL_CHANGE_QUOTE_NOT_READY", message: "The quote has not been sent to the client for review." };
  }
  if (message.receivedAt < sentAt) {
    return {
      code: "EMAIL_CHANGE_STALE",
      // A quote shared before sends were recorded has no send time, only a best guess.
      message: invoice.clientReviewReadyAt
        ? "This message arrived before the current quote was sent for review."
        : "This message is older than the quote's last recorded activity, so it can't be tied to the version the client has.",
    };
  }
  if ((invoice.clientApprovalStatus ?? "pending") !== "pending") {
    return { code: "EMAIL_CHANGE_QUOTE_DECIDED", message: "The client already decided on this quote." };
  }
  if (!clientEmails.has(message.fromEmail.trim().toLowerCase())) {
    return { code: "EMAIL_CHANGE_NOT_FROM_CLIENT", message: "This message is not from the booking's client." };
  }
  if (!message.bodyText.trim()) {
    return { code: "EMAIL_CHANGE_EMPTY", message: "This message has no text to use as the change note." };
  }
  return null;
}
