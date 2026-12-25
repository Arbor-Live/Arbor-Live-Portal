// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
  type TestUser,
} from "./test/setup.helpers";

const HOUR = 60 * 60 * 1000;
const START = Date.UTC(2026, 11, 30, 2);

async function arborMember(t: Test, name?: string) {
  const user = await createUser(t, { name });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  return { user, arbor };
}

async function joinArbor(t: Test, user: TestUser, organizationId: string) {
  await addMembership(t, user._id, organizationId, "member", true);
  await setActiveOrg(t, user._id, organizationId);
}

async function seedEvent(
  t: Test,
  options: {
    dayOfLeadUserId?: string;
    eventManagerUserId?: string;
    status?: "ready" | "cancelled";
    withVenue?: boolean;
  } = {},
) {
  return await t.run(async (ctx) => {
    let venueId: Id<"venues"> | undefined;
    if (options.withVenue) {
      const building = await ctx.db.insert("venues", {
        name: "Bing",
        path: "Bing",
        kind: "building",
        venueType: "concert hall",
        address: "327 Lasuen St, Stanford, CA",
        googleMapsUrl: "https://maps.example/bing",
        createdAt: START,
        updatedAt: START,
      });
      venueId = await ctx.db.insert("venues", {
        name: "Studio",
        parentId: building,
        path: "Bing > Studio",
        kind: "indoor",
        venueType: "studio",
        createdAt: START,
        updatedAt: START,
      });
    }
    const eventId = await ctx.db.insert("events", {
      title: "Winter Gala",
      venueId,
      venueName: venueId ? "Bing > Studio" : undefined,
      status: options.status ?? "ready",
      visibility: "internal",
      startAt: START,
      endAt: START + 6 * HOUR,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Crewed Event",
      teamsInterested: ["Sound"],
      dayOfLeadUserId: options.dayOfLeadUserId,
      eventManagerUserId: options.eventManagerUserId,
      createdAt: START,
      updatedAt: START,
    });
    const setup = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "setup",
      label: "Setup",
      dayIndex: 0,
      startsAt: START,
      endsAt: START + 2 * HOUR,
      createdAt: START,
      updatedAt: START,
    });
    const show = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "show",
      label: "Show",
      dayIndex: 0,
      startsAt: START + 2 * HOUR,
      endsAt: START + 5 * HOUR,
      createdAt: START,
      updatedAt: START,
    });
    const soundcheck = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "soundcheck",
      label: "Soundcheck",
      dayIndex: 0,
      startsAt: START + HOUR,
      endsAt: START + 2 * HOUR,
      createdAt: START,
      updatedAt: START,
    });
    return { eventId, setup, show, soundcheck };
  });
}

async function addShift(
  t: Test,
  eventId: Id<"events">,
  shift: {
    userId?: string;
    scheduleBlockId?: Id<"eventScheduleBlocks">;
    role: string;
    startsAt: number;
    endsAt: number;
    callTime?: number;
    crewApplicationId?: Id<"crewApplications">;
    personName?: string;
  },
) {
  return await t.run(async (ctx) =>
    ctx.db.insert("eventCrewShifts", {
      eventId,
      hours: (shift.endsAt - shift.startsAt) / HOUR,
      postedToExpense: false,
      createdAt: START,
      updatedAt: START,
      ...shift,
    }),
  );
}

function myShift(t: Test, user: TestUser, eventId: Id<"events">) {
  return asUser(t, user).query(api.eventCrew.getMyShiftForEvent, { eventId });
}

