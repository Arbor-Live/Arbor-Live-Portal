// @vitest-environment edge-runtime
import { pacificDateAndTimeToMs } from "@arbor/format";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedInvoice } from "./test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// A Tuesday noon in Pacific winter: four weekly occurrences cross no clock change.
const NOW = new Date("2027-01-05T20:00:00Z").getTime();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

async function arborAdmin(t: Test) {
  const admin = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, admin._id, arbor.organizationId);
  return asUser(t, admin);
}

async function seedVenue(t: Test, name: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("venues", {
      name,
      path: name,
      kind: "indoor",
      venueType: "Hall",
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** A series of four occurrences, weekly unless told otherwise. `firstInDays` may be negative to start in the past. */
async function seedWeeklySeries(
  staff: Test,
  options: {
    firstInDays?: number;
    startAt?: number;
    intervalWeeks?: number;
    eventManagerUserId?: string;
  } = {},
) {
  const startAt = options.startAt ?? NOW + (options.firstInDays ?? 7) * DAY;
  return await staff.mutation(api.eventSeries.create, {
    title: "Weekly jam",
    startAt,
    endAt: startAt + 3 * HOUR,
    intervalWeeks: options.intervalWeeks ?? 1,
    occurrenceCount: 4,
    notes: "Template note",
    eventManagerUserId: options.eventManagerUserId,
  });
}

async function seedHost(t: Test, name: string) {
  return await t.run(async (ctx) =>
    ctx.db.insert("invoiceGroups", {
      name,
      type: "house",
      active: true,
      createdAt: NOW,
      updatedAt: NOW,
    }),
  );
}

/** An invoice billed to a new host organization named `hostName`. */
async function seedHostedInvoice(t: Test, invoiceNumber: string, hostName: string) {
  const invoiceId = await seedInvoice(t, { invoiceNumber });
  const hostGroupId = await seedHost(t, hostName);
  await t.run(async (ctx) => ctx.db.patch(invoiceId, { groupId: hostGroupId }));
  return { invoiceId, hostGroupId };
}

/**
 * A multi-day booking: `dayCount` events on consecutive days that share an
 * invoice. The group forms the way it does in the app, when a day's save
 * syncs the invoice's days.
 */
async function seedBooking(
  t: Test,
  staff: Test,
  dayCount: number,
  invoice: { invoiceId: Id<"invoices">; hostGroupId: Id<"invoiceGroups"> },
  host: string,
) {
  const eventIds = await t.run(async (ctx) => {
    const ids: Id<"events">[] = [];
    for (let day = 0; day < dayCount; day += 1) {
      const startAt = NOW + (7 + day) * DAY;
      ids.push(
        await ctx.db.insert("events", {
          title: `Festival day ${day + 1}`,
          status: "tentative",
          visibility: "public",
          invoiceId: invoice.invoiceId,
          hostGroupId: invoice.hostGroupId,
          host,
          startAt,
          endAt: startAt + 3 * HOUR,
          timezone: "America/Los_Angeles",
          spansMultipleDays: false,
          setupOnly: false,
          strikeOnly: false,
          requiresShowWindow: true,
          eventType: "Crewed Event",
          notes: `Day ${day + 1} note`,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      );
    }
    return ids;
  });
  await staff.mutation(api.events.update, { id: eventIds[0]!, startAt: NOW + 7 * DAY });
  return eventIds;
}

async function occurrences(t: Test, eventIds: Id<"events">[]) {
  return await t.run(async (ctx) => {
    const rows = [];
    for (const id of eventIds) rows.push((await ctx.db.get(id))!);
    return rows;
  });
}

async function seriesOf(t: Test, seriesId: Id<"eventSeries">) {
  return (await t.run(async (ctx) => await ctx.db.get(seriesId)))!;
}

test("a 'this and future' venue change keeps each occurrence's own notes", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const [, second, third] = eventIds as [Id<"events">, Id<"events">, Id<"events">];
  await staff.mutation(api.events.update, { id: second, notes: "Bring the long snake" });
  await staff.mutation(api.events.update, { id: third, notes: "Load in through the back" });
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, { id: second, venueId, editScope: "future" });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.venueName)).toEqual([undefined, "Main hall", "Main hall", "Main hall"]);
  expect(rows.map((row) => row.notes)).toEqual([
    "Template note",
    "Bring the long snake",
    "Load in through the back",
    "Template note",
  ]);
  expect(rows.map((row) => row.seriesDetached)).toEqual([false, false, false, false]);
  const series = await seriesOf(t, seriesId);
  expect(series.venueId).toBe(venueId);
  expect(series.notes).toBe("Template note");
});

test("an 'entire series' save spreads only the fields it changed", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const [first, second] = eventIds as [Id<"events">, Id<"events">];
  await staff.mutation(api.events.update, {
    id: second,
    status: "logistics",
    visibility: "internal",
    needsCart: true,
    otPremium: true,
    crewCostBufferPercent: 15,
  });
  const before = await occurrences(t, eventIds);
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: first,
    venueId,
    title: "Weekly jam night",
    notes: "First night only",
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.venueName)).toEqual(["Main hall", "Main hall", "Main hall", "Main hall"]);
  expect(rows.map((row) => row.title)).toEqual(Array(4).fill("Weekly jam night"));
  expect(rows.map((row) => row.notes)).toEqual([
    "First night only",
    "Template note",
    "Template note",
    "Template note",
  ]);
  expect(rows.map((row) => row.status)).toEqual(["tentative", "logistics", "tentative", "tentative"]);
  expect(rows.map((row) => row.visibility)).toEqual(["public", "internal", "public", "public"]);
  expect(rows.map((row) => row.needsCart === true)).toEqual([false, true, false, false]);
  expect(rows.map((row) => row.otPremium === true)).toEqual([false, true, false, false]);
  expect(rows.map((row) => row.crewCostBufferPercent)).toEqual([undefined, 15, undefined, undefined]);
  expect(rows.map((row) => [row.startAt, row.endAt])).toEqual(
    before.map((row) => [row.startAt, row.endAt]),
  );
  const series = await seriesOf(t, seriesId);
  expect(series.title).toBe("Weekly jam night");
  expect(series.notes).toBe("Template note");
});

