import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getUserId, requireAdmin, requireArborInternalContext, requireAuth } from "./lib/auth";
import {
  computeDueStanding,
  computeLateFeeSummary,
  getPaymentDueAt,
  isPaymentOpen,
  isSubmissionActive,
  paymentMethodLabelForQueue,
} from "./lib/invoicePaymentStatus";
import { cleanReceivedAmountUsd, cleanReceivedReference, resolvePaymentReceivedAt } from "./lib/paymentReceived";
import { listEventsLinkedToInvoice } from "./lib/invoiceEvents";
import { computeInvoiceListPaymentStatus } from "./lib/invoiceListRows";
import { isRequestPublicTokenExpired } from "./lib/requestToken";
import {
  getActivePaymentProofSubmissionForInvoice,
  resolvePortalTokenForInvoice,
  submitPaymentProof,
} from "./lib/paymentProof";
import {
  schedulePaymentProofRejectedEmails,
  schedulePaymentProofSubmittedEmails,
} from "./email/paymentProofEmails";
import { enforceRateLimit, HOUR_MS } from "./rateLimit";

const paymentProofMethodArg = v.union(
  v.literal("assu_epay"),
  v.literal("ijournal"),
  v.literal("granted_transfer"),
);

const paymentQueueValue = v.union(
  v.literal("payment_received"),
  v.literal("proof_no_receipt"),
  v.literal("payment_pending"),
  v.literal("overdue"),
);

const paymentQueueRowValidator = v.object({
  invoiceId: v.id("invoices"),
  eventId: v.optional(v.id("events")),
  invoiceNumber: v.string(),
  eventTitle: v.string(),
  clientContactName: v.optional(v.string()),
  clientEmail: v.optional(v.string()),
  totalUsd: v.number(),
  dueAt: v.number(),
  lateFeeUsd: v.number(),
  isOverdue: v.boolean(),
  weeksUntilLateFee: v.number(),
  /** Days since the due date (day after = 1), 0 when not past due; counts before late fees start too. */
  daysPastDue: v.number(),
  /** False while it's still an estimate: nothing to collect until the final invoice. */
  paymentOpen: v.boolean(),
  /** The invoice total plus any late fee: what the client owes today. */
  amountDueUsd: v.number(),
  paymentReceivedAt: v.optional(v.number()),
  paymentReceivedAmountUsd: v.optional(v.number()),
  hasReceipt: v.boolean(),
  submission: v.optional(
    v.object({
      id: v.id("eventPaymentProofSubmissions"),
      paymentMethod: paymentProofMethodArg,
      paymentMethodLabel: v.string(),
      paymentReference: v.string(),
      financeContactEmail: v.optional(v.string()),
      submittedAt: v.number(),
    }),
  ),
});

const invoiceStageValue = v.union(
  v.literal("estimate"),
  v.literal("ready_to_finalize"),
  v.literal("payment_pending"),
  v.literal("proof_received"),
  v.literal("past_due"),
  v.literal("overdue"),
  v.literal("paid"),
);

