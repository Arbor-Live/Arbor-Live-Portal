// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { syncEventCrewCostUsd } from "./lib/crewCost";
import type { CrewTimeChange } from "./lib/crewTimeChanges";
import type { EventSeriesBlockTemplate } from "./lib/eventSeriesGeneration";
import type { ScheduleBlockType } from "./lib/scheduleBlockTypes";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
} from "./test/setup.helpers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FIRST_DAY = Math.floor(Date.now() / HOUR) * HOUR + 5 * DAY;

type SectionSeed = { blockType: ScheduleBlockType; label: string; from: number; to: number };
type ShiftSeed = {
  on?: string;
  callAt?: number;
  role?: string;
  userId?: string;
  crewApplicationId?: Id<"crewApplications">;
  from?: number;
  to?: number;
  timesOverridden?: boolean;
  danglingSection?: boolean;
};

const SETUP: SectionSeed = { blockType: "setup", label: "Setup", from: -2, to: 0 };
const SHOW: SectionSeed = { blockType: "show", label: "Show", from: 0, to: 3 };
const STRIKE: SectionSeed = { blockType: "strike", label: "Strike", from: 3, to: 4 };

function template(section: SectionSeed): EventSeriesBlockTemplate {
  return {
    blockType: section.blockType,
    label: section.label,
    dayIndex: 0,
    offsetMs: section.from * HOUR,
    durationMs: (section.to - section.from) * HOUR,
  };
}

async function staffMember(t: Test) {
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const user = await createUser(t);
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  await setVerticals(t, user._id, ["Operations"]);
  return asUser(t, user);
}

type Staff = Awaited<ReturnType<typeof staffMember>>;
type TemplateTarget = {
  id: Id<"eventSeries">;
  scope: "this" | "future" | "all";
  fromOccurrenceIndex: number;
};
type RunOfShowApply = TemplateTarget & { blockTemplates?: EventSeriesBlockTemplate[] };
type CrewApply = TemplateTarget & {
  shiftTemplates?: SlotTemplate[];
  madeAgainstBlockTemplates?: EventSeriesBlockTemplate[];
};
type SlotTemplate = { role: string; blockTemplateIndex: number; offsetMs: number; durationMs: number };

function previewApply(
  staff: Staff,
  { id, scope, fromOccurrenceIndex, blockTemplates }: RunOfShowApply,
) {
  return staff.query(api.eventCrewTimes.forTemplateApply, {
    id,
    scope,
    fromOccurrenceIndex,
    blockTemplates,
    now: Date.now(),
  });
}

/**
 * Apply as the page does: preview, then apply with what the preview showed. The
 * apply refuses any other crew time change, so every test that goes through
 * these also proves its preview right.
 */
async function applyRunOfShow(staff: Staff, args: RunOfShowApply) {
  const crewTimesShown = await previewApply(staff, args);
  return await staff.mutation(api.eventSeries.regenerateFutureBlocks, { ...args, crewTimesShown });
}

async function applyCrew(staff: Staff, args: CrewApply) {
  const { id, scope, fromOccurrenceIndex } = args;
  const crewTimesShown = await previewApply(staff, { id, scope, fromOccurrenceIndex });
  return await staff.mutation(api.eventSeries.regenerateFutureShifts, { ...args, crewTimesShown });
}

async function seedGroup(
  t: Test,
  options: {
    kind?: "recurring" | "multi_day";
    blockTemplates?: EventSeriesBlockTemplate[];
    shiftTemplates?: SlotTemplate[];
  } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("eventSeries", {
      kind: options.kind ?? "recurring",
      title: "Friday nights",
      status: "active",
      anchorStartAt: FIRST_DAY,
      anchorEndAt: FIRST_DAY + 3 * HOUR,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      blockTemplates: options.blockTemplates,
      shiftTemplates: options.shiftTemplates,
      createdAt: now,
      updatedAt: now,
    });
  });
}

