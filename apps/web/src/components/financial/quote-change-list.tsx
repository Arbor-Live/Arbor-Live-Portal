import { formatUsd } from "@/lib/format";
import { QUOTE_SECTION_LABELS, type QuoteLineChange } from "@/lib/quote-diff";

/**
 * Added, removed and repriced lines, grouped by quote section. With no line
 * changes it says something else moved; pass `whenEmpty` when the caller
 * knows what did (or that nothing priced did).
 */
export function QuoteChangeList({
  changes,
  whenEmpty = "No line amounts changed (pricing, discount or terms did).",
}: {
  changes: QuoteLineChange[];
  whenEmpty?: string | null;
}) {
  if (changes.length === 0) {
    return whenEmpty ? <p className="text-xs text-muted-foreground">{whenEmpty}</p> : null;
  }
  return (
    <ul className="max-h-56 divide-y overflow-y-auto border" data-testid="quote-change-list">
      {changes.map((change, index) => {
        const line = change.kind === "removed" ? change.before : change.after;
        return (
          // On a phone the amount drops under the label, so a long crew name gets the full width.
          <li
            key={index}
            className="grid grid-cols-[4rem_minmax(0,1fr)] items-baseline gap-x-2 px-3 py-1.5 sm:grid-cols-[4rem_minmax(0,1fr)_auto]"
          >
            <span
              className={
                change.kind === "added"
                  ? "text-xs font-medium text-status-emerald-700 dark:text-status-emerald-300"
                  : change.kind === "removed"
                    ? "text-xs font-medium text-destructive"
                    : "text-xs font-medium text-status-amber-700 dark:text-status-amber-300"
              }
            >
              {change.kind === "added" ? "Added" : change.kind === "removed" ? "Removed" : "Changed"}
            </span>
            {/* Wraps rather than truncates: crew lines carry names, and a touch screen can't hover a title. */}
            <span className="min-w-0 wrap-break-word">
              <span className="text-muted-foreground">{QUOTE_SECTION_LABELS[change.section] ?? change.section} · </span>
              {line.label}
            </span>
            <span className="col-start-2 tabular-nums sm:col-start-auto sm:text-right">
              {change.kind === "changed" ? (
                <>
                  <span className="text-muted-foreground line-through">{formatUsd(change.before.amountUsd)}</span>{" "}
                  {formatUsd(change.after.amountUsd)}
                </>
              ) : change.kind === "removed" ? (
                <span className="text-muted-foreground line-through">{formatUsd(line.amountUsd)}</span>
              ) : (
                formatUsd(line.amountUsd)
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
