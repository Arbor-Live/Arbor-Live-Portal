// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { deleteEventRecord } from "./lib/bookingChainDelete";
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

async function staff(t: Test, role: "admin" | "member"): Promise<TestUser> {
  const user = await createUser(t, { role });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, role === "admin" ? "org_admin" : "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  return user;
}

/** A building with a room in it, and a show in the room. */
async function seedShow(t: Test, lead?: TestUser) {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const building = await ctx.db.insert("venues", {
      name: "Cellar",
      path: "Cellar",
      kind: "building",
      venueType: "Club",
      createdAt: now,
      updatedAt: now,
    });
    const room = await ctx.db.insert("venues", {
      name: "Main room",
      parentId: building,
      path: "Cellar > Main room",
      kind: "indoor",
      venueType: "Club",
      createdAt: now,
      updatedAt: now,
    });
    const eventId = await ctx.db.insert("events", {
      title: "Night",
      status: "ready",
      visibility: "internal",
      startAt: now,
      endAt: now + 3_600_000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      ...(lead ? { eventManagerUserId: lead._id } : {}),
      venueId: room,
      venueName: "Cellar > Main room",
      createdAt: now,
      updatedAt: now,
    });
    return { building, room, eventId };
  });
}

/** The least a file needs to pass `checkStartingFile`. */
const SNAP = JSON.stringify({
  type: "snapshot.11",
  ae_data: {
    io: { in: { A: {} } },
    ch: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i + 1), {}])),
    bus: {},
    dca: {},
    fx: { "2": { mdl: "PLATE" } },
  },
});

const store = (t: Test, text: string): Promise<Id<"_storage">> =>
  t.run(async (ctx) => ctx.storage.store(new Blob([text])));
const exists = (t: Test, id: Id<"_storage">) => t.run(async (ctx) => (await ctx.db.system.get(id)) !== null);

test("a building's file reaches its rooms, and an event's own file wins", async () => {
  const t = makeTest();
  const admin = asUser(t, await staff(t, "admin"));
  const { building, eventId } = await seedShow(t);
  expect(await admin.query(api.showTemplates.forEvent, { eventId })).toMatchObject({
    source: "builtin",
    venues: [{ name: "Main room" }, { name: "Cellar" }],
  });

  const house = await store(t, SNAP);
  expect(
    await admin.action(api.showTemplates.attach, {
      target: { kind: "venue", venueId: building },
      storageId: house,
      fileName: "house.snap",
    }),
  ).toMatchObject({ ok: true });
  expect(await admin.query(api.showTemplates.forEvent, { eventId })).toMatchObject({
    source: "venue",
    activeVenueName: "Cellar",
    active: { fileName: "house.snap" },
  });
  expect(await t.query(internal.showTemplates.effectiveStorageId, { eventId })).toBe(house);

  const own = await store(t, SNAP);
  await admin.action(api.showTemplates.attach, {
    target: { kind: "event", eventId },
    storageId: own,
    fileName: "tonight.snap",
  });
  expect(await t.query(internal.showTemplates.effectiveStorageId, { eventId })).toBe(own);
});

test("an event's lead without Operations can set its file but not a venue's", async () => {
  const t = makeTest();
  const lead = await staff(t, "member");
  const member = asUser(t, lead);
  const { room, eventId } = await seedShow(t, lead);
  expect((await member.query(api.showTemplates.forEvent, { eventId })).canSetVenue).toBe(false);
  await expect(
    member.mutation(api.showTemplates.generateUploadUrl, { target: { kind: "venue", venueId: room } }),
  ).rejects.toThrow(/Operations or an admin/);
  await expect(
    member.action(api.showTemplates.attach, {
      target: { kind: "venue", venueId: room },
      storageId: await store(t, SNAP),
      fileName: "x.snap",
    }),
  ).rejects.toThrow(/Operations or an admin/);
  expect(
    await member.action(api.showTemplates.attach, {
      target: { kind: "event", eventId },
      storageId: await store(t, SNAP),
      fileName: "x.snap",
    }),
  ).toMatchObject({ ok: true });
});

test("a file that isn't a snapshot is refused, deleted, and changes nothing", async () => {
  const t = makeTest();
  const lead = await staff(t, "member");
  const member = asUser(t, lead);
  const { eventId } = await seedShow(t, lead);
  const storageId = await store(t, "not json");
  expect(
    await member.action(api.showTemplates.attach, {
      target: { kind: "event", eventId },
      storageId,
      fileName: "x.snap",
    }),
  ).toMatchObject({ ok: false });
  expect(await exists(t, storageId)).toBe(false);
  expect((await member.query(api.showTemplates.forEvent, { eventId })).source).toBe("builtin");
});

test("replacing, clearing and deleting the event each delete the stored file", async () => {
  const t = makeTest();
  const lead = await staff(t, "member");
  const member = asUser(t, lead);
  const { eventId } = await seedShow(t, lead);
  const target = { kind: "event" as const, eventId };
  const attach = async () => {
    const storageId = await store(t, SNAP);
    await member.action(api.showTemplates.attach, { target, storageId, fileName: "x.snap" });
    return storageId;
  };
  const first = await attach();
  const second = await attach();
  expect(await exists(t, first)).toBe(false);
  await member.mutation(api.showTemplates.clear, { target });
  expect(await exists(t, second)).toBe(false);
  const third = await attach();
  await t.run(async (ctx) => deleteEventRecord(ctx, eventId));
  expect(await exists(t, third)).toBe(false);
});

test("a member who can't edit the event can't change its file", async () => {
  const t = makeTest();
  const member = asUser(t, await staff(t, "member"));
  const { eventId } = await seedShow(t);
  const target = { kind: "event" as const, eventId };
  expect((await member.query(api.showTemplates.forEvent, { eventId })).source).toBe("builtin");
  await expect(member.mutation(api.showTemplates.generateUploadUrl, { target })).rejects.toThrow(/permission to edit/);
  await expect(member.mutation(api.showTemplates.clear, { target })).rejects.toThrow(/permission to edit/);
});

test("one upload can't serve two places, so replacing it in one never breaks the other", async () => {
  const t = makeTest();
  const admin = asUser(t, await staff(t, "admin"));
  const { room, eventId } = await seedShow(t);
  const storageId = await store(t, SNAP);
  await admin.action(api.showTemplates.attach, { target: { kind: "event", eventId }, storageId, fileName: "x.snap" });
  expect(
    await admin.action(api.showTemplates.attach, {
      target: { kind: "venue", venueId: room },
      storageId,
      fileName: "x.snap",
    }),
  ).toMatchObject({ ok: false });
  expect(await exists(t, storageId)).toBe(true);
});

test("deleting an event works even when its stored file is already gone", async () => {
  const t = makeTest();
  const lead = await staff(t, "member");
  const { eventId } = await seedShow(t, lead);
  const storageId = await store(t, SNAP);
  await asUser(t, lead).action(api.showTemplates.attach, {
    target: { kind: "event", eventId },
    storageId,
    fileName: "x.snap",
  });
  await t.run(async (ctx) => {
    await ctx.storage.delete(storageId);
    await deleteEventRecord(ctx, eventId);
  });
  expect(await t.run(async (ctx) => ctx.db.get(eventId))).toBeNull();
});
