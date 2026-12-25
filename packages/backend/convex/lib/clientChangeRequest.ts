import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { latestInvoiceRevision } from "./invoiceRevisions";

export const clientApprovalStatusValue = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("changes_requested"),
);

export const clientChangeRequestValue = v.object({
  note: v.string(),
  requestedAt: v.number(),
  requestedByName: v.optional(v.string()),
});

export type ClientChangeRequest = {
  note: string;
  requestedAt: number;
  requestedByName?: string;
};

/**
 * What the client asked for while their change request is still open, else
 * null. Read from the `changes_requested` revision, since that is the record
 * that survives staff's reply; requests made before revisions existed only
 * live on the invoice.
 */
export async function openClientChangeRequest(
  ctx: QueryCtx,
  invoice: Doc<"invoices">,
): Promise<ClientChangeRequest | null> {
  if (invoice.status === "void" || invoice.clientApprovalStatus !== "changes_requested") return null;
  const latest = await latestInvoiceRevision(ctx, invoice._id);
  if (latest?.kind === "changes_requested") {
    return {
      note: latest.note ?? invoice.clientApprovalNote ?? "",
      requestedAt: latest.createdAt,
      ...(latest.actorName ? { requestedByName: latest.actorName } : {}),
    };
  }
  return {
    note: invoice.clientApprovalNote ?? "",
    requestedAt: invoice.changesRequestedAt ?? invoice.updatedAt,
    ...(invoice.clientContactName ? { requestedByName: invoice.clientContactName } : {}),
  };
}