test("status, visibility, cart, OT premium and crew buffer spread when the save changed them", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff);
  await staff.mutation(api.events.update, { id: eventIds[1]!, notes: "Second night" });

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    status: "scheduling",
    visibility: "internal",
    needsCart: true,
    otPremium: true,
    crewCostBufferPercent: 12,
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.status)).toEqual(Array(4).fill("scheduling"));
  expect(rows.map((row) => row.visibility)).toEqual(Array(4).fill("internal"));
  expect(rows.map((row) => row.needsCart)).toEqual(Array(4).fill(true));
  expect(rows.map((row) => row.otPremium)).toEqual(Array(4).fill(true));
  expect(rows.map((row) => row.crewCostBufferPercent)).toEqual(Array(4).fill(12));
  expect(rows.map((row) => row.notes)).toEqual([
    "Template note",
    "Second night",
    "Template note",
    "Template note",
  ]);
  expect(rows.map((row) => row.seriesDetached)).toEqual([false, false, false, false]);
});

test("a cart-only save for this occurrence does not detach it or reach the others", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff);

  await staff.mutation(api.events.update, { id: eventIds[1]!, needsCart: true, otPremium: true });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.needsCart === true)).toEqual([false, true, false, false]);
  expect(rows.map((row) => row.otPremium === true)).toEqual([false, true, false, false]);
  expect(rows[1]?.seriesDetached).toBe(false);
});

test("an 'entire series' save skips detached and cancelled occurrences", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff);
  const ownVenueId = await seedVenue(t, "Side room");
  const venueId = await seedVenue(t, "Main hall");
  await staff.mutation(api.events.update, { id: eventIds[1]!, venueId: ownVenueId });
  await t.run(async (ctx) => ctx.db.patch(eventIds[2]!, { status: "cancelled" }));

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    venueId,
    needsCart: true,
    status: "logistics",
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.seriesDetached)).toEqual([false, true, false, false]);
  expect(rows.map((row) => row.venueName)).toEqual(["Main hall", "Side room", undefined, "Main hall"]);
  expect(rows.map((row) => row.needsCart === true)).toEqual([true, false, false, true]);
  expect(rows.map((row) => row.status)).toEqual(["logistics", "tentative", "cancelled", "logistics"]);
});

