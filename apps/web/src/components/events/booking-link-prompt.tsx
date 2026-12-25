"use client";

import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * How an event joins a quote that already bills another event: as a day of
 * one booking (the quote becomes its primary invoice and the events group),
 * or as a separate event that also has this quote (an extra invoice).
 */
export type BookingLinkChoice = "day" | "extra";

type BookingLinkQuestion = {
  /** The quote, e.g. its invoice number. */
  quoteLabel: string;
  /** The event being linked. */
  eventTitle: string;
  /** The events the quote already bills. */
  billedEventTitles: string[];
};

function listTitles(titles: string[]) {
  if (titles.length <= 2) return titles.join(" and ");
  return `${titles[0]} and ${titles.length - 1} more`;
}

/**
 * Linking a second event to a quote used to group the two into a multi-day
 * booking without asking. `ask` resolves with the choice, or null on cancel;
 * render `dialog` once in the component that asks.
 */
export function useBookingLinkPrompt() {
  const [request, setRequest] = useState<
    (BookingLinkQuestion & { resolve: (choice: BookingLinkChoice | null) => void }) | null
  >(null);

  const ask = useCallback(
    (question: BookingLinkQuestion) =>
      new Promise<BookingLinkChoice | null>((resolve) => setRequest({ ...question, resolve })),
    [],
  );

  function close(choice: BookingLinkChoice | null) {
    request?.resolve(choice);
    setRequest(null);
  }

  const dialog = (
    <Dialog
      open={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) close(null);
      }}
    >
      <DialogContent data-testid="booking-link-prompt" showCloseButton={false} className="sm:max-w-md">
        {request ? (
          <>
            <DialogHeader>
              <DialogTitle>How should {request.eventTitle} be billed?</DialogTitle>
              <DialogDescription>
                {request.quoteLabel} already bills {listTitles(request.billedEventTitles)}. Days of one
                booking share the quote, its crew lines and one booking page. A separate event keeps
                its own status and host.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <Button
                type="button"
                className="h-auto justify-start py-2 text-left whitespace-normal"
                data-testid="booking-link-as-day"
                onClick={() => close("day")}
              >
                Bill these as days of one booking
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-auto justify-start py-2 text-left whitespace-normal"
                data-testid="booking-link-as-extra"
                onClick={() => close("extra")}
              >
                Keep as a separate event (add as an extra invoice)
              </Button>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => close(null)}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );

  return { ask, dialog };
}
