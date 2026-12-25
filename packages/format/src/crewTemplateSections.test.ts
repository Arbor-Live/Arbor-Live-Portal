import { describe, expect, it } from "vitest";
import {
  matchSections,
  remapCrewSlots,
  repairCrewSlotSections,
  sameSectionTemplates,
} from "./crewTemplateSections";

const HOUR = 3_600_000;
const section = (blockType: string, label: string, from: number, to: number) => ({
  blockType,
  label,
  startsAt: from * HOUR,
  endsAt: to * HOUR,
});

describe("matchSections", () => {
  const setup = section("setup", "Setup", 2, 4);
  const doors = section("doors", "Doors", 4, 4.5);
  const show = section("show", "Show", 5, 8);
  const strike = section("strike", "Strike", 8, 9);

  it("pairs every section with itself when the template is applied again", () => {
    const day = [setup, doors, show, strike];
    expect(matchSections(day, day)).toEqual([0, 1, 2, 3]);
  });

  it("keeps a named section's crew on it when a section is added in front", () => {
    const next = [section("setup", "Load in", 0, 2), setup, show, strike];
    expect(matchSections([setup, show, strike], next)).toEqual([1, 2, 3]);
  });

  it("follows a section that moved by its name", () => {
    const next = [section("setup", "Setup", 1, 4), show];
    expect(matchSections([setup, show], next)).toEqual([0, 1]);
  });

  it("follows a renamed section by its times", () => {
    const next = [section("setup", "Load in", 0, 2), section("setup", "Stage build", 2, 4)];
    expect(matchSections([setup], next)).toEqual([1]);
  });

  it("keeps same-named sections on their own times when one is added or removed", () => {
    const morning = section("setup", "Setup", 10, 12);
    const afternoon = section("setup", "Setup", 14, 16);
    const early = section("setup", "Setup", 7, 9);
    expect(matchSections([morning, afternoon], [early, morning, afternoon])).toEqual([1, 2]);
    expect(matchSections([morning, afternoon], [afternoon])).toEqual([undefined, 0]);
  });

  it("follows renamed and moved sections by their place among their own type", () => {
    const previous = [
      section("custom", "Breakfast", 0, 1),
      section("custom", "Lunch", 4, 5),
      section("show", "Show", 6, 9),
    ];
    const next = [
      section("setup", "Setup", 0, 1),
      section("custom", "Morning", 1, 2),
      section("custom", "Afternoon", 5, 6),
      section("show", "Show", 6, 9),
    ];
    expect(matchSections(previous, next)).toEqual([1, 2, 3]);
  });

  it("falls back to the next unclaimed section of the same type", () => {
    const catering = section("custom", "Catering", 0, 1);
    const previous = [catering, section("custom", "Meet and greet", 2, 3)];
    const next = [section("custom", "Afterparty", 5, 6), catering];
    expect(matchSections(previous, next)).toEqual([1, 0]);
  });

  it("leaves a section with no counterpart unmatched, and never crosses types", () => {
    expect(matchSections([setup, show, strike], [setup, doors, show])).toEqual([
      0,
      2,
      undefined,
    ]);
  });

  it("pairs only by name or times when asked not to guess", () => {
    const previous = [section("custom", "Catering", 0, 1), setup];
    const next = [section("custom", "Meet and greet", 2, 3), section("setup", "Setup", 1, 4)];
    expect(matchSections(previous, next)).toEqual([0, 1]);
    expect(matchSections(previous, next, { exactOnly: true })).toEqual([undefined, 1]);
  });
});

const block = (blockType: string, label: string, from: number, to: number) => ({
  blockType,
  label,
  offsetMs: from * HOUR,
  durationMs: (to - from) * HOUR,
});
const slot = (role: string, blockTemplateIndex: number, from: number, to: number) => ({
  role,
  blockTemplateIndex,
  offsetMs: from * HOUR,
  durationMs: (to - from) * HOUR,
});
const loadIn = block("setup", "Load in", -4, -2);
const setup = block("setup", "Setup", -2, 0);
const show = block("show", "Show", 0, 3);
const strike = block("strike", "Strike", 3, 4);