async function seedDay(
  t: Test,
  args: {
    groupId: Id<"eventSeries">;
    index: number;
    startAt?: number;
    sections: SectionSeed[];
    shifts: ShiftSeed[];
  },
) {
  const startAt = args.startAt ?? FIRST_DAY + args.index * DAY;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const eventId = await ctx.db.insert("events", {
      title: `Night ${args.index + 1}`,
      status: "tentative",
      visibility: "internal",
      seriesId: args.groupId,
      occurrenceIndex: args.index,
      seriesDetached: false,
      startAt,
      endAt: startAt + 3 * HOUR,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Crewed Event",
      createdAt: now,
      updatedAt: now,
    });
    const sectionByLabel = new Map<string, { id: Id<"eventScheduleBlocks">; seed: SectionSeed }>();
    for (const seed of args.sections) {
      const id = await ctx.db.insert("eventScheduleBlocks", {
        eventId,
        blockType: seed.blockType,
        label: seed.label,
        dayIndex: 0,
        startsAt: startAt + seed.from * HOUR,
        endsAt: startAt + seed.to * HOUR,
        createdAt: now,
        updatedAt: now,
      });
      sectionByLabel.set(seed.label, { id, seed });
    }
    for (const shift of args.shifts) {
      const section = shift.on ? sectionByLabel.get(shift.on) : undefined;
      const from = shift.from ?? section?.seed.from ?? 0;
      const to = shift.to ?? section?.seed.to ?? 1;
      let scheduleBlockId = section?.id;
      if (shift.danglingSection) {
        scheduleBlockId = await ctx.db.insert("eventScheduleBlocks", {
          eventId,
          blockType: "setup",
          label: "Deleted section",
          dayIndex: 0,
          startsAt: startAt,
          endsAt: startAt + HOUR,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.delete(scheduleBlockId);
      }
      await ctx.db.insert("eventCrewShifts", {
        eventId,
        scheduleBlockId,
        role: shift.role ?? "Crew",
        userId: shift.userId,
        personName: shift.userId ?? (shift.crewApplicationId ? "Trainee" : undefined),
        crewApplicationId: shift.crewApplicationId,
        callTime: shift.callAt === undefined ? undefined : startAt + shift.callAt * HOUR,
        startsAt: startAt + from * HOUR,
        endsAt: startAt + to * HOUR,
        hours: to - from,
        timesOverridden: shift.timesOverridden,
        postedToExpense: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { eventId, startAt };
  });
}

async function seedTrainee(t: Test) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("crewApplications", {
      status: "trainee",
      name: "Trey Trainee",
      email: "trey@arbor.test",
      phone: "6505550100",
      heardAboutUs: "friend",
      vertical: "Crew",
      discipline: "Sound",
      stanfordPosition: "undergrad",
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** Shift times are hours from the day's start. */
async function crewOnDay(t: Test, day: { eventId: Id<"events">; startAt: number }) {
  return await t.run(async (ctx) => {
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", day.eventId))
      .take(100);
    const rows = [];
    for (const shift of shifts) {
      const section = shift.scheduleBlockId ? await ctx.db.get(shift.scheduleBlockId) : null;
      rows.push({
        who: shift.userId ?? (shift.crewApplicationId ? "trainee" : "open"),
        section: section?.label ?? null,
        from: (shift.startsAt - day.startAt) / HOUR,
        to: (shift.endsAt - day.startAt) / HOUR,
        hours: shift.hours,
      });
    }
    return rows.sort((a, b) => a.who.localeCompare(b.who) || a.from - b.from);
  });
}

async function sectionsOnDay(t: Test, eventId: Id<"events">) {
  return await t.run(async (ctx) =>
    (
      await ctx.db
        .query("eventScheduleBlocks")
        .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
        .take(100)
    ).map((block) => ({ id: block._id, label: block.label })),
  );
}

test("applying the Run of Show template keeps crew on their sections at the new times", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const trainee = await seedTrainee(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW, STRIKE],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya", from: -0.5, to: 3, timesOverridden: true },
      { on: "Show", crewApplicationId: trainee },
      { on: "Strike" },
    ],
  });
  const actBlockId = await t.run(async (ctx) => {
    const now = Date.now();
    const needId = await ctx.db.insert("eventArtistNeeds", {
      eventId: day.eventId,
      status: "open",
      createdAt: now,
      updatedAt: now,
    });
    return await ctx.db.insert("eventScheduleBlocks", {
      eventId: day.eventId,
      blockType: "set",
      label: "Headliner set",
      dayIndex: 0,
      startsAt: day.startAt + HOUR,
      endsAt: day.startAt + 2 * HOUR,
      needId,
      createdAt: now,
      updatedAt: now,
    });
  });

  const result = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [
      template({ blockType: "setup", label: "Load in", from: -4, to: -2 }),
      template({ ...SETUP, from: -1.5, to: 0 }),
      template(SHOW),
      template({ ...STRIKE, to: 5 }),
    ],
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Show", from: -0.5, to: 3, hours: 3.5 },
    { who: "open", section: "Strike", from: 3, to: 5, hours: 2 },
    { who: "sam", section: "Setup", from: -1.5, to: 0, hours: 1.5 },
    { who: "trainee", section: "Show", from: 0, to: 3, hours: 3 },
  ]);
  expect(result).toMatchObject({ updatedCount: 1, unplacedCrewCount: 0 });
  expect((await sectionsOnDay(t, day.eventId)).map((block) => block.id)).toContain(actBlockId);
});

