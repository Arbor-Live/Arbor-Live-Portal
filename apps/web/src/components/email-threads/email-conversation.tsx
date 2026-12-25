"use client";

import { useMemo, useState } from "react";
import { type Id } from "@/lib/convex-api";
import { EmptyState } from "@/components/list-page";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useNow } from "@/lib/use-now";
import { plural } from "@/lib/format";
import type { BookingThread, ThreadMessage } from "./booking-thread";
import type { Recipient } from "./recipient-chip";
import {
  CollapsedMessageRow,
  FailedReplyCard,
  MessageCard,
  PendingReplyCard,
} from "./email-message";

/** The newest emails open in full; older ones fold to a line each. */
const OPEN_NEWEST = 2;
/** Past this many folded emails, the middle ones hide behind "N earlier emails". */
const FOLDED_SHOWN = 3;

/**
 * Who each email brought onto the thread for the first time: its sender and
 * every To/CC, minus the booking's own address and Arbor Live's standing copies. Only meaningful when the whole
 * thread is loaded; on a cut-off thread the first email would claim everyone.
 */
export function joinedByMessage(messages: ThreadMessage[], complete: boolean) {
  const joined = new Map<string, Recipient[]>();
  const seen = new Set<string>();
  messages.forEach((message, index) => {
    const people: Recipient[] = [
      ...(message.direction === "inbound"
        ? [{ email: message.fromEmail.toLowerCase(), name: message.fromName, role: "other" as const }]
        : []),
      ...message.to,
      ...message.cc,
    ];
    const fresh: Recipient[] = [];
    for (const person of people) {
      // Our own address and the shared inbox / manager copies aren't news.
      if (person.role === "booking" || person.role === "team" || seen.has(person.email)) continue;
      seen.add(person.email);
      // The sender showing up is obvious from the header; flag only people they copied.
      const isSender = message.direction === "inbound" && person.email === message.fromEmail.toLowerCase();
      if (index > 0 && complete && !isSender) fresh.push(person);
    }
    joined.set(message._id, fresh);
  });
  return joined;
}

/**
 * A booking's conversation: older emails folded to one line each (and the
 * middle of a long thread behind a count), the newest open, then replies that
 * are on their way out or failed.
 */
export function EmailConversation(props: {
  data: BookingThread;
  readOnly: boolean;
  addFilesToEventId: Id<"events"> | null;
}) {
  const { data, readOnly } = props;
  // Re-render so "5m ago" keeps up.
  useNow(60_000);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);

  const messages = data.messages;
  const complete = (data.thread?.messageCount ?? 0) <= messages.length;
  const joined = useMemo(() => joinedByMessage(messages, complete), [messages, complete]);

  if (messages.length === 0 && data.failedReplies.length === 0 && data.pendingReplies.length === 0) {
    return (
      <EmptyState>
        No emails yet. Write to the client below, or have them email the booking address and it lands here.
      </EmptyState>
    );
  }

  const isOpen = (message: ThreadMessage, index: number) => {
    if (opened.has(message._id)) return true;
    if (closed.has(message._id)) return false;
    // A message waiting on staff (a change request to make) never hides.
    return index >= messages.length - OPEN_NEWEST || (message.canMakeChangeRequest && !readOnly);
  };
  const toggle = (id: string, open: boolean) => {
    setOpened((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
    setClosed((current) => {
      const next = new Set(current);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Which folded rows hide behind the "N earlier" divider: all but the first and the last few folded.
  const foldedIndexes = messages.flatMap((message, index) => (isOpen(message, index) ? [] : [index]));
  const hidden = new Set<number>();
  if (!showAll && foldedIndexes.length > FOLDED_SHOWN) {
    for (const index of foldedIndexes.slice(1, foldedIndexes.length - (FOLDED_SHOWN - 1))) hidden.add(index);
  }
  const firstHidden = Math.min(...hidden);

  return (
    <TooltipProvider delayDuration={250}>
      <div className="divide-y border bg-card" data-testid="booking-conversation">
        {messages.map((message, index) => {
          if (hidden.has(index)) {
            if (index !== firstHidden) return null;
            return (
              <button
                key="earlier"
                type="button"
                onClick={() => setShowAll(true)}
                className="relative flex w-full items-center justify-center py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                data-testid="booking-show-earlier"
              >
                {plural(hidden.size, "earlier email")}
              </button>
            );
          }
          return isOpen(message, index) ? (
            <MessageCard
              key={message._id}
              message={message}
              readOnly={readOnly || !data.canReply}
              addFilesToEventId={props.addFilesToEventId}
              joined={joined.get(message._id) ?? []}
              onCollapse={index < messages.length - 1 ? () => toggle(message._id, false) : undefined}
            />
          ) : (
            <CollapsedMessageRow
              key={message._id}
              message={message}
              onExpand={() => toggle(message._id, true)}
            />
          );
        })}
        {data.pendingReplies.map((reply) => (
          <PendingReplyCard key={reply._id} reply={reply} />
        ))}
        {data.failedReplies.map((reply) => (
          <FailedReplyCard key={reply._id} reply={reply} canRetry={data.canReply && !readOnly} />
        ))}
      </div>
    </TooltipProvider>
  );
}
