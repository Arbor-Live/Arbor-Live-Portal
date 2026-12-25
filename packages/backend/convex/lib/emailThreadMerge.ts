import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  type BookingDocCache,
  type BookingRef,
  type BookingRefs,
  bookingDocCache,
  getOrCreateThreadForRefs,
  resolveBookingRefs,
  threadBookingRef,
} from "./emailThreads";

/**
 * One booking, one conversation. A request, a quote and an event can each pick
 * up a thread before they are linked (a quote emailed before the request was
 * converted, an event emailed before it was put on the quote). Once they are
 * linked, their threads are the same booking's, so they merge into one.
 */

/** Threads one record can hold; one is normal, a few means an earlier split. */
const THREADS_PER_RECORD = 5;
/** Events whose threads are looked at; a booking's events past this are a series, which shares one quote. */
const EVENT_SCAN_LIMIT = 25;
/** Rows moved per table per mutation; a bigger thread finishes in a scheduled follow-up. */
const MOVE_BATCH = 100;
/** Read marks per thread: one per staff member who opened it. */
const READ_MARK_LIMIT = 200;

/**
 * Whether `thread` can be this booking's. A thread stores the request and
 * quote it was made for; one that names a different request (or, with no
 * request on either side, a different quote) is another booking's, even if it
 * shares an event: that event was moved between quotes after the thread began.
 */
export function threadBelongsToBooking(thread: Doc<"emailThreads">, refs: BookingRefs) {
  if (thread.requestId && refs.requestId) return thread.requestId === refs.requestId;
  if (thread.requestId && !refs.requestId) return false;
  if (thread.invoiceId && refs.invoiceId) return thread.invoiceId === refs.invoiceId;
  return true;
}

/**
 * Every thread on the booking `refs` resolves to: the request's, the quote's,
 * and those of each event on either of them, minus other bookings' threads
 * that only share an event (`threadBelongsToBooking`).
 */
export async function findBookingThreads(
  ctx: QueryCtx | MutationCtx,
  refs: BookingRefs,
  cache: BookingDocCache,
): Promise<Doc<"emailThreads">[]> {
  const found = new Map<Id<"emailThreads">, Doc<"emailThreads">>();
  const add = (threads: Doc<"emailThreads">[]) => {
    for (const thread of threads) found.set(thread._id, thread);
  };
  const { requestId, invoiceId } = refs;

  const eventIds = new Set<Id<"events">>();
  if (refs.eventId) eventIds.add(refs.eventId);

  if (requestId) {
    add(
      await ctx.db
        .query("emailThreads")
        .withIndex("by_requestId", (q) => q.eq("requestId", requestId))
        .take(THREADS_PER_RECORD),
    );
    const request = await cache.get(requestId);
    for (const eventId of [request?.convertedEventId, ...(request?.convertedEventIds ?? [])]) {
      if (eventId) eventIds.add(eventId);
    }
    const fromRequest = await ctx.db
      .query("events")
      .withIndex("by_sourceEventRequestId", (q) => q.eq("sourceEventRequestId", requestId))
      .take(EVENT_SCAN_LIMIT);
    for (const event of fromRequest) eventIds.add(event._id);
  }

  if (invoiceId) {
    add(
      await ctx.db
        .query("emailThreads")
        .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
        .take(THREADS_PER_RECORD),
    );
    const onQuote = await ctx.db
      .query("events")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
      .take(EVENT_SCAN_LIMIT);
    for (const event of onQuote) eventIds.add(event._id);
  }

  for (const eventId of [...eventIds].slice(0, EVENT_SCAN_LIMIT)) {
    add(
      await ctx.db
        .query("emailThreads")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(THREADS_PER_RECORD),
    );
  }

  return [...found.values()].filter((thread) => threadBelongsToBooking(thread, refs));
}

/**
 * Whether two threads can be one conversation: neither names a request or a
 * quote the other contradicts. Two threads on different quotes stay apart even
 * when an event links them (it moved between bookings), so one client's mail
 * is never folded into another's.
 */
export function threadsCompatible(a: Doc<"emailThreads">, b: Doc<"emailThreads">) {
  if (a.requestId && b.requestId && a.requestId !== b.requestId) return false;
  if (a.invoiceId && b.invoiceId && a.invoiceId !== b.invoiceId) return false;
  return true;
}

/**
 * The thread the others merge into: the one `findThreadForBooking` would pick
 * (the request's, then the quote's, then the event's), oldest first, so a
 * booking's thread id never changes under a page that already shows it.
 */
export function primaryThread(
  threads: Doc<"emailThreads">[],
  refs: BookingRefs,
): Doc<"emailThreads"> | undefined {
  const rank = (thread: Doc<"emailThreads">) =>
    refs.requestId && thread.requestId === refs.requestId
      ? 0
      : refs.invoiceId && thread.invoiceId === refs.invoiceId
        ? 1
        : refs.eventId && thread.eventId === refs.eventId
          ? 2
          : 3;
  // A thread already emptying into another never becomes the one others join.
  const settled = threads.filter((thread) => !thread.mergingIntoId);
  return [...(settled.length > 0 ? settled : threads)].sort(
    (a, b) => rank(a) - rank(b) || a._creationTime - b._creationTime,
  )[0];
}

/**
 * Merge every other compatible thread of the booking into `into` and return it
 * as it now stands. Messages, booking emails (sent, queued and failed) and read
 * marks move; the emptied threads are deleted. A thread too big for one
 * mutation finishes in a scheduled follow-up.
 */
export async function mergeThreadsInto(
  ctx: MutationCtx,
  into: Doc<"emailThreads">,
  others: Doc<"emailThreads">[],
): Promise<Doc<"emailThreads">> {
  let current = into;
  for (const from of others) {
    if (from._id === current._id || !threadsCompatible(from, current)) continue;
    await moveThread(ctx, from, current);
    current = (await ctx.db.get(current._id)) ?? current;
  }
  return current;
}

