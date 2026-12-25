// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { MAX_BULK_ITEMS } from "./inventoryBulk";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
  type TestUser,
} from "./test/setup.helpers";

async function seedType(t: Test): Promise<Id<"inventoryTypes">> {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("inventoryTypes", {
      name: "Microphone",
      category: "sound",
      model: "SM58",
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    }),
  );
}

async function seedLocation(t: Test, name: string): Promise<Id<"storageLocations">> {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("storageLocations", { name, path: name, createdAt: now, updatedAt: now }),
  );
}

async function seedItem(
  t: Test,
  typeId: Id<"inventoryTypes">,
  assetId: string,
  extra: Partial<{
    storageLocationId: Id<"storageLocations">;
    containedInAssetId: Id<"inventoryItems">;
    lifecycle: "active" | "in_repair" | "retired";
  }> = {},
): Promise<Id<"inventoryItems">> {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("inventoryItems", { assetId, typeId, createdAt: now, updatedAt: now, ...extra }),
  );
}

const arborOrgByTest = new WeakMap<Test, Promise<string>>();

/** One Arbor organization per test, so several staff members can share it. */
async function staffIn(t: Test, role: "admin" | "member"): Promise<TestUser> {
  const user = await createUser(t, { role });
  let orgId = arborOrgByTest.get(t);
  if (!orgId) {
    orgId = createOrg(t, { type: "arbor_internal" }).then((org) => org.organizationId);
    arborOrgByTest.set(t, orgId);
  }
  const organizationId = await orgId;
  await addMembership(t, user._id, organizationId, role === "admin" ? "org_admin" : "member", true);
  await setActiveOrg(t, user._id, organizationId);
  return user;
}

async function bandMember(t: Test): Promise<TestUser> {
  const user = await createUser(t);
  const band = await createOrg(t, { type: "band" });
  await addMembership(t, user._id, band.organizationId, "member", true);
  await setActiveOrg(t, user._id, band.organizationId);
  return user;
}

const doc = (t: Test, id: Id<"inventoryItems">) => t.run(async (ctx) => ctx.db.get(id));

test("moveMany files every selected unit in the location and reports where each came from", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const a = await seedItem(t, typeId, "A1", { storageLocationId: shelf });
  const b = await seedItem(t, typeId, "A2");

  const result = await staff.mutation(api.inventoryBulk.moveMany, { ids: [a, b], storageLocationId: rack });

  expect((await doc(t, a))?.storageLocationId).toBe(rack);
  expect((await doc(t, b))?.storageLocationId).toBe(rack);
  expect(result.skipped).toEqual([]);
  expect(result.moved).toEqual([
    { id: a, before: { storageLocationId: shelf }, after: { storageLocationId: rack } },
    { id: b, before: {}, after: { storageLocationId: rack } },
  ]);
});

test("moveMany takes a unit out of its case, but a case that moves in the same batch carries its contents", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const loneCase = await seedItem(t, typeId, "CASE-1", { storageLocationId: shelf });
  const inLoneCase = await seedItem(t, typeId, "MIC-1", { storageLocationId: shelf, containedInAssetId: loneCase });
  const movingCase = await seedItem(t, typeId, "CASE-2", { storageLocationId: shelf });
  const inMovingCase = await seedItem(t, typeId, "MIC-2", { storageLocationId: shelf, containedInAssetId: movingCase });

  await staff.mutation(api.inventoryBulk.moveMany, {
    ids: [inLoneCase, movingCase, inMovingCase],
    storageLocationId: rack,
  });

  const freed = await doc(t, inLoneCase);
  expect(freed?.containedInAssetId).toBeUndefined();
  expect(freed?.storageLocationId).toBe(rack);
  const carried = await doc(t, inMovingCase);
  expect(carried?.containedInAssetId).toBe(movingCase);
  expect(carried?.storageLocationId).toBe(rack);
  expect((await doc(t, loneCase))?.storageLocationId).toBe(shelf);
});