test("crew whose section the template drops stay on the day, unlinked", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW, STRIKE],
    shifts: [{ on: "Show", userId: "maya" }, { on: "Strike", userId: "kay" }, { on: "Strike" }],
  });

  const result = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(SETUP), template(SHOW)],
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "kay", section: null, from: 3, to: 4, hours: 1 },
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "open", section: null, from: 3, to: 4, hours: 1 },
  ]);
  expect(result).toMatchObject({ updatedCount: 1, unplacedCrewCount: 1 });
});

test("applying the crew template keeps a staffed section at its headcount", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const movedSetup = { ...SETUP, from: -3, to: 0 };
  const groupId = await seedGroup(t, { blockTemplates: [template(movedSetup), template(SHOW)] });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", userId: "sam" }, { on: "Setup" }],
  });
  const setupSlot = { role: "Crew", blockTemplateIndex: 0, offsetMs: -3 * HOUR, durationMs: 3 * HOUR };

  const result = await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    shiftTemplates: [setupSlot, setupSlot],
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "open", section: "Setup", from: -3, to: 0, hours: 3 },
    { who: "sam", section: "Setup", from: -3, to: 0, hours: 3 },
  ]);
  expect(result).toEqual({ updatedCount: 1, unplacedCrewCount: 0 });
});

test("a crew template whose slot times are stale still counts the person on the section", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 }), template(SHOW)],
    shiftTemplates: [
      { role: "Crew", blockTemplateIndex: 0, offsetMs: -2 * HOUR, durationMs: 2 * HOUR },
    ],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", userId: "sam" }],
  });

  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "sam", section: "Setup", from: -3, to: 0, hours: 3 },
  ]);
});

const crewSlot = (blockTemplateIndex: number, section: SectionSeed) => ({
  role: "Crew",
  blockTemplateIndex,
  offsetMs: section.from * HOUR,
  durationMs: (section.to - section.from) * HOUR,
});
const LOAD_IN: SectionSeed = { blockType: "setup", label: "Load in", from: -4, to: -2 };

async function groupTemplates(t: Test, groupId: Id<"eventSeries">) {
  return await t.run(async (ctx) => {
    const group = await ctx.db.get(groupId);
    return {
      sections: group?.blockTemplates?.map((row) => row.label),
      slots: group?.shiftTemplates?.map((row) => [row.blockTemplateIndex, row.offsetMs / HOUR]),
    };
  });
}

test("adding a section in front keeps the crew template on its sections", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, SHOW)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya" },
    ],
  });

  const saved = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(LOAD_IN), template(SETUP), template(SHOW)],
  });
  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "sam", section: "Setup", from: -2, to: 0, hours: 2 },
  ]);
  expect(await groupTemplates(t, groupId)).toEqual({
    sections: ["Load in", "Setup", "Show"],
    slots: [
      [1, -2],
      [2, 0],
    ],
  });
  expect(saved.removedCrewSlotCount).toBe(0);
});

test("importing sections from a day keeps the crew template on its sections", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, SHOW)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [LOAD_IN, SETUP, SHOW],
    shifts: [],
  });

  const imported = await staff.mutation(api.eventSeries.importScheduleFromOccurrence, {
    id: groupId,
    eventId: day.eventId,
  });

  expect(await groupTemplates(t, groupId)).toEqual({
    sections: ["Load in", "Setup", "Show"],
    slots: [
      [1, -2],
      [2, 0],
    ],
  });
  expect(imported).toEqual({ templateCount: 3, removedCrewSlotCount: 0 });
});

