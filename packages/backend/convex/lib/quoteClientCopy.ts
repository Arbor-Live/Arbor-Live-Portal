import type { Doc, Id } from "../_generated/dataModel";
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
 * terms and the notes. The printed detail note is left out: on an artist line
 * it follows the lineup (the estimate note goes once a performer is booked),
 * and on a package line it names inventory types, so `detailKey` stands in.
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
      line.detailKey ?? null,
    ]),
    totals: [copy.subtotalUsd, copy.discountAmountUsd, copy.totalUsd],
    terms: [copy.terms.ids, copy.terms.additionalMarkdown ?? null],
    notes: copy.quoteNotes ?? null,
  });
}

/**
 * The lineup renamed an artist line: an act was booked on its position, or
 * left it. That is not a quote edit, so the version the client was sent takes
 * the new name too and the rename never reads as an unsent change. The line
 * is found by its position, never by its name: two lines can share a name,
 * and a line added since the send has no place in that version.
 */
export async function renameArtistLineInSentCopy(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  needId: Id<"eventArtistNeeds">,
  label: string,
) {
  const revision = await latestClientFacingRevision(ctx, invoiceId);
  if (!revision?.terms) return;
  if (!revision.lines.some((line) => line.needId === needId && line.label !== label)) return;
  await ctx.db.patch(revision._id, {
    lines: revision.lines.map((line) => (line.needId === needId ? { ...line, label } : line)),
  });
}

/**
 * The quote as the client sees it. Before they approve, edits staff save stay
 * private until the next send: while such edits wait (`updatePending`), the
 * client is shown the last version sent. With nothing waiting the saved quote
 * is what they were sent, so it is served as it stands. `sentNumber` is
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
