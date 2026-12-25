import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import {
  applyWithCrewTimes,
  summarizeCrewTimeChanges,
  type CrewTimeChange,
} from "@/lib/crew-time-changes";
import { pacificDateTimeInputToMs } from "@/lib/format";

const at = (input: string) => pacificDateTimeInputToMs(input)!;

function change(overrides: Partial<CrewTimeChange> = {}): CrewTimeChange {
  return {
    shiftId: `shift-${Math.random()}` as CrewTimeChange["shiftId"],
    personKey: "sam",
    name: "Sam Lee",
    section: "Load-in",
    dayStartAt: at("2027-01-08T19:00"),
    from: { startsAt: at("2027-01-08T16:00"), endsAt: at("2027-01-08T18:00") },
    to: { startsAt: at("2027-01-08T15:00"), endsAt: at("2027-01-08T18:00") },
    ...overrides,
  };
}

const lines = (changes: CrewTimeChange[]) =>
  summarizeCrewTimeChanges(changes).people.map((person) => [
    person.name,
    ...person.shifts.map((shift) => `${shift.section}, ${shift.day}: ${shift.times}`),
  ]);

describe("summarizeCrewTimeChanges", () => {
  it("shows only the times that move", () => {
    expect(lines([change()])).toEqual([
      ["Sam Lee", "Load-in, Fri, Jan 8: start 4:00 PM → 3:00 PM"],
    ]);
  });

  it("shows a moved call time and end time", () => {
    const moved = change({
      from: {
        startsAt: at("2027-01-08T16:00"),
        endsAt: at("2027-01-08T18:00"),
        callTime: at("2027-01-08T15:30"),
      },
      to: {
        startsAt: at("2027-01-08T15:00"),
        endsAt: at("2027-01-08T17:00"),
        callTime: at("2027-01-08T14:30"),
      },
    });
    expect(lines([moved])[0]![1]).toBe(
      "Load-in, Fri, Jan 8: call 3:30 PM → 2:30 PM, start 4:00 PM → 3:00 PM, end 6:00 PM → 5:00 PM",
    );
  });

  it("dates a time on the other side of midnight", () => {
    const strike = change({
      section: "Strike",
      from: { startsAt: at("2027-01-08T22:00"), endsAt: at("2027-01-08T23:30") },
      to: { startsAt: at("2027-01-08T22:00"), endsAt: at("2027-01-09T00:30") },
    });
    expect(lines([strike])[0]![1]).toBe(
      "Strike, Fri, Jan 8: end 11:30 PM → Sat, Jan 9, 12:30 AM",
    );
  });

  it("groups by person and keeps every phase on its own line, by event day", () => {
    const nextWeek = change({ dayStartAt: at("2027-01-15T19:00"), section: "Next week" });
    const maya = change({ personKey: "maya", name: "Maya Cruz" });
    const samShow = change({
      section: "Show",
      from: { startsAt: at("2027-01-08T19:00"), endsAt: at("2027-01-08T22:00") },
      to: { startsAt: at("2027-01-08T18:00"), endsAt: at("2027-01-08T22:00") },
    });

    const { people, peopleCount } = summarizeCrewTimeChanges([nextWeek, samShow, change(), maya]);

    expect(people.map((person) => [person.name, person.shifts.map((shift) => shift.section)])).toEqual([
      ["Maya Cruz", ["Load-in"]],
      ["Sam Lee", ["Load-in", "Show", "Next week"]],
    ]);
    expect(peopleCount).toBe(2);
  });

  it("cuts long lists and says how much is left", () => {
    const crew = Array.from({ length: 11 }, (_, index) =>
      change({ personKey: `p${index}`, name: `Person ${index}` }),
    );
    const repeats = Array.from({ length: 6 }, () => change({ personKey: "p0", name: "Person 0" }));

    const summary = summarizeCrewTimeChanges([...crew, ...repeats]);

    expect(summary.peopleCount).toBe(11);
    expect(summary.people).toHaveLength(5);
    expect(summary.morePeople).toBe(6);
    expect(summary.people[0]).toMatchObject({ name: "Person 0", moreShifts: 4 });
    expect(summary.people[0]!.shifts).toHaveLength(3);
  });
});

describe("applyWithCrewTimes", () => {
  const refusal = (crewTimeChanges: CrewTimeChange[]) =>
    new ConvexError({ code: "CREW_TIMES_NOT_SHOWN", message: "Reload.", crewTimeChanges });

  it("applies straight away when nobody's times change", async () => {
    const confirm = vi.fn();
    const apply = vi.fn(async () => ({ ok: true }));

    expect(await applyWithCrewTimes({ preview: async () => [], confirm, apply })).toEqual({ ok: true });

    expect(confirm).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith([]);
  });

  it("does not apply when staff call it off", async () => {
    const apply = vi.fn(async () => ({ ok: true }));

    const result = await applyWithCrewTimes({
      preview: async () => [change()],
      confirm: async () => false,
      apply,
    });

    expect(result).toBeNull();
    expect(apply).not.toHaveBeenCalled();
  });

  it("asks again with the current list when the schedule changed under the question", async () => {
    const first = [change()];
    const current = [change(), change({ personKey: "maya", name: "Maya Cruz" })];
    const confirm = vi.fn(async () => true);
    const apply = vi
      .fn<(shown: CrewTimeChange[]) => Promise<{ ok: boolean }>>()
      .mockRejectedValueOnce(refusal(current))
      .mockResolvedValueOnce({ ok: true });

    await applyWithCrewTimes({ preview: async () => first, confirm, apply });

    expect(confirm.mock.calls).toEqual([
      [first, false],
      [current, true],
    ]);
    expect(apply.mock.calls).toEqual([[first], [current]]);
  });

  it("asks again even when the current list is empty", async () => {
    const confirm = vi.fn(async (_changes: CrewTimeChange[], stale: boolean) => !stale);
    const apply = vi.fn().mockRejectedValue(refusal([]));

    expect(
      await applyWithCrewTimes({ preview: async () => [change()], confirm, apply }),
    ).toBeNull();

    expect(confirm).toHaveBeenLastCalledWith([], true);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("passes any other error on", async () => {
    const failure = new Error("offline");

    await expect(
      applyWithCrewTimes({
        preview: async () => [],
        confirm: async () => true,
        apply: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });
});
