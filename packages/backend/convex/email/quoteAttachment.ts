import type { Id } from "../_generated/dataModel";

export type QuoteAttachmentPayload = {
  invoiceId?: Id<"invoices">;
  invoiceNumber?: string;
  /** Opt-in for templates other than `booking_quote_ready`, which always carries the quote. */
  attachQuote?: boolean;
  /** A reply's quote: its client's address when the reply was written (`quoteClientEmail`), checked before the PDF goes out. */
  quoteClientEmail?: string;
};

/** The name of the quote PDF this email carries, or null when it carries none. */
export function quoteAttachmentFilename(email: { template: string; payload: unknown }) {
  const payload = email.payload as QuoteAttachmentPayload | null;
  if (email.template !== "booking_quote_ready" && payload?.attachQuote !== true) return null;
  return `${payload?.invoiceNumber ?? "quote"}.pdf`;
}
