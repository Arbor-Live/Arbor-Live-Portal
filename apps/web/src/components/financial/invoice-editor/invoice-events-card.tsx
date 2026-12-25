"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { CalendarDotsIcon, InfoIcon, TrashIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { useBookingLinkPrompt, type BookingLinkChoice } from "@/components/events/booking-link-prompt";
import { EventSelect } from "@/components/events/event-select";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAppDialog } from "@/components/ui/app-dialog";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
import { notify } from "@/lib/notify";
import type { InvoiceDraft } from "./use-invoice-draft";

type LinkedRow = {
  _id: Id<"events">;
  title: string;
  startAt: number;
  /** A day bills through this quote; an extra keeps its own billing. */
  kind: "day" | "extra";
  tag: string;
};

/**
 * Why this quote's days can't change right now, if they can't. The server
 * refuses the same cases (`assertQuoteDaysCanChange`); saying it here keeps
 * staff from confirming something that then fails.
 */
function daysLockedReason(draft: InvoiceDraft): string | null {
  const { invoice, lines } = draft;
  if (!invoice) return null;
  if (invoice.status === "void") return "This quote is void. Unvoid it to change its events.";
  if (invoice.billingFinalizedAt) return "This is the final invoice. Reopen it to change its days.";
  const billsGearPerDay = [...lines.equipmentPackages, ...lines.equipmentTypes].some(
    (row) => row.basis === "per_occurrence",
  );
  if ((invoice.clientApprovalStatus ?? "pending") === "approved" && billsGearPerDay) {
    return "This quote is approved and bills equipment per day. Send it back for approval to change its days.";
  }
  return null;
}

/**
 * The events this quote bills, with a picker to link more and a way to take
 * one off. A second day forms a multi-day booking, so linking one asks first.
 * A series quote is linked from the series page, where its occurrences live.
 */
