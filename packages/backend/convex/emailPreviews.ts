import { ConvexError, v } from "convex/values";
import { EMAIL_FRAMES, type EmailFrame, type FramedEmailTemplate } from "@arbor/format";
import type { Doc } from "./_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "./_generated/server";
import { buildBandApplicationDeclinedEmail } from "./email/bandApplicationEmails";
import { buildBookingQuoteReadyEmail, buildBookingRequestDeclinedEmail } from "./email/bookingRequestEmails";
import { EMAIL_FROM } from "./email/constants";
import type { EnqueueEmailArgs } from "./email/enqueue";
import { buildEquipmentBorrowRequestDecidedEmail } from "./email/equipmentBorrowRequestEmails";
import { buildPaymentProofRejectedEmails } from "./email/paymentProofEmails";
import { buildQuoteUpdatedEmail } from "./email/quoteUpdatedEmails";
import {
  requireAdmin,
  requireAdminOrOperations,
  requireOperationsAccess,
  requireArborInternalContext,
  requireAuth,
} from "./lib/auth";
import { previewBookingEmail, resolveSenderName } from "./lib/bookingEmail";
import { type EditorQuote, type EmailSource, emailSourceValue, withEditor } from "./lib/emailSource";
import { emailTemplateValue } from "./lib/emailTemplateValue";
import { buildReplyEmail } from "./emailThreads";
import { clientReachBlocker } from "./invoices";
import { latestInvoiceRevision, openChangeRequest, snapshotInvoice } from "./lib/invoiceRevisions";
import { resolvePortalTokenForInvoice } from "./lib/paymentProof";

type SourceOf<Kind extends EmailSource["kind"]> = Extract<EmailSource, { kind: Kind }>;

/** The emails an action would queue, the main recipient's first, or why it would queue none. */
type Draft = { problem: string } | { emails: [EnqueueEmailArgs, ...EnqueueEmailArgs[]] };

function draftOf(emails: (EnqueueEmailArgs | null)[], problem: string): Draft {
  const [first, ...rest] = emails.filter((email) => email !== null);
  return first ? { emails: [first, ...rest] } : { problem };
}

/** What the send would refuse with. The composer stays usable: Send itself reports it too. */
function problemFrom(error: unknown): Draft {
  if (error instanceof ConvexError) return { problem: (error.data as { message: string }).message };
  throw error;
}

/** The invoice once this send is through: with the form saved, and open to the client. */
function invoiceAfterSend(invoice: Doc<"invoices">, editor: EditorQuote | undefined) {
  return {
    ...withEditor(invoice, editor),
    status: "finalized" as const,
    clientReviewReadyAt: invoice.clientReviewReadyAt ?? invoice.updatedAt,
  };
}

const QUOTE_UNREACHABLE = "No email can go out yet: the client needs an email address and a live link.";

async function draftQuoteEmail(ctx: QueryCtx, source: SourceOf<"quote">, message: string): Promise<Draft> {
  const viewer = await requireAuth(ctx);
  await requireArborInternalContext(ctx);
  const stored = await ctx.db.get(source.invoiceId);
  if (!stored) return { problem: "Invoice not found." };
  const invoice = invoiceAfterSend(stored, source.editor);

  let senderName: string | null;
  try {
    senderName = resolveSenderName(viewer, invoice, source.sendAs, source.asManagerUserId);
  } catch (error) {
    return problemFrom(error);
  }

  const blocker = await clientReachBlocker(ctx, invoice);
  if (blocker) return { problem: blocker.message };

  if (invoice.sourceEventRequestId) {
    const request = await ctx.db.get(invoice.sourceEventRequestId);
    const email =
      request &&
      buildBookingQuoteReadyEmail({
        request,
        invoice,
        managerMessage: message,
        readyAt: invoice.clientReviewReadyAt,
        senderName,
      });
    // The send reads the invoice it just saved; here that is still the form's copy.
    return draftOf([email?.booking ? { ...email, booking: { ...email.booking, loaded: { invoice } } } : null], QUOTE_UNREACHABLE);
  }

  const request = await openChangeRequest(ctx, stored);
  const previous = request ?? (await latestInvoiceRevision(ctx, stored._id));
  return draftOf(
    [
      await buildQuoteUpdatedEmail(ctx, {
        invoice,
        reason: request ? "changes_requested" : "revised",
        previousTotalUsd: previous?.totalUsd,
        newTotalUsd: source.editor?.totalUsd ?? (await snapshotInvoice(ctx, stored)).totalUsd,
        changeNote: message,
        requestNote: request?.note,
        revisionNumber: 0,
        senderName,
      }),
    ],
    QUOTE_UNREACHABLE,
  );
}

