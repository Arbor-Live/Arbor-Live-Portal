import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { docBytes } from "./docBytes";
import { loadThreadDocs, seenFrom, teamMailCheck } from "./emailInboxState";
import {
  type BookingDocCache,
  type BookingRef,
  type BookingRefs,
  bookingDocCache,
  getOrCreateThreadForRefs,
  replacesVoidQuote,
  requestOfQuote,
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
/**
 * Roughly how much message data one mutation moves, across every thread it
 * merges. Each move reads and rewrites the whole row, and a message can carry a
 * long body, so this stays well under Convex's per-transaction limits.
 */
const MOVE_BYTES = 4_000_000;

/** What one mutation may still move; shared by every thread it merges. */
export type MoveBudget = { messages: number; bytes: number };

export function newMoveBudget(): MoveBudget {
  return { messages: MOVE_BATCH, bytes: MOVE_BYTES };
}

/** Read marks per thread: one per staff member who opened it. */
const READ_MARK_LIMIT = 200;
/** Threads still emptying into one thread, handed on per mutation when it is deleted. */
const FOLLOWER_LIMIT = 50;
/** Merges followed one after another, per call, to find where a thread's mail ends up. */
const MERGE_HOPS = 10;

/**
 * Where a merging thread's mail ends up: the end of its chain of unfinished
 * merges (itself when it isn't merging). A chain longer than one look gives
 * the furthest thread reached, which is merging on itself, so mail put there
 * follows on. Null only when a link is gone or the chain loops back.
 */
export async function mergeDestination(ctx: QueryCtx, thread: Doc<"emailThreads">) {
  const seen = new Set<Id<"emailThreads">>([thread._id]);
  let current = thread;
  for (let hop = 0; hop < MERGE_HOPS && current.mergingIntoId; hop++) {
    const next = await ctx.db.get(current.mergingIntoId);
    if (!next || seen.has(next._id)) return null;
    seen.add(next._id);
    current = next;
  }
  return current;
}

/** Threads of one conversation read for a reply's headers; a merge rarely spans more than two. */
const CONVERSATION_THREAD_LIMIT = 8;

/**
 * Every thread a conversation is spread over mid-merge: this one, those it is
 * merging through and into, and those still emptying into any of them. Up to
 * `CONVERSATION_THREAD_LIMIT`; once nothing is merging it is just the one.
 */
export async function conversationThreads(ctx: QueryCtx, thread: Doc<"emailThreads">) {
  const found = new Map<Id<"emailThreads">, Doc<"emailThreads">>([[thread._id, thread]]);
  let current = thread;
  while (found.size < CONVERSATION_THREAD_LIMIT && current.mergingIntoId) {
    const next = await ctx.db.get(current.mergingIntoId);
    if (!next || found.has(next._id)) break;
    found.set(next._id, next);
    current = next;
  }
  const queue = [...found.values()];
  while (queue.length > 0 && found.size < CONVERSATION_THREAD_LIMIT) {
    const into = queue.shift()!;
    const sources = await ctx.db
      .query("emailThreads")
      .withIndex("by_mergingIntoId", (q) => q.eq("mergingIntoId", into._id))
      .take(CONVERSATION_THREAD_LIMIT);
    for (const source of sources) {
      if (found.size >= CONVERSATION_THREAD_LIMIT) break;
      if (found.has(source._id)) continue;
      found.set(source._id, source);
      queue.push(source);
    }
  }
  return [...found.values()];
}

type ThreadOwner = { requestId?: Id<"eventRequests">; invoiceId?: Id<"invoices"> };

/**
 * Whose conversation a thread is: its request (its own, or its quote's) and its
 * quote. Deleted records are left out, so a thread outlives the quote it began
 * on and joins the one that replaced it.
 */
async function threadOwner(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"emailThreads">,
  cache: BookingDocCache,
): Promise<ThreadOwner> {
  const request = thread.requestId ? await cache.get(thread.requestId) : null;
  const invoice = thread.invoiceId ? await cache.get(thread.invoiceId) : null;
  return {
    requestId: request?._id ?? (invoice ? await requestOfQuote(ctx, invoice) : undefined),
    invoiceId: invoice?._id,
  };
}

/**
 * Two owners are one booking unless they name different requests or, where one
 * has no request, different quotes. Two quotes of one request are one booking.
 * An event is no proof either way: it can move from one booking to another.
 */
function sameBooking(a: ThreadOwner, b: ThreadOwner) {
  if (a.requestId && b.requestId) return a.requestId === b.requestId;
  if (a.invoiceId && b.invoiceId) return a.invoiceId === b.invoiceId;
  return true;
}

/**
 * A thread on this event and a quote of no request that no event is on any
 * more: the event was taken off its own quote, and the conversation stays the
 * event's.
 */
async function isOnlyEventsQuote(
  ctx: QueryCtx | MutationCtx,
  thread: Doc<"emailThreads">,
  owner: ThreadOwner,
  refs: BookingRefs,
) {
  const invoiceId = owner.invoiceId;
  // Only an event with no request: one that has a request is that request's booking, and a
  // quote it was moved onto and off again is someone else's.
  if (!invoiceId || owner.requestId || refs.requestId || !refs.eventId || thread.eventId !== refs.eventId) {
    return false;
  }
  const onQuote = await ctx.db
    .query("events")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .first();
  return onQuote === null;
}

/** The threads among `candidates` that are this booking's, not one that only shares an event. */
export async function threadsOfBooking(
  ctx: QueryCtx | MutationCtx,
  candidates: Doc<"emailThreads">[],
  refs: BookingRefs,
  cache: BookingDocCache,
): Promise<Doc<"emailThreads">[]> {
  const kept: Doc<"emailThreads">[] = [];
  // Threads kept only because their quote is the event's former one, by quote.
  const formerQuotes = new Map<Id<"emailThreads">, Id<"invoices">>();
  const current = refs.invoiceId ? await cache.get(refs.invoiceId) : null;
  for (const thread of candidates) {
    const owner = await threadOwner(ctx, thread, cache);
    // A thread on a voided quote belongs to the quote that replaced it.
    const stored = owner.invoiceId ? await cache.get(owner.invoiceId) : null;
    if (stored && current && replacesVoidQuote(stored, current)) owner.invoiceId = current._id;
    const sameQuote = owner.invoiceId !== undefined && owner.invoiceId === refs.invoiceId;
    const sameRequest = owner.requestId !== undefined && owner.requestId === refs.requestId;
    // A live request or quote the booking doesn't have, with nothing else in common: someone else's.
    const foreignRequest = owner.requestId !== undefined && !refs.requestId && !sameQuote;
    const quoteOfOther = owner.invoiceId !== undefined && !refs.invoiceId && !sameRequest;
    const formerQuote = quoteOfOther && (await isOnlyEventsQuote(ctx, thread, owner, refs));
    const foreignQuote = quoteOfOther && !formerQuote;
    if (!foreignRequest && !foreignQuote && sameBooking(owner, refs)) {
      kept.push(thread);
      if (formerQuote && owner.invoiceId) formerQuotes.set(thread._id, owner.invoiceId);
    }
  }
  // An event taken off more than one quote has no one former conversation: each is its own
  // client's, so none of them joins the event's (merging them would mix clients for good).
  if (new Set(formerQuotes.values()).size > 1) return kept.filter((thread) => !formerQuotes.has(thread._id));
  return kept;
}

/**
 * Every thread on the booking `refs` resolves to: the request's, the quote's,
 * and those of each event on either of them, minus other bookings' threads
 * that only share an event (`threadsOfBooking`).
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

  return await threadsOfBooking(ctx, [...found.values()], refs, cache);
}

/**
 * The booking's thread among its `threads`: the request's, then the quote's,
 * then the event's, oldest first, so a booking's thread id never changes under
 * a page that already shows it. Everything that looks up or merges a booking's
 * threads picks with this, so pages and sends agree.
 */
export function primaryThread(
  threads: Doc<"emailThreads">[],
  refs: BookingRefs,
): Doc<"emailThreads"> | undefined {
  const rank = (thread: Doc<"emailThreads">) => {
    if (refs.requestId && thread.requestId === refs.requestId) return 0;
    if (refs.invoiceId && thread.invoiceId === refs.invoiceId) return 1;
    return refs.eventId && thread.eventId === refs.eventId ? 2 : 3;
  };
  // A thread already emptying into another never becomes the one others join.
  const settled = threads.filter((thread) => !thread.mergingIntoId);
  return [...(settled.length > 0 ? settled : threads)].sort(
    (a, b) => rank(a) - rank(b) || a._creationTime - b._creationTime,
  )[0];
}

/**
 * Merge the booking's `others` into `into` and return it as it now stands.
 * `others` comes from `findBookingThreads`, which leaves out other bookings'
 * threads. Messages, booking emails (sent, queued and failed) and read marks
 * move; the emptied threads are deleted. A thread too big for one mutation
 * finishes in a scheduled follow-up. A thread already emptying into another
 * keeps going there: a merge, once begun, has one destination (an event moved
 * to another quote meanwhile doesn't split its conversation between the two).
 */
export async function mergeThreadsInto(
  ctx: MutationCtx,
  into: Doc<"emailThreads">,
  others: Doc<"emailThreads">[],
): Promise<Doc<"emailThreads">> {
  let current = into;
  const budget = newMoveBudget();
  for (const from of others) {
    if (from._id === current._id) continue;
    if (from.mergingIntoId && from.mergingIntoId !== current._id) continue;
    await moveThread(ctx, from, current, budget);
    current = (await ctx.db.get(current._id)) ?? current;
  }
  return current;
}

/**
 * Read marks for the merged thread, settled before any message moves. A mark
 * survives only where the person had read both threads: one that covers both
 * if they had seen everything in each, else the earlier one, which leaves the
 * merged thread unread. Someone who never opened one of them has mail they
 * have not seen, so the merged thread reads as new for them. "Mark unread" on
 * either thread stays on the merged one.
 */
async function lastSeenAt(ctx: MutationCtx, thread: Doc<"emailThreads">) {
  if (thread.messageCount === 0) return 0;
  // When its newest email could first be seen (stored or filed late counts), as unread state reads it.
  const newest = await ctx.db
    .query("emailMessages")
    .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", thread._id))
    .order("desc")
    .first();
  return Math.max(thread.lastMessageAt, thread.lateInboundAt ?? 0, newest ? seenFrom(newest) : 0);
}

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
  const [fromSeen, intoSeen] = await Promise.all([lastSeenAt(ctx, from), lastSeenAt(ctx, into)]);
  const intoByUser = new Map(intoReads.map((read) => [read.userId, read]));
  const fromUsers = new Set(fromReads.map((read) => read.userId));
  for (const read of fromReads) {
    const kept = intoByUser.get(read.userId);
    if (kept) {
      // Marked unread on either side: still unread on the merged thread.
      const markedUnread = read.markedUnread === true || kept.markedUnread === true;
      const sawAll = !markedUnread && read.readAt >= fromSeen && kept.readAt >= intoSeen;
      const readAt = sawAll ? Math.max(read.readAt, kept.readAt) : Math.min(read.readAt, kept.readAt);
      if (readAt !== kept.readAt || markedUnread !== (kept.markedUnread === true)) {
        await ctx.db.patch(kept._id, { readAt, ...(markedUnread ? { markedUnread: true } : {}) });
      }
      await ctx.db.delete(read._id);
    } else if (into.messageCount > 0) {
      // Read only this half: the merged thread is new to them, and a "Mark unread" stays.
      if (read.markedUnread) await ctx.db.patch(read._id, { threadId: into._id, readAt: 0 });
      else await ctx.db.delete(read._id);
    } else {
      await ctx.db.patch(read._id, { threadId: into._id });
    }
  }
  if (from.messageCount > 0) {
    for (const read of intoReads) {
      if (fromUsers.has(read.userId)) continue;
      if (read.markedUnread) await ctx.db.patch(read._id, { readAt: 0 });
      else await ctx.db.delete(read._id);
    }
  }
}

