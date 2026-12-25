"use client";

import { useMutation, useQuery } from "convex/react";
import { WarningIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { BookingMessages } from "@/components/email-threads/booking-messages";
import { InvoicePaymentStatusSection } from "@/components/financial/invoice-payment-status-section";
import { InvoiceQuoteApprovalDetails } from "@/components/financial/invoice-quote-approval-details";
import { FormSaveBar } from "@/components/forms";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatUsd } from "@/lib/format";
import { notify } from "@/lib/notify";
import { InvoiceEditorHeader } from "./invoice-editor-header";
import { InvoiceEventsCard } from "./invoice-events-card";
import { InvoiceLineItems } from "./invoice-line-items";
import { InvoiceRequestSummary } from "./invoice-request-summary";
import { InvoiceSummaryRail } from "./invoice-summary-rail";
import { InvoiceTermsCard } from "./invoice-terms-card";
import { ApprovedChangeDialog } from "./approved-change-dialog";
import { InvoiceVersionsCard } from "./invoice-versions-card";
import { useInvoiceDraft, type InvoiceDraft } from "./use-invoice-draft";

/**
 * The quote / invoice editor (`/dashboard/ops-center/invoices/[id]` and
 * `/new`). Reads like the document it produces: header and client workflow on
 * top, one line-items table, and a summary rail with the total. State lives in
 * `useInvoiceDraft`; each section edits its own rows.
 */
export function InvoiceEditor({
  invoiceId,
  initialIssueDate,
}: {
  invoiceId?: Id<"invoices">;
  initialIssueDate?: string;
}) {
  const draft = useInvoiceDraft({ invoiceId, initialIssueDate });
  const lookupId = draft.activeInvoiceId ?? invoiceId;
  const sourceRequest = useQuery(
    api.eventRequests.getByLinkedInvoiceId,
    lookupId ? { invoiceId: lookupId } : "skip",
  );
  const { activeInvoiceId, invoice } = draft;
  const approvedTotalUsd =
    invoice?.clientApprovalStatus === "approved" ? (invoice.approvedTotalUsd ?? invoice.totalUsd) : null;

  return (
    <div className="mx-auto max-w-7xl space-y-4 pb-24" data-testid="invoice-editor">
      <InvoiceEditorHeader draft={draft} sourceRequest={sourceRequest} />

      <InvoiceEditorAlerts draft={draft} />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start">
        <div className="min-w-0 space-y-4">
          {sourceRequest ? <InvoiceRequestSummary request={sourceRequest} /> : null}
          <InvoiceEventsCard draft={draft} />
          <InvoiceLineItems draft={draft} />
          <InvoiceTermsCard draft={draft} />
          <InvoiceVersionsCard draft={draft} />
          {activeInvoiceId && invoice ? (
            <InvoiceQuoteApprovalDetails
              key={[
                invoice.clientIsPaymentSubmitter,
                invoice.paymentSubmitterEmail,
                invoice.paymentSubmitterName,
                invoice.payingPartyNotifiedAt,
                invoice.clientApprovalStatus,
                invoice.clientApprovalSignedName,
              ].join(":")}
              invoiceId={activeInvoiceId}
              invoice={invoice}
            />
          ) : null}
          {activeInvoiceId && invoice && (invoice.clientApprovalStatus ?? "pending") === "approved" ? (
            <InvoicePaymentStatusSection invoiceId={activeInvoiceId} />
          ) : null}
          {activeInvoiceId ? <BookingMessages record={{ invoiceId: activeInvoiceId }} /> : null}
        </div>
        <InvoiceSummaryRail draft={draft} />
      </div>

      <FormSaveBar
        tier="C"
        // An edit after a save puts the form ahead of it again: that is unsaved, not "Saved".
        saveStatus={draft.isDraftDirty && draft.saveStatus === "saved" ? "idle" : draft.saveStatus}
        saveError={draft.saveError}
        isDirty={draft.isDraftDirty}
        isSubmitting={draft.saving || draft.saveStatus === "saving"}
        saveLabel="Save"
        onSave={() => void draft.persistDraft(true)}
        onRetry={() => void draft.persistDraft(true)}
        summary={
          <div className="flex items-end gap-4">
            {approvedTotalUsd != null && draft.isDraftDirty ? (
              <div>
                <p className="text-xs text-muted-foreground">Approved</p>
                <p className="font-semibold tabular-nums text-muted-foreground">{formatUsd(approvedTotalUsd)}</p>
              </div>
            ) : null}
            <div>
              <p className="text-xs text-muted-foreground">{draft.isDraftDirty ? "Draft total" : "Total"}</p>
              <p className="font-semibold tabular-nums">{formatUsd(draft.draftTotals.totalUsd)}</p>
            </div>
          </div>
        }
      />
      <ApprovedChangeDialog draft={draft} />
    </div>
  );
}