test("removing a section takes its slots off the crew template and says so", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(SETUP), template(SHOW), template(STRIKE)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, SHOW), crewSlot(2, STRIKE), crewSlot(2, STRIKE)],
  });
  await seedDay(t, { groupId, index: 0, sections: [SETUP, SHOW, STRIKE], shifts: [] });

  const saved = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(SHOW), template(SETUP)],
  });

  expect(await groupTemplates(t, groupId)).toEqual({
    sections: ["Show", "Setup"],
    slots: [
      [0, -2],
      [1, 0],
    ],
  });
  expect(saved.removedCrewSlotCount).toBe(2);
});

test("moving a section repairs crew slots numbered before they followed their sections", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(LOAD_IN), template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, SHOW)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [LOAD_IN, SETUP, SHOW],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya" },
    ],
  });

  await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(LOAD_IN), template(SETUP), template({ ...SHOW, from: 1, to: 4 })],
  });
  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Show", from: 1, to: 4, hours: 3 },
    { who: "sam", section: "Setup", from: -2, to: 0, hours: 2 },
  ]);
  expect((await groupTemplates(t, groupId)).slots).toEqual([
    [1, -2],
    [2, 1],
  ]);
});

test("a slot numbered past the last section survives a Run of Show save", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(2, STRIKE)],
  });
  await seedDay(t, { groupId, index: 0, sections: [SETUP, SHOW], shifts: [] });

  const saved = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(SETUP), template(SHOW)],
  });

  expect((await groupTemplates(t, groupId)).slots).toEqual([
    [0, -2],
    [2, 3],
  ]);
  expect(saved.removedCrewSlotCount).toBe(0);
});

test("a crew template drafted against older sections is saved on today's sections", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(LOAD_IN), template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(1, SETUP)],
  });
  await seedDay(t, { groupId, index: 0, sections: [LOAD_IN, SETUP, SHOW], shifts: [] });
  const lateShowHand = { ...crewSlot(1, SHOW), offsetMs: 0.5 * HOUR, durationMs: 2.5 * HOUR };

  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    shiftTemplates: [crewSlot(0, SETUP), lateShowHand],
    madeAgainstBlockTemplates: [template(SETUP), template(SHOW)],
  });

  expect((await groupTemplates(t, groupId)).slots).toEqual([
    [1, -2],
    [2, 0.5],
  ]);
});

test("importing crew from a day skips shifts on sections the template does not have", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [
      template(SETUP),
      template({ blockType: "custom", label: "Meet and greet", from: 2, to: 3 }),
    ],
  });
  const catering: SectionSeed = { blockType: "custom", label: "Catering", from: 0, to: 1 };
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, catering],
    shifts: [{ on: "Setup" }, { on: "Catering" }],
  });
  const cateringOnly = await seedDay(t, {
    groupId,
    index: 1,
    sections: [catering],
    shifts: [{ on: "Catering" }],
  });

  const imported = await staff.mutation(api.eventSeries.importShiftsFromOccurrence, {
    id: groupId,
    eventId: day.eventId,
  });

  expect((await groupTemplates(t, groupId)).slots).toEqual([[0, -2]]);
  expect(imported).toEqual({ templateCount: 1, skippedCount: 1 });
  await expect(
    staff.mutation(api.eventSeries.importShiftsFromOccurrence, {
      id: groupId,
      eventId: cateringOnly.eventId,
    }),
  ).rejects.toThrow(/None of this day's 1 empty crew shifts are on a section of the template/);
});

test("a slot lands on its own section when two sections start together", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const foh: SectionSeed = { blockType: "custom", label: "FOH", from: -2, to: 0 };
  const stage: SectionSeed = { blockType: "custom", label: "Stage", from: -2, to: 2 };
  const groupId = await seedGroup(t, {
    blockTemplates: [template(foh), template(stage)],
    shiftTemplates: [crewSlot(0, foh), crewSlot(1, stage)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [foh, stage],
    shifts: [{ on: "FOH", userId: "sam" }],
  });

  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "open", section: "Stage", from: -2, to: 2, hours: 4 },
    { who: "sam", section: "FOH", from: -2, to: 0, hours: 2 },
  ]);
});

