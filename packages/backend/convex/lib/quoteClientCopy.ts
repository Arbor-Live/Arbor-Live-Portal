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
    ...(revision.quoteNotes ? { quoteNotes: revision.quoteNotes } : {}),
  };
}

/**
 * What staff decide and a client would compare: the lines, the money, the
 * terms and the notes. Two things on an artist line follow the lineup, not a
 * quote edit, and are left out: its label (booking an act renames the line)
 * and its estimate note (gone once a performer is booked).
 */
function contentSignature(copy: ClientCopySnapshot) {
  return JSON.stringify({
    lines: copy.lines.map((line) => [
      line.section,
      line.section === "artist" ? null : line.label,
      line.quantity,
      line.quantityDetail ?? null,
      line.rateUsd,
      line.amountUsd,
      line.provider ?? null,
      line.notes ?? null,
      line.section === "artist" ? null : (line.detailNote ?? null),
    ]),
    totals: [copy.subtotalUsd, copy.discountAmountUsd, copy.totalUsd],
    terms: [copy.terms.ids, copy.terms.additionalMarkdown ?? null],
    notes: copy.quoteNotes ?? null,
  });
}

/**
 * The quote as the client sees it. Before they approve, edits staff save stay
 * private until the next send: while such edits wait (`updatePending`), the
 * client is shown the last version sent. With nothing waiting the saved quote
 * is what they were sent, so it is served as it stands and lineup changes
 * (an act booked on an artist line) show without a resend. `sentNumber` is
 * the version they were last sent, or null when that predates full copies and
 * the quote is always served live.
 */
export async function loadClientQuoteCopy(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
  const live = await snapshotInvoice(ctx, invoice);
  const sent = await loadSentCopy(ctx, invoice);
  if (!sent) return { copy: live, sentNumber: null, updatePending: false };
  const { number, ...sentCopy } = sent;
  const updatePending = contentSignature(sentCopy) !== contentSignature(live);
  return { copy: updatePending ? sentCopy : live, sentNumber: number, updatePending };
}
