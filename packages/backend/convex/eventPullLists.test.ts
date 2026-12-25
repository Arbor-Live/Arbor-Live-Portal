// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { summarizeScaffoldReplacement } from "./eventPullLists";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function seedTypes(t: Test, names: string[]): Promise<Id<"inventoryTypes">[]> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const ids: Id<"inventoryTypes">[] = [];
    for (const name of names) {
      ids.push(
        await ctx.db.insert("inventoryTypes", {
          name,
          category: "sound",
          model: name,
          manualUrls: [],
          capabilities: [],
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    return ids;
  });
}

async function seedEvent(t: Test, withInvoiceFor?: Id<"inventoryTypes">[]) {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      title: "Pull list test",
      status: "ready",
      visibility: "internal",
      startAt: now + 86_400_000,
      endAt: now + 90_000_000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    });
    if (!withInvoiceFor) return { eventId };
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber: "ALINV-PULL01",
      status: "draft",
      issueDate: "2026-10-01",
      managerUserId: "manager",
      managerName: "Alex Manager",
      equipmentPricingMode: "subsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 0,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 0,
      subtotalUsd: 0,
      totalUsd: 0,
      clientApprovalStatus: "pending",
      createdAt: now,
      updatedAt: now,
    });
    for (const [order, typeId] of withInvoiceFor.entries()) {
      await ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "equipment_type",
        order,
        label: `Type ${order}`,
        quantity: 2,
        rateUsd: 10,
        amountUsd: 20,
        typeId,
        equipmentQuantityBasis: "total",
        createdAt: now,
        updatedAt: now,
      });
    }
    await ctx.db.patch(eventId, { invoiceId });
    return { eventId, invoiceId };
  });
}

async function rows(t: Test, eventId: Id<"events">) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(50),
  );
}

test("addItem adds one line without touching the others, and setQuantities patches only what it names", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic, cable] = await seedTypes(t, ["Mic", "Cable"]);
  const { eventId } = await seedEvent(t);

  const micRow = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: mic, quantityRequired: 2 },
  });
  const cableRow = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: cable, quantityRequired: 1, notes: "XLR" },
  });

  const summary = await staff.mutation(api.eventPullLists.setQuantities, {
    eventId,
    updates: [
      { id: micRow, quantityRequired: 5 },
      { id: micRow, quantityRequired: 6 },
    ],
  });

  expect(summary).toEqual({ totalLines: 2, totalPieces: 7 });
  const saved = await rows(t, eventId);
  expect(saved.find((row) => row._id === micRow)?.quantityRequired).toBe(6);
  const cableDoc = saved.find((row) => row._id === cableRow);
  expect(cableDoc).toMatchObject({ quantityRequired: 1, notes: "XLR", sortOrder: 1 });
});

test("setQuantities refuses a quantity under 1 and a line from another event", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic] = await seedTypes(t, ["Mic"]);
  const { eventId } = await seedEvent(t);
  const { eventId: otherEventId } = await seedEvent(t);
  const row = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: mic, quantityRequired: 2 },
  });

  await expect(
    staff.mutation(api.eventPullLists.setQuantities, { eventId, updates: [{ id: row, quantityRequired: 0 }] }),
  ).rejects.toThrow(/at least 1/);
  await expect(
    staff.mutation(api.eventPullLists.setQuantities, {
      eventId: otherEventId,
      updates: [{ id: row, quantityRequired: 3 }],
    }),
  ).rejects.toThrow(/not found/);
  expect((await rows(t, eventId))[0]?.quantityRequired).toBe(2);
});

test("setQuantities skips a line that was removed meanwhile and still saves the rest", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic, cable] = await seedTypes(t, ["Mic", "Cable"]);
  const { eventId } = await seedEvent(t);
  const gone = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: mic, quantityRequired: 2 },
  });
  const kept = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: cable, quantityRequired: 1 },
  });
  await staff.mutation(api.eventPullLists.removeItem, { id: gone });

  const summary = await staff.mutation(api.eventPullLists.setQuantities, {
    eventId,
    updates: [
      { id: gone, quantityRequired: 9 },
      { id: kept, quantityRequired: 3 },
    ],
  });

  expect(summary).toEqual({ totalLines: 1, totalPieces: 3 });
});

test("undoing a removed invoice line doesn't double it once the invoice was loaded again", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic] = await seedTypes(t, ["Mic"]);
  const { eventId } = await seedEvent(t, [mic!]);
  await staff.mutation(api.eventPullLists.scaffoldFromInvoice, { eventId });
  const [row] = await rows(t, eventId);
  await staff.mutation(api.eventPullLists.removeItem, { id: row!._id });
  await staff.mutation(api.eventPullLists.scaffoldFromInvoice, { eventId });

  await expect(
    staff.mutation(api.eventPullLists.addItem, {
      eventId,
      item: { lineKind: "type", typeId: mic, quantityRequired: 2, source: "invoice_type" },
    }),
  ).rejects.toThrow(/already on the list/);
  expect(await rows(t, eventId)).toHaveLength(1);
});

