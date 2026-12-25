import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { BOOKING_CC_EMAIL } from "../email/constants";
import { findAuthUsersByIds } from "./auth";
import { bookingsAddress } from "./bookingEmail";
import { docBytes } from "./docBytes";
import { inboundEmailDomain, normalizePlainAddress } from "./emailAddresses";

/**
 * What the inbox's unread state is made of, shared by everything that puts
 * mail on a thread (inbound delivery, staff filing or moving it) and the
 * inbox that reads it, so they agree on who is "us" and what counts as new.
 */

/** Messages read to work out a thread's late-mail mark again after one leaves it. */
export const LATE_SCAN_LIMIT = 200;
/**
 * Roughly how much message data that scan reads: an email can carry a long
 * body, so the count alone could pass Convex's per-transaction read limit.
 */
export const LATE_SCAN_BYTES = 4_000_000;

export type ThreadDocs = {
  request: Doc<"eventRequests"> | null;
  invoice: Doc<"invoices"> | null;
  event: Doc<"events"> | null;
};

export async function loadThreadDocs(ctx: QueryCtx, thread: Doc<"emailThreads">): Promise<ThreadDocs> {
  const [request, event] = await Promise.all([
    thread.requestId ? ctx.db.get(thread.requestId) : null,
    thread.eventId ? ctx.db.get(thread.eventId) : null,
  ]);
  // A request's quote is its own, never the one its event was moved onto.
  const invoiceId =
    thread.invoiceId ??
    (request
      ? (request.linkedInvoiceId ??
        (
          await ctx.db
            .query("invoices")
            .withIndex("by_sourceEventRequestId", (q) => q.eq("sourceEventRequestId", request._id))
            .first()
        )?._id)
      : event?.invoiceId);
  const invoice = invoiceId ? await ctx.db.get(invoiceId) : null;
  // A thread that began on the quote or event still belongs to the request behind them. The
  // quote decides: an event moved onto another client's quote still names its first request.
  const behind = invoice ? invoice.sourceEventRequestId : event?.sourceEventRequestId;
  const requestId = request ? undefined : behind;
  return { request: requestId ? await ctx.db.get(requestId) : request, invoice, event };
}

/**
 * Mail from Arbor Live's side of the booking: anything we sent, the shared
 * inbox, the quote's manager, and our own domain. A thread whose newest email
 * is ours is waiting on the client, not on staff.
 */
export function isFromTeam(
  message: Pick<Doc<"emailMessages">, "direction" | "fromEmail">,
  invoice: Doc<"invoices"> | null,
) {
  if (message.direction === "outbound") return true;
  const from = message.fromEmail.trim().toLowerCase();
  if (from === BOOKING_CC_EMAIL.trim().toLowerCase() || from === bookingsAddress()) return true;
  if (invoice?.managerEmail && from === invoice.managerEmail.trim().toLowerCase()) return true;
  return from.endsWith(`@${inboundEmailDomain()}`);
}

/**
 * `isFromTeam` for a booking, also knowing its manager by their account email
 * when the quote names none (replies then copy that address, so the manager's
 * reply-all comes from it). Looked up once per manager per `cache`.
 */
export async function teamMailCheck(
  ctx: QueryCtx,
  invoice: Doc<"invoices"> | null,
  cache: Map<string, string | null> = new Map(),
) {
  let account: string | null = null;
  // As the reply's CC does: the account email when the quote's is missing or not an address.
  if (invoice && !normalizePlainAddress(invoice.managerEmail ?? "") && invoice.managerUserId) {
    const cached = cache.get(invoice.managerUserId);
    if (cached !== undefined) account = cached;
    else {
      const user = (await findAuthUsersByIds(ctx, [invoice.managerUserId])).get(invoice.managerUserId);
      account = user?.email?.trim().toLowerCase() || null;
      cache.set(invoice.managerUserId, account);
    }
  }
  return (message: Pick<Doc<"emailMessages">, "direction" | "fromEmail">) =>
    isFromTeam(message, invoice) || (account !== null && message.fromEmail.trim().toLowerCase() === account);
}

/** When a message reached its thread: when it was stored, or when staff last filed it there. */
export function arrivedAt(message: Doc<"emailMessages">) {
  return Math.max(message._creationTime, message.filedAt ?? 0);
}

/**
 * When the viewer could first have seen `message`: its send time, or when it
 * reached the thread if that was later (inbound mail fetched on a retry keeps
 * the time the client sent it, and a filed email the time it was first
 * received, either of which can be before someone last opened the thread).
 */
export function seenFrom(message: Doc<"emailMessages">) {
  return Math.max(message.receivedAt, arrivedAt(message));
}

/**
 * The thread's late-mail mark once client mail dated `receivedAt` arrives on
 * it now, or undefined when the mark doesn't change: mail dated before the
 * newest email is new all the same, though it isn't the newest.
 */
export async function lateMarkOnArrival(
  ctx: QueryCtx,
  thread: Doc<"emailThreads">,
  message: Pick<Doc<"emailMessages">, "direction" | "fromEmail" | "receivedAt">,
  now: number,
): Promise<number | undefined> {
  if (thread.messageCount === 0 || message.receivedAt >= thread.lastMessageAt) return undefined;
  const { invoice } = await loadThreadDocs(ctx, thread);
  if ((await teamMailCheck(ctx, invoice))(message)) return undefined;
  return Math.max(thread.lateInboundAt ?? 0, now);
}

/**
 * The late-mail mark after one email left the thread: unchanged while the
 * client email that set it is still there; otherwise worked out from the
 * client mail still on the thread: the latest arrival of client mail that arrived after a
 * newer-dated email was already there. Undefined when none is left. A thread
 * longer than one read (by count or by size, checked as it reads) keeps its
 * mark: late mail is older-dated, so it may be in the part not read, and a
 * mark left a little long beats unseen mail shown as read.
 */
export async function lateMarkFromMessages(ctx: MutationCtx, thread: Doc<"emailThreads">) {
  const { invoice } = await loadThreadDocs(ctx, thread);
  const fromTeam = await teamMailCheck(ctx, invoice);
  const newestFirst = ctx.db
    .query("emailMessages")
    .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", thread._id))
    .order("desc");
  let count = 0;
  let bytes = 0;
  let earliestNewer = Number.POSITIVE_INFINITY;
  let mark: number | undefined;
  const current = thread.lateInboundAt;
  for await (const message of newestFirst) {
    count += 1;
    bytes += docBytes(message);
    if (count > LATE_SCAN_LIMIT || bytes > LATE_SCAN_BYTES) return current;
    if (fromTeam(message)) {
      earliestNewer = Math.min(earliestNewer, arrivedAt(message));
      continue;
    }
    // The client email that set the mark is still here (late delivery, filing and merges all set
    // it to when that email could first be seen): the mark stands, whatever left the thread.
    if (current !== undefined && seenFrom(message) >= current) return current;
    const arrived = arrivedAt(message);
    if (arrived > earliestNewer) mark = Math.max(mark ?? 0, arrived);
    earliestNewer = Math.min(earliestNewer, arrived);
  }
  return mark;
}