test("a crew template saved with stale section numbers adds no slots to a staffed day", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template(LOAD_IN), template(SETUP), template(SHOW)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, SHOW)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [LOAD_IN, SETUP, SHOW],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya" },
    ],
  });

  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "sam", section: "Setup", from: -2, to: 0, hours: 2 },
  ]);
});

test("a person on their section keeps their slot when another section shares its times", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const loadIn: SectionSeed = { blockType: "custom", label: "Load in", from: -2, to: 0 };
  const groupId = await seedGroup(t, {
    blockTemplates: [template(SETUP), template(loadIn)],
    shiftTemplates: [crewSlot(0, SETUP), crewSlot(1, loadIn)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, loadIn],
    shifts: [{ on: "Load in", userId: "maya" }],
  });

  await applyCrew(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Load in", from: -2, to: 0, hours: 2 },
    { who: "open", section: "Setup", from: -2, to: 0, hours: 2 },
  ]);
});

test("a call time moves with the shift when its section moves", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const trainee = await seedTrainee(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", crewApplicationId: trainee, callAt: -2.5 }],
  });

  await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -6, to: -4 }), template(SHOW)],
  });

  const callTimes = await t.run(async (ctx) =>
    (
      await ctx.db
        .query("eventCrewShifts")
        .withIndex("by_eventId", (q) => q.eq("eventId", day.eventId))
        .take(10)
    ).map((shift) => [
      (shift.startsAt - day.startAt) / HOUR,
      shift.callTime === undefined ? null : (shift.callTime - day.startAt) / HOUR,
    ]),
  );
  expect(callTimes).toEqual([[-6, -6.5]]);
});

test("an apply reports assigned crew who were already off a section", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [
      { on: "Show", userId: "maya" },
      { userId: "kay", from: 3, to: 4 },
    ],
  });

  const result = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template(SETUP), template(SHOW), template(STRIKE)],
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "kay", section: null, from: 3, to: 4, hours: 1 },
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
  ]);
  expect(result).toMatchObject({ updatedCount: 1, unplacedCrewCount: 1 });
});

test("moving a section re-prices the other event that shared the person's time", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", userId: "u1" }],
  });
  const otherEventId = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("userCompensationRates", {
      userId: "u1",
      rateMode: "custom",
      hourlyRateUsd: 20,
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: "Same afternoon",
      status: "ready",
      visibility: "internal",
      startAt: day.startAt - HOUR,
      endAt: day.startAt + HOUR,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      role: "Crew",
      userId: "u1",
      startsAt: day.startAt - HOUR,
      endsAt: day.startAt + HOUR,
      hours: 2,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });
    await syncEventCrewCostUsd(ctx, eventId, now);
    return eventId;
  });
  const otherEventCost = () => t.run(async (ctx) => (await ctx.db.get(otherEventId))?.crewCostUsd);
  expect(await otherEventCost()).toBe(20);

  await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -5, to: -3 }), template(SHOW)],
  });

  expect(await otherEventCost()).toBe(40);
});

test("applying a day's setup keeps the other days' crew on their sections", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, { kind: "multi_day" });
  const ended = await seedDay(t, {
    groupId,
    index: 0,
    startAt: Date.now() - 2 * DAY,
    sections: [SETUP, SHOW, STRIKE],
    shifts: [{ on: "Strike", userId: "kay" }],
  });
  const source = await seedDay(t, {
    groupId,
    index: 1,
    sections: [{ ...SETUP, from: -3, to: 0 }, SHOW],
    shifts: [{ on: "Setup", from: -3, to: 0 }],
  });
  const target = await seedDay(t, {
    groupId,
    index: 2,
    sections: [SETUP, SHOW, STRIKE],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya" },
      { on: "Strike", userId: "kay" },
    ],
  });
  const endedSections = await sectionsOnDay(t, ended.eventId);

  const setup = { eventId: source.eventId, scope: "all" as const };
  const crewTimesShown = await staff.query(api.eventCrewTimes.forDaySetup, {
    ...setup,
    now: Date.now(),
  });
  expect(crewTimesShown.map((change) => change.name)).toEqual(["sam"]);
  const result = await staff.mutation(api.eventSeries.applyDaySetup, { ...setup, crewTimesShown });

  expect(await crewOnDay(t, target)).toEqual([
    { who: "kay", section: null, from: 3, to: 4, hours: 1 },
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "sam", section: "Setup", from: -3, to: 0, hours: 3 },
  ]);
  expect(result).toEqual({
    updatedCount: 1,
    unplacedCrewCount: 1,
    eventIds: [target.eventId],
    scheduleApplied: true,
  });
  expect(await sectionsOnDay(t, ended.eventId)).toEqual(endedSections);
});

