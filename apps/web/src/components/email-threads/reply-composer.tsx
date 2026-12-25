"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { PaperPlaneTiltIcon, PaperclipIcon, PlusIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { api } from "@/lib/convex-api";
import { DoubledFramingHint } from "@/components/email-message/doubled-framing-hint";
import { EmailFrameAbove, EmailFrameBelow } from "@/components/email-message/email-frame";
import { EmailPreviewButton } from "@/components/email-message/email-preview-button";
import { type EmailSource, useEmailFrame } from "@/components/email-message/use-email-frame";
import { useSendAs } from "@/components/email-threads/send-as-select";
import { useSessionViewer } from "@/components/session-shell-provider";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { MAX_REPLY_CC, recipientLabel, splitRecipients } from "@/lib/email-recipients";
import { notify } from "@/lib/notify";
import {
  autosaveDraft,
  clearSentDraft,
  draftFits,
  loadDraft,
  type DraftToSave,
  type SavedDraft,
} from "@/lib/reply-draft";
import { cn } from "@/lib/utils";
import { RecipientChip, type Recipient } from "./recipient-chip";
import { RecipientInput, type DraftRecipient } from "./recipient-input";
import type { BookingMessagesRecord } from "./booking-thread";

/** Mirrors `MAX_REPLY_CHARS` in `packages/backend/convex/emailThreads.ts`, which refuses longer replies. */
export const MAX_REPLY_CHARS = 10_000;
/** The counter appears once a reply gets this close to the limit. */
const COUNTER_FROM = 8_000;
const DRAFT_SAVE_MS = 400;