const invoicePaymentDetailsValidator = v.object({
  invoiceId: v.id("invoices"),
  invoiceNumber: v.string(),
  /** Where the invoice stands, as the invoice list names it (`computeInvoiceListPaymentStatus`). */
  paymentStage: v.union(invoiceStageValue, v.null()),
  eventId: v.optional(v.id("events")),
  eventTitle: v.optional(v.string()),
  eventLinked: v.boolean(),
  eligible: v.boolean(),
  status: v.union(
    v.literal("not_applicable"),
    v.literal("payment_received"),
    v.literal("proof_submitted"),
    v.literal("payment_pending"),
    v.literal("overdue"),
  ),
  totalUsd: v.number(),
  dueAt: v.optional(v.number()),
  lateFeeUsd: v.number(),
  isOverdue: v.boolean(),
  daysPastDue: v.number(),
  paymentOpen: v.boolean(),
  amountDueUsd: v.number(),
  paymentReceivedAt: v.optional(v.number()),
  paymentReceivedAmountUsd: v.optional(v.number()),
  paymentReceivedReference: v.optional(v.string()),
  paymentUndoneAt: v.optional(v.number()),
  hasReceipt: v.boolean(),
  canRecordProof: v.boolean(),
  submission: v.optional(
    v.object({
      id: v.id("eventPaymentProofSubmissions"),
      paymentMethod: paymentProofMethodArg,
      paymentMethodLabel: v.string(),
      paymentReference: v.string(),
      financeContactEmail: v.optional(v.string()),
      submittedAt: v.number(),
    }),
  ),
  invalidatedSubmissions: v.array(
    v.object({
      id: v.id("eventPaymentProofSubmissions"),
      paymentMethodLabel: v.string(),
      paymentReference: v.string(),
      submittedAt: v.number(),
      invalidatedAt: v.optional(v.number()),
      invalidationNote: v.optional(v.string()),
    }),
  ),
});

const PAID_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

async function resolveInvoiceAndEventByQuoteToken(ctx: MutationCtx, token: string) {
  const invoice = await ctx.db
    .query("invoices")
    .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", token))
    .unique();
  if (!invoice) throw new Error("Quote not found.");
  if (invoice.sourceEventRequestId) throw new Error("Quote not found.");
  if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
    throw new Error("Quote not found.");
  }
  if (invoice.status === "void") throw new Error("Quote not found.");

  const linkedEvents = await listEventsLinkedToInvoice(ctx, invoice._id);
  return { invoice, linkedEvent: linkedEvents[0] ?? null };
}

async function resolveInvoiceAndEventByRequestToken(ctx: MutationCtx, token: string) {
  const request = await ctx.db
    .query("eventRequests")
    .withIndex("by_publicToken", (q) => q.eq("publicToken", token))
    .unique();
  if (!request?.linkedInvoiceId) throw new Error("Quote not found.");
  if (isRequestPublicTokenExpired(request)) throw new Error("This request link has expired.");

  const invoice = await ctx.db.get(request.linkedInvoiceId);
  if (!invoice || invoice.status === "void" || !invoice.clientReviewReadyAt) {
    throw new Error("Quote is not ready for review yet.");
  }

  const linkedEvents = await listEventsLinkedToInvoice(ctx, invoice._id);
  return { invoice, linkedEvent: linkedEvents[0] ?? null };
}

function includeInPaymentQueue(
  queue: "payment_received" | "proof_no_receipt" | "payment_pending" | "overdue",
  row: {
    isOverdue: boolean;
    paymentOpen: boolean;
    paymentReceivedAt?: number;
    submission?: unknown;
  },
) {
  if (queue === "payment_received") return Boolean(row.paymentReceivedAt);
  if (queue === "proof_no_receipt") return Boolean(row.submission) && !row.paymentReceivedAt;
  // Estimates aren't collectable yet, so they're in neither list.
  if (!row.paymentOpen || row.paymentReceivedAt) return false;
  if (queue === "overdue") return row.isOverdue;
  return !row.submission && !row.isOverdue;
}

