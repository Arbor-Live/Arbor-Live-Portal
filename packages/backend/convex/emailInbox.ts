import { type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query, type QueryCtx } from "./_generated/server";
import { matchByAddress } from "./emailInbound";
import {
  getUserId,
  hasOperationsAccess,
  requireArborInternalContext,
  requireAuth,
  requireOperationsAccess,
} from "./lib/auth";
import {
  bookingAddressFor,
  extractEmailAddress,
  normalizePlainAddress,
} from "./lib/emailAddresses";
import {
  teamMailCheck,
  lateMarkFromMessages,
  lateMarkOnArrival,
  loadThreadDocs,
  seenFrom,
  type ThreadDocs,
} from "./lib/emailInboxState";
import { bookingsForSender } from "./lib/emailSenderMatch";
import { docBytes } from "./lib/docBytes";
import { mergeDestination, mergeThreadWithBooking } from "./lib/emailThreadMerge";

/** Where staff saw an email when they chose to move it: its thread, or null for Unmatched. */
const seenOnValue = v.optional(v.union(v.id("emailThreads"), v.null()));

/**
 * Refuse a move made on a stale view: someone else filed or moved the email
 * since this person saw it. Its thread merging on is not a move: the email is
 * still in the conversation they saw.
 */
async function requireStillWhereSeen(
  ctx: MutationCtx,
  message: Doc<"emailMessages">,
  seenOn: Id<"emailThreads"> | null | undefined,
) {
  if (seenOn === undefined) appError("EMAIL_FILE_RELOAD", "Reload the page to move this email.");
  const now = message.threadId ?? null;
  if (now === seenOn) return;
  if (seenOn && now) {
    // Still merging on: the email is in the conversation they saw. A thread already gone can't
    // say where its mail went, so that is refused too; the page shows where the email is now.
    const was = await ctx.db.get(seenOn);
    if (was && (await mergeDestination(ctx, was))?._id === now) return;
  }
  appError(
    "EMAIL_MOVED_MEANWHILE",
    "This email moved since you opened it (someone moved it, or its conversation merged). Check where it is now, then try again.",
  );
}
import { getOrCreateThreadForBooking } from "./lib/emailThreads";
import { appError } from "./lib/errors";

/**
 * The staff inbox: every booking conversation in one list, newest activity
 * first, with per-person read state. A booking's thread itself (messages,
 * reply box) is `emailThreads.getForRecord`, which the inbox reuses.
 */

/** Conversations the inbox looks at. Past this a booking is long settled; its page still has the thread. */
export const INBOX_SCAN_LIMIT = 100;
/** The sidebar badge only needs "N"; it checks the newest conversations. */
const BADGE_SCAN_LIMIT = 30;
/** Enough of the newest email to recognise it in a list row. */
const SNIPPET_CHARS = 160;
/** Unmatched emails listed; a pile past this is spam, not traffic. */
const UNMATCHED_LIMIT = 50;
/**
 * Roughly how much email one inbox read may load (as JSON). An email can carry
 * 100k characters of text, so a count alone could pass Convex's 16 MiB read
 * limit and take the whole inbox down; past this the list stops early.
 */
export const INBOX_READ_BYTES = 6_000_000;

/** The viewer's own follows read to decide "Mine". */
const FOLLOW_LIMIT = 500;
/** Events the viewer manages, read to count their quotes' conversations as "Mine". */
const MANAGED_EVENT_LIMIT = 500;

function snippetOf(text: string) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > SNIPPET_CHARS ? `${flat.slice(0, SNIPPET_CHARS - 1).trimEnd()}…` : flat;
}

async function latestMessage(ctx: QueryCtx, threadId: Id<"emailThreads">) {
  return await ctx.db
    .query("emailMessages")
    .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", threadId))
    .order("desc")
    .first();
}

/** When the viewer last opened the thread (null: never), and whether they then marked it unread. */
type ReadState = { readAt: number | null; markedUnread: boolean };

async function readStateFor(ctx: QueryCtx, userId: string, threadId: Id<"emailThreads">): Promise<ReadState> {
  const row = await ctx.db
    .query("emailThreadReads")
    .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", threadId))
    .unique();
  return { readAt: row?.readAt ?? null, markedUnread: row?.markedUnread === true };
}

