"use client";

import { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import {
  CaretRightIcon,
  DotsThreeIcon,
  MicrophoneStageIcon,
  PlusIcon,
} from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { ListRow } from "@/components/list-row";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppDialog } from "@/components/ui/app-dialog";
import { ArborOnlyGuard } from "@/components/org-context-guard";
import { AddToBillDialog } from "@/components/events/lineup/add-to-bill-dialog";
import {
  type InvoiceArtistSuggestion,
  type PerformerRow,
} from "@/components/events/lineup/lineup-forms";
import {
  artistTypesLabel,
  effectiveStatusClass,
  effectiveStatusLabel,
  rowActName,
  rowSetWindow,
  rowStatus,
  slotTitle,
  type BillRow,
  type SlotDraft,
  type SlotRow,
} from "@/components/events/lineup/lineup-model";
import { PositionSheet, type PositionSheetHandlers } from "@/components/events/lineup/position-sheet";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatTime, formatUsd } from "@/lib/format";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";

export function EventArtistBillSection({
  eventId,
  canEdit = true,
}: {
  eventId: Id<"events">;
  /** Viewers without edit access see the bill but cannot change it. */
  canEdit?: boolean;
}) {
  return (
    <ArborOnlyGuard>
      <fieldset disabled={!canEdit} className="contents">
        <EventArtistBillPanel eventId={eventId} canEdit={canEdit} />
      </fieldset>
    </ArborOnlyGuard>
  );
}