test("a removed line comes back with its quantity, source and notes through addItem", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic] = await seedTypes(t, ["Mic"]);
  const { eventId } = await seedEvent(t);
  const id = await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: {
      lineKind: "type",
      typeId: mic,
      quantityRequired: 4,
      source: "invoice_type",
      sourceInvoiceLineKey: "type:abc",
      notes: "Wireless",
      sortOrder: 3,
    },
  });
  await staff.mutation(api.eventPullLists.removeItem, { id });
  expect(await rows(t, eventId)).toHaveLength(0);

  await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: {
      lineKind: "type",
      typeId: mic,
      quantityRequired: 4,
      source: "invoice_type",
      sourceInvoiceLineKey: "type:abc",
      notes: "Wireless",
      sortOrder: 3,
    },
  });

  expect(await rows(t, eventId)).toMatchObject([
    { quantityRequired: 4, source: "invoice_type", sourceInvoiceLineKey: "type:abc", notes: "Wireless", sortOrder: 3 },
  ]);
});

test("getScaffoldPreview counts what Load from invoice replaces, keeps and resets", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const [mic, cable, stand] = await seedTypes(t, ["Mic", "Cable", "Stand"]);
  const { eventId } = await seedEvent(t, [mic!, cable!]);

  // Invoice says 2 of each. The list has the mic edited to 5 (with a note), the cable untouched,
  // and a stand somebody added by hand.
  await staff.mutation(api.eventPullLists.scaffoldFromInvoice, { eventId });
  const loaded = await rows(t, eventId);
  const micRow = loaded.find((row) => row.typeId === mic)!;
  await staff.mutation(api.eventPullLists.setQuantities, { eventId, updates: [{ id: micRow._id, quantityRequired: 5 }] });
  await t.run(async (ctx) => ctx.db.patch(micRow._id, { notes: "Wireless" }));
  await staff.mutation(api.eventPullLists.addItem, {
    eventId,
    item: { lineKind: "type", typeId: stand, quantityRequired: 3 },
  });

  const preview = await staff.query(api.eventPullLists.getScaffoldPreview, { eventId });

  expect(preview).toEqual({ replaced: 2, kept: 1, added: 2, quantityReset: 1, notesLost: 1 });

  await staff.mutation(api.eventPullLists.scaffoldFromInvoice, { eventId });
  const after = await rows(t, eventId);
  expect(after).toHaveLength(3);
  expect(after.find((row) => row.typeId === mic)?.quantityRequired).toBe(2);
  expect(after.find((row) => row.typeId === stand)?.quantityRequired).toBe(3);
});

test("getScaffoldPreview needs a linked invoice and Arbor staff", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { eventId } = await seedEvent(t);

  await expect(staff.query(api.eventPullLists.getScaffoldPreview, { eventId })).rejects.toThrow(/Link an invoice/);
});

test("summarizeScaffoldReplacement ignores hand-added lines and counts only differing keys", () => {
  const typeA = "typeA" as Id<"inventoryTypes">;
  const typeB = "typeB" as Id<"inventoryTypes">;
  const row = (typeId: Id<"inventoryTypes">, source: Doc<"eventPullListItems">["source"], qty: number) =>
    ({ typeId, lineKind: "type", source, quantityRequired: qty }) as Doc<"eventPullListItems">;
  const scaffold = [
    { lineKind: "type", typeId: typeA, label: "A", quantityRequired: 2, source: "invoice_type", sourceInvoiceLineKey: "a" },
    { lineKind: "type", typeId: typeB, label: "B", quantityRequired: 1, source: "invoice_type", sourceInvoiceLineKey: "b" },
  ] as Parameters<typeof summarizeScaffoldReplacement>[1];

  expect(
    summarizeScaffoldReplacement(
      [row(typeA, "invoice_type", 2), row(typeB, "invoice_type", 4), row(typeB, "manual", 9)],
      scaffold,
    ),
  ).toEqual({ replaced: 2, kept: 1, added: 2, quantityReset: 1, notesLost: 0 });
});

test("the pull-list functions refuse a caller outside Arbor's internal context", async () => {
  const t = makeTest();
  const [mic] = await seedTypes(t, ["Mic"]);
  const { eventId } = await seedEvent(t, [mic!]);
  const user = await createUser(t);
  const band = await createOrg(t, { type: "band" });
  await addMembership(t, user._id, band.organizationId, "member", true);
  await setActiveOrg(t, user._id, band.organizationId);
  const outsider = asUser(t, user);
  const itemId = await t.run(async (ctx) =>
    ctx.db.insert("eventPullListItems", {
      eventId,
      lineKind: "type",
      typeId: mic,
      label: "Mic",
      quantityRequired: 1,
      quantityPulled: 0,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );

  await expect(
    outsider.mutation(api.eventPullLists.addItem, {
      eventId,
      item: { lineKind: "type", typeId: mic, quantityRequired: 1 },
    }),
  ).rejects.toThrow(/Arbor internal organization context/);
  await expect(
    outsider.mutation(api.eventPullLists.setQuantities, { eventId, updates: [{ id: itemId, quantityRequired: 9 }] }),
  ).rejects.toThrow(/Arbor internal organization context/);
  await expect(outsider.query(api.eventPullLists.getScaffoldPreview, { eventId })).rejects.toThrow(
    /Arbor internal organization context/,
  );
  await expect(outsider.query(api.inventoryItems.listAssetIdAliases, {})).rejects.toThrow(
    /Arbor internal organization context/,
  );
  expect((await rows(t, eventId))[0]?.quantityRequired).toBe(1);
});
