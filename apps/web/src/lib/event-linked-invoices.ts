/** An event's invoices as the event form holds them (`""` = no primary). */
export type LinkedInvoiceIds = { primaryInvoiceId: string; additionalInvoiceIds: string[] };

/**
 * The links after adding an invoice. With no primary yet it becomes the
 * primary, unless it joins as an extra: the event then bills on it without
 * becoming a day of that invoice's booking.
 */
export function addLinkedInvoice(
  current: LinkedInvoiceIds,
  invoiceId: string,
  as: "day" | "extra" = "day",
): LinkedInvoiceIds {
  if (!current.primaryInvoiceId && as === "day") {
    return { primaryInvoiceId: invoiceId, additionalInvoiceIds: current.additionalInvoiceIds };
  }
  return {
    primaryInvoiceId: current.primaryInvoiceId,
    additionalInvoiceIds: [...current.additionalInvoiceIds, invoiceId],
  };
}

/**
 * The links after removing an invoice. Removing the primary promotes the next
 * extra only when the caller allows it: an extra that already bills another
 * event would group the two into one booking, which is asked first instead.
 */
export function removeLinkedInvoice(
  current: LinkedInvoiceIds,
  invoiceId: string,
  promoteNext: boolean,
): LinkedInvoiceIds {
  if (invoiceId !== current.primaryInvoiceId) {
    return {
      primaryInvoiceId: current.primaryInvoiceId,
      additionalInvoiceIds: current.additionalInvoiceIds.filter((id) => id !== invoiceId),
    };
  }
  const [next, ...rest] = current.additionalInvoiceIds;
  return next && promoteNext
    ? { primaryInvoiceId: next, additionalInvoiceIds: rest }
    : { primaryInvoiceId: "", additionalInvoiceIds: current.additionalInvoiceIds };
}

/** The links after an extra takes over as primary; the old primary becomes the first extra. */
export function makePrimaryInvoice(current: LinkedInvoiceIds, invoiceId: string): LinkedInvoiceIds {
  if (invoiceId === current.primaryInvoiceId) return current;
  return {
    primaryInvoiceId: invoiceId,
    additionalInvoiceIds: [
      ...(current.primaryInvoiceId ? [current.primaryInvoiceId] : []),
      ...current.additionalInvoiceIds.filter((id) => id !== invoiceId),
    ],
  };
}