/**
 * Read marks for the merged thread, settled before any message moves. A mark
 * survives only where the person had read both threads (the earlier one wins);
 * someone who never opened one of them has mail they have not seen, so the
 * merged thread reads as new for them.
 */
async function mergeReadMarks(ctx: MutationCtx, from: Doc<"emailThreads">, into: Doc<"emailThreads">) {
  const [fromReads, intoReads] = await Promise.all([
    ctx.db
      .query("emailThreadReads")
      .withIndex("by_threadId", (q) => q.eq("threadId", from._id))
      .take(READ_MARK_LIMIT),
    ctx.db
      .query("emailThreadReads")
      .withIndex("by_threadId", (q) => q.eq("threadId", into._id))
      .take(READ_MARK_LIMIT),
  ]);
  const intoByUser = new Map(intoReads.map((read) => [read.userId, read]));
  const fromUsers = new Set(fromReads.map((read) => read.userId));
  for (const read of fromReads) {
    const kept = intoByUser.get(read.userId);
    if (kept) {
      if (read.readAt < kept.readAt) await ctx.db.patch(kept._id, { readAt: read.readAt });
      await ctx.db.delete(read._id);
    } else if (into.messageCount > 0) {
      await ctx.db.delete(read._id);
    } else {
      await ctx.db.patch(read._id, { threadId: into._id });
    }
  }
  if (from.messageCount > 0) {
    for (const read of intoReads) {
      if (!fromUsers.has(read.userId)) await ctx.db.delete(read._id);
    }
  }
}

/**
 * Move one thread's rows into another, a batch at a time, keeping both
 * threads' counts true after every batch; deletes `from` once it is empty.
 */
export async function moveThread(
  ctx: MutationCtx,
  from: Doc<"emailThreads">,
  into: Doc<"emailThreads">,
): Promise<"merged" | "continuing"> {
  if (!from.mergingIntoId) {
    await mergeReadMarks(ctx, from, into);
    await ctx.db.patch(from._id, { mergingIntoId: into._id });
  }

  const messages = await ctx.db
    .query("emailMessages")
    .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", from._id))
    .take(MOVE_BATCH);
  for (const message of messages) await ctx.db.patch(message._id, { threadId: into._id });

  const notifications = await ctx.db
    .query("emailNotifications")
    .withIndex("by_booking_threadId_and_status", (q) => q.eq("booking.threadId", from._id))
    .take(MOVE_BATCH);
  for (const notification of notifications) {
    if (!notification.booking) continue;
    await ctx.db.patch(notification._id, {
      booking: { ...notification.booking, threadId: into._id },
    });
  }

  const target = (await ctx.db.get(into._id)) ?? into;
  const newestMoved = Math.max(0, ...messages.map((message) => message.receivedAt));
  const moved = messages.length;
  if (moved > 0) {
    await ctx.db.patch(into._id, {
      messageCount: target.messageCount + moved,
      lastMessageAt: target.messageCount === 0 ? newestMoved : Math.max(target.lastMessageAt, newestMoved),
    });
    await ctx.db.patch(from._id, { messageCount: Math.max(0, from.messageCount - moved) });
  }

  if (moved === MOVE_BATCH || notifications.length === MOVE_BATCH) {
    await ctx.scheduler.runAfter(0, internal.emailThreadMerge.continueMerge, {
      fromId: from._id,
      intoId: into._id,
    });
    return "continuing";
  }

  const settled = (await ctx.db.get(into._id)) ?? target;
  await ctx.db.patch(into._id, {
    requestId: settled.requestId ?? from.requestId,
    invoiceId: settled.invoiceId ?? from.invoiceId,
    eventId: settled.eventId ?? from.eventId,
    subject: settled.subject ?? from.subject,
    createdAt: Math.min(settled.createdAt, from.createdAt),
  });
  // Read marks someone set on `from` mid-merge have nowhere to go.
  const lateReads = await ctx.db
    .query("emailThreadReads")
    .withIndex("by_threadId", (q) => q.eq("threadId", from._id))
    .take(READ_MARK_LIMIT);
  for (const read of lateReads) await ctx.db.delete(read._id);
  await ctx.db.delete(from._id);
  return "merged";
}

/**
 * Fold every thread of `ref`'s booking into one, and fill in the records it
 * has gained (an event's thread learns its quote and request). Called where
 * records get linked (a request converted onto a quote, an event put on a
 * quote), so the pages show one conversation straight away; any email on the
 * booking also merges on its way through `getOrCreateThreadForBooking`.
 * Returns the booking's thread, or null when it has none yet.
 */
export async function mergeBookingThreads(ctx: MutationCtx, ref: BookingRef) {
  const cache = bookingDocCache(ctx);
  const refs = await resolveBookingRefs(ctx, ref, cache);
  const threads = await findBookingThreads(ctx, refs, cache);
  if (threads.length === 0) return null;
  return await getOrCreateThreadForRefs(ctx, refs, cache);
}

/**
 * Merge a thread with the rest of its booking (the backfill runs this per
 * thread) and return the thread its messages now live on.
 */
export async function mergeThreadWithBooking(
  ctx: MutationCtx,
  threadId: Id<"emailThreads">,
): Promise<Doc<"emailThreads"> | null> {
  const thread = await ctx.db.get(threadId);
  if (!thread) return null;
  const ref = threadBookingRef(thread);
  if (!ref) return thread;
  const primary = await mergeBookingThreads(ctx, ref);
  // Still here: it was the primary, or another booking's thread it couldn't join.
  return (await ctx.db.get(threadId)) ?? primary;
}