async function buildPaymentQueueRow(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  event: Doc<"events"> | null,
  nowMs: number,
) {
  const details = await buildInvoicePaymentDetails(ctx, invoice, event, nowMs);
  if (!details.eligible) return null;

  return {
    invoiceId: invoice._id,
    ...(details.eventId ? { eventId: details.eventId } : {}),
    invoiceNumber: invoice.invoiceNumber,
    eventTitle: details.eventTitle ?? (invoice.clientGroupName?.trim() || invoice.invoiceNumber),
    clientContactName: invoice.clientContactName,
    clientEmail: invoice.clientEmail,
    totalUsd: details.totalUsd,
    dueAt: details.dueAt ?? nowMs,
    lateFeeUsd: details.lateFeeUsd,
    isOverdue: details.isOverdue,
    weeksUntilLateFee: details.dueAt
      ? computeLateFeeSummary(details.dueAt, nowMs).weeksUntilLateFee
      : 0,
    daysPastDue: details.daysPastDue,
    paymentOpen: details.paymentOpen,
    amountDueUsd: details.amountDueUsd,
    paymentReceivedAt: details.paymentReceivedAt,
    paymentReceivedAmountUsd: details.paymentReceivedAmountUsd,
    hasReceipt: details.hasReceipt,
    queue:
      details.status === "payment_received"
        ? ("payment_received" as const)
        : details.status === "proof_submitted"
          ? details.isOverdue
            ? ("overdue" as const)
            : ("proof_no_receipt" as const)
          : details.status === "overdue"
            ? ("overdue" as const)
            : ("payment_pending" as const),
    submission: details.submission,
  };
}

async function buildInvoicePaymentDetails(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  event: Doc<"events"> | null,
  nowMs: number,
) {
  const approved = (invoice.clientApprovalStatus ?? "pending") === "approved";
  const submissions = await ctx.db
    .query("eventPaymentProofSubmissions")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoice._id))
    .take(20);
  const invalidatedSubmissions = submissions
    .filter((row) => row.status === "invalidated")
    .sort((a, b) => (b.invalidatedAt ?? b.submittedAt) - (a.invalidatedAt ?? a.submittedAt))
    .slice(0, 5)
    .map((row) => ({
      id: row._id,
      paymentMethodLabel: paymentMethodLabelForQueue(row.paymentMethod),
      paymentReference: row.paymentReference,
      submittedAt: row.submittedAt,
      invalidatedAt: row.invalidatedAt,
      invalidationNote: row.invalidationNote,
    }));

  if (!approved) {
    return {
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      paymentStage: null,
      eventLinked: Boolean(event),
      eventId: event?._id,
      eventTitle: event?.title,
      eligible: false,
      status: "not_applicable" as const,
      totalUsd: invoice.totalUsd,
      dueAt: undefined,
      lateFeeUsd: 0,
      isOverdue: false,
      daysPastDue: 0,
      paymentOpen: false,
      amountDueUsd: invoice.totalUsd,
      paymentReceivedAt: invoice.paymentReceivedAt,
      paymentReceivedAmountUsd: invoice.paymentReceivedAmountUsd,
      paymentReceivedReference: invoice.paymentReceivedReference,
      paymentUndoneAt: invoice.paymentUndoneAt,
      hasReceipt: Boolean(invoice.paymentReceiptStorageFileId),
      canRecordProof: false,
      submission: undefined,
      invalidatedSubmissions,
    };
  }

  const activeSubmission = await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id);
  const dueAt = getPaymentDueAt(invoice, event, nowMs);
  const late = dueAt ? computeLateFeeSummary(dueAt, nowMs) : { lateFeeUsd: 0, isOverdue: false };
  const standing = computeDueStanding(invoice, event, nowMs);
  const paymentOpen = isPaymentOpen(invoice, activeSubmission);
  // Once paid there is nothing left to be late on, however long ago it was due.
  const paid = Boolean(invoice.paymentReceivedAt);
  const lateFeeUsd = paid ? 0 : late.lateFeeUsd;

  let status: "payment_received" | "proof_submitted" | "payment_pending" | "overdue";
  if (invoice.paymentReceivedAt) {
    status = "payment_received";
  } else if (activeSubmission) {
    status = late.isOverdue ? "overdue" : "proof_submitted";
  } else {
    status = late.isOverdue ? "overdue" : "payment_pending";
  }

  return {
    invoiceId: invoice._id,
    invoiceNumber: invoice.invoiceNumber,
    paymentStage: computeInvoiceListPaymentStatus({
      invoice,
      primaryEvent: event ?? undefined,
      hasActiveSubmission: Boolean(activeSubmission),
      nowMs,
    }).paymentStatus,
    eventLinked: Boolean(event),
    eventId: event?._id,
    eventTitle: event?.title,
    eligible: true,
    status,
    totalUsd: invoice.totalUsd,
    dueAt,
    lateFeeUsd,
    isOverdue: !paid && late.isOverdue,
    daysPastDue: paid ? 0 : standing.daysPastDue,
    paymentOpen,
    // Display and prefill only: whole cents so a sum like 100.02 + 50 doesn't print 150.01999999999998.
    amountDueUsd: Math.round((invoice.totalUsd + (paymentOpen ? lateFeeUsd : 0)) * 100) / 100,
    paymentReceivedAt: invoice.paymentReceivedAt,
    paymentReceivedAmountUsd: invoice.paymentReceivedAmountUsd,
    paymentReceivedReference: invoice.paymentReceivedReference,
    paymentUndoneAt: invoice.paymentUndoneAt,
    hasReceipt: Boolean(invoice.paymentReceiptStorageFileId),
    canRecordProof: !invoice.paymentReceivedAt && !activeSubmission,
    submission: activeSubmission
      ? {
          id: activeSubmission._id,
          paymentMethod: activeSubmission.paymentMethod,
          paymentMethodLabel: paymentMethodLabelForQueue(activeSubmission.paymentMethod),
          paymentReference: activeSubmission.paymentReference,
          financeContactEmail: activeSubmission.financeContactEmail,
          submittedAt: activeSubmission.submittedAt,
        }
      : undefined,
    invalidatedSubmissions,
  };
}