/** Client mail stored late (dated before the newest email) that the viewer hasn't opened since. */
function lateUnread(thread: Doc<"emailThreads">, readAt: number | null) {
  return thread.lateInboundAt !== undefined && (readAt === null || readAt < thread.lateInboundAt);
}

/**
 * Unread for the viewer: they marked it so, or there is mail from outside
 * Arbor Live they haven't opened since it arrived (the newest email, or an
 * older one stored after they last looked).
 */
function isUnread(
  thread: Doc<"emailThreads">,
  latest: Doc<"emailMessages">,
  fromTeam: boolean,
  read: ReadState,
) {
  if (read.markedUnread || lateUnread(thread, read.readAt)) return true;
  return !fromTeam && (read.readAt === null || read.readAt < seenFrom(latest));
}

/**
 * The records the viewer follows, plus the quotes of the events they follow or
 * manage: a conversation keeps one event of its booking, and following or
 * running any other day of it still makes the conversation theirs.
 */
async function myFollowedIds(ctx: QueryCtx, userId: string) {
  const rows = await ctx.db
    .query("bookingFollows")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .take(FOLLOW_LIMIT);
  const ids = new Set<string>(
    rows.map((row) =>
      row.kind === "request" ? row.requestId : row.kind === "invoice" ? row.invoiceId : row.eventId,
    ),
  );
  const followedEvents = await Promise.all(
    rows.flatMap((row) => (row.kind === "event" ? [ctx.db.get(row.eventId)] : [])),
  );
  const managed = await ctx.db
    .query("events")
    .withIndex("by_eventManagerUserId", (q) => q.eq("eventManagerUserId", userId))
    .take(MANAGED_EVENT_LIMIT);
  for (const event of [...followedEvents, ...managed]) {
    if (event?.invoiceId) ids.add(event.invoiceId);
  }
  return ids;
}

function isMine(docs: ThreadDocs, thread: Doc<"emailThreads">, userId: string, followed: Set<string>) {
  if (
    docs.invoice?.managerUserId === userId ||
    docs.request?.assigneeUserId === userId ||
    docs.event?.eventManagerUserId === userId
  ) {
    return true;
  }
  return [thread.requestId, thread.invoiceId, thread.eventId, docs.request?._id, docs.invoice?._id].some(
    (id) => id !== undefined && followed.has(id),
  );
}

function bookingTitle(docs: ThreadDocs, thread: Doc<"emailThreads">) {
  return (
    docs.request?.eventName?.trim() ||
    docs.event?.title?.trim() ||
    docs.invoice?.clientGroupName?.trim() ||
    thread.subject?.replace(/^Arbor Live booking:\s*/i, "").trim() ||
    "Booking"
  );
}

function clientName(docs: ThreadDocs) {
  const fromRequest = docs.request
    ? `${docs.request.firstName} ${docs.request.lastName}`.trim()
    : "";
  return (
    fromRequest ||
    docs.invoice?.clientContactName?.trim() ||
    docs.invoice?.clientGroupName?.trim() ||
    undefined
  );
}

const recordValue = v.union(
  v.object({ requestId: v.id("eventRequests") }),
  v.object({ invoiceId: v.id("invoices") }),
  v.object({ eventId: v.id("events") }),
);

/**
 * The record the conversation opens on and its page: the request, else the
 * quote, else the event, whichever still exists. A thread whose booking was
 * deleted has none and leaves the inbox.
 */
function threadTarget(docs: ThreadDocs) {
  if (docs.request) {
    return {
      record: { requestId: docs.request._id },
      href: `/dashboard/ops-center/requests/${docs.request._id}`,
    };
  }
  if (docs.invoice) {
    return {
      record: { invoiceId: docs.invoice._id },
      href: `/dashboard/ops-center/invoices/${docs.invoice._id}`,
    };
  }
  if (docs.event) {
    return { record: { eventId: docs.event._id }, href: `/dashboard/events/${docs.event._id}` };
  }
  return null;
}