test("moveMany skips retired units with a reason and still moves the rest", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const live = await seedItem(t, typeId, "LIVE");
  const gone = await seedItem(t, typeId, "GONE", { lifecycle: "retired" });

  const result = await staff.mutation(api.inventoryBulk.moveMany, { ids: [live, gone], storageLocationId: rack });

  expect(result.moved.map((entry) => entry.id)).toEqual([live]);
  expect(result.skipped).toEqual([{ id: gone, reason: "GONE is retired. Reinstate it first." }]);
  expect((await doc(t, gone))?.storageLocationId).toBeUndefined();
});

test("moveMany refuses an empty batch", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const rack = await seedLocation(t, "Rack 2");

  await expect(staff.mutation(api.inventoryBulk.moveMany, { ids: [], storageLocationId: rack })).rejects.toThrow(
    /Pick at least one item/,
  );
});

test("moveMany refuses a batch past the cap and moves one at the cap", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const ids: Id<"inventoryItems">[] = [];
  for (let index = 0; index < MAX_BULK_ITEMS; index += 1) ids.push(await seedItem(t, typeId, `T${index}`));
  ids.push(await seedItem(t, typeId, "OVER"));

  await expect(staff.mutation(api.inventoryBulk.moveMany, { ids, storageLocationId: rack })).rejects.toThrow(
    new RegExp(`up to ${MAX_BULK_ITEMS} items`),
  );
  const result = await staff.mutation(api.inventoryBulk.moveMany, {
    ids: ids.slice(0, MAX_BULK_ITEMS),
    storageLocationId: rack,
  });
  expect(result.moved).toHaveLength(MAX_BULK_ITEMS);
});

test("moveMany is refused outside Arbor's internal context", async () => {
  const t = makeTest();
  const outsider = asUser(t, await bandMember(t));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const item = await seedItem(t, typeId, "A1");

  await expect(
    outsider.mutation(api.inventoryBulk.moveMany, { ids: [item], storageLocationId: rack }),
  ).rejects.toThrow(/Arbor internal organization context/);
  expect((await doc(t, item))?.storageLocationId).toBeUndefined();
});

test("putManyInContainer nests units, takes the container's location and refuses a cycle", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC");
  const bigCase = await seedItem(t, typeId, "BIG", { storageLocationId: shelf });
  await t.run(async (ctx) => ctx.db.patch(caseId, { containedInAssetId: bigCase }));

  const result = await staff.mutation(api.inventoryBulk.putManyInContainer, {
    ids: [mic, caseId, bigCase],
    containerId: caseId,
  });

  expect((await doc(t, mic))?.containedInAssetId).toBe(caseId);
  expect((await doc(t, mic))?.storageLocationId).toBe(shelf);
  expect(result.moved.map((entry) => entry.id)).toEqual([mic]);
  expect(result.skipped.map((entry) => entry.id).sort()).toEqual([caseId, bigCase].sort());
  expect((await doc(t, bigCase))?.containedInAssetId).toBeUndefined();
});

test("restorePlacement puts units back in their old place and case", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });

  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [mic], storageLocationId: rack });
  expect((await doc(t, mic))?.containedInAssetId).toBeUndefined();
  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([mic]);
  expect(undone.skipped).toEqual([]);
  expect((await doc(t, mic))?.containedInAssetId).toBe(caseId);
  expect((await doc(t, mic))?.storageLocationId).toBe(shelf);
});

test("moveScanned resolves a tag and files it", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const item = await seedItem(t, typeId, "41");

  const first = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "ALE-0041", storageLocationId: rack });
  expect(first).toMatchObject({ status: "moved", id: item, entry: { id: item, after: { storageLocationId: rack } } });
  const missing = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "ALE-9999", storageLocationId: rack });
  expect(missing).toEqual({ status: "not_found" });
});

test("moveScanned writes nothing and gives nothing to undo when the unit is already there", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const item = await seedItem(t, typeId, "41", { storageLocationId: rack });
  const stamp = (await doc(t, item))!.updatedAt;

  const again = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "41", storageLocationId: rack });

  expect(again).toMatchObject({ status: "already_there", id: item });
  expect("entry" in again).toBe(false);
  expect((await doc(t, item))?.updatedAt).toBe(stamp);
});