/**
 * Paid invoices read for the Received group; past it the board is marked
 * truncated. Each invoice costs a few index ranges, so this plus the open
 * rows (500) stays under Convex's 4,096 limit even with extra event links.
 */
const RECEIVED_BOARD_LIMIT = 200;
/** Paid invoices scanned, void and unapproved ones included, so skipped rows can't make the read unbounded. */
const RECEIVED_SCAN_LIMIT = 1000;

/**
 * Every invoice the Payments tab shows, once, with its payment queue: every
 * approved invoice still unpaid however old (`collectOpenReceivableRows`, the
 * same rows Insights counts as receivables), plus invoices paid in the last 90
 * days. The two never overlap, so each invoice appears once. The open read
 * runs oldest first, so when it stops the newest open invoices are the ones
 * missing (`openTruncated`); the paid read runs newest first, so when it stops
 * the oldest paid ones are (`paidTruncated`).
 */
export async function collectPaymentRows(ctx: QueryCtx, now: number) {
  const { rows, truncated: openTruncated } = await collectOpenReceivableRows(ctx, now);

  let paidCount = 0;
  let paidScanned = 0;
  let paidTruncated = false;
  for await (const invoice of ctx.db
    .query("invoices")
    .withIndex("by_paymentReceivedAt", (q) => q.gte("paymentReceivedAt", now - PAID_WINDOW_MS))
    .order("desc")) {
    if (paidScanned >= RECEIVED_SCAN_LIMIT) {
      paidTruncated = true;
      break;
    }
    paidScanned += 1;
    if (invoice.status === "void" || (invoice.clientApprovalStatus ?? "pending") !== "approved") continue;
    if (paidCount >= RECEIVED_BOARD_LIMIT) {
      paidTruncated = true;
      break;
    }
    paidCount += 1;
    const [event] = await listEventsLinkedToInvoice(ctx, invoice._id);
    const row = await buildPaymentQueueRow(ctx, invoice, event ?? null, now);
    if (row) rows.push(row);
  }
  return { rows, openTruncated, paidTruncated };
}

/** Unpaid invoices read for receivables. */
const RECEIVABLES_SCAN_LIMIT = 5000;
/**
 * Receivable rows built per query. Each costs a few index reads (linked
 * events, payment proof), so this keeps the query well under Convex's
 * 4,096 index-range limit; past it the result is marked truncated.
 */
const RECEIVABLE_ROWS_LIMIT = 500;

