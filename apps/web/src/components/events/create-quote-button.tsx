"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { useMutation } from "convex/react";
import { ReceiptIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { useSessionShell, useSessionViewer } from "@/components/session-shell-provider";
import { Button } from "@/components/ui/button";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

/** The quote editor, told to save the lines the new quote's link fills in. */
export function prefilledQuoteHref(invoiceId: string) {
  return `/dashboard/ops-center/invoices/${invoiceId}?prefill=1`;
}

/**
 * One click from an event to its quote: a draft that is already the event's
 * invoice (every day's, on a multi-day booking), opened in the editor with
 * host, crew, lineup and pull-list lines filled in.
 */
export function CreateQuoteButton({
  eventId,
  disabled,
}: {
  /** The event, or any day of the booking, to bill. */
  eventId: Id<"events">;
  disabled?: boolean;
}) {
  const router = useRouter();
  const shell = useSessionShell();
  const viewer = useSessionViewer();
  const createDraftForEvent = useMutation(api.invoices.createDraftForEvent);
  const [creating, setCreating] = useState(false);

  async function createQuote() {
    const userId = viewer?.userId;
    if (!userId || creating) return;
    setCreating(true);
    try {
      const result = await createDraftForEvent({
        eventId,
        managerUserId: userId,
        managerName: shell?.account?.name ?? "Manager",
        managerEmail: shell?.account?.email ?? undefined,
      });
      router.push(prefilledQuoteHref(result.id));
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not create the quote."));
      setCreating(false);
    }
  }

  return (
    <Button
      type="button"
      size="sm"
      data-testid="create-quote-from-event"
      disabled={disabled || !viewer?.userId || creating}
      onClick={() => void createQuote()}
    >
      <ReceiptIcon />
      {creating ? "Creating quote…" : "Create quote"}
    </Button>
  );
}
