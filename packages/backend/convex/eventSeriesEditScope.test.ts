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
  firstInDays = 7,
) {
  const eventIds = await t.run(async (ctx) => {
    const ids: Id<"events">[] = [];
    for (let day = 0; day < dayCount; day += 1) {
      const startAt = NOW + (firstInDays + day) * DAY;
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
  await staff.mutation(api.events.update, { id: eventIds[0]!, startAt: NOW + firstInDays * DAY });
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

  await staff.mutation(api.events.update, {
    id: second._id,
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

  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: eventIds[2]!,
    invoiceId: second.invoiceId,
    venueId,
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual([
    first.invoiceId,
    first.invoiceId,
    second.invoiceId,
    second.invoiceId,
  ]);
  expect(rows.map((row) => row.venueName)).toEqual([undefined, undefined, "Main hall", "Main hall"]);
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
  expect(group.venueName).toBeUndefined();
});

test("moving a whole booking to a free invoice takes its group along with the edit", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const first = await seedHostedInvoice(t, "ALINV-BOOK4", "Dorm council");
  const second = await seedHostedInvoice(t, "ALINV-BOOK5", "Music club");
  const eventIds = await seedBooking(t, staff, 3, first, "Dorm council");
  const groupId = (await occurrences(t, eventIds))[0]!.seriesId!;
  expect(groupId).toBeDefined();
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    invoiceId: second.invoiceId,
    venueId,
    editScope: "all",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual(Array(3).fill(second.invoiceId));
  expect(rows.map((row) => row.host)).toEqual(Array(3).fill("Music club"));
  expect(rows.map((row) => row.venueName)).toEqual(Array(3).fill("Main hall"));
  expect(rows.map((row) => row.seriesId)).toEqual(Array(3).fill(groupId));
  const group = await seriesOf(t, groupId);
  expect(group.invoiceId).toBe(second.invoiceId);
  expect(group.hostGroupId).toBe(second.hostGroupId);
  expect(group.venueName).toBe("Main hall");
});

test("moving a whole booking onto another booking's invoice leaves that booking as it was", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const first = await seedHostedInvoice(t, "ALINV-BOOK6", "Dorm council");
  const second = await seedHostedInvoice(t, "ALINV-BOOK7", "Music club");
  const movedIds = await seedBooking(t, staff, 2, first, "Dorm council");
  const otherIds = await seedBooking(t, staff, 2, second, "Music club", 14);
  const movedGroupId = (await occurrences(t, movedIds))[0]!.seriesId!;
  const otherGroupId = (await occurrences(t, otherIds))[0]!.seriesId!;
  expect(movedGroupId).toBeDefined();
  expect(otherGroupId).toBeDefined();
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: movedIds[0]!,
    invoiceId: second.invoiceId,
    joinBooking: true,
    venueId,
    editScope: "all",
  });

  const moved = await occurrences(t, movedIds);
  expect(moved.map((row) => row.invoiceId)).toEqual(Array(2).fill(second.invoiceId));
  expect(moved.map((row) => row.host)).toEqual(Array(2).fill("Music club"));
  expect(moved.map((row) => row.venueName)).toEqual(Array(2).fill("Main hall"));
  expect(moved.map((row) => row.seriesId)).toEqual(Array(2).fill(otherGroupId));
  const others = await occurrences(t, otherIds);
  expect(others.map((row) => row.venueName)).toEqual([undefined, undefined]);
  expect(others.map((row) => row.seriesId)).toEqual(Array(2).fill(otherGroupId));
  expect((await seriesOf(t, otherGroupId)).venueName).toBeUndefined();
  expect(await t.run(async (ctx) => await ctx.db.get(movedGroupId))).toBeNull();
});

test("an end-time-only change leaves a rule that starts after the new end as it was", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const before = await occurrences(t, eventIds);
  // The rule can sit later than an occurrence, once later ones moved with "this and future".
  const ruleStartAt = before[0]!.startAt + 4 * HOUR;
  const ruleEndAt = before[0]!.endAt + 4 * HOUR;
  await t.run(async (ctx) =>
    ctx.db.patch(seriesId, { anchorStartAt: ruleStartAt, anchorEndAt: ruleEndAt }),
  );
  const last = before[3]!;

  await staff.mutation(api.events.update, {
    id: last._id,
    endAt: last.endAt + HOUR / 2,
    editScope: "future",
  });

  const rows = await occurrences(t, eventIds);
  expect(rows[3]?.endAt).toBe(last.endAt + HOUR / 2);
  const series = await seriesOf(t, seriesId);
  expect(series.anchorStartAt).toBe(ruleStartAt);
  expect(series.anchorEndAt).toBe(ruleEndAt);
});