/** Per booking and per viewer: someone else signing in on this browser never gets the draft. */
function draftKey(record: BookingMessagesRecord, viewerId: string) {
  const [kind, id] = Object.entries(record)[0]!;
  return `arbor:email-reply-draft:${viewerId}:${kind}:${id}`;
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
type ReplyComposerProps = {
  record: BookingMessagesRecord;
  /** Prefix for element ids, unique per page. */
  idPrefix: string;
  client: Recipient;
  standingCc: Recipient[];
  threadPeople: Recipient[];
  canAttachQuote: boolean;
  manager: { userId: string; name: string } | null;
  /** Which booking this reply is for (`getForRecord.draftScope`). */
  draftScope: string;
};

export function ReplyComposer(props: ReplyComposerProps) {
  // The draft belongs to whoever is signed in, so the box waits for the session.
  const viewer = useSessionViewer();
  if (!viewer) return null;
  // A booking that changes under the page (its event moved quote) starts a fresh composer.
  const owner = `${viewer.userId}:${props.client.email}:${props.draftScope}`;
  return <ReplyComposerForm key={owner} {...props} viewerId={viewer.userId} />;
}

function ReplyComposerForm(props: ReplyComposerProps & { viewerId: string }) {
  const sendReply = useMutation(api.emailThreads.sendReply);
  const key = draftKey(props.record, props.viewerId);
  // The composer only renders once the thread has loaded in the browser, so storage is readable here.
  const booking = { client: props.client.email, scope: props.draftScope };
  const [initial] = useState(() => {
    const saved = typeof window === "undefined" ? null : loadDraft(key);
    // Another booking's draft (an event moved to another quote) is never restored here.
    if (!saved || !draftFits(saved, booking)) return null;
    // Someone saved as a CC may since have become the client or a standing copy.
    const always = new Set([props.client.email, ...props.standingCc.map((copy) => copy.email)]);
    return { ...saved, cc: dedupe(saved.cc.filter((r) => !r.valid || !always.has(r.email))) };
  });
  // A reopened pending send comes back as it was sent: same sender and attachment, same id.
  const { choice, picked, setPicked, sendAs } = useSendAs(props.manager, initial?.sendAs ?? "self");
  const [body, setBody] = useState(initial?.body ?? "");
  const [cc, setCc] = useState<DraftRecipient[]>(initial?.cc ?? []);
  const [typing, setTyping] = useState(initial?.typing ?? "");
  const [attachQuote, setAttachQuote] = useState(initial?.attachQuote ?? false);
  const [sending, setSending] = useState(false);
  // One id per attempt: a double click or a retry after a dropped connection queues one email.
  const [clientRequestId, setClientRequestId] = useState(() => initial?.requestId ?? crypto.randomUUID());
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const ccLabelId = useId();
  const ccHelpId = useId();
  const bodyId = `${props.idPrefix}-body`;
  const ccId = `${props.idPrefix}-cc`;

  /**
   * A changed reply (text, CCs, sender or attachment) is a new email: it must not be taken for a
   * retry of the one before. Nothing can change while one sends (the form is disabled), so the
   * id an attempt went out under is only ever reused for exactly that attempt.
   */
  function edited() {
    setClientRequestId(crypto.randomUUID());
  }

  // The send ids this composer saved its draft under (a restored draft's is its own too).
  const [owned] = useState(() => new Set(initial?.requestId ? [initial.requestId] : []));
  // Sender and attachment travel with the draft, so a retried send is the same email.
  const options: Pick<SavedDraft, "sendAs" | "attachQuote"> = {
    sendAs: picked === "manager" ? "manager" : undefined,
    attachQuote: attachQuote || undefined,
  };
  const latest = useRef<DraftToSave>({ body, cc, typing, requestId: clientRequestId, ...options, booking });
  const dirty = useRef(false);

  useEffect(() => {
    latest.current = {
      body,
      cc,
      typing,
      requestId: clientRequestId,
      sendAs: picked === "manager" ? "manager" : undefined,
      attachQuote: attachQuote || undefined,
      booking: { client: props.client.email, scope: props.draftScope },
    };
    dirty.current = true;
    const timer = window.setTimeout(() => {
      dirty.current = false;
      autosaveDraft(key, latest.current, owned);
    }, DRAFT_SAVE_MS);
    return () => window.clearTimeout(timer);
  }, [key, body, cc, typing, clientRequestId, picked, attachQuote, owned, props.client.email, props.draftScope]);

  // Switching conversations unmounts the composer: keep what was typed in the last moment.
  useEffect(
    () => () => {
      if (dirty.current) autosaveDraft(key, latest.current, owned);
    },
    [key, owned],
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
  const withQuote = props.canAttachQuote && attachQuote;

  // The words around the message don't depend on the CCs or the attachment; only the preview shows those.
  const reply: EmailSource = { kind: "booking_reply", ...props.record, attachQuote: false, ...sendAs };
  const answer = useEmailFrame(sending ? null : reply);
  const framed = answer?.problem === null ? answer : null;
  const aboveId = `${props.idPrefix}-email-above`;
  const belowId = `${props.idPrefix}-email-below`;

  /** Everyone copied, with whatever is still being typed in CC counted exactly as if it were a pill. */
  function allCc() {
    const always = new Set([props.client.email, ...props.standingCc.map((copy) => copy.email)]);
    return dedupe([...cc, ...splitRecipients(typing)]).filter(
      (recipient) => !recipient.valid || !always.has(recipient.email),
    );
  }

  function changeBody(next: string) {
    edited();
    setBody(next);
  }

  function addPeople(people: Recipient[]) {
    const fresh = people
      .filter((person) => !added.has(person.email))
      .slice(0, Math.max(0, room))
      .map((person) => ({ raw: person.email, email: person.email, name: person.name, valid: true }));
    if (fresh.length < people.length) notify.info(`Up to ${MAX_REPLY_CC} CC addresses.`);
    edited();
    setCc((current) => dedupe([...current, ...fresh]));
  }

  async function onSend() {
    if (sending || !body.trim()) return;
    const all = allCc();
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
    // Saved as sent, so a composer reopened mid-send restores exactly this, under the same id.
    const sent: DraftToSave = { body, cc: all, typing: "", requestId: clientRequestId, ...options, booking };
    autosaveDraft(key, sent, owned);
    setSending(true);
    try {
      await sendReply({
        ...props.record,
        body,
        attachQuote: withQuote,
        cc: all.map((recipient) => recipient.email),
        clientRequestId,
        ...sendAs,
        // The server refuses if the booking changed under the composer.
        expectedScope: props.draftScope,
        expectedTo: props.client.email,
      });
      clearSentDraft(key, sent);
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
      // Disabling the form while it sent took focus away from the message.
      window.setTimeout(() => bodyRef.current?.focus({ preventScroll: true }), 0);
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
      {/* Locked while it sends: an edit then would belong to neither this email nor the next. */}
      <fieldset disabled={sending} className="contents">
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
              onChange={(next) => {
                // Pills aren't form controls, so the locked fieldset doesn't stop editing one.
                if (sending) return;
                edited();
                setCc(next);
              }}
              draft={typing}
              onDraftChange={(next) => {
                if (sending) return;
                edited();
                setTyping(next);
              }}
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
              <Select
                value={picked}
                // Radix opens its menu on pointerdown whatever the fieldset says.
                disabled={sending}
                onValueChange={(next) => {
                  edited();
                  setPicked(next as typeof picked);
                }}
              >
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
        <div className="border-t border-border/70">
          {framed ? <EmailFrameAbove id={aboveId} frame={framed.frame} /> : null}
          <textarea
            ref={bodyRef}
            id={bodyId}
            value={body}
            aria-describedby={framed ? `${aboveId} ${belowId}` : undefined}
            onChange={(event) => changeBody(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void onSend();
              }
            }}
            maxLength={MAX_REPLY_CHARS}
            placeholder={`Write to ${recipientLabel(props.client)}…`}
            className="block max-h-[60vh] min-h-32 w-full resize-none bg-transparent px-3 py-3 text-sm leading-relaxed outline-none field-sizing-content placeholder:text-muted-foreground"
          />
          {framed ? <EmailFrameBelow id={belowId} frame={framed.frame} others={framed.others} /> : null}
        </div>
        {framed ? (
          <div className="px-3 py-2 has-[>:empty]:hidden">
            <DoubledFramingHint
              frame={framed.frame}
              // A reply opens with no greeting, so its frame names no one: "Thanks, Maya" to Maya is thanks.
              recipientName={props.client.name}
              value={body}
              onChange={changeBody}
            />
          </div>
        ) : null}
        {answer?.problem ? <p className="px-3 py-2 text-xs text-muted-foreground">{answer.problem}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-2 py-2">
          <div className="flex items-center gap-2">
            {props.canAttachQuote ? (
              <Toggle
                size="sm"
                variant="outline"
                pressed={attachQuote}
                disabled={sending}
                onPressedChange={(next) => {
                  edited();
                  setAttachQuote(next);
                }}
                aria-label="Attach current quote"
                data-testid="booking-reply-attach-quote"
                className="data-[state=on]:border-status-blue-500/50 data-[state=on]:bg-status-blue-500/10 data-[state=on]:text-status-blue-700 dark:data-[state=on]:text-status-blue-200"
              >
                <PaperclipIcon />
                {attachQuote ? "Quote attached" : "Attach quote"}
              </Toggle>
            ) : null}
            {framed ? (
              <EmailPreviewButton
                source={{
                  ...reply,
                  attachQuote: withQuote,
                  cc: allCc().flatMap((recipient) => (recipient.valid ? [recipient.email] : [])),
                }}
                message={body}
              />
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
      </fieldset>
    </form>
  );
}
