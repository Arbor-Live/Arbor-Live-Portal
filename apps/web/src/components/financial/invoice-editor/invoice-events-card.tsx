"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { CalendarDotsIcon, TrashIcon } from "@phosphor-icons/react";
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
 * The events this quote bills, with a picker to link more and a way to take
 * one off. A second day forms a multi-day booking, so linking one asks first.
 * A series quote is linked from the series page, where its occurrences live.
 */
export function InvoiceEventsCard({ draft }: { draft: InvoiceDraft }) {
  const { activeInvoiceId, invoice, linkedSeries, linkedDayEvents, otherLinkedEvents } = draft;
  const editable = Boolean(activeInvoiceId) && !linkedSeries;
  const events = useQuery(api.events.list, editable ? {} : "skip");
  const linkEvent = useMutation(api.invoices.linkEvent);
  const unlinkEvent = useMutation(api.invoices.unlinkEvent);
  const { confirm } = useAppDialog();
  const bookingLinkPrompt = useBookingLinkPrompt();
  const [busy, setBusy] = useState(false);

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

  if (!activeInvoiceId || !editable) return null;
  const invoiceId = activeInvoiceId;

  async function addEvent(eventId: string) {
    const picked = (events ?? []).find((row) => row._id === eventId);
    if (!picked || busy) return;
    const billedElsewhere = Boolean(picked.invoiceId) && picked.invoiceId !== invoiceId;
    let as: BookingLinkChoice = billedElsewhere ? "extra" : "day";
    if (!billedElsewhere && linkedDayEvents.length > 0) {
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
      if (as === "day") draft.expectLinkedLineup();
      const result = await linkEvent({ id: invoiceId, eventId: picked._id, as });
      // The quote took the event's host on the server. Only the host: picking
      // one by hand also resets the contact and pricing, which linking must not.
      if (result.eventHostGroupId && !draft.fields.groupId) {
        draft.setField("groupId", result.eventHostGroupId);
      }
      notify.success(
        as === "day"
          ? linkedDayEvents.length > 0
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
    if (busy) return;
    const isLastDay = row.kind === "day" && linkedDayEvents.length <= 1;
    if (row.kind === "day") {
      const confirmed = await confirm({
        title: `Take ${row.title} off this quote?`,
        description: isLastDay
          ? "Crew lines from its Run of Show come off the quote. Lines you added by hand stay."
          : "Its crew and artist lines come off the quote. Lines you added by hand stay.",
        confirmLabel: "Take off",
      });
      if (!confirmed) return;
    }
    setBusy(true);
    try {
      await unlinkEvent({ id: invoiceId, eventId: row._id });
      if (row.kind === "day") draft.forgetLinkedDay(row._id, isLastDay);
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
            {rows.map((row) => (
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
                    disabled={busy}
                    onClick={() => void removeEvent(row)}
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <EventSelect
          value=""
          onChange={(eventId) => void addEvent(eventId)}
          excludeIds={linkedIds}
          disabled={busy}
          placeholder="Search events…"
          emptyLabel={rows.length > 0 ? "Link another event" : "Link an event"}
        />
      </CardContent>
      {bookingLinkPrompt.dialog}
    </Card>
  );
}
