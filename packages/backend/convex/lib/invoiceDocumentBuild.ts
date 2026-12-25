import { normalizeCrewLineLabel } from "./normalizeCrewLineLabel";
import type { Doc, Id } from "../_generated/dataModel";
import type { InvoiceDocumentData } from "@arbor/invoice-document/types";
import {
  billingQuantityForEquipmentLine,
  isEquipmentSection,
  perOccurrencePullQuantity,
  resolveBillableOccurrenceCount,
} from "./invoiceSeries";
import type { MutationCtx, QueryCtx } from "../_generated/server";

export function toDocumentLineItem(
  row: Doc<"invoiceLineItems">,
  billableOccurrenceCount: number,
  packageExclusionLabels?: string[],
) {
  const basis = row.equipmentQuantityBasis;
  const isEquipment = isEquipmentSection(row.section);
  const billingQuantity = isEquipment
    ? billingQuantityForEquipmentLine(row.quantity, basis, billableOccurrenceCount)
    : row.quantity;
  const amountUsd = isEquipment
    ? Number((billingQuantity * Math.max(0, row.rateUsd)).toFixed(2))
    : row.amountUsd;

  let quantityDetail: string | undefined;
  if (isEquipment && basis === "per_occurrence" && billableOccurrenceCount > 1) {
    quantityDetail = `${row.quantity} per occurrence × ${billableOccurrenceCount}`;
  } else if (isEquipment && basis !== "per_occurrence" && billableOccurrenceCount > 1) {
    const { qty, remainder } = perOccurrencePullQuantity(
      row.quantity,
      basis,
      billableOccurrenceCount,
    );
    quantityDetail =
      remainder > 0
        ? `~${qty} per occurrence (${remainder} remainder)`
        : `~${qty} per occurrence`;
  } else if (
    (row.section === "artist" || row.section === "crew") &&
    row.memberCount !== undefined &&
    row.memberCount > 0 &&
    row.performanceHours !== undefined &&
    row.performanceHours > 0
  ) {
    const peopleLabel = row.memberCount === 1 ? "1 person" : `${row.memberCount} people`;
    const hoursLabel =
      row.performanceHours === 1 ? "1 hr" : `${row.performanceHours} hrs`;
    quantityDetail = `${peopleLabel} × ${hoursLabel}`;
  }

  let detailNote: string | undefined;
  if (
    row.section === "equipment_package" &&
    (row.packageOriginalRateUsd != null ||
      row.packageExclusionDiscountUsd != null ||
      (packageExclusionLabels && packageExclusionLabels.length > 0))
  ) {
    const parts: string[] = [];
    if (row.packageOriginalRateUsd != null) {
      parts.push(`Package price $${row.packageOriginalRateUsd.toFixed(2)}`);
    }
    if (packageExclusionLabels?.length) {
      parts.push(`Removed: ${packageExclusionLabels.join(", ")}`);
    }
    if (row.packageExclusionDiscountUsd != null && row.packageExclusionDiscountUsd > 0) {
      parts.push(`Exclusion discount −$${row.packageExclusionDiscountUsd.toFixed(2)}`);
    }
    detailNote = parts.join(" · ");
  }

  return {
    id: row._id,
    section: row.section,
    provider: row.provider,
    label: row.section === "crew" ? normalizeCrewLineLabel(row.label) : row.label,
    detailNote,
    quantity: billingQuantity,
    quantityDetail,
    rateUsd: row.rateUsd,
    amountUsd,
    memberCount:
      (row.section === "artist" || row.section === "crew") &&
      row.memberCount !== undefined &&
      row.memberCount > 0
        ? row.memberCount
        : undefined,
    performanceHours:
      (row.section === "artist" || row.section === "crew") &&
      row.performanceHours !== undefined &&
      row.performanceHours > 0
        ? row.performanceHours
        : undefined,
    crewSource:
      row.section === "crew" && row.crewSource === "manual" ? ("manual" as const) : undefined,
  };
}

function roundUsd(value: number) {
  return Number(value.toFixed(2));
}

type SectionAmount = { section: Doc<"invoiceLineItems">["section"]; amountUsd: number };

function sumLineAmountUsd(
  lineItems: SectionAmount[],
  matches: (section: Doc<"invoiceLineItems">["section"]) => boolean,
) {
  return roundUsd(lineItems.filter((line) => matches(line.section)).reduce((sum, line) => sum + line.amountUsd, 0));
}

/** Each section's subtotal, from display line items. */
export function sectionSubtotalsUsd(lineItems: SectionAmount[]) {
  return {
    equipmentSubtotalUsd: sumLineAmountUsd(lineItems, (section) => isEquipmentSection(section)),
    externalRentalsSubtotalUsd: sumLineAmountUsd(lineItems, (section) => section === "external_rental"),
    artistsSubtotalUsd: sumLineAmountUsd(lineItems, (section) => section === "artist"),
    crewSubtotalUsd: sumLineAmountUsd(lineItems, (section) => section === "crew"),
    feesSubtotalUsd: sumLineAmountUsd(lineItems, (section) => section === "fee"),
  };
}

