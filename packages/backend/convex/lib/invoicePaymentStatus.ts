import type { Doc } from "../_generated/dataModel";
import { dateTimeFormat } from "@arbor/format";
import { EVENT_TIMEZONE, reminderDayKey } from "../email/constants";
import {
  getPaymentProofOpensAt,
  zonedLocalTimeToUtcMs,
  type PaymentProofMethod,
} from "./paymentProof";

export const LATE_FEE_USD_PER_MONTH = 25;
export const PAYMENT_GRACE_MONTH_MS = 30 * 24 * 60 * 60 * 1000;
/** Don't nag for payment proof until the due date is within this window. */
export const PAYMENT_PROOF_REMINDER_LEAD_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

export type PaymentQueue =
  | "payment_received"
  | "proof_no_receipt"
  | "payment_pending"
  | "overdue";

export type LateFeeSummary = {
  dueAt: number;
  lateFeeUsd: number;
  isOverdue: boolean;
  weeksUntilLateFee: number;
  monthsLate: number;
};

function parseDueDateString(dueDate: string, timezone: string) {
  const trimmed = dueDate.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  return zonedLocalTimeToUtcMs(trimmed, 9, 0, timezone);
}

/**
 * End of the due-date calendar day (Pacific), or null when no due date is set.
 * An invoice is "overdue" once this instant has passed. Parses at 9am then
 * adds 15h so the boundary lands on the midnight after the due day — a due
 * date that is still today is not yet overdue.
 */
export function invoiceDueEndMs(
  invoice: Pick<Doc<"invoices">, "dueDate">,
  timezone: string = EVENT_TIMEZONE,
): number | null {
  if (!invoice.dueDate) return null;
  const dueAt = parseDueDateString(invoice.dueDate, timezone);
  return dueAt == null ? null : dueAt + 15 * 60 * 60 * 1000;
}

/**
 * When payment is due. The invoice's due date always wins, even when it falls
 * before payment opened: it is the date the client sees on the invoice, so it
 * is what late fees count from. Without one, payment is due when it opens.
 */
export function getPaymentDueAt(
  invoice: Pick<
    Doc<"invoices">,
    "dueDate" | "approvedAt" | "clientApprovalStatus" | "billingFinalizedAt" | "paymentOpenedEarlyAt"
  >,
  event: Pick<Doc<"events">, "timezone"> | null | undefined,
  nowMs: number = Date.now(),
) {
  const timezone = event?.timezone || EVENT_TIMEZONE;
  const dueFromInvoice = invoice.dueDate ? parseDueDateString(invoice.dueDate, timezone) : null;
  if (dueFromInvoice != null) return dueFromInvoice;
  return getPaymentProofOpensAt(invoice) ?? nowMs;
}

/**
 * Whether clients can pay yet: payment opens with the final invoice (or early
 * for a deposit), and a submitted proof means it was open for that client.
 * The one gate for the queue, the list and "record anyway" on mark received.
 */
export function isPaymentOpen(
  invoice: Pick<Doc<"invoices">, "clientApprovalStatus" | "billingFinalizedAt" | "paymentOpenedEarlyAt">,
  activeSubmission: Pick<Doc<"eventPaymentProofSubmissions">, "status"> | null | undefined,
) {
  return getPaymentProofOpensAt(invoice) != null || isSubmissionActive(activeSubmission);
}

export type DueStanding = {
  /** `past_due` runs from the day after the due date until late fees start. */
  state: "not_due" | "past_due" | "overdue";
  /** Days since the due date, counting the day after it as day 1; 0 when not past due. */
  daysPastDue: number;
};

/**
 * The one meaning of past due and overdue, for every surface. Past due starts
 * the day after the due date; overdue starts when the first late fee does
 * (30 days after the due date, `computeLateFeeSummary`). An invoice with no due
 * date can only turn overdue, counted from when payment opened.
 */
export function computeDueStanding(
  invoice: Pick<
    Doc<"invoices">,
    "dueDate" | "approvedAt" | "clientApprovalStatus" | "billingFinalizedAt" | "paymentOpenedEarlyAt"
  >,
  event: Pick<Doc<"events">, "timezone"> | null | undefined,
  nowMs: number,
): DueStanding {
  const dueAt = getPaymentDueAt(invoice, event, nowMs);
  const dueEnd = invoiceDueEndMs(invoice, event?.timezone || EVENT_TIMEZONE);
  const timezone = event?.timezone || EVENT_TIMEZONE;
  const dayOrdinal = (ms: number) => {
    const [year, month, day] = reminderDayKey(ms, timezone).split("-").map(Number);
    return Date.UTC(year, month - 1, day) / DAY_MS;
  };
  // Calendar days, not 24-hour spans: a day can be 23 or 25 hours across DST.
  const daysSince = (at: number) => dayOrdinal(nowMs) - dayOrdinal(at) + 1;
  if (computeLateFeeSummary(dueAt, nowMs).isOverdue) {
    // With no due date the due moment is when payment opened, so that day is day 0.
    const daysPastDue = dueEnd != null ? daysSince(dueEnd) : dayOrdinal(nowMs) - dayOrdinal(dueAt);
    return { state: "overdue", daysPastDue };
  }
  if (dueEnd != null && nowMs > dueEnd) return { state: "past_due", daysPastDue: daysSince(dueEnd) };
  return { state: "not_due", daysPastDue: 0 };
}