test("restorePlacement leaves a unit that was moved again since, and says so", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const van = await seedLocation(t, "Van");
  const first = await seedItem(t, typeId, "A1", { storageLocationId: shelf });
  const second = await seedItem(t, typeId, "A2", { storageLocationId: shelf });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [first, second], storageLocationId: rack });
  await staff.mutation(api.inventoryBulk.moveMany, { ids: [first], storageLocationId: van });

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([second]);
  expect(undone.skipped).toEqual([{ id: first, reason: "A1 was moved again since, so it stays where it is." }]);
  expect((await doc(t, first))?.storageLocationId).toBe(van);
  expect((await doc(t, second))?.storageLocationId).toBe(shelf);
});

test("restorePlacement leaves a unit that was retired or deleted since", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const retired = await seedItem(t, typeId, "R1", { storageLocationId: shelf });
  const deleted = await seedItem(t, typeId, "D1", { storageLocationId: shelf });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [retired, deleted], storageLocationId: rack });
  await t.run(async (ctx) => {
    await ctx.db.patch(retired, { lifecycle: "retired" });
    await ctx.db.delete(deleted);
  });

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([]);
  expect(undone.skipped.map((entry) => entry.id).sort()).toEqual([retired, deleted].sort());
  expect((await doc(t, retired))?.storageLocationId).toBe(rack);
});

test("restorePlacement doesn't nest a unit into a container that is retired now", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [mic], storageLocationId: rack });
  await t.run(async (ctx) => ctx.db.patch(caseId, { lifecycle: "retired" }));

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([mic]);
  const back = await doc(t, mic);
  expect(back?.containedInAssetId).toBeUndefined();
  expect(back?.storageLocationId).toBe(shelf);
});

test("restorePlacement brings back a case and its contents together, in either order", async () => {
  for (const reverse of [false, true]) {
    const t = makeTest();
    const staff = asUser(t, await staffIn(t, "member"));
    const typeId = await seedType(t);
    const shelf = await seedLocation(t, "Shelf A");
    const rack = await seedLocation(t, "Rack 2");
    const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
    const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });
    const { moved } = await staff.mutation(api.inventoryBulk.moveMany, {
      ids: [caseId, mic],
      storageLocationId: rack,
    });

    const entries = reverse ? [...moved].reverse() : moved;
    const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries });

    expect(undone.restored.sort()).toEqual([caseId, mic].sort());
    expect(undone.skipped).toEqual([]);
    expect((await doc(t, caseId))?.storageLocationId).toBe(shelf);
    const contents = await doc(t, mic);
    expect(contents?.containedInAssetId).toBe(caseId);
    expect(contents?.storageLocationId).toBe(shelf);
  }
});

test("putManyInContainer: a case refused as a cycle carries nothing, so its selected contents really move", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const bigCase = await seedItem(t, typeId, "BIG", { storageLocationId: shelf });
  const smallCase = await seedItem(t, typeId, "SMALL", { storageLocationId: shelf, containedInAssetId: bigCase });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: bigCase });

  const result = await staff.mutation(api.inventoryBulk.putManyInContainer, {
    ids: [bigCase, mic],
    containerId: smallCase,
  });

  expect(result.skipped.map((entry) => entry.id)).toEqual([bigCase]);
  expect(result.moved.map((entry) => entry.id)).toEqual([mic]);
  expect((await doc(t, mic))?.containedInAssetId).toBe(smallCase);
  expect((await doc(t, bigCase))?.containedInAssetId).toBeUndefined();
});