test("a template applied to all days leaves a day that is over alone", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const ended = await seedDay(t, {
    groupId,
    index: 0,
    startAt: Date.now() - 2 * DAY,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Show", userId: "maya" }],
  });
  const upcoming = await seedDay(t, { groupId, index: 1, sections: [SETUP, SHOW], shifts: [] });
  const endedSections = await sectionsOnDay(t, ended.eventId);
  const blockTemplates = [template(SETUP), template(SHOW), template(STRIKE)];

  const all = await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates,
  });

  expect(all.updatedCount).toBe(1);
  expect(await sectionsOnDay(t, ended.eventId)).toEqual(endedSections);
  expect((await sectionsOnDay(t, upcoming.eventId)).map((block) => block.label)).toEqual([
    "Setup",
    "Show",
    "Strike",
  ]);

  const picked = await applyRunOfShow(staff, {
    id: groupId,
    scope: "this",
    fromOccurrenceIndex: 0,
    blockTemplates,
  });

  expect(picked.updatedCount).toBe(1);
  expect((await sectionsOnDay(t, ended.eventId)).map((block) => block.label)).toEqual([
    "Setup",
    "Show",
    "Strike",
  ]);
  expect(await crewOnDay(t, ended)).toEqual([
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
  ]);
});

test("deleting unlinked shifts removes empty slots and keeps everyone assigned", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const trainee = await seedTrainee(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SHOW],
    shifts: [
      { on: "Show", userId: "maya" },
      { on: "Show" },
      { userId: "sam", from: -2, to: 0 },
      { userId: "kay", from: 3, to: 4, danglingSection: true },
      { crewApplicationId: trainee },
      { from: -2, to: 0 },
      { from: 3, to: 4, danglingSection: true },
    ],
  });

  const result = await staff.mutation(api.eventCrew.deleteUnassignedShifts, {
    eventId: day.eventId,
  });

  expect(await crewOnDay(t, day)).toEqual([
    { who: "kay", section: null, from: 3, to: 4, hours: 1 },
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "open", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "sam", section: null, from: -2, to: 0, hours: 2 },
    { who: "trainee", section: null, from: 0, to: 1, hours: 1 },
  ]);
  expect(result.deletedShiftIds).toHaveLength(2);
  expect(result.keptShifts.map((shift) => shift.userId ?? "nobody").sort()).toEqual([
    "kay",
    "maya",
    "nobody",
    "nobody",
    "sam",
  ]);
});

/** Everything an apply could write on one day of a group, as stored. */
async function storedState(t: Test, groupId: Id<"eventSeries">, eventId: Id<"events">) {
  return await t.run(async (ctx) => ({
    group: await ctx.db.get(groupId),
    event: await ctx.db.get(eventId),
    sections: await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(100),
    shifts: await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(100),
  }));
}

/** The error a refused apply throws, as the page receives it. */
async function refusalOf(apply: Promise<unknown>) {
  const error = await apply.then(
    () => null,
    (thrown: { data?: { code: string; crewTimeChanges: CrewTimeChange[] } }) => thrown,
  );
  expect(error?.data?.code).toBe("CREW_TIMES_NOT_SHOWN");
  return error!.data!.crewTimeChanges;
}

const who = (changes: CrewTimeChange[]) => changes.map((change) => change.name).sort();

