// @vitest-environment edge-runtime
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { getEventArtists } from "./lib/eventArtists";
import { captureDayTemplates } from "./lib/eventGroupTemplates";
import { applyPositionTemplates } from "./lib/eventSeriesGeneration";
import { seedEvent, seedInvoice } from "./test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const BAND = "The Night Owls";

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function seedPosition(t: Test, eventId: Id<"events">, sortOrder: number, label?: string) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("eventArtistNeeds", { eventId, sortOrder, label, status: "open", createdAt: now, updatedAt: now }),
  );
}

async function storedLabels(t: Test, eventId: Id<"events">) {
  return await t.run(async (ctx) =>
    (
      await ctx.db
        .query("eventArtistNeeds")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(10)
    ).map((position) => position.label ?? null),
  );
}

/** The bill as the client and the public event page show it. */
async function clientBill(t: Test, eventId: Id<"events">) {
  return (await t.run(async (ctx) => getEventArtists(ctx, eventId))).map((artist) => [artist.kind, artist.name]);
}

type Staff = Awaited<ReturnType<typeof arborStaff>>;

async function lineupLabels(staff: Staff, eventId: Id<"events">) {
  return (await staff.query(api.eventArtistNeeds.getForEvent, { eventId })).slots.map((slot) => [
    slot.label,
    slot.filledBy[0]?.name ?? null,
  ]);
}

async function saveArtistLines(
  staff: Staff,
  invoiceId: Id<"invoices">,
  eventId: Id<"events">,
  lines: Array<{ label: string; organizationId?: string }>,
) {
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "manager",
    managerName: "Alex Manager",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: lines.map((line, order) => ({
      section: "artist" as const,
      order,
      quantity: 1,
      rateUsd: 500,
      eventId,
      ...line,
    })),
  });
}

test("a position opened from a quote line for a platform act isn't named after the act", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const band = await createOrg(t, { type: "band", name: BAND });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-LABEL01" });
  const eventId = await seedEvent(t, { invoiceId });

  await saveArtistLines(staff, invoiceId, eventId, [
    { label: BAND, organizationId: band.organizationId },
    { label: "Opener" },
  ]);

  // The act is booked on its position; a line with no act still names the one it opens.
  expect(await lineupLabels(staff, eventId)).toEqual([
    ["", BAND],
    ["Opener", null],
  ]);

  const [bandPosition, opener] = (await staff.query(api.eventArtistNeeds.getForEvent, { eventId })).slots;
  await staff.mutation(api.eventArtistNeeds.swapPositions, {
    eventId,
    needIdA: bandPosition!.needId,
    needIdB: opener!.needId,
  });

  expect(await clientBill(t, eventId)).toEqual([
    ["tba", "To be announced"],
    ["act", BAND],
  ]);
});

test("a position already named after its act loses the name when the act moves, and the quote line left on it keeps its own", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const band = await createOrg(t, { type: "band", name: BAND });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-LABEL02" });
  const eventId = await seedEvent(t, { invoiceId });
  const named = await seedPosition(t, eventId, 0, BAND);
  const headliner = await seedPosition(t, eventId, 1, "Headliner");
  await staff.mutation(api.eventBands.addParticipation, {
    eventId,
    organizationId: band.organizationId,
    role: "headliner",
    needId: named,
  });
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "artist",
      order: 0,
      label: "Artist TBD",
      quantity: 1,
      rateUsd: 400,
      amountUsd: 400,
      eventId,
      needId: headliner,
      createdAt: now,
      updatedAt: now,
    });
  });

  await staff.mutation(api.eventArtistNeeds.swapPositions, { eventId, needIdA: named, needIdB: headliner });

  expect(await storedLabels(t, eventId)).toEqual([null, "Headliner"]);
  // The open line moved onto the position the band left. It isn't renamed after the band.
  const line = await t.run(async (ctx) =>
    ctx.db
      .query("invoiceLineItems")
      .withIndex("by_needId", (q) => q.eq("needId", named))
      .first(),
  );
  expect(line?.label).toBe("Artist TBD");
});

test("booking an act into another position, or taking it off the bill, leaves no name behind", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const band = await createOrg(t, { type: "band", name: BAND });
  const eventId = await seedEvent(t);
  const first = await seedPosition(t, eventId, 0, BAND);
  const second = await seedPosition(t, eventId, 1, BAND.toUpperCase());
  const book = (needId: Id<"eventArtistNeeds">) =>
    staff.mutation(api.eventBands.addParticipation, {
      eventId,
      organizationId: band.organizationId,
      role: "headliner",
      needId,
    });

  await book(first);
  await book(second);
  expect(await storedLabels(t, eventId)).toEqual([null, BAND.toUpperCase()]);

  await staff.mutation(api.eventBands.removeParticipation, { eventId, organizationId: band.organizationId });
  expect(await storedLabels(t, eventId)).toEqual([null, null]);
});

test("an open position left with a moved act's name before this fix reads as unnamed", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const band = await createOrg(t, { type: "band", name: BAND });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-LABEL03" });
  const eventId = await seedEvent(t, { invoiceId });
  const left = await seedPosition(t, eventId, 0, BAND);
  const opener = await seedPosition(t, eventId, 1, "Opener");
  const current = await seedPosition(t, eventId, 2, "Headliner");
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: band.organizationId,
      role: "headliner",
      needId: current,
      createdAt: now,
      updatedAt: now,
    });
  });

  expect(await clientBill(t, eventId)).toEqual([
    ["tba", "To be announced"],
    ["tba", "Opener"],
    ["act", BAND],
  ]);
  expect(await lineupLabels(staff, eventId)).toEqual([
    ["", null],
    ["Opener", null],
    ["Headliner", BAND],
  ]);
  // The position's form still has the stored name, so staff can clear it.
  const { slots } = await staff.query(api.eventArtistNeeds.getForEvent, { eventId });
  expect(slots.map((slot) => slot.storedLabel)).toEqual([BAND, "Opener", "Headliner"]);
  const quoteEditor = await staff.query(api.eventArtistNeeds.listNeedStatusForEvents, { eventIds: [eventId] });
  expect(quoteEditor.map((row) => [row.needId, row.label])).toEqual([
    [left, ""],
    [opener, "Opener"],
    [current, "Headliner"],
  ]);
  // Reading changes nothing stored.
  expect(await storedLabels(t, eventId)).toEqual([BAND, "Opener", "Headliner"]);
});

test("copying a day's setup doesn't add a spare position to a day whose act came from the quote too", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const band = await createOrg(t, { type: "band", name: BAND });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-LABEL04" });
  const dayOne = await seedEvent(t, { invoiceId });
  const dayTwo = await seedEvent(t, { invoiceId });
  const line = { section: "artist" as const, label: BAND, quantity: 1, rateUsd: 500, organizationId: band.organizationId };
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "manager",
    managerName: "Alex Manager",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: [
      { ...line, order: 0, eventId: dayOne },
      { ...line, order: 1, eventId: dayTwo },
    ],
  });

  await t.run(async (ctx) => {
    const source = (await ctx.db.get(dayOne))!;
    const target = (await ctx.db.get(dayTwo))!;
    const parts = { schedule: false, crew: false, positions: true };
    const { positionTemplates } = await captureDayTemplates(ctx, source, parts, Date.now());
    await applyPositionTemplates(ctx, dayTwo, target.startAt, positionTemplates!, Date.now());
  });

  expect(await lineupLabels(staff, dayTwo)).toEqual([["", BAND]]);
});
