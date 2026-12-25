"use client";

import Link from "next/link";
import { useState } from "react";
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
import { addLinkedInvoice, type LinkedInvoiceIds } from "@/lib/event-linked-invoices";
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
  onChange: (next: LinkedInvoiceIds) => void;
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

  async function addInvoice(invoiceId: string) {
    if (!invoiceId || linkedIds.includes(invoiceId) || atAdditionalLimit || checking) return;
    if (primaryInvoiceId) {
      onChange(addLinkedInvoice(current, invoiceId));
      return;
    }
    // Making it the primary groups this event with any event it already bills
    // into one multi-day booking, so ask before doing that.
    setChecking(true);
    try {
      const billed = (
        await convex.query(api.invoices.listPrimaryEvents, { id: invoiceId as Id<"invoices"> })
      ).filter((event) => event._id !== eventId);
      if (billed.length === 0) {
        onChange(addLinkedInvoice(current, invoiceId));
        return;
      }
      const choice = await bookingLinkPrompt.ask({
        quoteLabel: optionById.get(invoiceId)?.label ?? "This invoice",
        eventTitle: eventTitle.trim() || "this event",
        billedEventTitles: billed.map((event) => event.title),
      });
      if (choice) onChange(addLinkedInvoice(current, invoiceId, choice));
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not check what this invoice already bills."));
    } finally {
      setChecking(false);
    }
  }

  function removeInvoice(invoiceId: string) {
    if (invoiceId === primaryInvoiceId) {
      const [nextPrimary, ...rest] = additionalInvoiceIds;
      onChange({ primaryInvoiceId: nextPrimary ?? "", additionalInvoiceIds: rest });
      return;
    }
    onChange({
      primaryInvoiceId,
      additionalInvoiceIds: additionalInvoiceIds.filter((id) => id !== invoiceId),
    });
  }

  function makePrimary(invoiceId: string) {
    if (invoiceId === primaryInvoiceId) return;
    onChange({
      primaryInvoiceId: invoiceId,
      additionalInvoiceIds: [
        ...(primaryInvoiceId ? [primaryInvoiceId] : []),
        ...additionalInvoiceIds.filter((id) => id !== invoiceId),
      ],
    });
  }

  return (
    <div className="space-y-2" data-testid="event-linked-invoices">
      {atAdditionalLimit ? (
        <p className="text-sm text-muted-foreground">Additional invoices max {MAX_ADDITIONAL_INVOICES}.</p>
      ) : (
        <SearchableSelect
          value=""
          onChange={(invoiceId) => void addInvoice(invoiceId)}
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
