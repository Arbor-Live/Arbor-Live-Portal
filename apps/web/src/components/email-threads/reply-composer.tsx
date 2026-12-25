"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { PaperPlaneTiltIcon, PaperclipIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { api } from "@/lib/convex-api";
import { useSendAs } from "@/components/email-threads/send-as-select";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { MAX_REPLY_CC, recipientLabel, splitRecipients } from "@/lib/email-recipients";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { RecipientChip, type Recipient } from "./recipient-chip";
import { RecipientInput, type DraftRecipient } from "./recipient-input";
import type { BookingMessagesRecord } from "./booking-thread";

/** Mirrors `MAX_REPLY_CHARS` in `packages/backend/convex/emailThreads.ts`, which refuses longer replies. */
export const MAX_REPLY_CHARS = 10_000;
/** The counter appears once a reply gets this close to the limit. */
const COUNTER_FROM = 8_000;
const DRAFT_SAVE_MS = 400;

/**
 * `requestId` is the send attempt this draft belongs to. It is kept with the
 * draft so a send still in flight when the composer closes is retried under the
 * same id, and the backend queues it once.
 */
type SavedDraft = { body: string; cc: DraftRecipient[]; typing: string; requestId?: string };

function draftKey(record: BookingMessagesRecord) {
  const [kind, id] = Object.entries(record)[0]!;
  return `arbor:email-reply-draft:${kind}:${id}`;
}

function isDraftRecipient(value: unknown): value is DraftRecipient {
  if (!value || typeof value !== "object") return false;
  const recipient = value as Record<string, unknown>;
  return (
    typeof recipient.email === "string" &&
    typeof recipient.raw === "string" &&
    typeof recipient.valid === "boolean" &&
    (recipient.name === undefined || typeof recipient.name === "string")
  );
}

/** Drafts live in this browser only: a convenience, never relied on. */
function loadDraft(key: string): SavedDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDraft>;
    return {
      body: typeof parsed.body === "string" ? parsed.body : "",
      cc: Array.isArray(parsed.cc) ? parsed.cc.filter(isDraftRecipient) : [],
      typing: typeof parsed.typing === "string" ? parsed.typing : "",
      requestId: typeof parsed.requestId === "string" && parsed.requestId ? parsed.requestId : undefined,
    };
  } catch {
    return null;
  }
}

function saveDraft(key: string, draft: SavedDraft) {
  try {
    if (!draft.body.trim() && draft.cc.length === 0 && !draft.typing.trim()) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(draft));
    }
  } catch {
    // Private windows and blocked storage just don't keep drafts.
  }
}

/**
 * Clear the saved draft once its send went through, unless it has been edited
 * since: another composer on the same booking may have saved newer text.
 */
function clearSentDraft(key: string, sent: { body: string; requestId: string }) {
  const stored = loadDraft(key);
  if (!stored) return;
  if (stored.requestId && stored.requestId !== sent.requestId) return;
  if (stored.body !== sent.body) return;
  saveDraft(key, { body: "", cc: [], typing: "" });
}

