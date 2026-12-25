// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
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
} from "./test/setup.helpers";

async function seed() {
  const t = makeTest();
  const user = await createUser(t, { role: "member" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  const staff = asUser(t, user);

  const now = Date.now();
  const seeded = await t.run(async (ctx) => {
    const mkType = (name: string) =>
      ctx.db.insert("inventoryTypes", {
        name,
        category: "sound",
        model: name,
        manualUrls: [],
        capabilities: [],
        createdAt: now,
        updatedAt: now,
      });
    const micType = await mkType("SM58");
    const standType = await mkType("Mic stand");
    const extraType = await mkType("SM57");
    const shelf = await ctx.db.insert("storageLocations", {
      name: "Shelf A",
      path: "Warehouse > Shelf A",
      createdAt: now,
      updatedAt: now,
    });
    const mkItem = (assetId: string, typeId: Id<"inventoryTypes">, locationId?: Id<"storageLocations">) =>
      ctx.db.insert("inventoryItems", {
        assetId,
        typeId,
        storageLocationId: locationId,
        createdAt: now,
        updatedAt: now,
      });
    const mic1 = await mkItem("1", micType, shelf);
    const mic2 = await mkItem("2", micType, shelf);
    const stand1 = await mkItem("10", standType);
    const extra = await mkItem("99", extraType);
    const eventId = await ctx.db.insert("events", {
      title: "Dry Rental Test",
      status: "tentative",
      visibility: "internal",
      publicToken: `tok-${now}`,
      startAt: now + 86_400_000,
      endAt: now + 90_000_000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: "Dry Rental",
      rentalFulfillmentMode: "delivery",
      teamsInterested: [],
      createdAt: now,
      updatedAt: now,
    });
    const mkLine = (typeId: Id<"inventoryTypes">, label: string, quantityRequired: number, sortOrder: number) =>
      ctx.db.insert("eventPullListItems", {
        eventId,
        lineKind: "type",
        typeId,
        label,
        quantityRequired,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source: "manual",
        sortOrder,
        createdAt: now,
        updatedAt: now,
      });
    await mkLine(micType, "SM58", 2, 0);
    await mkLine(standType, "Mic stand", 1, 1);
    return { eventId, micType, standType, mic1, mic2, stand1, extra };
  });
  return { t, staff, ...seeded };
}

async function startedDelivery() {
  const ctx = await seed();
  await ctx.staff.mutation(api.eventRentalFulfillment.startOutbound, { eventId: ctx.eventId });
  return ctx;
}

async function deliveredWithTags() {
  const ctx = await startedDelivery();
  const { staff, eventId } = ctx;
  await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, { eventId, raw: "1" });
  await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, { eventId, raw: "2" });
  await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, { eventId, raw: "10" });
  await staff.mutation(api.eventRentalFulfillment.completeOutbound, { eventId });
  return ctx;
}

async function workspaceUnits(staff: Test, eventId: Id<"events">) {
  const ws = await staff.query(api.eventRentalFulfillment.getOutboundWorkspace, { eventId });
  return ws?.units ?? [];
}

describe("outbound scan", () => {
  test("flags a scan that isn't on the pull list as an extra and can be undone", async () => {
    const { staff, eventId, extra } = await startedDelivery();
    const result = await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, {
      eventId,
      raw: "99",
    });
    expect(result.addedToRental).toBe(true);
    expect(result.addedLabels).toEqual(["SM57"]);
    expect(result.unitIds).toHaveLength(1);

    for (const unitId of result.unitIds) {
      await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId });
    }
    const units = await workspaceUnits(staff, eventId);
    expect(units.some((unit) => unit.inventoryItemId === extra)).toBe(false);
  });

  test("a scan that matches the list is not flagged as an extra", async () => {
    const { staff, eventId } = await startedDelivery();
    const result = await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, {
      eventId,
      raw: "1",
    });
    expect(result.addedToRental).toBe(false);
    expect(result.addedLabels).toEqual([]);
    expect(result.checkedOffCount).toBe(1);
  });
});

describe("pick hints", () => {
  test("gives the usual shelf and candidate tags for each line", async () => {
    const { staff, micType, standType } = await startedDelivery();
    const hints = await staff.query(api.eventRentalFulfillment.getOutboundPickHints, {
      typeIds: [micType, standType],
    });
    const mic = hints.find((hint) => hint.typeId === micType);
    expect(mic?.locationPath).toBe("Warehouse > Shelf A");
    expect(mic?.tags).toEqual(["1", "2"]);
    const stand = hints.find((hint) => hint.typeId === standType);
    expect(stand?.locationPath).toBeNull();
    expect(stand?.tags).toEqual(["10"]);
  });
});