/**
 * Settled once, as a merge begins: a thread's newest email, if it is client
 * mail still waiting on us, that ends up behind the other thread's newest
 * (ours, say) is new all the same, like mail delivered late, so the merged
 * thread doesn't read as answered. Only each side's newest counts: older client
 * mail on a thread was already answered or already new by that thread's own
 * state, and `from.lateInboundAt` is carried over when the merge finishes.
 */
async function markBuriedClientMail(ctx: MutationCtx, from: Doc<"emailThreads">, into: Doc<"emailThreads">) {
  const newestOf = (threadId: Id<"emailThreads">) =>
    ctx.db
      .query("emailMessages")
      .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", threadId))
      .order("desc")
      .first();
  const [fromNewest, intoNewest] = await Promise.all([newestOf(from._id), newestOf(into._id)]);
  if (!fromNewest || !intoNewest) return;
  const buried =
    fromNewest.receivedAt < intoNewest.receivedAt
      ? fromNewest
      : intoNewest.receivedAt < fromNewest.receivedAt
        ? intoNewest
        : null;
  if (!buried || buried.direction !== "inbound") return;
  const fromTeam = await teamMailCheck(ctx, (await loadThreadDocs(ctx, into)).invoice);
  if (fromTeam(buried)) return;
  await ctx.db.patch(into._id, { lateInboundAt: Math.max(into.lateInboundAt ?? 0, seenFrom(buried)) });
}