const threadSummaryValue = v.object({
  threadId: v.id("emailThreads"),
  record: recordValue,
  /** The booking page that owns the conversation. */
  href: v.string(),
  title: v.string(),
  /** The ALREQ / ALINV number staff recognise the booking by. */
  reference: v.optional(v.string()),
  clientName: v.optional(v.string()),
  managerName: v.optional(v.string()),
  eventStartAt: v.optional(v.number()),
  messageCount: v.number(),
  lastMessage: v.object({
    direction: v.union(v.literal("inbound"), v.literal("outbound")),
    fromName: v.optional(v.string()),
    fromEmail: v.string(),
    snippet: v.string(),
    receivedAt: v.number(),
    attachmentCount: v.number(),
  }),
  /** The newest email came from outside Arbor Live: the client (or someone on their side) is waiting. */
  needsReply: v.boolean(),
  unread: v.boolean(),
  /** The viewer manages, is assigned to, or follows the booking. */
  mine: v.boolean(),
});

/** One inbox row, or null for a thread with no booking or no messages left. */
async function summarizeThread(
  ctx: QueryCtx,
  thread: Doc<"emailThreads">,
  userId: string,
  followed: Set<string>,
  managers: Map<string, string | null> = new Map(),
  budget: { bytes: number } = { bytes: INBOX_READ_BYTES },
) {
  const [latest, docs, read] = await Promise.all([
    latestMessage(ctx, thread._id),
    loadThreadDocs(ctx, thread),
    readStateFor(ctx, userId, thread._id),
  ]);
  if (latest) budget.bytes -= docBytes(latest);
  const target = threadTarget(docs);
  if (!latest || !target) return null;
  const { record, href } = target;
  const fromTeam = (await teamMailCheck(ctx, docs.invoice, managers))(latest);
  return {
    threadId: thread._id,
    record,
    href,
    title: bookingTitle(docs, thread),
    reference: docs.request?.requestNumber ?? docs.invoice?.invoiceNumber,
    clientName: clientName(docs),
    managerName: docs.invoice?.managerName?.trim() || undefined,
    eventStartAt: docs.event?.startAt,
    messageCount: thread.messageCount,
    lastMessage: {
      direction: latest.direction,
      fromName: latest.fromName,
      fromEmail: latest.fromEmail,
      snippet: snippetOf(latest.bodyText),
      receivedAt: latest.receivedAt,
      attachmentCount: latest.attachments.length,
    },
    needsReply: !fromTeam,
    unread: isUnread(thread, latest, fromTeam, read),
    mine: isMine(docs, thread, userId, followed),
  };
}

/** The Inbox's own gate (Operations and admins, in Arbor Live's context), also for Unmatched mail. */
async function requireInboxViewer(ctx: QueryCtx) {
  const user = await requireAuth(ctx);
  await requireArborInternalContext(ctx);
  if (!(await hasOperationsAccess(ctx, user))) {
    appError("INBOX_FORBIDDEN", "The inbox is for the Operations team and admins.");
  }
  return getUserId(user);
}

/**
 * The inbox list. One pass over the newest conversations builds every row;
 * the page filters (Needs reply, Mine, All) and searches on the client, so
 * switching views is instant and the counts always agree with the rows.
 */
export const listThreads = query({
  args: {},
  returns: v.object({
    threads: v.array(threadSummaryValue),
    /** More conversations exist than the inbox shows. */
    truncated: v.boolean(),
  }),
  handler: async (ctx) => {
    const userId = await requireInboxViewer(ctx);
    const followed = await myFollowedIds(ctx, userId);
    const managers = new Map<string, string | null>();

    const recent = await ctx.db
      .query("emailThreads")
      .withIndex("by_lastMessageAt")
      .order("desc")
      .take(INBOX_SCAN_LIMIT + 1);
    const truncated = recent.length > INBOX_SCAN_LIMIT;

    // A thread still emptying into another is shown as the one it merges into. One at a time,
    // so the read stops once the newest emails reach the budget.
    const budget = { bytes: INBOX_READ_BYTES };
    const rows: NonNullable<Awaited<ReturnType<typeof summarizeThread>>>[] = [];
    let stopped = false;
    for (const thread of recent.slice(0, INBOX_SCAN_LIMIT)) {
      if (thread.mergingIntoId) continue;
      if (budget.bytes <= 0) {
        stopped = true;
        break;
      }
      const row = await summarizeThread(ctx, thread, userId, followed, managers, budget);
      if (row) rows.push(row);
    }
    return { threads: rows, truncated: truncated || stopped };
  },
});

