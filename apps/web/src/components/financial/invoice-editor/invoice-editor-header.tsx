"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  BuildingsIcon,
  CalendarBlankIcon,
  CalendarCheckIcon,
  CalendarDotsIcon,
  ChatTextIcon,
  CircleIcon,
  CopyIcon,
  EnvelopeSimpleIcon,
  FilePdfIcon,
  ProhibitIcon,
  RepeatIcon,
  TrashIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { AdminCascadeDeleteDialog } from "@/components/admin/admin-cascade-delete-dialog";
import { useInvoicePdfDownload } from "@/components/financial/invoice-pdf-download-button";
import type { SendAsArgs } from "@/components/email-threads/send-as-select";
import { SendQuoteToClientSheet } from "@/components/financial/send-quote-to-client-sheet";
import { useCopyClientLink } from "@/components/financial/use-share-quote-link";
import { FollowButton } from "@/components/booking-follow-button";
import { MetaItem, PageHeader, StatusPill, StatusPillSelect } from "@/components/page-header";
import { useSessionViewer } from "@/components/session-shell-provider";
import { useAppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { formatContactFullName } from "@/lib/contact-name";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate, formatDateTime, pacificDateAndTimeToMs } from "@/lib/format";
import { notify } from "@/lib/notify";
import {
  CLIENT_APPROVAL_LABELS,
  SEND_STAGE_LABELS,
  clientApprovalTone,
  quoteSendStage,
  sendStageTone,
  type InvoiceStatus,
  type QuoteSendStage,
} from "./invoice-status";
import { InvoiceBillingState } from "./invoice-billing-state";
import { editorQuoteForEmail } from "./invoice-draft-model";
import { RevisedQuoteSheet } from "./revised-quote-sheet";
import type { InvoiceDraft } from "./use-invoice-draft";

type SourceRequest = {
  _id: Id<"eventRequests">;
  requestNumber: string;
  email: string;
  eventName?: string;
  publicToken?: string;
} | null | undefined;

const LINK_PILL =
  "inline-flex min-h-7 items-center gap-1.5 border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground";

/**
 * A send goes out with what the editor shows: it waits for a new quote's link
 * to fill its lines in, then saves anything unsaved.
 */
async function saveBeforeSend(draft: InvoiceDraft) {
  if (draft.linkFillPending) throw new Error("This quote is still loading its lines. Try again in a moment.");
  if (draft.isDraftDirty && !(await draft.persistDraft())) throw new Error("Save the quote before sending.");
}

async function copyToClipboard(text: string, message: string) {
  try {
    await navigator.clipboard.writeText(text);
    notify.success(message);
  } catch {
    notify.error("Could not copy link.");
  }
}

function useOrigin() {
  return typeof window === "undefined" ? "" : window.location.origin;
}

/**
 * The quote's header: invoice number, whether the client has it, who it's for
 * and when it's due, the one next step (send it to the client), and the
 * secondary actions in `⋯`. The workflow strip under it holds the client link
 * and the approval state.
 */
