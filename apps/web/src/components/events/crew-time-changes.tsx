"use client";

import { useCallback } from "react";
import { useAppDialog } from "@/components/ui/app-dialog";
import {
  summarizeCrewTimeChanges,
  type ConfirmCrewTimes,
  type CrewTimeChange,
} from "@/lib/crew-time-changes";
import { plural } from "@/lib/format";

/** Whose shift times an apply changes, one line per shift. */
export function CrewTimeChanges({ changes }: { changes: CrewTimeChange[] }) {
  if (changes.length === 0) return null;
  const people = summarizeCrewTimeChanges(changes);
  return (
    <div
      className="max-h-[30dvh] overflow-y-auto border bg-muted/30 p-3 text-sm sm:max-h-[45dvh]"
      data-testid="crew-time-changes"
      // Scrolls when long: reachable by keyboard.
      tabIndex={0}
      role="region"
      aria-label="Shift time changes"
    >
      <ul className="space-y-3">
        {people.map((person) => (
          <li key={person.key}>
            <p className="font-medium wrap-break-word">{person.name}</p>
            <ul className="space-y-1 text-muted-foreground">
              {person.shifts.map((shift) => (
                <li key={shift.key} className="wrap-break-word">
                  {shift.section}, {shift.day}:{" "}
                  <span className="text-foreground tabular-nums">{shift.times}</span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The warning's words: a dialog of its own uses `title`, one that already has a
 * title uses `statement`. No email goes out for an apply, so it says where to
 * find people's contact details.
 */
export function crewTimeWarning(changes: CrewTimeChange[], stale: boolean) {
  const changedMeanwhile = stale ? "The schedule changed while you were looking. " : "";
  if (changes.length === 0) {
    return {
      title: "Apply the template?",
      statement: "",
      description: `${changedMeanwhile}Nobody's shift times change now.`,
    };
  }
  const who = plural(summarizeCrewTimeChanges(changes).length, "person", "people");
  return {
    title: `Change shift times for ${who}?`,
    statement: `Shift times change for ${who}.`,
    description: `${changedMeanwhile}They won't be emailed. Phone numbers and emails are under Event team on the event's Overview tab.`,
  };
}

/** Ask in the app dialog, for applies with no dialog of their own. */
export function useConfirmCrewTimes(): ConfirmCrewTimes {
  const { confirm } = useAppDialog();
  return useCallback(
    (changes, stale) =>
      confirm({
        ...crewTimeWarning(changes, stale),
        details: <CrewTimeChanges changes={changes} />,
        confirmLabel: "Apply",
      }),
    [confirm],
  );
}
