import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolvePortalTokenForInvoice } from "./paymentProof";
import { isQuoteSent } from "./quoteSendState";

/**
 * A quote the client was never sent has no link to hand out (emails carry
 * none), but staff share one by copying it: that copy is the quote's first
 * send. The page confirms and calls `markSharedByLink`, and until then the
 * link opens nothing. Not offered while a change request is open, which a
 * bare link can't answer.
 */
function linkToShareUnsentQuote(invoice: Doc<"invoices">) {
  if (invoice.sourceEventRequestId || !invoice.publicApprovalToken || isQuoteSent(invoice)) return null;
  if (invoice.clientApprovalStatus === "changes_requested") return null;
  return { token: invoice.publicApprovalToken, portal: "quote" as const };
}

/**
 * The client link staff can copy for a quote: the request portal for a quote
 * that came from a request, else the quote page. Null when there is no live
 * link to give (a void quote, an expired link, a request with no portal).
 */
export async function clientPortalPathForInvoice(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<{ path: string; portal: "request" | "quote" } | null> {
  if (invoice.status === "void") return null;
  const portal = (await resolvePortalTokenForInvoice(ctx, invoice)) ?? linkToShareUnsentQuote(invoice);
  if (!portal) return null;
  if (portal.portal === "quote") {
    // The public quote page refuses booking-request quotes and expired links.
    if (invoice.sourceEventRequestId) return null;
    const expiresAt = invoice.publicApprovalTokenExpiresAt;
    if (expiresAt !== undefined && expiresAt < Date.now()) return null;
  }
  const token = encodeURIComponent(portal.token);
  return {
    portal: portal.portal,
    path: portal.portal === "request" ? `/request/track/${token}` : `/event/${token}`,
  };
}