/** One conversation's row, for a deep link to a thread the list doesn't reach. */
export const getThreadSummary = query({
  // A string, not an id: it comes from the URL, and a mangled link should find nothing, not throw.
  args: { threadId: v.string() },
  returns: v.union(threadSummaryValue, v.null()),
  handler: async (ctx, args) => {
    const userId = await requireInboxViewer(ctx);
    const threadId = ctx.db.normalizeId("emailThreads", args.threadId);
    const found = threadId ? await ctx.db.get(threadId) : null;
    // Mid-merge: the row is the thread it merges into, which the inbox then follows.
    const target = found?.mergingIntoId ? await mergeDestination(ctx, found) : null;
    const thread = target ?? found;
    if (!thread) return null;
    return await summarizeThread(ctx, thread, userId, await myFollowedIds(ctx, userId));
  },
});

/**
 * Unread conversations waiting on staff, for the sidebar badge. Never throws:
 * badges are decoration (see `navBadges.getNavBadges`).
 */
export async function countUnreadInboxThreads(ctx: QueryCtx, userId: string) {
  const managers = new Map<string, string | null>();
  const recent = await ctx.db
    .query("emailThreads")
    .withIndex("by_lastMessageAt")
    .order("desc")
    .take(BADGE_SCAN_LIMIT);
  // One at a time, stopping once the newest emails read reach the budget.
  const budget = { bytes: INBOX_READ_BYTES };
  let count = 0;
  for (const thread of recent) {
    if (budget.bytes <= 0) break;
    if (await isThreadUnread(ctx, thread, userId, managers, budget)) count += 1;
  }
  return count;
}

/** One badge thread: unread for the viewer, counting its newest email against `budget`. */
async function isThreadUnread(
  ctx: QueryCtx,
  thread: Doc<"emailThreads">,
  userId: string,
  managers: Map<string, string | null>,
  budget: { bytes: number },
) {
  // Counted as the thread it merges into.
  if (thread.mergingIntoId) return false;
  const [latest, read] = await Promise.all([
    latestMessage(ctx, thread._id),
    readStateFor(ctx, userId, thread._id),
  ]);
  if (!latest) return false;
  budget.bytes -= docBytes(latest);
  if (latest.direction === "outbound" && !read.markedUnread && !lateUnread(thread, read.readAt)) {
    return false;
  }
  // The booking's records only matter for inbound mail: a deleted booking, or the manager writing.
  const docs = await loadThreadDocs(ctx, thread);
  if (!threadTarget(docs)) return false;
  return isUnread(thread, latest, (await teamMailCheck(ctx, docs.invoice, managers))(latest), read);
}

/**
 * The viewer opened the conversation. A thread its booking hasn't merged yet
 * merges first, and the thread the messages now live on is marked and
 * returned, so the inbox can follow it. Idempotent, and skips the write when
 * nothing new arrived since the last open, so the booking page can call it on
 * every render of the thread. While another thread is still emptying into this
 * one nothing is marked: its rows keep their own times, so a mark set now
 * would cover mail the viewer hasn't been shown. The page marks it again as
 * each batch lands.
 */
export const markRead = mutation({
  args: { threadId: v.id("emailThreads") },
  returns: v.union(v.object({ threadId: v.id("emailThreads") }), v.null()),
  handler: async (ctx, args) => {
    const userId = getUserId(await requireOperationsAccess(ctx));
    const thread = await mergeThreadWithBooking(ctx, args.threadId);
    if (!thread) return null;
    if (await isMergingInto(ctx, thread._id)) return { threadId: thread._id };
    const existing = await ctx.db
      .query("emailThreadReads")
      .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", thread._id))
      .unique();
    const latest = await latestMessage(ctx, thread._id);
    const seen = Math.max(latest ? seenFrom(latest) : 0, thread.lastMessageAt, thread.lateInboundAt ?? 0);
    if (existing && !existing.markedUnread && existing.readAt >= seen) return { threadId: thread._id };
    const readAt = Math.max(Date.now(), seen);
    if (existing) await ctx.db.patch(existing._id, { readAt, markedUnread: undefined });
    else await ctx.db.insert("emailThreadReads", { userId, threadId: thread._id, readAt });
    return { threadId: thread._id };
  },
});