async function draftApprovedChangeEmail(
  ctx: QueryCtx,
  source: SourceOf<"approved_quote_change">,
  message: string,
): Promise<Draft> {
  await requireAuth(ctx);
  await requireArborInternalContext(ctx);
  const stored = await ctx.db.get(source.invoiceId);
  if (!stored) return { problem: "Invoice not found." };
  // An approval from before versions were kept is pinned at the stored total when the change is saved.
  const approvedTotalUsd = stored.approvedRevisionId
    ? (stored.approvedTotalUsd ?? stored.totalUsd)
    : (await snapshotInvoice(ctx, stored)).totalUsd;
  return draftOf(
    [
      await buildQuoteUpdatedEmail(ctx, {
        invoice: withEditor(stored, source.editor),
        previousTotalUsd: approvedTotalUsd,
        newTotalUsd: source.editor.totalUsd,
        changeNote: message || undefined,
        revisionNumber: 0,
      }),
    ],
    QUOTE_UNREACHABLE,
  );
}

async function draftRequestDecline(
  ctx: QueryCtx,
  source: SourceOf<"request_decline">,
  message: string,
): Promise<Draft> {
  await requireAuth(ctx);
  await requireArborInternalContext(ctx);
  const request = await ctx.db.get(source.requestId);
  return draftOf(
    [request && buildBookingRequestDeclinedEmail({ ...request, declineClientMessage: message })],
    "No email goes out: this request has no client link.",
  );
}

async function draftProofRejection(
  ctx: QueryCtx,
  source: SourceOf<"payment_proof_rejection">,
  message: string,
): Promise<Draft> {
  await requireAuth(ctx);
  await requireArborInternalContext(ctx);
  const submission = await ctx.db.get(source.submissionId);
  const invoice = submission && (await ctx.db.get(submission.invoiceId));
  const portal = invoice && (await resolvePortalTokenForInvoice(ctx, invoice));
  const event = submission?.eventId ? await ctx.db.get(submission.eventId) : null;
  return draftOf(
    invoice && portal
      ? buildPaymentProofRejectedEmails({
          invoice,
          event,
          note: message,
          invalidatedAt: 0,
          publicQuoteToken: portal.token,
          portal: portal.portal,
        })
      : [],
    "No email goes out: the client has no email address or live link.",
  );
}

async function draftBorrowDecision(
  ctx: QueryCtx,
  source: SourceOf<"borrow_decision">,
  message: string,
): Promise<Draft> {
  await requireAdmin(ctx);
  await requireArborInternalContext(ctx);
  const request = await ctx.db.get(source.requestId);
  return draftOf(
    [
      request &&
        (await buildEquipmentBorrowRequestDecidedEmail(ctx, {
          request,
          approved: source.approved,
          reviewNote: message,
        })),
    ],
    "No email goes out: the requester has no email address.",
  );
}

async function draftArtistDecline(
  ctx: QueryCtx,
  source: SourceOf<"artist_decline">,
  message: string,
): Promise<Draft> {
  await requireAdminOrOperations(ctx);
  const application = await ctx.db.get(source.applicationId);
  return draftOf(
    [application && buildBandApplicationDeclinedEmail(application, message || undefined)],
    "Application not found.",
  );
}

