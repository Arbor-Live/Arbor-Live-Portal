"use client";

import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  activeFilters,
  FilterBar,
  matchesFilter,
  type FilterDefinition,
  type FilterState,
} from "@/components/filter-bar";
import { InvoiceSheet, invoiceIdParam } from "@/components/financial/invoice-sheet";
import { usePaymentActions } from "@/components/financial/payment-actions";
import { EmptyState, ListSummary, RowCell, RowGroup, RowMenu, RowText } from "@/components/list-page";
import { ListRow } from "@/components/list-row";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useSheetParam } from "@/hooks/use-sheet-param";
import { api } from "@/lib/convex-api";
import { formatDate, formatUsd } from "@/lib/format";
import { paymentDueBuckets } from "@/lib/payment-due-bucket";
import { receivedAmountText } from "@/lib/received-amount";

type BoardItem = FunctionReturnType<typeof api.paymentProof.listPaymentsBoard>["items"][number];
type BoardGroup = BoardItem["group"];

const GROUPS: { id: BoardGroup; label: string; description: string }[] = [
  {
    id: "proof",
    label: "Proof to verify",
    description: "The client says they paid. Check the reference, then mark it received or invalidate it.",
  },
  {
    id: "overdue",
    label: "Overdue",
    description: "30 or more days past due with no proof. Late fees are accruing.",
  },
  {
    id: "pending",
    label: "Waiting on payment",
    description: "Payment is open. Past due invoices show how many days; late fees start at 30.",
  },
  {
    id: "not_open",
    label: "Not open yet",
    description: "Approved, but still an estimate until the final invoice is sent. Nothing to collect yet.",
  },
  { id: "received", label: "Received", description: "Paid in the last 90 days." },
];

/** Groups that start collapsed: nothing here needs Arbor today. */
const COLLAPSED_BY_DEFAULT: BoardGroup[] = ["not_open", "received"];

const days = (count: number) => `${count} day${count === 1 ? "" : "s"}`;

const FILTERS: FilterDefinition[] = [
  {
    id: "due",
    label: "Due",
    options: [
      { value: "overdue", label: "Overdue" },
      { value: "past_due", label: "Past due" },
      { value: "soon", label: "Within 2 weeks" },
      { value: "later", label: "Later" },
    ],
  },
  {
    id: "receipt",
    label: "Receipt",
    single: true,
    options: [
      { value: "attached", label: "Receipt attached" },
      { value: "none", label: "No receipt" },
    ],
  },
];

/**
 * The back half of the invoice lifecycle: approved invoices from proof to
 * received, Arbor's turn first. Each group has one primary action; the side
 * panel has the rest.
 */