test("setManyInRepair is for Operations and admins, and reports only what changed", async () => {
  const t = makeTest();
  const typeId = await seedType(t);
  const ok = await seedItem(t, typeId, "OK");
  const already = await seedItem(t, typeId, "REP", { lifecycle: "in_repair" });
  const retired = await seedItem(t, typeId, "OLD", { lifecycle: "retired" });

  const plainStaff = asUser(t, await staffIn(t, "member"));
  await expect(
    plainStaff.mutation(api.inventoryLifecycle.setManyInRepair, { ids: [ok], inRepair: true }),
  ).rejects.toThrow(/do not have access/);
  expect((await doc(t, ok))?.lifecycle).toBeUndefined();

  const opsUser = await staffIn(t, "member");
  await setVerticals(t, opsUser._id, ["Operations"]);
  const ops = asUser(t, opsUser);
  const result = await ops.mutation(api.inventoryLifecycle.setManyInRepair, {
    ids: [ok, already, retired],
    inRepair: true,
  });

  expect(result.changed).toEqual([ok]);
  expect(result.skipped.map((entry) => entry.id).sort()).toEqual([already, retired].sort());
  expect((await doc(t, ok))?.lifecycle).toBe("in_repair");
  const history = await t.run(async (ctx) =>
    ctx.db
      .query("inventoryItemHistory")
      .withIndex("by_inventoryItemId_and_at", (q) => q.eq("inventoryItemId", ok))
      .take(5),
  );
  expect(history.map((entry) => entry.kind)).toEqual(["repair_started"]);

  await ops.mutation(api.inventoryLifecycle.setManyInRepair, { ids: result.changed, inRepair: false });
  expect((await doc(t, ok))?.lifecycle).toBe("active");
});

test("setManyInRepair refuses a batch past the cap", async () => {
  const t = makeTest();
  const typeId = await seedType(t);
  const admin = asUser(t, await staffIn(t, "admin"));
  const ids: Id<"inventoryItems">[] = [];
  for (let index = 0; index <= MAX_BULK_ITEMS; index += 1) ids.push(await seedItem(t, typeId, `R${index}`));

  await expect(admin.mutation(api.inventoryLifecycle.setManyInRepair, { ids, inRepair: true })).rejects.toThrow(
    new RegExp(`up to ${MAX_BULK_ITEMS} items`),
  );
});

test("putManyInContainer leaves a selected case's contents in it and moves the case", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const trunkShelf = await seedLocation(t, "Truck");
  const trunk = await seedItem(t, typeId, "TRUNK", { storageLocationId: trunkShelf });
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });

  const result = await staff.mutation(api.inventoryBulk.putManyInContainer, {
    ids: [mic, caseId],
    containerId: trunk,
  });

  expect((await doc(t, caseId))?.containedInAssetId).toBe(trunk);
  expect((await doc(t, mic))?.containedInAssetId).toBe(caseId);
  expect((await doc(t, mic))?.storageLocationId).toBe(trunkShelf);
  expect(result.skipped).toEqual([]);
  expect(result.moved.find((entry) => entry.id === mic)?.before.storageLocationId).toBe(shelf);
});

test("putManyInContainer keeps a unit's own location when the container has none, and undo restores it", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const bare = await seedItem(t, typeId, "BARE");
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf });

  const { moved } = await staff.mutation(api.inventoryBulk.putManyInContainer, { ids: [mic], containerId: bare });
  expect((await doc(t, mic))?.storageLocationId).toBe(shelf);
  expect((await doc(t, mic))?.containedInAssetId).toBe(bare);

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });
  expect(undone.restored).toEqual([mic]);
  const restored = await doc(t, mic);
  expect(restored?.containedInAssetId).toBeUndefined();
  expect(restored?.storageLocationId).toBe(shelf);
});

test("undoing a move out of a locationless case puts the unit back in the case on its own shelf", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const bare = await seedItem(t, typeId, "BARE");
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: bare });

  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [mic], storageLocationId: rack });
  await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  const back = await doc(t, mic);
  expect(back?.containedInAssetId).toBe(bare);
  expect(back?.storageLocationId).toBe(shelf);
});

test("moveScanned resolves a tag and files it", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const item = await seedItem(t, typeId, "41");

  const first = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "ALE-0041", storageLocationId: rack });
  expect(first).toMatchObject({ status: "moved", id: item, entry: { id: item, after: { storageLocationId: rack } } });
  const missing = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "ALE-9999", storageLocationId: rack });
  expect(missing).toEqual({ status: "not_found" });
});

test("moveScanned writes nothing and gives nothing to undo when the unit is already there", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const rack = await seedLocation(t, "Rack 2");
  const item = await seedItem(t, typeId, "41", { storageLocationId: rack });
  const stamp = (await doc(t, item))!.updatedAt;

  const again = await staff.mutation(api.inventoryBulk.moveScanned, { raw: "41", storageLocationId: rack });

  expect(again).toMatchObject({ status: "already_there", id: item });
  expect("entry" in again).toBe(false);
  expect((await doc(t, item))?.updatedAt).toBe(stamp);
});

