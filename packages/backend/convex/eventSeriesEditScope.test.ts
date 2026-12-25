// @vitest-environment edge-runtime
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

/** A weekly series of four occurrences. `firstInDays` may be negative to start in the past. */
async function seedWeeklySeries(
  staff: Test,
  options: { firstInDays?: number; eventManagerUserId?: string } = {},
) {
  const startAt = NOW + (options.firstInDays ?? 7) * DAY;
  return await staff.mutation(api.eventSeries.create, {
    title: "Weekly jam",
    startAt,
    endAt: startAt + 3 * HOUR,
    intervalWeeks: 1,
    occurrenceCount: 4,
    notes: "Template note",
    eventManagerUserId: options.eventManagerUserId,
  });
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

test("an 'entire series' save spreads only the template fields it changed", async () => {
  const t = makeTest();
  const staff = await arborAdmin(t);
  const { seriesId, eventIds } = await seedWeeklySeries(staff);
  const [first, second] = eventIds as [Id<"events">, Id<"events">];
  await staff.mutation(api.events.update, {
    id: second,
    status: "logistics",
    visibility: "internal",
    needsCart: true,
  });
  const before = await occurrences(t, eventIds);
  const venueId = await seedVenue(t, "Main hall");

  await staff.mutation(api.events.update, {
    id: first,
    venueId,
    title: "Weekly jam night",
    notes: "First night only",
    status: "scheduling",
    visibility: "informational",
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
  expect(rows.map((row) => row.status)).toEqual(["scheduling", "logistics", "tentative", "tentative"]);
  expect(rows.map((row) => row.visibility)).toEqual(["informational", "internal", "public", "public"]);
  expect(rows[1]?.needsCart).toBe(true);
  expect(rows.map((row) => [row.startAt, row.endAt])).toEqual(
    before.map((row) => [row.startAt, row.endAt]),
  );
  const series = await seriesOf(t, seriesId);
  expect(series.title).toBe("Weekly jam night");
  expect(series.notes).toBe("Template note");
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