test("a crew member sees their sections, call time, venue, and the crew by section", async () => {
  const t = makeTest();
  const { user: me, arbor } = await arborMember(t, "Maya Crew");
  const lead = await createUser(t, { name: "Lee Lead", email: "lee@stanford.edu" });
  await joinArbor(t, lead, arbor.organizationId);
  await t.run(async (ctx) => {
    await ctx.db.insert("userAdminProfiles", {
      userId: lead._id,
      phone: "650-555-0100",
      createdAt: START,
      updatedAt: START,
    });
  });
  const teammate = await createUser(t, { name: "Sam Sound" });
  await joinArbor(t, teammate, arbor.organizationId);
  const { eventId, setup, show } = await seedEvent(t, {
    dayOfLeadUserId: lead._id,
    withVenue: true,
  });
  await addShift(t, eventId, {
    userId: me._id,
    scheduleBlockId: show,
    role: "FOH",
    startsAt: START + 2 * HOUR,
    endsAt: START + 5 * HOUR,
    callTime: START + HOUR,
  });
  await addShift(t, eventId, {
    userId: me._id,
    scheduleBlockId: setup,
    role: "Stagehand",
    startsAt: START,
    endsAt: START + 2 * HOUR,
  });
  await addShift(t, eventId, {
    userId: teammate._id,
    scheduleBlockId: show,
    role: "Monitors",
    startsAt: START + 2 * HOUR,
    endsAt: START + 5 * HOUR,
  });

  const result = await myShift(t, me, eventId);

  expect(result?.shifts).toMatchObject([
    { section: "Setup", role: "Stagehand", startsAt: START, endsAt: START + 2 * HOUR },
    { section: "Show", role: "FOH", callTime: START + HOUR },
  ]);
  expect(result?.shifts[0]?.callTime).toBeUndefined();
  expect(result?.venue).toEqual({
    name: "Bing > Studio",
    address: "327 Lasuen St, Stanford, CA",
    googleMapsUrl: "https://maps.example/bing",
  });
  expect(result?.leads).toEqual([
    { roleLabel: "Day-of lead", name: "Lee Lead", email: "lee@stanford.edu", phone: "650-555-0100" },
  ]);
  expect(result?.crew).toEqual([
    { section: "Setup", startsAt: START, people: [{ name: "Maya Crew", role: "Stagehand", isYou: true }] },
    {
      section: "Show",
      startsAt: START + 2 * HOUR,
      people: [
        { name: "Maya Crew", role: "FOH", isYou: true },
        { name: "Sam Sound", role: "Monitors", isYou: false },
      ],
    },
  ]);
});

test("other crew appear by name and role only, never contact details or pay", async () => {
  const t = makeTest();
  const { user: me, arbor } = await arborMember(t);
  const teammate = await createUser(t, { name: "Sam Sound", email: "sam@stanford.edu" });
  await joinArbor(t, teammate, arbor.organizationId);
  const { eventId, show } = await seedEvent(t);
  for (const userId of [me._id, teammate._id]) {
    await addShift(t, eventId, {
      userId,
      scheduleBlockId: show,
      role: "FOH",
      startsAt: START,
      endsAt: START + HOUR,
    });
  }
  await t.run(async (ctx) => {
    for (const shift of await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(10)) {
      await ctx.db.patch(shift._id, {
        estimatedHourlyRateUsd: 47.25,
        notes: `private note ${shift.userId === teammate._id ? "teammate" : "viewer"}`,
      });
    }
    await ctx.db.insert("userAdminProfiles", {
      userId: teammate._id,
      phone: "650-555-0177",
      createdAt: START,
      updatedAt: START,
    });
  });

  const result = await myShift(t, me, eventId);
  const json = JSON.stringify(result);

  expect(result?.crew[0]?.people).toEqual([
    { name: expect.any(String), role: "FOH", isYou: true },
    { name: "Sam Sound", role: "FOH", isYou: false },
  ]);
  for (const hidden of ["sam@stanford.edu", "650-555-0177", "47.25", "private note"]) {
    expect(json).not.toContain(hidden);
  }
});

test("trainees and open slots are not listed as crew", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t);
  const applicationId = await t.run(async (ctx) =>
    ctx.db.insert("crewApplications", {
      status: "trainee",
      name: "Tracy Trainee",
      email: "tracy@stanford.edu",
      phone: "6505550199",
      heardAboutUs: "test",
      vertical: "Crew",
      discipline: "Sound",
      stanfordPosition: "undergrad",
      submittedAt: START,
      createdAt: START,
      updatedAt: START,
    }),
  );
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });
  await addShift(t, eventId, {
    crewApplicationId: applicationId,
    personName: "Tracy Trainee",
    role: "Trainee",
    scheduleBlockId: show,
    startsAt: START,
    endsAt: START + HOUR,
  });
  await addShift(t, eventId, { scheduleBlockId: show, role: "Monitors", startsAt: START, endsAt: START + HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.crew).toEqual([
    { section: "Show", startsAt: START + 2 * HOUR, people: [{ name: expect.any(String), role: "FOH", isYou: true }] },
  ]);
});

