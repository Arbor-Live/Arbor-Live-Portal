import type { Doc } from "../_generated/dataModel";

type SendFields = Pick<
  Doc<"invoices">,
  | "status"
  | "statusBeforeVoid"
  | "clientReviewReadyAt"
  | "sourceEventRequestId"
  | "publicQuoteOpenCount"
  | "publicQuoteLastOpenedAt"
  | "approvedAt"
  | "createdAt"
>;

/**
 * When the client got this quote, or null while it is unsent. Every send
 * (email, request portal, shared link) sets `clientReviewReadyAt`, and a
 * withdraw clears it.
 *
 * Standalone quotes shared before sends were recorded have no such time. They
 * count as sent once published (`finalized`), approved, or once their link
 * was opened, so links clients already hold keep working. For those the time
 * is the best one on record, good for ordering only.
 *
 * A void quote answers for the state it would be restored to.
 */
export function quoteSentAt(invoice: SendFields): number | null {
  if (invoice.clientReviewReadyAt) return invoice.clientReviewReadyAt;
  if (invoice.sourceEventRequestId) return null;
  const status = invoice.status === "void" ? invoice.statusBeforeVoid : invoice.status;
  if (
    status === "finalized" ||
    invoice.approvedAt !== undefined ||
    (invoice.publicQuoteOpenCount ?? 0) > 0
  ) {
    return invoice.approvedAt ?? invoice.publicQuoteLastOpenedAt ?? invoice.createdAt;
  }
  return null;
}

export function isQuoteSent(invoice: SendFields) {
  return quoteSentAt(invoice) !== null;
}
