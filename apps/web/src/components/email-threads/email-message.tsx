"use client";

import { useState } from "react";
import { useAction, useMutation } from "convex/react";
import {
  ArrowClockwiseIcon,
  ArrowsLeftRightIcon,
  CheckIcon,
  CircleNotchIcon,
  PaperclipIcon,
  TrayIcon,
  UserPlusIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { BoringUserAvatar } from "@/components/account/user-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useAppDialog } from "@/components/ui/app-dialog";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { recipientLabel } from "@/lib/email-recipients";
import { formatDateTime, formatRelativeTime } from "@/lib/format";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { RecipientLine, type Recipient } from "./recipient-chip";
import type { FailedReply, PendingReply, ThreadMessage } from "./booking-thread";

/** A reply longer than this collapses behind "Show more". */
const COLLAPSE_CHARS = 700;
const COLLAPSE_LINES = 12;

const OUR_SUFFIX = / at Arbor Live$/;

/** Who sent it, as people say it: "Alex (Arbor Live)" for our own mail, else the sender's name. */
export function senderLabel(message: { direction: string; fromName?: string; fromEmail: string }) {
  if (message.direction === "outbound") {
    const name = message.fromName?.replace(OUR_SUFFIX, "").trim();
    return name && name !== "Arbor Live" ? name : "Arbor Live";
  }
  return message.fromName?.trim() || message.fromEmail;
}

function Avatar({ message, size = 32 }: { message: Pick<ThreadMessage, "direction" | "fromName" | "fromEmail">; size?: number }) {
  return (
    <BoringUserAvatar
      email={message.direction === "outbound" ? undefined : message.fromEmail}
      name={senderLabel(message)}
      size={size}
      className="shrink-0"
    />
  );
}

function Flag({ tone, children }: { tone: "blue" | "amber" | "emerald" | "neutral"; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 items-center rounded-md px-1.5 text-2xs font-medium",
        tone === "blue" && "bg-status-blue-500/10 text-status-blue-700 dark:text-status-blue-200",
        tone === "amber" && "bg-status-amber-500/15 text-status-amber-800 dark:text-status-amber-200",
        tone === "emerald" && "bg-status-emerald-500/10 text-status-emerald-700 dark:text-status-emerald-300",
        tone === "neutral" && "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

/** Moving an email leaves files staff copied from it where they are: say which events have them. */
export function withFilesLeft(done: string, filesStillOn: string[]) {
  if (filesStillOn.length === 0) return done;
  return `${done} Files copied from it are still on ${filesStillOn.join(", ")}; remove them there if they don't belong.`;
}

/** For mail matched by its sender alone: say the guess was right. */
function ConfirmBookingButton({
  messageId,
  threadId,
}: {
  messageId: Id<"emailMessages">;
  threadId: Id<"emailThreads">;
}) {
  const confirmBooking = useMutation(api.emailInbox.confirmBooking);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await confirmBooking({ messageId, fromThreadId: threadId });
      notify.success("Confirmed on this booking.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not confirm the email."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-7 px-2 text-xs text-muted-foreground"
      disabled={busy}
      onClick={() => void confirm()}
    >
      <CheckIcon />
      Right booking
    </Button>
  );
}

/**
 * For mail the portal or a person filed (rather than mail that named the
 * booking): move it to the booking it is really about, or back to Unmatched.
 */
function MoveEmailButton({
  messageId,
  threadId,
}: {
  messageId: Id<"emailMessages">;
  /** Where it was shown: the server refuses the move if someone else moved it since. */
  threadId: Id<"emailThreads">;
}) {
  const fileEmail = useMutation(api.emailInbox.fileEmail);
  const unfileEmail = useMutation(api.emailInbox.unfileEmail);
  const [open, setOpen] = useState(false);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<{ filesStillOn: string[] }>, done: string, failed: string) {
    setBusy(true);
    try {
      const { filesStillOn } = await work();
      notify.success(withFilesLeft(done, filesStillOn));
      setOpen(false);
    } catch (error) {
      notify.error(getConvexErrorMessage(error, failed));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground">
          <ArrowsLeftRightIcon />
          Wrong booking?
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 rounded-none p-3">
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const target = reference.trim();
            if (!target) return;
            void run(
              () => fileEmail({ messageId, reference: target, fromThreadId: threadId }),
              `Moved to ${target.toUpperCase()}.`,
              "Could not move the email.",
            );
          }}
        >
          <label htmlFor={`move-${messageId}`} className="text-xs font-medium">
            Move to another booking
          </label>
          <div className="flex gap-2">
            <Input
              id={`move-${messageId}`}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="ALREQ-… or ALINV-…"
              autoComplete="off"
              autoFocus
              className="h-8 flex-1 font-mono uppercase placeholder:normal-case"
            />
            <Button type="submit" size="sm" className="h-8" disabled={busy || !reference.trim()}>
              Move
            </Button>
          </div>
        </form>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-full justify-start px-2 text-xs"
          disabled={busy}
          onClick={() =>
            void run(
              () => unfileEmail({ messageId, fromThreadId: threadId }),
              "Back in Unmatched.",
              "Could not take the email off this booking.",
            )
          }
        >
          <TrayIcon />
          Not about this booking: back to Unmatched
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function Time({ at }: { at: number }) {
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

export function MessageBody({ text, className }: { text: string; className?: string }) {
  const [expanded, setExpanded] = useState(false);
  const long = text.length > COLLAPSE_CHARS || text.split("\n").length > COLLAPSE_LINES;
  return (
    <div className={cn("space-y-1", className)}>
      <p
        className={cn(
          "text-sm/relaxed break-words whitespace-pre-wrap",
          long && !expanded && "line-clamp-8",
        )}
      >
        {text}
      </p>
      {long ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto px-0"
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
    </div>
  );
}

function MakeChangeRequestButton({
  messageId,
  invoiceId,
}: {
  messageId: Id<"emailMessages">;
  /** The quote it changes; the server refuses if the email moved to another booking meanwhile. */
  invoiceId: Id<"invoices">;
}) {
  const makeChangeRequest = useMutation(api.emailThreads.makeChangeRequest);
  const { confirm } = useAppDialog();
  const [busy, setBusy] = useState(false);

  async function onClick() {
    const confirmed = await confirm({
      title: "Make this a change request?",
      description: "The quote goes back to changes requested, with this message as the note.",
      confirmLabel: "Make change request",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await makeChangeRequest({ messageId, invoiceId });
      notify.success("Change request created.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not create the change request."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      onClick={() => void onClick()}
      data-testid={`make-change-request-${messageId}`}
    >
      Make this a change request
    </Button>
  );
}

function AddToFilesButton(props: { eventId: Id<"events">; messageId: Id<"emailMessages">; index: number }) {
  const addToFiles = useAction(api.emailAttachments.addToEventFiles);
  const [busy, setBusy] = useState(false);

  async function onClick() {
    setBusy(true);
    try {
      const { status } = await addToFiles(props);
      if (status === "added") notify.success("Added to files.");
      else notify.info("Already in files.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not add the file."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className="h-6 px-1.5"
      disabled={busy}
      onClick={() => void onClick()}
      data-testid={`add-attachment-to-files-${props.messageId}-${props.index}`}
    >
      {busy ? "Adding…" : "Add to files"}
    </Button>
  );
}

function Attachments(props: { message: ThreadMessage; addFilesToEventId: Id<"events"> | null }) {
  const { message } = props;
  if (message.attachments.length === 0) return null;
  const outbound = message.direction === "outbound";
  return (
    <ul className="flex flex-wrap gap-1.5">
      {message.attachments.map((attachment, index) => (
        <li
          key={index}
          className="inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 border bg-background pl-2 text-xs"
          data-testid="booking-attachment"
        >
          <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="max-w-56 min-w-0 truncate pr-1" title={attachment.filename}>
            {attachment.filename}
          </span>
          {props.addFilesToEventId && !outbound ? (
            attachment.inEventFiles ? (
              <span
                className="flex h-full shrink-0 items-center gap-1 border-l px-2 text-muted-foreground"
                data-testid={`attachment-in-files-${message._id}-${index}`}
              >
                <CheckIcon className="size-3" weight="bold" aria-hidden />
                In files
              </span>
            ) : (
              <span className="flex h-full items-center border-l px-0.5">
                <AddToFilesButton eventId={props.addFilesToEventId} messageId={message._id} index={index} />
              </span>
            )
          ) : (
            <span className="pr-1" />
          )}
        </li>
      ))}
    </ul>
  );
}

function JoinedLine({ people }: { people: Recipient[] }) {
  if (people.length === 0) return null;
  const names = people.map(recipientLabel);
  const list =
    names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return (
    <p
      className="flex items-center gap-1.5 text-xs text-status-emerald-700 dark:text-status-emerald-300"
      data-testid="booking-message-joined"
    >
      <UserPlusIcon className="size-3.5 shrink-0" aria-hidden />
      {list} {people.length === 1 ? "was" : "were"} added to the thread
    </p>
  );
}

/** One email in full: sender, To/CC as pills, body, files, and what staff can do with it. */
export function MessageCard(props: {
  message: ThreadMessage;
  readOnly: boolean;
  addFilesToEventId: Id<"events"> | null;
  /** People this email brought onto the thread for the first time. */
  joined: Recipient[];
  onCollapse?: () => void;
}) {
  const { message, readOnly } = props;
  const outbound = message.direction === "outbound";
  const joinedEmails = new Set(props.joined.map((person) => person.email));
  // Mail that named its booking is where it belongs; mail filed for it can be moved.
  const canMove =
    !outbound &&
    !message.changeRequestedAt &&
    (message.matchedBy === "sender" || message.matchedBy === "manual");
  const canConfirm = !outbound && message.matchedBy === "sender";
  return (
    <article
      data-testid="booking-message"
      data-direction={message.direction}
      data-email-arrive
      className={cn(
        "relative px-4 py-4 animate-email-arrive",
        outbound && "bg-muted/35 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-primary/50",
      )}
    >
      <header className="flex items-start gap-3">
        <button
          type="button"
          tabIndex={props.onCollapse ? 0 : -1}
          aria-label={props.onCollapse ? `Collapse email from ${senderLabel(message)}` : undefined}
          disabled={!props.onCollapse}
          onClick={props.onCollapse}
          className="shrink-0 disabled:cursor-default"
        >
          <Avatar message={message} />
        </button>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-semibold">{senderLabel(message)}</span>
            {!outbound && message.fromName ? (
              <span className="truncate text-xs text-muted-foreground">{message.fromEmail}</span>
            ) : null}
            {outbound ? <Flag tone="neutral">Sent from the portal</Flag> : null}
            {!outbound && message.fromClient ? <Flag tone="blue">Client</Flag> : null}
            {!outbound && message.matchedBy === "address" && !message.fromClient ? (
              <Flag tone="neutral">CC’d the booking</Flag>
            ) : null}
            {message.matchedBy === "manual" ? <Flag tone="neutral">Filed by staff</Flag> : null}
            {message.matchedBy === "sender" ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span tabIndex={0} className="inline-flex">
                    <Flag tone="neutral">Matched by sender</Flag>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-64">
                  It named no booking, so it was filed here because this is the sender’s only live booking. It
                  stays out of event summaries until someone confirms it.
                </TooltipContent>
              </Tooltip>
            ) : null}
            {message.changeRequestedAt ? <Flag tone="amber">Change request</Flag> : null}
            <span className="ml-auto">
              <Time at={message.receivedAt} />
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1" data-testid="booking-message-recipients">
            <RecipientLine label="to" recipients={message.to} newEmails={joinedEmails} />
            <RecipientLine label="cc" recipients={message.cc} newEmails={joinedEmails} />
          </div>
          <JoinedLine people={props.joined} />
        </div>
      </header>
      <div className="mt-3 space-y-3 sm:pl-11">
        <MessageBody text={message.bodyText} />
        <Attachments message={message} addFilesToEventId={props.addFilesToEventId} />
        {!readOnly && (message.canMakeChangeRequest || canConfirm || canMove) ? (
          <div className="flex flex-wrap items-center gap-2">
            {message.canMakeChangeRequest && message.changeRequestQuoteId ? (
              <MakeChangeRequestButton messageId={message._id} invoiceId={message.changeRequestQuoteId} />
            ) : null}
            {canConfirm ? (
              <ConfirmBookingButton messageId={message._id} threadId={message.threadId} />
            ) : null}
            {canMove ? <MoveEmailButton messageId={message._id} threadId={message.threadId} /> : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** An older email folded to one line; click to read it. */
export function CollapsedMessageRow({ message, onExpand }: { message: ThreadMessage; onExpand: () => void }) {
  return (
    <button
      type="button"
      onClick={onExpand}
      data-testid="booking-message-collapsed"
      className={cn(
        "flex w-full min-w-0 items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none",
        message.direction === "outbound" && "bg-muted/20",
      )}
    >
      <Avatar message={message} size={24} />
      <span className="w-24 shrink-0 truncate text-sm font-medium sm:w-40">{senderLabel(message)}</span>
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
        {message.bodyText.replace(/\s+/g, " ")}
      </span>
      {message.attachments.length > 0 ? (
        <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" aria-label="Has attachments" />
      ) : null}
      <Time at={message.receivedAt} />
    </button>
  );
}

/** A reply that's been queued and is on its way out. */
export function PendingReplyCard({ reply }: { reply: PendingReply }) {
  return (
    <article
      data-testid="booking-pending-reply"
      data-email-arrive
      className="relative bg-muted/35 px-4 py-4 animate-email-arrive before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:animate-pulse before:bg-primary/50"
    >
      <header className="flex items-start gap-3">
        <BoringUserAvatar name={reply.senderName ?? "Arbor Live"} size={32} className="shrink-0 opacity-70" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold">{reply.senderName ?? "Arbor Live"}</span>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />
              Sending…
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
            <RecipientLine label="to" recipients={[reply.to]} />
            <RecipientLine label="cc" recipients={reply.cc} />
          </div>
        </div>
      </header>
      <MessageBody text={reply.body} className="mt-3 opacity-80 sm:pl-11" />
    </article>
  );
}

export function FailedReplyCard({ reply, canRetry }: { reply: FailedReply; canRetry: boolean }) {
  const retryReply = useMutation(api.emailThreads.retryReply);
  const [busy, setBusy] = useState(false);

  async function onRetry() {
    setBusy(true);
    try {
      await retryReply({ notificationId: reply._id });
      notify.success("Trying the reply again.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not try the reply again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <article
      className="relative bg-destructive/5 px-4 py-4 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-destructive/70"
      data-testid="booking-failed-reply"
    >
      <header className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center bg-destructive/10 text-destructive">
          <WarningCircleIcon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-destructive">Reply not sent</span>
            <span className="ml-auto">
              <Time at={reply.createdAt} />
            </span>
          </div>
          <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
            <RecipientLine label="to" recipients={[reply.to]} />
            <RecipientLine label="cc" recipients={reply.cc} />
          </div>
          <p className="text-xs break-words text-destructive">{reply.error}</p>
        </div>
      </header>
      <div className="mt-3 space-y-3 sm:pl-11">
        <p className="line-clamp-4 text-sm break-words whitespace-pre-wrap text-muted-foreground">
          {reply.bodyPreview}
        </p>
        {canRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onRetry()}
            data-testid="retry-failed-reply"
          >
            <ArrowClockwiseIcon />
            Try again
          </Button>
        ) : null}
      </div>
    </article>
  );
}