test("restorePlacement leaves a unit that was moved again since, and says so", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const van = await seedLocation(t, "Van");
  const first = await seedItem(t, typeId, "A1", { storageLocationId: shelf });
  const second = await seedItem(t, typeId, "A2", { storageLocationId: shelf });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [first, second], storageLocationId: rack });
  await staff.mutation(api.inventoryBulk.moveMany, { ids: [first], storageLocationId: van });

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([second]);
  expect(undone.skipped).toEqual([{ id: first, reason: "A1 was moved again since, so it stays where it is." }]);
  expect((await doc(t, first))?.storageLocationId).toBe(van);
  expect((await doc(t, second))?.storageLocationId).toBe(shelf);
});

test("restorePlacement leaves a unit that was retired or deleted since", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const retired = await seedItem(t, typeId, "R1", { storageLocationId: shelf });
  const deleted = await seedItem(t, typeId, "D1", { storageLocationId: shelf });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [retired, deleted], storageLocationId: rack });
  await t.run(async (ctx) => {
    await ctx.db.patch(retired, { lifecycle: "retired" });
    await ctx.db.delete(deleted);
  });

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([]);
  expect(undone.skipped.map((entry) => entry.id).sort()).toEqual([retired, deleted].sort());
  expect((await doc(t, retired))?.storageLocationId).toBe(rack);
});

test("restorePlacement doesn't nest a unit into a container that is retired now", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });
  const { moved } = await staff.mutation(api.inventoryBulk.moveMany, { ids: [mic], storageLocationId: rack });
  await t.run(async (ctx) => ctx.db.patch(caseId, { lifecycle: "retired" }));

  const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });

  expect(undone.restored).toEqual([mic]);
  const back = await doc(t, mic);
  expect(back?.containedInAssetId).toBeUndefined();
  expect(back?.storageLocationId).toBe(shelf);
});

test("restorePlacement brings back a case and its contents together, in either order", async () => {
  for (const reverse of [false, true]) {
    const t = makeTest();
    const staff = asUser(t, await staffIn(t, "member"));
    const typeId = await seedType(t);
    const shelf = await seedLocation(t, "Shelf A");
    const rack = await seedLocation(t, "Rack 2");
    const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
    const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });
    const { moved } = await staff.mutation(api.inventoryBulk.moveMany, {
      ids: [caseId, mic],
      storageLocationId: rack,
    });

    const entries = reverse ? [...moved].reverse() : moved;
    const undone = await staff.mutation(api.inventoryBulk.restorePlacement, { entries });

    expect(undone.restored.sort()).toEqual([caseId, mic].sort());
    expect(undone.skipped).toEqual([]);
    expect((await doc(t, caseId))?.storageLocationId).toBe(shelf);
    const contents = await doc(t, mic);
    expect(contents?.containedInAssetId).toBe(caseId);
    expect(contents?.storageLocationId).toBe(shelf);
  }
});

test("putManyInContainer: a case refused as a cycle carries nothing, so its selected contents really move", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const bigCase = await seedItem(t, typeId, "BIG", { storageLocationId: shelf });
  const smallCase = await seedItem(t, typeId, "SMALL", { storageLocationId: shelf, containedInAssetId: bigCase });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: bigCase });

  const result = await staff.mutation(api.inventoryBulk.putManyInContainer, {
    ids: [bigCase, mic],
    containerId: smallCase,
  });

  expect(result.skipped.map((entry) => entry.id)).toEqual([bigCase]);
  expect(result.moved.map((entry) => entry.id)).toEqual([mic]);
  expect((await doc(t, mic))?.containedInAssetId).toBe(smallCase);
  expect((await doc(t, bigCase))?.containedInAssetId).toBeUndefined();
});

