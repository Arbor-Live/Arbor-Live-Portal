import type { OptimisticLocalStore } from "convex/browser";
import type { FunctionReturnType } from "convex/server";
import { api, type Id } from "@/lib/convex-api";
import { pacificDateKey } from "@/lib/format";

type PaymentQueueRow = FunctionReturnType<typeof api.paymentProof.listByQueue>[number];
type PaymentQueue = "payment_pending" | "proof_no_receipt" | "payment_received" | "overdue";

function findRow(
  localStore: OptimisticLocalStore,
  invoiceId: Id<"invoices">,
): PaymentQueueRow | null {
  for (const entry of localStore.getAllQueries(api.paymentProof.listByQueue)) {
    if (!entry.value) continue;
    const found = entry.value.find((row) => row.invoiceId === invoiceId);
    if (found) return found;
  }
  return null;
}

/** The stored instant for a chosen day: now for today (or none), else midday Pacific on that day. */
function receivedAtFor(receivedDate: string | undefined, nowMs: number) {
  if (!receivedDate || receivedDate === pacificDateKey(nowMs)) return nowMs;
  const midday = Date.parse(`${receivedDate}T12:00:00-08:00`);
  return Number.isFinite(midday) ? midday : nowMs;
}

/** What the server returns for a paid invoice: nothing left to be late on. */
function paidFields(totalUsd: number) {
  return { isOverdue: false, lateFeeUsd: 0, daysPastDue: 0, amountDueUsd: totalUsd };
}

export function optimisticMarkPaymentReceived(
  localStore: OptimisticLocalStore,
  args: { invoiceId: Id<"invoices">; receivedDate?: string; amountUsd?: number; reference?: string },
) {
  const now = receivedAtFor(args.receivedDate, Date.now());
  const existing = findRow(localStore, args.invoiceId);

  if (existing) {
    const received: PaymentQueueRow = {
      ...existing,
      paymentReceivedAt: now,
      paymentReceivedAmountUsd: args.amountUsd,
      ...paidFields(existing.totalUsd),
    };

    for (const entry of localStore.getAllQueries(api.paymentProof.listByQueue)) {
      if (entry.value === undefined) continue;
      const queue = entry.args.queue as PaymentQueue;
      const without = entry.value.filter((row) => row.invoiceId !== args.invoiceId);

      if (queue === "payment_received") {
        localStore.setQuery(api.paymentProof.listByQueue, entry.args, [received, ...without]);
      } else {
        localStore.setQuery(api.paymentProof.listByQueue, entry.args, without);
      }
    }
  }

  // The Payments tab's board: the row moves to Received.
  for (const entry of localStore.getAllQueries(api.paymentProof.listPaymentsBoard)) {
    if (entry.value === undefined) continue;
    localStore.setQuery(api.paymentProof.listPaymentsBoard, entry.args, {
      ...entry.value,
      items: entry.value.items.map((item) =>
        item.row.invoiceId === args.invoiceId
          ? { group: "received" as const, row: { ...item.row, paymentReceivedAt: now, paymentReceivedAmountUsd: args.amountUsd, ...paidFields(item.row.totalUsd) } }
          : item,
      ),
    });
  }

  const details = localStore.getQuery(api.paymentProof.getByInvoiceId, {
    invoiceId: args.invoiceId,
  });
  // Unapproved quotes have no due date. Spreading that branch while forcing
  // status to payment_received fails the return type (dueAt must be a number).
  if (details && details.status !== "not_applicable") {
    localStore.setQuery(
      api.paymentProof.getByInvoiceId,
      { invoiceId: args.invoiceId },
      {
        ...details,
        status: "payment_received",
        paymentStage: "paid",
        paymentReceivedAt: now,
        paymentReceivedAmountUsd: args.amountUsd,
        paymentReceivedReference: args.reference,
        ...paidFields(details.totalUsd),
        canRecordProof: false,
      },
    );
  }
}