test("an end-time-only change that would make another occurrence longer than a day is refused", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const at = (date: string, time: string) => pacificDateAndTimeToMs(date, time)!;
  // 11 PM to 2 AM, weekly from Thursday, February 4, 2027.
  const { eventIds } = await seedWeeklySeries(staff, { startAt: at("2027-02-04", "23:00") });
  // Occurrences 3 and 4 move past midnight: 12:30 AM to 3 AM.
  await staff.mutation(api.events.update, {
    id: eventIds[2]!,
    startAt: at("2027-02-19", "00:30"),
    endAt: at("2027-02-19", "03:00"),
    editScope: "future",
  });
  const before = await occurrences(t, eventIds);
  expect(before[3]?.startAt).toBe(at("2027-02-26", "00:30"));

  // Occurrence 2 still starts at 11 PM. Ending it at 1 AM "the next day" would
  // end occurrence 3 a day after its 12:30 AM start.
  await expect(
    staff.mutation(api.events.update, {
      id: eventIds[1]!,
      endAt: at("2027-02-12", "01:00"),
      editScope: "future",
    }),
  ).rejects.toThrow(/longer than 24 hours/);

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.endAt)).toEqual(before.map((row) => row.endAt));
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

test("a series takes an invoice that bills another event only with the booking choice", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const invoice = await seedHostedInvoice(t, "ALINV-SER1", "Dorm council");
  const [billedEventId] = await seedBooking(t, staff, 1, invoice, "Dorm council", 40);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);

  await expect(
    staff.mutation(api.events.update, {
      id: eventIds[0]!,
      invoiceId: invoice.invoiceId,
      additionalInvoiceIds: [],
      editScope: "all",
    }),
  ).rejects.toThrow(/already bills another event/);
  expect((await occurrences(t, eventIds)).map((row) => row.invoiceId)).toEqual(Array(4).fill(undefined));

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    invoiceId: invoice.invoiceId,
    additionalInvoiceIds: [],
    joinBooking: true,
    editScope: "all",
  });

  // The choice belongs to the save, not to the occurrences: they take the invoice and stay a series.
  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual(Array(4).fill(invoice.invoiceId));
  expect(rows.map((row) => row.host)).toEqual(Array(4).fill("Dorm council"));
  expect(rows.map((row) => row.seriesId)).toEqual(Array(4).fill(seriesId));
  expect(rows.map((row) => row.seriesDetached)).toEqual([false, false, false, false]);
  const [billed] = await occurrences(t, [billedEventId!]);
  expect(billed?.seriesId).toBeUndefined();
});

test("an extra-invoice save that repeats the primary invoice neither spreads it nor detaches", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const linked = await seedHostedInvoice(t, "ALINV-SER2", "Dorm council");
  const other = await seedHostedInvoice(t, "ALINV-SER3", "Music club");
  const extraInvoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-SER4" });
  const { eventIds } = await seedWeeklySeries(staff);
  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    invoiceId: linked.invoiceId,
    editScope: "all",
  });
  // Occurrence 3 bills another invoice.
  await t.run(async (ctx) => ctx.db.patch(eventIds[2]!, { invoiceId: other.invoiceId }));

  await staff.mutation(api.events.update, {
    id: eventIds[0]!,
    invoiceId: linked.invoiceId,
    additionalInvoiceIds: [extraInvoiceId],
    editScope: "all",
  });
  await staff.mutation(api.events.update, {
    id: eventIds[1]!,
    invoiceId: linked.invoiceId,
    additionalInvoiceIds: [extraInvoiceId],
  });

  const rows = await occurrences(t, eventIds);
  expect(rows.map((row) => row.invoiceId)).toEqual([
    linked.invoiceId,
    linked.invoiceId,
    other.invoiceId,
    linked.invoiceId,
  ]);
  expect(rows.map((row) => row.seriesDetached)).toEqual([false, false, false, false]);
  const extras = await t.run(async (ctx) => {
    const perEvent = [];
    for (const eventId of eventIds) {
      const links = await ctx.db
        .query("eventInvoiceLinks")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .collect();
      perEvent.push(links.map((link) => link.invoiceId));
    }
    return perEvent;
  });
  expect(extras).toEqual([[extraInvoiceId], [extraInvoiceId], [], []]);
});

test("a scoped series save leaves the other occurrences' sections and crew alone", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { eventIds } = await seedWeeklySeries(staff);
  const second = (await occurrences(t, eventIds))[1]!;
  const { blockId, shiftId } = await t.run(async (ctx) => {
    const blockId = await ctx.db.insert("eventScheduleBlocks", {
      eventId: second._id,
      blockType: "setup",
      label: "Setup",
      dayIndex: 0,
      startsAt: second.startAt - 2 * HOUR,
      endsAt: second.startAt,
      createdAt: NOW,
      updatedAt: NOW,
    });
    const shiftId = await ctx.db.insert("eventCrewShifts", {
      eventId: second._id,
      scheduleBlockId: blockId,
      role: "Setup",
      personName: "Sam Crew",
      userId: "crew-1",
      startsAt: second.startAt - 2 * HOUR,
      endsAt: second.startAt,
      hours: 2,
      postedToExpense: false,
      createdAt: NOW,
      updatedAt: NOW,
    });
    return { blockId, shiftId };
  });
  const before = await t.run(async (ctx) => [await ctx.db.get(blockId), await ctx.db.get(shiftId)]);
  const first = (await occurrences(t, eventIds))[0]!;
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: first._id,
    venueId,
    needsCart: true,
    startAt: first.startAt + HOUR,
    endAt: first.endAt + HOUR,
    editScope: "all",
  });

  expect((await occurrences(t, eventIds))[1]?.startAt).toBe(second.startAt + HOUR);
  const after = await t.run(async (ctx) => [await ctx.db.get(blockId), await ctx.db.get(shiftId)]);
  expect(after).toEqual(before);
});
