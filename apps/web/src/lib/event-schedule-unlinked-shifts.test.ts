import { describe, expect, it } from "vitest";
import { dropDeletedEmptySlots, emptySlotCleanupMessage } from "./event-schedule-draft";
import { groupSetupScopeLabels, setupApplyOutcome } from "./event-series";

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

describe("emptySlotCleanupMessage", () => {
  it("says what was deleted and what was kept", () => {
    expect(emptySlotCleanupMessage({ deletedShiftIds: ["a"], keptAssignedCount: 0 })).toBe(
      "Deleted 1 empty slot.",
    );
    expect(emptySlotCleanupMessage({ deletedShiftIds: ["a", "b"], keptAssignedCount: 1 })).toBe(
      "Deleted 2 empty slots. Kept 1 unlinked shift with someone assigned.",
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
      "Assigned crew stayed on their sections.",
    );
    expect(setupApplyOutcome("recurring", { updatedCount: 2, unplacedCrewCount: 1 })).toBe(
      "1 assigned shift had no matching section. It is kept as unlinked on the crew board.",
    );
    expect(setupApplyOutcome("multi_day", { updatedCount: 0, unplacedCrewCount: 0 })).toBe(
      "No days were changed. Past, detached and cancelled days are left alone.",
    );
  });
});