describe("leftovers", () => {
  test("scanning an item already settled as sent without a tag fills that unit instead of doubling up", async () => {
    const { staff, eventId } = await startedDelivery();
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingOutbound, {
      eventId,
      status: "no_tag",
    });
    const result = await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, {
      eventId,
      raw: "1",
    });
    expect(result.addedToRental).toBe(false);
    expect(result.checkedOffCount).toBe(1);
    const units = await workspaceUnits(staff, eventId);
    expect(units).toHaveLength(3);
    expect(units.filter((unit) => unit.assetId === "1")).toHaveLength(1);
  });

  test("a delivery completes with nothing scanned once the rest is sent without scanning", async () => {
    const { staff, eventId, t } = await startedDelivery();
    await expect(
      staff.mutation(api.eventRentalFulfillment.completeOutbound, { eventId }),
    ).rejects.toThrow(/unchecked/);

    const { resolvedCount } = await staff.mutation(api.eventRentalFulfillment.resolveRemainingOutbound, {
      eventId,
      status: "no_tag",
    });
    expect(resolvedCount).toBe(3);
    const done = await staff.mutation(api.eventRentalFulfillment.completeOutbound, { eventId });
    expect(done.rentedCount).toBe(3);

    const summary = await staff.query(api.eventRentalFulfillment.getFulfillmentSummary, { eventId });
    expect(summary.outboundCompleted).toBe(true);
    expect(summary.activeRentedCount).toBe(3);
    const units = await t.run((ctx) =>
      ctx.db
        .query("eventRentalUnits")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .collect(),
    );
    expect(units.every((unit) => unit.outboundStatus === "no_tag" && !unit.assetId)).toBe(true);
  });

  test("replace can record the substitute's tag, or skip it", async () => {
    const { staff, eventId } = await startedDelivery();
    const [first, second] = (await workspaceUnits(staff, eventId)).filter((unit) => unit.label === "SM58");

    const withTag = await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, {
      unitId: first!._id,
      raw: "2",
    });
    expect(withTag.assetId).toBe("2");
    const skipped = await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, {
      unitId: second!._id,
    });
    expect(skipped.assetId).toBeNull();

    const units = await workspaceUnits(staff, eventId);
    expect(units.find((unit) => unit._id === first!._id)).toMatchObject({
      outboundStatus: "replace",
      assetId: "2",
    });
    const swapped = await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, {
      unitId: (await workspaceUnits(staff, eventId)).find((unit) => unit.label === "Mic stand")!._id,
      raw: "99",
    });
    expect(swapped.assetId).toBe("99");
    expect(
      (await workspaceUnits(staff, eventId)).find((unit) => unit.assetId === "99")?.label,
    ).toBe("SM57");
    const bare = units.find((unit) => unit._id === second!._id);
    expect(bare?.outboundStatus).toBe("replace");
    expect(bare?.assetId).toBeUndefined();
  });

  test("undoing a replace gives back the pull-list label, and so does switching it to removed", async () => {
    const { staff, eventId } = await startedDelivery();
    const stand = (await workspaceUnits(staff, eventId)).find((unit) => unit.label === "Mic stand")!;
    await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, { unitId: stand._id, raw: "99" });
    expect((await workspaceUnits(staff, eventId)).find((unit) => unit._id === stand._id)?.label).toBe("SM57");

    await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: stand._id });
    const undone = (await workspaceUnits(staff, eventId)).find((unit) => unit._id === stand._id)!;
    expect(undone).toMatchObject({ label: "Mic stand", outboundStatus: "pending" });
    expect(undone.assetId).toBeUndefined();

    await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, { unitId: stand._id, raw: "99" });
    await staff.mutation(api.eventRentalFulfillment.setOutboundDisposition, {
      unitId: stand._id,
      status: "removed",
    });
    const removed = (await workspaceUnits(staff, eventId)).find((unit) => unit._id === stand._id)!;
    expect(removed).toMatchObject({ label: "Mic stand", outboundStatus: "removed" });
    expect(removed.assetId).toBeUndefined();
  });

  test("undoing a replace after the pull-list line is gone falls back to the unit's own type name", async () => {
    const { staff, t, eventId } = await startedDelivery();
    const stand = (await workspaceUnits(staff, eventId)).find((unit) => unit.label === "Mic stand")!;
    await staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, { unitId: stand._id, raw: "99" });
    await t.run(async (ctx) => {
      const unit = await ctx.db.get(stand._id);
      await ctx.db.delete(unit!.pullListItemId!);
    });
    await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: stand._id });
    const after = (await workspaceUnits(staff, eventId)).find((unit) => unit._id === stand._id)!;
    expect(after.label).toBe("Mic stand");
    expect(after.outboundStatus).toBe("pending");
  });

  test("setOutboundDisposition still accepts replace as an untagged replacement", async () => {
    const { staff, eventId } = await startedDelivery();
    const unit = (await workspaceUnits(staff, eventId))[0]!;
    await staff.mutation(api.eventRentalFulfillment.setOutboundDisposition, {
      unitId: unit._id,
      status: "replace",
    });
    const after = (await workspaceUnits(staff, eventId)).find((row) => row._id === unit._id)!;
    expect(after.outboundStatus).toBe("replace");
    expect(after.assetId).toBeUndefined();
    expect(after.inventoryItemId).toBeUndefined();
  });

  test("replace only applies to a unit that is still pending", async () => {
    const { staff, eventId } = await startedDelivery();
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingOutbound, {
      eventId,
      status: "removed",
    });
    const unit = (await workspaceUnits(staff, eventId))[0]!;
    await expect(
      staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, { unitId: unit._id }),
    ).rejects.toThrow(/Undo this item first/);
  });

  test("replace refuses a substitute that is already packed", async () => {
    const { staff, eventId } = await startedDelivery();
    await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, { eventId, raw: "1" });
    const pending = (await workspaceUnits(staff, eventId)).find(
      (unit) => unit.outboundStatus === "pending" && unit.label === "SM58",
    );
    await expect(
      staff.mutation(api.eventRentalFulfillment.replaceOutboundUnit, {
        unitId: pending!._id,
        raw: "1",
      }),
    ).rejects.toThrow(/already packed/);
  });
});

