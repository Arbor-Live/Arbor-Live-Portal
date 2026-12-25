import { type Infer, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { type MutationCtx, mutation, query, type QueryCtx } from "./_generated/server";
import { BOOKING_CC_EMAIL } from "./email/constants";
import { matchByAddress } from "./emailInbound";
import {
  getUserId,
  hasOperationsAccess,
  requireAdminOrOperations,
  requireArborInternalContext,
  requireAuth,
} from "./lib/auth";
import { bookingsAddress } from "./lib/bookingEmail";
import {
  bookingAddressFor,
  extractEmailAddress,
  inboundEmailDomain,
  normalizePlainAddress,
} from "./lib/emailAddresses";
import { bookingsForSender } from "./lib/emailSenderMatch";
import { mergeThreadWithBooking } from "./lib/emailThreadMerge";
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
/** The viewer's own follows read to decide "Mine". */
const FOLLOW_LIMIT = 500;
/** Events the viewer manages, read to count their quotes' conversations as "Mine". */
const MANAGED_EVENT_LIMIT = 500;

type ThreadDocs = {
  request: Doc<"eventRequests"> | null;
  invoice: Doc<"invoices"> | null;
  event: Doc<"events"> | null;
};

async function loadThreadDocs(ctx: QueryCtx, thread: Doc<"emailThreads">): Promise<ThreadDocs> {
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
function isFromTeam(message: Doc<"emailMessages">, invoice: Doc<"invoices"> | null) {
  if (message.direction === "outbound") return true;
  const from = message.fromEmail.trim().toLowerCase();
  if (from === BOOKING_CC_EMAIL.trim().toLowerCase() || from === bookingsAddress()) return true;
  if (invoice?.managerEmail && from === invoice.managerEmail.trim().toLowerCase()) return true;
  return from.endsWith(`@${inboundEmailDomain()}`);
}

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

async function readAtFor(ctx: QueryCtx, userId: string, threadId: Id<"emailThreads">) {
  const row = await ctx.db
    .query("emailThreadReads")
    .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", threadId))
    .unique();
  return row?.readAt ?? null;
}

/**
 * When the viewer could first have seen `message`: its send time, or when it was
 * stored if that was later (inbound mail fetched on a retry keeps the time the
 * client sent it, which can be before someone last opened the conversation).
 */
function seenFrom(message: Doc<"emailMessages">) {
  return Math.max(message.receivedAt, message._creationTime);
}

/** Client mail stored late (dated before the newest email) that the viewer hasn't opened since. */
function lateUnread(thread: Doc<"emailThreads">, readAt: number | null) {
  return thread.lateInboundAt !== undefined && (readAt === null || readAt < thread.lateInboundAt);
}

/**
 * New mail from outside Arbor Live the viewer hasn't opened since it arrived:
 * the newest email, or an older one stored after they last looked.
 */
function isUnread(
  thread: Doc<"emailThreads">,
  latest: Doc<"emailMessages">,
  fromTeam: boolean,
  readAt: number | null,
) {
  if (lateUnread(thread, readAt)) return true;
  return !fromTeam && (readAt === null || readAt < seenFrom(latest));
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
) {
  const [latest, docs, readAt] = await Promise.all([
    latestMessage(ctx, thread._id),
    loadThreadDocs(ctx, thread),
    readAtFor(ctx, userId, thread._id),
  ]);
  const target = threadTarget(docs);
  if (!latest || !target) return null;
  const { record, href } = target;
  const fromTeam = isFromTeam(latest, docs.invoice);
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
    unread: isUnread(thread, latest, fromTeam, readAt),
    mine: isMine(docs, thread, userId, followed),
  };
}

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

    const recent = await ctx.db
      .query("emailThreads")
      .withIndex("by_lastMessageAt")
      .order("desc")
      .take(INBOX_SCAN_LIMIT + 1);
    const truncated = recent.length > INBOX_SCAN_LIMIT;

    // A thread still emptying into another is shown as the one it merges into.
    const rows = await Promise.all(
      recent
        .slice(0, INBOX_SCAN_LIMIT)
        .filter((thread) => !thread.mergingIntoId)
        .map((thread) => summarizeThread(ctx, thread, userId, followed)),
    );
    return { threads: rows.filter((row) => row !== null), truncated };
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
    const target = found?.mergingIntoId ? await ctx.db.get(found.mergingIntoId) : null;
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
  const recent = await ctx.db
    .query("emailThreads")
    .withIndex("by_lastMessageAt")
    .order("desc")
    .take(BADGE_SCAN_LIMIT);
  const flags = await Promise.all(
    recent.map(async (thread) => {
      // Counted as the thread it merges into.
      if (thread.mergingIntoId) return false;
      const [latest, readAt] = await Promise.all([
        latestMessage(ctx, thread._id),
        readAtFor(ctx, userId, thread._id),
      ]);
      if (!latest) return false;
      if (latest.direction === "outbound" && !lateUnread(thread, readAt)) return false;
      // The booking's records only matter for inbound mail: a deleted booking, or the manager writing.
      const docs = await loadThreadDocs(ctx, thread);
      if (!threadTarget(docs)) return false;
      return isUnread(thread, latest, isFromTeam(latest, docs.invoice), readAt);
    }),
  );
  return flags.filter(Boolean).length;
}

