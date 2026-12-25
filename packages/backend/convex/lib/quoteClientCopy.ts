import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { latestClientFacingRevision, snapshotInvoice, type ClientCopySnapshot } from "./invoiceRevisions";

/**
 * The version the client is deciding on: the newest one they were sent. Null
 * when the quote is served live instead:
 * - that version predates full copies (it holds amounts only), or
 * - the quote is approved. Every change to an approved quote already needs a
 *   decision that records a version, so live is what they agreed to.
 */
async function loadSentCopy(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<(ClientCopySnapshot & { number: number }) | null> {
  if ((invoice.clientApprovalStatus ?? "pending") === "approved") return null;
  const revision = await latestClientFacingRevision(ctx, invoice._id);
  if (!revision?.terms) return null;
  return {
    number: revision.number,
    totalUsd: revision.totalUsd,
    subtotalUsd: revision.subtotalUsd,
    discountAmountUsd: revision.discountAmountUsd,
    lines: revision.lines,
    terms: revision.terms,
  };
}

/**
 * What a client would compare: the lines, the money and the terms. The
 * detail note is left out, since the estimate note on an artist line follows
 * the lineup, not the quote.
 */
function contentSignature(copy: ClientCopySnapshot) {
  return JSON.stringify({
    lines: copy.lines.map((line) => [
      line.section,
      line.label,
      line.quantity,
      line.quantityDetail ?? null,
      line.rateUsd,
      line.amountUsd,
      line.provider ?? null,
      line.notes ?? null,
    ]),
    totals: [copy.subtotalUsd, copy.discountAmountUsd, copy.totalUsd],
    terms: [copy.terms.ids, copy.terms.additionalMarkdown ?? null],
  });
}

/**
 * The quote as the client sees it. Before they approve, that is the last
 * version sent, so edits staff save stay private until the next send;
 * `updatePending` says such edits exist. `sentNumber` is that version's
 * number, or null when the quote is served live.
 */
export async function loadClientQuoteCopy(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
  const live = await snapshotInvoice(ctx, invoice);
  const sent = await loadSentCopy(ctx, invoice);
  if (!sent) return { copy: live, sentNumber: null, updatePending: false };
  const { number, ...copy } = sent;
  return {
    copy: copy as ClientCopySnapshot,
    sentNumber: number,
    updatePending: contentSignature(sent) !== contentSignature(live),
  };
}
