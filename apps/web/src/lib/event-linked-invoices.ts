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

/** A day of a booking, as far as starting its quote goes. */
type BookingDay = { _id: string; status: string; invoiceId?: string; sourceEventRequestId?: string };

/**
 * How a booking with no live invoice gets its quote. Days that came from a
 * booking request get it from the request, so the client tracks one quote.
 * Otherwise any day that isn't cancelled stands for the booking: the quote
 * links every day the old invoice (`replacedInvoiceId`, void or gone) left.
 */
export function bookingQuoteStart(
  days: readonly BookingDay[],
  replacedInvoiceId: string | undefined,
): { kind: "request"; requestId: string } | { kind: "create"; eventId: string } | null {
  const requestId = days.find((day) => day.sourceEventRequestId)?.sourceEventRequestId;
  if (requestId) return { kind: "request", requestId };
  const day = days.find(
    (candidate) =>
      candidate.status !== "cancelled" && (!candidate.invoiceId || candidate.invoiceId === replacedInvoiceId),
  );
  return day ? { kind: "create", eventId: day._id } : null;
}
