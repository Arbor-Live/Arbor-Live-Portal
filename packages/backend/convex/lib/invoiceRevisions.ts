import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  buildDocumentLines,
  recomputeInvoiceTotalsFromDocumentLines,
  toDocumentLineItem,
} from "./invoiceDocumentBuild";

export type InvoiceRevisionKind = Doc<"invoiceRevisions">["kind"];

/**
 * A quote as the client sees it: display quantities and amounts, and its
 * totals. With `terms`, it is a full copy (line notes, terms, the quote's
 * notes) that the client pages can be served from.
 */
export type InvoiceSnapshot = Pick<
  Doc<"invoiceRevisions">,
  "totalUsd" | "subtotalUsd" | "discountAmountUsd" | "lines" | "terms" | "quoteNotes"
>;

/** A snapshot that carries everything the client pages show. */
export type ClientCopySnapshot = InvoiceSnapshot & { terms: NonNullable<InvoiceSnapshot["terms"]> };

export function resolveInvoiceTermsIds(
  invoice: Pick<Doc<"invoices">, "termsIds" | "termsId">,
): Id<"invoiceTerms">[] {
  if (invoice.termsIds && invoice.termsIds.length > 0) return invoice.termsIds;
  if (invoice.termsId) return [invoice.termsId];
  return [];
}

/**
 * What a package line's printed note is made of, as a stable key: the note
 * itself names inventory types, so its wording changes when a type is renamed.
 */
function packageDetailKey(row: Doc<"invoiceLineItems">) {
  if (row.section !== "equipment_package") return undefined;
  const excluded = [...(row.excludedTypeIds ?? [])].sort();
  if (row.packageOriginalRateUsd == null && row.packageExclusionDiscountUsd == null && excluded.length === 0) {
    return undefined;
  }
  return JSON.stringify([row.packageOriginalRateUsd ?? null, row.packageExclusionDiscountUsd ?? null, excluded]);
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/** The line fields `toDocumentLineItem` reads, so unsaved rows can be priced the same way. */
export type SnapshotSourceRow = Pick<
  Doc<"invoiceLineItems">,
  | "section"
  | "label"
  | "provider"
  | "quantity"
  | "rateUsd"
  | "amountUsd"
  | "equipmentQuantityBasis"
  | "memberCount"
  | "performanceHours"
  | "packageOriginalRateUsd"
  | "packageExclusionDiscountUsd"
>;

/**
 * Price rows the way the client portal and the PDF do (series quantities,
 * crew labels), so a snapshot's amounts match what the client saw.
 */
export function snapshotFromRows(
  rows: SnapshotSourceRow[],
  billableOccurrenceCount: number,
  discount: { discountType: "amount" | "percent"; discountValue: number },
): InvoiceSnapshot {
  const documentLines = rows.map((row) =>
    toDocumentLineItem(row as Doc<"invoiceLineItems">, billableOccurrenceCount),
  );
  const totals = recomputeInvoiceTotalsFromDocumentLines(documentLines, discount);
  return {
    totalUsd: totals.totalUsd,
    subtotalUsd: totals.subtotalUsd,
    discountAmountUsd: totals.discountAmountUsd,
    lines: documentLines.map((line) => ({
      section: line.section,
      label: line.label,
      quantity: line.quantity,
      ...(line.quantityDetail ? { quantityDetail: line.quantityDetail } : {}),
      rateUsd: line.rateUsd,
      amountUsd: line.amountUsd,
    })),
  };
}

/** A quote created from an event has no lines stored until the editor saves the ones its link fills in. */
export async function hasStoredLines(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  const firstLine = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoiceId))
    .first();
  return firstLine !== null;
}

/** The invoice as currently saved: a full copy of what the client would see. */
export async function snapshotInvoice(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
): Promise<ClientCopySnapshot> {
  const rows = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoice._id))
    .take(500);
  const { lineItems, totals } = await buildDocumentLines(ctx, invoice, rows);
  return {
    totalUsd: totals.totalUsd,
    subtotalUsd: totals.subtotalUsd,
    discountAmountUsd: totals.discountAmountUsd,
    lines: lineItems.map((line, index) =>
      withoutUndefined({
        section: line.section,
        label: line.label,
        quantity: line.quantity,
        quantityDetail: line.quantityDetail,
        rateUsd: line.rateUsd,
        amountUsd: line.amountUsd,
        provider: line.provider,
        detailNote: line.detailNote,
        notes: rows[index]!.notes,
        memberCount: line.memberCount,
        performanceHours: line.performanceHours,
        crewSource: line.crewSource,
        detailKey: packageDetailKey(rows[index]!),
        needId: rows[index]!.section === "artist" ? rows[index]!.needId : undefined,
      }),
    ),
    terms: withoutUndefined({
      ids: resolveInvoiceTermsIds(invoice),
      additionalMarkdown: invoice.additionalTermsMarkdown,
    }),
    ...(invoice.notes ? { quoteNotes: invoice.notes } : {}),
  };
}

