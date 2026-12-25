import type { Tone } from "@/components/page-header";

/**
 * Where an invoice sits, from not sent to paid, as one value. Derived from
 * whether the client has the quote, their approval and the payment status the
 * list query resolves, so every surface (list, side panel, filter chips)
 * agrees. `draft` is a quote the client hasn't been sent.
 */
export type InvoiceLifecycle =
  | "draft"
  | "awaiting_approval"
  | "changes_requested"
  | "estimate"
  | "ready_to_finalize"
  | "payment_pending"
  | "proof_received"
  | "past_due"
  | "overdue"
  | "paid"
  | "void";

export const LIFECYCLE_OPTIONS: { value: InvoiceLifecycle; label: string }[] = [
  { value: "draft", label: "Not sent" },
  { value: "awaiting_approval", label: "Awaiting approval" },
  { value: "changes_requested", label: "Changes requested" },
  { value: "estimate", label: "Approved estimate" },
  { value: "ready_to_finalize", label: "Ready to finalize" },
  { value: "payment_pending", label: "Payment pending" },
  { value: "proof_received", label: "Payment proof received" },
  { value: "past_due", label: "Past due" },
  { value: "overdue", label: "Overdue" },
  { value: "paid", label: "Paid" },
  { value: "void", label: "Void" },
];

const LIFECYCLE_TONES: Record<InvoiceLifecycle, Tone> = {
  draft: "neutral",
  awaiting_approval: "blue",
  changes_requested: "amber",
  estimate: "emerald",
  ready_to_finalize: "amber",
  payment_pending: "blue",
  proof_received: "amber",
  past_due: "amber",
  overdue: "rose",
  paid: "emerald",
  void: "neutral",
};

export function invoiceLifecycle(invoice: {
  status: string;
  /**
   * The server's `quoteSentAt`: null while the client has never been sent the
   * quote. Undefined when the server doesn't say (a tab newer than it), and
   * the status field decides as it used to.
   */
  sentAt?: number | null;
  clientApprovalStatus?: string;
  /** The stage the current page reads (it includes "past_due"). */
  paymentStage?: InvoiceLifecycle | null;
  /** The stage the previous frontend bundle reads; kept for it, never read first here. */
  paymentStatus?: InvoiceLifecycle | null;
}): InvoiceLifecycle {
  if (invoice.status === "void") return "void";
  // Like the editor's pill: a quote the client doesn't have is "Not sent",
  // even with a change request still open on it (it was withdrawn). A sent
  // quote may still be `draft` in the status field if it was shared before
  // sends were recorded, so the status only decides when the server doesn't
  // say (a tab newer than it).
  const unsent = invoice.sentAt === undefined ? invoice.status === "draft" : invoice.sentAt === null;
  if (unsent) return "draft";
  const stage = invoice.paymentStage ?? invoice.paymentStatus;
  if (stage) return stage;
  if (invoice.clientApprovalStatus === "changes_requested") return "changes_requested";
  return "awaiting_approval";
}

export function lifecycleLabel(lifecycle: InvoiceLifecycle) {
  return LIFECYCLE_OPTIONS.find((option) => option.value === lifecycle)?.label ?? lifecycle;
}

/**
 * The stage as the list shows it: past due and overdue carry the days since the
 * due date ("Past due · 12 days"). Past due runs from the day after the due
 * date until late fees start, which is when it becomes overdue.
 */
export function lifecycleStatusText(lifecycle: InvoiceLifecycle, daysPastDue: number) {
  const label = lifecycleLabel(lifecycle);
  if ((lifecycle === "past_due" || lifecycle === "overdue") && daysPastDue > 0) {
    return `${label} · ${daysPastDue} day${daysPastDue === 1 ? "" : "s"}`;
  }
  return label;
}

/** A `?stage=` link target: the invoice list opened on one stage. */
export function invoiceStageHref(stage: InvoiceLifecycle) {
  return `/dashboard/ops-center/invoices?stage=${stage}`;
}

/** The stage a `?stage=` URL param names, or null for anything else. */
export function parseStageParam(value: string | null): InvoiceLifecycle | null {
  return LIFECYCLE_OPTIONS.find((option) => option.value === value)?.value ?? null;
}

export function lifecycleTone(lifecycle: InvoiceLifecycle): Tone {
  return LIFECYCLE_TONES[lifecycle];
}

export type InvoiceGroupId = "needs_you" | "waiting" | "closed";

/** The list's groups, in workflow order: what Arbor has to do first. */
export const INVOICE_GROUPS: {
  id: InvoiceGroupId;
  label: string;
  description: string;
  stages: InvoiceLifecycle[];
}[] = [
  {
    id: "needs_you",
    label: "Needs you",
    description:
      "Quotes to send, changes to make, final invoices to send after events, proof to verify, and late payments to chase.",
    stages: ["draft", "changes_requested", "ready_to_finalize", "proof_received", "past_due", "overdue"],
  },
  {
    id: "waiting",
    label: "Waiting on the client",
    description:
      "Sent for approval, approved and waiting for the event (payment opens with the final invoice), or waiting on payment.",
    stages: ["awaiting_approval", "estimate", "payment_pending"],
  },
  {
    id: "closed",
    label: "Closed",
    description: "Paid or void.",
    stages: ["paid", "void"],
  },
];
