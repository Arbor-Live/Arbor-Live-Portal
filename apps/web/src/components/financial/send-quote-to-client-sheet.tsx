"use client";

import { getConvexErrorMessage } from "@/lib/convex-error";
import { useEffect, useRef, useState } from "react";
import { EmailMessageField } from "@/components/email-message/email-message-field";
import { SendAsSelect, type SendAsArgs, useSendAs } from "@/components/email-threads/send-as-select";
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
import type { EditorQuoteForEmail } from "@/components/financial/invoice-editor/invoice-draft-model";
import { useHeldQuery } from "@/hooks/use-held-query";
import { api, type Id } from "@/lib/convex-api";
import { notify } from "@/lib/notify";

export const DEFAULT_QUOTE_READY_CLIENT_MESSAGE =
  "Thank you for reaching out! Here is the quote I have prepared for you. Please feel free to let me know if you have any questions.";

type SendQuoteToClientSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoiceId: Id<"invoices"> | undefined;
  toEmail: string;
  /** A booking-request quote: the client reads it on their request portal, not a quote link. */
  onRequestPortal: boolean;
  /** The quote's manager, as the form has it: who the email can go out as besides you. */
  manager: { userId: string; name: string } | null;
  /** The form's unsaved edits, which the send saves first. */
  editorQuote?: EditorQuoteForEmail;
  sending?: boolean;
  onSend: (clientMessage: string, sendAs: SendAsArgs) => Promise<void>;
};

export function SendQuoteToClientSheet({
  open,
  onOpenChange,
  invoiceId,
  toEmail,
  onRequestPortal,
  manager,
  editorQuote,
  sending = false,
  onSend,
}: SendQuoteToClientSheetProps) {
  const { choice, picked, setPicked, sendAs } = useSendAs(manager);
  const preview = useHeldQuery(
    api.emailThreads.bookingEmailPreview,
    open && invoiceId ? { invoiceId, to: toEmail, editor: editorQuote } : "skip",
  );
  const [message, setMessage] = useState(DEFAULT_QUOTE_READY_CLIENT_MESSAGE);
  const [error, setError] = useState<string | null>(null);

  const trimmed = message.trim();
  const canSend = trimmed.length > 0 && !sending;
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
      setError("Add a short message for the client before sending.");
      return;
    }
    setError(null);
    inFlight.current = true;
    try {
      await onSend(trimmed, sendAs);
      onOpenChange(false);
    } catch (err) {
      const failure = getConvexErrorMessage(err, "Failed to send quote email.");
      setError(failure);
      if (!isOpen.current) notify.error(failure);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Send quote to client</SheetTitle>
          <SheetDescription>
            {onRequestPortal
              ? "Emails the client, attaches the quote PDF, and puts the quote on their request portal."
              : "Emails the client their quote link and marks the quote as sent."}{" "}
            They see this version until you send a revised one.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-2">
          <div className="space-y-1.5">
            <Label htmlFor="quote-ready-to">To</Label>
            <Input id="quote-ready-to" readOnly value={toEmail || "—"} />
          </div>

          <SendAsSelect id="quote-ready-send-as" choice={choice} value={picked} onChange={setPicked} />

          <div className="space-y-1.5">
            <p className="text-sm font-medium">Reply-To</p>
            <p className="text-sm text-muted-foreground">{preview?.replyTo ?? "…"}</p>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium">CC</p>
            <p data-testid="quote-ready-cc" className="text-sm text-muted-foreground break-words">
              {preview ? preview.cc.join(", ") || "—" : "…"}
            </p>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="quote-ready-subject">Subject</Label>
            <Input id="quote-ready-subject" readOnly value={preview?.subject ?? ""} />
          </div>

          <EmailMessageField
            id="quote-ready-message"
            label="Your message"
            className="min-h-32"
            value={message}
            onChange={setMessage}
            placeholder={DEFAULT_QUOTE_READY_CLIENT_MESSAGE}
            source={invoiceId ? { kind: "quote", invoiceId, editor: editorQuote, ...sendAs } : null}
            sending={sending || !open}
          />

          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>

        <SheetFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button type="button" data-testid="send-quote-submit" onClick={() => void handleSend()} disabled={!canSend}>
            {sending ? "Sending…" : "Send email"}
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