/**
 * $25 for every full 30 days past due: the first fee lands 30 days after the
 * due date, which is also when the invoice turns overdue.
 */
export function computeLateFeeSummary(dueAt: number, nowMs: number = Date.now()): LateFeeSummary {
  const elapsed = Math.max(0, nowMs - dueAt);
  const monthsLate = Math.floor(elapsed / PAYMENT_GRACE_MONTH_MS);
  const lateFeeUsd = monthsLate * LATE_FEE_USD_PER_MONTH;
  const overdueStartsAt = dueAt + PAYMENT_GRACE_MONTH_MS;
  const isOverdue = monthsLate > 0;
  const weeksUntilLateFee =
    nowMs < overdueStartsAt ? Math.max(0, Math.ceil((overdueStartsAt - nowMs) / WEEK_MS)) : 0;

  return {
    dueAt,
    lateFeeUsd,
    isOverdue,
    weeksUntilLateFee,
    monthsLate,
  };
}

/**
 * Finalizing needs a new due date when the current one passed before payment
 * ever opened: the client couldn't have paid on time, and late fees count from
 * the due date. Re-finalizing an invoice the client could already pay (say,
 * after a discount) keeps its due date, so a late payer stays late.
 */
export function finalizeNeedsNewDueDate(args: {
  invoice: Pick<Doc<"invoices">, "dueDate" | "paymentOpenedEarlyAt">;
  /** When the invoice was first finalized, if ever; it may have been reopened since. */
  firstFinalizedAt: number | null;
  nowMs: number;
  timezone?: string;
}): boolean {
  const dueEnd = invoiceDueEndMs(args.invoice, args.timezone);
  if (dueEnd == null || dueEnd > args.nowMs) return false;
  const openedAt = [args.firstFinalizedAt, args.invoice.paymentOpenedEarlyAt].filter(
    (value): value is number => value != null,
  );
  return !openedAt.some((at) => at < dueEnd);
}

export function isSubmissionActive(
  submission: Pick<Doc<"eventPaymentProofSubmissions">, "status"> | null | undefined,
) {
  return submission != null && (submission.status ?? "active") === "active";
}

export function classifyPaymentQueue(args: {
  invoice: Doc<"invoices">;
  event: Doc<"events">;
  activeSubmission: Doc<"eventPaymentProofSubmissions"> | null;
  nowMs?: number;
}): PaymentQueue | null {
  const nowMs = args.nowMs ?? Date.now();
  if (args.invoice.status === "void") return null;
  if ((args.invoice.clientApprovalStatus ?? "pending") !== "approved") return null;

  if (args.invoice.paymentReceivedAt) return "payment_received";
  // Still an estimate: nothing to collect until the final invoice.
  if (!isPaymentOpen(args.invoice, args.activeSubmission)) return null;

  const dueAt = getPaymentDueAt(args.invoice, args.event);
  const late = computeLateFeeSummary(dueAt, nowMs);

  if (isSubmissionActive(args.activeSubmission)) {
    return late.isOverdue ? "overdue" : "proof_no_receipt";
  }

  return late.isOverdue ? "overdue" : "payment_pending";
}

export function paymentMethodLabelForQueue(method: PaymentProofMethod) {
  switch (method) {
    case "assu_epay":
      return "ASSU ePay";
    case "ijournal":
      return "iJournal";
    case "granted_transfer":
      return "GrantEd GT";
  }
}

export function isMondayInTimezone(nowMs: number, timezone: string = EVENT_TIMEZONE) {
  const weekday = dateTimeFormat("en-US", { timeZone: timezone, weekday: "short" }).format(new Date(nowMs));
  return weekday === "Mon";
}

export function shouldSendFirstPaymentProofReminder(
  nowMs: number,
  opensAtMs: number,
  timezone: string = EVENT_TIMEZONE,
) {
  if (nowMs < opensAtMs) return false;
  return reminderDayKey(opensAtMs, timezone) === reminderDayKey(nowMs, timezone);
}

export function shouldSendMondayPaymentProofReminder(
  nowMs: number,
  opensAtMs: number,
  timezone: string = EVENT_TIMEZONE,
) {
  if (nowMs < opensAtMs) return false;
  if (!isMondayInTimezone(nowMs, timezone)) return false;
  if (reminderDayKey(opensAtMs, timezone) === reminderDayKey(nowMs, timezone)) return false;
  return true;
}

/** True when due is overdue or fewer than 30 days remain until due. */
export function isWithinPaymentProofReminderLead(
  dueAtMs: number,
  nowMs: number = Date.now(),
) {
  return dueAtMs - nowMs < PAYMENT_PROOF_REMINDER_LEAD_MS;
}