/** Recompute section + invoice totals from display line items (billing qty × rate). */
export function recomputeInvoiceTotalsFromDocumentLines(
  lineItems: SectionAmount[],
  discount: { discountType: "amount" | "percent"; discountValue: number },
) {
  const {
    equipmentSubtotalUsd,
    externalRentalsSubtotalUsd,
    artistsSubtotalUsd,
    crewSubtotalUsd,
    feesSubtotalUsd,
  } = sectionSubtotalsUsd(lineItems);
  const subtotalUsd = roundUsd(
    equipmentSubtotalUsd +
      externalRentalsSubtotalUsd +
      artistsSubtotalUsd +
      crewSubtotalUsd +
      feesSubtotalUsd,
  );
  const discountAmountUsd =
    discount.discountType === "percent"
      ? roundUsd((subtotalUsd * Math.max(0, discount.discountValue)) / 100)
      : roundUsd(Math.max(0, discount.discountValue));
  const totalUsd = roundUsd(Math.max(0, subtotalUsd - discountAmountUsd));
  return {
    equipmentSubtotalUsd,
    externalRentalsSubtotalUsd,
    artistsSubtotalUsd,
    crewSubtotalUsd,
    feesSubtotalUsd,
    subtotalUsd,
    discountAmountUsd,
    totalUsd,
  };
}

/** Shown under an artist line no performer is booked for yet. */
export const ARTIST_ESTIMATE_NOTE = "Estimate — final once a performer is booked";

/**
 * Artist lines no performer is booked for yet: no act on the line, and no
 * outside act named on its position. Their price is an estimate.
 */
export async function listPendingArtistLineIds(
  ctx: QueryCtx | MutationCtx,
  lineItems: readonly Doc<"invoiceLineItems">[],
): Promise<Set<Id<"invoiceLineItems">>> {
  const out = new Set<Id<"invoiceLineItems">>();
  for (const row of lineItems) {
    if (row.section !== "artist" || row.organizationId?.trim()) continue;
    const slot = row.needId ? await ctx.db.get(row.needId) : null;
    if (slot?.externalArtistName?.trim()) continue;
    out.add(row._id);
  }
  return out;
}

/**
 * The quote's lines and totals as the PDF prints them: series quantities,
 * crew labels, package notes, and the estimate note on unbooked artist lines.
 */
export async function buildDocumentLines(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  lineItems: Doc<"invoiceLineItems">[],
) {
  const billableOccurrenceCount = await resolveBillableOccurrenceCount(ctx, invoice._id);
  const excludedTypeIds = Array.from(
    new Set(lineItems.flatMap((row) => row.excludedTypeIds ?? [])),
  );
  const excludedTypes = await Promise.all(excludedTypeIds.map((id) => ctx.db.get(id)));
  const excludedLabelById = new Map(
    excludedTypeIds.map((id, index) => {
      const type = excludedTypes[index];
      const label = type
        ? `${type.name}${type.model ? ` · ${type.model}` : ""}`
        : String(id);
      return [id, label] as const;
    }),
  );

  const pendingArtistLineIds = await listPendingArtistLineIds(ctx, lineItems);
  const documentLineItems = lineItems.map((row) => {
    const doc = toDocumentLineItem(
      row,
      billableOccurrenceCount,
      row.excludedTypeIds?.map((id) => excludedLabelById.get(id) ?? String(id)),
    );
    return pendingArtistLineIds.has(row._id) ? { ...doc, detailNote: ARTIST_ESTIMATE_NOTE } : doc;
  });
  const totals = recomputeInvoiceTotalsFromDocumentLines(documentLineItems, {
    discountType: invoice.discountType,
    discountValue: invoice.discountValue,
  });
  return { lineItems: documentLineItems, totals };
}

export async function buildInvoiceDocumentData(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  lineItems: Doc<"invoiceLineItems">[],
  digitalQuoteUrl?: string,
): Promise<InvoiceDocumentData> {
  const { lineItems: documentLineItems, totals } = await buildDocumentLines(ctx, invoice, lineItems);

  return {
    invoice: {
      invoiceNumber: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      managerName: invoice.managerName,
      managerEmail: invoice.managerEmail,
      clientGroupName: invoice.clientGroupName,
      clientContactName: invoice.clientContactName,
      clientEmail: invoice.clientEmail,
      clientPhone: invoice.clientPhone,
      clientApprovalStatus: invoice.clientApprovalStatus,
      isFinal: Boolean(invoice.billingFinalizedAt),
      paymentOpenEarly: Boolean(invoice.paymentOpenedEarlyAt),
      digitalQuoteUrl,
      ...totals,
      notes: invoice.notes,
    },
    lineItems: documentLineItems,
  };
}
