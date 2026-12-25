"use client";

import { useEffect } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api, type Id } from "@/lib/convex-api";

export type BookingMessagesRecord =
  | { requestId: Id<"eventRequests"> }
  | { invoiceId: Id<"invoices"> }
  | { eventId: Id<"events"> };

export type BookingThread = FunctionReturnType<typeof api.emailThreads.getForRecord>;
export type ThreadMessage = BookingThread["messages"][number];
export type FailedReply = BookingThread["failedReplies"][number];
export type PendingReply = BookingThread["pendingReplies"][number];

export function useBookingThread(record: BookingMessagesRecord | null) {
  return useQuery(api.emailThreads.getForRecord, record ?? "skip");
}

/**
 * Marks the conversation read for the viewer whenever it is on screen and
 * something new arrives. The server skips the write when nothing changed.
 */
export function useMarkThreadRead(thread: BookingThread | undefined) {
  const markRead = useMutation(api.emailInbox.markRead);
  const threadId = thread?.canReply ? thread.thread?.id : undefined;
  const count = thread?.thread?.messageCount;
  // A thread another one is still emptying into isn't marked (`emailInbox.markRead`): mark it once that ends.
  const merging = thread?.thread?.merging;
  useEffect(() => {
    if (!threadId) return;
    const mark = () => {
      if (document.visibilityState === "visible") void markRead({ threadId }).catch(() => {});
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [markRead, threadId, count, merging]);
}
