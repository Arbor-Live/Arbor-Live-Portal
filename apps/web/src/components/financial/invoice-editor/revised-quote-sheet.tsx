"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery } from "convex/react";
import { EmailMessageField } from "@/components/email-message/email-message-field";
import { SendAsSelect, type SendAsArgs, useSendAs } from "@/components/email-threads/send-as-select";
import { QuoteChangeList } from "@/components/financial/quote-change-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useHeldQuery } from "@/hooks/use-held-query";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";
import { formatUsd } from "@/lib/format";
import { diffQuoteLines, formatUsdDelta } from "@/lib/quote-diff";
import type { EditorQuoteForEmail } from "./invoice-draft-model";

/**
 * Send the client a new version: a reply to their change request, or a
 * revision staff make on their own. Shows what changed since the request or
 * the last version sent, and takes the message that goes with it.
 */
export function RevisedQuoteSheet({
  open,
  onOpenChange,
  invoiceId,
  isReply: isReplyWhenOpened,
  toEmail,
  manager,
  editorQuote,
  isRequestLinked,
  hasUnsavedEdits,
  sending,
  onSend,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoiceId: Id<"invoices">;
  /** Answering the client's open change request, rather than revising on our own. */
  isReply: boolean;
  toEmail: string;
  /** The quote's manager, as the form has it: who the email can go out as besides you. */
  manager: { userId: string; name: string } | null;
  /** The form's unsaved edits, which the send saves first. */
  editorQuote?: EditorQuoteForEmail;
  isRequestLinked: boolean;
  hasUnsavedEdits: boolean;
  sending: boolean;
  onSend: (message: string, sendAs: SendAsArgs) => Promise<void>;
}) {
  const { choice, picked, setPicked, sendAs } = useSendAs(manager);
  const livePreview = useQuery(
    api.invoices.revisedQuotePreview,
    open ? { id: invoiceId, ...(hasUnsavedEdits ? { savesLinesFirst: true } : {}) } : "skip",
  );
  // Sending changes what the preview compares against; keep showing what was sent while the sheet closes.
  const [sentPreview, setSentPreview] = useState<typeof livePreview>(undefined);
  const preview = sentPreview ?? livePreview;
  const email = useHeldQuery(
    api.emailThreads.bookingEmailPreview,
    open ? { invoiceId, to: toEmail, editor: editorQuote } : "skip",
  );
  const [message, setMessage] = useState("");
  // The parent remounts the sheet on each open (its `key`), so this is the state when it opened.
  const [isReply] = useState(isReplyWhenOpened);
  const [error, setError] = useState<string | null>(null);
  const trimmed = message.trim();

  const basis = preview?.basis;
  const current = preview?.current;
  const changes = basis?.lines && current ? diffQuoteLines(basis.lines, current.lines) : null;
  const delta = basis?.totalUsd != null && current ? current.totalUsd - basis.totalUsd : null;
  // The server's comparison with the version the client has, the same one the
  // editor's unsent-changes notice reads, so the two always agree. A quote
  // sent before versions kept a full copy only has its lines to compare.
  const unsent = preview?.unsent ?? null;
  const otherChanges = [unsent?.terms ? "Terms" : null, unsent?.notes ? "Notes" : null].filter(
    (part): part is string => part !== null,
  );
  const unchanged = unsent
    ? !unsent.lines && !unsent.terms && !unsent.notes
    : changes !== null && changes.length === 0 && (delta === null || Math.abs(delta) < 0.005);
  // A second click lands before `sending` re-renders the button as disabled.
  const inFlight = useRef(false);
  // Closed while sending: a failure has nowhere to show but a toast.
  const isOpen = useRef(open);
  useEffect(() => {
    isOpen.current = open;
  }, [open]);

  async function handleSend() {
    if (inFlight.current) return;
    if (!trimmed) {
      setError(
        unchanged
          ? isReply
            ? "Tell the client why the quote stays as it is."
            : "Tell the client why you're resending it."
          : "Tell the client what changed.",
      );
      return;
    }
    setError(null);
    setSentPreview(livePreview);
    inFlight.current = true;
    try {
      await onSend(trimmed, sendAs);
      onOpenChange(false);
    } catch (err) {
      setSentPreview(undefined);
      const failure = getConvexErrorMessage(err, "Could not send the revised quote.");
      setError(failure);
      if (!isOpen.current) notify.error(failure);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md" data-testid="revised-quote-sheet">
        <SheetHeader>
          <SheetTitle>{isReply ? "Reply to the change request" : "Send a revised quote"}</SheetTitle>
          <SheetDescription>
            Sends the quote as it stands with your {isReply ? "reply" : "message"}, as a new version for the
            client to approve.{" "}
            {isRequestLinked
              ? "It goes back on their request portal with the quote PDF."
              : "They get an email with their quote link."}
            {isReply ? " Their request stays in the version history." : null}
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-2">
          {isReply ? (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">They asked</p>
              <p className="border-l-2 border-status-amber-500/60 pl-2 text-sm whitespace-pre-line wrap-anywhere">
                {basis?.note ? `“${basis.note}”` : "—"}
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <p className="text-sm font-medium">
              What changed since{!isReply && basis?.number ? ` v${basis.number}` : ""}
            </p>
            {preview === undefined ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : preview?.blocked ? (
              <p className="text-sm text-destructive" data-testid="revised-quote-blocked">
                {preview.blocked}
              </p>
            ) : changes === null ? (
              <p className="text-sm text-muted-foreground">
                {isReply
                  ? "This request came in before versions were kept, so there's nothing to compare against."
                  : "The client hasn't been sent a version yet, so there's nothing to compare against."}
              </p>
            ) : unchanged ? (
              <p className="text-sm text-status-amber-700 dark:text-status-amber-300" data-testid="revised-quote-unchanged">
                Nothing yet: you&apos;ll resend the same quote ({formatUsd(current?.totalUsd ?? 0)}). Say why
                in your {isReply ? "reply" : "message"}, or make the changes first.
              </p>
            ) : (
              <>
                <p className="text-sm tabular-nums">
                  {formatUsd(basis?.totalUsd ?? 0)} → {formatUsd(current?.totalUsd ?? 0)}
                  {delta !== null ? (
                    <span className="text-muted-foreground"> ({formatUsdDelta(delta, formatUsd)})</span>
                  ) : null}
                </p>
                <QuoteChangeList changes={changes ?? []} whenEmpty={unsent && !unsent.lines ? null : undefined} />
                {otherChanges.length > 0 ? (
                  <p className="text-sm" data-testid="revised-quote-other-changes">
                    {otherChanges.join(" and ")} changed.
                  </p>
                ) : null}
              </>
            )}
            {hasUnsavedEdits ? (
              <p className="text-xs text-muted-foreground">Your unsaved edits are saved and included when you send.</p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="revised-quote-to">To</Label>
            <Input id="revised-quote-to" readOnly value={toEmail || "No client email on file"} />
            <p className="text-xs text-muted-foreground">Reply-To: {email?.replyTo ?? "…"}</p>
            <p className="text-xs text-muted-foreground break-words">
              CC: {email ? email.cc.join(", ") || "—" : "…"}
            </p>
          </div>

          <SendAsSelect id="revised-quote-send-as" choice={choice} value={picked} onChange={setPicked} />

          <EmailMessageField
            id="revised-quote-message"
            data-testid="revised-quote-message"
            label={isReply ? "Your reply" : "Your message"}
            className="min-h-32"
            value={message}
            onChange={setMessage}
            placeholder={
              unchanged
                ? isReply
                  ? "Why the quote stays as it is"
                  : "Why you're resending it"
                : "What you changed, e.g. Removed the second photographer and trimmed setup by an hour."
            }
            source={{ kind: "quote", invoiceId, editor: editorQuote, ...sendAs }}
            sending={sending || !open}
          >
            <p className="text-xs text-muted-foreground">Also shown to the client with this version of the quote.</p>
          </EmailMessageField>

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>

        <SheetFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button
            type="button"
            data-testid="revised-quote-send"
            onClick={() => void handleSend()}
            disabled={!trimmed || sending || !preview || Boolean(preview.blocked)}
          >
            {sending ? "Sending…" : unchanged ? "Resend unchanged" : "Send revised quote"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