test("a time change from a later occurrence moves it and the ones after it", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const before = await occurrences(t, eventIds);
  const second = before[1]!;
  await staff.mutation(api.events.update, { id: eventIds[2]!, notes: "Third night" });

  await staff.mutation(api.events.update, {
    id: second._id,
    startAt: second.startAt + HOUR,
    endAt: second.endAt + 2 * HOUR,
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row, index) => row.startAt - before[index]!.startAt)).toEqual([
    0,
    HOUR,
    HOUR,
    HOUR,
  ]);
  expect(rows.map((row) => row.endAt - row.startAt)).toEqual([3 * HOUR, 4 * HOUR, 4 * HOUR, 4 * HOUR]);
  expect(rows[2]?.notes).toBe("Third night");
  const series = await seriesOf(t, seriesId);
  expect(series.anchorStartAt).toBe(before[0]!.startAt + HOUR);
  expect(series.anchorEndAt - series.anchorStartAt).toBe(4 * HOUR);
});

test("a save of only per-day fields stays on its occurrence and does not detach it", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff);

  await staff.mutation(api.events.update, {
    id: eventIds[1]!,
    notes: "Only tonight",
    status: "logistics",
    visibility: "internal",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.notes)).toEqual([
    "Template note",
    "Only tonight",
    "Template note",
    "Template note",
  ]);
  expect(rows.map((row) => row.status)).toEqual(["tentative", "logistics", "tentative", "tentative"]);
  expect(rows[1]?.seriesDetached).toBe(false);
});

test("clearing a lead for the entire series clears it on the template and every occurrence", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff, { eventManagerUserId: "manager-1" });
  expect((await occurrences(t, eventIds)).map((row) => row.eventManagerUserId)).toEqual(
    Array(4).fill("manager-1"),
  );

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    eventManagerUserId: "",
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.eventManagerUserId)).toEqual(Array(4).fill(undefined));
  expect((await seriesOf(t, seriesId)).eventManagerUserId).toBeUndefined();
});

test("a 'this and future' save from a past occurrence still lands on that occurrence", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff, { firstInDays: -10 });
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    venueId,
    notes: "Recap",
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.venueName)).toEqual(["Main hall", undefined, "Main hall", "Main hall"]);
  expect(rows[0]?.notes).toBe("Recap");
});

test("an invoice change for the entire series gives every occurrence the invoice and its host", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  await staff.mutation(api.events.update, { id: eventIds[1]!, notes: "Second night" });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-SERIES1" });
  const hostGroupId = await t.run(async (ctx) => {
    const groupId = await ctx.db.insert("invoiceGroups", {
      name: "Dorm council",
      type: "house",
      active: true,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.patch(invoiceId, { groupId });
    return groupId;
  });

  await staff.mutation(api.events.update, { id: eventIds[0]!, invoiceId, editScope: "all" });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual(Array(4).fill(invoiceId));
  expect(rows.map((row) => row.hostGroupId)).toEqual(Array(4).fill(hostGroupId));
  expect(rows.map((row) => row.host)).toEqual(Array(4).fill("Dorm council"));
  expect(rows[1]?.notes).toBe("Second night");
  const series = await seriesOf(t, seriesId);
  expect(series.invoiceId).toBe(invoiceId);
  expect(series.hostGroupId).toBe(hostGroupId);
});

test("a new primary host for the entire series is dropped from each occurrence's co-hosts", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const [coHost, otherCoHost] = await t.run(async (ctx) => {
    const ids = [];
    for (const name of ["Dorm council", "Music club"]) {
      ids.push(
        await ctx.db.insert("invoiceGroups", {
          name,
          type: "house",
          active: true,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      );
    }
    return ids as [Id<"invoiceGroups">, Id<"invoiceGroups">];
  });
  await staff.mutation(api.events.update, {
    id: eventIds[1]!,
    additionalHostGroupIds: [coHost, otherCoHost],
    editScope: "future",
  });

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    hostGroupId: coHost,
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.hostGroupId)).toEqual(Array(4).fill(coHost));
  expect(rows.map((row) => row.additionalHostGroupIds)).toEqual([
    undefined,
    [otherCoHost],
    [otherCoHost],
    [otherCoHost],
  ]);
  const series = await seriesOf(t, seriesId);
  expect(series.hostGroupId).toBe(coHost);
  expect(series.additionalHostGroupIds).toEqual([otherCoHost]);
});

