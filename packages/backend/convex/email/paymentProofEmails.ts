import type { PaymentProofRejectedEmailProps } from "@arbor/email/types";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { listBookingFollowers } from "../lib/bookingFollowers";
import type { PaymentProofMethod } from "../lib/paymentProof";
import { paymentMethodLabel } from "../lib/paymentProof";
import {
  EVENT_TIMEZONE,
  formatEventDateRange,
  invoiceDashboardUrl,
  publicQuoteUrl,
  requestTrackingUrl,
  subjectForTemplate,
} from "./constants";
import { type EnqueueEmailArgs, enqueueEmail } from "./enqueue";

type PaymentProofPortal = "quote" | "request";

function portalUrl(portal: PaymentProofPortal, token: string) {
  return portal === "request" ? requestTrackingUrl(token) : publicQuoteUrl(token);
}

function paymentProofEventContext(invoice: Doc<"invoices">, event: Doc<"events"> | null) {
  if (event) {
    return {
      eventTitle: event.title,
      venueName: event.venueName,
      dateRangeLabel: formatEventDateRange(
        event.startAt,
        event.endAt,
        event.timezone || EVENT_TIMEZONE,
      ),
      subjectContext: event.title,
      eventId: event._id,
    };
  }
  const eventTitle = invoice.clientGroupName?.trim() || invoice.invoiceNumber;
  return {
    eventTitle,
    venueName: undefined,
    dateRangeLabel: invoice.dueDate ?? invoice.invoiceNumber,
    subjectContext: eventTitle,
    eventId: undefined,
  };
}

function buildSubmittedPayload(
  invoice: Doc<"invoices">,
  event: Doc<"events"> | null,
  args: {
    paymentMethod: PaymentProofMethod;
    paymentReference: string;
    financeContactEmail?: string;
    publicQuoteToken: string;
    portal: PaymentProofPortal;
    recipientName?: string;
    audience?: "client" | "staff";
  },
) {
  const context = paymentProofEventContext(invoice, event);
  const staff = args.audience === "staff";
  return {
    eventTitle: context.eventTitle,
    venueName: context.venueName,
    dateRangeLabel: context.dateRangeLabel,
    invoiceNumber: invoice.invoiceNumber,
    quoteTotalUsd: invoice.totalUsd,
    paymentMethodLabel: paymentMethodLabel(args.paymentMethod),
    paymentReference: args.paymentReference,
    financeContactEmail: args.financeContactEmail,
    portalUrl: staff
      ? invoiceDashboardUrl(invoice._id)
      : portalUrl(args.portal, args.publicQuoteToken),
    ctaLabel: staff ? "Open invoice" : undefined,
    recipientName: args.recipientName,
    managerName: invoice.managerName,
    managerEmail: invoice.managerEmail,
  };
}

export async function schedulePaymentProofSubmittedEmails(
  ctx: MutationCtx,
  args: {
    invoice: Doc<"invoices">;
    event: Doc<"events"> | null;
    paymentMethod: PaymentProofMethod;
    paymentReference: string;
    financeContactEmail?: string;
    publicQuoteToken: string;
    portal: PaymentProofPortal;
  },
) {
  const context = paymentProofEventContext(args.invoice, args.event);
  const subject = subjectForTemplate("payment_proof_submitted", context.subjectContext);
  const fingerprint = `${context.eventId ?? args.invoice._id}:${args.paymentReference}:${Date.now()}`;
  const clientEmail = args.invoice.clientEmail?.trim().toLowerCase();

  if (clientEmail) {
    await enqueueEmail(ctx, {
      template: "payment_proof_submitted",
      to: clientEmail,
      subject,
      eventId: context.eventId,
      idempotencyKey: `payment_proof_submitted:${fingerprint}:client:${clientEmail}`,
      payload: buildSubmittedPayload(args.invoice, args.event, {
        ...args,
        recipientName: args.invoice.clientContactName ?? undefined,
      }),
      replyTo: args.invoice.managerEmail ? [args.invoice.managerEmail] : undefined,
    });
  }

  if (args.financeContactEmail && args.financeContactEmail !== clientEmail) {
    await enqueueEmail(ctx, {
      template: "payment_proof_submitted",
      to: args.financeContactEmail,
      subject,
      eventId: context.eventId,
      idempotencyKey: `payment_proof_submitted:${fingerprint}:finance:${args.financeContactEmail}`,
      payload: buildSubmittedPayload(args.invoice, args.event, args),
      replyTo: args.invoice.managerEmail ? [args.invoice.managerEmail] : undefined,
    });
  }

  const internalSubject = subjectForTemplate(
    "payment_proof_submitted",
    `${context.subjectContext} (internal)`,
  );
  const managerEmail = args.invoice.managerEmail?.trim().toLowerCase();
  const managerGetsCopy =
    managerEmail && managerEmail !== clientEmail && managerEmail !== args.financeContactEmail;
  if (managerGetsCopy) {
    await enqueueEmail(ctx, {
      template: "payment_proof_submitted",
      to: managerEmail,
      subject: internalSubject,
      eventId: context.eventId,
      idempotencyKey: `payment_proof_submitted:${fingerprint}:manager:${managerEmail}`,
      payload: buildSubmittedPayload(args.invoice, args.event, {
        ...args,
        recipientName: args.invoice.managerName,
        audience: "staff",
      }),
    });
  }

  const followers = await listBookingFollowers(
    ctx,
    { kind: "invoice", invoiceId: args.invoice._id },
    {
      userIds: managerEmail ? [args.invoice.managerUserId] : [],
      emails: [clientEmail, args.financeContactEmail, managerEmail].filter(
        (email): email is string => Boolean(email),
      ),
    },
  );
  for (const follower of followers) {
    await enqueueEmail(ctx, {
      template: "payment_proof_submitted",
      to: follower.email,
      subject: internalSubject,
      eventId: context.eventId,
      idempotencyKey: `payment_proof_submitted:${fingerprint}:follower:${follower.userId}`,
      payload: buildSubmittedPayload(args.invoice, args.event, {
        ...args,
        recipientName: follower.name,
        audience: "staff",
      }),
    });
  }
}

