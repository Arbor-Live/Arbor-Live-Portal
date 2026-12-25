import { type ObjectType, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, type MutationCtx, query, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import {
  getUserId,
  hasOperationsAccess,
  requireArborInternalContext,
  requireAuth,
  requireOperationsAccess,
} from "./lib/auth";
import { appError } from "./lib/errors";
import { asManagerUserIdValidator, previewBookingEmail, resolveSenderName, sendAsValidator } from "./lib/bookingEmail";
import { editorQuoteValue, withEditor } from "./lib/emailSource";
import { bookingAddressFor, normalizePlainAddress } from "./lib/emailAddresses";
import { requestInvoiceQuoteChanges } from "./lib/publicQuoteView";
import { resolvePortalTokenForInvoice } from "./lib/paymentProof";
import { isRequestPublicTokenExpired } from "./lib/requestToken";
import {
  attachableQuote,
  bookingRecordArgs,
  bookingRefFromArgs,
  bookingScope,
  changeRequestBlocker,
  clientReplyAddress,
  findThreadForBooking,
  loadBookingParties,
  MAX_CHANGE_NOTE_CHARS,
  resolveBookingRefs,
  threadBookingRef,
  truncateOnWord,
} from "./lib/emailThreads";
import { publicQuoteUrl, requestTrackingUrl } from "./email/constants";
import { enqueueEmail } from "./email/enqueue";
import { type QuoteAttachmentPayload, quoteAttachmentFilename } from "./email/quoteAttachment";
import { attachmentSourceKey } from "./lib/emailAttachments";
import { MAX_ATTACHMENTS } from "./lib/inboundEmail";
import { bookingDirectory, recipientValue, threadPeople } from "./lib/emailParticipants";

/** Newest messages shown on a booking. A thread past this is a long negotiation, not normal traffic. */
const MESSAGE_LIMIT = 100;

/** A reply is a few paragraphs; the cap stops a paste of a whole document. */
export const MAX_REPLY_CHARS = 10_000;
/** A manager copies a colleague or two; ten is a mailing list. */
export const MAX_REPLY_CC = 10;
const MAX_CLIENT_REQUEST_ID_CHARS = 100;

/** Failed replies shown on a thread; staff retry or resend them, so a pile of them is not normal. */
const FAILED_REPLY_LIMIT = 20;
/** Enough of a failed reply to recognise it; the full text is in the queued payload. */
const FAILED_REPLY_PREVIEW_CHARS = 500;
/** Replies on their way out; a send takes seconds, so more than a few means the queue is stuck. */
const PENDING_REPLY_LIMIT = 10;

function replySenderName(payload: unknown) {
  const name = (payload as { senderName?: unknown } | null)?.senderName;
  return typeof name === "string" && name.trim() ? name.trim() : undefined;
}

function replyBody(payload: unknown) {
  const body = (payload as { body?: unknown } | null)?.body;
  return typeof body === "string" ? body : "";
}

const messageValue = v.object({
  _id: v.id("emailMessages"),
  /** The conversation it is on, which a move names as where staff saw it. */
  threadId: v.id("emailThreads"),
  direction: v.union(v.literal("inbound"), v.literal("outbound")),
  fromEmail: v.string(),
  fromName: v.optional(v.string()),
  /** Who the email was addressed to and copied, as its sender wrote it (inbound) or we sent it. */
  to: v.array(recipientValue),
  cc: v.array(recipientValue),
  subject: v.string(),
  bodyText: v.string(),
  attachments: v.array(v.object({ filename: v.string(), inEventFiles: v.boolean() })),
  matchedBy: v.optional(
    v.union(v.literal("address"), v.literal("header"), v.literal("manual"), v.literal("sender")),
  ),
  /** Sent by the booking's client (request or invoice contact) rather than by staff or a third party. */
  fromClient: v.boolean(),
  receivedAt: v.number(),
  changeRequestedAt: v.optional(v.number()),
  /** Staff may turn this message into the quote change request (server-checked again on click). */
  canMakeChangeRequest: v.boolean(),
  /** The quote that change request would change, sent back with it so a moved email changes no other quote. */
  changeRequestQuoteId: v.optional(v.id("invoices")),
});

/** Whether staff may turn `message` into the quote change request, and which quote it would change. */
function changeRequestFields(
  canReply: boolean,
  message: Doc<"emailMessages">,
  invoice: Doc<"invoices"> | null,
  clientEmails: ReadonlySet<string>,
): { canMakeChangeRequest: boolean; changeRequestQuoteId?: Id<"invoices"> } {
  const can = canReply && invoice !== null && changeRequestBlocker({ message, invoice, clientEmails }) === null;
  return can ? { canMakeChangeRequest: true, changeRequestQuoteId: invoice._id } : { canMakeChangeRequest: false };
}

const failedReplyValue = v.object({
  _id: v.id("emailNotifications"),
  to: recipientValue,
  cc: v.array(recipientValue),
  /** Start of what staff wrote. */
  bodyPreview: v.string(),
  error: v.string(),
  createdAt: v.number(),
});

const pendingReplyValue = v.object({
  _id: v.id("emailNotifications"),
  to: recipientValue,
  cc: v.array(recipientValue),
  senderName: v.optional(v.string()),
  body: v.string(),
  createdAt: v.number(),
});

/** The link a reply carries so the client can open their booking, or null when none is live. */
async function replyPortalLink(
  ctx: QueryCtx | MutationCtx,
  request: Doc<"eventRequests"> | null,
  invoice: Doc<"invoices"> | null,
) {
  const tracker = (token: string) => ({
    url: requestTrackingUrl(token),
    label: "Open your request tracker",
  });
  const portal = invoice ? await resolvePortalTokenForInvoice(ctx, invoice) : null;
  if (portal?.portal === "request") return tracker(portal.token);
  // A void or expired quote link opens a dead page, so it is never sent.
  const quoteDead =
    invoice?.status === "void" ||
    (invoice?.publicApprovalTokenExpiresAt !== undefined &&
      invoice.publicApprovalTokenExpiresAt < Date.now());
  if (portal && !quoteDead) {
    return { url: publicQuoteUrl(portal.token), label: "Open your quote" };
  }
  if (request?.publicToken && !isRequestPublicTokenExpired(request)) {
    return tracker(request.publicToken);
  }
  return null;
}

/**
 * The booking conversation for a request, invoice or event page. A request, its
 * invoice and its event all resolve to the same thread. Read-only: the thread is
 * created by the first email on the booking, inbound or outbound, never by
 * looking at the page.
 */
export const getForRecord = query({
  args: bookingRecordArgs,
  returns: v.object({
    address: v.union(v.string(), v.null()),
    /** Where a reply goes: the request's contact, else the invoice's. */
    clientEmail: v.union(v.string(), v.null()),
    /** `clientEmail` with its name and role, for the reply's To line. */
    client: v.union(recipientValue, v.null()),
    /** Copied on every reply whatever staff type (shared inbox, the quote's manager). */
    standingCc: v.array(recipientValue),
    /** Others who have been on the thread, newest first, offered as CCs for a reply. */
    threadPeople: v.array(recipientValue),
    /** Which booking a reply here is for (`bookingScope`): keys its draft, and `sendReply` checks it. */
    draftScope: v.string(),
    /** The booking has a quote (not void) that a reply can attach as a PDF. */
    canAttachQuote: v.boolean(),
    /** Who a reply can be sent as besides the sender; null until the booking has a quote. */
    manager: v.union(v.object({ userId: v.string(), name: v.string() }), v.null()),
    /** The viewer may email the client and make change requests (admins and Operations). */
    canReply: v.boolean(),
    thread: v.union(
      v.object({
        id: v.id("emailThreads"),
        messageCount: v.number(),
        /** Another thread is still emptying into this one; opening it marks it read once it's done. */
        merging: v.boolean(),
      }),
      v.null(),
    ),
    messages: v.array(messageValue),
    /** Replies that never went out, oldest first. */
    failedReplies: v.array(failedReplyValue),
    /** Replies queued and not sent yet, oldest first; each becomes a message once it goes out. */
    pendingReplies: v.array(pendingReplyValue),
  }),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const canReply = await hasOperationsAccess(ctx, user);

    const refs = await resolveBookingRefs(ctx, bookingRefFromArgs(args));
    const thread = await findThreadForBooking(ctx, refs);
    const { request, invoice, clientEmails } = await loadBookingParties(ctx, refs, thread);
    // Every page of a booking shows its shortest address; the others still route.
    const address =
      (request ? bookingAddressFor({ kind: "request", requestNumber: request.requestNumber }) : null) ??
      (invoice ? bookingAddressFor({ kind: "invoice", invoiceNumber: invoice.invoiceNumber }) : null) ??
      (refs.eventId ? bookingAddressFor({ kind: "event", id: refs.eventId }) : null);

    const clientEmail = clientReplyAddress(request, invoice);
    const canAttachQuote = (await attachableQuote(ctx, invoice)).invoice !== null;
    const managerName = invoice?.managerName.trim();
    const manager = invoice && managerName ? { userId: invoice.managerUserId, name: managerName } : null;

    // Same computation as the send, so the reply shows exactly who it will copy.
    const preview = await previewBookingEmail(ctx, bookingRefFromArgs(args), clientEmail ?? "");

    const newest = thread
      ? await ctx.db
          .query("emailMessages")
          .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", thread._id))
          .order("desc")
          .take(MESSAGE_LIMIT)
      : [];
    const directory = bookingDirectory({
      request,
      invoice,
      clientEmails,
      standingCc: preview.cc,
      messages: newest,
    });
    const people = {
      client: clientEmail ? directory.describe(clientEmail) : null,
      standingCc: preview.cc.map(directory.describe),
      // Reply suggestions and queued drafts are for the people who can reply.
      threadPeople: canReply ? threadPeople(newest, directory, clientEmail) : [],
    };

    if (!thread) {
      return {
        address,
        clientEmail,
        ...people,
        draftScope: bookingScope(request, invoice, refs),
        canAttachQuote,
        manager,
        canReply,
        thread: null,
        messages: [],
        failedReplies: [],
        pendingReplies: [],
      };
    }

    const failed = await ctx.db
      .query("emailNotifications")
      .withIndex("by_booking_threadId_and_status", (q) =>
        q.eq("booking.threadId", thread._id).eq("status", "failed"),
      )
      .order("desc")
      .take(FAILED_REPLY_LIMIT);
    const queued = await ctx.db
      .query("emailNotifications")
      .withIndex("by_booking_threadId_and_status", (q) =>
        q.eq("booking.threadId", thread._id).eq("status", "queued"),
      )
      .order("desc")
      .take(PENDING_REPLY_LIMIT);

    // Only an event page can copy files to its event, so only it asks which already were.
    const copied = new Set<string>();
    const eventId = args.eventId;
    if (eventId) {
      for (const message of newest) {
        if (message.attachments.length === 0) continue;
        const artifacts = await ctx.db
          .query("eventArtifacts")
          .withIndex("by_sourceEmailMessage_and_eventId_and_index", (q) =>
            q.eq("sourceEmailAttachment.messageId", message._id).eq("eventId", eventId),
          )
          .take(MAX_ATTACHMENTS);
        for (const artifact of artifacts) {
          const source = artifact.sourceEmailAttachment;
          if (source) copied.add(attachmentSourceKey(source.messageId, source.index));
        }
      }
    }

    return {
      address,
      clientEmail,
      ...people,
      draftScope: bookingScope(request, invoice, refs),
      canAttachQuote,
      manager,
      canReply,
      thread: {
        id: thread._id,
        messageCount: thread.messageCount,
        merging:
          (await ctx.db
            .query("emailThreads")
            .withIndex("by_mergingIntoId", (q) => q.eq("mergingIntoId", thread._id))
            .first()) !== null,
      },
      messages: [...newest].reverse().map((message) => ({
        _id: message._id,
        threadId: thread._id,
        direction: message.direction,
        fromEmail: message.fromEmail,
        fromName: message.fromName,
        to: message.to.map(directory.describe),
        cc: message.cc.map(directory.describe),
        subject: message.subject,
        bodyText: message.bodyText,
        attachments: message.attachments.map((attachment, index) => ({
          filename: attachment.filename,
          inEventFiles: copied.has(attachmentSourceKey(message._id, index)),
        })),
        matchedBy: message.matchedBy,
        fromClient: clientEmails.has(message.fromEmail.toLowerCase()),
        receivedAt: message.receivedAt,
        changeRequestedAt: message.changeRequestedAt,
        ...changeRequestFields(canReply, message, invoice, clientEmails),
      })),
      failedReplies: failed
        .filter((row) => row.template === "booking_reply")
        .reverse()
        .map((row) => ({
          _id: row._id,
          to: directory.describe(row.to),
          cc: (row.cc ?? []).map(directory.describe),
          bodyPreview: replyBody(row.payload).slice(0, FAILED_REPLY_PREVIEW_CHARS),
          error: row.error ?? "Unknown error.",
          createdAt: row.createdAt,
        })),
      pendingReplies: queued
        .filter((row) => canReply && row.template === "booking_reply")
        .reverse()
        .map((row) => ({
          _id: row._id,
          to: directory.describe(row.to),
          cc: (row.cc ?? []).map(directory.describe),
          senderName: replySenderName(row.payload),
          body: replyBody(row.payload),
          createdAt: row.createdAt,
        })),
    };
  },
});

