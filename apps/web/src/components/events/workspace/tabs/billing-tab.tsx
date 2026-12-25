"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useQuery } from "convex/react";
import {
  ArrowSquareOutIcon,
  BuildingsIcon,
  CaretDownIcon,
  ChartLineUpIcon,
  CoinsIcon,
  InfoIcon,
  MicrophoneStageIcon,
  ReceiptIcon,
  RepeatIcon,
  UsersThreeIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import { api } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { RowCell } from "@/components/list-page";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { DraftTextInput } from "@/components/forms/draft-text-input";
import type { SearchableSelectOption } from "@/components/inventory/searchable-select";
import { CreateQuoteButton } from "@/components/events/create-quote-button";
import { bookingQuoteStart } from "@/lib/event-linked-invoices";
import { EventLinkedInvoicesField } from "@/components/events/event-linked-invoices-field";
import { formatDateTime, formatHours, formatUsd } from "@/lib/format";
import {
  arborEarnedRevenueUsd,
  eventPassThroughCostUsd,
  invoicePassThroughUsd,
  netProfitCostUsd,
  netProfitFromInvoiceUsd,
} from "@/lib/invoice-profit";
import { cn } from "@/lib/utils";
import { getEventEditorTabPath } from "@/lib/event-editor-tabs";
import type { EventDraft } from "@/components/events/workspace/event-draft";
import { Field } from "@/components/events/workspace/event-fields";
import {
  CoHostsSelect,
  PrimaryHostSelect,
  useHostGroupOptions,
} from "@/components/events/workspace/host-fields";
import { useEventWorkspace } from "@/components/events/workspace/event-workspace-provider";

function UsdInput({
  value,
  onCommit,
  readOnly,
  "data-testid": testId,
}: {
  value: string;
  onCommit?: (value: string) => void;
  readOnly?: boolean;
  "data-testid"?: string;
}) {
  const inputProps = {
    inputMode: "decimal" as const,
    className: "pl-6 tabular-nums",
    readOnly,
    "data-testid": testId,
  };
  return (
    <div className="relative">
      <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted-foreground">
        $
      </span>
      {onCommit ? (
        <DraftTextInput {...inputProps} value={value} onCommit={onCommit} />
      ) : (
        <Input {...inputProps} value={value} />
      )}
    </div>
  );
}

function StatTile({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string;
  tone?: "neutral" | "good" | "bad";
}) {
  return (
    <div
      className={cn(
        "border px-4 py-3",
        tone === "good" &&
          "border-status-emerald-500/40 bg-status-emerald-500/10 text-status-emerald-700 dark:text-status-emerald-400",
        tone === "bad" &&
          "border-status-rose-500/40 bg-status-rose-500/10 text-status-rose-700 dark:text-status-rose-500",
        tone === "neutral" && "bg-muted/30",
      )}
    >
      <p className={cn("text-xs", tone === "neutral" && "text-muted-foreground")}>{label}</p>
      <p className="text-xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

export function BillingTab() {
  const {
    eventId,
    eventData,
    draft,
    updateDraft,
    readOnly,
    canEdit,
    isAdmin,
    dirty,
    seriesMeta: groupMeta,
    linkedInvoice,
    effectivePrimaryHostGroupId,
  } = useEventWorkspace();
  // Series costs, crew notes and the series pull list are recurring-only; a
  // multi-day booking's days bill and staff as ordinary linked days.
  const seriesMeta = groupMeta?.kind === "multi_day" ? null : groupMeta;
  const invoices = useQuery(api.invoices.list, {});
  const hostGroupOptions = useHostGroupOptions();
  const computedCrewCost = useQuery(api.eventCrew.getComputedCrewCost, { eventId });

  const invoiceOptions: SearchableSelectOption[] = useMemo(() => {
    const byId = new Map<string, SearchableSelectOption>();
    for (const row of eventData?.linkedInvoices ?? []) {
      byId.set(row._id, { value: row._id, label: row.invoiceNumber, description: row.clientGroupName });
    }
    for (const row of invoices ?? []) {
      byId.set(row._id, {
        value: row._id,
        label: row.invoiceNumber,
        description: row.clientGroupName ?? row.managerName,
      });
    }
    return [...byId.values()];
  }, [eventData?.linkedInvoices, invoices]);

  const invoicePrimaryHostName =
    linkedInvoice?.clientGroupName ??
    hostGroupOptions.find((option) => option.value === effectivePrimaryHostGroupId)?.label ??
    "";

  const crewCostTotal = computedCrewCost?.totalCostUsd ?? eventData?.event.crewCostUsd ?? 0;
  // A person's first 8 hrs and the rest: regular / OT, or OT / DT on an OT event.
  const tierNames = computedCrewCost?.otPremium
    ? { regular: "OT", regularTitle: "OT", overtime: "DT", columns: "OT / DT" }
    : { regular: "regular", regularTitle: "Regular", overtime: "OT", columns: "Reg / OT" };
  // Derived from the Lineup (booking prices and payouts); never typed here.
  const bandsCostTotal = eventData?.event.bandsCostUsd ?? 0;
  const externalRentalsCostTotal = Number(draft.externalRentalsCostUsd || "0");
  const otherCostTotal = Number(draft.otherCostUsd || "0");
  const seriesRecurringTotalUsd =
    (seriesMeta?.seriesBandsCostUsd ?? 0) +
    (seriesMeta?.seriesExternalRentalsCostUsd ?? 0) +
    (seriesMeta?.seriesOtherCostUsd ?? 0);
  const totalEventCostUsd = crewCostTotal + bandsCostTotal + externalRentalsCostTotal + otherCostTotal;
  const seriesProjectedCostUsd = seriesMeta?.costSummary?.projectedGrandTotalUsd;
  const marginEventCostUsd =
    seriesMeta && seriesProjectedCostUsd !== undefined
      ? seriesProjectedCostUsd
      : totalEventCostUsd + seriesRecurringTotalUsd;
  const eventPassThroughCostsUsd =
    seriesMeta?.costSummary?.projectedPassThroughUsd !== undefined
      ? seriesMeta.costSummary.projectedPassThroughUsd
      : eventPassThroughCostUsd(bandsCostTotal, externalRentalsCostTotal) +
        (seriesMeta?.seriesBandsCostUsd ?? 0) +
        (seriesMeta?.seriesExternalRentalsCostUsd ?? 0);

  const linkedBilling = useMemo(() => {
    const ids = [
      ...(draft.invoiceId ? [draft.invoiceId] : []),
      ...draft.additionalInvoiceIds.filter((id) => id && id !== draft.invoiceId),
    ];
    if (ids.length === 0) return null;
    let totalUsd = 0;
    let passThroughUsd = 0;
    for (const id of ids) {
      const detail = linkedInvoice?._id === id ? linkedInvoice : null;
      const fromList = (invoices ?? []).find((row) => row._id === id);
      const fromEvent = (eventData?.linkedInvoices ?? []).find((row) => row._id === id);
      const source = detail ?? fromList ?? fromEvent;
      if (!source) return null;
      totalUsd += source.totalUsd;
      passThroughUsd += invoicePassThroughUsd(source.artistsSubtotalUsd, source.externalRentalsSubtotalUsd);
    }
    return { totalUsd, passThroughUsd, count: ids.length };
  }, [draft.additionalInvoiceIds, draft.invoiceId, eventData?.linkedInvoices, invoices, linkedInvoice]);

  const margin = linkedBilling
    ? {
        billedUsd: arborEarnedRevenueUsd(linkedBilling.totalUsd, linkedBilling.passThroughUsd),
        costUsd: netProfitCostUsd(marginEventCostUsd, linkedBilling.passThroughUsd, eventPassThroughCostsUsd),
        profitUsd: netProfitFromInvoiceUsd(
          linkedBilling.totalUsd,
          linkedBilling.passThroughUsd,
          marginEventCostUsd,
          eventPassThroughCostsUsd,
        ),
      }
    : null;
  const hasInvoice = Boolean(draft.invoiceId) || draft.additionalInvoiceIds.length > 0;
  // A void invoice bills nothing, so a new quote can take its place.
  const primaryIsVoid =
    Boolean(draft.invoiceId) &&
    draft.invoiceId === eventData?.event.invoiceId &&
    linkedInvoice?._id === draft.invoiceId &&
    linkedInvoice.status === "void";
  const hasNoLiveInvoice = (!draft.invoiceId && !eventData?.event.invoiceId) || primaryIsVoid;
  // A recurring series shares one invoice, created from the series page.
  const quoteStart =
    eventData && canEdit && !readOnly && !seriesMeta && hasNoLiveInvoice
      ? bookingQuoteStart([eventData.event], primaryIsVoid ? eventData.event.invoiceId : undefined)
      : null;
  const hasUnsavedEdits = dirty.size > 0;
  const costLabel = seriesMeta ? "Total series cost (projected)" : "Total event cost";

  function costField(key: keyof Pick<EventDraft, "externalRentalsCostUsd" | "otherCostUsd">) {
    return (
      <UsdInput value={draft[key]} onCommit={(value) => updateDraft({ [key]: value })} readOnly={readOnly} />
    );
  }

  return (
    <fieldset disabled={readOnly} className="space-y-4">
      {linkedBilling && margin ? (
        <div
          className="grid gap-2 sm:grid-cols-3"
          data-testid="event-linked-invoice-margin"
          aria-label={linkedBilling.count > 1 ? "Linked invoices margin" : "Linked invoice margin"}
        >
          <StatTile label="Total Billed" value={formatUsd(margin.billedUsd)} />
          <StatTile label={costLabel} value={formatUsd(margin.costUsd)} />
          <StatTile
            label="Net profit"
            value={formatUsd(margin.profitUsd)}
            tone={margin.profitUsd >= 0 ? "good" : "bad"}
          />
        </div>
      ) : (
        <div className="grid gap-2 sm:grid-cols-3">
          <StatTile label={costLabel} value={formatUsd(marginEventCostUsd)} />
          <div className="flex items-start gap-2 border border-dashed px-4 py-3 text-sm text-muted-foreground sm:col-span-2">
            <InfoIcon className="mt-0.5 size-4 shrink-0" />
            {hasInvoice ? (
              <p data-testid="event-linked-invoice-loading">
                Loading the linked invoice — margin appears once it&apos;s available.
              </p>
            ) : (
              <p data-testid="event-linked-invoice-missing">
                No invoice linked. That&apos;s expected for internal events; create or link one below
                to track billed vs. cost margin.
              </p>
            )}
          </div>
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ReceiptIcon className="size-4 text-muted-foreground" />
            Invoices &amp; hosts
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Field label="Linked invoices" icon={ReceiptIcon}>
            {quoteStart?.kind === "link" ? (
              <p className="text-sm text-muted-foreground" data-testid="event-quote-void-request">
                {linkedInvoice?.invoiceNumber ?? "The linked invoice"} is void. Create a new invoice in Ops
                Center and link it here.
              </p>
            ) : quoteStart ? (
              <div className="flex flex-wrap items-center gap-2">
                {quoteStart.kind === "request" ? (
                  <Button asChild type="button" size="sm" data-testid="create-quote-from-request">
                    <Link href={`/dashboard/ops-center/requests/${quoteStart.requestId}`}>
                      <ReceiptIcon />
                      Create quote from the booking request
                    </Link>
                  </Button>
                ) : (
                  <CreateQuoteButton eventId={eventId} disabled={hasUnsavedEdits} />
                )}
                {primaryIsVoid ? (
                  <span className="text-xs text-muted-foreground">The linked invoice is void.</span>
                ) : null}
                {hasUnsavedEdits && quoteStart.kind === "create" ? (
                  <span className="text-xs text-muted-foreground">Save your changes first.</span>
                ) : null}
              </div>
            ) : null}
            <EventLinkedInvoicesField
              eventId={eventId}
              eventTitle={draft.title}
              primaryInvoiceId={draft.invoiceId}
              additionalInvoiceIds={draft.additionalInvoiceIds}
              options={invoiceOptions}
              onChange={({ primaryInvoiceId, additionalInvoiceIds }, bookingInvoiceId) =>
                updateDraft({
                  invoiceId: primaryInvoiceId,
                  additionalInvoiceIds,
                  // The choice stays with its invoice while that invoice is the primary.
                  bookingInvoiceId:
                    bookingInvoiceId ??
                    (primaryInvoiceId === draft.bookingInvoiceId ? draft.bookingInvoiceId : ""),
                })
              }
            />
          </Field>
          <div className="grid gap-4 md:grid-cols-2">
            <Field label="Primary host" icon={BuildingsIcon}>
              {draft.invoiceId ? (
                <div className="flex h-9 items-center justify-between gap-2 border bg-muted/30 px-3 text-sm">
                  <span className="truncate">{invoicePrimaryHostName || "Set a host on the linked invoice."}</span>
                  <Link
                    href={`/dashboard/ops-center/invoices/${draft.invoiceId}`}
                    className="inline-flex shrink-0 items-center gap-1 text-xs text-primary hover:underline"
                  >
                    Edit on invoice
                    <ArrowSquareOutIcon className="size-3" />
                  </Link>
                </div>
              ) : (
                <PrimaryHostSelect
                  value={draft.hostGroupId}
                  onChange={(hostGroupId) =>
                    updateDraft({
                      hostGroupId,
                      additionalHostGroupIds: draft.additionalHostGroupIds.filter((id) => id !== hostGroupId),
                    })
                  }
                  options={hostGroupOptions}
                  allowCreate={canEdit}
                />
              )}
              {!draft.invoiceId && !draft.hostGroupId && eventData?.event.host ? (
                <p className="text-xs text-muted-foreground">
                  Legacy host: {eventData.event.host}. Pick the matching organization to link it.
                </p>
              ) : null}
            </Field>
            <Field label="Co-hosts" icon={BuildingsIcon}>
              <CoHostsSelect
                values={draft.additionalHostGroupIds}
                onChange={(additionalHostGroupIds) => updateDraft({ additionalHostGroupIds })}
                options={hostGroupOptions}
                primaryHostGroupId={effectivePrimaryHostGroupId}
              />
            </Field>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CoinsIcon className="size-4 text-muted-foreground" />
            Event Costs
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {seriesMeta ? (
            <div className="space-y-2 border border-dashed p-3">
              <p className="flex items-center gap-2 text-sm font-medium">
                <RepeatIcon className="size-4 text-muted-foreground" />
                Recurring series costs
              </p>
              <p className="text-xs text-muted-foreground">
                Per-occurrence template defaults and series-wide costs are managed on the{" "}
                <Link href={`/dashboard/events/series/${seriesMeta._id}`} className="underline">
                  series page
                </Link>
                . Crew cost remains unique to each occurrence.
              </p>
              <div className="grid gap-2 text-sm md:grid-cols-4">
                <p>Template artists / event: {formatUsd(seriesMeta.occurrenceBandsCostUsd ?? 0)}</p>
                <p>Template external / event: {formatUsd(seriesMeta.occurrenceExternalRentalsCostUsd ?? 0)}</p>
                <p>Template other / event: {formatUsd(seriesMeta.occurrenceOtherCostUsd ?? 0)}</p>
                <p>Series-wide recurring: {formatUsd(seriesRecurringTotalUsd)}</p>
              </div>
            </div>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Field
              label="Crew cost"
              icon={UsersThreeIcon}
              hint={
                computedCrewCost
                  ? `${formatHours(computedCrewCost.totalRegularHours)} ${tierNames.regular} · ${formatHours(computedCrewCost.totalOvertimeHours)} ${tierNames.overtime}`
                  : "Calculating from assigned shifts…"
              }
            >
              <UsdInput value={crewCostTotal.toFixed(2)} readOnly />
            </Field>
            <Field
              label="Artists"
              icon={MicrophoneStageIcon}
              hint={
                <>
                  From the Lineup: payouts, and booking prices not paid yet.{" "}
                  <Link href={getEventEditorTabPath(eventId, "artists")} className="underline">
                    Open the Lineup
                  </Link>
                </>
              }
            >
              <UsdInput value={bandsCostTotal.toFixed(2)} readOnly data-testid="event-artists-cost" />
            </Field>
            <Field label="External rentals">{costField("externalRentalsCostUsd")}</Field>
            <Field label="Other">{costField("otherCostUsd")}</Field>
          </div>

          <p className="text-xs text-muted-foreground">
            Crew cost is calculated from schedule shifts: open slots assume the same people stay on all day, and
            each person&apos;s first 8 hrs bill at their rate, the rest at 1.5×
            {computedCrewCost?.otPremium ? " (this event is OT: 1.5×, then double time after 8 hrs)." : "."}
            {computedCrewCost?.bufferPercent !== undefined && computedCrewCost.bufferPercent > 0
              ? ` Buffered crew cost (${computedCrewCost.bufferPercent}%): ${formatUsd(
                  computedCrewCost.bufferedTotalCostUsd ?? computedCrewCost.totalCostUsd,
                )}.`
              : null}
          </p>

          {isAdmin ? (
            <div className="grid gap-3 border border-dashed p-3 md:grid-cols-2">
              <div className="flex items-center gap-2">
                <Switch
                  id="event-billing-ot-premium"
                  checked={draft.otPremium}
                  onCheckedChange={(otPremium) => updateDraft({ otPremium })}
                />
                <Label htmlFor="event-billing-ot-premium" className="font-normal">
                  OT premium (1.5×, double time after 8 hrs)
                </Label>
              </div>
              <Field label="Per-event crew buffer %">
                <DraftTextInput
                  value={draft.crewCostBufferPercent}
                  onCommit={(crewCostBufferPercent) => updateDraft({ crewCostBufferPercent })}
                  placeholder="Use global default"
                />
              </Field>
              <p className="text-xs text-muted-foreground md:col-span-2">
                OT premium inflates Stanford input hours (1.5× for hours 1–8) and bills crew at 1.5× (double time
                after 8 hrs), on crew cost and on the linked invoice&apos;s crew lines. The invoice&apos;s Details sidebar
                has the same switch.
              </p>
            </div>
          ) : null}

          {computedCrewCost?.missingRateUsers?.length || computedCrewCost?.missingRateOpenSlotCount ? (
            <div className="flex items-start gap-2 border border-status-amber-500/40 bg-status-amber-500/10 p-2 text-xs text-status-amber-800">
              <WarningIcon className="mt-0.5 size-3.5 shrink-0" weight="fill" />
              <p>
                {computedCrewCost.missingRateUsers?.length ? (
                  <>
                    Missing hourly rates for: {computedCrewCost.missingRateUsers.join(", ")}. These rows are
                    included at $0.00 until a base rate is added.{" "}
                  </>
                ) : null}
                {computedCrewCost.missingRateOpenSlotCount ? (
                  <>
                    {computedCrewCost.missingRateOpenSlotCount} open slot
                    {computedCrewCost.missingRateOpenSlotCount === 1 ? " is" : "s are"} estimated at $0.00
                    because global Normal/Lead crew rates are unset.{" "}
                  </>
                ) : null}
                <Link href="/dashboard/users/crew-rates" className="underline underline-offset-2">
                  Manage crew rates
                </Link>
                .
              </p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {computedCrewCost ? (
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <ChartLineUpIcon className="size-4 text-muted-foreground" />
              Crew cost breakdown
            </CardTitle>
            <span className="text-xs text-muted-foreground">
              {tierNames.regular} {computedCrewCost.regularMultiplier}× · {tierNames.overtime} {computedCrewCost.overtimeMultiplier}×
            </span>
          </CardHeader>
          <CardContent className="space-y-2">
            {computedCrewCost.byScheduleBlock.length === 0 ? (
              <p className="text-sm text-muted-foreground">No schedule-linked crew shifts yet.</p>
            ) : (
              computedCrewCost.byScheduleBlock.map((block, index) => (
                <Collapsible key={block.scheduleBlockId ?? `${block.blockLabel}-${index}`} className="border">
                  <CollapsibleTrigger className="group flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted/40">
                    <span className="flex min-w-0 items-center gap-2">
                      <CaretDownIcon className="size-3.5 shrink-0 transition-transform group-data-[state=closed]:-rotate-90" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">
                          {block.blockLabel}
                          {block.blockType ? ` (${block.blockType})` : ""}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {tierNames.regularTitle} {formatHours(block.regularHours)} · {tierNames.overtime}{" "}
                          {formatHours(block.overtimeHours)}
                        </span>
                      </span>
                    </span>
                    <span className="text-sm font-semibold tabular-nums">{formatUsd(block.subtotalUsd)}</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="border-t">
                    <div className="hidden items-center gap-3 bg-muted/20 px-3 py-2 text-xs font-medium text-muted-foreground md:flex">
                      <span className="min-w-0 flex-1">Crew</span>
                      <span className="w-40 shrink-0">Shift</span>
                      <span className="w-24 shrink-0 text-right">Hours ({tierNames.columns})</span>
                      <span className="w-32 shrink-0 text-right">Rate ({tierNames.columns})</span>
                      <span className="w-20 shrink-0 text-right">Subtotal</span>
                    </div>
                    <ul className="divide-y">
                      {block.rows.map((row) => (
                        <li
                          key={row.shiftId}
                          className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs md:flex-nowrap"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium">{row.name}</p>
                            <p className="text-muted-foreground">{row.role || "—"}</p>
                            {row.missingRate ? (
                              <p className="text-2xs text-status-amber-700">Missing base rate</p>
                            ) : null}
                            {row.coveredHours > 0 ? (
                              <p className="text-2xs text-muted-foreground">
                                {formatHours(row.coveredHours)} already counted on an earlier shift
                              </p>
                            ) : null}
                          </div>
                          <span className="w-full text-muted-foreground md:w-40 md:shrink-0">
                            {formatDateTime(row.startsAt)} – {formatDateTime(row.endsAt)}
                          </span>
                          <RowCell className="w-24">
                            {formatHours(row.regularHours)} / {formatHours(row.overtimeHours)}
                          </RowCell>
                          <RowCell className="w-32">
                            {formatUsd(row.regularRateUsd)} / {formatUsd(row.overtimeRateUsd)}
                          </RowCell>
                          <RowCell className="w-20">{formatUsd(row.subtotalUsd)}</RowCell>
                        </li>
                      ))}
                    </ul>
                  </CollapsibleContent>
                </Collapsible>
              ))
            )}
          </CardContent>
        </Card>
      ) : null}
    </fieldset>
  );
}