describe("late delivery add", () => {
  test("adds a forgotten item to a completed delivery, and it must come back on return", async () => {
    const { staff, eventId } = await deliveredWithTags();
    const added = await staff.mutation(api.eventRentalFulfillment.addToCompletedOutbound, {
      eventId,
      raw: "99",
    });
    expect(added.addedToRental).toBe(true);

    const rented = await staff.query(api.eventRentalFulfillment.listRentedEquipment, { eventId });
    expect(rented.map((unit) => unit.assetId).sort()).toEqual(["1", "10", "2", "99"]);

    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.units).toHaveLength(4);
  });

  test("an extra packed before completion can't be undone afterwards, one added after can", async () => {
    const { staff, eventId } = await startedDelivery();
    const early = await staff.mutation(api.eventRentalFulfillment.scanOutboundAsset, {
      eventId,
      raw: "99",
    });
    expect(early.addedToRental).toBe(true);
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingOutbound, {
      eventId,
      status: "no_tag",
    });
    await staff.mutation(api.eventRentalFulfillment.completeOutbound, { eventId });

    await expect(
      staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: early.unitId }),
    ).rejects.toThrow(/went out with the delivery/);

    const late = await staff.mutation(api.eventRentalFulfillment.addToCompletedOutbound, {
      eventId,
      raw: "1",
    });
    const rented = await staff.query(api.eventRentalFulfillment.listRentedEquipment, { eventId });
    expect(rented.find((unit) => unit._id === early.unitId)?.addedAfterCompletion).toBeUndefined();
    expect(rented.find((unit) => unit._id === late.unitId)?.addedAfterCompletion).toBe(true);

    await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: late.unitId });
    const after = await staff.query(api.eventRentalFulfillment.listRentedEquipment, { eventId });
    expect(after.some((unit) => unit._id === early.unitId)).toBe(true);
    expect(after.some((unit) => unit._id === late.unitId)).toBe(false);
  });

  test("a late extra can be undone, a listed unit cannot", async () => {
    const { staff, eventId } = await deliveredWithTags();
    const added = await staff.mutation(api.eventRentalFulfillment.addToCompletedOutbound, {
      eventId,
      raw: "99",
    });
    await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: added.unitId });
    const rented = await staff.query(api.eventRentalFulfillment.listRentedEquipment, { eventId });
    expect(rented).toHaveLength(3);
    await expect(
      staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: rented[0]!._id }),
    ).rejects.toThrow(/not in progress/);
  });

  test("a late extra can't be undone once the return has touched it", async () => {
    const { staff, t, eventId } = await deliveredWithTags();
    const added = await staff.mutation(api.eventRentalFulfillment.addToCompletedOutbound, {
      eventId,
      raw: "99",
    });
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });

    await staff.mutation(api.eventRentalFulfillment.scanReturnAsset, { eventId, raw: "99" });
    await expect(
      staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: added.unitId }),
    ).rejects.toThrow(/return status/);

    await staff.mutation(api.eventRentalFulfillment.undoReturnUnit, { unitId: added.unitId });
    const reportId = await t.run(async (ctx) => {
      const unit = await ctx.db.get(added.unitId);
      const now = Date.now();
      return await ctx.db.insert("damageReports", {
        inventoryItemId: unit!.inventoryItemId!,
        scope: "this_only",
        scopedItemIds: [],
        operability: "functional",
        severity: 1,
        status: "open",
        reportedByUserId: "test",
        reportedAt: now,
        updatedAt: now,
      });
    });
    await t.run((ctx) => ctx.db.patch(added.unitId, { damageReportId: reportId }));
    await expect(
      staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: added.unitId }),
    ).rejects.toThrow(/return status/);

    await t.run((ctx) => ctx.db.patch(added.unitId, { damageReportId: undefined }));
    await staff.mutation(api.eventRentalFulfillment.undoOutboundUnit, { unitId: added.unitId });
    const rented = await staff.query(api.eventRentalFulfillment.listRentedEquipment, { eventId });
    expect(rented).toHaveLength(3);
  });

  test("is refused once the return is completed", async () => {
    const { staff, eventId } = await deliveredWithTags();
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingReturn, {
      eventId,
      outcome: "came_back",
    });
    await staff.mutation(api.eventRentalFulfillment.completeReturn, { eventId });
    await expect(
      staff.mutation(api.eventRentalFulfillment.addToCompletedOutbound, { eventId, raw: "99" }),
    ).rejects.toThrow(/already completed/);
  });
});