function EventArtistBillPanel({
  eventId,
  canEdit,
}: {
  eventId: Id<"events">;
  canEdit: boolean;
}) {
  const performers = useQuery(api.eventBands.listPerformersForEvent, { eventId });
  const riders = useQuery(api.bandRiders.listForEvent, { eventId });
  const eventDetail = useQuery(api.events.get, { id: eventId });
  // Only to import acts from the quote, which takes edit access.
  const invoiceId = canEdit
    ? (eventDetail?.event.invoiceId ?? eventDetail?.series?.invoiceId)
    : undefined;
  const invoiceDetail = useQuery(
    api.invoices.get,
    invoiceId ? { id: invoiceId } : "skip",
  );
  const artistDayScope = useQuery(
    api.invoices.getArtistLineDayScope,
    invoiceId ? { invoiceId } : "skip",
  );
  const removeParticipation = useMutation(api.eventBands.removeParticipation);
  const addParticipation = useMutation(api.eventBands.addParticipation);
  const bill = useQuery(api.eventArtistNeeds.getForEvent, { eventId });
  const upsertSlot = useMutation(api.eventArtistNeeds.upsertSlot);
  const removeFromBill = useMutation(api.eventArtistNeeds.removeFromBill);
  const acceptInquiry = useMutation(api.eventArtistNeeds.acceptInquiry);
  const dismissInquiry = useMutation(api.eventArtistNeeds.dismissInquiry);
  const updateSlotLineup = useMutation(api.eventArtistNeeds.updateSlotLineup);
  const swapPositions = useMutation(api.eventArtistNeeds.swapPositions);
  const updateParticipationLineup = useMutation(api.eventBands.updateParticipationLineup);
  const cancelPayment = useMutation(api.bandPayments.cancelPayment);
  const setPrice = useMutation(api.eventArtistNeeds.setPrice);
  const { confirm } = useAppDialog();
  // `?position=<needId>` (from Open Positions) opens that position's side panel;
  // `?act=<organizationId>` (from Artist payouts) opens the act's row.
  const searchParams = useSearchParams();
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    const position = searchParams.get("position");
    if (position) return `slot-${position}`;
    const act = searchParams.get("act");
    return act ? `org-${act}` : null;
  });
  const [addOpen, setAddOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [dismissedInvoicePrompt, setDismissedInvoicePrompt] = useState(false);

  const assignedOrgIds = useMemo(
    () => new Set((performers ?? []).map((row) => row.organizationId)),
    [performers],
  );

  const invoiceArtistByOrg = useMemo(() => {
    const map = new Map<string, InvoiceArtistSuggestion>();
    for (const line of invoiceDetail?.lineItems ?? []) {
      if (line.section !== "artist") continue;
      // Match the server's day scoping (`lib/invoiceArtistDays.ts`): an explicit
      // day wins; an unscoped line belongs to the first day, or to every
      // occurrence of a recurring series.
      if (line.eventId) {
        if (line.eventId !== eventId) continue;
      } else if (
        !(artistDayScope?.unscopedAppliesToEveryDay || artistDayScope?.firstEventId === eventId)
      ) {
        continue;
      }
      const organizationId = line.organizationId?.trim();
      if (!organizationId || map.has(organizationId)) continue;
      map.set(organizationId, { organizationId, label: line.label?.trim() || "Artist" });
    }
    return map;
  }, [invoiceDetail?.lineItems, eventId, artistDayScope]);

  const invoiceArtistSuggestions = useMemo(
    () =>
      [...invoiceArtistByOrg.values()].filter((row) => !assignedOrgIds.has(row.organizationId)),
    [invoiceArtistByOrg, assignedOrgIds],
  );

  const showInvoiceEmptyPrompt =
    !dismissedInvoicePrompt &&
    performers !== undefined &&
    performers.length === 0 &&
    invoiceArtistSuggestions.length > 0;

  async function onImportFromInvoice() {
    if (invoiceArtistSuggestions.length === 0) return;
    setImportBusy(true);
    try {
      for (const suggestion of invoiceArtistSuggestions) {
        await addParticipation({
          eventId,
          organizationId: suggestion.organizationId,
          role: "headliner",
        });
      }
      notify.success(
        invoiceArtistSuggestions.length === 1
          ? "Imported artist from invoice. Its price comes from the quote."
          : `Imported ${invoiceArtistSuggestions.length} artists from invoice. Their prices come from the quote.`,
      );
      setDismissedInvoicePrompt(true);
    } catch (error) {
      notify.error(getConvexErrorMessage(error));
    } finally {
      setImportBusy(false);
    }
  }

  /** One row per position, in bill order; an act without a position trails at the end. */
  const rows = useMemo(() => {
    const byParticipation = new Map<string, PerformerRow>();
    for (const row of performers ?? []) byParticipation.set(row.participationId, row);
    const placed = new Set<string>();
    const list: BillRow[] = (bill?.slots ?? []).map((slot) => {
      const performer = slot.filledBy[0]
        ? byParticipation.get(slot.filledBy[0].participationId)
        : undefined;
      if (performer) placed.add(performer.participationId);
      return { key: `slot-${slot.needId}`, slot, performer };
    });
    for (const performer of performers ?? []) {
      if (placed.has(performer.participationId)) continue;
      list.push({ key: `act-${performer.participationId}`, performer });
    }
    // Show order: by set time from the Run of Show. Unscheduled rows follow in
    // the order they were added (a stable sort keeps the bill's order).
    return list
      .map((row, index) => ({ row, index, start: rowSetWindow(row)[0] }))
      .sort((a, b) => {
        if (a.start != null && b.start != null) return a.start - b.start || a.index - b.index;
        if (a.start != null) return -1;
        if (b.start != null) return 1;
        return a.index - b.index;
      })
      .map(({ row }) => row);
  }, [bill?.slots, performers]);

  const riderByOrg = useMemo(
    () => new Map((riders ?? []).map((row) => [row.organizationId, row])),
    [riders],
  );

  /** Positions nobody fills yet — what a new act can be booked into. */
  const openPositions = useMemo(
    () =>
      rows.flatMap((row) =>
        row.slot && !rowActName(row) ? [{ value: row.slot.needId, label: slotTitle(row.slot) }] : [],
      ),
    [rows],
  );

  const summary = useMemo(() => {
    const booked = rows.filter((row) => rowActName(row)).length;
    const payments = rows.flatMap((row) => (row.performer?.payment ? [row.performer.payment] : []));
    const total = payments.reduce((sum, payment) => sum + payment.totalUsd, 0);
    const unpaid = payments.filter((payment) => payment.status !== "paid").length;
    return { booked, open: rows.length - booked, total, unpaid };
  }, [rows]);

  const selectedRow =
    rows.find(
      (row) =>
        row.key === selectedKey ||
        (row.performer && selectedKey === `org-${row.performer.organizationId}`),
    ) ?? null;

  async function attempt(action: () => Promise<unknown>, success: string) {
    try {
      await action();
      notify.success(success);
      return true;
    } catch (error) {
      notify.error(getConvexErrorMessage(error));
      return false;
    }
  }

  const handlers: PositionSheetHandlers = {
    saveSlot: (slot: SlotRow, draft: SlotDraft) =>
      attempt(
        () =>
          upsertSlot({
            eventId,
            needId: slot.needId,
            label: draft.label.trim() || undefined,
            artistTypes: draft.artistTypes,
            genres: draft.genres.trim() || undefined,
            status: draft.status || "open",
          }),
        "Position saved.",
      ),
    saveExternal: (slot, name) =>
      attempt(
        () => updateSlotLineup({ needId: slot.needId, externalArtistName: name }),
        "Position filled.",
      ),
    reopenExternal: (slot) =>
      attempt(
        () => updateSlotLineup({ needId: slot.needId, externalArtistName: null }),
        "Position reopened.",
      ),
    removeAct: async (performer) => {
      const ok = await confirm({
        title: `Remove ${performer.bandName}?`,
        description:
          "Their position stays open (with its Run of Show times). Any unpaid payout is cancelled and they lose media access.",
        destructive: true,
        confirmLabel: "Remove act",
      });
      if (!ok) return;
      await attempt(
        () => removeParticipation({ eventId, organizationId: performer.organizationId }),
        `${performer.bandName} removed.`,
      );
    },
    removePosition: async (row) => {
      const name = rowActName(row) ?? (row.slot ? slotTitle(row.slot) : "this act");
      const ok = await confirm({
        title: `Remove ${name} from the bill?`,
        description: row.performer
          ? "Removes the act and its position, including its Run of Show times. Any unpaid payout is cancelled."
          : "Removes the position, its Run of Show times, and any artist inquiries on it.",
        destructive: true,
        confirmLabel: "Remove",
      });
      if (!ok) return false;
      // One mutation, so the act and its position are removed together or not at all.
      const removed = await attempt(
        () =>
          removeFromBill({
            eventId,
            organizationId: row.performer?.organizationId,
            needId: row.slot?.needId,
          }),
        `${name} removed from the bill.`,
      );
      if (removed) setSelectedKey(null);
      return removed;
    },
    saveTimes: (row, times) =>
      attempt(
        () =>
          row.performer
            ? updateParticipationLineup({
                participationId: row.performer.participationId,
                // Keep the act in its position; null here would unseat it.
                needId: row.slot?.needId ?? null,
                ...times,
              })
            : updateSlotLineup({
                needId: row.slot!.needId,
                externalArtistName: row.slot!.externalArtistName.trim() || null,
                ...times,
              }),
        "Times saved.",
      ),
    removePayout: async (performer) => {
      const payment = performer.payment;
      if (!payment) return false;
      const ok = await confirm({
        title: `Remove ${performer.bandName}'s payout?`,
        description:
          "Use this when Arbor isn't paying this act (for example, someone else pays them directly). The act stays on the bill, and you can add a payout again later.",
        destructive: true,
        confirmLabel: "Remove payout",
      });
      if (!ok) return false;
      return attempt(() => cancelPayment({ paymentId: payment._id }), "Payout removed.");
    },
    savePrice: (slot, price) =>
      attempt(() => setPrice({ needId: slot.needId, ...price }), "Price saved."),
    acceptInquiry: (inquiryId) =>
      attempt(() => acceptInquiry({ inquiryId }), "Inquiry accepted — artist booked."),
    dismissInquiry: (inquiryId) => attempt(() => dismissInquiry({ inquiryId }), "Inquiry dismissed."),
  };

  /** Trade who fills two positions; each keeps its label and set times. */
  async function onSwap(from: BillRow, to: BillRow) {
    if (!from.slot || !to.slot) return;
    const fromAct = rowActName(from);
    const toAct = rowActName(to);
    // With one side open this is a move: the act goes to the open position.
    const moving = fromAct && toAct ? null : fromAct ? { act: fromAct, to: to.slot } : { act: toAct, to: from.slot };
    const ok = await confirm({
      title: moving
        ? `Move ${moving.act} to ${slotTitle(moving.to)}?`
        : `Swap ${fromAct} and ${toAct}?`,
      description: moving
        ? "They take over that position's set and soundcheck times in the Run of Show. Their payout and invoice line go with them."
        : "Each act takes over the other's set and soundcheck times in the Run of Show. Payouts and invoice lines go with the act.",
      confirmLabel: moving ? "Move" : "Swap",
    });
    if (!ok) return;
    await attempt(
      () => swapPositions({ eventId, needIdA: from.slot!.needId, needIdB: to.slot!.needId }),
      moving ? `Moved ${moving.act}.` : `Swapped ${fromAct} and ${toAct}.`,
    );
  }

  if (performers === undefined || bill === undefined) {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-muted-foreground">Loading lineup…</CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2">
            <MicrophoneStageIcon className="size-4 text-muted-foreground" />
            Lineup
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            In show order, from set times in the Run of Show. Acts without a set yet come last.
          </p>
          {rows.length > 0 ? (
            <p className="text-sm" data-testid="lineup-summary">
              {rows.length} position{rows.length === 1 ? "" : "s"} · {summary.booked} booked ·{" "}
              {summary.open} open
              {summary.total > 0
                ? ` · ${formatUsd(summary.total)} in payouts${summary.unpaid > 0 ? ` (${summary.unpaid} unpaid)` : ""}`
                : ""}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {invoiceArtistSuggestions.length > 0 && !showInvoiceEmptyPrompt ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={importBusy}
              onClick={() => void onImportFromInvoice()}
            >
              Import from invoice ({invoiceArtistSuggestions.length})
            </Button>
          ) : null}
          <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
            <PlusIcon className="size-4" />
            Add to bill
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {showInvoiceEmptyPrompt ? (
          <div className="space-y-3 rounded-md border bg-muted/20 p-4">
            <p className="text-sm font-medium">
              Invoice lists {invoiceArtistSuggestions.length} artist
              {invoiceArtistSuggestions.length === 1 ? "" : "s"}
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {invoiceArtistSuggestions.map((row) => (
                <li key={row.organizationId}>{row.label}</li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={importBusy}
                onClick={() => void onImportFromInvoice()}
              >
                {importBusy ? "Importing…" : "Add to the lineup"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={importBusy}
                onClick={() => setDismissedInvoicePrompt(true)}
              >
                Not now
              </Button>
            </div>
          </div>
        ) : null}

        {rows.length === 0 && !showInvoiceEmptyPrompt ? (
          <p className="border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
            No one on the bill yet. Add an act, or open a position for artists to ask about.
          </p>
        ) : null}

        {rows.length > 0 ? (
          <ol className="space-y-2">
            {rows.map((row, index) => {
              const status = rowStatus(row);
              const actName = rowActName(row);
              const [setStart, setEnd] = rowSetWindow(row);
              const rider = row.performer ? riderByOrg.get(row.performer.organizationId) : undefined;
              const openInquiries =
                row.slot?.inquiries.filter((inquiry) => inquiry.status === "submitted").length ?? 0;
              return (
                <ListRow
                  key={row.key}
                  data-testid="bill-card"
                  onOpen={() => setSelectedKey(row.key)}
                  leading={
                    <span
                      className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums"
                      title={setStart != null ? "Show order" : "No set time yet"}
                    >
                      {setStart != null ? index + 1 : "–"}
                    </span>
                  }
                  actions={
                    canEdit ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={`More for ${actName ?? "this position"}`}>
                            <DotsThreeIcon className="size-4" weight="bold" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setSelectedKey(row.key)}>Open details</DropdownMenuItem>
                          {row.slot && rows.length > 1 ? (
                            <DropdownMenuSub>
                              <DropdownMenuSubTrigger>Swap with…</DropdownMenuSubTrigger>
                              <DropdownMenuSubContent>
                                {rows.map((other, otherIndex) => {
                                  if (other.key === row.key || !other.slot) return null;
                                  const otherName = rowActName(other);
                                  const [otherStart] = rowSetWindow(other);
                                  return (
                                    <DropdownMenuItem
                                      key={other.key}
                                      // Two open positions have no act to trade.
                                      disabled={!actName && !otherName}
                                      onSelect={() => void onSwap(row, other)}
                                    >
                                      <span className="w-4 text-right text-xs text-muted-foreground tabular-nums">
                                        {otherStart != null ? otherIndex + 1 : "–"}
                                      </span>
                                      <span className="truncate">
                                        {otherName ?? `Open · ${slotTitle(other.slot)}`}
                                      </span>
                                      {otherStart != null ? (
                                        <span className="ml-auto pl-3 text-xs text-muted-foreground tabular-nums">
                                          {formatTime(otherStart)}
                                        </span>
                                      ) : null}
                                    </DropdownMenuItem>
                                  );
                                })}
                              </DropdownMenuSubContent>
                            </DropdownMenuSub>
                          ) : null}
                          {row.performer?.payment?.status !== "paid" ? (
                            <>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => void handlers.removePosition(row)}
                              >
                                Remove from bill
                              </DropdownMenuItem>
                            </>
                          ) : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null
                  }
                >
                  <div className="min-w-0 flex-1">
                    {row.slot?.label.trim() || !actName ? (
                      <p className="truncate text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                        {row.slot?.label.trim() || (row.slot ? "Open position" : "No position")}
                      </p>
                    ) : null}
                    {actName ? (
                      <p className="truncate font-medium">{actName}</p>
                    ) : (
                      <p className="truncate text-muted-foreground">
                        Open · {artistTypesLabel(row.slot?.artistTypes ?? [])}
                        {row.slot?.genres.trim() ? ` · ${row.slot.genres.trim()}` : ""}
                      </p>
                    )}
                  </div>
                  <div className="hidden shrink-0 flex-wrap items-center justify-end gap-1.5 sm:flex">
                    {openInquiries > 0 ? (
                      <span className="rounded-md bg-status-amber-500/15 px-2 py-0.5 text-xs text-status-amber-800 dark:text-status-amber-200">
                        {openInquiries} inquir{openInquiries === 1 ? "y" : "ies"}
                      </span>
                    ) : null}
                    {row.performer?.awaitingOnboarding ? (
                      <span className="rounded-md bg-status-amber-500/15 px-2 py-0.5 text-xs text-status-amber-800 dark:text-status-amber-200">
                        Onboarding
                      </span>
                    ) : null}
                    {row.performer ? (
                      <span
                        className={cn(
                          "rounded-md px-2 py-0.5 text-xs",
                          rider?.rider?.status === "published"
                            ? "bg-muted text-foreground"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {rider?.rider?.status === "published" ? "Rider" : "No rider"}
                      </span>
                    ) : null}
                  </div>
                  <span className="hidden w-32 shrink-0 text-right text-xs text-muted-foreground tabular-nums md:block">
                    {setStart != null && setEnd != null
                      ? `${formatTime(setStart)} – ${formatTime(setEnd)}`
                      : "No set time"}
                  </span>
                  <span
                    className="hidden w-36 shrink-0 text-right text-xs tabular-nums lg:block"
                    data-testid="bill-card-price"
                  >
                    {row.performer?.payment ? (
                      <>
                        {formatUsd(row.performer.payment.totalUsd)}
                        <span className="text-muted-foreground"> · {row.performer.payment.statusLabel}</span>
                      </>
                    ) : row.slot?.price ? (
                      <>
                        {formatUsd(row.slot.price.totalUsd)}
                        {row.performer ? <span className="text-muted-foreground"> · No payout</span> : null}
                      </>
                    ) : row.performer ? (
                      <span className="text-muted-foreground">No payout</span>
                    ) : null}
                  </span>
                  <span
                    data-testid="artist-need-status"
                    className={cn(
                      // Fixed width keeps the time and payout columns aligned across rows.
                      "w-20 shrink-0 rounded-md py-0.5 text-center text-xs font-medium",
                      effectiveStatusClass(status),
                    )}
                  >
                    {effectiveStatusLabel(status)}
                  </span>
                  <CaretRightIcon className="size-4 shrink-0 text-muted-foreground" />
                </ListRow>
              );
            })}
          </ol>
        ) : null}
      </CardContent>

      <PositionSheet
        row={selectedRow}
        onOpenChange={(open) => {
          if (!open) setSelectedKey(null);
        }}
        eventId={eventId}
        eventStartAt={eventDetail?.event.startAt}
        eventEndAt={eventDetail?.event.endAt}
        canEdit={canEdit}
        rider={selectedRow?.performer ? riderByOrg.get(selectedRow.performer.organizationId) : undefined}
        excludedOrganizationIds={performers.map((row) => row.organizationId)}
        handlers={handlers}
      />
      {addOpen ? (
        <AddToBillDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          eventId={eventId}
          openPositions={openPositions}
          excludedOrganizationIds={performers.map((row) => row.organizationId)}
        />
      ) : null}
    </Card>
  );
}