/**
 * The Reply-To, CC and subject the next client email about this invoice's booking
 * will use, for the quote sheets. Read-only: computes the subject a new thread
 * would get without creating one.
 */
export const bookingEmailPreview = query({
  args: {
    invoiceId: v.id("invoices"),
    to: v.string(),
    /** The quote editor's unsaved edits, which the send saves first. */
    editor: v.optional(editorQuoteValue),
  },
  returns: v.object({
    from: v.string(),
    replyTo: v.string(),
    cc: v.array(v.string()),
    subject: v.string(),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = args.editor ? await ctx.db.get(args.invoiceId) : null;
    return await previewBookingEmail(ctx, { invoiceId: args.invoiceId }, args.to, {
      loaded: invoice ? { invoice: withEditor(invoice, args.editor) } : undefined,
    });
  },
});

const replyArgs = {
  ...bookingRecordArgs,
  body: v.string(),
  attachQuote: v.boolean(),
  cc: v.optional(v.array(v.string())),
  sendAs: sendAsValidator,
  asManagerUserId: asManagerUserIdValidator,
};

/** The reply `sendReply` queues and the composer previews. Refuses what could not be sent; callers check access. */
export async function buildReplyEmail(
  ctx: QueryCtx | MutationCtx,
  user: { name?: string | null },
  args: ObjectType<typeof replyArgs>,
  /** What the composer showed. A send passes it; the preview shows who it goes to instead. */
  expected?: { scope: string; to: string },
) {
  const ref = bookingRefFromArgs(args);
  const refs = await resolveBookingRefs(ctx, ref);
  const { request, invoice } = await loadBookingParties(
    ctx,
    refs,
    await findThreadForBooking(ctx, refs),
  );
  const toAddress = clientReplyAddress(request, invoice);
  if (!toAddress) {
    const unusable = request?.email?.trim() || invoice?.clientEmail?.trim();
    if (unusable) {
      appError("EMAIL_REPLY_BAD_CLIENT", `The client email "${unusable}" is not a valid address.`);
    }
    appError("EMAIL_REPLY_NO_CLIENT", "This booking has no client email to reply to.");
  }
  // The booking changed under the composer (its event moved to another quote, the client's
  // address was edited): never send what was written for one client to another.
  if (expected && (bookingScope(request, invoice, refs) !== expected.scope || toAddress !== expected.to)) {
    appError(
      "EMAIL_REPLY_MOVED",
      "This booking changed while you were writing. Check who the reply goes to, then send it again.",
    );
  }

  const cc: string[] = [];
  for (const raw of args.cc ?? []) {
    if (!raw.trim()) continue;
    const address = normalizePlainAddress(raw);
    if (!address) appError("EMAIL_REPLY_BAD_CC", `"${raw.trim()}" is not a valid email address.`);
    if (address !== toAddress && !cc.includes(address)) cc.push(address);
  }
  if (cc.length > MAX_REPLY_CC) {
    appError("EMAIL_REPLY_CC_LIMIT", `At most ${MAX_REPLY_CC} CC addresses, got ${cc.length}.`);
  }

  let quote: { invoiceId: Id<"invoices">; invoiceNumber: string } | null = null;
  if (args.attachQuote) {
    const attachable = await attachableQuote(ctx, invoice);
    if (!attachable.invoice) appError(attachable.code, attachable.message);
    quote = { invoiceId: attachable.invoice._id, invoiceNumber: attachable.invoice.invoiceNumber };
  }

  const portal = await replyPortalLink(ctx, request, invoice);

  // No name means plain "Arbor Live", never the invoice manager's name.
  const senderName = resolveSenderName(user, invoice, args.sendAs, args.asManagerUserId);

  return {
    template: "booking_reply" as const,
    to: toAddress,
    cc: cc.length > 0 ? cc : undefined,
    booking: { ref, loaded: { request, invoice }, senderName },
    payload: {
      body: args.body.trim(),
      ...(senderName ? { senderName } : {}),
      ...(portal ? { portalUrl: portal.url, portalLabel: portal.label } : {}),
      ...(quote ? { attachQuote: true, ...quote } : {}),
    },
  };
}

/**
 * Send the client a reply from the signed-in staff member, from the booking
 * sender, on the booking's thread. The send is queued like every booking email;
 * the thread shows it once it goes out.
 */
export const sendReply = mutation({
  args: {
    ...replyArgs,
    /** Minted by the composer per attempt, so a double click queues one email. */
    clientRequestId: v.string(),
    /**
     * What the composer showed: `getForRecord.draftScope` and the client's address. Required:
     * optional in the validator only so a tab from before them gets "reload", not a schema error.
     */
    expectedScope: v.optional(v.string()),
    expectedTo: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireOperationsAccess(ctx);
    if (args.expectedScope === undefined || args.expectedTo === undefined) {
      appError("EMAIL_REPLY_RELOAD", "Reload the page to send this reply.");
    }

    const body = args.body.trim();
    if (!body) appError("EMAIL_REPLY_EMPTY", "Write a message before sending.");
    if (body.length > MAX_REPLY_CHARS) {
      appError("EMAIL_REPLY_TOO_LONG", `Replies are limited to ${MAX_REPLY_CHARS} characters, got ${body.length}.`);
    }
    const clientRequestId = args.clientRequestId.trim();
    if (!clientRequestId) appError("EMAIL_REPLY_REQUEST_ID", "The reply is missing its request id.");
    if (clientRequestId.length > MAX_CLIENT_REQUEST_ID_CHARS) {
      appError(
        "EMAIL_REPLY_REQUEST_ID_TOO_LONG",
        `The reply's request id is too long (max ${MAX_CLIENT_REQUEST_ID_CHARS}, got ${clientRequestId.length}).`,
      );
    }

    await enqueueEmail(ctx, {
      ...(await buildReplyEmail(ctx, user, args, { scope: args.expectedScope, to: args.expectedTo })),
      // Per sender and attempt, not per thread: a resumed send finds its email after the thread merged.
      idempotencyKey: `booking_reply:${getUserId(user)}:${clientRequestId}`,
    });
    return null;
  },
});

/**
 * Turn a client's emailed reply into the formal quote change request, exactly
 * as if they had submitted it from their tracker.
 */
export const makeChangeRequest = mutation({
  args: {
    messageId: v.id("emailMessages"),
    /**
     * The quote staff saw the button on (`changeRequestQuoteId`). Required: optional in the
     * validator only so a tab from before it was sent gets "reload" rather than a schema error.
     */
    invoiceId: v.optional(v.id("invoices")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireOperationsAccess(ctx);

    const message = await ctx.db.get(args.messageId);
    if (!message) appError("EMAIL_MESSAGE_NOT_FOUND", "Message not found.");
    const thread = message.threadId ? await ctx.db.get(message.threadId) : null;
    const ref = thread ? threadBookingRef(thread) : null;
    if (!ref) appError("EMAIL_CHANGE_NOT_INBOUND", "Only a client's reply on a booking can become a change request.");

    const { invoice, clientEmails } = await loadBookingParties(
      ctx,
      await resolveBookingRefs(ctx, ref),
      thread,
    );
    const blocker = changeRequestBlocker({ message, invoice, clientEmails });
    if (blocker) appError(blocker.code, blocker.message);
    if (!invoice) appError("EMAIL_CHANGE_NO_QUOTE", "This booking has no quote to change.");
    // A tab opened before the button sent its quote must reload; the quote is never guessed.
    if (!args.invoiceId) appError("EMAIL_CHANGE_RELOAD", "Reload the page to make this change request.");
    if (invoice._id !== args.invoiceId) {
      appError("EMAIL_CHANGE_MOVED", "This email is on another booking now. Open it there to make the change request.");
    }

    await requestInvoiceQuoteChanges(
      ctx,
      invoice,
      truncateOnWord(message.bodyText, MAX_CHANGE_NOTE_CHARS),
    );
    await ctx.db.patch(message._id, {
      changeRequestedAt: Date.now(),
      changeRequestedByUserId: getUserId(user),
    });
    return null;
  },
});

/**
 * The quote PDF is built from the quote as it is when the email goes out, and staff can try a
 * failed reply again days later: the quote must still have something to show, and still be for
 * the client the reply was written to.
 */
async function requireQuoteStillAttachable(ctx: MutationCtx, notification: Doc<"emailNotifications">) {
  if (!quoteAttachmentFilename(notification)) return;
  const { invoiceId } = notification.payload as QuoteAttachmentPayload;
  const attachable = await attachableQuote(ctx, invoiceId ? await ctx.db.get(invoiceId) : null);
  if (!attachable.invoice) appError(attachable.code, attachable.message);
  const { requestId } = await resolveBookingRefs(ctx, { invoiceId: attachable.invoice._id });
  const request = requestId ? await ctx.db.get(requestId) : null;
  if (clientReplyAddress(request, attachable.invoice) !== notification.to.toLowerCase()) {
    appError(
      "EMAIL_RETRY_CLIENT_CHANGED",
      "The client's email on this quote has changed since. Write a new reply, so the quote goes to the right person.",
    );
  }
}

/**
 * Queue a failed reply again. Same notification and idempotency key, so the
 * client still gets one email and the thread records it once when it goes out.
 */
export const retryReply = mutation({
  args: { notificationId: v.id("emailNotifications") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOperationsAccess(ctx);
    const notification = await ctx.db.get(args.notificationId);
    if (!notification || notification.template !== "booking_reply" || !notification.booking) {
      appError("EMAIL_RETRY_NOT_FOUND", "Reply not found.");
    }
    if (notification.status !== "failed") {
      appError("EMAIL_RETRY_NOT_FAILED", "Only a reply that failed to send can be tried again.");
    }
    await requireQuoteStillAttachable(ctx, notification);
    await ctx.db.patch(notification._id, { status: "queued", error: undefined });
    await ctx.scheduler.runAfter(0, internal.email.send.sendQueuedEmail, {
      notificationId: notification._id,
    });
    return null;
  },
});