export function InvoiceEditorHeader({
  draft,
  sourceRequest,
}: {
  draft: InvoiceDraft;
  sourceRequest: SourceRequest;
}) {
  const router = useRouter();
  const { confirm } = useAppDialog();
  const isAdmin = useSessionViewer()?.isAdmin ?? false;
  const origin = useOrigin();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [sendSheet, setSendSheet] = useState({ open: false, key: 0 });
  const [sendingQuote, setSendingQuote] = useState(false);

  const { invoice, activeInvoiceId, fields } = draft;
  const pdf = useInvoicePdfDownload(activeInvoiceId, invoice?.invoiceNumber);
  const duplicateInvoice = useMutation(api.invoices.duplicate);
  const voidInvoice = useMutation(api.invoices.voidInvoice);
  const unvoidInvoice = useMutation(api.invoices.unvoidInvoice);
  const withdrawFromClientReview = useMutation(api.invoices.withdrawFromClientReview);
  const recalculateSeriesEquipmentLines = useMutation(api.invoices.recalculateSeriesEquipmentLines);
  const markReadyForClientReview = useMutation(api.invoices.markReadyForClientReview);
  const copyClientLink = useCopyClientLink();
  const deleteInvoiceAdmin = useMutation(api.adminDeletes.deleteInvoiceAdmin);
  const deletePreview = useQuery(
    api.adminDeletes.previewInvoiceDeletion,
    deleteOpen && activeInvoiceId ? { id: activeInvoiceId } : "skip",
  );

  const status: InvoiceStatus = invoice?.status ?? "draft";
  const stage = quoteSendStage({ status }, draft.send?.sentAt);
  const approval = invoice?.clientApprovalStatus ?? "pending";
  const isRequestLinked = Boolean(invoice?.sourceEventRequestId);
  const quoteUrl = draft.approvalToken && origin ? `${origin}/event/${draft.approvalToken}` : "";
  const clientEmail = (isRequestLinked ? sourceRequest?.email : fields.clientEmail)?.trim() ?? "";
  const defaultTermsIds = (draft.termsCatalog ?? []).filter((terms) => terms.isDefault).map((terms) => terms._id);

  // What still stands between this quote and its first send, shown next to
  // Send. A quote needs a line, stored or typed here (sending saves it first).
  // A booking-request quote needs terms: with a default template the send
  // falls back to it, so that item only informs.
  const sendChecklist: SendChecklistItem[] = [];
  if (stage === "not_sent") {
    if (draft.invoiceData?.lineItems.length === 0 && !draft.linkFillPending && draft.buildPayload() === null) {
      sendChecklist.push({ key: "lines", blocking: true, label: "Add at least one line" });
    }
    if (isRequestLinked && fields.termsIds.length === 0) {
      sendChecklist.push(
        defaultTermsIds.length > 0
          ? {
              key: "terms",
              blocking: false,
              label: "No terms picked: the default terms go out with it",
              action: { label: "Use default terms", run: () => draft.setField("termsIds", defaultTermsIds) },
            }
          : { key: "terms", blocking: true, label: "Pick a terms template" },
      );
    }
    if (!clientEmail && (!isRequestLinked || sourceRequest !== undefined)) {
      sendChecklist.push({
        key: "email",
        blocking: true,
        label: isRequestLinked
          ? "The booking request has no client email"
          : approval === "changes_requested"
            ? "Add the client's email (Client, Billing details) to send it"
            : "Add the client's email (Client, Billing details) to send it, or copy the quote link to share it yourself",
      });
    }
  }

  async function run(action: () => Promise<unknown>, success: string, failure: string) {
    try {
      await action();
      notify.success(success);
      return true;
    } catch (error) {
      notify.error(getConvexErrorMessage(error, failure));
      return false;
    }
  }

  async function handleVoid() {
    if (!activeInvoiceId) return;
    const confirmed = await confirm({
      title: `Void ${invoice?.invoiceNumber ?? "this invoice"}?`,
      description: "It will hide from the active list. You can unvoid it later.",
      confirmLabel: "Void",
      destructive: true,
    });
    if (!confirmed) return;
    await run(() => voidInvoice({ id: activeInvoiceId }), "Invoice voided.", "Could not void the invoice.");
  }

  async function handleUnvoid() {
    if (!activeInvoiceId) return;
    await run(() => unvoidInvoice({ id: activeInvoiceId }), "Invoice restored.", "Could not unvoid the invoice.");
  }

  async function handleWithdraw() {
    if (!activeInvoiceId) return;
    const confirmed = await confirm({
      title: `Withdraw ${invoice?.invoiceNumber ?? "this quote"}?`,
      description:
        approval === "changes_requested"
          ? "The client loses access to the quote until you send it again. To answer their change request, use Reply with revised quote instead."
          : "The client loses access to the quote until you send it again. To change it, edit it and use Send revised quote instead.",
      confirmLabel: "Withdraw",
      destructive: true,
    });
    if (!confirmed) return;
    await run(
      () => withdrawFromClientReview({ id: activeInvoiceId }),
      "Quote withdrawn. The client can't open it until you send it again.",
      "Could not withdraw the quote.",
    );
  }

  async function changeStage(next: QuoteSendStage) {
    if (!activeInvoiceId || next === stage) return;
    if (next === "void") return handleVoid();
    if (stage === "void") return handleUnvoid();
    if (next === "sent") return openSendSheet();
    return handleWithdraw();
  }

  // Only offer moves the backend supports. Unvoid restores a quote the client
  // already had to sent, any other to not sent.
  const restoredStage: QuoteSendStage = draft.send?.sentAt != null ? "sent" : "not_sent";
  // An approved quote resets its approval before it can be withdrawn.
  const canWithdraw = stage === "sent" && approval !== "approved";
  const reachable: QuoteSendStage[] =
    stage === "void"
      ? ["void", restoredStage]
      : stage === "sent"
        ? [...(canWithdraw ? (["not_sent"] as const) : []), "sent", "void"]
        : ["not_sent", "sent", "void"];
  const stageOptions = reachable.map((value) => ({
    value,
    label: SEND_STAGE_LABELS[value],
    tone: sendStageTone(value),
  }));

  async function sendQuoteToClient(clientMessage: string, sendAs: SendAsArgs) {
    if (!activeInvoiceId) return;
    setSendingQuote(true);
    try {
      await saveBeforeSend(draft);
      // A form with no line to bill can't be saved, so what the sheet showed
      // (the ticked terms, the recipient) goes with the send.
      const result = await markReadyForClientReview({
        id: activeInvoiceId,
        clientMessage,
        ...sendAs,
        ...(isRequestLinked && fields.termsIds.length > 0 ? { termsIds: fields.termsIds } : {}),
        ...(!isRequestLinked && clientEmail ? { clientEmail } : {}),
      });
      notify.success(
        isRequestLinked
          ? `Quote emailed to the client and marked ready on the request portal.${
              result?.usedDefaultTerms ? " The default terms were included." : ""
            }`
          : "Quote emailed to the client.",
      );
    } catch (error) {
      throw new Error(getConvexErrorMessage(error, "Failed to send quote email."));
    } finally {
      setSendingQuote(false);
    }
  }

  const sendBlocker = sendChecklist.find((item) => item.blocking);

  function openSendSheet() {
    if (sendBlocker) {
      notify.error(`${sendBlocker.label} before sending.`);
      return;
    }
    setSendSheet((current) => ({ open: true, key: current.key + 1 }));
  }

  async function copyQuoteLink() {
    if (!activeInvoiceId || !draft.approvalToken) return;
    await copyClientLink({
      invoiceId: activeInvoiceId,
      clientPortal: { portal: "quote", path: `/event/${draft.approvalToken}` },
      alreadySent: stage !== "not_sent",
      beforeShare: async () => !draft.linkFillPending && (!draft.isDraftDirty || (await draft.persistDraft())),
      // Lines typed here but not saved yet are saved by `beforeShare`.
      savesLinesFirst: draft.isDraftDirty && draft.buildPayload() !== null,
    });
  }

  const hostName =
    (draft.groups ?? []).find((group) => group._id === fields.groupId)?.name ?? invoice?.clientGroupName;
  const contact = (draft.contacts ?? []).find((row) => row._id === fields.contactId);
  const contactName = contact ? formatContactFullName(contact.firstName, contact.lastName) : invoice?.clientContactName;
  const firstEventAt = draft.linkedDayEvents[0]?.startAt ?? draft.linkedEvent?.startAt;
  const dueAt = fields.dueDate ? pacificDateAndTimeToMs(fields.dueDate, "12:00") : null;
  const series = draft.linkedSeries;
  const linkedDays = series ? [] : draft.linkedDayEvents;

  const title = activeInvoiceId ? (invoice?.invoiceNumber ?? "Invoice") : "Create invoice";
  const description =
    status === "void"
      ? "This invoice is void and hidden from the active list."
      : !activeInvoiceId
        ? "Add line items and pick the client. Saving gives the quote its number and a client link."
        : undefined;

  // A withdrawn quote with a change request open is answered with a send, not a bare link.
  const answersChangeRequest = stage === "not_sent" && approval === "changes_requested";
  const copyLinkButton =
    isRequestLinked || status === "void" || answersChangeRequest ? null : (
      <Button
        data-testid="invoice-copy-quote-link"
        type="button"
        size="sm"
        variant="outline"
        disabled={!quoteUrl || draft.linkFillPending}
        onClick={() => void copyQuoteLink()}
      >
        <CopyIcon />
        Copy quote link
      </Button>
    );
  const primaryAction = !activeInvoiceId || !invoice ? null : (
    <>
      {copyLinkButton}
      {stage === "not_sent" ? (
        <Button
          data-testid="invoice-send-quote-to-client"
          type="button"
          size="sm"
          disabled={Boolean(sendBlocker) || draft.linkFillPending}
          onClick={openSendSheet}
        >
          <EnvelopeSimpleIcon />
          Send quote to client
        </Button>
      ) : null}
    </>
  );

  const menu = activeInvoiceId ? (
    <>
      <DropdownMenuItem
        disabled={pdf.status === "loading"}
        onSelect={() => {
          void pdf.download().then((ok) => {
            if (!ok) notify.error("Unable to download PDF. Please try again.");
          });
        }}
      >
        <FilePdfIcon />
        {pdf.status === "loading" ? "Preparing PDF…" : "Download PDF"}
      </DropdownMenuItem>
      <DropdownMenuItem
        data-testid="invoice-duplicate"
        onSelect={() => {
          void (async () => {
            try {
              const result = await duplicateInvoice({ id: activeInvoiceId });
              router.push(`/dashboard/ops-center/invoices/${result.id}`);
            } catch (error) {
              notify.error(getConvexErrorMessage(error, "Could not duplicate the invoice."));
            }
          })();
        }}
      >
        <CopyIcon />
        Duplicate
      </DropdownMenuItem>
      {series ? (
        <>
          <DropdownMenuItem
            onSelect={() =>
              void run(
                () => recalculateSeriesEquipmentLines({ id: activeInvoiceId }),
                "Recalculated billed equipment totals.",
                "Could not recalculate equipment totals.",
              )
            }
          >
            <ArrowClockwiseIcon />
            Recalculate equipment totals
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`/dashboard/events/series/${series.seriesId}`}>
              <RepeatIcon />
              Open series
            </Link>
          </DropdownMenuItem>
        </>
      ) : null}
      <DropdownMenuSeparator />
      {status === "void" ? (
        <DropdownMenuItem onSelect={() => void handleUnvoid()}>
          <ArrowCounterClockwiseIcon />
          Unvoid
        </DropdownMenuItem>
      ) : (
        <DropdownMenuItem variant="destructive" onSelect={() => void handleVoid()}>
          <ProhibitIcon />
          Void
        </DropdownMenuItem>
      )}
      {isAdmin ? (
        <DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
          <TrashIcon />
          Delete quote
        </DropdownMenuItem>
      ) : null}
    </>
  ) : null;

  return (
    <>
      <PageHeader
        back={{
          href: "/dashboard/ops-center/invoices",
          label: "Invoices",
        }}
        actions={
          activeInvoiceId ? (
            <>
              <FollowButton target={{ kind: "invoice", invoiceId: activeInvoiceId }} />
              {primaryAction}
            </>
          ) : null
        }
        menu={menu}
        menuLabel="More invoice actions"
        pills={
          invoice ? (
            <>
              <StatusPillSelect
                value={stage}
                options={stageOptions}
                onChange={(next) => void changeStage(next)}
                label="Invoice status"
              />
              {stage === "sent" || (stage === "not_sent" && approval !== "pending") ? (
                <StatusPill tone={clientApprovalTone(approval)}>
                  <span data-testid="invoice-approval-status">{CLIENT_APPROVAL_LABELS[approval]}</span>
                </StatusPill>
              ) : null}
              {sourceRequest ? (
                <Link href={`/dashboard/ops-center/requests/${sourceRequest._id}`} className={LINK_PILL}>
                  <EnvelopeSimpleIcon className="size-3.5" aria-hidden />
                  Request {sourceRequest.requestNumber}
                </Link>
              ) : null}
              {series ? (
                <Link href={`/dashboard/events/series/${series.seriesId}`} className={LINK_PILL}>
                  <RepeatIcon className="size-3.5" aria-hidden />
                  {series.title} · {series.activeOccurrenceCount} billable occurrence
                  {series.activeOccurrenceCount === 1 ? "" : "s"}
                </Link>
              ) : null}
              {linkedDays.map((day, index) => (
                <Link key={day._id} href={`/dashboard/events/${day._id}`} className={LINK_PILL}>
                  <CalendarDotsIcon className="size-3.5" aria-hidden />
                  {linkedDays.length > 1 ? `Day ${index + 1} · ` : "Event · "}
                  {formatDate(day.startAt)}
                </Link>
              ))}
              {draft.otherLinkedEvents.map((event) => (
                <Link
                  key={event._id}
                  href={`/dashboard/events/${event._id}`}
                  className={LINK_PILL}
                  data-testid="invoice-additional-event-link"
                  title={event.title}
                >
                  <CalendarDotsIcon className="size-3.5" aria-hidden />
                  {linkedDays.length === 0 && !draft.linkedEvent ? "Event" : "Also linked"} ·{" "}
                  {formatDate(event.startAt)}
                </Link>
              ))}
            </>
          ) : null
        }
        title={title}
        description={description}
        meta={
          <>
            <MetaItem icon={BuildingsIcon}>
              {hostName ?? <span className="text-muted-foreground">No host yet</span>}
            </MetaItem>
            {contactName ? <MetaItem icon={UserCircleIcon}>{contactName}</MetaItem> : null}
            {firstEventAt != null ? <MetaItem icon={CalendarBlankIcon}>{formatDate(firstEventAt)}</MetaItem> : null}
            {dueAt != null ? <MetaItem icon={CalendarCheckIcon}>Due {formatDate(dueAt)}</MetaItem> : null}
          </>
        }
      >
        {activeInvoiceId && invoice ? (
          <InvoiceWorkflowStrip
            draft={draft}
            isRequestLinked={isRequestLinked}
            stage={stage}
            requestPortalUrl={
              sourceRequest?.publicToken ? `${origin}/request/track/${sourceRequest.publicToken}` : ""
            }
            quoteUrl={quoteUrl}
            clientEmail={clientEmail}
            sendChecklist={sendChecklist}
            onWithdraw={canWithdraw ? () => void handleWithdraw() : null}
          />
        ) : null}
      </PageHeader>

      <SendQuoteToClientSheet
        key={sendSheet.key}
        open={sendSheet.open}
        onOpenChange={(open) => setSendSheet((current) => ({ ...current, open }))}
        invoiceId={activeInvoiceId}
        toEmail={clientEmail}
        onRequestPortal={isRequestLinked}
        manager={formManager(fields)}
        editorQuote={unsavedQuote(draft)}
        sending={sendingQuote}
        onSend={sendQuoteToClient}
      />

      <AdminCascadeDeleteDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        entityName="quote"
        preview={deletePreview ?? null}
        onConfirm={async (cascade) => {
          if (!activeInvoiceId) return;
          await deleteInvoiceAdmin({ id: activeInvoiceId, cascade });
          router.push("/dashboard/ops-center/invoices");
        }}
      />
    </>
  );
}