export function InvoiceEventsCard({ draft }: { draft: InvoiceDraft }) {
  const { activeInvoiceId, invoice, linkedEvent, linkedSeries, linkedDayEvents, otherLinkedEvents } = draft;
  const shown = Boolean(activeInvoiceId) && !linkedSeries;
  const events = useQuery(api.events.list, shown ? {} : "skip");
  const linkEvent = useMutation(api.invoices.linkEvent);
  const unlinkEvent = useMutation(api.invoices.unlinkEvent);
  const { confirm } = useAppDialog();
  const bookingLinkPrompt = useBookingLinkPrompt();
  const [busy, setBusy] = useState(false);
  const [gearNotice, setGearNotice] = useState<string | null>(null);

  const rows = useMemo((): LinkedRow[] => {
    const multiDay = linkedDayEvents.length > 1;
    return [
      ...linkedDayEvents.map((day, index) => ({
        _id: day._id,
        title: day.title,
        startAt: day.startAt,
        kind: "day" as const,
        tag: multiDay ? `Day ${index + 1}` : "Event",
      })),
      ...otherLinkedEvents.map((event) => ({
        _id: event._id,
        title: event.title,
        startAt: event.startAt,
        kind: "extra" as const,
        tag: "Separate event",
      })),
    ];
  }, [linkedDayEvents, otherLinkedEvents]);
  const linkedIds = useMemo(() => rows.map((row) => row._id as string), [rows]);

  if (!activeInvoiceId || !shown) return null;
  const invoiceId = activeInvoiceId;
  // Which events the quote bills decides what a pick does, so nothing can be
  // picked until they have loaded.
  const loaded = invoice !== undefined && linkedEvent !== undefined && events !== undefined;
  const lockedReason = daysLockedReason(draft);

  async function addEvent(eventId: string) {
    const picked = (events ?? []).find((row) => row._id === eventId);
    if (!picked || busy || !loaded || lockedReason) return;
    const billedElsewhere = Boolean(picked.invoiceId) && picked.invoiceId !== invoiceId;
    const joinsBooking = linkedDayEvents.length > 0;
    let as: BookingLinkChoice = billedElsewhere ? "extra" : "day";
    if (!billedElsewhere && joinsBooking) {
      const choice = await bookingLinkPrompt.ask({
        quoteLabel: invoice?.invoiceNumber ?? "This quote",
        eventTitle: picked.title,
        billedEventTitles: linkedDayEvents.map((day) => day.title),
      });
      if (!choice) return;
      as = choice;
    }
    setBusy(true);
    try {
      if (as === "day") draft.prepareForLinkedDay();
      const result = await linkEvent({
        id: invoiceId,
        eventId: picked._id,
        as,
        ...(as === "day" && joinsBooking ? { joinBooking: true } : {}),
      });
      if (as === "day") {
        // The quote took the event's host on the server. Only the host: picking
        // one by hand also resets the contact and pricing, which linking must not.
        if (result.eventHostGroupId && !draft.fields.groupId) {
          draft.setField("groupId", result.eventHostGroupId);
        }
        if (result.dueDate) draft.setField("dueDate", result.dueDate);
        // The crew and lineup that load next are not saved yet.
        draft.markUnsaved();
        setGearNotice(
          result.gearLeftAlone
            ? `${picked.title}'s pull list wasn't added to this quote. Equipment lines and every day's pull list are as they were; add its gear under Equipment to bill it.`
            : null,
        );
      }
      notify.success(
        as === "day"
          ? joinsBooking
            ? `${picked.title} is now a day of this booking.`
            : `${picked.title} linked. Its crew and lineup fill in below.`
          : billedElsewhere
            ? `${picked.title} has its own invoice, so this quote was added as an extra invoice.`
            : `${picked.title} linked as a separate event.`,
      );
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not link the event."));
    } finally {
      setBusy(false);
    }
  }

  async function removeEvent(row: LinkedRow) {
    if (busy || !loaded) return;
    const isLastDay = row.kind === "day" && linkedDayEvents.length <= 1;
    if (row.kind === "day") {
      const confirmed = await confirm({
        title: `Take ${row.title} off this quote?`,
        description: isLastDay
          ? "Crew lines from its Run of Show come off the quote. Artist lines stay as plain lines, and so does everything you added by hand."
          : "Its crew and artist lines come off the quote. Equipment lines stay billed, and so does everything you added by hand.",
        confirmLabel: "Take off",
      });
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      await unlinkEvent({ id: invoiceId, eventId: row._id });
      if (row.kind === "day") {
        draft.forgetLinkedDay(row._id, isLastDay);
        // The server changed the stored lines; what shows now is not saved yet.
        draft.markUnsaved();
        setGearNotice(null);
      }
      notify.success(`${row.title} is off this quote.`);
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not take the event off this quote."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-testid="invoice-events-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarDotsIcon className="size-4 text-muted-foreground" aria-hidden />
          Events
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {rows.length > 0 ? (
          <ul className="space-y-1" data-testid="invoice-linked-events">
            {rows.map((row) => {
              const locked = row.kind === "day" && lockedReason !== null;
              return (
                <li
                  key={`${row.kind}-${row._id}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-1 border px-2 py-1.5 text-sm"
                  data-testid={`invoice-linked-event-${row.kind}`}
                >
                  <span className="text-xs text-muted-foreground">{row.tag}</span>
                  <span className="min-w-0 truncate font-medium">{row.title}</span>
                  <span className="text-muted-foreground tabular-nums">{formatDate(row.startAt)}</span>
                  <span className="ml-auto flex items-center gap-1">
                    <Button asChild type="button" variant="outline" size="sm">
                      <Link href={`/dashboard/events/${row._id}`}>Open</Link>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Take ${row.title} off this quote`}
                      title={locked ? lockedReason : undefined}
                      disabled={busy || !loaded || locked}
                      onClick={() => void removeEvent(row)}
                    >
                      <TrashIcon className="size-4" />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
        {lockedReason ? (
          <p className="text-sm text-muted-foreground" data-testid="invoice-events-locked">
            {lockedReason}
          </p>
        ) : (
          <EventSelect
            value=""
            onChange={(eventId) => void addEvent(eventId)}
            excludeIds={linkedIds}
            disabled={busy || !loaded}
            placeholder="Search events…"
            emptyLabel={!loaded ? "Loading events…" : rows.length > 0 ? "Link another event" : "Link an event"}
          />
        )}
        {gearNotice ? (
          <p
            className="flex items-start gap-2 border border-dashed px-2 py-1.5 text-sm text-muted-foreground"
            data-testid="invoice-events-gear-notice"
          >
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            {gearNotice}
          </p>
        ) : null}
      </CardContent>
      {bookingLinkPrompt.dialog}
    </Card>
  );
}
