"use client";

import Link from "next/link";
import { useState } from "react";
import { useAction } from "convex/react";
import { CopyIcon, EnvelopeSimpleIcon, TrayIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { emailSummaryToast } from "@/lib/email-summary-toast";
import { notify } from "@/lib/notify";
import {
  type BookingMessagesRecord,
  useBookingThread,
  useMarkThreadRead,
} from "./booking-thread";
import { EmailConversation } from "./email-conversation";
import { ReplyComposer } from "./reply-composer";

export type { BookingMessagesRecord } from "./booking-thread";

export async function copyBookingAddress(address: string) {
  try {
    await navigator.clipboard.writeText(address);
    notify.success("Booking address copied.");
  } catch {
    notify.error("Could not copy the booking address.");
  }
}

function AddSummaryButton({ eventId }: { eventId: Id<"events"> }) {
  const addSummary = useAction(api.bookingSummary.addSummaryToEventNotes);
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    try {
      const toast = emailSummaryToast(await addSummary({ eventId }));
      if (toast.kind === "success") notify.success(toast.message);
      else notify.info(toast.message);
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not add the summary."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={busy}
      onClick={() => void onClick()}
      data-testid="add-email-summary"
    >
      {busy ? "Summarizing…" : "Add summary to notes"}
    </Button>
  );
}

export function BookingAddress({ address }: { address: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1">
      <code className="min-w-0 truncate text-xs text-muted-foreground" data-testid="booking-address">
        {address}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label="Copy booking address"
        title="Copy booking address"
        onClick={() => void copyBookingAddress(address)}
      >
        <CopyIcon aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The booking's email conversation and the reply box. The request, its invoice
 * and its event all show the same thread (see `emailThreads.getForRecord`), and
 * so does the inbox. `readOnly` hides everything that sends or changes the booking.
 */
export function BookingMessages(props: { record: BookingMessagesRecord; readOnly?: boolean }) {
  const readOnly = props.readOnly ?? false;
  const data = useBookingThread(props.record);
  useMarkThreadRead(data);
  // Unlike a message's readOnly, this does not depend on being allowed to reply.
  const addFilesToEventId = "eventId" in props.record && !readOnly ? props.record.eventId : null;
  const idPrefix = `booking-reply-${Object.keys(props.record)[0]}`;

  return (
    <Card data-testid="booking-messages">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <EnvelopeSimpleIcon className="size-4 text-muted-foreground" aria-hidden />
          Email
          {data && data.thread ? (
            <span className="text-xs font-normal text-muted-foreground tabular-nums">
              {data.thread.messageCount > data.messages.length
                ? `Latest ${data.messages.length} of ${data.thread.messageCount}`
                : data.thread.messageCount}
            </span>
          ) : null}
        </CardTitle>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {"eventId" in props.record &&
          !readOnly &&
          data?.messages.some((message) => message.direction === "inbound") ? (
            <AddSummaryButton eventId={props.record.eventId} />
          ) : null}
          {data?.thread && data.canReply ? (
            <Button asChild variant="ghost" size="xs" data-testid="open-in-inbox">
              <Link href={`/dashboard/inbox?thread=${data.thread.id}`}>
                <TrayIcon />
                Open in inbox
              </Link>
            </Button>
          ) : null}
          {data?.address ? <BookingAddress address={data.address} /> : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {data === undefined ? (
          <div className="space-y-2">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : (
          <>
            <EmailConversation data={data} readOnly={readOnly} addFilesToEventId={addFilesToEventId} />
            {data.client && data.canReply && !readOnly ? (
              <TooltipProvider delayDuration={250}>
                <ReplyComposer
                  // A different booking is a different draft, never this one's text.
                  key={JSON.stringify(props.record)}
                  record={props.record}
                  idPrefix={idPrefix}
                  client={data.client}
                  standingCc={data.standingCc}
                  threadPeople={data.threadPeople}
                  canAttachQuote={data.canAttachQuote}
                  manager={data.manager}
                  draftScope={data.draftScope}
                />
              </TooltipProvider>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