type SendChecklistItem = {
  key: string;
  label: string;
  /** Send stays off until it is dealt with. Otherwise it only says what will happen. */
  blocking: boolean;
  action?: { label: string; run: () => void };
};

/**
 * Where the quote is with the client: the link they use, whether they have
 * it, what still blocks a first send, and what they said.
 */
function InvoiceWorkflowStrip({
  draft,
  isRequestLinked,
  stage,
  requestPortalUrl,
  quoteUrl,
  clientEmail,
  sendChecklist,
  onWithdraw,
}: {
  draft: InvoiceDraft;
  isRequestLinked: boolean;
  stage: QuoteSendStage;
  requestPortalUrl: string;
  quoteUrl: string;
  clientEmail: string;
  sendChecklist: SendChecklistItem[];
  /** Null when this quote can't be withdrawn. */
  onWithdraw: (() => void) | null;
}) {
  const { confirm } = useAppDialog();
  const regeneratePublicApprovalToken = useMutation(api.invoices.regeneratePublicApprovalToken);
  const resetApprovalToPending = useMutation(api.invoices.resetApprovalToPending);
  const sendRevisedQuote = useMutation(api.invoices.sendRevisedQuote);
  const wantsReply = useSearchParams().get("reply") === "1";
  const invoice = draft.invoice!;
  const invoiceId = draft.activeInvoiceId!;
  const approval = invoice.clientApprovalStatus ?? "pending";
  const isSent = stage === "sent";
  const canSendRevised = isSent && approval !== "approved";
  const [replySheet, setReplySheet] = useState({
    open: wantsReply && canSendRevised && approval === "changes_requested",
    key: 0,
  });
  const [sendingReply, setSendingReply] = useState(false);
  const offerRevision = approval === "pending" && canSendRevised;
  const hasUnsentChanges = canSendRevised && Boolean(draft.send?.hasUnsentChanges);
  const openRevisedSheet = () => setReplySheet((current) => ({ open: true, key: current.key + 1 }));

  async function sendReply(message: string, sendAs: SendAsArgs) {
    setSendingReply(true);
    try {
      await saveBeforeSend(draft);
      // The sheet shows the editor's client email, so that is the one used, even if the form couldn't be saved.
      const { number } = await sendRevisedQuote({
        id: invoiceId,
        message,
        ...sendAs,
        ...(!isRequestLinked && clientEmail ? { clientEmail } : {}),
      });
      notify.success(`Sent v${number} to the client for approval.`);
    } finally {
      setSendingReply(false);
    }
  }

  async function regenerateToken() {
    const confirmed = await confirm({
      title: "Regenerate the public quote link?",
      description: "The current link stops working for anyone who has it.",
      confirmLabel: "Regenerate link",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      const result = await regeneratePublicApprovalToken({ id: invoiceId });
      draft.setApprovalToken(result.token);
      notify.success("Public quote link regenerated.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not regenerate the quote link."));
    }
  }

  async function resetApproval() {
    const confirmed = await confirm({
      title: `Reset ${invoice.invoiceNumber} to pending approval?`,
      description: `Clears the client's signature and payment submitter. The client will need to approve the quote again. What they approved stays in the version history.${
        draft.send?.unsentIfReset
          ? " Changes saved since the last version sent are still unsent, so the client can't approve until you send a revised quote."
          : ""
      }`,
      confirmLabel: "Reset approval",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      await resetApprovalToPending({ id: invoiceId });
      notify.success("Quote reset to pending approval.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not reset the approval."));
    }
  }

  const linkLabel = isRequestLinked ? "Request portal" : "Quote link";
  const linkUrl = isRequestLinked ? requestPortalUrl : quoteUrl;
  // A standalone quote's link only opens once the quote is sent, so it isn't offered before.
  const linkOpens = isRequestLinked || isSent;

  return (
    <div className="space-y-2 border bg-muted/20 px-3 py-2.5 text-sm" data-testid="invoice-workflow">
      <div
        className="flex flex-wrap items-center gap-2"
        data-testid={isRequestLinked ? "invoice-request-portal" : "invoice-quote-approval"}
      >
        <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{linkLabel}</span>
        {linkOpens ? (
          <Input
            readOnly
            aria-label={linkLabel}
            data-testid={isRequestLinked ? "invoice-request-portal-link" : "invoice-approval-link"}
            className="h-8 min-w-0 flex-1 basis-64 bg-background font-mono text-xs"
            value={linkUrl || (isRequestLinked ? "Save to load portal link." : "Save draft to generate link.")}
          />
        ) : (
          <span className="min-w-0 flex-1 basis-64 text-muted-foreground" data-testid="invoice-link-not-open">
            {stage === "void"
              ? "This quote is void, so its link doesn't open."
              : approval === "changes_requested"
                ? "Opens for the client once you send the quote."
                : "Opens for the client once you send the quote or copy its link."}
          </span>
        )}
        {isRequestLinked ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!linkUrl}
            onClick={() => void copyToClipboard(linkUrl, "Portal link copied to clipboard.")}
          >
            <CopyIcon />
            Copy
          </Button>
        ) : stage !== "void" ? (
          <Button
            data-testid="invoice-regenerate-token"
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void regenerateToken()}
          >
            <ArrowClockwiseIcon />
            Regenerate
          </Button>
        ) : null}
      </div>

      {isSent ? (
        <div className="flex flex-wrap items-center gap-2 text-muted-foreground" data-testid="invoice-sent-state">
          <span>
            {invoice.clientReviewReadyAt ? (
              <>
                {isRequestLinked ? "On the request portal since " : "Sent "}
                <span className="text-foreground">{formatDateTime(invoice.clientReviewReadyAt)}</span>.
              </>
            ) : (
              "Shared with the client."
            )}
            {hasUnsentChanges ? (
              <span className="text-status-amber-700 dark:text-status-amber-300" data-testid="invoice-unsent-changes">
                {" "}
                The client still sees {draft.send?.sentNumber ? `v${draft.send.sentNumber}` : "the last version sent"}
                . Your saved changes stay private until you send a revised quote.
              </span>
            ) : null}
          </span>
          {offerRevision ? <SendRevisedButton primary={hasUnsentChanges} onClick={openRevisedSheet} /> : null}
          {onWithdraw ? (
            <Button data-testid="invoice-withdraw-review" type="button" variant="outline" size="sm" onClick={onWithdraw}>
              Withdraw
            </Button>
          ) : null}
        </div>
      ) : stage === "not_sent" ? (
        <div className="space-y-1.5 text-muted-foreground" data-testid="invoice-not-sent-state">
          <p>Not sent to the client yet.</p>
          {sendChecklist.length > 0 ? (
            <ul className="space-y-1" data-testid="invoice-send-checklist" aria-label="Before you send">
              {sendChecklist.map((item) => (
                <li
                  key={item.key}
                  className={
                    item.blocking
                      ? "flex flex-wrap items-center gap-2 text-status-amber-700 dark:text-status-amber-300"
                      : "flex flex-wrap items-center gap-2"
                  }
                >
                  <CircleIcon className="size-3.5 shrink-0" aria-hidden />
                  <span>{item.label}</span>
                  {item.action ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      data-testid={`invoice-send-checklist-${item.key}-action`}
                      onClick={item.action.run}
                    >
                      {item.action.label}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {approval !== "pending" ? (
        <div
          className={
            approval === "approved"
              ? "flex flex-wrap items-center gap-2 border border-status-emerald-500/40 bg-status-emerald-500/10 px-2.5 py-1.5 text-status-emerald-700"
              : "flex flex-wrap items-center gap-2 border border-status-amber-500/40 bg-status-amber-500/10 px-2.5 py-1.5 text-status-amber-700"
          }
          data-testid="invoice-approval-state"
        >
          <span className="min-w-0 flex-1 basis-64">
            {approval === "approved" ? (
              <>
                Approved
                {invoice.clientApprovalSignedName ? ` by ${invoice.clientApprovalSignedName}` : ""}
                {invoice.approvedAt ? ` on ${formatDateTime(invoice.approvedAt)}` : ""}.
              </>
            ) : (
              <>
                Changes requested
                {invoice.changesRequestedAt ? ` on ${formatDateTime(invoice.changesRequestedAt)}` : ""}
                {invoice.clientApprovalNote ? `: “${invoice.clientApprovalNote}”` : "."}
              </>
            )}
          </span>
          {approval === "approved" ? (
            <Button type="button" variant="outline" size="sm" className="bg-background" onClick={() => void resetApproval()}>
              Reset to pending
            </Button>
          ) : canSendRevised ? (
            <Button
              type="button"
              size="sm"
              data-testid="invoice-reply-to-changes"
              onClick={openRevisedSheet}
            >
              <ChatTextIcon />
              Reply with revised quote
            </Button>
          ) : null}
        </div>
      ) : null}
      {canSendRevised ? (
        <RevisedQuoteSheet
          key={replySheet.key}
          open={replySheet.open}
          onOpenChange={(open) => setReplySheet((current) => ({ ...current, open }))}
          invoiceId={invoiceId}
          isReply={approval === "changes_requested"}
          toEmail={clientEmail}
          manager={formManager(draft.fields)}
          editorQuote={unsavedQuote(draft)}
          isRequestLinked={isRequestLinked}
          hasUnsavedEdits={draft.isDraftDirty}
          sending={sendingReply}
          onSend={sendReply}
        />
      ) : null}
      {approval === "approved" && invoice.status !== "void" ? <InvoiceBillingState draft={draft} /> : null}
    </div>
  );
}

/** The form's unsaved edits as the client's email will show them; undefined when all is saved. */
function unsavedQuote(draft: InvoiceDraft) {
  const payload = draft.isDraftDirty ? draft.buildPayload() : null;
  return payload ? editorQuoteForEmail(payload, draft.draftTotals.totalUsd) : undefined;
}

/** The manager as the form has it: sending saves the form first, so that is who the server sees. */
function formManager(fields: { managerUserId: string; managerName: string }) {
  return fields.managerUserId && fields.managerName.trim()
    ? { userId: fields.managerUserId, name: fields.managerName.trim() }
    : null;
}

function SendRevisedButton({ primary, onClick }: { primary: boolean; onClick: () => void }) {
  return (
    <Button
      data-testid="invoice-send-revised"
      type="button"
      variant={primary ? "default" : "outline"}
      size="sm"
      onClick={onClick}
    >
      <ChatTextIcon />
      Send revised quote
    </Button>
  );
}