/**
 * Move one thread's rows into another, as many as `budget` allows, keeping both
 * threads' counts true after every batch; deletes `from` once it is empty and
 * schedules the rest otherwise.
 */
export async function moveThread(
  ctx: MutationCtx,
  from: Doc<"emailThreads">,
  into: Doc<"emailThreads">,
  budget: MoveBudget = newMoveBudget(),
): Promise<"merged" | "continuing"> {
  // Already emptying elsewhere: its own follow-up finishes that merge.
  if (from.mergingIntoId && from.mergingIntoId !== into._id) return "continuing";
  if (!from.mergingIntoId) {
    await mergeReadMarks(ctx, from, into);
    await markBuriedClientMail(ctx, from, into);
    await ctx.db.patch(from._id, { mergingIntoId: into._id });
  }

  // One row at a time, checking the budget before each read, so neither a thread of long emails
  // nor many threads after the budget ran out read past it. Each moved row leaves the index
  // range, so `first()` is always the next one. Once the budget is spent the rest is left to
  // the follow-up, which finds out what remains.
  const spent = () => budget.messages <= 0 || budget.bytes <= 0;
  const messages: Doc<"emailMessages">[] = [];
  while (!spent()) {
    const message = await ctx.db
      .query("emailMessages")
      .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", from._id))
      .first();
    if (!message) break;
    await ctx.db.patch(message._id, { threadId: into._id });
    messages.push(message);
    budget.messages -= 1;
    budget.bytes -= docBytes(message);
  }

  // Booking emails the same way, against what is left of the same budget, and only once
  // the messages are all across: a reply that moves first would take its headers from the
  // destination and miss the newest emails still on `from`.
  let notificationsMoved = 0;
  let notificationsLeft = false;
  while (!spent()) {
    if (notificationsMoved >= MOVE_BATCH) {
      notificationsLeft = true;
      break;
    }
    const notification = await ctx.db
      .query("emailNotifications")
      .withIndex("by_booking_threadId_and_status", (q) => q.eq("booking.threadId", from._id))
      .first();
    if (!notification?.booking) break;
    await ctx.db.patch(notification._id, {
      booking: { ...notification.booking, threadId: into._id },
    });
    notificationsMoved += 1;
    budget.bytes -= docBytes(notification);
  }
  const more = spent() || notificationsLeft;

  const target = (await ctx.db.get(into._id)) ?? into;
  const newestMoved = Math.max(0, ...messages.map((message) => message.receivedAt));
  const moved = messages.length;
  if (moved > 0) {
    const lastMessageAt =
      target.messageCount === 0 ? newestMoved : Math.max(target.lastMessageAt, newestMoved);
    await ctx.db.patch(into._id, { messageCount: target.messageCount + moved, lastMessageAt });
    await ctx.db.patch(from._id, { messageCount: Math.max(0, from.messageCount - moved) });
  }

  if (more) {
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
    ...(from.lateInboundAt !== undefined
      ? { lateInboundAt: Math.max(settled.lateInboundAt ?? 0, from.lateInboundAt) }
      : {}),
  });
  // Threads still emptying into `from` follow it on, so the rest of their mail lands
  // where their first batches went (their own follow-ups read the new destination).
  const followers = await ctx.db
    .query("emailThreads")
    .withIndex("by_mergingIntoId", (q) => q.eq("mergingIntoId", from._id))
    .take(FOLLOWER_LIMIT);
  for (const follower of followers) {
    if (follower._id !== into._id) await ctx.db.patch(follower._id, { mergingIntoId: into._id });
  }
  if (followers.length === FOLLOWER_LIMIT) {
    await ctx.scheduler.runAfter(0, internal.emailThreadMerge.continueMerge, {
      fromId: from._id,
      intoId: into._id,
    });
    return "continuing";
  }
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
 * Returns the booking's thread, or null when it has none yet. A booking with
 * more events than one look reaches (a long series) has the rest checked a
 * page at a time in scheduled follow-ups (`emailThreadMerge.discoverEventThreads`).
 */
