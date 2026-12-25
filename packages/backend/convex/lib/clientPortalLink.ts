import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolvePortalTokenForInvoice } from "./paymentProof";

export async function clientPortalPathForInvoice(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<{ path: string; portal: "request" | "quote" } | null> {
  if (invoice.status === "void") return null;
  const portal = await resolvePortalTokenForInvoice(ctx, invoice);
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
