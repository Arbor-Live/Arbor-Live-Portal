"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { ArrowLeftIcon, PaperclipIcon, TrayIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { BoringUserAvatar } from "@/components/account/user-avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MessageBody, withFilesLeft } from "@/components/email-threads/email-message";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDateTime } from "@/lib/format";
import { notify } from "@/lib/notify";
import type { UnmatchedEmail } from "./inbox-model";

/**
 * Mail that reached the booking domain without naming a booking. Staff read
 * it here, then file it on its booking by number or set it aside.
 */
export function InboxUnmatchedPane(props: {
  email: UnmatchedEmail;
  onBack: () => void;
  onFiled: (threadId: Id<"emailThreads">) => void;
  onDismissed: () => void;
}) {
  const { email } = props;
  const fileEmail = useMutation(api.emailInbox.fileEmail);
  const dismissUnmatched = useMutation(api.emailInbox.dismissUnmatched);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const liveCount = email.suggestions.filter((suggestion) => suggestion.live).length;

  async function onFile(target = reference) {
    if (!target.trim()) return;
    setBusy(true);
    try {
      const { threadId, filesStillOn } = await fileEmail({ messageId: email._id, reference: target, fromThreadId: null });
      notify.success(withFilesLeft("Filed on the booking.", filesStillOn));
      props.onFiled(threadId);
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not file the email."));
    } finally {
      setBusy(false);
    }
  }

  async function onDismiss() {
    setBusy(true);
    try {
      await dismissUnmatched({ messageId: email._id });
      notify.success("Set aside.");
      props.onDismissed();
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not set the email aside."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full flex-col" data-testid="inbox-unmatched">
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b bg-card/95 px-4 py-3 backdrop-blur">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-ml-2 lg:hidden"
          aria-label="Back to the inbox"
          onClick={props.onBack}
        >
          <ArrowLeftIcon />
        </Button>
        <div className="min-w-0 flex-1 space-y-1">
          <h2 className="truncate text-base font-semibold">{email.subject || "(no subject)"}</h2>
          <p className="text-xs text-muted-foreground">Didn’t name a booking, so it isn’t on one yet.</p>
        </div>
      </header>
      <div className="flex-1 space-y-4 p-4">
        <article className="border bg-card px-4 py-4">
          <header className="flex items-start gap-3">
            <BoringUserAvatar email={email.fromEmail} name={email.fromName} size={32} className="shrink-0" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="text-sm font-semibold">{email.fromName ?? email.fromEmail}</span>
                {email.fromName ? <span className="text-xs text-muted-foreground">{email.fromEmail}</span> : null}
                <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                  {formatDateTime(email.receivedAt)}
                </span>
              </div>
              <p className="text-xs break-words text-muted-foreground">
                To {email.to.join(", ")}
                {email.cc.length > 0 ? ` · Cc ${email.cc.join(", ")}` : ""}
              </p>
            </div>
          </header>
          <MessageBody text={email.bodyText} className="mt-3 sm:pl-11" />
          {email.attachmentCount > 0 ? (
            <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground sm:pl-11">
              <PaperclipIcon className="size-3.5" aria-hidden />
              {email.attachmentCount === 1 ? "1 attachment" : `${email.attachmentCount} attachments`}, kept once filed
            </p>
          ) : null}
        </article>
        {email.suggestions.length > 0 ? (
          <section className="space-y-2 border bg-card px-4 py-4" data-testid="inbox-unmatched-suggestions">
            <div className="space-y-0.5">
              <h3 className="text-sm font-medium">
                {email.fromName ?? email.fromEmail} has {email.suggestions.length === 1 ? "a booking" : "bookings"}
              </h3>
              <p className="text-xs text-muted-foreground">
                {liveCount > 1
                  ? "More than one is coming up, so it wasn’t filed on its own. Pick the one it’s about."
                  : liveCount === 1
                    ? "One of them is coming up. File it there if that’s what it’s about."
                    : "None is coming up, so it wasn’t filed on its own. File it there if it’s about one."}
              </p>
            </div>
            <ul className="divide-y border">
              {email.suggestions.map((suggestion) => (
                <li key={suggestion.reference}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void onFile(suggestion.reference)}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{suggestion.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        <span className="font-mono">{suggestion.reference}</span>
                        {suggestion.detail ? ` · ${suggestion.detail}` : ""}
                        {suggestion.live ? " · Coming up" : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary">
                      <TrayIcon className="size-3.5" aria-hidden />
                      File here
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <form
          className="space-y-3 border bg-muted/20 px-4 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            void onFile();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="inbox-file-reference">{email.suggestions.length > 0 ? "Or file on another booking" : "File on a booking"}</Label>
            <p className="text-xs text-muted-foreground">
              Its request or quote number (ALREQ-… or ALINV-…), or the booking’s email address.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Input
              id="inbox-file-reference"
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder="ALREQ-4K8Z2NP"
              autoComplete="off"
              className="max-w-xs flex-1 font-mono uppercase placeholder:normal-case"
            />
            <Button type="submit" size="sm" className="h-9" disabled={busy || !reference.trim()}>
              <TrayIcon />
              File it
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9"
              disabled={busy}
              onClick={() => void onDismiss()}
            >
              Not about a booking
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
