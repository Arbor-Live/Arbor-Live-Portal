"use client";

import Link from "next/link";
import { CalendarDotsIcon, InfoIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { pullListNotOnQuote } from "./invoice-draft-model";
import type { InvoiceDraft } from "./use-invoice-draft";

/**
 * The events this quote bills: its days, and events that carry it as an extra
 * invoice. Events are linked and unlinked from the event's Billing tab. A
 * series quote lists its occurrences on the series page instead.
 */
export function InvoiceEventsCard({ draft }: { draft: InvoiceDraft }) {
  const { activeInvoiceId, linkedEvent, linkedSeries, linkedDayEvents, otherLinkedEvents, lines } = draft;
  // `linkedEvent` is undefined while it loads, and null when the quote has no event.
  if (!activeInvoiceId || linkedSeries || linkedEvent === undefined) return null;

  const multiDay = linkedDayEvents.length > 1;
  const rows = [
    ...linkedDayEvents.map((day, index) => ({
      ...day,
      kind: "day" as const,
      tag: multiDay ? `Day ${index + 1}` : "Event",
    })),
    ...otherLinkedEvents.map((event) => ({ ...event, kind: "extra" as const, tag: "Separate event" })),
  ];
  const showPullListNote = pullListNotOnQuote({
    daysWithPullListGear: linkedEvent?.daysWithPullListGear ?? 0,
    equipmentLineCount: lines.equipmentPackages.length + lines.equipmentTypes.length,
  });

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
                <Button asChild type="button" variant="outline" size="sm" className="ml-auto">
                  <Link href={`/dashboard/events/${row._id}/billing`}>Open</Link>
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground" data-testid="invoice-events-empty">
            No event is linked. Link this quote from the event&apos;s Billing tab.
          </p>
        )}
        {showPullListNote ? (
          <p
            className="flex items-start gap-2 border border-dashed px-2 py-1.5 text-sm text-muted-foreground"
            data-testid="invoice-pull-list-note"
          >
            <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
            The pull list isn&apos;t on this quote. Add the gear under Equipment to bill it.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
