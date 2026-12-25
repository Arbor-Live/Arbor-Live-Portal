"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useConvex } from "convex/react";
import { TrashIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { useBookingLinkPrompt } from "@/components/events/booking-link-prompt";
import { Button } from "@/components/ui/button";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/inventory/searchable-select";
import { getConvexErrorMessage } from "@/lib/convex-error";
import {
  addLinkedInvoice,
  bookingChoice,
  makePrimaryInvoice,
  removeLinkedInvoice,
  type LinkedInvoiceIds,
} from "@/lib/event-linked-invoices";
import { notify } from "@/lib/notify";

/** Matches `MAX_ADDITIONAL_INVOICES_PER_EVENT` in `eventInvoiceLinks.ts`. */
const MAX_ADDITIONAL_INVOICES = 12;

export function EventLinkedInvoicesField({
  eventId,
  eventTitle,
  primaryInvoiceId,
  additionalInvoiceIds,
  options,
  onChange,
}: {
  /** The event being edited, so "already bills another event" leaves it out. */
  eventId: Id<"events">;
  eventTitle: string;
  primaryInvoiceId: string;
  additionalInvoiceIds: string[];
  options: SearchableSelectOption[];
  /**
   * `bookingInvoiceId` is set when the user chose to bill this event as a day
   * of that invoice's booking; the save carries the choice to the server.
   */
  onChange: (next: LinkedInvoiceIds, bookingInvoiceId?: string) => void;
}) {
  const convex = useConvex();
  const bookingLinkPrompt = useBookingLinkPrompt();
  const [checking, setChecking] = useState(false);
  const linkedIds = [
    ...(primaryInvoiceId ? [primaryInvoiceId] : []),
    ...additionalInvoiceIds.filter((id) => id && id !== primaryInvoiceId),
  ];
  const optionById = new Map(options.map((option) => [option.value, option]));
  const addOptions = options.filter((option) => option.value && !linkedIds.includes(option.value));
  const atAdditionalLimit = additionalInvoiceIds.length >= MAX_ADDITIONAL_INVOICES;
  const current = { primaryInvoiceId, additionalInvoiceIds };
  // The booking check awaits a query and sometimes a question. What it then
  // changes is the links as they are by then, not as they were when it began.
  const latestLinks = useRef<LinkedInvoiceIds>(current);
  useEffect(() => {
    latestLinks.current = { primaryInvoiceId, additionalInvoiceIds };
  }, [primaryInvoiceId, additionalInvoiceIds]);

  /**
   * How an invoice joins as this event's primary. Leading the event groups it
   * with any event the invoice already bills, so that is asked first. `asked`
   * says the user really made the choice; null means they dismissed it.
   */
  async function askHowToLead(invoiceId: string) {
    const billed = (
      await convex.query(api.invoices.listPrimaryEvents, { id: invoiceId as Id<"invoices"> })
    ).filter((event) => event._id !== eventId);
    if (billed.length === 0) return { as: "day" as const, asked: false };
    const choice = await bookingLinkPrompt.ask({
      quoteLabel: optionById.get(invoiceId)?.label ?? "This invoice",
      eventTitle: eventTitle.trim() || "this event",
      billedEventTitles: billed.map((event) => event.title),
    });
    return choice ? { as: choice, asked: true } : null;
  }

  /** One check at a time, with a failed lookup reported instead of guessed around. */
  async function withBookingCheck(run: () => Promise<void>) {
    if (checking) return;
    setChecking(true);
    try {
      await run();
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not check what this invoice already bills."));
    } finally {
      setChecking(false);
    }
  }

  function addInvoice(invoiceId: string) {
    if (!invoiceId || linkedIds.includes(invoiceId) || atAdditionalLimit) return;
    if (primaryInvoiceId) {
      onChange(addLinkedInvoice(current, invoiceId));
      return;
    }
    void withBookingCheck(async () => {
      const choice = await askHowToLead(invoiceId);
      const links = latestLinks.current;
      const alreadyLinked = links.primaryInvoiceId === invoiceId || links.additionalInvoiceIds.includes(invoiceId);
      if (choice && !alreadyLinked) {
        onChange(addLinkedInvoice(links, invoiceId, choice.as), bookingChoice(choice, invoiceId));
      }
    });
  }

  function removeInvoice(invoiceId: string) {
    const next = additionalInvoiceIds[0];
    if (invoiceId !== primaryInvoiceId || !next) {
      onChange(removeLinkedInvoice(current, invoiceId, false));
      return;
    }
    // The next invoice takes over as primary unless that would form a booking.
    void withBookingCheck(async () => {
      const billed = (
        await convex.query(api.invoices.listPrimaryEvents, { id: next as Id<"invoices"> })
      ).filter((event) => event._id !== eventId);
      onChange(removeLinkedInvoice(latestLinks.current, invoiceId, billed.length === 0));
    });
  }

  function makePrimary(invoiceId: string) {
    void withBookingCheck(async () => {
      const choice = await askHowToLead(invoiceId);
      if (choice?.as === "day") {
        onChange(makePrimaryInvoice(latestLinks.current, invoiceId), bookingChoice(choice, invoiceId));
      }
    });
  }

  return (
    <div className="space-y-2" data-testid="event-linked-invoices">
      {atAdditionalLimit ? (
        <p className="text-sm text-muted-foreground">Additional invoices max {MAX_ADDITIONAL_INVOICES}.</p>
      ) : (
        <SearchableSelect
          value=""
          onChange={addInvoice}
          options={addOptions}
          placeholder="Search invoices…"
          emptyLabel="Add invoice"
          disabled={checking}
        />
      )}
      {linkedIds.length > 0 ? (
        <ul className="space-y-1">
          {linkedIds.map((invoiceId) => {
            const option = optionById.get(invoiceId);
            const label = option?.label ?? "Invoice";
            const isPrimary = invoiceId === primaryInvoiceId;
            // One invoice that is the primary needs no tag; anything else says what it is.
            const tag = isPrimary ? (linkedIds.length > 1 ? "Primary" : null) : primaryInvoiceId ? null : "Extra invoice";
            return (
              <li
                key={invoiceId}
                className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1.5 text-sm"
              >
                <span className="min-w-0 truncate font-medium">{label}</span>
                {option?.description ? (
                  <span className="min-w-0 truncate text-muted-foreground">{option.description}</span>
                ) : null}
                {tag ? <span className="text-xs text-muted-foreground">{tag}</span> : null}
                <span className="ml-auto flex items-center gap-1">
                  {!isPrimary ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-1"
                      disabled={checking}
                      onClick={() => makePrimary(invoiceId)}
                    >
                      Make primary
                    </Button>
                  ) : null}
                  <Button asChild type="button" variant="outline" size="sm">
                    <Link href={`/dashboard/ops-center/invoices/${invoiceId}`}>Open</Link>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${label}`}
                    disabled={checking}
                    onClick={() => removeInvoice(invoiceId)}
                  >
                    <TrashIcon className="size-4" />
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {bookingLinkPrompt.dialog}
    </div>
  );
}
