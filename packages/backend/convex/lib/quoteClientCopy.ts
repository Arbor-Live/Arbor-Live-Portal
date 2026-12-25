import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { latestClientFacingRevision, snapshotInvoice, type ClientCopySnapshot } from "./invoiceRevisions";

/**
 * The version the client is deciding on: the newest one they were sent, with
 * the names the lineup has given its artist lines since. Null when the quote
 * is served live instead:
 * - that version predates full copies (it holds amounts only), or
 * - the quote is approved. Every change to an approved quote already needs a
 *   decision that records a version, so live is what they agreed to.
 *   `evenIfApproved` asks what the copy would be once the approval is reset.
 */
async function loadSentCopy(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  options: { evenIfApproved?: boolean },
): Promise<(ClientCopySnapshot & { number: number }) | null> {
  if (!options.evenIfApproved && (invoice.clientApprovalStatus ?? "pending") === "approved") return null;
  const revision = await latestClientFacingRevision(ctx, invoice._id);
  if (!revision?.terms) return null;
  const lineupLabel = new Map((revision.lineupLabels ?? []).map((entry) => [entry.needId, entry.label]));
  return {
    number: revision.number,
    totalUsd: revision.totalUsd,
    subtotalUsd: revision.subtotalUsd,
    discountAmountUsd: revision.discountAmountUsd,
    lines: revision.lines.map((line) => {
      const label = line.needId ? lineupLabel.get(line.needId) : undefined;
      return label === undefined ? line : { ...line, label };
    }),
    terms: revision.terms,
    ...(revision.quoteNotes ? { quoteNotes: revision.quoteNotes } : {}),
  };
}

/**
 * What staff decide and a client would compare, in three parts. Like
 * `approvalContentSignature`, the lines are compared in any order: moving a
 * line isn't a change. Left out, because they follow something other than a
 * quote edit: the quantity detail (a day added to a series can reword it with
 * the same quantity and amount) and the printed detail note (on an artist
 * line it follows the lineup; on a package line `detailKey` stands in for it,
 * since the note names inventory types).
 */
function contentParts(copy: ClientCopySnapshot) {
  return {
    lines: JSON.stringify({
      lines: copy.lines
        .map((line) =>
          JSON.stringify([
            line.section,
            line.label,
            line.quantity,
            line.rateUsd,
            line.amountUsd,
            line.provider ?? null,
            line.notes ?? null,
            line.memberCount ?? null,
            line.performanceHours ?? null,
            line.detailKey ?? null,
          ]),
        )
        .sort(),
      totals: [copy.subtotalUsd, copy.discountAmountUsd, copy.totalUsd],
    }),
    terms: JSON.stringify([[...copy.terms.ids].sort(), copy.terms.additionalMarkdown ?? null]),
    notes: copy.quoteNotes ?? "",
  };
}

/**
 * The quote as the client sees it. Before they approve, edits staff save stay
 * private until the next send: while such edits wait (`updatePending`), the
 * client is shown the last version sent, and `pendingParts` says what differs.
 * With nothing waiting the saved quote is what they were sent, so it is served
 * as it stands. `sentNumber` is the version they were last sent, or null when
 * that predates full copies and the quote is always served live.
 */
export async function loadClientQuoteCopy(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  options: { evenIfApproved?: boolean } = {},
) {
  const live = await snapshotInvoice(ctx, invoice);
  const sent = await loadSentCopy(ctx, invoice, options);
  const nothingPending = { lines: false, terms: false, notes: false };
  if (!sent) return { copy: live, sentNumber: null, updatePending: false, pendingParts: nothingPending };
  const { number, ...sentCopy } = sent;
  const [sentParts, liveParts] = [contentParts(sentCopy), contentParts(live)];
  const pendingParts = {
    lines: sentParts.lines !== liveParts.lines,
    terms: sentParts.terms !== liveParts.terms,
    notes: sentParts.notes !== liveParts.notes,
  };
  const updatePending = pendingParts.lines || pendingParts.terms || pendingParts.notes;
  if (!updatePending) return { copy: live, sentNumber: number, updatePending, pendingParts };
  // The estimate note on an artist line follows the lineup, so it is always the current one.
  const liveNoteByNeed = new Map(live.lines.filter((line) => line.needId).map((line) => [line.needId, line.detailNote]));
  const lines = sentCopy.lines.map((line) => {
    if (line.section !== "artist" || !line.needId || !liveNoteByNeed.has(line.needId)) return line;
    return { ...line, detailNote: liveNoteByNeed.get(line.needId) };
  });
  return { copy: { ...sentCopy, lines }, sentNumber: number, updatePending, pendingParts };
}

/**
 * The lineup renamed an artist line: an act was booked on its position, or
 * left it. That is not a quote edit, so the client's copy takes the new name
 * too and the rename never reads as an unsent change. The line is found by
 * its position, never by its name: two open lines share a name, and a line
 * added since the send has no place in that version. The version's own
 * `lines` are left as recorded; the name is kept beside them.
 */
export async function recordLineupNameOnSentCopy(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  needId: Id<"eventArtistNeeds">,
  label: string,
) {
  const revision = await latestClientFacingRevision(ctx, invoiceId);
  if (!revision?.terms) return;
  const recorded = revision.lines.find((line) => line.needId === needId);
  if (!recorded) return;
  const others = (revision.lineupLabels ?? []).filter((entry) => entry.needId !== needId);
  const lineupLabels = recorded.label === label ? others : [...others, { needId, label }];
  await ctx.db.patch(revision._id, { lineupLabels: lineupLabels.length > 0 ? lineupLabels : undefined });
}