/**
 * Every approved, unpaid invoice with its payment queue, however old its
 * event: the Payments tab's open rows and Insights' receivables. Each row uses
 * the invoice's earliest linked event. Reads only approved, unpaid invoices
 * (`by_clientApprovalStatus_and_paymentReceivedAt`), up to the scan and row
 * limits.
 */
export async function collectOpenReceivableRows(ctx: QueryCtx, now: number) {
  const rows = [];
  let scanned = 0;
  let truncated = false;
  for await (const invoice of ctx.db
    .query("invoices")
    .withIndex("by_clientApprovalStatus_and_paymentReceivedAt", (q) =>
      q.eq("clientApprovalStatus", "approved").eq("paymentReceivedAt", undefined),
    )) {
    if (scanned >= RECEIVABLES_SCAN_LIMIT || rows.length >= RECEIVABLE_ROWS_LIMIT) {
      truncated = true;
      break;
    }
    scanned += 1;
    if (invoice.status === "void") continue;
    const [event] = await listEventsLinkedToInvoice(ctx, invoice._id);
    const row = await buildPaymentQueueRow(ctx, invoice, event ?? null, now);
    if (row && row.queue !== "payment_received") rows.push(row);
  }
  return { rows, truncated };
}

export const listByQueue = query({
  args: { queue: paymentQueueValue },
  returns: v.array(paymentQueueRowValidator),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const rows = (await collectPaymentRows(ctx, Date.now())).rows
      .filter((row) => includeInPaymentQueue(args.queue, row))
      .map(({ queue: _queue, ...publicRow }) => publicRow);
    rows.sort((a, b) => b.dueAt - a.dueAt);
    return rows;
  },
});

const paymentBoardGroupValue = v.union(
  v.literal("proof"),
  v.literal("overdue"),
  v.literal("pending"),
  v.literal("not_open"),
  v.literal("received"),
);

const paymentBoardItemValidator = v.object({ group: paymentBoardGroupValue, row: paymentQueueRowValidator });

async function buildPaymentBoard(ctx: QueryCtx) {
  const { rows, openTruncated, paidTruncated } = await collectPaymentRows(ctx, Date.now());
  const items = rows
    .map(({ queue: _queue, ...row }) => ({
      group: row.paymentReceivedAt
        ? ("received" as const)
        : row.submission
          ? ("proof" as const)
          : !row.paymentOpen
            ? ("not_open" as const)
            : row.isOverdue
              ? ("overdue" as const)
              : ("pending" as const),
      row,
    }))
    .sort((a, b) => a.row.dueAt - b.row.dueAt);
  return { items, openTruncated, paidTruncated };
}

/**
 * The Payments tab: every invoice in exactly one group, in the order Arbor
 * acts on them. Proof to verify comes first even when the invoice is also
 * overdue, because verifying it is what clears the overdue. Approved quotes
 * still waiting on the final invoice sit in "not open yet", not in pending.
 * `openTruncated` and `paidTruncated` say which bounded read hit its limit.
 */
export const listPaymentsBoard = query({
  args: {},
  returns: v.object({
    items: v.array(paymentBoardItemValidator),
    openTruncated: v.boolean(),
    paidTruncated: v.boolean(),
  }),
  handler: async (ctx) => {
    await requireArborInternalContext(ctx);
    return await buildPaymentBoard(ctx);
  },
});

/**
 * The same board as `listPaymentsBoard`, as the bare array the previous
 * frontend bundle reads: Convex deploys before the web build is promoted, and
 * open tabs would crash on a changed return shape. Remove once no bundle
 * from before `listPaymentsBoard` is live.
 */
export const listBoard = query({
  args: {},
  returns: v.array(paymentBoardItemValidator),
  handler: async (ctx) => {
    await requireArborInternalContext(ctx);
    // That bundle has no "not open yet" group, so it would drop those invoices; it files them as waiting.
    return (await buildPaymentBoard(ctx)).items.map((item) =>
      item.group === "not_open" ? { ...item, group: "pending" as const } : item,
    );
  },
});