async function draftBookingReply(ctx: QueryCtx, source: SourceOf<"booking_reply">, message: string): Promise<Draft> {
  const viewer = await requireOperationsAccess(ctx);
  try {
    const email = await buildReplyEmail(ctx, viewer, { ...source, body: message });
    // Never queued, so no send attempt to name.
    return { emails: [{ ...email, idempotencyKey: "preview" }] };
  } catch (error) {
    return problemFrom(error);
  }
}

/** Builds the email with the send's own payload builder, after the send's own access check. Reads only. */
async function draftEmails(ctx: QueryCtx, source: EmailSource, typed: string): Promise<Draft> {
  const message = typed.trim();
  switch (source.kind) {
    case "quote":
      return await draftQuoteEmail(ctx, source, message);
    case "approved_quote_change":
      return await draftApprovedChangeEmail(ctx, source, message);
    case "request_decline":
      return await draftRequestDecline(ctx, source, message);
    case "payment_proof_rejection":
      return await draftProofRejection(ctx, source, message);
    case "borrow_decision":
      return await draftBorrowDecision(ctx, source, message);
    case "artist_decline":
      return await draftArtistDecline(ctx, source, message);
    case "booking_reply":
      return await draftBookingReply(ctx, source, message);
  }
}

function frameOf(email: EnqueueEmailArgs): EmailFrame {
  if (!(email.template in EMAIL_FRAMES)) throw new Error(`${email.template} has no typed message to frame.`);
  const build: (props: never) => EmailFrame = EMAIL_FRAMES[email.template as FramedEmailTemplate];
  return build(email.payload as never);
}

function recipientNameOf(email: EnqueueEmailArgs) {
  return (email.payload as { recipientName?: string }).recipientName;
}

const emailTextValue = v.array(v.union(v.string(), v.object({ strong: v.string() })));

const frameValue = v.object({
  greeting: v.union(emailTextValue, v.null()),
  above: v.array(emailTextValue),
  card: v.union(v.string(), v.null()),
  below: v.array(emailTextValue),
  parts: v.array(v.string()),
  signOff: v.array(v.string()),
});

/** What the email a composer is writing puts around the typed text, or why no email would go out. */
export const frame = query({
  args: { source: emailSourceValue },
  returns: v.union(
    v.object({ problem: v.string() }),
    v.object({
      problem: v.null(),
      frame: frameValue,
      recipientName: v.optional(v.string()),
      /** Others who get their own copy, with the greeting it opens with. */
      others: v.array(v.object({ to: v.string(), greeting: v.union(emailTextValue, v.null()) })),
    }),
  ),
  handler: async (ctx, args) => {
    const draft = await draftEmails(ctx, args.source, "");
    if ("problem" in draft) return draft;
    const [email, ...others] = draft.emails;
    return {
      problem: null,
      frame: frameOf(email),
      recipientName: recipientNameOf(email),
      others: others.map((other) => ({ to: other.to, greeting: frameOf(other).greeting })),
    };
  },
});

/** The finished email's template, payload and envelope, for `emailPreviewRender.render`. */
export const draft = internalQuery({
  args: { source: emailSourceValue, message: v.string() },
  returns: v.union(
    v.object({ problem: v.string() }),
    v.object({
      problem: v.null(),
      template: emailTemplateValue,
      payload: v.any(),
      from: v.string(),
      to: v.string(),
      cc: v.array(v.string()),
      subject: v.string(),
      others: v.array(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const loaded = await draftEmails(ctx, args.source, args.message);
    if ("problem" in loaded) return loaded;
    const [email, ...others] = loaded.emails;
    const envelope = email.booking
      ? await previewBookingEmail(ctx, email.booking.ref, email.to, { ...email.booking, cc: email.cc })
      : { from: EMAIL_FROM, cc: email.cc ?? [], subject: email.subject };
    return {
      problem: null,
      template: email.template,
      payload: email.payload,
      from: envelope.from,
      to: email.to,
      cc: envelope.cc,
      subject: envelope.subject,
      others: others.map((other) => other.to),
    };
  },
});
