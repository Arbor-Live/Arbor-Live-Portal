import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { latestClientFacingRevision, snapshotInvoice, type ClientCopySnapshot } from "./invoiceRevisions";

/** A recorded version's lines as the lineup has them now (see `lineupChanges`). */
function linesAsLineupHasThem(revision: Doc<"invoiceRevisions">) {
  const changes = new Map((revision.lineupChanges ?? []).map((change) => [change.line, change]));
  return revision.lines.map((line, index) => {
    const change = changes.get(index);
    if (!change) return line;
    return {
      ...line,
      ...(change.needId ? { needId: change.needId } : {}),
      ...(change.label !== undefined ? { label: change.label } : {}),
    };
  });
}

/**
 * The version the client is deciding on: the newest one they were sent, with
 * what the lineup has changed about its artist lines since. Null when the
 * quote is served live instead:
 * - that version predates full copies (it holds amounts only), or
 * - the quote is approved. Every change to an approved quote already needs a
 *   decision that records a version, so live is what they agreed to.
 *   `evenIfApproved` asks what the copy would be once the approval is reset.
 */
export async function loadSentQuoteCopy(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  options: { evenIfApproved?: boolean } = {},
): Promise<(ClientCopySnapshot & { number: number }) | null> {
  if (!options.evenIfApproved && (invoice.clientApprovalStatus ?? "pending") === "approved") return null;
  const revision = await latestClientFacingRevision(ctx, invoice._id);
  if (!revision?.terms) return null;
  return {
    number: revision.number,
    totalUsd: revision.totalUsd,
    subtotalUsd: revision.subtotalUsd,
    discountAmountUsd: revision.discountAmountUsd,
    lines: linesAsLineupHasThem(revision),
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
  const sent = await loadSentQuoteCopy(ctx, invoice, options);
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
 * Keep the client's copy in step with a lineup change, which is not a quote
 * edit: it must never read as an unsent change or hold up an approval. The
 * version's own `lines` stay as recorded; what changed is kept beside them.
 * `change` gets the lines as the lineup has them now and returns them changed.
 */
async function applyLineupChange(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  change: (lines: ReturnType<typeof linesAsLineupHasThem>) => ReturnType<typeof linesAsLineupHasThem>,
) {
  const revision = await latestClientFacingRevision(ctx, invoiceId);
  if (!revision?.terms) return;
  const next = change(linesAsLineupHasThem(revision));
  const lineupChanges = next.flatMap((line, index) => {
    const recorded = revision.lines[index]!;
    const needId = line.needId !== recorded.needId ? line.needId : undefined;
    const label = line.label !== recorded.label ? line.label : undefined;
    return needId === undefined && label === undefined
      ? []
      : [{ line: index, ...(needId ? { needId } : {}), ...(label !== undefined ? { label } : {}) }];
  });
  await ctx.db.patch(revision._id, { lineupChanges: lineupChanges.length > 0 ? lineupChanges : undefined });
}

/**
 * The lineup renamed an artist line: an act was booked on its position, or
 * left it. The line is found by its position, never by its name: two open
 * lines share a name, and a line added since the send has no place in that
 * version.
 */
export async function recordLineupNameOnSentCopy(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  needId: Id<"eventArtistNeeds">,
  label: string,
) {
  await applyLineupChange(ctx, invoiceId, (lines) =>
    lines.map((line) => (line.needId === needId ? { ...line, label } : line)),
  );
}

/**
 * Two acts changed places on the lineup, and their invoice lines went with
 * them: each line now stands for the other position. The same exchange on the
 * client's copy keeps every line as it was sent, and lets a later booking on
 * either position find the right one.
 */
export async function swapPositionsOnSentCopy(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  needA: Id<"eventArtistNeeds">,
  needB: Id<"eventArtistNeeds">,
) {
  await applyLineupChange(ctx, invoiceId, (lines) =>
    lines.map((line) =>
      line.needId === needA ? { ...line, needId: needB } : line.needId === needB ? { ...line, needId: needA } : line,
    ),
  );
}

/**
 * A save gave a live artist line its lineup position after the quote was
 * sent: the event was linked later, or an act was removed and added back.
 * The sent line that stands for the same thing takes the position too, so a
 * booking on it is found. That is an artist line with the same name and
 * amounts whose own position is empty or no longer on any live line; when
 * several match they are interchangeable, and the first is taken. With no
 * match the line was really edited, and nothing is recorded.
 */
export async function recordPositionOnSentCopy(
  ctx: MutationCtx,
  line: Pick<Doc<"invoiceLineItems">, "invoiceId" | "label" | "quantity" | "rateUsd" | "amountUsd">,
  needId: Id<"eventArtistNeeds">,
) {
  const liveLines = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", line.invoiceId))
    .take(500);
  const livePositions = new Set(liveLines.map((live) => live.needId));
  await applyLineupChange(ctx, line.invoiceId, (lines) => {
    if (lines.some((sent) => sent.needId === needId)) return lines;
    const match = lines.findIndex(
      (sent) =>
        sent.section === "artist" &&
        sent.label === line.label &&
        sent.quantity === line.quantity &&
        sent.rateUsd === line.rateUsd &&
        sent.amountUsd === line.amountUsd &&
        (!sent.needId || !livePositions.has(sent.needId)),
    );
    return match < 0 ? lines : lines.map((sent, index) => (index === match ? { ...sent, needId } : sent));
  });
}