describe("repairCrewSlotSections", () => {
  it("puts a slot back on the section whose times it has", () => {
    const stale = [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3)];
    expect(repairCrewSlotSections([loadIn, setup, show], stale)).toEqual([
      slot("Setup crew", 1, -2, 0),
      slot("Show crew", 2, 0, 3),
    ]);
  });

  it("puts a slot whose number points at no section onto the section whose times it has", () => {
    expect(repairCrewSlotSections([setup, show], [slot("Show crew", 5, 0, 3)])).toEqual([
      slot("Show crew", 1, 0, 3),
    ]);
  });

  it("leaves a slot alone when it is on its section, or no single section has its times", () => {
    const twin = block("custom", "Stage", -2, 0);
    const slots = [
      slot("Setup crew", 0, -2, 0),
      slot("Early hand", 2, -2.5, 0),
      slot("Strike crew", 7, 3, 4),
    ];
    expect(repairCrewSlotSections([setup, twin, show], slots)).toEqual(slots);
    expect(repairCrewSlotSections([setup, twin, show], [slot("Crew", 2, -2, 0)])).toEqual([
      slot("Crew", 2, -2, 0),
    ]);
  });
});

describe("remapCrewSlots", () => {
  const crew = [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3), slot("Strike crew", 2, 3, 4)];

  it("keeps each slot on its section when a section is added in front", () => {
    expect(remapCrewSlots([setup, show, strike], [loadIn, setup, show, strike], crew)).toEqual({
      slots: [
        slot("Setup crew", 1, -2, 0),
        slot("Show crew", 2, 0, 3),
        slot("Strike crew", 3, 3, 4),
      ],
      removedCount: 0,
    });
  });

  it("goes by offset order, whatever order the templates are stored in", () => {
    const remapped = remapCrewSlots([show, strike, setup], [strike, show, setup, loadIn], crew);
    expect(remapped.slots.map((row) => row.blockTemplateIndex)).toEqual([1, 2, 3]);
  });

  it("takes a removed section's slots out and counts them", () => {
    expect(remapCrewSlots([setup, show, strike], [setup, show], crew)).toEqual({
      slots: [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3)],
      removedCount: 1,
    });
  });

  it("moves a slot's times with its section, and leaves custom times alone", () => {
    const early = slot("Early hand", 0, -2.5, 0);
    const remapped = remapCrewSlots(
      [setup, show],
      [block("setup", "Setup", -3, 0), show],
      [slot("Setup crew", 0, -2, 0), early],
    );
    expect(remapped.slots).toEqual([slot("Setup crew", 0, -3, 0), early]);
  });

  it("repairs stale numbers before moving a section, so the slot follows the right one", () => {
    const stale = [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3)];
    const movedShow = block("show", "Show", 1, 4);
    expect(remapCrewSlots([loadIn, setup, show], [loadIn, setup, movedShow], stale)).toEqual({
      slots: [slot("Setup crew", 1, -2, 0), slot("Show crew", 2, 1, 4)],
      removedCount: 0,
    });
  });

  it("keeps a slot whose number points at no section, and does not count it as removed", () => {
    const orphan = slot("Strike crew", 2, 3, 4);
    expect(remapCrewSlots([setup, show], [setup, show], [slot("Setup crew", 0, -2, 0), orphan])).toEqual({
      slots: [slot("Setup crew", 0, -2, 0), orphan],
      removedCount: 0,
    });
  });
});

describe("sameSectionTemplates", () => {
  it("compares sections whatever order they are stored in", () => {
    expect(sameSectionTemplates([setup, show], [show, setup])).toBe(true);
    expect(sameSectionTemplates([setup, show], [loadIn, setup, show])).toBe(false);
  });
});