export async function mergeBookingThreads(ctx: MutationCtx, ref: BookingRef) {
  const cache = bookingDocCache(ctx);
  const refs = await resolveBookingRefs(ctx, ref, cache);
  for (const source of await eventSourcesPastScan(ctx, refs)) {
    await ctx.scheduler.runAfter(0, internal.emailThreadMerge.discoverEventThreads, { ...source, cursor: null });
  }
  return await mergeFoundThreads(ctx, refs, cache);
}

/** The merge `findBookingThreads` alone reaches, for paths that run often (opening a thread). */
async function mergeFoundThreads(ctx: MutationCtx, refs: BookingRefs, cache: BookingDocCache) {
  const threads = await findBookingThreads(ctx, refs, cache);
  if (threads.length === 0) return null;
  return await getOrCreateThreadForRefs(ctx, refs, cache);
}

/** Where a booking's events are listed from: its quote's events, or its request's. */
export type EventSource = { invoiceId: Id<"invoices"> } | { requestId: Id<"eventRequests"> };

/** The booking's event lists longer than `findBookingThreads` looks through. */
async function eventSourcesPastScan(ctx: MutationCtx, refs: BookingRefs): Promise<EventSource[]> {
  const sources: EventSource[] = [];
  const { invoiceId, requestId } = refs;
  if (invoiceId) {
    const onQuote = await ctx.db
      .query("events")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
      .take(EVENT_SCAN_LIMIT + 1);
    if (onQuote.length > EVENT_SCAN_LIMIT) sources.push({ invoiceId });
  }
  if (requestId) {
    const fromRequest = await ctx.db
      .query("events")
      .withIndex("by_sourceEventRequestId", (q) => q.eq("sourceEventRequestId", requestId))
      .take(EVENT_SCAN_LIMIT + 1);
    if (fromRequest.length > EVENT_SCAN_LIMIT) sources.push({ requestId });
  }
  return sources;
}

