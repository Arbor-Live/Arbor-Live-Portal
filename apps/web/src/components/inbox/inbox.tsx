"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { ChatsCircleIcon, MagnifyingGlassIcon, TrayIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Skeleton } from "@/components/ui/skeleton";
import { PendingQuery } from "@/lib/pending-query";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { InboxRow, UnmatchedRow } from "./inbox-list";
import {
  INBOX_VIEWS,
  type InboxThread,
  type InboxView,
  VIEW_LABELS,
  inView,
  isTypingTarget,
  matchesSearch,
  matchesUnmatchedSearch,
  parseView,
} from "./inbox-model";
import { INBOX_REPLY_PREFIX, InboxThreadPane } from "./inbox-thread-pane";
import { InboxUnmatchedPane } from "./inbox-unmatched-pane";

const EMPTY_COPY: Record<InboxView, string> = {
  needs_reply: "Nobody is waiting on a reply. Nice.",
  mine: "No conversations on bookings you manage, are assigned to, or follow.",
  all: "No booking emails yet. They show up here as clients write in or staff send quotes.",
  unmatched: "Nothing unmatched. Every email found its booking.",
};

function ViewTabs(props: {
  view: InboxView;
  counts: Record<InboxView, number | undefined>;
  attention: Partial<Record<InboxView, boolean>>;
  onChange: (view: InboxView) => void;
}) {
  return (
    <div role="group" aria-label="Inbox views" className="flex gap-0.5 overflow-x-auto border-b px-2">
      {INBOX_VIEWS.map((view) => {
        const active = props.view === view;
        const count = props.counts[view];
        return (
          <button
            key={view}
            type="button"
            aria-pressed={active}
            data-testid={`inbox-view-${view}`}
            onClick={() => props.onChange(view)}
            className={cn(
              "relative flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-sm whitespace-nowrap transition-colors",
              active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
              active && "after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:bg-primary",
            )}
          >
            {VIEW_LABELS[view]}
            {count ? (
              <span
                className={cn(
                  "min-w-5 rounded-md px-1 text-center text-2xs font-semibold tabular-nums",
                  props.attention[view]
                    ? "bg-status-amber-500/15 text-status-amber-800 dark:text-status-amber-200"
                    : "bg-muted text-muted-foreground",
                )}
              >
                {count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function ShortcutHints() {
  return (
    <p className="hidden items-center gap-3 border-t px-4 py-2 text-2xs text-muted-foreground lg:flex">
      <span className="inline-flex items-center gap-1">
        <Kbd>j</Kbd>
        <Kbd>k</Kbd> move
      </span>
      <span className="inline-flex items-center gap-1">
        <Kbd>r</Kbd> reply
      </span>
      <span className="inline-flex items-center gap-1">
        <Kbd>/</Kbd> search
      </span>
      <span className="inline-flex items-center gap-1">
        <Kbd>esc</Kbd> close
      </span>
    </p>
  );
}

function NothingOpen({ view }: { view: InboxView }) {
  return (
    <div className="flex h-full min-h-80 flex-col items-center justify-center gap-3 p-8 text-center">
      <span className="flex size-12 items-center justify-center border bg-muted/40 text-muted-foreground">
        {view === "unmatched" ? <TrayIcon className="size-5" /> : <ChatsCircleIcon className="size-5" />}
      </span>
      <div className="space-y-1">
        <p className="text-sm font-medium">
          {view === "unmatched" ? "Pick an email to file it" : "Pick a conversation"}
        </p>
        <p className="max-w-xs text-sm text-muted-foreground">
          {view === "unmatched"
            ? "File it on its booking by number, or set it aside."
            : "Read the whole thread and reply right here. It goes out from the booking's address."}
        </p>
      </div>
    </div>
  );
}

/**
 * The staff inbox: every booking conversation in one list, read and answered
 * in place. The view and the open thread live in the URL, so a link from a
 * booking page or a notification lands on the right conversation.
 */
export function Inbox() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const view = parseView(params.get("view"));
  // Plain strings: a hand-edited link is checked by the server, never trusted as an id.
  const threadParam = params.get("thread");
  const emailParam = params.get("email") as Id<"emailMessages"> | null;
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  useNow(60_000);
  // Fixed for the visit: it only decides which of a sender's bookings count as coming up, and a
  // new value would reload the list under someone typing a booking number.
  const [unmatchedNow] = useState(() => Math.floor(Date.now() / 900_000) * 900_000);

  const list = useQuery(api.emailInbox.listThreads, {});
  const unmatched = useQuery(api.emailInbox.listUnmatched, { now: unmatchedNow });

  // Pane actions finish after an await: they check the query as last asked for, which counts a
  // navigation not yet committed (staff picked another row meanwhile).
  const [query] = useState(() => new PendingQuery(params.toString()));
  useLayoutEffect(() => {
    query.commit(params.toString());
  }, [params, query]);
  const setParams = useCallback(
    (next: Record<string, string | null>) => {
      const search = query.apply(next);
      router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
    },
    [pathname, router, query],
  );
  /** Apply a pane's completion only while that pane is still the one open (or about to be). */
  const ifStillOpen = useCallback(
    (key: "thread" | "email", id: string, next: Record<string, string | null>) => {
      if (query.isOpen(key, id)) setParams(next);
    },
    [query, setParams],
  );

  const threads = useMemo(() => list?.threads ?? [], [list]);
  const shown = useMemo(
    () =>
      view === "unmatched"
        ? []
        : threads.filter((thread) => inView(thread, view) && matchesSearch(thread, search)),
    [threads, view, search],
  );
  const shownUnmatched = useMemo(
    () => (unmatched ?? []).filter((email) => matchesUnmatchedSearch(email, search)),
    [unmatched, search],
  );

  // A deep link to a thread the list doesn't reach (older, or filtered out) still opens.
  const listed = threadParam ? threads.find((thread) => thread.threadId === threadParam) : undefined;
  const fetched = useQuery(
    api.emailInbox.getThreadSummary,
    threadParam && list && !listed ? { threadId: threadParam } : "skip",
  );
  const openThread: InboxThread | null = listed ?? fetched ?? null;
  // A deep link still resolving keeps the pane open rather than flashing "Pick a conversation".
  const threadLoading = Boolean(threadParam) && !listed && (list === undefined || fetched === undefined);
  const openEmail =
    view === "unmatched" && emailParam ? (unmatched ?? []).find((email) => email._id === emailParam) ?? null : null;
  const paneOpen = view === "unmatched" ? openEmail !== null : openThread !== null || threadLoading;

  // A link to a conversation that merged away or never existed: drop it from the URL.
  // Both redirects go through `ifStillOpen`, so a row picked meanwhile isn't replaced.
  useEffect(() => {
    if (threadParam && list && !listed && fetched === null) ifStillOpen("thread", threadParam, { thread: null });
  }, [threadParam, list, listed, fetched, ifStillOpen]);
  // A link to a thread still emptying into another opens that one: follow it in the URL too,
  // so the pane stays open once the emptied thread is deleted.
  useEffect(() => {
    if (threadParam && fetched && fetched.threadId !== threadParam) {
      ifStillOpen("thread", threadParam, { thread: fetched.threadId });
    }
  }, [threadParam, fetched, ifStillOpen]);

  const counts: Record<InboxView, number | undefined> = {
    needs_reply: threads.filter((thread) => thread.needsReply).length,
    mine: threads.filter((thread) => thread.mine).length,
    all: threads.length,
    unmatched: unmatched?.length,
  };

  const open = useCallback(
    (threadId: Id<"emailThreads">) => setParams({ thread: threadId, email: null }),
    [setParams],
  );

  // Keep the open row in view as j/k walk the list.
  useEffect(() => {
    const id = view === "unmatched" ? emailParam : threadParam;
    if (id) rowRefs.current.get(id)?.scrollIntoView({ block: "nearest" });
  }, [threadParam, emailParam, view]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (event.key === "Escape" && isTypingTarget(event.target)) {
        (event.target as HTMLElement).blur();
        return;
      }
      if (isTypingTarget(event.target)) return;
      // Open menus, dialogs and selects (the From picker) keep their own keys, typeahead included.
      if (document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      // Arrow keys move through the list only from inside it; elsewhere they scroll.
      const inList =
        event.target instanceof Element && event.target.closest("[data-testid=inbox-list]") !== null;
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !inList) return;
      const ids =
        view === "unmatched" ? shownUnmatched.map((email) => email._id as string) : shown.map((t) => t.threadId as string);
      const current = view === "unmatched" ? emailParam : threadParam;
      const at = current ? ids.indexOf(current) : -1;
      const go = (index: number) => {
        const id = ids[index];
        if (!id) return;
        if (view === "unmatched") setParams({ email: id, thread: null });
        else setParams({ thread: id, email: null });
        // Walking the list from inside it, focus goes along, so Enter opens the row now selected.
        if (inList) rowRefs.current.get(id)?.focus({ preventScroll: true });
      };
      switch (event.key) {
        case "j":
        case "ArrowDown":
          event.preventDefault();
          go(at < 0 ? 0 : Math.min(ids.length - 1, at + 1));
          return;
        case "k":
        case "ArrowUp":
          event.preventDefault();
          go(at < 0 ? 0 : Math.max(0, at - 1));
          return;
        case "/":
          event.preventDefault();
          searchRef.current?.focus();
          return;
        case "r": {
          const body = document.getElementById(`${INBOX_REPLY_PREFIX}-body`);
          if (body) {
            event.preventDefault();
            body.focus({ preventScroll: true });
            // Scroll only the thread pane, never the page around it.
            const pane = body.closest<HTMLElement>("[data-inbox-pane]");
            if (pane) {
              const overflow = body.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom;
              if (overflow > 0) pane.scrollBy({ top: overflow + 24, behavior: "smooth" });
            }
          }
          return;
        }
        case "Escape":
          if (current) setParams({ thread: null, email: null });
          return;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, shown, shownUnmatched, threadParam, emailParam, setParams]);

  const loading = view === "unmatched" ? unmatched === undefined : list === undefined;
  const truncated = view !== "unmatched" && Boolean(list?.truncated);
  const rowsEmpty = view === "unmatched" ? shownUnmatched.length === 0 : shown.length === 0;

  return (
    <div
      className="grid min-h-128 overflow-hidden border bg-card lg:h-inbox lg:grid-cols-[minmax(20rem,26rem)_minmax(0,1fr)]"
      data-testid="inbox"
    >
      <aside className={cn("flex min-h-0 min-w-0 flex-col lg:border-r", paneOpen && "hidden lg:flex")}>
        <div className="space-y-0 border-b">
          <div className="relative px-3 pt-3 pb-2">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-6 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search bookings, people, messages"
              aria-label="Search the inbox"
              className="pl-9"
              data-testid="inbox-search"
            />
          </div>
          <ViewTabs
            view={view}
            counts={counts}
            attention={{ needs_reply: true, unmatched: true }}
            // Switching between conversation views keeps the open one; Unmatched has its own pane.
            onChange={(next) =>
              setParams({
                view: next === "all" ? null : next,
                email: null,
                ...(next === "unmatched" ? { thread: null } : {}),
              })
            }
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" data-testid="inbox-list">
          {loading ? (
            <div className="space-y-px p-3">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-20 w-full" />
              ))}
            </div>
          ) : rowsEmpty ? (
            <p className="m-3 border border-dashed px-3 py-8 text-center text-sm text-muted-foreground" data-testid="inbox-empty">
              {search.trim()
                ? truncated
                  ? `Nothing in the 100 most recent conversations matches “${search.trim()}”.`
                  : `Nothing matches “${search.trim()}”.`
                : truncated && view !== "all"
                  ? `${EMPTY_COPY[view]} That covers the 100 most recent conversations.`
                  : EMPTY_COPY[view]}
            </p>
          ) : view === "unmatched" ? (
            <ul className="divide-y">
              {shownUnmatched.map((email) => (
                <li key={email._id}>
                  <UnmatchedRow
                    ref={(node) => {
                      if (node) rowRefs.current.set(email._id, node);
                      else rowRefs.current.delete(email._id);
                    }}
                    email={email}
                    active={email._id === emailParam}
                    onOpen={() => setParams({ email: email._id, thread: null })}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <ul className="divide-y">
              {shown.map((thread) => (
                <li key={thread.threadId}>
                  <InboxRow
                    ref={(node) => {
                      if (node) rowRefs.current.set(thread.threadId, node);
                      else rowRefs.current.delete(thread.threadId);
                    }}
                    thread={thread}
                    active={thread.threadId === threadParam}
                    onOpen={() => open(thread.threadId)}
                  />
                </li>
              ))}
            </ul>
          )}
          {truncated && !loading ? (
            <p className="px-4 py-3 text-center text-xs text-muted-foreground" data-testid="inbox-truncated">
              Showing the 100 most recent conversations. Older ones are on their booking pages.
            </p>
          ) : null}
        </div>
        <ShortcutHints />
      </aside>
      <section
        data-inbox-pane
        className={cn("min-h-0 min-w-0 overflow-y-auto", !paneOpen && "hidden lg:block")}
      >
        {view === "unmatched" && openEmail ? (
          <InboxUnmatchedPane
            key={openEmail._id}
            email={openEmail}
            onBack={() => setParams({ email: null })}
            onFiled={(threadId) => ifStillOpen("email", openEmail._id, { view: null, email: null, thread: threadId })}
            onDismissed={() => ifStillOpen("email", openEmail._id, { email: null })}
          />
        ) : view !== "unmatched" && openThread ? (
          <InboxThreadPane
            key={openThread.threadId}
            summary={openThread}
            onBack={() => setParams({ thread: null })}
            // The URL's own id, which may be a thread that merged into the one shown.
            onMarkedUnread={() => ifStillOpen("thread", threadParam ?? openThread.threadId, { thread: null })}
            onMerged={(threadId) => ifStillOpen("thread", threadParam ?? openThread.threadId, { thread: threadId })}
          />
        ) : view !== "unmatched" && threadLoading ? (
          <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading the conversation">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-32 w-full" />
            <Skeleton className="h-32 w-full" />
          </div>
        ) : (
          <NothingOpen view={view} />
        )}
      </section>
    </div>
  );
}
