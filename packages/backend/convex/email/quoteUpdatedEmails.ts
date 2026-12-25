import type { QuoteUpdatedEmailProps } from "@arbor/email/types";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { listEventsLinkedToInvoice } from "../lib/invoiceEvents";
import { resolvePortalTokenForInvoice } from "../lib/paymentProof";
import {
  EVENT_TIMEZONE,
  formatEventDateRange,
  publicQuoteUrl,
  requestTrackingUrl,
} from "./constants";
import { type EnqueueEmailArgs, enqueueEmail } from "./enqueue";

type QuoteUpdatedEmailArgs = {
  invoice: Doc<"invoices">;
  reason?: "approved" | "changes_requested" | "revised";
  /**
   * The total they approved, asked about, or were last sent. Missing when
   * they were never sent a version, so there's nothing to compare.
   */
  previousTotalUsd?: number;
  newTotalUsd: number;
  changeNote?: string;
  /** Their change request, when this answers one. */
  requestNote?: string;
  revisionNumber: number;
  /**
   * The person sending: From and the sign-off name them. Leave it out for an
   * email nobody wrote, which comes from the manager; `null` is a sender with no name.
   */
  senderName?: string | null;
};

/** The email `scheduleQuoteUpdatedEmail` queues and the composer previews; null when it can't reach the client. */
export async function buildQuoteUpdatedEmail(
  ctx: QueryCtx | MutationCtx,
  args: QuoteUpdatedEmailArgs,
): Promise<EnqueueEmailArgs | null> {
  const clientEmail = args.invoice.clientEmail?.trim().toLowerCase();
  if (!clientEmail) return null;
  const portal = await resolvePortalTokenForInvoice(ctx, args.invoice);
  if (!portal) return null;

  const linkedEvents = await listEventsLinkedToInvoice(ctx, args.invoice._id);
  const event = linkedEvents[0] ?? null;
  const eventTitle =
    event?.title?.trim() || args.invoice.clientGroupName?.trim() || args.invoice.invoiceNumber;
  const dateRangeLabel = event
    ? formatEventDateRange(event.startAt, event.endAt, event.timezone || EVENT_TIMEZONE)
    : "—";

  return {
    template: "quote_updated",
    to: clientEmail,
    booking: {
      ref: { invoiceId: args.invoice._id },
      loaded: { invoice: args.invoice, event },
      senderName: args.senderName,
    },
    eventId: event?._id,
    idempotencyKey: `quote_updated:${args.invoice._id}:${args.revisionNumber}`,
    payload: {
      recipientName: args.invoice.clientContactName,
      eventTitle,
      venueName: event?.venueName,
      dateRangeLabel,
      invoiceNumber: args.invoice.invoiceNumber,
      previousTotalUsd: args.previousTotalUsd,
      newTotalUsd: args.newTotalUsd,
      changeNote: args.changeNote,
      reason: args.reason ?? "approved",
      requestNote: args.requestNote,
      portalUrl:
        portal.portal === "request" ? requestTrackingUrl(portal.token) : publicQuoteUrl(portal.token),
      managerName: args.invoice.managerName,
      managerEmail: args.invoice.managerEmail,
      ...(args.senderName ? { senderName: args.senderName } : {}),
    } satisfies QuoteUpdatedEmailProps,
  };
}

/**
 * Tell the client their quote changed and needs their decision: an approved
 * quote staff changed, our reply to the changes they asked for, or a revision
 * staff sent on their own.
 */
export async function scheduleQuoteUpdatedEmail(ctx: MutationCtx, args: QuoteUpdatedEmailArgs) {
  const email = await buildQuoteUpdatedEmail(ctx, args);
  if (email) await enqueueEmail(ctx, email);
}