/** Some thread is still emptying into this one (`lib/emailThreadMerge.ts`). */
async function isMergingInto(ctx: QueryCtx, threadId: Id<"emailThreads">) {
  const source = await ctx.db
    .query("emailThreads")
    .withIndex("by_mergingIntoId", (q) => q.eq("mergingIntoId", threadId))
    .first();
  return source !== null;
}

/**
 * Put the conversation back as unread for the viewer, to come back to it,
 * whoever wrote last: one waiting on the client stays unread too.
 */
export const markUnread = mutation({
  args: { threadId: v.id("emailThreads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = getUserId(await requireOperationsAccess(ctx));
    // A thread still emptying into another gets deleted when done: the mark goes where its mail goes.
    // One already gone can't say where that is: refuse, so staff mark the conversation they see now.
    const thread = await ctx.db.get(args.threadId);
    if (!thread) appError("EMAIL_THREAD_MOVED", "This conversation has moved. Open it again to mark it unread.");
    const threadId = ((await mergeDestination(ctx, thread)) ?? thread)._id;
    const existing = await ctx.db
      .query("emailThreadReads")
      .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", threadId))
      .unique();
    if (existing) await ctx.db.patch(existing._id, { markedUnread: true });
    else await ctx.db.insert("emailThreadReads", { userId, threadId, readAt: 0, markedUnread: true });
    return null;
  },
});

const suggestionValue = v.object({
  /** What `fileEmail` takes: the request's ALREQ number. */
  reference: v.string(),
  /** The event's name, else the client's. */
  label: v.string(),
  /** When it is, as the client wrote it. */
  detail: v.string(),
  /** Upcoming, just finished, or still being worked on. */
  live: v.boolean(),
});

const unmatchedValue = v.object({
  _id: v.id("emailMessages"),
  fromEmail: v.string(),
  fromName: v.optional(v.string()),
  to: v.array(v.string()),
  cc: v.array(v.string()),
  subject: v.string(),
  bodyText: v.string(),
  attachmentCount: v.number(),
  receivedAt: v.number(),
  /** The sender's own bookings, live ones first, for one-click filing. */
  suggestions: v.array(suggestionValue),
});

/** Bookings offered per unmatched email. */
const SUGGESTION_LIMIT = 3;
/** Records read per sender for suggestions: enough to find their current bookings. */
const SUGGESTION_SCAN_LIMIT = 5;
/** Distinct senders given suggestions per list; the rest are filed by number. */
const SUGGESTION_SENDER_LIMIT = 20;

/**
 * Mail to the inbound domain that named no booking, replied to none, and came
 * from no client with exactly one live booking. Staff file each on its booking
 * (the sender's bookings are offered) or dismiss it.
 */
export const listUnmatched = query({
  // The time comes from the client (bucketed) so "coming up" stays fresh and the result caches.
  args: { now: v.number() },
  returns: v.array(unmatchedValue),
  handler: async (ctx, args) => {
    await requireInboxViewer(ctx);
    // Dismissed mail is out of the index range, so a pile of junk never buries a real email.
    // Read one at a time, up to the count or the byte budget, whichever comes first.
    const rows: Doc<"emailMessages">[] = [];
    let bytes = 0;
    for await (const row of ctx.db
      .query("emailMessages")
      .withIndex("by_threadId_and_dismissedAt_and_receivedAt", (q) =>
        q.eq("threadId", undefined).eq("dismissedAt", undefined),
      )
      .order("desc")) {
      rows.push(row);
      bytes += docBytes(row);
      if (rows.length >= UNMATCHED_LIMIT || bytes >= INBOX_READ_BYTES) break;
    }
    const now = args.now;
    const bySender = new Map<string, Infer<typeof suggestionValue>[]>();
    const result: Infer<typeof unmatchedValue>[] = [];
    for (const row of rows) {
      if (row.direction !== "inbound" || row.dismissedAt !== undefined) continue;
      const sender = row.fromEmail.trim().toLowerCase();
      let suggestions = bySender.get(sender);
      if (!suggestions) {
        suggestions =
          bySender.size < SUGGESTION_SENDER_LIMIT
            ? (await bookingsForSender(ctx, row.fromEmail, now, SUGGESTION_SCAN_LIMIT))
                .slice(0, SUGGESTION_LIMIT)
                .map(({ reference, label, detail, live }) => ({ reference, label, detail, live }))
            : [];
        bySender.set(sender, suggestions);
      }
      result.push({
        _id: row._id,
        fromEmail: row.fromEmail,
        fromName: row.fromName,
        to: row.to,
        cc: row.cc,
        subject: row.subject,
        bodyText: row.bodyText,
        attachmentCount: row.attachments.length,
        receivedAt: row.receivedAt,
        suggestions,
      });
    }
    return result;
  },
});

/** `ALREQ-…`, `ALINV-…`, or a pasted booking address → the address the inbound matcher reads. */
function referenceToAddress(raw: string) {
  const trimmed = raw.trim();
  const email = extractEmailAddress(trimmed);
  if (email && normalizePlainAddress(email)) return email;
  const number = trimmed.toUpperCase();
  if (number.startsWith("ALREQ-")) return bookingAddressFor({ kind: "request", requestNumber: number });
  if (number.startsWith("ALINV-")) return bookingAddressFor({ kind: "invoice", invoiceNumber: number });
  return null;
}

/**
 * Take a message off its thread, keeping the thread's count, latest time and
 * late-mail mark true: the mark is worked out again from the mail left, so
 * the thread isn't unread for an email that is no longer on it.
 */
async function detachFromThread(ctx: MutationCtx, message: Doc<"emailMessages">) {
  if (!message.threadId) return;
  const thread = await ctx.db.get(message.threadId);
  await ctx.db.patch(message._id, { threadId: undefined });
  if (!thread) return;
  const latest = await ctx.db
    .query("emailMessages")
    .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", thread._id))
    .order("desc")
    .first();
  await ctx.db.patch(thread._id, {
    messageCount: Math.max(0, thread.messageCount - 1),
    lastMessageAt: latest?.receivedAt ?? thread.lastMessageAt,
    ...(thread.lateInboundAt !== undefined ? { lateInboundAt: await lateMarkFromMessages(ctx, thread) } : {}),
  });
}

/**
 * Events that still have a file copied from this email. Moving the email leaves
 * those copies where staff put them, so the person moving it is told which.
 * Goes event by event, however many files each has.
 */
async function eventsWithItsFiles(ctx: QueryCtx, messageId: Id<"emailMessages">) {
  const titles: string[] = [];
  let after: Id<"events"> | null = null;
  while (true) {
    const last: Id<"events"> | null = after;
    const copy: Doc<"eventArtifacts"> | null = await ctx.db
      .query("eventArtifacts")
      .withIndex("by_sourceEmailMessage_and_eventId_and_index", (q) => {
        const ofMessage = q.eq("sourceEmailAttachment.messageId", messageId);
        return last ? ofMessage.gt("eventId", last) : ofMessage;
      })
      .first();
    if (!copy) return titles;
    after = copy.eventId;
    const active =
      copy.active ||
      (await ctx.db
        .query("eventArtifacts")
        .withIndex("by_sourceEmailMessage_and_eventId_and_index", (q) =>
          q.eq("sourceEmailAttachment.messageId", messageId).eq("eventId", copy.eventId),
        )
        .filter((q) => q.eq(q.field("active"), true))
        .first()) !== null;
    const event = active ? await ctx.db.get(copy.eventId) : null;
    if (event) titles.push(event.title);
  }
}

/**
 * File a received email on a booking, as if it had been addressed there: an
 * unmatched one, or one that landed on the wrong booking (moved). The booking
 * is named the way staff know it: its ALREQ / ALINV number, or its booking
 * address.
 */
export const fileEmail = mutation({
  args: { messageId: v.id("emailMessages"), reference: v.string(), fromThreadId: seenOnValue },
  returns: v.object({
    threadId: v.id("emailThreads"),
    /** Titles of events that still have a file copied from it. */
    filesStillOn: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const found = await ctx.db.get(args.messageId);
    // Unmatched mail is the Inbox's; mail already on a booking is also moved from its page,
    // which (like the Inbox) is read only in Arbor Live's context.
    if (found && !found.threadId) await requireInboxViewer(ctx);
    else await requireOperationsAccess(ctx);
    if (!found || found.direction !== "inbound") appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    if (found.changeRequestedAt) {
      appError("EMAIL_MOVE_CHANGE_REQUEST", "This email became a change request; it stays on its booking.");
    }
    if (found.threadId) requireFiledForBooking(found);
    await requireStillWhereSeen(ctx, found, args.fromThreadId);

    const address = referenceToAddress(args.reference);
    const ref = address ? await matchByAddress(ctx, [address]) : null;
    if (!ref) {
      appError(
        "EMAIL_FILE_NO_BOOKING",
        `No booking matches "${args.reference.trim()}". Use its ALREQ- or ALINV- number.`,
      );
    }

    const thread = await getOrCreateThreadForBooking(ctx, ref);
    // Finding the thread can merge the email's own thread into it: read it again.
    const message = (await ctx.db.get(found._id)) ?? found;
    if (message.threadId === thread._id) appError("EMAIL_ALREADY_FILED", "This email is already on that booking.");
    await detachFromThread(ctx, message);
    const now = Date.now();
    await ctx.db.patch(message._id, {
      threadId: thread._id,
      matchedBy: "manual",
      dismissedAt: undefined,
      filedAt: now,
    });
    const target = (await ctx.db.get(thread._id)) ?? thread;
    // Filed under a newer email, it is new mail there all the same, like a late delivery.
    const lateInboundAt = await lateMarkOnArrival(ctx, target, message, now);
    await ctx.db.patch(thread._id, {
      lastMessageAt:
        target.messageCount === 0 ? message.receivedAt : Math.max(target.lastMessageAt, message.receivedAt),
      messageCount: target.messageCount + 1,
      ...(lateInboundAt !== undefined ? { lateInboundAt } : {}),
    });
    return { threadId: thread._id, filesStillOn: await eventsWithItsFiles(ctx, message._id) };
  },
});

/**
 * Staff say a sender-matched email is on the right booking. Until then the match
 * is a guess, and the email stays out of AI summaries (`bookingSummary`).
 */
export const confirmBooking = mutation({
  args: { messageId: v.id("emailMessages"), fromThreadId: seenOnValue },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.direction !== "inbound" || !message.threadId) {
      appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    }
    await requireStillWhereSeen(ctx, message, args.fromThreadId);
    // Someone else confirmed it first, or it named its booking: nothing to settle.
    if (message.matchedBy === "sender") await ctx.db.patch(message._id, { matchedBy: "manual" });
    return null;
  },
});