/**
 * One page of a booking's events: their threads join the booking's. Returns
 * the cursor of the next page, or null once every event was looked at. The
 * threads found merge under one budget with the booking's own, so a page
 * never reads more than one merge does.
 */
export async function mergeEventThreadsPage(
  ctx: MutationCtx,
  source: EventSource,
  cursor: string | null,
): Promise<string | null> {
  const events =
    "invoiceId" in source
      ? ctx.db.query("events").withIndex("by_invoiceId", (q) => q.eq("invoiceId", source.invoiceId))
      : ctx.db
          .query("events")
          .withIndex("by_sourceEventRequestId", (q) => q.eq("sourceEventRequestId", source.requestId));
  const page = await events.paginate({ cursor, numItems: EVENT_SCAN_LIMIT });
  const found: Doc<"emailThreads">[] = [];
  for (const event of page.page) {
    const threads = await ctx.db
      .query("emailThreads")
      .withIndex("by_eventId", (q) => q.eq("eventId", event._id))
      .take(THREADS_PER_RECORD);
    found.push(...threads.filter((thread) => !thread.mergingIntoId));
  }
  if (found.length > 0) {
    const cache = bookingDocCache(ctx);
    const refs = await resolveBookingRefs(ctx, source, cache);
    const kept = await threadsOfBooking(ctx, found, refs, cache);
    if (kept.length > 0) await getOrCreateThreadForRefs(ctx, refs, cache, kept);
  }
  return page.isDone ? null : page.continueCursor;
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
  const cache = bookingDocCache(ctx);
  const primary = await mergeFoundThreads(ctx, await resolveBookingRefs(ctx, ref, cache), cache);
  const still = await ctx.db.get(threadId);
  // Still emptying into the booking's thread: that is where its messages now live.
  if (still?.mergingIntoId) return (await mergeDestination(ctx, still)) ?? primary ?? still;
  // Still here: it was the primary, or another booking's thread it couldn't join.
  return still ?? primary;
}