test("a shift on a moment block or no block lands under a plain Crew group", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, soundcheck } = await seedEvent(t);
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: soundcheck, role: "A2", startsAt: START, endsAt: START + HOUR });
  await addShift(t, eventId, { userId: me._id, role: "Runner", startsAt: START + HOUR, endsAt: START + 2 * HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.shifts.map((shift) => shift.section)).toEqual(["A2", "Runner"]);
  expect(result?.crew).toMatchObject([{ section: "Crew", people: [{ name: expect.any(String), role: "A2, Runner", isYou: true }] }]);
});

test("returns null for a viewer with no shift on the event", async () => {
  const t = makeTest();
  const { user: me, arbor } = await arborMember(t);
  const other = await createUser(t);
  await joinArbor(t, other, arbor.organizationId);
  const { eventId, show } = await seedEvent(t);
  await addShift(t, eventId, { userId: other._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  expect(await myShift(t, me, eventId)).toBeNull();
});

test("returns null for a cancelled event", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t, { status: "cancelled" });
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  expect(await myShift(t, me, eventId)).toBeNull();
});

test("rejects a caller outside Arbor Live and an unauthenticated caller", async () => {
  const t = makeTest();
  const outsider = await createUser(t);
  const band = await createOrg(t, { type: "band" });
  await addMembership(t, outsider._id, band.organizationId, "member", true);
  await setActiveOrg(t, outsider._id, band.organizationId);
  const { eventId } = await seedEvent(t);

  await expect(myShift(t, outsider, eventId)).rejects.toThrow();
  await expect(t.query(api.eventCrew.getMyShiftForEvent, { eventId })).rejects.toThrow();
});

test("a space with its own address and no maps link does not borrow its parent's link", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t, { withVenue: true });
  await t.run(async (ctx) => {
    const event = await ctx.db.get(eventId);
    await ctx.db.patch(event!.venueId!, { address: "1 Studio Way, Stanford, CA" });
  });
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.venue).toEqual({ name: "Bing > Studio", address: "1 Studio Way, Stanford, CA" });
});

test("a section with a blank name falls back to the role and a plain Crew group", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t);
  await t.run(async (ctx) => ctx.db.patch(show, { label: "  " }));
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.shifts[0]?.section).toBe("FOH");
  expect(result?.crew[0]?.section).toBe("Crew");
});

test("a link two levels up is not paired with an address from a nearer parent", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t);
  await t.run(async (ctx) => {
    const grandparent = await ctx.db.insert("venues", {
      name: "Campus",
      path: "Campus",
      kind: "building",
      venueType: "campus",
      googleMapsUrl: "https://maps.example/campus",
      createdAt: START,
      updatedAt: START,
    });
    const parent = await ctx.db.insert("venues", {
      name: "Hall",
      parentId: grandparent,
      path: "Campus > Hall",
      kind: "building",
      venueType: "hall",
      address: "9 Hall Rd, Stanford, CA",
      createdAt: START,
      updatedAt: START,
    });
    const child = await ctx.db.insert("venues", {
      name: "Room",
      parentId: parent,
      path: "Campus > Hall > Room",
      kind: "indoor",
      venueType: "room",
      createdAt: START,
      updatedAt: START,
    });
    await ctx.db.patch(eventId, { venueId: child, venueName: "Campus > Hall > Room" });
  });
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.venue).toEqual({ name: "Campus > Hall > Room", address: "9 Hall Rd, Stanford, CA" });
});

test("a child's own maps pin stays when the address comes from its parent", async () => {
  const t = makeTest();
  const { user: me } = await arborMember(t);
  const { eventId, show } = await seedEvent(t, { withVenue: true });
  await t.run(async (ctx) => {
    const event = await ctx.db.get(eventId);
    await ctx.db.patch(event!.venueId!, { googleMapsUrl: "https://maps.example/studio-door" });
  });
  await addShift(t, eventId, { userId: me._id, scheduleBlockId: show, role: "FOH", startsAt: START, endsAt: START + HOUR });

  const result = await myShift(t, me, eventId);

  expect(result?.venue).toEqual({
    name: "Bing > Studio",
    address: "327 Lasuen St, Stanford, CA",
    googleMapsUrl: "https://maps.example/studio-door",
  });
});
