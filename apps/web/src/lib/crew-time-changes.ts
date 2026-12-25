import type { FunctionReturnType } from "convex/server";
import { dateTimeFormat, formatDateTime, pacificDateKey, PORTAL_TIMEZONE } from "@/lib/format";
import type { api } from "@/lib/convex-api";

/**
 * Template applies move assigned crew with their sections and email nobody.
 * Staff see whose times change first; the apply is sent that list and refuses
 * to change anything else.
 */
export type CrewTimeChange = FunctionReturnType<typeof api.eventCrewTimes.forReset>[number];

/**
 * Asks staff to go ahead. `stale`: they were already asked, and the schedule
 * changed before the apply ran, so `changes` is a new list (possibly empty).
 */
export type ConfirmCrewTimes = (changes: CrewTimeChange[], stale: boolean) => Promise<boolean>;

/** The changes a refused apply would have made, or null for any other error. */
function refusedChanges(error: unknown): CrewTimeChange[] | null {
  const data = (error as { data?: unknown } | null)?.data as
    | { code?: unknown; crewTimeChanges?: CrewTimeChange[] }
    | undefined;
  return data?.code === "CREW_TIMES_NOT_SHOWN" ? (data.crewTimeChanges ?? []) : null;
}

/**
 * Run a template apply, asking first when it changes the times of someone's
 * shift. With `alwaysAsk`, ask either way: the action has its own confirm.
 * Returns null when staff call it off.
 */
export async function applyWithCrewTimes<R extends object>(args: {
  preview: () => Promise<CrewTimeChange[]>;
  confirm: ConfirmCrewTimes;
  apply: (crewTimesShown: CrewTimeChange[]) => Promise<R>;
  alwaysAsk?: boolean;
}): Promise<R | null> {
  let changes = await args.preview();
  let asked = false;
  for (;;) {
    if (args.alwaysAsk || asked || changes.length > 0) {
      if (!(await args.confirm(changes, asked))) return null;
      asked = true;
    }
    try {
      return await args.apply(changes);
    } catch (error) {
      const current = refusedChanges(error);
      if (!current) throw error;
      changes = current;
    }
  }
}

/** "3:00 PM", or with its date when it isn't on the event's day. */
function timeOnDay(ms: number, dayStartAt: number) {
  const onDay = pacificDateKey(ms) === pacificDateKey(dayStartAt);
  return formatDateTime(ms, onDay ? "timeOnly" : "short");
}

/** "start 4:00 PM → 3:00 PM, end 6:00 PM → 5:00 PM": only the times that move. */
function movedTimes({ from, to, dayStartAt }: CrewTimeChange) {
  const moved = (label: string, before?: number, after?: number) =>
    before === undefined || after === undefined || before === after
      ? []
      : [`${label} ${timeOnDay(before, dayStartAt)} → ${timeOnDay(after, dayStartAt)}`];
  return [
    ...moved("call", from.callTime, to.callTime),
    ...moved("start", from.startsAt, to.startsAt),
    ...moved("end", from.endsAt, to.endsAt),
  ].join(", ");
}

const formatDay = (ms: number) =>
  dateTimeFormat("en-US", {
    timeZone: PORTAL_TIMEZONE,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(ms);

const MAX_PEOPLE = 5;
const MAX_SHIFTS_PER_PERSON = 3;

/**
 * The changes as staff read them: per person, one line per shift, by event day.
 * People come in the order their first shift does. Long lists are cut, and
 * `morePeople` / `moreShifts` say by how much.
 */
export function summarizeCrewTimeChanges(changes: readonly CrewTimeChange[]) {
  const inOrder = [...changes].sort(
    (a, b) =>
      a.dayStartAt - b.dayStartAt ||
      a.from.startsAt - b.from.startsAt ||
      a.name.localeCompare(b.name),
  );
  const byPerson = new Map<string, { key: string; name: string; shifts: CrewTimeChange[] }>();
  for (const change of inOrder) {
    const person = byPerson.get(change.personKey);
    if (person) person.shifts.push(change);
    else {
      byPerson.set(change.personKey, {
        key: change.personKey,
        name: change.name,
        shifts: [change],
      });
    }
  }
  const people = [...byPerson.values()].map(({ key, name, shifts }) => ({
    key,
    name,
    shifts: shifts.slice(0, MAX_SHIFTS_PER_PERSON).map((change) => ({
      key: change.shiftId,
      day: formatDay(change.dayStartAt),
      section: change.section,
      times: movedTimes(change),
    })),
    moreShifts: Math.max(0, shifts.length - MAX_SHIFTS_PER_PERSON),
  }));
  return {
    peopleCount: people.length,
    people: people.slice(0, MAX_PEOPLE),
    morePeople: Math.max(0, people.length - MAX_PEOPLE),
  };
}