test("the preview lists exactly the people whose times the apply changes", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const trainee = await seedTrainee(t);
  const groupId = await seedGroup(t);
  const days = [];
  for (const index of [0, 1]) {
    days.push(
      await seedDay(t, {
        groupId,
        index,
        sections: [SETUP, SHOW, STRIKE],
        shifts: [
          { on: "Setup", userId: "sam", callAt: -2.5 },
          { on: "Setup", crewApplicationId: trainee },
          { on: "Setup", userId: "own-times", from: -1, to: 0, timesOverridden: true },
          { on: "Setup" },
          { on: "Show", userId: "same-section" },
          { on: "Strike", userId: "section-removed" },
          { userId: "off-section", from: -2, to: 0 },
        ],
      }),
    );
  }
  const apply = {
    id: groupId,
    scope: "all" as const,
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 }), template(SHOW)],
  };
  const before = await Promise.all(days.map((day) => storedState(t, groupId, day.eventId)));

  const preview = await previewApply(staff, apply);

  expect(await Promise.all(days.map((day) => storedState(t, groupId, day.eventId)))).toEqual(before);
  await staff.mutation(api.eventSeries.regenerateFutureBlocks, {
    ...apply,
    crewTimesShown: preview,
  });
  const after = await Promise.all(days.map((day) => storedState(t, groupId, day.eventId)));
  const timesOf = (state: (typeof before)[number], shiftId: Id<"eventCrewShifts">) => {
    const { startsAt, endsAt, callTime } = state.shifts.find((shift) => shift._id === shiftId)!;
    return { startsAt, endsAt, ...(callTime === undefined ? {} : { callTime }) };
  };
  const changed = days.flatMap((_day, index) =>
    before[index]!.shifts.flatMap((shift) => {
      const from = timesOf(before[index]!, shift._id);
      const to = timesOf(after[index]!, shift._id);
      const isSame = JSON.stringify(from) === JSON.stringify(to);
      const hasSomeone = shift.userId !== undefined || shift.crewApplicationId !== undefined;
      return isSame || !hasSomeone ? [] : [{ shiftId: shift._id, name: shift.personName, from, to }];
    }),
  );
  expect(preview.map(({ shiftId, name, from, to }) => ({ shiftId, name, from, to }))).toEqual(changed);
  expect(who(preview)).toEqual(["Trainee", "Trainee", "sam", "sam"]);
  const sam = preview.find((change) => change.name === "sam")!;
  expect(sam).toMatchObject({ section: "Setup", dayStartAt: days[0]!.startAt });
  expect((sam.to.callTime! - days[0]!.startAt) / HOUR).toBe(-3.5);
});

test("an apply that would change times nobody was shown writes nothing", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, { blockTemplates: [template(SETUP), template(SHOW)] });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", userId: "sam" }],
  });
  const before = await storedState(t, groupId, day.eventId);

  const refused = await refusalOf(
    staff.mutation(api.eventSeries.regenerateFutureBlocks, {
      id: groupId,
      scope: "all",
      fromOccurrenceIndex: 0,
      blockTemplates: [template({ ...SETUP, from: -3, to: 0 }), template(SHOW)],
    }),
  );

  expect(who(refused)).toEqual(["sam"]);
  expect(await storedState(t, groupId, day.eventId)).toEqual(before);
});

test("an apply refuses a preview the schedule has moved on from, then runs with the current one", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [{ on: "Setup", userId: "sam" }, { on: "Setup" }],
  });
  const apply = {
    id: groupId,
    scope: "all" as const,
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 }), template(SHOW)],
  };
  const stale = await previewApply(staff, apply);
  expect(who(stale)).toEqual(["sam"]);
  await t.run(async (ctx) => {
    const shifts = await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", day.eventId))
      .take(10);
    const open = shifts.find((shift) => !shift.userId)!;
    await ctx.db.patch(open._id, { userId: "maya", personName: "maya" });
  });
  const before = await storedState(t, groupId, day.eventId);

  const current = await refusalOf(
    staff.mutation(api.eventSeries.regenerateFutureBlocks, { ...apply, crewTimesShown: stale }),
  );

  expect(who(current)).toEqual(["maya", "sam"]);
  expect(await storedState(t, groupId, day.eventId)).toEqual(before);
  await staff.mutation(api.eventSeries.regenerateFutureBlocks, { ...apply, crewTimesShown: current });
  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Setup", from: -3, to: 0, hours: 3 },
    { who: "sam", section: "Setup", from: -3, to: 0, hours: 3 },
  ]);
});

