import { describe, expect, it } from "vitest";
import {
  applyEmptySlotCleanup,
  cleanedScheduleSnapshot,
  dropDeletedEmptySlots,
  emptySlotCleanupMessage,
} from "./event-schedule-draft";
import { groupSetupScopeLabels, removedCrewSlotsNote, setupApplyOutcome } from "./event-series";
import {
  carryShiftDraftsToSections,
  shiftTemplatesToDrafts,
  type SeriesShiftTemplateDraft,
} from "./event-series-shifts";
import type { SeriesBlockTemplate } from "./event-series-schedule";

type DraftShift = { id?: string; userId?: string; section?: string };
const isEmptyUnlinked = (shift: DraftShift) => !shift.userId && !shift.section;
const noSavedRow = () => undefined;

describe("dropDeletedEmptySlots", () => {
  it("removes empty unlinked slots and keeps everyone assigned", () => {
    const shifts: DraftShift[] = [
      { id: "on-show", userId: "maya", section: "show" },
      { id: "open-on-show", section: "show" },
      { id: "unlinked-sam", userId: "sam" },
      { id: "unlinked-open" },
      {},
    ];
    expect(dropDeletedEmptySlots(shifts, ["unlinked-open"], isEmptyUnlinked, noSavedRow)).toEqual([
      { id: "on-show", userId: "maya", section: "show" },
      { id: "open-on-show", section: "show" },
      { id: "unlinked-sam", userId: "sam" },
    ]);
  });

  it("takes the saved row for a slot the server kept, so the person on it is not cleared", () => {
    const shifts: DraftShift[] = [{ id: "filled-in-another-tab" }, { id: "deleted" }, {}];
    const saved: DraftShift = { id: "filled-in-another-tab", userId: "kay" };
    expect(
      dropDeletedEmptySlots(shifts, ["deleted"], isEmptyUnlinked, (id) =>
        id === saved.id ? saved : undefined,
      ),
    ).toEqual([saved]);
  });

  it("keeps a deleted slot the draft has since filled, as a new shift", () => {
    const shifts: DraftShift[] = [
      { id: "just-assigned", userId: "kay" },
      { id: "just-moved", section: "strike" },
    ];
    expect(
      dropDeletedEmptySlots(shifts, ["just-assigned", "just-moved"], isEmptyUnlinked, noSavedRow),
    ).toEqual([
      { id: undefined, userId: "kay" },
      { id: undefined, section: "strike" },
    ]);
  });
});

describe("applyEmptySlotCleanup", () => {
  const cleanup = (shifts: DraftShift[], deletedShiftIds: string[], savedRows: DraftShift[]) =>
    applyEmptySlotCleanup({
      shifts,
      deletedShiftIds,
      savedRows: new Map(savedRows.map((row) => [row.id!, row])),
      isUnlinked: (shift) => !shift.section,
      isEmpty: (shift) => !shift.userId,
    });

  it("reports what came off the board and what was kept", () => {
    const sam: DraftShift = { id: "unlinked-sam", userId: "sam" };
    const result = cleanup([sam, { id: "unlinked-open" }], ["unlinked-open"], [sam]);
    expect(result.clean([sam, { id: "unlinked-open" }])).toEqual([sam]);
    expect(result.refreshed).toEqual([]);
    expect(result.message).toBe(
      "Deleted 1 empty slot. Kept 1 unlinked shift with someone assigned.",
    );
  });

  it("refreshes a slot filled elsewhere and tells the manager to reload", () => {
    const saved: DraftShift = { id: "filled-elsewhere", userId: "kay" };
    const result = cleanup([{ id: "filled-elsewhere" }, { id: "open" }], ["open"], [saved]);
    expect(result.refreshed).toEqual([saved]);
    expect(result.message).toBe(
      "Deleted 1 empty slot. 1 slot was changed elsewhere and kept. Reload to see the latest.",
    );
  });

  it("never suggests saving when nothing was deleted", () => {
    const saved: DraftShift = { id: "still-on-show", section: "show" };
    expect(cleanup([{ id: "still-on-show" }], [], [saved]).message).toBe(
      "No empty slots were deleted. The saved schedule differs from this page. Reload to see the latest.",
    );
  });
});

describe("cleanedScheduleSnapshot", () => {
  it("drops deleted shifts and takes refreshed rows as saved", () => {
    const saved = {
      blocks: [{ id: "show" }],
      shifts: [{ id: "kept", userId: "maya" }, { id: "deleted" }, { id: "stale" }],
    };
    const refreshed = [{ id: "stale", userId: "kay" }];
    expect(cleanedScheduleSnapshot(JSON.stringify(saved), ["deleted"], refreshed)).toBe(
      JSON.stringify({ blocks: saved.blocks, shifts: [saved.shifts[0], refreshed[0]] }),
    );
  });
});

describe("emptySlotCleanupMessage", () => {
  it("says only what was deleted when nothing else happened", () => {
    expect(emptySlotCleanupMessage({ deleted: 1, keptAssigned: 0, outOfDate: 0 })).toBe(
      "Deleted 1 empty slot.",
    );
  });
});

describe("crew template drafts", () => {
  const HOUR = 3_600_000;
  const section = (
    blockType: SeriesBlockTemplate["blockType"],
    label: string,
    from: number,
    to: number,
  ): SeriesBlockTemplate => ({
    blockType,
    label,
    dayIndex: 0,
    offsetMs: from * HOUR,
    durationMs: (to - from) * HOUR,
  });
  const loadIn = section("setup", "Load in", -4, -2);
  const setup = section("setup", "Setup", -2, 0);
  const show = section("show", "Show", 0, 3);
  const draft = (clientId: string, blockTemplateIndex: number, on: SeriesBlockTemplate) =>
    ({
      clientId,
      role: on.label,
      blockTemplateIndex,
      offsetMs: on.offsetMs,
      durationMs: on.durationMs,
      estimatedHourlyRateUsd: "",
      notes: "",
    }) satisfies SeriesShiftTemplateDraft;

  it("an unsaved draft stays on its sections when a section is added in front", () => {
    const unsaved = [draft("saved-setup", 0, setup), draft("local-show", 1, show)];
    expect(carryShiftDraftsToSections(unsaved, [setup, show], [loadIn, setup, show])).toEqual([
      draft("saved-setup", 1, setup),
      draft("local-show", 2, show),
    ]);
  });

  it("an unsaved draft loses the slots of a removed section and keeps the rest", () => {
    const unsaved = [draft("saved-setup", 0, setup), draft("local-show", 1, show)];
    expect(carryShiftDraftsToSections(unsaved, [setup, show], [show])).toEqual([
      draft("local-show", 0, show),
    ]);
  });

  it("shows a slot saved with a stale section number under the section it was made for", () => {
    const stale = [{ role: "Show", blockTemplateIndex: 1, offsetMs: 0, durationMs: 3 * HOUR }];
    const [shown] = shiftTemplatesToDrafts(stale, undefined, [loadIn, setup, show]);
    expect(shown.blockTemplateIndex).toBe(2);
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
