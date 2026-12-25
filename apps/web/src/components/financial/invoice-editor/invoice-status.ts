import type { Tone } from "@/components/page-header";

export type InvoiceStatus = "draft" | "finalized" | "void";
export type ClientApprovalStatus = "pending" | "approved" | "changes_requested";

/**
 * Where a quote is with the client, as the status pill shows it. "Finalize"
 * is kept for the billing step after the event (`InvoiceBillingState`).
 */
export type QuoteSendStage = "not_sent" | "sent" | "void";

export const SEND_STAGE_LABELS: Record<QuoteSendStage, string> = {
  not_sent: "Not sent",
  sent: "Sent",
  void: "Void",
};

/**
 * `sentAt` is the server's `quoteSentAt`: null while the client has never been
 * sent the quote. Undefined means the server didn't say (this tab is newer
 * than it), and the status field decides as it used to.
 */
export function quoteSendStage(invoice: { status: InvoiceStatus }, sentAt: number | null | undefined): QuoteSendStage {
  if (invoice.status === "void") return "void";
  if (sentAt === undefined) return invoice.status === "finalized" ? "sent" : "not_sent";
  return sentAt !== null ? "sent" : "not_sent";
}

export function sendStageTone(stage: QuoteSendStage): Tone {
  if (stage === "sent") return "blue";
  if (stage === "void") return "rose";
  return "neutral";
}

export const CLIENT_APPROVAL_LABELS: Record<ClientApprovalStatus, string> = {
  pending: "Awaiting approval",
  approved: "Approved",
  changes_requested: "Changes requested",
};

export function clientApprovalTone(status: ClientApprovalStatus): Tone {
  if (status === "approved") return "emerald";
  if (status === "changes_requested") return "amber";
  return "neutral";
}
