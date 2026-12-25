import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { EVENT_TIMEZONE } from "../email/constants";
import { appError } from "./errors";
import {
  computeLateFeeSummary,
  getPaymentDueAt,
  isSubmissionActive,
} from "./invoicePaymentStatus";
import { isQuoteSent } from "./quoteSendState";
import { isRequestPublicTokenExpired } from "./requestToken";
import { dateTimeFormat } from "@arbor/format";

export const PAYMENT_PROOF_REMINDER_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;

export type PaymentProofMethod = "assu_epay" | "ijournal" | "granted_transfer";

type PaymentProofInvoice = Pick<
  Doc<"invoices">,
  "approvedAt" | "clientApprovalStatus" | "billingFinalizedAt" | "paymentOpenedEarlyAt"
>;

export const paymentProofMethodValue = {
  assu_epay: "assu_epay" as const,
  ijournal: "ijournal" as const,
  granted_transfer: "granted_transfer" as const,
};

function formatZonedDateTime(ms: number, timezone: string) {
  const formatter = dateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    dayKey: `${get("year")}-${get("month")}-${get("day")}`,
    hour: Number(get("hour")),
    minute: Number(get("minute")),
  };
}

export function zonedLocalTimeToUtcMs(
  dayKey: string,
  hour: number,
  minute: number,
  timezone: string = EVENT_TIMEZONE,
) {
  const [year, month, day] = dayKey.split("-").map(Number);
  let lo = Date.UTC(year, month - 1, day - 1, 0, 0, 0);
  let hi = Date.UTC(year, month - 1, day + 1, 23, 59, 59);

  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const zoned = formatZonedDateTime(mid, timezone);
    const target = `${dayKey} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    const actual = `${zoned.dayKey} ${String(zoned.hour).padStart(2, "0")}:${String(zoned.minute).padStart(2, "0")}`;
    if (actual < target) lo = mid + 1;
    else hi = mid;
  }

  return lo;
}

/**
 * Payment opens with the final invoice, after the event, not at approval: an
 * approved quote is an estimate until hours are final. Staff can open it early
 * for a deposit (`paymentOpenedEarlyAt`). Null while it's still an estimate.
 */
export function getPaymentProofOpensAt(invoice: PaymentProofInvoice): number | null {
  if ((invoice.clientApprovalStatus ?? "pending") !== "approved") return null;
  const opens = [invoice.billingFinalizedAt, invoice.paymentOpenedEarlyAt].filter(
    (value): value is number => value != null,
  );
  return opens.length ? Math.min(...opens) : null;
}

export function isPaymentProofOpen(nowMs: number, invoice: PaymentProofInvoice) {
  const opensAt = getPaymentProofOpensAt(invoice);
  return opensAt != null && nowMs >= opensAt;
}

/** Approved, but still an estimate: payment waits for the final invoice. */
export function isAwaitingFinalInvoice(invoice: PaymentProofInvoice) {
  return (invoice.clientApprovalStatus ?? "pending") === "approved" && getPaymentProofOpensAt(invoice) == null;
}

const PAYMENT_PROOF_HELP =
  "If you have any questions, contact your event manager or arborlive@stanford.edu.";

function paymentProofReferenceError(message: string): never {
  throw new Error(`${message} ${PAYMENT_PROOF_HELP}`);
}

export function normalizePaymentReference(method: PaymentProofMethod, raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Payment reference is required.");

  if (method === "assu_epay") {
    const digits = trimmed.replace(/^#/, "");
    if (!/^\d+$/.test(digits)) {
      paymentProofReferenceError(
        "Enter the ASSU ePay payment number as shown in the example (e.g. 24278).",
      );
    }
    return digits;
  }

  if (method === "granted_transfer") {
    const normalized = trimmed.toUpperCase();
    if (/^GT-[A-Z0-9]+$/.test(normalized)) return normalized;
    if (/^[A-Z]+-/.test(normalized)) {
      paymentProofReferenceError(
        'You submitted the incorrect payment type in GrantEd. Resubmit using the "Group Transfer" option under the "Transfers" tab (codes look like GT-XXXXXX).',
      );
    }
    paymentProofReferenceError(
      "Enter the GrantEd Group Transfer code as shown in the example (e.g. GT-XXXXXX).",
    );
  }

  // Accept the Unicode ij ligature some systems display (ĳ / Ĳ).
  const ijournal = trimmed.replace(/^[ĳĲ]/u, "ij");
  const match = /^ij(\d+)$/i.exec(ijournal);
  if (match) return `ij${match[1]}`;
  if (ijournal.includes("-")) {
    paymentProofReferenceError(
      "We do not accept PTAs as proof of payment. Payment must be submitted, and you must provide an iJournal number (e.g. ij2251454).",
    );
  }
  paymentProofReferenceError(
    "Enter an iJournal number in the form ij followed by digits (e.g. ij2251454).",
  );
}

export function paymentMethodLabel(method: PaymentProofMethod) {
  switch (method) {
    case "assu_epay":
      return "ASSU ePay";
    case "ijournal":
      return "iJournal transfer";
    case "granted_transfer":
      return "GrantEd Group Transfer to VSO #5001";
  }
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function resolvePaymentSubmitterEmail(invoice: Pick<
  Doc<"invoices">,
  "clientIsPaymentSubmitter" | "clientEmail" | "paymentSubmitterEmail"
>) {
  if (invoice.clientIsPaymentSubmitter) {
    return normalizeFinanceContactEmail(invoice.clientEmail);
  }
  return normalizeFinanceContactEmail(invoice.paymentSubmitterEmail);
}

export function normalizeFinanceContactEmail(raw: string | undefined) {
  const trimmed = raw?.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (!isValidEmail(trimmed)) appError("EMAIL_INVALID", "Email address is invalid.");
  return trimmed;
}

export async function getActivePaymentProofSubmission(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
) {
  const active = await ctx.db
    .query("eventPaymentProofSubmissions")
    .withIndex("by_eventId_and_status", (q) => q.eq("eventId", eventId).eq("status", "active"))
    .take(5);
  if (active.length > 0) return active[0];

  const legacy = await ctx.db
    .query("eventPaymentProofSubmissions")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(20);
  return legacy.find((row) => isSubmissionActive(row)) ?? null;
}

/** Proof belongs to the invoice, so a follow-up quote does not collide with the original event's submission. */
export async function getActivePaymentProofSubmissionForInvoice(
  ctx: QueryCtx | MutationCtx,
  invoiceId: Id<"invoices">,
) {
  const rows = await ctx.db
    .query("eventPaymentProofSubmissions")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .take(20);
  let active: (typeof rows)[number] | null = null;
  for (const row of rows) {
    if (!isSubmissionActive(row)) continue;
    if (!active || row.submittedAt > active.submittedAt) active = row;
  }
  return active;
}

export function resolvePaymentProofFlags(args: {
  invoice: PaymentProofInvoice;
  nowMs: number;
  hasActiveSubmission: boolean;
  paymentReceived: boolean;
}) {
  const approved = (args.invoice.clientApprovalStatus ?? "pending") === "approved";
  const open = isPaymentProofOpen(args.nowMs, args.invoice);
  return {
    eligible: approved,
    canSubmit: open && !args.hasActiveSubmission && !args.paymentReceived,
    opensAt: getPaymentProofOpensAt(args.invoice),
  };
}

/** @deprecated Use getActivePaymentProofSubmission */
export async function getPaymentProofSubmissionForEvent(
  ctx: QueryCtx | MutationCtx,
  eventId: Id<"events">,
) {
  return await getActivePaymentProofSubmission(ctx, eventId);
}

export async function loadPaymentProofState(
  ctx: QueryCtx,
  invoice: Doc<"invoices">,
  linkedEvent: Doc<"events"> | null,
) {
  const now = Date.now();
  const activeSubmission = await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id);
  const paymentReceived = Boolean(invoice.paymentReceivedAt);
  const flags = resolvePaymentProofFlags({
    invoice,
    nowMs: now,
    hasActiveSubmission: Boolean(activeSubmission),
    paymentReceived,
  });
  const dueAt = getPaymentDueAt(invoice, linkedEvent);
  // No due date clock while it's still an estimate: nothing can be paid yet.
  const lateFee =
    flags.eligible && flags.opensAt != null ? computeLateFeeSummary(dueAt, now) : null;

  return {
    eligible: flags.eligible,
    canSubmit: flags.canSubmit,
    opensAt: flags.opensAt,
    /** Approved estimate: payment opens with the final invoice after the event. */
    awaitingFinalInvoice: isAwaitingFinalInvoice(invoice) && !paymentReceived,
    paymentReceived,
    lateFee: lateFee
      ? {
          dueAt: lateFee.dueAt,
          lateFeeUsd: lateFee.lateFeeUsd,
          isOverdue: lateFee.isOverdue,
          weeksUntilLateFee: lateFee.weeksUntilLateFee,
        }
      : null,
    submission: activeSubmission
      ? {
          paymentMethod: activeSubmission.paymentMethod,
          paymentReference: activeSubmission.paymentReference,
          financeContactEmail: activeSubmission.financeContactEmail,
          submittedAt: activeSubmission.submittedAt,
        }
      : null,
  };
}

export async function submitPaymentProof(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  linkedEvent: Doc<"events"> | null,
  args: {
    paymentMethod: PaymentProofMethod;
    paymentReference: string;
    /**
     * Staff recording proof by hand (the client paid another way) may do so on
     * an estimate. Clients, through their portal token, may not.
     */
    allowBeforePaymentOpens?: boolean;
  },
) {
  if ((invoice.clientApprovalStatus ?? "pending") !== "approved") {
    throw new Error("Payment proof can be submitted after the quote is approved.");
  }
  if (!args.allowBeforePaymentOpens && !isPaymentProofOpen(Date.now(), invoice)) {
    throw new Error(
      "Payment isn't open yet. Your approved quote is an estimate; we'll send the final invoice after the event.",
    );
  }

  if (invoice.paymentReceivedAt) {
    throw new Error("Payment has already been marked as received.");
  }

  const existing = await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id);
  if (existing) throw new Error("Payment proof has already been submitted for this invoice.");

  const paymentReference = normalizePaymentReference(args.paymentMethod, args.paymentReference);
  const financeContactEmail = resolvePaymentSubmitterEmail(invoice);
  const now = Date.now();

  const submissionId = await ctx.db.insert("eventPaymentProofSubmissions", {
    ...(linkedEvent ? { eventId: linkedEvent._id } : {}),
    invoiceId: invoice._id,
    paymentMethod: args.paymentMethod,
    paymentReference,
    financeContactEmail,
    status: "active",
    submittedAt: now,
    createdAt: now,
  });

  return { submissionId, paymentReference, financeContactEmail };
}

export async function resolvePortalTokenForInvoice(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
) {
  if (invoice.sourceEventRequestId) {
    const request = await ctx.db.get(invoice.sourceEventRequestId);
    if (request?.publicToken) {
      if (isRequestPublicTokenExpired(request)) return null;
      return { token: request.publicToken, portal: "request" as const };
    }
  }
  // An unsent quote's link doesn't open, so it is never handed out.
  if (invoice.publicApprovalToken && isQuoteSent(invoice)) {
    return { token: invoice.publicApprovalToken, portal: "quote" as const };
  }
  return null;
}
