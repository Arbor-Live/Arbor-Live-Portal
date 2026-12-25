"use client";

import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { DoubledFramingHint } from "./doubled-framing-hint";
import { EmailFrameAbove, EmailFrameBelow } from "./email-frame";
import { EmailPreviewButton } from "./email-preview-button";
import { type EmailSource, useEmailFrame } from "./use-email-frame";

/**
 * A textarea for text that goes out in an email, shown between the email's
 * own words above and below it, with a preview of the finished email. Use it
 * for every such field: the words come from the template, so they always match.
 */
export function EmailMessageField({
  id,
  label,
  value,
  onChange,
  source,
  sending = false,
  className,
  children,
  ...textareaProps
}: Omit<React.ComponentProps<"textarea">, "id" | "value" | "onChange" | "children"> & {
  id: string;
  label: React.ReactNode;
  value: string;
  onChange: (value: string) => void;
  /** The email this text goes into. Null when it won't be emailed, which leaves a plain field. */
  source: EmailSource | null;
  /** The send is running: what it changes on the server must not reword the field on its way out. */
  sending?: boolean;
  /** Extra lines under the field, like a character count. */
  children?: React.ReactNode;
}) {
  const answer = useEmailFrame(sending ? null : source);
  const framed = source && answer?.problem === null ? answer : null;
  const frame = framed?.frame ?? null;
  const aboveId = `${id}-email-above`;
  const belowId = `${id}-email-below`;

  return (
    <div className="space-y-1.5" data-testid="email-message-field">
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3">
        <Label htmlFor={id}>{label}</Label>
        {source && frame ? <EmailPreviewButton source={source} message={value} /> : null}
      </div>
      <div className="border border-input focus-within:border-ring focus-within:ring-1 focus-within:ring-ring/50 has-aria-invalid:border-destructive has-aria-invalid:ring-destructive/20">
        {frame ? <EmailFrameAbove id={aboveId} frame={frame} /> : null}
        <Textarea
          {...textareaProps}
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-describedby={frame ? `${aboveId} ${belowId}` : undefined}
          className={cn("block border-0 focus-visible:ring-0 aria-invalid:ring-0", className)}
        />
        {framed ? <EmailFrameBelow id={belowId} frame={framed.frame} others={framed.others} /> : null}
      </div>
      {source && answer?.problem ? <p className="text-xs text-muted-foreground">{answer.problem}</p> : null}
      {framed ? (
        <DoubledFramingHint
          frame={framed.frame}
          recipientName={framed.recipientName}
          value={value}
          onChange={onChange}
        />
      ) : null}
      {children}
    </div>
  );
}
