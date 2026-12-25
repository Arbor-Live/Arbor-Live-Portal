"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { useMutation } from "convex/react";
import {
  ArrowLeftIcon,
  ArrowSquareOutIcon,
  CalendarBlankIcon,
  CopyIcon,
  DotsThreeIcon,
  EnvelopeSimpleIcon,
  ReceiptIcon,
  UserCircleIcon,
} from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { copyBookingAddress } from "@/components/email-threads/booking-messages";
import { useBookingThread, useMarkThreadRead } from "@/components/email-threads/booking-thread";
import { EmailConversation } from "@/components/email-threads/email-conversation";
import { ReplyComposer } from "@/components/email-threads/reply-composer";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
import { notify } from "@/lib/notify";
import type { InboxThread } from "./inbox-model";

export const INBOX_REPLY_PREFIX = "inbox-reply";

function MetaBit({ icon: Icon, children }: { icon: typeof CalendarBlankIcon; children: React.ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <Icon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** The open conversation: who it's with, the thread, and the reply box. */
export function InboxThreadPane(props: {
  summary: InboxThread;
  onBack: () => void;
  onMarkedUnread: () => void;
  /** The listed thread merged into its booking's thread; follow it there. */
  onMerged: (threadId: Id<"emailThreads">) => void;
}) {
  const { summary, onMerged } = props;
  const data = useBookingThread(summary.record);
  const markRead = useMutation(api.emailInbox.markRead);
  const markUnread = useMutation(api.emailInbox.markUnread);

  // The booking shows a different thread than the row that was opened: that row is
  // a split the booking hasn't merged yet. Opening it merges it (and marks it read).
  const shownThreadId = data?.thread?.id;
  const stale = shownThreadId !== undefined && shownThreadId !== summary.threadId;
  // Only once the row is the booking's thread: marking that one first would merge the opened
  // row away before its own markRead could say where it went, and the pane would close.
  useMarkThreadRead(stale ? undefined : data);
  const mergeAsked = useRef(false);
  useEffect(() => {
    if (!stale || !data?.canReply || mergeAsked.current) return;
    mergeAsked.current = true;
    void markRead({ threadId: summary.threadId })
      .then((result) => {
        if (result && result.threadId !== summary.threadId) onMerged(result.threadId);
      })
      .catch(() => {});
  }, [stale, data?.canReply, markRead, summary.threadId, onMerged]);
  const addFilesToEventId: Id<"events"> | null =
    ("eventId" in summary.record ? summary.record.eventId : null) ?? null;

  async function onMarkUnread() {
    try {
      await markUnread({ threadId: summary.threadId });
      props.onMarkedUnread();
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not mark it unread."));
    }
  }

  return (
    <div className="flex min-h-full flex-col" data-testid="inbox-thread">
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b bg-card/95 px-4 py-3 backdrop-blur supports-[backdrop-filter]:bg-card/80">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ml-2 lg:hidden"
          aria-label="Back to the inbox"
          onClick={props.onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="truncate text-base font-semibold" data-testid="inbox-thread-title">
            {summary.title}
          </h2>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {summary.clientName ? <MetaBit icon={UserCircleIcon}>{summary.clientName}</MetaBit> : null}
            {summary.reference ? <MetaBit icon={ReceiptIcon}>{summary.reference}</MetaBit> : null}
            {summary.eventStartAt ? (
              <MetaBit icon={CalendarBlankIcon}>{formatDate(summary.eventStartAt)}</MetaBit>
            ) : null}
            {summary.managerName ? <span>Managed by {summary.managerName}</span> : null}
          </div>
        </div>
        <Button asChild variant="outline" size="sm" className="hidden sm:inline-flex">
          <Link href={summary.href}>
            Open booking
            <ArrowSquareOutIcon className="size-3" aria-hidden />
          </Link>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="More for this conversation">
              <DotsThreeIcon weight="bold" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void onMarkUnread()}>
              <EnvelopeSimpleIcon />
              Mark unread
            </DropdownMenuItem>
            {data?.address ? (
              <DropdownMenuItem onSelect={() => void copyBookingAddress(data.address!)}>
                <CopyIcon />
                Copy booking address
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href={summary.href}>
                <ArrowSquareOutIcon />
                Open booking
              </Link>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="flex-1 space-y-4 p-4">
        {data === undefined ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-48 w-full" />
          </div>
        ) : (
          <>
            <EmailConversation data={data} readOnly={false} addFilesToEventId={addFilesToEventId} />
            {data.client && data.canReply ? (
              <TooltipProvider delayDuration={250}>
                <ReplyComposer
                  key={summary.threadId}
                  record={summary.record}
                  idPrefix={INBOX_REPLY_PREFIX}
                  client={data.client}
                  standingCc={data.standingCc}
                  threadPeople={data.threadPeople}
                  canAttachQuote={data.canAttachQuote}
                  manager={data.manager}
                  draftScope={data.draftScope}
                />
              </TooltipProvider>
            ) : (
              <p className="border border-dashed px-3 py-4 text-center text-sm text-muted-foreground">
                This booking has no client email to reply to. Add one on the booking first.
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