test("setManyInRepair is for Operations and admins, and reports only what changed", async () => {
  const t = makeTest();
  const typeId = await seedType(t);
  const ok = await seedItem(t, typeId, "OK");
  const already = await seedItem(t, typeId, "REP", { lifecycle: "in_repair" });
  const retired = await seedItem(t, typeId, "OLD", { lifecycle: "retired" });

  const plainStaff = asUser(t, await staffIn(t, "member"));
  await expect(
    plainStaff.mutation(api.inventoryLifecycle.setManyInRepair, { ids: [ok], inRepair: true }),
  ).rejects.toThrow(/do not have access/);
  expect((await doc(t, ok))?.lifecycle).toBeUndefined();

  const opsUser = await staffIn(t, "member");
  await setVerticals(t, opsUser._id, ["Operations"]);
  const ops = asUser(t, opsUser);
  const result = await ops.mutation(api.inventoryLifecycle.setManyInRepair, {
    ids: [ok, already, retired],
    inRepair: true,
  });

  expect(result.changed).toEqual([ok]);
  expect(result.skipped.map((entry) => entry.id).sort()).toEqual([already, retired].sort());
  expect((await doc(t, ok))?.lifecycle).toBe("in_repair");
  const history = await t.run(async (ctx) =>
    ctx.db
      .query("inventoryItemHistory")
      .withIndex("by_inventoryItemId_and_at", (q) => q.eq("inventoryItemId", ok))
      .take(5),
  );
  expect(history.map((entry) => entry.kind)).toEqual(["repair_started"]);

  await ops.mutation(api.inventoryLifecycle.setManyInRepair, { ids: result.changed, inRepair: false });
  expect((await doc(t, ok))?.lifecycle).toBe("active");
});

test("setManyInRepair refuses a batch past the cap", async () => {
  const t = makeTest();
  const typeId = await seedType(t);
  const admin = asUser(t, await staffIn(t, "admin"));
  const ids: Id<"inventoryItems">[] = [];
  for (let index = 0; index <= MAX_BULK_ITEMS; index += 1) ids.push(await seedItem(t, typeId, `R${index}`));

  await expect(admin.mutation(api.inventoryLifecycle.setManyInRepair, { ids, inRepair: true })).rejects.toThrow(
    new RegExp(`up to ${MAX_BULK_ITEMS} items`),
  );
});

test("putManyInContainer leaves a selected case's contents in it and moves the case", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const trunkShelf = await seedLocation(t, "Truck");
  const trunk = await seedItem(t, typeId, "TRUNK", { storageLocationId: trunkShelf });
  const caseId = await seedItem(t, typeId, "CASE", { storageLocationId: shelf });
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf, containedInAssetId: caseId });

  const result = await staff.mutation(api.inventoryBulk.putManyInContainer, {
    ids: [mic, caseId],
    containerId: trunk,
  });

  expect((await doc(t, caseId))?.containedInAssetId).toBe(trunk);
  expect((await doc(t, mic))?.containedInAssetId).toBe(caseId);
  expect((await doc(t, mic))?.storageLocationId).toBe(trunkShelf);
  expect(result.skipped).toEqual([]);
  expect(result.moved.find((entry) => entry.id === mic)?.before.storageLocationId).toBe(shelf);
});

test("putManyInContainer keeps a unit's own location when the container has none, and undo restores it", async () => {
  const t = makeTest();
  const staff = asUser(t, await staffIn(t, "member"));
  const typeId = await seedType(t);
  const shelf = await seedLocation(t, "Shelf A");
  const rack = await seedLocation(t, "Rack 2");
  const bare = await seedItem(t, typeId, "BARE");
  const mic = await seedItem(t, typeId, "MIC", { storageLocationId: shelf });

  const { moved } = await staff.mutation(api.inventoryBulk.putManyInContainer, { ids: [mic], containerId: bare });
  expect((await doc(t, mic))?.storageLocationId).toBe(shelf);

  await staff.mutation(api.inventoryBulk.moveMany, { ids: [mic], storageLocationId: rack });
  await staff.mutation(api.inventoryBulk.restorePlacement, { entries: moved });
  const restored = await doc(t, mic);
  expect(restored?.containedInAssetId).toBe(bare);
  expect(restored?.storageLocationId).toBe(shelf);
});