/** Things to deal with before sending: an approved quote being edited, stale series counts, uneven splits. */
function InvoiceEditorAlerts({ draft }: { draft: InvoiceDraft }) {
  const recalculateSeriesEquipmentLines = useMutation(api.invoices.recalculateSeriesEquipmentLines);
  const { invoice, isDraftDirty, activeInvoiceId } = draft;

  async function recalculate() {
    if (!activeInvoiceId) return;
    try {
      await recalculateSeriesEquipmentLines({ id: activeInvoiceId });
      notify.success("Recalculated billed equipment totals.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not recalculate equipment totals."));
    }
  }

  const warnings: React.ReactNode[] = [];
  if (invoice?.clientApprovalStatus === "approved" && isDraftDirty) {
    const approvedTotal = invoice.approvedTotalUsd ?? invoice.totalUsd;
    const moved = Math.abs(draft.draftTotals.totalUsd - approvedTotal) >= 0.005;
    warnings.push(
      <span key="approved">
        This quote is approved, and these changes aren&apos;t saved.
        {moved
          ? ` They'd move it from ${formatUsd(approvedTotal)} to ${formatUsd(draft.draftTotals.totalUsd)}.`
          : ""}{" "}
        When you save, you&apos;ll choose whether to send it back to the client for approval or keep the approval.
      </span>,
    );
  } else if (invoice && isDraftDirty && !draft.autosaveEnabled) {
    // A quote sent before versions kept a full copy has none to show the client, so its saves go live.
    warnings.push(
      <span key="sent">
        {draft.send?.sentNumber != null
          ? "The client has this quote, so changes don't save until you click Save. They stay private until you send a revised quote."
          : "The client can see this quote, so changes don't save until you click Save."}
      </span>,
    );
  }
  if (draft.seriesOccurrenceStale) {
    warnings.push(
      <span key="series" className="flex flex-wrap items-center gap-2">
        Billable occurrence count changed ({invoice?.billableOccurrenceCountAtSave} → {draft.billableOccurrenceCount}).
        Recalculate equipment totals to refresh billed amounts.
        {activeInvoiceId ? (
          <Button type="button" variant="outline" size="sm" onClick={() => void recalculate()}>
            Recalculate now
          </Button>
        ) : null}
      </span>,
    );
  }
  if (isDraftDirty) {
    for (const warning of draft.divisionWarnings) warnings.push(<span key={warning}>{warning}</span>);
  }
  if (warnings.length === 0) return null;

  return (
    <Alert className="border-status-amber-500/40 bg-status-amber-500/10 text-status-amber-700 dark:text-status-amber-300">
      <WarningIcon aria-hidden />
      <AlertDescription className="space-y-1 text-status-amber-700 dark:text-status-amber-300">
        {warnings.map((warning, index) => (
          <div key={index}>{warning}</div>
        ))}
      </AlertDescription>
    </Alert>
  );
}