test("a time change on a series every two weeks keeps the clock time across a DST change", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const at = (date: string, time: string) => pacificDateAndTimeToMs(date, time)!;
  // Pacific daylight time starts on March 14, 2027, between occurrences 2 and 3.
  const { eventIds } = await seedWeeklySeries(staff, {
    startAt: at("2027-02-25", "18:00"),
    intervalWeeks: 2,
  });

  await staff.mutation(api.events.update, {
    id: eventIds[1]!,
    startAt: at("2027-03-11", "19:00"),
    endAt: at("2027-03-11", "22:30"),
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.startAt)).toEqual([
    at("2027-02-25", "18:00"),
    at("2027-03-11", "19:00"),
    at("2027-03-25", "19:00"),
    at("2027-04-08", "19:00"),
  ]);
  expect(rows.map((row) => row.endAt)).toEqual([
    at("2027-02-25", "21:00"),
    at("2027-03-11", "22:30"),
    at("2027-03-25", "22:30"),
    at("2027-04-08", "22:30"),
  ]);
});

test("an end-time-only change leaves every occurrence's start where it is", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const before = await occurrences(t, eventIds);
  const third = before[2]!;
  await staff.mutation(api.events.update, {
    id: third._id,
    startAt: third.startAt + HOUR,
    endAt: third.endAt + HOUR,
    editScope: "future",
  });
  const second = before[1]!;

  // The event page sends both times even when only the end moved.
  await staff.mutation(api.events.update, {
    id: second._id,
    startAt: second.startAt,
    endAt: second.endAt + HOUR / 2,
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row, index) => row.startAt - before[index]!.startAt)).toEqual([0, 0, HOUR, HOUR]);
  expect(rows.map((row, index) => row.endAt - before[index]!.endAt)).toEqual([
    0,
    HOUR / 2,
    HOUR / 2,
    HOUR / 2,
  ]);
  const series = await seriesOf(t, seriesId);
  expect(series.anchorStartAt).toBe(before[0]!.startAt + HOUR);
  expect(series.anchorEndAt).toBe(before[0]!.endAt + HOUR / 2);
});

test("moving later days of a booking to another invoice leaves the first days' host alone", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const first = await seedHostedInvoice(t, "ALINV-BOOK1", "Dorm council");
  const second = await seedHostedInvoice(t, "ALINV-BOOK2", "Music club");
  const eventIds = await seedBooking(t, staff, 4, first, "Dorm council");
  const grouped = await occurrences(t, eventIds);
  const groupId = grouped[0]!.seriesId!;
  expect(grouped.map((row) => row.seriesId)).toEqual(Array(4).fill(groupId));

  await staff.mutation(api.events.update, {
    id: eventIds[2]!,
    invoiceId: second.invoiceId,
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual([
    first.invoiceId,
    first.invoiceId,
    second.invoiceId,
    second.invoiceId,
  ]);
  expect(rows.map((row) => row.host)).toEqual([
    "Dorm council",
    "Dorm council",
    "Music club",
    "Music club",
  ]);
  const group = await seriesOf(t, groupId);
  expect(group.invoiceId).toBe(first.invoiceId);
  expect(group.hostGroupId).toBe(first.hostGroupId);
  expect(group.host).toBe("Dorm council");
});

test("clearing a booking's invoice for all days frees the days and still spreads the venue", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const invoice = await seedHostedInvoice(t, "ALINV-BOOK3", "Dorm council");
  const eventIds = await seedBooking(t, staff, 3, invoice, "Dorm council");
  const groupId = (await occurrences(t, eventIds))[0]!.seriesId!;
  expect(groupId).toBeDefined();
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    invoiceId: null,
    venueId,
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual([undefined, undefined, undefined]);
  expect(rows.map((row) => row.seriesId)).toEqual([undefined, undefined, undefined]);
  expect(rows.map((row) => row.venueName)).toEqual(["Main hall", "Main hall", "Main hall"]);
  expect(rows.map((row) => row.notes)).toEqual(["Day 1 note", "Day 2 note", "Day 3 note"]);
  expect(await t.run(async (ctx) => await ctx.db.get(groupId))).toBeNull();
});
