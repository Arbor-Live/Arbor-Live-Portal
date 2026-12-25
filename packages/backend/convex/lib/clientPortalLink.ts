import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { resolvePortalTokenForInvoice } from "./paymentProof";

export async function clientPortalPathForInvoice(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<{ path: string; portal: "request" | "quote" } | null> {
  const portal = await resolvePortalTokenForInvoice(ctx, invoice);
  if (!portal) return null;
  const token = encodeURIComponent(portal.token);
  return {
    portal: portal.portal,
    path: portal.portal === "request" ? `/request/track/${token}` : `/event/${token}`,
  };
}
