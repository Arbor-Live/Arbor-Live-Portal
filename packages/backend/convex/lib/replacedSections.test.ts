import { describe, expect, it } from "vitest";
import { matchReplacedSections } from "./replacedSections";
import type { ScheduleBlockType } from "./scheduleBlockTypes";

const section = (blockType: ScheduleBlockType, label: string) => ({ blockType, label });
const setup = section("setup", "Setup");
const doors = section("doors", "Doors");
const show = section("show", "Show");
const strike = section("strike", "Strike");

describe("matchReplacedSections", () => {
  it("pairs every section with itself when the template is applied again", () => {
    const day = [setup, doors, show, strike];
    expect(matchReplacedSections(day, day)).toEqual([0, 1, 2, 3]);
  });

  it("keeps a named section's crew on it when a section is added in front", () => {
    const next = [section("setup", "Load in"), setup, show, strike];
    expect(matchReplacedSections([setup, show, strike], next)).toEqual([1, 2, 3]);
  });

  it("follows a renamed section by its place in the order", () => {
    const previous = [section("setup", "Early setup"), setup, show];
    const next = [section("setup", "Early setup"), section("setup", "Stage build"), show];
    expect(matchReplacedSections(previous, next)).toEqual([0, 1, 2]);
  });

  it("falls back to the next section of the same type", () => {
    const previous = [section("custom", "Catering"), show, section("custom", "Meet and greet")];
    const next = [show, section("custom", "Afterparty")];
    expect(matchReplacedSections(previous, next)).toEqual([1, 0, undefined]);
  });

  it("pairs sections that share a name in order", () => {
    const previous = [setup, setup, show];
    const next = [setup, show, setup];
    expect(matchReplacedSections(previous, next)).toEqual([0, 2, 1]);
  });

  it("leaves a section with no counterpart unmatched, and never crosses types", () => {
    expect(matchReplacedSections([setup, show, strike], [setup, doors, show])).toEqual([
      0,
      2,
      undefined,
    ]);
  });
});