export async function recordInvoiceRevision(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  snapshot: InvoiceSnapshot,
  details: {
    kind: InvoiceRevisionKind;
    at: number;
    note?: string;
    actorName?: string;
    actorUserId?: string;
    recordedLate?: boolean;
  },
) {
  const last = await ctx.db
    .query("invoiceRevisions")
    .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
    .order("desc")
    .first();
  const number = (last?.number ?? 0) + 1;
  const note = details.note?.trim();
  const revisionId = await ctx.db.insert("invoiceRevisions", {
    invoiceId,
    number,
    kind: details.kind,
    ...snapshot,
    ...(note ? { note } : {}),
    ...(details.actorName ? { actorName: details.actorName } : {}),
    ...(details.actorUserId ? { actorUserId: details.actorUserId } : {}),
    ...(details.recordedLate ? { recordedLate: true } : {}),
    createdAt: details.at,
  });
  return { revisionId, number };
}

/**
 * Quotes approved before revisions existed have no record of what was
 * approved. Snapshot the quote as it stands now (before a change lands), so
 * the change can be shown against something, and mark it as recorded late.
 */
export async function ensureApprovedRevision(ctx: MutationCtx, invoice: Doc<"invoices">) {
  if (invoice.approvedRevisionId) return invoice.approvedRevisionId;
  if ((invoice.clientApprovalStatus ?? "pending") !== "approved") return undefined;
  const snapshot = await snapshotInvoice(ctx, invoice);
  const { revisionId } = await recordInvoiceRevision(ctx, invoice._id, snapshot, {
    kind: "approved",
    at: invoice.approvedAt ?? Date.now(),
    actorName: invoice.clientApprovalSignedName,
    recordedLate: true,
  });
  await ctx.db.patch(invoice._id, {
    approvedRevisionId: revisionId,
    approvedTotalUsd: snapshot.totalUsd,
  });
  return revisionId;
}

/** The newest revision, or null before the quote's first send, request or approval. */
export async function latestInvoiceRevision(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  return await ctx.db
    .query("invoiceRevisions")
    .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
    .order("desc")
    .first();
}

/** The kinds that record what the client was sent or agreed to. A change staff kept an approval for is neither. */
const CLIENT_FACING_REVISION_KINDS: ReadonlySet<InvoiceRevisionKind> = new Set([
  "sent",
  "reapproval_requested",
  "approved",
  "final",
]);

/** The newest version the client was sent or agreed to, or null when there is none. */
export async function latestClientFacingRevision(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  const newestFirst = ctx.db
    .query("invoiceRevisions")
    .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
    .order("desc");
  for await (const revision of newestFirst) {
    if (CLIENT_FACING_REVISION_KINDS.has(revision.kind)) return revision;
  }
  return null;
}

export async function latestClientFacingSnapshot(
  ctx: QueryCtx | MutationCtx,
  invoiceId: Id<"invoices">,
): Promise<InvoiceSnapshot | null> {
  const revision = await latestClientFacingRevision(ctx, invoiceId);
  if (!revision) return null;
  return {
    totalUsd: revision.totalUsd,
    subtotalUsd: revision.subtotalUsd,
    discountAmountUsd: revision.discountAmountUsd,
    lines: revision.lines,
    ...(revision.terms ? { terms: revision.terms } : {}),
    ...(revision.quoteNotes ? { quoteNotes: revision.quoteNotes } : {}),
  };
}

/**
 * The client's open change request, as a revision. Requests made before
 * revisions recorded them only live on the invoice; snapshot one the first
 * time it's needed, marked as recorded late, so replying to it never loses it.
 */
export async function ensureChangeRequestRevision(ctx: MutationCtx, invoice: Doc<"invoices">) {
  if (invoice.clientApprovalStatus !== "changes_requested") return null;
  const latest = await latestInvoiceRevision(ctx, invoice._id);
  if (latest?.kind === "changes_requested") return latest;
  const snapshot = await unrecordedRequestSnapshot(ctx, invoice);
  const { revisionId } = await recordInvoiceRevision(ctx, invoice._id, snapshot, {
    kind: "changes_requested",
    at: invoice.changesRequestedAt ?? Date.now(),
    note: invoice.clientApprovalNote,
    actorName: invoice.clientContactName,
    recordedLate: true,
  });
  return await ctx.db.get(revisionId);
}

/** What a change request from before revisions recorded them was about. */
async function unrecordedRequestSnapshot(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
  return (await latestClientFacingSnapshot(ctx, invoice._id)) ?? (await snapshotInvoice(ctx, invoice));
}

/** The total and note `ensureChangeRequestRevision` would have for the open change request, without recording it. */
export async function openChangeRequest(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
  if (invoice.clientApprovalStatus !== "changes_requested") return null;
  const latest = await latestInvoiceRevision(ctx, invoice._id);
  if (latest?.kind === "changes_requested") return { totalUsd: latest.totalUsd, note: latest.note };
  const { totalUsd } = await unrecordedRequestSnapshot(ctx, invoice);
  return { totalUsd, note: invoice.clientApprovalNote?.trim() || undefined };
}

/** Newest first. A quote goes back and forth a handful of times, so 50 is plenty. */
export async function listInvoiceRevisions(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  return await ctx.db
    .query("invoiceRevisions")
    .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
    .order("desc")
    .take(50);
}

/** When the invoice was first finalized, or null if it never was. Survives a reopen. */
export async function firstFinalizedAt(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  const revisions = await ctx.db
    .query("invoiceRevisions")
    .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
    .take(50);
  return revisions.find((revision) => revision.kind === "final")?.createdAt ?? null;
}
