import type { FunctionReturnType } from "convex/server";
import type { api } from "@/lib/convex-api";

export type InboxThread = FunctionReturnType<typeof api.emailInbox.listThreads>["threads"][number];
export type UnmatchedEmail = FunctionReturnType<typeof api.emailInbox.listUnmatched>[number];

export const INBOX_VIEWS = ["needs_reply", "mine", "all", "unmatched"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

export const VIEW_LABELS: Record<InboxView, string> = {
  needs_reply: "Needs reply",
  mine: "Mine",
  all: "All",
  unmatched: "Unmatched",
};

export const DEFAULT_VIEW: InboxView = "all";

export function parseView(value: string | null): InboxView {
  return INBOX_VIEWS.includes(value as InboxView) ? (value as InboxView) : DEFAULT_VIEW;
}

export function inView(thread: InboxThread, view: Exclude<InboxView, "unmatched">) {
  if (view === "needs_reply") return thread.needsReply;
  if (view === "mine") return thread.mine;
  return true;
}

/** Search across what a row shows: booking, client, number, sender and the newest email. */
export function matchesSearch(thread: InboxThread, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [
    thread.title,
    thread.clientName,
    thread.reference,
    thread.managerName,
    thread.lastMessage.fromName,
    thread.lastMessage.fromEmail,
    thread.lastMessage.snippet,
  ].some((field) => field?.toLowerCase().includes(needle));
}

export function matchesUnmatchedSearch(email: UnmatchedEmail, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [email.fromName, email.fromEmail, email.subject, email.bodyText].some((field) =>
    field?.toLowerCase().includes(needle),
  );
}

/** Keyboard shortcuts stay out of the way while someone is typing. */
export function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.getAttribute("role") === "combobox"
  );
}