export const getByInvoiceId = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.union(invoicePaymentDetailsValidator, v.null()),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) return null;
    const events = await listEventsLinkedToInvoice(ctx, args.invoiceId);
    const event = events[0] ?? null;
    return await buildInvoicePaymentDetails(ctx, invoice, event, Date.now());
  },
});

export const submitByQuoteToken = mutation({
  args: {
    token: v.string(),
    paymentMethod: paymentProofMethodArg,
    paymentReference: v.string(),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `paymentProofQuoteToken:${args.token}`, {
      limit: 10,
      windowMs: HOUR_MS,
    });
    await enforceRateLimit(ctx, "paymentProofSubmit:global", { limit: 120, windowMs: HOUR_MS });
    const { invoice, linkedEvent } = await resolveInvoiceAndEventByQuoteToken(ctx, args.token);
    const result = await submitPaymentProof(ctx, invoice, linkedEvent, {
      paymentMethod: args.paymentMethod,
      paymentReference: args.paymentReference,
    });

    await schedulePaymentProofSubmittedEmails(ctx, {
      invoice,
      event: linkedEvent,
      paymentMethod: args.paymentMethod,
      paymentReference: result.paymentReference,
      financeContactEmail: result.financeContactEmail,
      publicQuoteToken: args.token,
      portal: "quote",
    });

    return { ok: true as const };
  },
});

export const submitByRequestToken = mutation({
  args: {
    token: v.string(),
    paymentMethod: paymentProofMethodArg,
    paymentReference: v.string(),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `paymentProofRequestToken:${args.token}`, {
      limit: 10,
      windowMs: HOUR_MS,
    });
    await enforceRateLimit(ctx, "paymentProofSubmit:global", { limit: 120, windowMs: HOUR_MS });
    const { invoice, linkedEvent } = await resolveInvoiceAndEventByRequestToken(ctx, args.token);
    const result = await submitPaymentProof(ctx, invoice, linkedEvent, {
      paymentMethod: args.paymentMethod,
      paymentReference: args.paymentReference,
    });

    await schedulePaymentProofSubmittedEmails(ctx, {
      invoice,
      event: linkedEvent,
      paymentMethod: args.paymentMethod,
      paymentReference: result.paymentReference,
      financeContactEmail: result.financeContactEmail,
      publicQuoteToken: args.token,
      portal: "request",
    });

    return { ok: true as const };
  },
});

export const submitByInvoiceId = mutation({
  args: {
    invoiceId: v.id("invoices"),
    paymentMethod: paymentProofMethodArg,
    paymentReference: v.string(),
    sendNotificationEmails: v.optional(v.boolean()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("Invoice not found.");

    const linkedEvents = await listEventsLinkedToInvoice(ctx, args.invoiceId);
    const linkedEvent = linkedEvents[0] ?? null;

    const result = await submitPaymentProof(ctx, invoice, linkedEvent, {
      paymentMethod: args.paymentMethod,
      paymentReference: args.paymentReference,
      allowBeforePaymentOpens: true,
    });

    if (args.sendNotificationEmails !== false) {
      const portalInfo = await resolvePortalTokenForInvoice(ctx, invoice);
      if (portalInfo) {
        await schedulePaymentProofSubmittedEmails(ctx, {
          invoice,
          event: linkedEvent,
          paymentMethod: args.paymentMethod,
          paymentReference: result.paymentReference,
          financeContactEmail: result.financeContactEmail,
          publicQuoteToken: portalInfo.token,
          portal: portalInfo.portal,
        });
      }
    }

    return { ok: true as const };
  },
});

export const markPaymentReceived = mutation({
  args: {
    invoiceId: v.id("invoices"),
    /** Pacific day the money landed (YYYY-MM-DD); today when omitted. */
    receivedDate: v.optional(v.string()),
    amountUsd: v.optional(v.number()),
    /** Method and/or reference, free text. */
    reference: v.optional(v.string()),
    /** Payment isn't open yet (still an estimate): the caller has seen the warning and wants it recorded. */
    recordAnyway: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("Invoice not found.");
    if (invoice.paymentReceivedAt) throw new Error("This invoice is already marked received.");

    const activeSubmission = await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id);
    if (!args.recordAnyway && !isPaymentOpen(invoice, activeSubmission)) {
      throw new Error(
        "Payment isn't open yet because the final invoice hasn't been sent. Record it anyway if the client paid early.",
      );
    }

    const now = Date.now();
    await ctx.db.patch(args.invoiceId, {
      paymentReceivedAt: resolvePaymentReceivedAt(args.receivedDate, now),
      paymentReceivedByUserId: getUserId(user),
      paymentRecordedAt: now,
      paymentReceivedAmountUsd: cleanReceivedAmountUsd(args.amountUsd),
      paymentReceivedReference: cleanReceivedReference(args.reference),
      paymentUndoneAt: undefined,
      paymentUndoneByUserId: undefined,
      updatedAt: now,
    });
    return null;
  },
});

