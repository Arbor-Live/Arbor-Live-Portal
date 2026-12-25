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