/**
 * Only mail filed for a booking (by its sender, or by staff) moves off it, as the
 * card offers: mail that named its booking (its address, or a reply's headers) is
 * where the client sent it.
 */
function requireFiledForBooking(message: Doc<"emailMessages">) {
  if (message.matchedBy !== "sender" && message.matchedBy !== "manual") {
    appError("EMAIL_MOVE_NAMED_BOOKING", "This email was sent to its booking, so it stays there.");
  }
}

/** Take a received email off its booking and back to Unmatched, for one that isn't about it. */
export const unfileEmail = mutation({
  args: { messageId: v.id("emailMessages"), fromThreadId: seenOnValue },
  returns: v.object({ filesStillOn: v.array(v.string()) }),
  handler: async (ctx, args) => {
    // Like the booking page it is used from: Arbor Live's context only.
    await requireOperationsAccess(ctx);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.direction !== "inbound" || !message.threadId) {
      appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    }
    if (message.changeRequestedAt) {
      appError("EMAIL_UNFILE_CHANGE_REQUEST", "This email became a change request; it stays on its booking.");
    }
    requireFiledForBooking(message);
    await requireStillWhereSeen(ctx, message, args.fromThreadId);
    await detachFromThread(ctx, message);
    await ctx.db.patch(message._id, { matchedBy: undefined });
    return { filesStillOn: await eventsWithItsFiles(ctx, message._id) };
  },
});

/** Set an unmatched email aside (spam, a newsletter). It stays stored; the inbox stops listing it. */
export const dismissUnmatched = mutation({
  args: { messageId: v.id("emailMessages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireInboxViewer(ctx);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.threadId) appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    await ctx.db.patch(message._id, { dismissedAt: Date.now() });
    return null;
  },
});
