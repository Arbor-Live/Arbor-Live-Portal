import { describe, expect, it } from "vitest";
import type { Id } from "../_generated/dataModel";
import { remapShiftTemplates } from "./crewTemplateSections";
import {
  blockIdsByTemplateIndex,
  type EventSeriesBlockTemplate,
} from "./eventSeriesGeneration";
import type { ScheduleBlockType } from "./scheduleBlockTypes";

const HOUR = 3_600_000;
const block = (
  blockType: ScheduleBlockType,
  label: string,
  from: number,
  to: number,
): EventSeriesBlockTemplate => ({
  blockType,
  label,
  dayIndex: 0,
  offsetMs: from * HOUR,
  durationMs: (to - from) * HOUR,
});
const slot = (role: string, blockTemplateIndex: number, from: number, to: number) => ({
  role,
  blockTemplateIndex,
  offsetMs: from * HOUR,
  durationMs: (to - from) * HOUR,
});
const setup = block("setup", "Setup", -2, 0);
const show = block("show", "Show", 0, 3);
const strike = block("strike", "Strike", 3, 4);

describe("remapShiftTemplates", () => {
  const crew = [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3), slot("Strike crew", 2, 3, 4)];

  it("keeps each slot on its section when a section is added in front", () => {
    const next = [block("setup", "Load in", -4, -2), setup, show, strike];
    expect(remapShiftTemplates([setup, show, strike], next, crew)).toEqual({
      shiftTemplates: [
        slot("Setup crew", 1, -2, 0),
        slot("Show crew", 2, 0, 3),
        slot("Strike crew", 3, 3, 4),
      ],
      removedCount: 0,
    });
  });

  it("goes by offset order, whatever order the templates are stored in", () => {
    const next = [strike, show, setup, block("setup", "Load in", -4, -2)];
    const remapped = remapShiftTemplates([show, strike, setup], next, crew);
    expect(remapped.shiftTemplates?.map((row) => row.blockTemplateIndex)).toEqual([1, 2, 3]);
  });

  it("takes a removed section's slots off the template and counts them", () => {
    expect(remapShiftTemplates([setup, show, strike], [setup, show], crew)).toEqual({
      shiftTemplates: [slot("Setup crew", 0, -2, 0), slot("Show crew", 1, 0, 3)],
      removedCount: 1,
    });
  });

  it("moves a slot's times with its section, and leaves custom times alone", () => {
    const early = slot("Early hand", 0, -2.5, 0);
    const remapped = remapShiftTemplates(
      [setup, show],
      [block("setup", "Setup", -3, 0), show],
      [slot("Setup crew", 0, -2, 0), early],
    );
    expect(remapped.shiftTemplates).toEqual([slot("Setup crew", 0, -3, 0), early]);
  });

  it("leaves the crew template alone when there were no sections before", () => {
    expect(remapShiftTemplates(undefined, [setup], crew)).toEqual({
      shiftTemplates: crew,
      removedCount: 0,
    });
  });
});

describe("blockIdsByTemplateIndex", () => {
  const id = (value: string) => value as Id<"eventScheduleBlocks">;
  const dayBlock = (value: string, template: EventSeriesBlockTemplate, start = 0) => ({
    _id: id(value),
    blockType: template.blockType,
    label: template.label,
    startsAt: start + template.offsetMs,
    endsAt: start + template.offsetMs + template.durationMs,
  });

  it("tells apart two sections that start together", () => {
    const foh = block("custom", "FOH", -2, 0);
    const stage = block("custom", "Stage", -2, 2);
    const byIndex = blockIdsByTemplateIndex(
      [dayBlock("stage", stage), dayBlock("foh", foh)],
      [foh, stage],
      0,
    );
    expect([byIndex.get(0), byIndex.get(1)]).toEqual([id("foh"), id("stage")]);
  });

  it("gives a template no block when the day has none of its type", () => {
    const byIndex = blockIdsByTemplateIndex([dayBlock("show", show)], [setup, show], 0);
    expect([byIndex.get(0), byIndex.get(1)]).toEqual([undefined, id("show")]);
  });
});
