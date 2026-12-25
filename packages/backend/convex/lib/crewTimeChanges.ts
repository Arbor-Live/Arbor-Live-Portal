import { ConvexError, v, type Infer } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { crewAssigneeKey } from "../email/scheduleEmailData";
import { findAuthUsersByIds } from "./auth";
import type { AppErrorData } from "./errors";

/**
 * Template applies move assigned crew with their sections and email nobody, so
 * staff see whose times change before the apply runs. The queries in
 * `eventCrewTimes.ts` and the applies themselves both get their changes from
 * `planSectionReplacement`. The apply is sent the list staff saw and refuses to
 * run when it would change anything else.
 */

const shiftTimesValue = v.object({
  startsAt: v.number(),
  endsAt: v.number(),
  callTime: v.optional(v.number()),
});

export const crewTimeChangeValue = v.object({
  shiftId: v.id("eventCrewShifts"),
  /** The same for one person on every day: their user or crew application. */
  personKey: v.string(),
  name: v.string(),
  section: v.string(),
  /** Start of the event day the shift belongs to. */
  dayStartAt: v.number(),
  from: shiftTimesValue,
  to: shiftTimesValue,
});

export type CrewTimeChange = Infer<typeof crewTimeChangeValue>;

/** The change to show for a shift whose times move, or null when nobody is on it. */
export function crewTimeChange(
  shift: Doc<"eventCrewShifts">,
  section: string,
  to: CrewTimeChange["to"],
  dayStartAt: number,
): CrewTimeChange | null {
  const personKey = crewAssigneeKey(shift);
  if (!personKey) return null;
  return {
    shiftId: shift._id,
    personKey,
    name: shift.personName?.trim() ?? "",
    section,
    dayStartAt,
    from: {
      startsAt: shift.startsAt,
      endsAt: shift.endsAt,
      ...(shift.callTime === undefined ? {} : { callTime: shift.callTime }),
    },
    to,
  };
}

/** Fill in the names of people whose shift was saved without one. */
export async function nameCrewTimeChanges(
  ctx: QueryCtx | MutationCtx,
  changes: CrewTimeChange[],
): Promise<CrewTimeChange[]> {
  const unnamed = changes.filter((change) => !change.name).map((change) => change.personKey);
  if (unnamed.length === 0) return changes;
  const users = await findAuthUsersByIds(ctx, unnamed);
  return changes.map((change) =>
    change.name
      ? change
      : { ...change, name: users.get(change.personKey)?.name?.trim() || "Crew member" },
  );
}

function fingerprint(changes: readonly CrewTimeChange[]) {
  const times = (value: CrewTimeChange["from"]) => [
    value.startsAt,
    value.endsAt,
    value.callTime ?? null,
  ];
  return changes
    .map((change) =>
      JSON.stringify([
        change.shiftId,
        change.personKey,
        change.section,
        change.dayStartAt,
        times(change.from),
        times(change.to),
      ]),
    )
    .sort()
    .join("\n");
}

/**
 * Throw, undoing the apply, unless `shown` is exactly the changes it made. The
 * error carries the real ones, so the page can show them and ask again.
 */
export async function requireCrewTimesShown(
  ctx: MutationCtx,
  changes: CrewTimeChange[],
  shown: readonly CrewTimeChange[] = [],
) {
  if (fingerprint(changes) === fingerprint(shown)) return;
  throw new ConvexError({
    code: "CREW_TIMES_NOT_SHOWN",
    // Read only in a tab from before this check: today's page shows the list.
    message:
      "This changes the times of shifts with someone assigned. Reload the page to see whose, then apply again.",
    report: false,
    crewTimeChanges: await nameCrewTimeChanges(ctx, changes),
  } satisfies AppErrorData & { crewTimeChanges: CrewTimeChange[] });
}
