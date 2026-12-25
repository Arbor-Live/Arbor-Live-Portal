import type { BookingQuoteReadyEmailProps, BookingRequestDeclinedEmailProps } from "@arbor/email/types";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { listAdminEmailsForVertical } from "../lib/auth";
import {
  bookingRequestsAdminUrl,
  requestTrackingUrl,
  subjectForTemplate,
} from "./constants";
import { type EnqueueEmailArgs, enqueueEmail } from "./enqueue";

export async function scheduleBookingRequestReceivedEmail(
  ctx: MutationCtx,
  request: Pick<
    Doc<"eventRequests">,
    | "_id"
    | "email"
    | "firstName"
    | "lastName"
    | "requestNumber"
    | "eventName"
    | "eventDateText"
    | "organization"
    | "publicToken"
    | "submittedAt"
  >,
) {
  const requestNumber = request.requestNumber ?? `LEGACY-${request._id}`;
  const publicToken = request.publicToken;
  if (!publicToken) return;

  const recipientName = request.firstName.trim() || undefined;
  const eventName = request.eventName?.trim() || "Your event";
  await enqueueEmail(ctx, {
    template: "booking_request_received",
    to: request.email,
    booking: { ref: { requestId: request._id } },
    idempotencyKey: `booking_request_received:${request._id}:${request.submittedAt}`,
    payload: {
      recipientName,
      requestNumber,
      eventName,
      eventDateText: request.eventDateText,
      trackingUrl: requestTrackingUrl(publicToken),
    },
  });

  const requesterName =
    [request.firstName, request.lastName].map((part) => part.trim()).filter(Boolean).join(" ") ||
    recipientName ||
    "Requester";
  const reviewUrl = bookingRequestsAdminUrl(request._id);
  const adminSubject = subjectForTemplate("booking_request_admin", eventName);

  for (const to of await listAdminEmailsForVertical(ctx, "Crew")) {
    await enqueueEmail(ctx, {
      template: "booking_request_admin",
      to,
      subject: adminSubject,
      idempotencyKey: `booking_request_admin:${request._id}:${to}`,
      payload: {
        requesterName,
        requesterEmail: request.email,
        requestNumber,
        eventName,
        eventDateText: request.eventDateText,
        organization: request.organization?.trim() || undefined,
        reviewUrl,
      },
    });
  }
}

type DeclinedRequest = Pick<
  Doc<"eventRequests">,
  | "_id"
  | "email"
  | "firstName"
  | "requestNumber"
  | "eventName"
  | "eventDateText"
  | "publicToken"
  | "declinedAt"
  | "declineClientMessage"
>;

/** The email `scheduleBookingRequestDeclinedEmail` queues and the decline dialog previews. */
export function buildBookingRequestDeclinedEmail(request: DeclinedRequest): EnqueueEmailArgs | null {
  const publicToken = request.publicToken;
  if (!publicToken) return null;
  const requestNumber = request.requestNumber ?? `LEGACY-${request._id}`;
  return {
    template: "booking_request_declined",
    to: request.email,
    booking: { ref: { requestId: request._id } },
    idempotencyKey: `booking_request_declined:${request._id}:${request.declinedAt ?? "na"}`,
    payload: {
      recipientName: request.firstName.trim() || undefined,
      requestNumber,
      eventName: request.eventName?.trim() || undefined,
      eventDateText: request.eventDateText,
      clientMessage: request.declineClientMessage?.trim() || undefined,
      trackingUrl: requestTrackingUrl(publicToken),
    } satisfies BookingRequestDeclinedEmailProps,
  };
}

export async function scheduleBookingRequestDeclinedEmail(ctx: MutationCtx, request: DeclinedRequest) {
  const email = buildBookingRequestDeclinedEmail(request);
  if (email) await enqueueEmail(ctx, email);
}

type QuoteReadyEmailArgs = {
  request: Pick<
    Doc<"eventRequests">,
    "_id" | "email" | "firstName" | "requestNumber" | "eventName" | "publicToken"
  >;
  invoice: Pick<
    Doc<"invoices">,
    | "_id"
    | "invoiceNumber"
    | "totalUsd"
    | "managerName"
    | "managerEmail"
    | "billingFinalizedAt"
    | "paymentOpenedEarlyAt"
  >;
  managerMessage: string;
  /** The send this email belongs to, so a retry of it queues nothing new. */
  readyAt: number;
  /**
   * The person sending: From and the sign-off name them. Leave it out for an
   * email nobody wrote, which comes from the manager; `null` is a sender with no name.
   */
  senderName?: string | null;
};

/** The email `scheduleBookingQuoteReadyEmail` queues and the send sheets preview. */
export function buildBookingQuoteReadyEmail(args: QuoteReadyEmailArgs): EnqueueEmailArgs | null {
  const { request, invoice, managerMessage, senderName } = args;
  const publicToken = request.publicToken;
  if (!publicToken) return null;
  return {
    template: "booking_quote_ready",
    to: request.email,
    booking: { ref: { requestId: request._id }, senderName },
    idempotencyKey: `booking_quote_ready:${invoice._id}:${args.readyAt}`,
    payload: {
      recipientName: request.firstName.trim() || undefined,
      requestNumber: request.requestNumber ?? `LEGACY-${request._id}`,
      eventName: request.eventName?.trim() || undefined,
      invoiceNumber: invoice.invoiceNumber,
      quoteTotalUsd: invoice.totalUsd,
      paymentOpen: Boolean(invoice.billingFinalizedAt || invoice.paymentOpenedEarlyAt),
      trackingUrl: requestTrackingUrl(publicToken),
      managerName: invoice.managerName,
      managerEmail: invoice.managerEmail?.trim(),
      managerMessage,
      ...(senderName ? { senderName } : {}),
      invoiceId: invoice._id,
    } satisfies BookingQuoteReadyEmailProps & { invoiceId: Id<"invoices"> },
  };
}

export async function scheduleBookingQuoteReadyEmail(
  ctx: MutationCtx,
  args: {
    request: QuoteReadyEmailArgs["request"];
    invoice: QuoteReadyEmailArgs["invoice"] &
      Pick<Doc<"invoices">, "clientReviewReadyAt" | "clientReadyMessage">;
    senderName?: string | null;
  },
) {
  const { request, invoice, senderName } = args;
  const readyAt = invoice.clientReviewReadyAt;
  const managerMessage = invoice.clientReadyMessage?.trim();
  if (!readyAt || !managerMessage) return;
  const email = buildBookingQuoteReadyEmail({ request, invoice, managerMessage, readyAt, senderName });
  if (email) await enqueueEmail(ctx, email);
}
