"use client";

import { forwardRef } from "react";
import { PaperclipIcon, UserCircleIcon } from "@phosphor-icons/react";
import { BoringUserAvatar } from "@/components/account/user-avatar";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { senderLabel } from "@/components/email-threads/email-message";
import type { InboxThread, UnmatchedEmail } from "./inbox-model";

function RowTime({ at }: { at: number }) {
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={formatDateTime(at)}
      className="shrink-0 text-xs text-muted-foreground tabular-nums"
    >
      {formatRelativeTime(at)}
    </time>
  );
}

function UnreadDot({ show }: { show: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute top-4.5 left-1.5 size-2 rounded-full bg-status-blue-500 transition-opacity",
        show ? "opacity-100" : "opacity-0",
      )}
    />
  );
}

/** One conversation in the inbox list. */
export const InboxRow = forwardRef<
  HTMLButtonElement,
  { thread: InboxThread; active: boolean; onOpen: () => void }
>(function InboxRow({ thread, active, onOpen }, ref) {
  const last = thread.lastMessage;
  // First names only; outbound mail is "Alex", whoever on the team sent it, never a blanket "You".
  const who = senderLabel(last).split(" ")[0];
  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      aria-current={active ? "true" : undefined}
      data-testid="inbox-row"
      data-unread={thread.unread || undefined}
      className={cn(
        "relative flex w-full min-w-0 gap-3 py-3 pr-3 pl-5 text-left transition-colors outline-none",
        "hover:bg-muted/50 focus-visible:bg-muted/60",
        active && "bg-accent hover:bg-accent before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary",
      )}
    >
      <UnreadDot show={thread.unread} />
      {thread.unread ? <span className="sr-only">Unread: </span> : null}
      <BoringUserAvatar
        email={last.direction === "inbound" ? last.fromEmail : undefined}
        name={thread.clientName ?? thread.title}
        size={32}
        className="mt-0.5 shrink-0"
      />
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className={cn("min-w-0 flex-1 truncate text-sm", thread.unread ? "font-semibold" : "font-medium")}>
            {thread.title}
          </span>
          <RowTime at={last.receivedAt} />
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {[thread.clientName, thread.reference].filter(Boolean).join(" · ")}
        </span>
        <span
          className={cn(
            "line-clamp-2 text-sm/snug",
            thread.unread ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <span className="font-medium">{who}: </span>
          {last.snippet}
        </span>
        <span className="flex flex-wrap items-center gap-1.5 pt-1 empty:hidden">
          {thread.needsReply ? (
            <span className="inline-flex h-5 items-center rounded-md bg-status-amber-500/15 px-1.5 text-2xs font-medium text-status-amber-800 dark:text-status-amber-200">
              Needs reply
            </span>
          ) : null}
          {thread.mine ? (
            <span className="inline-flex items-center gap-1 text-2xs text-muted-foreground" title="You manage or follow this booking">
              <UserCircleIcon className="size-3.5" aria-hidden />
              Mine
            </span>
          ) : null}
          {last.attachmentCount > 0 ? (
            <PaperclipIcon className="size-3.5 text-muted-foreground" aria-label="Has attachments" />
          ) : null}
          {thread.messageCount > 1 ? (
            <span className="text-2xs text-muted-foreground tabular-nums">{thread.messageCount} emails</span>
          ) : null}
        </span>
      </span>
    </button>
  );
});

export const UnmatchedRow = forwardRef<
  HTMLButtonElement,
  { email: UnmatchedEmail; active: boolean; onOpen: () => void }
>(function UnmatchedRow({ email, active, onOpen }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onOpen}
      aria-current={active ? "true" : undefined}
      data-testid="inbox-unmatched-row"
      className={cn(
        "relative flex w-full min-w-0 gap-3 py-3 pr-3 pl-5 text-left transition-colors outline-none",
        "hover:bg-muted/50 focus-visible:bg-muted/60",
        active && "bg-accent hover:bg-accent before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary",
      )}
    >
      <BoringUserAvatar email={email.fromEmail} name={email.fromName} size={32} className="mt-0.5 shrink-0" />
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{email.fromName ?? email.fromEmail}</span>
          <RowTime at={email.receivedAt} />
        </span>
        <span className="block truncate text-xs">{email.subject || "(no subject)"}</span>
        <span className="line-clamp-2 text-sm/snug text-muted-foreground">{email.bodyText}</span>
      </span>
    </button>
  );
});
