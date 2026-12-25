"use client";

import { useState } from "react";
import { type EmailFrame, emailTextToString, findDoubledFraming } from "@arbor/format";
import { useSessionShell } from "@/components/session-shell-provider";
import { Button } from "@/components/ui/button";

type Removal = { text: string; before: string; after: string };

function quoted(text: string) {
  return `“${text.replace(/\s+/g, " ")}”`;
}

/**
 * Says when the typed text repeats the email's own greeting or sign-off, and
 * takes the repeat out on request. Never changes the text by itself.
 */
export function DoubledFramingHint({
  frame,
  recipientName,
  value,
  onChange,
}: {
  frame: EmailFrame;
  recipientName?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const viewerName = useSessionShell()?.account.name;
  const [removals, setRemovals] = useState<Removal[]>([]);
  const doubled = findDoubledFraming(value, frame, { recipientName, signerNames: [viewerName] });
  const last = removals.at(-1);
  // Once the text changes again, undoing would throw that edit away.
  const undoable = last && last.after === value ? last : null;

  return (
    <div role="status" className="space-y-1 empty:hidden">
      {doubled.map(({ part, text, without }) => (
        <div
          key={part}
          data-testid={`doubled-${part}`}
          className="flex items-center justify-between gap-2 border border-status-amber-500/40 bg-status-amber-500/10 py-1 pr-1 pl-3 text-xs"
        >
          <span className="min-w-0 wrap-anywhere">
            {part === "greeting"
              ? `${quoted(text)} repeats the email's opening, ${quoted(emailTextToString(frame.greeting ?? []))}`
              : `${quoted(text)} repeats the email's sign-off`}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`Remove ${quoted(text)}`}
            onClick={() => {
              setRemovals((current) => [
                ...current.filter((removal) => removal.after === value),
                { text, before: value, after: without },
              ]);
              onChange(without);
            }}
          >
            Remove it
          </Button>
        </div>
      ))}
      {undoable ? (
        <div className="flex items-center justify-between gap-2 border py-1 pr-1 pl-3 text-xs text-muted-foreground">
          <span className="min-w-0 wrap-anywhere">Removed {quoted(undoable.text)}</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              setRemovals((current) => current.slice(0, -1));
              onChange(undoable.before);
            }}
          >
            Undo
          </Button>
        </div>
      ) : null}
    </div>
  );
}
