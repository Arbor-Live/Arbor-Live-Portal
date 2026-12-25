import { describe, expect, it } from "vitest";
import {
  dropDeletedEmptySlots,
  dropDeletedShiftsFromSnapshot,
  emptySlotCleanupMessage,
} from "./event-schedule-draft";
import { groupSetupScopeLabels, removedCrewSlotsNote, setupApplyOutcome } from "./event-series";

type DraftShift = { id?: string; userId?: string; section?: string };
const isEmptyUnlinked = (shift: DraftShift) => !shift.userId && !shift.section;

describe("dropDeletedEmptySlots", () => {
  it("removes empty unlinked slots and keeps everyone assigned", () => {
    const shifts: DraftShift[] = [
      { id: "on-show", userId: "maya", section: "show" },
      { id: "open-on-show", section: "show" },
      { id: "unlinked-sam", userId: "sam" },
      { id: "unlinked-open" },
      {},
    ];
    expect(dropDeletedEmptySlots(shifts, ["unlinked-open"], isEmptyUnlinked)).toEqual([
      { id: "on-show", userId: "maya", section: "show" },
      { id: "open-on-show", section: "show" },
      { id: "unlinked-sam", userId: "sam" },
    ]);
  });

  it("keeps a saved empty slot the server did not delete", () => {
    const shifts: DraftShift[] = [{ id: "filled-in-another-tab" }, { id: "deleted" }, {}];
    expect(dropDeletedEmptySlots(shifts, ["deleted"], isEmptyUnlinked)).toEqual([
      { id: "filled-in-another-tab" },
    ]);
  });

  it("keeps a deleted slot the draft has since filled, as a new shift", () => {
    const shifts: DraftShift[] = [
      { id: "just-assigned", userId: "kay" },
      { id: "just-moved", section: "strike" },
    ];
    expect(
      dropDeletedEmptySlots(shifts, ["just-assigned", "just-moved"], isEmptyUnlinked),
    ).toEqual([
      { id: undefined, userId: "kay" },
      { id: undefined, section: "strike" },
    ]);
  });
});

describe("dropDeletedShiftsFromSnapshot", () => {
  it("takes the deleted shifts out of the saved snapshot and keeps the rest as saved", () => {
    const saved = {
      blocks: [{ id: "show" }],
      shifts: [{ id: "kept", userId: "maya" }, { id: "deleted" }, { role: "new, never saved" }],
    };
    expect(dropDeletedShiftsFromSnapshot(JSON.stringify(saved), ["deleted"])).toBe(
      JSON.stringify({ blocks: saved.blocks, shifts: [saved.shifts[0], saved.shifts[2]] }),
    );
  });
});

describe("emptySlotCleanupMessage", () => {
  it("says what was deleted and what was kept", () => {
    expect(emptySlotCleanupMessage(1, 0)).toBe("Deleted 1 empty slot.");
    expect(emptySlotCleanupMessage(2, 1)).toBe(
      "Deleted 2 empty slots. Kept 1 unlinked shift with someone assigned.",
    );
    expect(emptySlotCleanupMessage(0, 1)).toBe(
      "No empty slots were deleted. This page may be out of date. Save or reload, then try again.",
    );
  });
});

describe("setup apply copy", () => {
  it("labels the all scope as upcoming, and leaves the other scopes alone", () => {
    expect(groupSetupScopeLabels("recurring")).toEqual({
      all: "All upcoming occurrences",
      future: "This and all future occurrences",
      this: "This occurrence only",
    });
    expect(groupSetupScopeLabels("multi_day").all).toBe("All upcoming days");
  });

  it("reports where assigned crew ended up", () => {
    expect(setupApplyOutcome("recurring", { updatedCount: 2, unplacedCrewCount: 0 })).toBe(
      "Assigned crew are on their sections.",
    );
    expect(setupApplyOutcome("recurring", { updatedCount: 2, unplacedCrewCount: 1 })).toBe(
      "1 assigned shift is not on a section. It is kept as unlinked on the crew board.",
    );
    expect(setupApplyOutcome("multi_day", { updatedCount: 0, unplacedCrewCount: 0 })).toBe(
      "No days were changed. Past, detached and cancelled days are left alone.",
    );
  });

  it("says when crew template slots went with a removed section", () => {
    expect(removedCrewSlotsNote(0)).toBe("");
    expect(removedCrewSlotsNote(2)).toBe(
      " 2 crew template slots were on a removed section and were taken off the crew template.",
    );
  });
});