/**
 * The viewer opened the conversation. A thread its booking hasn't merged yet
 * merges first, and the thread the messages now live on is marked and
 * returned, so the inbox can follow it. Idempotent, and skips the write when
 * nothing new arrived since the last open, so the booking page can call it on
 * every render of the thread.
 */
export const markRead = mutation({
  args: { threadId: v.id("emailThreads") },
  returns: v.union(v.object({ threadId: v.id("emailThreads") }), v.null()),
  handler: async (ctx, args) => {
    const userId = getUserId(await requireAdminOrOperations(ctx));
    const thread = await mergeThreadWithBooking(ctx, args.threadId);
    if (!thread) return null;
    const existing = await ctx.db
      .query("emailThreadReads")
      .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", thread._id))
      .unique();
    const latest = await latestMessage(ctx, thread._id);
    const seen = Math.max(latest ? seenFrom(latest) : 0, thread.lastMessageAt, thread.lateInboundAt ?? 0);
    if (existing && existing.readAt >= seen) return { threadId: thread._id };
    const readAt = Math.max(Date.now(), seen);
    if (existing) await ctx.db.patch(existing._id, { readAt });
    else await ctx.db.insert("emailThreadReads", { userId, threadId: thread._id, readAt });
    return { threadId: thread._id };
  },
});

/** Put the conversation back as unread for the viewer, to come back to it. */
export const markUnread = mutation({
  args: { threadId: v.id("emailThreads") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const userId = getUserId(await requireAdminOrOperations(ctx));
    const existing = await ctx.db
      .query("emailThreadReads")
      .withIndex("by_userId_and_threadId", (q) => q.eq("userId", userId).eq("threadId", args.threadId))
      .unique();
    if (existing) await ctx.db.delete(existing._id);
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
    await requireAdminOrOperations(ctx);
    // Dismissed mail is out of the index range, so a pile of junk never buries a real email.
    const rows = await ctx.db
      .query("emailMessages")
      .withIndex("by_threadId_and_dismissedAt_and_receivedAt", (q) =>
        q.eq("threadId", undefined).eq("dismissedAt", undefined),
      )
      .order("desc")
      .take(UNMATCHED_LIMIT);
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

/** Take a message off its thread, keeping the thread's count and latest time true. */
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
  });
}

/**
 * File a received email on a booking, as if it had been addressed there: an
 * unmatched one, or one that landed on the wrong booking (moved). The booking
 * is named the way staff know it: its ALREQ / ALINV number, or its booking
 * address.
 */
export const fileEmail = mutation({
  args: { messageId: v.id("emailMessages"), reference: v.string() },
  returns: v.object({ threadId: v.id("emailThreads") }),
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    const found = await ctx.db.get(args.messageId);
    if (!found || found.direction !== "inbound") appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    if (found.changeRequestedAt) {
      appError("EMAIL_MOVE_CHANGE_REQUEST", "This email became a change request; it stays on its booking.");
    }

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
    await ctx.db.patch(message._id, { threadId: thread._id, matchedBy: "manual", dismissedAt: undefined });
    const target = (await ctx.db.get(thread._id)) ?? thread;
    await ctx.db.patch(thread._id, {
      lastMessageAt:
        target.messageCount === 0 ? message.receivedAt : Math.max(target.lastMessageAt, message.receivedAt),
      messageCount: target.messageCount + 1,
    });
    return { threadId: thread._id };
  },
});

/** Take a received email off its booking and back to Unmatched, for one that isn't about it. */
export const unfileEmail = mutation({
  args: { messageId: v.id("emailMessages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.direction !== "inbound" || !message.threadId) {
      appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    }
    if (message.changeRequestedAt) {
      appError("EMAIL_UNFILE_CHANGE_REQUEST", "This email became a change request; it stays on its booking.");
    }
    await detachFromThread(ctx, message);
    await ctx.db.patch(message._id, { matchedBy: undefined });
    return null;
  },
});

/** Set an unmatched email aside (spam, a newsletter). It stays stored; the inbox stops listing it. */
export const dismissUnmatched = mutation({
  args: { messageId: v.id("emailMessages") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    const message = await ctx.db.get(args.messageId);
    if (!message || message.threadId) appError("EMAIL_MESSAGE_NOT_FOUND", "Email not found.");
    await ctx.db.patch(message._id, { dismissedAt: Date.now() });
    return null;
  },
});