describe("return", () => {
  test("bulk 'came back' covers untagged units and completes without a single scan", async () => {
    const { staff, eventId } = await startedDelivery();
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingOutbound, {
      eventId,
      status: "no_tag",
    });
    await staff.mutation(api.eventRentalFulfillment.completeOutbound, { eventId });
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });

    const { resolvedCount } = await staff.mutation(api.eventRentalFulfillment.resolveRemainingReturn, {
      eventId,
      outcome: "came_back",
      onlyUntagged: true,
    });
    expect(resolvedCount).toBe(3);
    const completedReturn = await staff.mutation(api.eventRentalFulfillment.completeReturn, { eventId });

    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.status).toBe("completed");
    expect(ws?.units.every((unit) => unit.returnStatus === "no_tag")).toBe(true);
    expect(completedReturn.missingCount).toBe(0);
    expect(ws?.missingUnits).toEqual([]);
  });

  test("scanning a unit already marked missing checks it in", async () => {
    const { staff, eventId } = await deliveredWithTags();
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    await staff.mutation(api.eventRentalFulfillment.resolveRemainingReturn, {
      eventId,
      outcome: "missing",
    });
    await staff.mutation(api.eventRentalFulfillment.scanReturnAsset, { eventId, raw: "1" });
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.units.find((unit) => unit.assetId === "1")?.returnStatus).toBe("scanned");
    expect(ws?.units.filter((unit) => unit.returnStatus === "missing")).toHaveLength(2);
  });

  test("onlyUntagged leaves tagged units for scanning", async () => {
    const { staff, eventId } = await deliveredWithTags();
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    const { resolvedCount } = await staff.mutation(api.eventRentalFulfillment.resolveRemainingReturn, {
      eventId,
      outcome: "came_back",
      onlyUntagged: true,
    });
    expect(resolvedCount).toBe(0);
  });

  test("damage can be reported on a unit that was already scanned in", async () => {
    const { staff, eventId, t } = await deliveredWithTags();
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    const scanned = await staff.mutation(api.eventRentalFulfillment.scanReturnAsset, {
      eventId,
      raw: "1",
    });
    const reportId = await t.run(async (ctx) => {
      const unit = await ctx.db.get(scanned.unitId);
      const now = Date.now();
      return await ctx.db.insert("damageReports", {
        inventoryItemId: unit!.inventoryItemId!,
        scope: "this_only",
        scopedItemIds: [],
        operability: "functional",
        severity: 1,
        status: "open",
        reportedByUserId: "test",
        reportedAt: now,
        updatedAt: now,
      });
    });
    await staff.mutation(api.eventRentalFulfillment.setReturnDisposition, {
      unitId: scanned.unitId,
      status: "damaged",
      damageReportId: reportId,
    });
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.units.find((unit) => unit._id === scanned.unitId)?.returnStatus).toBe("damaged");
  });
});