/**
 * Admins only: a mistaken "received" goes back to waiting on payment. The
 * receipt stays attached; the entered date, amount and reference are cleared,
 * and who undid it (and when) is kept on the invoice.
 */
export const undoPaymentReceived = mutation({
  args: { invoiceId: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAdmin(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("Invoice not found.");
    if (!invoice.paymentReceivedAt) throw new Error("This invoice isn't marked received.");

    const now = Date.now();
    await ctx.db.patch(args.invoiceId, {
      paymentReceivedAt: undefined,
      paymentReceivedByUserId: undefined,
      paymentRecordedAt: undefined,
      paymentReceivedAmountUsd: undefined,
      paymentReceivedReference: undefined,
      paymentUndoneAt: now,
      paymentUndoneByUserId: getUserId(user),
      updatedAt: now,
    });
    return null;
  },
});

/** Receipts are proof scans; anything larger means the wrong file was picked. */
const MAX_RECEIPT_BYTES = 25 * 1024 * 1024;

export const attachReceipt = mutation({
  args: {
    invoiceId: v.id("invoices"),
    storageFileId: v.id("_storage"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice) throw new Error("Invoice not found.");

    const metadata = await ctx.db.system.get(args.storageFileId);
    if (!metadata) throw new Error("Uploaded receipt was not found.");
    if (metadata.size > MAX_RECEIPT_BYTES) {
      throw new Error("Receipts must be 25 MB or smaller.");
    }

    await ctx.db.patch(args.invoiceId, {
      paymentReceiptStorageFileId: args.storageFileId,
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const generateReceiptUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    await requireArborInternalContext(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const invalidateSubmission = mutation({
  args: {
    submissionId: v.id("eventPaymentProofSubmissions"),
    note: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const submission = await ctx.db.get(args.submissionId);
    if (!submission) throw new Error("Submission not found.");
    if (!isSubmissionActive(submission)) {
      throw new Error("Only active submissions can be invalidated.");
    }

    const note = args.note.trim();
    if (!note) throw new Error("Please include a note explaining why the proof was invalidated.");

    const now = Date.now();
    await ctx.db.patch(args.submissionId, {
      status: "invalidated",
      invalidatedAt: now,
      invalidatedByUserId: getUserId(user),
      invalidationNote: note,
    });

    const invoice = await ctx.db.get(submission.invoiceId);
    const event = submission.eventId ? await ctx.db.get(submission.eventId) : null;
    if (invoice) {
      const portalInfo = await resolvePortalTokenForInvoice(ctx, invoice);
      if (portalInfo) {
        await schedulePaymentProofRejectedEmails(ctx, {
          invoice,
          event,
          note,
          invalidatedAt: now,
          publicQuoteToken: portalInfo.token,
          portal: portalInfo.portal,
        });
      }
    }
    return null;
  },
});