export function PaymentsBoard() {
  const board = useQuery(api.paymentProof.listPaymentsBoard, {});
  const payments = usePaymentActions();
  const [selectedId, setSelectedId] = useSheetParam("invoice");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FilterState>({});
  const [expanded, setExpanded] = useState<BoardGroup[]>([]);
  const [nowMs] = useState(() => Date.now());

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (board?.items ?? []).filter(({ row }) => {
      const due = paymentDueBuckets(row, nowMs);
      return (
        (!needle ||
          [row.invoiceNumber, row.eventTitle, row.clientContactName, row.clientEmail, row.submission?.paymentReference].some(
            (field) => field?.toLowerCase().includes(needle),
          )) &&
        matchesFilter(filters.due, due) &&
        matchesFilter(filters.receipt, row.hasReceipt ? "attached" : "none")
      );
    });
  }, [board, filters, nowMs, search]);

  const grouped = GROUPS.map((group) => ({
    ...group,
    items: shown.filter((item) => item.group === group.id),
  }));
  const count = (id: BoardGroup) => grouped.find((group) => group.id === id)?.items.length ?? 0;
  const owed = shown
    .filter((item) => item.group !== "received" && item.group !== "not_open")
    .reduce((sum, item) => sum + item.row.amountDueUsd, 0);
  const narrowed = Boolean(search.trim()) || Object.keys(activeFilters(filters)).length > 0;

  function primaryAction(item: BoardItem) {
    const { row } = item;
    const busy = payments.busyInvoiceId === row.invoiceId;
    if (item.group === "proof") {
      return (
        <Button type="button" size="sm" variant="outline" onClick={() => setSelectedId(row.invoiceId)}>
          Verify proof
        </Button>
      );
    }
    if (item.group === "not_open") return null;
    if (item.group === "received") {
      return row.hasReceipt ? null : (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => payments.pickReceipt(row.invoiceId)}>
          Attach receipt
        </Button>
      );
    }
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => payments.markReceived(row.invoiceId)}
      >
        Mark received
      </Button>
    );
  }

  return (
    <div className="space-y-4" data-testid="payments-board">
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Invoice, event, client, reference…"
        searchLabel="Search payments"
        filters={FILTERS}
        value={filters}
        onChange={setFilters}
      />

      {board === undefined ? (
        <div className="space-y-2">
          <Skeleton className="h-5 w-72" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <ListSummary testId="payments-summary" order="Groups in the order Arbor acts on them; soonest due first.">
            {count("proof")} to verify · {count("overdue")} overdue · {count("pending")} waiting
            {count("not_open") > 0 ? ` · ${count("not_open")} not open yet` : ""} · {formatUsd(owed)} still owed
          </ListSummary>
          {board.openTruncated || board.paidTruncated ? (
            <div
              className="space-y-1 border border-dashed px-3 py-2 text-sm text-muted-foreground"
              data-testid="payments-truncated"
            >
              {board.openTruncated ? (
                <p>
                  There are more open invoices than this tab reads. It shows the 500 oldest, so the newest ones aren&apos;t
                  listed here, and payment proof on them won&apos;t show up to verify.
                </p>
              ) : null}
              {board.paidTruncated ? (
                <p>
                  Showing the most recent received payments only; older ones from the last 90 days aren&apos;t listed.
                </p>
              ) : null}
            </div>
          ) : null}
          {shown.length === 0 ? (
            <EmptyState>
              {narrowed
                ? "No payments match this search and these filters."
                : "No approved invoices yet. Payments show up here once a client approves a quote."}
            </EmptyState>
          ) : (
            <div className="space-y-4">
              {grouped.map((group) => {
                const collapsed = COLLAPSED_BY_DEFAULT.includes(group.id) && !expanded.includes(group.id);
                if (group.items.length === 0 && group.id !== "proof") return null;
                return (
                  <RowGroup
                    key={group.id}
                    testId={`payment-group-${group.id}`}
                    className="border"
                    title={group.label}
                    count={group.items.length}
                    tone={
                      group.id === "proof"
                        ? group.items.length
                          ? "amber"
                          : "emerald"
                        : group.id === "overdue"
                          ? "rose"
                          : "neutral"
                    }
                    description={group.description}
                    aside={
                      COLLAPSED_BY_DEFAULT.includes(group.id) && group.items.length ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setExpanded((open) =>
                              open.includes(group.id) ? open.filter((id) => id !== group.id) : [...open, group.id],
                            )
                          }
                        >
                          {expanded.includes(group.id) ? "Hide" : "Show"}
                        </Button>
                      ) : null
                    }
                  >
                    {group.items.length === 0 ? (
                      <li className="px-3 py-3 text-sm text-muted-foreground">Nothing to verify. You&apos;re caught up.</li>
                    ) : collapsed ? null : (
                      group.items.map((item) => {
                        const { row } = item;
                        return (
                          <ListRow
                            key={row.invoiceId}
                            data-testid={`payment-row-${row.invoiceId}`}
                            onOpen={() => setSelectedId(row.invoiceId)}
                            stackActionsOnMobile
                            actions={
                              <>
                                <div className="flex shrink-0 justify-end md:w-36">{primaryAction(item)}</div>
                                <RowMenu label={`More for ${row.invoiceNumber}`}>
                                  <DropdownMenuItem onSelect={() => setSelectedId(row.invoiceId)}>Open details</DropdownMenuItem>
                                  {!row.paymentReceivedAt ? (
                                    <DropdownMenuItem onSelect={() => payments.markReceived(row.invoiceId)}>
                                      {row.paymentOpen ? "Mark received" : "Record payment anyway"}
                                    </DropdownMenuItem>
                                  ) : payments.canUndo ? (
                                    <DropdownMenuItem
                                      onSelect={() => void payments.undoReceived(row.invoiceId, row.invoiceNumber)}
                                    >
                                      Undo received
                                    </DropdownMenuItem>
                                  ) : null}
                                  {row.submission && !row.paymentReceivedAt ? (
                                    <DropdownMenuItem
                                      onSelect={() =>
                                        payments.requestInvalidate({
                                          submissionId: row.submission!.id,
                                          invoiceNumber: row.invoiceNumber,
                                        })
                                      }
                                    >
                                      Invalidate proof
                                    </DropdownMenuItem>
                                  ) : null}
                                  {row.submission || row.paymentReceivedAt ? (
                                    <DropdownMenuItem onSelect={() => payments.pickReceipt(row.invoiceId)}>
                                      {row.hasReceipt ? "Replace receipt" : "Attach receipt"}
                                    </DropdownMenuItem>
                                  ) : null}
                                </RowMenu>
                              </>
                            }
                          >
                            <RowText
                              wrapOnMobile
                              eyebrow={`Due ${formatDate(row.dueAt)} · ${row.clientContactName ?? row.clientEmail ?? "No contact"}`}
                              title={`${row.invoiceNumber} · ${row.eventTitle}`}
                              detail={
                                row.submission
                                  ? `${row.submission.paymentMethodLabel} · ${row.submission.paymentReference}`
                                  : row.paymentReceivedAt
                                    ? `Received ${formatDate(row.paymentReceivedAt)}${row.paymentReceivedAmountUsd != null ? ` · ${receivedAmountText(row.paymentReceivedAmountUsd, row.totalUsd)}` : ""}${row.hasReceipt ? " · receipt attached" : ""}`
                                    : !row.paymentOpen
                                      ? "Waiting on the final invoice"
                                      : row.isOverdue
                                        ? `Overdue · ${days(row.daysPastDue)} · no proof yet`
                                        : row.daysPastDue > 0
                                          ? `Past due · ${days(row.daysPastDue)} · late fees begin in ${row.weeksUntilLateFee} week${row.weeksUntilLateFee === 1 ? "" : "s"}`
                                          : "No proof yet"
                              }
                            />
                            {row.paymentOpen && row.isOverdue && row.lateFeeUsd > 0 ? (
                              <RowCell className="w-28" hideBelow="md">
                                <span className="text-destructive">+{formatUsd(row.lateFeeUsd)} late</span>
                              </RowCell>
                            ) : (
                              <RowCell className="w-28" hideBelow="md">
                                {""}
                              </RowCell>
                            )}
                            <RowCell>{formatUsd(row.totalUsd)}</RowCell>
                          </ListRow>
                        );
                      })
                    )}
                  </RowGroup>
                );
              })}
            </div>
          )}
        </>
      )}

      <InvoiceSheet
        invoiceId={invoiceIdParam(selectedId)}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        payments={payments}
      />
      {payments.elements}
    </div>
  );
}