type ProofRejectedEmailArgs = {
  invoice: Doc<"invoices">;
  event: Doc<"events"> | null;
  note: string;
  invalidatedAt: number;
  publicQuoteToken: string;
  portal: PaymentProofPortal;
};

/** The emails `schedulePaymentProofRejectedEmails` queues and the invalidate dialogs preview: the client, then the payer. */
export function buildPaymentProofRejectedEmails(args: ProofRejectedEmailArgs): EnqueueEmailArgs[] {
  const clientEmail = args.invoice.clientEmail?.trim().toLowerCase();
  const payingPartyEmail = args.invoice.paymentSubmitterEmail?.trim().toLowerCase();
  const recipients = new Set<string>();
  if (clientEmail) recipients.add(clientEmail);
  if (payingPartyEmail) recipients.add(payingPartyEmail);

  const context = paymentProofEventContext(args.invoice, args.event);
  return [...recipients].map((to) => ({
    template: "payment_proof_rejected",
    to,
    booking: {
      ref: { invoiceId: args.invoice._id },
      loaded: { invoice: args.invoice, event: args.event },
    },
    eventId: context.eventId,
    idempotencyKey: `payment_proof_rejected:${context.eventId ?? args.invoice._id}:${to}:${args.invalidatedAt}`,
    payload: {
      recipientName:
        to === payingPartyEmail
          ? args.invoice.paymentSubmitterName
          : (args.invoice.clientContactName ?? undefined),
      eventTitle: context.eventTitle,
      venueName: context.venueName,
      dateRangeLabel: context.dateRangeLabel,
      invoiceNumber: args.invoice.invoiceNumber,
      note: args.note,
      portalUrl: portalUrl(args.portal, args.publicQuoteToken),
    } satisfies PaymentProofRejectedEmailProps,
  }));
}

export async function schedulePaymentProofRejectedEmails(ctx: MutationCtx, args: ProofRejectedEmailArgs) {
  for (const email of buildPaymentProofRejectedEmails(args)) await enqueueEmail(ctx, email);
}

export async function schedulePaymentProofReminderEmail(
  ctx: MutationCtx,
  args: {
    invoice: Doc<"invoices">;
    event: Doc<"events"> | null;
    reminderKey: string;
    publicQuoteToken: string;
    portal: PaymentProofPortal;
    recipient: { email: string; name?: string };
    reminderKind: "first" | "weekly";
    lateFeeUsd: number;
    isOverdue: boolean;
    weeksUntilLateFee: number;
  },
) {
  const context = paymentProofEventContext(args.invoice, args.event);
  await enqueueEmail(ctx, {
    template: "payment_proof_reminder",
    to: args.recipient.email,
    booking: {
      ref: { invoiceId: args.invoice._id },
      loaded: { invoice: args.invoice, event: args.event },
    },
    eventId: context.eventId,
    idempotencyKey: `payment_proof_reminder:${context.eventId ?? args.invoice._id}:${args.reminderKey}:${args.recipient.email}`,
    payload: {
      eventTitle: context.eventTitle,
      venueName: context.venueName,
      dateRangeLabel: context.dateRangeLabel,
      invoiceNumber: args.invoice.invoiceNumber,
      quoteTotalUsd: args.invoice.totalUsd,
      portalUrl: portalUrl(args.portal, args.publicQuoteToken),
      recipientName: args.recipient.name,
      reminderKind: args.reminderKind,
      lateFeeUsd: args.lateFeeUsd,
      isOverdue: args.isOverdue,
      weeksUntilLateFee: args.weeksUntilLateFee,
    },
  });
}
