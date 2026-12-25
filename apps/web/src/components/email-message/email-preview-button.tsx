"use client";

import { useRef, useState } from "react";
import { useAction } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { EyeIcon } from "@phosphor-icons/react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import type { EmailSource } from "./use-email-frame";

type Preview = FunctionReturnType<typeof api.emailPreviewRender.render>;

/** Links are live in the real email. Here they aim at a new tab, which the sandbox then refuses to open. */
function withDeadLinks(html: string) {
  return html.replace(/<head[^>]*>/i, (head) => `${head}<base target="_blank">`);
}

function EnvelopeRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </>
  );
}

/** The finished email, rendered by the send's own template and payload. Nothing is sent or stored. */
export function EmailPreviewButton({ source, message }: { source: EmailSource; message: string }) {
  const render = useAction(api.emailPreviewRender.render);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  // A slow answer to an earlier tap must not replace the latest one.
  const latestRequest = useRef(0);

  async function show() {
    const request = (latestRequest.current += 1);
    setPreview(null);
    setOpen(true);
    let next: Preview;
    try {
      next = await render({ source, message });
    } catch (error) {
      next = { problem: getConvexErrorMessage(error, "Could not load the preview.") };
    }
    if (latestRequest.current === request) setPreview(next);
  }

  return (
    <>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="px-0"
        data-testid="email-preview-open"
        onClick={() => void show()}
      >
        <EyeIcon />
        Preview email
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="flex h-dvh max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
          data-testid="email-preview-dialog"
        >
          <DialogHeader>
            <DialogTitle>Email preview</DialogTitle>
            <DialogDescription className="sr-only">The finished email. It has not been sent.</DialogDescription>
          </DialogHeader>
          {preview === null ? (
            <Skeleton className="min-h-0 flex-1" />
          ) : preview.problem !== null ? (
            <Alert variant="destructive">
              <AlertDescription>{preview.problem}</AlertDescription>
            </Alert>
          ) : (
            <>
              <dl
                className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs"
                data-testid="email-preview-envelope"
              >
                <EnvelopeRow label="Subject">{preview.subject}</EnvelopeRow>
                <EnvelopeRow label="From">{preview.from}</EnvelopeRow>
                <EnvelopeRow label="To">{preview.to}</EnvelopeRow>
                {preview.cc.length > 0 ? <EnvelopeRow label="CC">{preview.cc.join(", ")}</EnvelopeRow> : null}
                {preview.others.length > 0 ? (
                  <EnvelopeRow label="Own copy">{preview.others.join(", ")}</EnvelopeRow>
                ) : null}
                {preview.attachment ? <EnvelopeRow label="Attached">{preview.attachment}</EnvelopeRow> : null}
              </dl>
              <iframe
                title="Email preview"
                sandbox=""
                srcDoc={withDeadLinks(preview.html)}
                className="min-h-0 w-full flex-1 border"
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