function dedupe(recipients: DraftRecipient[]) {
  const seen = new Set<string>();
  return recipients.filter((recipient) => {
    const key = recipient.valid ? recipient.email : `invalid:${recipient.raw}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function FieldRow({
  label,
  labelId,
  htmlFor,
  children,
}: {
  label: string;
  labelId?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-2 px-3">
      <label
        id={labelId}
        htmlFor={htmlFor}
        className="w-9 shrink-0 pt-2 text-xs font-medium text-muted-foreground"
      >
        {label}
      </label>
      <div className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-1 py-1.5">{children}</div>
    </div>
  );
}

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * The reply box, laid out like a mail client: To (the client), CC as pills
 * with the always-copied addresses locked in front, one-click adds for people
 * already on the thread, then the message. ⌘/Ctrl+Enter sends; the draft
 * survives a reload in this browser.
 */
export function ReplyComposer(props: {
  record: BookingMessagesRecord;
  /** Prefix for element ids, unique per page. */
  idPrefix: string;
  client: Recipient;
  standingCc: Recipient[];
  threadPeople: Recipient[];
  canAttachQuote: boolean;
  manager: { userId: string; name: string } | null;
}) {
  const sendReply = useMutation(api.emailThreads.sendReply);
  const { choice, picked, setPicked, sendAs } = useSendAs(props.manager);
  const key = draftKey(props.record);
  // The composer only renders once the thread has loaded in the browser, so storage is readable here.
  const [initial] = useState(() => {
    const saved = typeof window === "undefined" ? null : loadDraft(key);
    if (!saved) return null;
    // Someone saved as a CC may since have become the client or a standing copy.
    const always = new Set([props.client.email, ...props.standingCc.map((copy) => copy.email)]);
    return { ...saved, cc: dedupe(saved.cc.filter((r) => !r.valid || !always.has(r.email))) };
  });
  const [body, setBody] = useState(initial?.body ?? "");
  const [cc, setCc] = useState<DraftRecipient[]>(initial?.cc ?? []);
  const [typing, setTyping] = useState(initial?.typing ?? "");
  const [attachQuote, setAttachQuote] = useState(false);
  const [sending, setSending] = useState(false);
  // One id per attempt: a double click or a retry after a dropped connection queues one email.
  const [clientRequestId, setClientRequestId] = useState(() => initial?.requestId ?? crypto.randomUUID());
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const ccLabelId = useId();
  const ccHelpId = useId();
  const bodyId = `${props.idPrefix}-body`;
  const ccId = `${props.idPrefix}-cc`;

  const latest = useRef<SavedDraft>({ body, cc, typing, requestId: clientRequestId });
  const dirty = useRef(false);

  useEffect(() => {
    latest.current = { body, cc, typing, requestId: clientRequestId };
    dirty.current = true;
    const timer = window.setTimeout(() => {
      dirty.current = false;
      saveDraft(key, latest.current);
    }, DRAFT_SAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, body, cc, typing, clientRequestId]);

  // Switching conversations unmounts the composer: keep what was typed in the last moment.
  useEffect(
    () => () => {
      if (dirty.current) saveDraft(key, latest.current);
    },
    [key],
  );

  const invalid = cc.filter((recipient) => !recipient.valid);
  const added = new Set(cc.filter((r) => r.valid).map((r) => r.email));
  const quickAdd = useMemo(
    () => props.threadPeople.filter((person) => !added.has(person.email)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `added` is derived from `cc`.
    [props.threadPeople, cc],
  );
  const room = MAX_REPLY_CC - added.size;
  const canSend = Boolean(body.trim()) && invalid.length === 0 && !sending;

  function addPeople(people: Recipient[]) {
    const fresh = people
      .filter((person) => !added.has(person.email))
      .slice(0, Math.max(0, room))
      .map((person) => ({ raw: person.email, email: person.email, name: person.name, valid: true }));
    if (fresh.length < people.length) notify.info(`Up to ${MAX_REPLY_CC} CC addresses.`);
    setCc((current) => dedupe([...current, ...fresh]));
  }

  async function onSend() {
    if (sending || !body.trim()) return;
    // Whatever is still being typed in CC counts, exactly as if it were a pill.
    const always = new Set([props.client.email, ...props.standingCc.map((copy) => copy.email)]);
    const all = dedupe([...cc, ...splitRecipients(typing)]).filter(
      (recipient) => !recipient.valid || !always.has(recipient.email),
    );
    if (typing.trim()) {
      setCc(all);
      setTyping("");
    }
    if (all.some((recipient) => !recipient.valid)) {
      document.getElementById(ccId)?.focus();
      return;
    }
    if (all.length > MAX_REPLY_CC) {
      notify.error(`Up to ${MAX_REPLY_CC} CC addresses. Remove ${all.length - MAX_REPLY_CC} to send.`);
      document.getElementById(ccId)?.focus();
      return;
    }
    setSending(true);
    try {
      await sendReply({
        ...props.record,
        body,
        attachQuote: props.canAttachQuote && attachQuote,
        cc: all.map((recipient) => recipient.email),
        clientRequestId,
        ...sendAs,
      });
      clearSentDraft(key, { body, requestId: clientRequestId });
      setClientRequestId(crypto.randomUUID());
      setBody("");
      setCc([]);
      setTyping("");
      setAttachQuote(false);
      notify.success(
        all.length > 0
          ? `Reply on its way to ${recipientLabel(props.client)} and ${all.length} more.`
          : `Reply on its way to ${recipientLabel(props.client)}.`,
      );
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not send the reply."));
    } finally {
      setSending(false);
    }
  }

  const length = body.length;

  return (
    <form
      className="border bg-card shadow-xs transition-shadow focus-within:border-ring/60 focus-within:shadow-sm"
      data-testid="booking-reply"
      onSubmit={(event) => {
        event.preventDefault();
        void onSend();
      }}
    >
      <div className="divide-y divide-border/70">
        <FieldRow label="To">
          <span data-testid="booking-reply-to" className="contents">
            <RecipientChip recipient={props.client} />
          </span>
        </FieldRow>
        <FieldRow label="Cc" labelId={ccLabelId} htmlFor={ccId}>
          <RecipientInput
            id={ccId}
            value={cc}
            onChange={setCc}
            draft={typing}
            onDraftChange={setTyping}
            locked={props.standingCc}
            to={props.client}
            suggestions={props.threadPeople}
            max={MAX_REPLY_CC}
            labelledBy={ccLabelId}
            describedBy={invalid.length > 0 ? ccHelpId : undefined}
          />
        </FieldRow>
        {quickAdd.length > 0 && room > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 bg-muted/30 px-3 py-1.5 text-xs"
            data-testid="booking-reply-suggestions"
          >
            <span className="text-muted-foreground">Also on this thread</span>
            {quickAdd.slice(0, 6).map((person) => (
              <button
                key={person.email}
                type="button"
                title={`CC ${person.email}`}
                className="inline-flex h-6 items-center gap-1 border border-dashed border-border px-1.5 font-medium text-foreground transition-colors hover:border-solid hover:bg-background"
                onClick={() => addPeople([person])}
              >
                <PlusIcon className="size-3" weight="bold" aria-hidden />
                {recipientLabel(person)}
              </button>
            ))}
            {quickAdd.length > 1 ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto px-1"
                onClick={() => addPeople(quickAdd)}
              >
                Add everyone
              </Button>
            ) : null}
          </div>
        ) : null}
        {choice ? (
          <FieldRow label="From" htmlFor={`${props.idPrefix}-send-as`}>
            <Select value={picked} onValueChange={(next) => setPicked(next as typeof picked)}>
              <SelectTrigger
                id={`${props.idPrefix}-send-as`}

                className="h-7 border-transparent px-1.5 shadow-none hover:bg-muted"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="self">You</SelectItem>
                <SelectItem value="manager">{choice.name} (manager)</SelectItem>
              </SelectContent>
            </Select>
          </FieldRow>
        ) : null}
      </div>
      {invalid.length > 0 ? (
        <p
          id={ccHelpId}
          className="flex items-center gap-1.5 border-t border-destructive/30 bg-destructive/5 px-3 py-1.5 text-xs text-destructive"
          data-testid="booking-reply-invalid"
        >
          <WarningCircleIcon className="size-3.5 shrink-0" aria-hidden />
          {invalid.length === 1
            ? `“${invalid[0]!.raw}” isn't an email address. Click it to fix it, or remove it.`
            : `${invalid.length} CC entries aren't email addresses. Click one to fix it, or remove it.`}
        </p>
      ) : null}
      <label htmlFor={bodyId} className="sr-only">
        Message
      </label>
      <textarea
        ref={bodyRef}
        id={bodyId}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void onSend();
          }
        }}
        maxLength={MAX_REPLY_CHARS}
        placeholder={`Write to ${recipientLabel(props.client)}…`}
        className="block max-h-[60vh] min-h-32 w-full resize-none border-t border-border/70 bg-transparent px-3 py-3 text-sm leading-relaxed outline-none field-sizing-content placeholder:text-muted-foreground"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-2 py-2">
        <div className="flex items-center gap-2">
          {props.canAttachQuote ? (
            <Toggle
              size="sm"
              variant="outline"
              pressed={attachQuote}
              onPressedChange={setAttachQuote}
              aria-label="Attach current quote"
              data-testid="booking-reply-attach-quote"
              className="data-[state=on]:border-status-blue-500/50 data-[state=on]:bg-status-blue-500/10 data-[state=on]:text-status-blue-700 dark:data-[state=on]:text-status-blue-200"
            >
              <PaperclipIcon />
              {attachQuote ? "Quote attached" : "Attach quote"}
            </Toggle>
          ) : null}
        </div>
        <div className="flex items-center gap-3">
          {length >= COUNTER_FROM ? (
            <span
              className={cn(
                "text-xs tabular-nums",
                length >= MAX_REPLY_CHARS ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {length.toLocaleString()} / {MAX_REPLY_CHARS.toLocaleString()}
            </span>
          ) : null}
          <span className="hidden items-center gap-1 text-xs text-muted-foreground sm:inline-flex">
            <Kbd>{IS_MAC ? "⌘" : "Ctrl"}</Kbd>
            <Kbd>↵</Kbd>
          </span>
          <Button type="submit" size="sm" disabled={!canSend} data-testid="booking-reply-send">
            <PaperPlaneTiltIcon />
            {sending ? "Sending…" : "Send"}
          </Button>
        </div>
      </div>
    </form>
  );
}
