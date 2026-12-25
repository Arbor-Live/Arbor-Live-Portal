"use client";

import { forwardRef, type ComponentProps } from "react";
import { EnvelopeSimpleIcon, LockSimpleIcon, XIcon } from "@phosphor-icons/react";
import { recipientLabel } from "@/lib/email-recipients";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Mirrors `RecipientRole` in `packages/backend/convex/lib/emailParticipants.ts`. */
export type RecipientRole = "booking" | "client" | "team" | "other";

export type Recipient = { email: string; name?: string; role: RecipientRole };

const ROLE_LABEL: Record<RecipientRole, string | null> = {
  booking: "This booking's address",
  client: "Client",
  team: "Arbor Live",
  other: null,
};

const ROLE_STYLE: Record<RecipientRole, string> = {
  client:
    "border-status-blue-500/40 bg-status-blue-500/10 text-status-blue-700 dark:text-status-blue-200",
  team: "border-border bg-muted text-foreground",
  booking: "border-dashed border-border bg-transparent text-muted-foreground",
  other: "border-border bg-background text-foreground",
};

type ChipProps = {
  recipient: { email: string; name?: string; role?: RecipientRole };
  size?: "sm" | "default";
  /** Typed but not an address: red squiggle, and clicking it edits it. */
  invalid?: boolean;
  /** Always copied; can't be removed. */
  locked?: boolean;
  /** Keyboard-selected in the field (Backspace removes it next). */
  selected?: boolean;
  /** Pulses when the same address is typed again. */
  flash?: boolean;
  /** First appearance on the thread. */
  isNew?: boolean;
  onRemove?: () => void;
} & Omit<ComponentProps<"span">, "children">;

/**
 * One recipient as a pill: name if known (address in the tooltip), tinted by
 * who they are. The same pill is read-only on a message's To/CC line and
 * editable inside the reply's CC field.
 */
export const RecipientChip = forwardRef<HTMLSpanElement, ChipProps>(function RecipientChip(
  { recipient, size = "default", invalid, locked, selected, flash, isNew, onRemove, className, ...props },
  ref,
) {
  const role = recipient.role ?? "other";
  const label = role === "booking" ? "Booking address" : recipientLabel(recipient);
  const roleLabel = ROLE_LABEL[role];
  const showEmail = recipient.name || role === "booking";
  const tip = invalid
    ? "Not an email address. Click to fix it."
    : locked
      ? `${recipient.email} · Copied on every booking email`
      : [showEmail ? recipient.email : null, roleLabel].filter(Boolean).join(" · ");
  const chip = (
    <span
      ref={ref}
      data-slot="recipient-chip"
      data-invalid={invalid || undefined}
      data-selected={selected || undefined}
      className={cn(
        "relative inline-flex max-w-full min-w-0 items-center gap-1 border font-medium whitespace-nowrap transition-[box-shadow,background-color,transform] select-none",
        size === "sm" ? "h-5 px-1.5 text-2xs" : "h-6 px-2 text-xs",
        ROLE_STYLE[role],
        invalid &&
          "border-destructive/50 bg-destructive/5 text-destructive underline decoration-destructive decoration-wavy decoration-from-font underline-offset-1",
        selected && "ring-2 ring-ring/60",
        flash && "animate-recipient-flash",
        onRemove && "pr-0.5",
        className,
      )}
      {...props}
    >
      {role === "booking" ? <EnvelopeSimpleIcon className="size-3 shrink-0" aria-hidden /> : null}
      {locked ? <LockSimpleIcon className="size-3 shrink-0 opacity-70" aria-hidden /> : null}
      {/* Room under the text so the invalid squiggle isn't clipped by the truncation. */}
      <span className={cn("min-w-0 truncate", invalid && "pb-1 leading-5")}>{label}</span>
      {/* The tooltip needs a pointer; a screen reader gets the same details as text. Editable pills announce through the field. */}
      {tip && !onRemove ? <span className="sr-only">{`, ${tip}`}</span> : null}
      {isNew ? (
        <span className="ml-0.5 text-3xs font-semibold tracking-wide text-status-emerald-700 uppercase dark:text-status-emerald-300">
          New
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Remove ${label}`}
          className="inline-flex size-5 shrink-0 items-center justify-center opacity-60 no-underline hover:bg-foreground/10 hover:opacity-100"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
        >
          <XIcon className="size-3" aria-hidden />
        </button>
      ) : null}
    </span>
  );

  if (!tip) return chip;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
});

/** A To/CC line on a message: `to Maya · cc Jordan, Arbor Live`. */
export function RecipientLine({
  label,
  recipients,
  newEmails,
}: {
  label: string;
  recipients: Recipient[];
  newEmails?: ReadonlySet<string>;
}) {
  if (recipients.length === 0) return null;
  // The bookings sender and the booking's own address both route here: one pill says it.
  const shown = recipients.filter(
    (recipient, index) =>
      recipient.role !== "booking" || recipients.findIndex((r) => r.role === "booking") === index,
  );
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-1">
      <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">{label}</span>
      {shown.map((recipient) => (
        <RecipientChip
          key={recipient.email}
          size="sm"
          recipient={recipient}
          isNew={newEmails?.has(recipient.email)}
        />
      ))}
    </span>
  );
}
