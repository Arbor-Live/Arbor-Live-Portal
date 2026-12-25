import { describe, expect, it } from "vitest";
import { matchReplacedSections } from "./replacedSections";
import type { ScheduleBlockType } from "./scheduleBlockTypes";

const HOUR = 3_600_000;
const section = (blockType: ScheduleBlockType, label: string, from: number, to: number) => ({
  blockType,
  label,
  startsAt: from * HOUR,
  endsAt: to * HOUR,
});
const setup = section("setup", "Setup", 2, 4);
const doors = section("doors", "Doors", 4, 4.5);
const show = section("show", "Show", 5, 8);
const strike = section("strike", "Strike", 8, 9);

describe("matchReplacedSections", () => {
  it("pairs every section with itself when the template is applied again", () => {
    const day = [setup, doors, show, strike];
    expect(matchReplacedSections(day, day)).toEqual([0, 1, 2, 3]);
  });

  it("keeps a named section's crew on it when a section is added in front", () => {
    const next = [section("setup", "Load in", 0, 2), setup, show, strike];
    expect(matchReplacedSections([setup, show, strike], next)).toEqual([1, 2, 3]);
  });

  it("follows a section that moved by its name", () => {
    const next = [section("setup", "Setup", 1, 4), show];
    expect(matchReplacedSections([setup, show], next)).toEqual([0, 1]);
  });

  it("follows a renamed section by its times", () => {
    const next = [section("setup", "Load in", 0, 2), section("setup", "Stage build", 2, 4)];
    expect(matchReplacedSections([setup], next)).toEqual([1]);
  });

  it("keeps same-named sections on their own times when one is added or removed", () => {
    const morning = section("setup", "Setup", 10, 12);
    const afternoon = section("setup", "Setup", 14, 16);
    const early = section("setup", "Setup", 7, 9);
    expect(matchReplacedSections([morning, afternoon], [early, morning, afternoon])).toEqual([1, 2]);
    expect(matchReplacedSections([morning, afternoon], [afternoon])).toEqual([undefined, 0]);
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
    expect(matchReplacedSections(previous, next)).toEqual([1, 2, 3]);
  });

  it("falls back to the next unclaimed section of the same type", () => {
    const catering = section("custom", "Catering", 0, 1);
    const previous = [catering, section("custom", "Meet and greet", 2, 3)];
    const next = [section("custom", "Afterparty", 5, 6), catering];
    expect(matchReplacedSections(previous, next)).toEqual([1, 0]);
  });

  it("leaves a section with no counterpart unmatched, and never crosses types", () => {
    expect(matchReplacedSections([setup, show, strike], [setup, doors, show])).toEqual([
      0,
      2,
      undefined,
    ]);
  });
});