describe("missing units", () => {
  async function returnedWithOneMissing() {
    const ctx = await deliveredWithTags();
    const { staff, eventId } = ctx;
    await staff.mutation(api.eventRentalFulfillment.startReturn, { eventId });
    await staff.mutation(api.eventRentalFulfillment.scanReturnAsset, { eventId, raw: "1" });
    await staff.mutation(api.eventRentalFulfillment.scanReturnAsset, { eventId, raw: "10" });
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    const lost = ws!.units.find((unit) => unit.assetId === "2")!;
    await staff.mutation(api.eventRentalFulfillment.setReturnDisposition, {
      unitId: lost._id,
      status: "missing",
    });
    const completed = await staff.mutation(api.eventRentalFulfillment.completeReturn, { eventId });
    return { ...ctx, lost, completed };
  }

  test("a completed return lists its missing units and flags the item", async () => {
    const { staff, eventId, mic2, lost, completed } = await returnedWithOneMissing();
    expect(completed.missingCount).toBe(1);
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.missingUnits).toEqual([
      expect.objectContaining({ unitId: lost._id, assetId: "2", retired: false }),
    ]);
    const chip = await staff.query(api.eventRentalFulfillment.getMissingForItem, {
      inventoryItemId: mic2,
    });
    expect(chip).toMatchObject({ eventId, eventTitle: "Dry Rental Test" });
  });

  test("the chip clears when a late scan finds the unit", async () => {
    const { staff, eventId, mic2 } = await returnedWithOneMissing();
    const found = await staff.mutation(api.eventRentalFulfillment.lateCheckInReturnAsset, {
      eventId,
      raw: "2",
    });
    expect(found.checkedInCount).toBe(1);
    expect(
      await staff.query(api.eventRentalFulfillment.getMissingForItem, { inventoryItemId: mic2 }),
    ).toBeNull();
    await expect(
      staff.mutation(api.eventRentalFulfillment.lateCheckInReturnAsset, { eventId, raw: "2" }),
    ).rejects.toThrow(/already checked in/);
  });

  test("the chip clears when the unit is marked found without a scan", async () => {
    const { staff, mic2, lost } = await returnedWithOneMissing();
    await staff.mutation(api.eventRentalFulfillment.markMissingFound, { unitId: lost._id });
    expect(
      await staff.query(api.eventRentalFulfillment.getMissingForItem, { inventoryItemId: mic2 }),
    ).toBeNull();
  });

  test("the chip goes away when the unit is retired as lost", async () => {
    const { staff, t, eventId, mic2 } = await returnedWithOneMissing();
    await t.run((ctx) =>
      ctx.db.patch(mic2, {
        lifecycle: "retired",
        retirement: { reason: "lost", retiredAt: Date.now(), retiredByUserId: "test" },
      }),
    );
    expect(
      await staff.query(api.eventRentalFulfillment.getMissingForItem, { inventoryItemId: mic2 }),
    ).toBeNull();
    const ws = await staff.query(api.eventRentalFulfillment.getReturnWorkspace, { eventId });
    expect(ws?.missingUnits[0]?.retired).toBe(true);
  });

  test("a unit retired as lost can't be scanned or marked back in", async () => {
    const { staff, t, eventId, mic2, lost } = await returnedWithOneMissing();
    await t.run((ctx) =>
      ctx.db.patch(mic2, {
        lifecycle: "retired",
        retirement: { reason: "lost", retiredAt: Date.now(), retiredByUserId: "test" },
      }),
    );
    await expect(
      staff.mutation(api.eventRentalFulfillment.lateCheckInReturnAsset, { eventId, raw: "2" }),
    ).rejects.toThrow(/retired/);
    await expect(
      staff.mutation(api.eventRentalFulfillment.markMissingFound, { unitId: lost._id }),
    ).rejects.toThrow(/retired/);
  });

  test("an item that wasn't missing has no chip", async () => {
    const { staff, mic1 } = await returnedWithOneMissing();
    expect(
      await staff.query(api.eventRentalFulfillment.getMissingForItem, { inventoryItemId: mic1 }),
    ).toBeNull();
  });
});