test("a person taken off after the preview stops the apply too", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP],
    shifts: [{ on: "Setup", userId: "sam" }],
  });
  const apply = {
    id: groupId,
    scope: "all" as const,
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 })],
  };
  const stale = await previewApply(staff, apply);
  await t.run(async (ctx) => {
    await ctx.db.patch(stale[0]!.shiftId, { userId: undefined, personName: undefined });
  });

  expect(
    await refusalOf(
      staff.mutation(api.eventSeries.regenerateFutureBlocks, { ...apply, crewTimesShown: stale }),
    ),
  ).toEqual([]);
  expect((await crewOnDay(t, day)).map((row) => row.from)).toEqual([-2]);
});

test("resetting a day to its template shows, then makes, the same crew time changes", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, {
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 }), template(SHOW)],
  });
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP, SHOW],
    shifts: [
      { on: "Setup", userId: "sam" },
      { on: "Show", userId: "maya" },
    ],
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(day.eventId, { seriesDetached: true });
  });
  const before = await storedState(t, groupId, day.eventId);

  const preview = await staff.query(api.eventCrewTimes.forReset, { eventId: day.eventId });

  expect(who(preview)).toEqual(["sam"]);
  expect(
    await refusalOf(
      staff.mutation(api.eventSeries.reattachOccurrence, { eventId: day.eventId }),
    ),
  ).toEqual(preview);
  expect(await storedState(t, groupId, day.eventId)).toEqual(before);

  await t.run(async (ctx) => ctx.db.patch(groupId, { blockTemplates: [] }));
  expect(
    await refusalOf(
      staff.mutation(api.eventSeries.reattachOccurrence, {
        eventId: day.eventId,
        crewTimesShown: preview,
      }),
    ),
  ).toEqual([]);
  await t.run(async (ctx) =>
    ctx.db.patch(groupId, { blockTemplates: before.group!.blockTemplates }),
  );

  await staff.mutation(api.eventSeries.reattachOccurrence, {
    eventId: day.eventId,
    crewTimesShown: preview,
  });
  expect(await crewOnDay(t, day)).toEqual([
    { who: "maya", section: "Show", from: 0, to: 3, hours: 3 },
    { who: "sam", section: "Setup", from: -3, to: 0, hours: 3 },
  ]);
});

test("moving someone's shift with a template emails nobody", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const sam = await createUser(t, { name: "Sam Lee" });
  const groupId = await seedGroup(t);
  const day = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SETUP],
    shifts: [{ on: "Setup", userId: sam._id }],
  });

  await applyRunOfShow(staff, {
    id: groupId,
    scope: "all",
    fromOccurrenceIndex: 0,
    blockTemplates: [template({ ...SETUP, from: -3, to: 0 })],
  });

  expect((await crewOnDay(t, day)).map((row) => row.from)).toEqual([-3]);
  expect(await t.run(async (ctx) => ctx.db.query("emailNotifications").take(10))).toEqual([]);
});

test("resetting to a series with no crew template prices the day's own crew", async () => {
  const t = makeTest();
  const staff = await staffMember(t);
  const groupId = await seedGroup(t, { blockTemplates: [template(SHOW)] });
  const staffed = await seedDay(t, {
    groupId,
    index: 0,
    sections: [SHOW],
    shifts: [{ on: "Show", userId: "sam" }],
  });
  const empty = await seedDay(t, { groupId, index: 1, sections: [SHOW], shifts: [] });
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("userCompensationRates", {
      userId: "sam",
      rateMode: "custom",
      hourlyRateUsd: 20,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(groupId, { occurrenceBudgetCrewCostUsd: 500 });
    for (const day of [staffed, empty]) {
      await ctx.db.patch(day.eventId, { seriesDetached: true, crewCostUsd: 60 });
    }
  });

  for (const day of [staffed, empty]) {
    await staff.mutation(api.eventSeries.reattachOccurrence, { eventId: day.eventId });
  }

  const costs = await t.run(async (ctx) =>
    Promise.all([staffed, empty].map(async (day) => (await ctx.db.get(day.eventId))?.crewCostUsd)),
  );
  expect(costs).toEqual([60, 500]);
});
