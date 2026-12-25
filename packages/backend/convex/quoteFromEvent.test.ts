// @vitest-environment edge-runtime
import { addPacificCalendarDays, pacificDateKey } from "@arbor/format";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MANAGER = { managerUserId: "manager", managerName: "Sam Staff" };

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function seedEvent(t: Test, fields: Partial<Doc<"events">> = {}) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("events", {
      title: "Spring Showcase",
      status: "tentative",
      visibility: "internal",
      startAt: now + 10 * DAY,
      endAt: now + 10 * DAY + 4 * HOUR,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
      ...fields,
    }),
  );
}

async function seedHost(t: Test, contacts: Array<{ firstName: string; email: string }>) {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const groupId = await ctx.db.insert("invoiceGroups", {
      name: "Stanford Jazz Society",
      type: "vso",
      equipmentPricingMode: "subsidized",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    const contactIds: Id<"invoiceContacts">[] = [];
    for (const contact of contacts) {
      contactIds.push(
        await ctx.db.insert("invoiceContacts", {
          groupId,
          firstName: contact.firstName,
          lastName: "Rivera",
          email: contact.email,
          phone: "650-555-0100",
          active: true,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    return { groupId, contactIds };
  });
}

async function seedInvoice(t: Test, fields: Partial<Doc<"invoices">> = {}) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("invoices", {
      invoiceNumber: `ALINV-${Math.random().toString(36).slice(2, 9).toUpperCase()}`,
      status: "draft",
      issueDate: "2026-10-01",
      managerUserId: "manager",
      managerName: "Sam Staff",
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
      ...fields,
    }),
  );
}

async function seedCrewLine(
  t: Test,
  invoiceId: Id<"invoices">,
  label: string,
  crewSource?: "manual" | "event" | "typed",
) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "crew",
      order: 0,
      label,
      quantity: 3,
      rateUsd: 25,
      amountUsd: 75,
      crewSource,
      createdAt: now,
      updatedAt: now,
    }),
  );
}

const eventOf = (t: Test, id: Id<"events">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const invoiceOf = (t: Test, id: Id<"invoices">) => t.run(async (ctx) => (await ctx.db.get(id))!);
const linesOf = (t: Test, invoiceId: Id<"invoices">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoiceId))
      .take(50),
  );
const extraLinksOf = (t: Test, eventId: Id<"events">) =>
  t.run(async (ctx) =>
    ctx.db
      .query("eventInvoiceLinks")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(50),
  );

/** The fields a "create the quote from here" draft starts with, whatever it bills. */
function draftDefaults(invoice: Doc<"invoices">) {
  return {
    status: invoice.status,
    issueDate: invoice.issueDate,
    crewRateMode: invoice.crewRateMode,
    discountType: invoice.discountType,
    discountValue: invoice.discountValue,
    discountAmountUsd: invoice.discountAmountUsd,
    clientApprovalStatus: invoice.clientApprovalStatus,
    hasClientLink: Boolean(invoice.publicApprovalToken && invoice.publicApprovalTokenExpiresAt),
    managerName: invoice.managerName,
  };
}

test("a quote created from an event starts like a series quote and fills from the same link", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const eventId = await seedEvent(t);
  const { blockId, needId } = await t.run(async (ctx) => {
    const event = (await ctx.db.get(eventId))!;
    const blockId = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "setup",
      label: "Load-in",
      dayIndex: 0,
      startsAt: event.startAt - 2 * HOUR,
      endsAt: event.startAt,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      scheduleBlockId: blockId,
      role: "Sound",
      startsAt: event.startAt - 2 * HOUR,
      endsAt: event.startAt,
      hours: 2,
      postedToExpense: false,
      createdAt: now,
      updatedAt: now,
    });
    const needId = await ctx.db.insert("eventArtistNeeds", {
      eventId,
      label: "Headliner",
      status: "open",
      price: { pricingMode: "fixed_total", totalUsd: 500 },
      createdAt: now,
      updatedAt: now,
    });
    return { blockId, needId };
  });
  const band = await createOrg(t, { type: "band" });
  await staff.mutation(api.eventBands.addParticipation, {
    eventId,
    organizationId: band.organizationId,
    role: "headliner",
    needId,
  });

  const seriesId = await t.run(async (ctx) =>
    ctx.db.insert("eventSeries", {
      kind: "recurring",
      title: "Friday Jams",
      status: "active",
      anchorStartAt: now + 20 * DAY,
      anchorEndAt: now + 20 * DAY + 2 * HOUR,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const fromSeries = await staff.mutation(api.invoices.createDraftForSeries, { seriesId, ...MANAGER });
  const fromEvent = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  expect(draftDefaults(await invoiceOf(t, fromEvent.id))).toEqual(
    draftDefaults(await invoiceOf(t, fromSeries.id)),
  );
  // The draft is the event's invoice, so the editor's link queries return what
  // it builds crew and lineup lines from, as they do on a series quote.
  expect((await eventOf(t, eventId)).invoiceId).toBe(fromEvent.id);
  const linked = await staff.query(api.events.getByInvoiceId, { invoiceId: fromEvent.id });
  expect(linked?.linkedEvents.map((day) => day._id)).toEqual([eventId]);
  expect(linked?.blocks.map((block) => block._id)).toContain(blockId);
  expect(linked?.shifts.map((shift) => shift.role)).toEqual(["Sound"]);
  const performers = await staff.query(api.eventBands.listPerformersForEvents, { eventIds: [eventId] });
  expect(performers.map((row) => [row.needId, row.price?.totalUsd])).toEqual([[needId, 500]]);
});

test("the quote takes its host, contact, due date and pull-list gear from the event", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const { groupId, contactIds } = await seedHost(t, [{ firstName: "Jordan", email: "jordan@client.test" }]);
  const eventId = await seedEvent(t, { hostGroupId: groupId, host: "Stanford Jazz Society" });
  const { typeId, pullRowIds } = await t.run(async (ctx) => {
    const typeId = await ctx.db.insert("inventoryTypes", {
      name: "QSC K12",
      category: "speakers",
      model: "K12.2",
      subsidizedRentalPriceUsd: 20,
      nonSubsidizedRentalPriceUsd: 40,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    const pullRowIds: Id<"eventPullListItems">[] = [];
    for (const quantityRequired of [2, 1]) {
      pullRowIds.push(
        await ctx.db.insert("eventPullListItems", {
          eventId,
          lineKind: "type",
          typeId,
          label: "QSC K12",
          quantityRequired,
          quantityPulled: 0,
          quantityCheckedOut: 0,
          source: "manual",
          sortOrder: pullRowIds.length,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    return { typeId, pullRowIds };
  });

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  const event = await eventOf(t, eventId);
  const invoice = await invoiceOf(t, id);
  expect(invoice).toMatchObject({
    groupId,
    clientGroupName: "Stanford Jazz Society",
    clientGroupType: "vso",
    equipmentPricingMode: "subsidized",
    contactId: contactIds[0],
    clientContactName: "Jordan Rivera",
    clientEmail: "jordan@client.test",
    dueDate: pacificDateKey(addPacificCalendarDays(event.startAt, 30)),
    equipmentSubtotalUsd: 60,
    totalUsd: 60,
  });
  expect(event.hostGroupId).toBe(groupId);
  // Both rows for the speaker bill as one line at the host's rate.
  expect(await linesOf(t, id)).toMatchObject([
    { section: "equipment_type", typeId, quantity: 3, rateUsd: 20, amountUsd: 60 },
  ]);
  // The rows follow the quote now, so the pull list reads as in sync with it.
  const rows = await t.run(async (ctx) => Promise.all(pullRowIds.map((rowId) => ctx.db.get(rowId))));
  expect(rows.map((row) => row?.source)).toEqual(["invoice_type", "invoice_type"]);
  expect(await staff.query(api.eventPullLists.getInvoiceSyncStatus, { eventId })).toMatchObject({
    hasInvoice: true,
    inSync: true,
  });
});

test("a host with several contacts leaves the contact for staff to pick", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { groupId } = await seedHost(t, [
    { firstName: "Jordan", email: "jordan@client.test" },
    { firstName: "Casey", email: "casey@client.test" },
  ]);
  const eventId = await seedEvent(t, { hostGroupId: groupId });

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  const invoice = await invoiceOf(t, id);
  expect(invoice.groupId).toBe(groupId);
  expect(invoice.contactId).toBeUndefined();
  expect(invoice.clientEmail).toBeUndefined();
});

test("a multi-day booking's quote links every day and is due 30 days after the first", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const dayTwoStart = now + 11 * DAY;
  const dayOneStart = now + 10 * DAY;
  const groupId = await t.run(async (ctx) =>
    ctx.db.insert("eventSeries", {
      kind: "multi_day",
      title: "Frost Fest",
      status: "active",
      anchorStartAt: dayOneStart,
      anchorEndAt: dayOneStart + 4 * HOUR,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const dayTwo = await seedEvent(t, {
    title: "Frost Fest — Day 2",
    startAt: dayTwoStart,
    endAt: dayTwoStart + 4 * HOUR,
    seriesId: groupId,
    occurrenceIndex: 1,
  });
  const dayOne = await seedEvent(t, {
    title: "Frost Fest — Day 1",
    startAt: dayOneStart,
    endAt: dayOneStart + 4 * HOUR,
    seriesId: groupId,
    occurrenceIndex: 0,
  });

  const result = await staff.mutation(api.invoices.createDraftForEvent, { eventId: dayTwo, ...MANAGER });

  expect(result.linkedEventIds).toEqual([dayOne, dayTwo]);
  for (const day of [dayOne, dayTwo]) {
    expect(await eventOf(t, day)).toMatchObject({ invoiceId: result.id, seriesId: groupId });
  }
  expect((await t.run(async (ctx) => ctx.db.get(groupId)))?.invoiceId).toBe(result.id);
  expect((await invoiceOf(t, result.id)).dueDate).toBe(
    pacificDateKey(addPacificCalendarDays(dayOneStart, 30)),
  );
});

test("an event that already has an invoice, or belongs to a series, gets no second quote", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const invoiceId = await seedInvoice(t);
  const billed = await seedEvent(t, { invoiceId });
  await expect(
    staff.mutation(api.invoices.createDraftForEvent, { eventId: billed, ...MANAGER }),
  ).rejects.toThrow(/already has an invoice/);

  const seriesId = await t.run(async (ctx) =>
    ctx.db.insert("eventSeries", {
      kind: "recurring",
      title: "Friday Jams",
      status: "active",
      anchorStartAt: now + DAY,
      anchorEndAt: now + DAY + HOUR,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const occurrence = await seedEvent(t, { seriesId, occurrenceIndex: 0 });
  await expect(
    staff.mutation(api.invoices.createDraftForEvent, { eventId: occurrence, ...MANAGER }),
  ).rejects.toThrow(/series shares one invoice/);
});

const crewSources = async (t: Test, invoiceId: Id<"invoices">) =>
  Object.fromEntries((await linesOf(t, invoiceId)).map((line) => [line.label, line.crewSource]));

test("unlinking and relinking on the Billing tab never turns schedule lines into hand-added ones", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t);
  // A quote saved before sources were recorded: its schedule line has none.
  await seedCrewLine(t, invoiceId, "Load-in — Sound (Open slot)");
  await seedCrewLine(t, invoiceId, "Late strike", "manual");
  await seedCrewLine(t, invoiceId, "Stage manager", "typed");
  const eventId = await seedEvent(t, { invoiceId });

  await staff.mutation(api.events.update, { id: eventId, invoiceId: null, additionalInvoiceIds: [] });
  const afterUnlink = {
    "Load-in — Sound (Open slot)": "event",
    "Late strike": "manual",
    "Stage manager": "typed",
  };
  expect(await crewSources(t, invoiceId)).toEqual(afterUnlink);

  // Linked again, the schedule line is still one the editor rebuilds, so the
  // schedule is billed once. Typed and hand-added lines are untouched.
  await staff.mutation(api.events.update, { id: eventId, invoiceId, additionalInvoiceIds: [] });
  expect(await crewSources(t, invoiceId)).toEqual(afterUnlink);
  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId });
  await staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId, as: "day" });
  expect(Object.values(await crewSources(t, invoiceId))).not.toContain(undefined);
  expect((await linesOf(t, invoiceId)).filter((line) => line.crewSource === "manual")).toHaveLength(1);
});

test("taking the last event off an unsent draft removes its schedule crew lines and keeps typed ones", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t, { crewSubtotalUsd: 150, subtotalUsd: 150, totalUsd: 150 });
  await seedCrewLine(t, invoiceId, "Load-in — Sound (Open slot)", "event");
  await seedCrewLine(t, invoiceId, "Stage manager", "typed");
  const eventId = await seedEvent(t, { invoiceId });

  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId });

  expect((await eventOf(t, eventId)).invoiceId).toBeUndefined();
  expect(await crewSources(t, invoiceId)).toEqual({ "Stage manager": "typed" });
  expect(await invoiceOf(t, invoiceId)).toMatchObject({ crewSubtotalUsd: 75, totalUsd: 75 });
});

test("a quote the client can see keeps its lines when its event is taken off", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t, {
    clientReviewReadyAt: Date.now(),
    crewSubtotalUsd: 75,
    subtotalUsd: 75,
    totalUsd: 75,
  });
  await seedCrewLine(t, invoiceId, "Load-in — Sound (Open slot)");
  const eventId = await seedEvent(t, { invoiceId });

  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId });

  // Marked for rebuilding, not removed: the client's quote changes only on Save.
  expect(await crewSources(t, invoiceId)).toEqual({ "Load-in — Sound (Open slot)": "event" });
  expect((await invoiceOf(t, invoiceId)).totalUsd).toBe(75);
});

test("a booking's gear is billed only when every day's pull list matches", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const typeId = await t.run(async (ctx) =>
    ctx.db.insert("inventoryTypes", {
      name: "Mixer",
      category: "mixers",
      model: "X32",
      nonSubsidizedRentalPriceUsd: 50,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    }),
  );
  async function seedBooking(quantities: number[]) {
    return await t.run(async (ctx) => {
      const groupId = await ctx.db.insert("eventSeries", {
        kind: "multi_day",
        title: "Frost Fest",
        status: "active",
        anchorStartAt: now + 10 * DAY,
        anchorEndAt: now + 10 * DAY + 4 * HOUR,
        timezone: "America/Los_Angeles",
        requiresShowWindow: false,
        createdAt: now,
        updatedAt: now,
      });
      const eventIds: Id<"events">[] = [];
      for (const [index, quantityRequired] of quantities.entries()) {
        const eventId = await ctx.db.insert("events", {
          title: `Frost Fest — Day ${index + 1}`,
          status: "tentative",
          visibility: "internal",
          startAt: now + (10 + index) * DAY,
          endAt: now + (10 + index) * DAY + 4 * HOUR,
          timezone: "America/Los_Angeles",
          spansMultipleDays: false,
          setupOnly: false,
          strikeOnly: false,
          requiresShowWindow: false,
          seriesId: groupId,
          occurrenceIndex: index,
          createdAt: now,
          updatedAt: now,
        });
        eventIds.push(eventId);
        if (quantityRequired > 0) {
          await ctx.db.insert("eventPullListItems", {
            eventId,
            lineKind: "type",
            typeId,
            label: "Mixer",
            quantityRequired,
            quantityPulled: 0,
            quantityCheckedOut: 0,
            source: "manual",
            sortOrder: 0,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      return eventIds;
    });
  }
  const pullSources = (eventIds: Id<"events">[]) =>
    t.run(async (ctx) => {
      const sources: string[] = [];
      for (const eventId of eventIds) {
        const rows = await ctx.db
          .query("eventPullListItems")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(10);
        sources.push(...rows.map((row) => row.source));
      }
      return sources;
    });

  // One mixer on Day 1 only: an even split would ask each day for none, so
  // the lists stay hand-entered and the quote starts without equipment.
  const uneven = await seedBooking([1, 0]);
  const unevenQuote = await staff.mutation(api.invoices.createDraftForEvent, { eventId: uneven[0]!, ...MANAGER });
  expect(await linesOf(t, unevenQuote.id)).toEqual([]);
  expect(await pullSources(uneven)).toEqual(["manual"]);

  const even = await seedBooking([1, 1]);
  const evenQuote = await staff.mutation(api.invoices.createDraftForEvent, { eventId: even[0]!, ...MANAGER });
  expect(await linesOf(t, evenQuote.id)).toMatchObject([
    { section: "equipment_type", typeId, quantity: 2, amountUsd: 100 },
  ]);
  expect(await pullSources(even)).toEqual(["invoice_type", "invoice_type"]);
  for (const eventId of even) {
    expect(await staff.query(api.eventPullLists.getInvoiceSyncStatus, { eventId })).toMatchObject({
      inSync: true,
    });
  }
});

test("billing a second event as a day of the booking groups the two days", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const invoiceId = await seedInvoice(t);
  const first = await seedEvent(t, { invoiceId, title: "Gala — Friday" });
  const second = await seedEvent(t, {
    title: "Gala — Saturday",
    startAt: now + 11 * DAY,
    endAt: now + 11 * DAY + 4 * HOUR,
  });

  // Forming a booking takes the caller's explicit choice.
  await expect(
    staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId: second, as: "day" }),
  ).rejects.toThrow(/already bills another event/);
  expect((await eventOf(t, second)).invoiceId).toBeUndefined();
  await staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId: second, as: "day", joinBooking: true });

  const [dayOne, dayTwo] = [await eventOf(t, first), await eventOf(t, second)];
  expect(dayTwo.invoiceId).toBe(invoiceId);
  expect(dayOne.seriesId).toBeDefined();
  expect(dayTwo.seriesId).toBe(dayOne.seriesId);
  expect([dayOne.occurrenceIndex, dayTwo.occurrenceIndex]).toEqual([0, 1]);
  expect(await extraLinksOf(t, second)).toEqual([]);
});

test("keeping the second event separate adds the quote as an extra invoice and forms no booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t);
  const first = await seedEvent(t, { invoiceId, title: "Gala — Friday" });
  const fromEditor = await seedEvent(t, { title: "Afterparty" });
  const fromBillingTab = await seedEvent(t, { title: "Brunch" });

  await staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId: fromEditor, as: "extra" });
  // The Billing tab's "separate event" choice saves no primary with the extra.
  await staff.mutation(api.events.update, {
    id: fromBillingTab,
    invoiceId: null,
    additionalInvoiceIds: [invoiceId],
  });

  for (const eventId of [fromEditor, fromBillingTab]) {
    const event = await eventOf(t, eventId);
    expect(event.invoiceId).toBeUndefined();
    expect(event.seriesId).toBeUndefined();
    expect((await extraLinksOf(t, eventId)).map((link) => link.invoiceId)).toEqual([invoiceId]);
  }
  expect((await eventOf(t, first)).seriesId).toBeUndefined();
  expect(
    (await staff.query(api.invoices.listPrimaryEvents, { id: invoiceId })).map((event) => event._id),
  ).toEqual([first]);

  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId: fromEditor });
  expect(await extraLinksOf(t, fromEditor)).toEqual([]);
});

test("an event billed elsewhere joins a quote only as an extra invoice, up to 12", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const ownInvoice = await seedInvoice(t);
  const eventId = await seedEvent(t, { invoiceId: ownInvoice });
  const quote = await seedInvoice(t);

  await expect(
    staff.mutation(api.invoices.linkEvent, { id: quote, eventId, as: "day" }),
  ).rejects.toThrow(/already bills through/);

  for (let index = 0; index < 12; index += 1) {
    await staff.mutation(api.invoices.linkEvent, { id: await seedInvoice(t), eventId, as: "extra" });
  }
  await expect(
    staff.mutation(api.invoices.linkEvent, { id: quote, eventId, as: "extra" }),
  ).rejects.toThrow(/Additional invoices max 12, got 13/);
});

test("taking a day off a quote in the editor reshapes the booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const invoiceId = await seedInvoice(t);
  const first = await seedEvent(t, { title: "Gala — Friday" });
  const second = await seedEvent(t, {
    title: "Gala — Saturday",
    startAt: now + 11 * DAY,
    endAt: now + 11 * DAY + 4 * HOUR,
  });
  await staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId: first, as: "day" });
  await staff.mutation(api.invoices.linkEvent, { id: invoiceId, eventId: second, as: "day", joinBooking: true });
  expect((await eventOf(t, first)).seriesId).toBeDefined();

  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId: second });

  expect((await eventOf(t, second)).invoiceId).toBeUndefined();
  // One day left: it is a plain event again.
  expect((await eventOf(t, first)).seriesId).toBeUndefined();
  expect((await eventOf(t, second)).seriesId).toBeUndefined();
});

test("an approved quote that bills equipment per day, or a final invoice, keeps its days", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const approved = await seedInvoice(t, { clientApprovalStatus: "approved", approvedAt: now });
  await t.run(async (ctx) =>
    ctx.db.insert("invoiceLineItems", {
      invoiceId: approved,
      section: "equipment_type",
      order: 0,
      label: "Mixer",
      quantity: 1,
      rateUsd: 100,
      amountUsd: 100,
      equipmentQuantityBasis: "per_occurrence",
      createdAt: now,
      updatedAt: now,
    }),
  );
  const billedDay = await seedEvent(t, { invoiceId: approved });
  const newDay = await seedEvent(t, { title: "Second day" });

  await expect(
    staff.mutation(api.invoices.linkEvent, { id: approved, eventId: newDay, as: "day", joinBooking: true }),
  ).rejects.toThrow(/would change the approved total/);
  await expect(
    staff.mutation(api.invoices.unlinkEvent, { id: approved, eventId: billedDay }),
  ).rejects.toThrow(/would change the approved total/);
  expect((await eventOf(t, newDay)).invoiceId).toBeUndefined();
  expect((await eventOf(t, billedDay)).invoiceId).toBe(approved);
  // An extra invoice doesn't count as a day, so it stays allowed.
  await staff.mutation(api.invoices.linkEvent, { id: approved, eventId: newDay, as: "extra" });

  const finalInvoice = await seedInvoice(t, {
    clientApprovalStatus: "approved",
    approvedAt: now,
    billingFinalizedAt: now,
  });
  await expect(
    staff.mutation(api.invoices.linkEvent, { id: finalInvoice, eventId: await seedEvent(t), as: "day" }),
  ).rejects.toThrow(/final invoice/);
});

test("a hash never gets a quote", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const hash = await seedEvent(t, { hashingEnabled: true });

  await expect(
    staff.mutation(api.invoices.createDraftForEvent, { eventId: hash, ...MANAGER }),
  ).rejects.toThrow(/hash can't have an invoice/);
  await expect(
    staff.mutation(api.invoices.linkEvent, { id: await seedInvoice(t), eventId: hash, as: "extra" }),
  ).rejects.toThrow(/hash can't have an invoice/);
});

test("a quote with no host takes the linked event's, and every day on it follows", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const { groupId } = await seedHost(t, [{ firstName: "Jordan", email: "jordan@client.test" }]);
  const invoiceId = await seedInvoice(t);
  const hostless = await seedEvent(t, { invoiceId, title: "Gala — Friday" });
  const hosted = await seedEvent(t, {
    title: "Gala — Saturday",
    hostGroupId: groupId,
    host: "Stanford Jazz Society",
    startAt: now + 11 * DAY,
    endAt: now + 11 * DAY + 4 * HOUR,
  });

  const result = await staff.mutation(api.invoices.linkEvent, {
    id: invoiceId,
    eventId: hosted,
    as: "day",
    joinBooking: true,
  });

  expect(result.eventHostGroupId).toBe(groupId);
  expect(await invoiceOf(t, invoiceId)).toMatchObject({ groupId, clientGroupName: "Stanford Jazz Society" });
  for (const eventId of [hostless, hosted]) {
    expect((await eventOf(t, eventId)).hostGroupId).toBe(groupId);
  }
});

const pullRowsOf = (t: Test, eventId: Id<"events">) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("eventPullListItems")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(20)
    ).map((row) => ({ label: row.label, quantityRequired: row.quantityRequired, source: row.source })),
  );

async function seedGear(t: Test, eventId: Id<"events">, name: string, quantityRequired: number) {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const typeId = await ctx.db.insert("inventoryTypes", {
      name,
      category: "consoles",
      model: "M32",
      nonSubsidizedRentalPriceUsd: 50,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("eventPullListItems", {
      eventId,
      lineKind: "type",
      typeId,
      label: name,
      quantityRequired,
      quantityPulled: 0,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    });
    return typeId;
  });
}

for (const route of ["the quote editor", "the event Billing tab"] as const) {
  test(`a quote made on day 1 keeps both days' pull lists as typed when day 2 joins from ${route}`, async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const now = Date.now();
    const dayOne = await seedEvent(t, { title: "Gala — Friday" });
    const dayTwo = await seedEvent(t, {
      title: "Gala — Saturday",
      startAt: now + 11 * DAY,
      endAt: now + 11 * DAY + 4 * HOUR,
    });
    const consoleId = await seedGear(t, dayOne, "Console", 1);
    await seedGear(t, dayTwo, "Wedge", 4);

    const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId: dayOne, ...MANAGER });
    expect(await pullRowsOf(t, dayOne)).toEqual([
      { label: "Console", quantityRequired: 1, source: "invoice_type" },
    ]);

    if (route === "the quote editor") {
      const result = await staff.mutation(api.invoices.linkEvent, {
        id,
        eventId: dayTwo,
        as: "day",
        joinBooking: true,
      });
      expect(result.gearLeftAlone).toBe(true);
    } else {
      await staff.mutation(api.events.update, { id: dayTwo, invoiceId: id, additionalInvoiceIds: [] });
    }

    // Split across two days, the console would round down to none and the next
    // sync would delete its row. It is a hand-entered row again instead.
    expect(await pullRowsOf(t, dayOne)).toEqual([{ label: "Console", quantityRequired: 1, source: "manual" }]);
    expect(await pullRowsOf(t, dayTwo)).toEqual([{ label: "Wedge", quantityRequired: 4, source: "manual" }]);
    expect(await linesOf(t, id)).toMatchObject([
      { section: "equipment_type", typeId: consoleId, quantity: 1, amountUsd: 50 },
    ]);
    expect((await invoiceOf(t, id)).totalUsd).toBe(50);
  });
}

/** A two-day booking on one unsent draft, with a booked act and its line on each day. */
async function seedBookedBooking(t: Test) {
  const staff = await arborStaff(t);
  const now = Date.now();
  const invoiceId = await seedInvoice(t);
  const days: Array<{ eventId: Id<"events">; needId: Id<"eventArtistNeeds">; organizationId: string }> = [];
  for (const [index, title] of ["Gala — Friday", "Gala — Saturday"].entries()) {
    const eventId = await seedEvent(t, {
      title,
      invoiceId,
      startAt: now + (10 + index) * DAY,
      endAt: now + (10 + index) * DAY + 4 * HOUR,
    });
    const needId = await t.run(async (ctx) =>
      ctx.db.insert("eventArtistNeeds", {
        eventId,
        label: "Headliner",
        status: "open",
        createdAt: now,
        updatedAt: now,
      }),
    );
    const band = await createOrg(t, { type: "band" });
    await staff.mutation(api.eventBands.addParticipation, {
      eventId,
      organizationId: band.organizationId,
      role: "headliner",
      needId,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "artist",
        order: index,
        label: `Act ${index + 1}`,
        quantity: 1,
        rateUsd: 200,
        amountUsd: 200,
        organizationId: band.organizationId,
        eventId,
        needId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "crew",
        order: 10 + index,
        label: `Day ${index + 1} — Setup — Sound (Open slot)`,
        quantity: 2,
        rateUsd: 25,
        amountUsd: 50,
        crewSource: "event",
        createdAt: now,
        updatedAt: now,
      });
    });
    days.push({ eventId, needId, organizationId: band.organizationId });
  }
  await t.run(async (ctx) => ctx.db.patch(invoiceId, { artistsSubtotalUsd: 400, crewSubtotalUsd: 100, subtotalUsd: 500, totalUsd: 500 }));
  return { staff, invoiceId, days };
}

const bookedOn = (t: Test, eventId: Id<"events">) =>
  t.run(async (ctx) => ({
    acts: (
      await ctx.db
        .query("eventBandParticipations")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(10)
    ).map((row) => row.organizationId),
    positions: (
      await ctx.db
        .query("eventArtistNeeds")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(10)
    ).length,
  }));

test("a save that names an act's position without its day leaves the act booked", async () => {
  const t = makeTest();
  const { staff, invoiceId, days } = await seedBookedBooking(t);
  const [friday, saturday] = days;
  const invoice = await invoiceOf(t, invoiceId);

  // What an editor posts when it held Friday's line from before Saturday was
  // linked: the position, and no day.
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: invoice.issueDate,
    managerUserId: invoice.managerUserId,
    managerName: invoice.managerName,
    equipmentPricingMode: invoice.equipmentPricingMode,
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: [
      {
        section: "artist",
        order: 0,
        label: "Act 1",
        quantity: 1,
        rateUsd: 200,
        organizationId: friday!.organizationId,
        needId: friday!.needId,
      },
      {
        section: "artist",
        order: 1,
        label: "Act 2",
        quantity: 1,
        rateUsd: 200,
        organizationId: saturday!.organizationId,
        eventId: saturday!.eventId,
        needId: saturday!.needId,
      },
    ],
  });

  expect(await bookedOn(t, friday!.eventId)).toEqual({ acts: [friday!.organizationId], positions: 1 });
  expect(await bookedOn(t, saturday!.eventId)).toEqual({ acts: [saturday!.organizationId], positions: 1 });
  const saved = (await linesOf(t, invoiceId)).find((line) => line.label === "Act 1");
  expect(saved).toMatchObject({ eventId: friday!.eventId, needId: friday!.needId });
});

test("taking one day off an unsent booking removes that day's crew and artist lines, and nobody is unbooked", async () => {
  const t = makeTest();
  const { staff, invoiceId, days } = await seedBookedBooking(t);
  const [friday, saturday] = days;

  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId: saturday!.eventId });

  expect((await linesOf(t, invoiceId)).map((line) => line.label)).toEqual([
    "Act 1",
    "Day 1 — Setup — Sound (Open slot)",
  ]);
  expect(await invoiceOf(t, invoiceId)).toMatchObject({ artistsSubtotalUsd: 200, crewSubtotalUsd: 50, totalUsd: 250 });
  // The line left the quote; the act stays on the day's bill.
  expect(await bookedOn(t, saturday!.eventId)).toEqual({ acts: [saturday!.organizationId], positions: 1 });
  expect(await bookedOn(t, friday!.eventId)).toEqual({ acts: [friday!.organizationId], positions: 1 });

  // The last day: its crew lines go, its artist line stays as a plain line.
  await staff.mutation(api.invoices.unlinkEvent, { id: invoiceId, eventId: friday!.eventId });
  const left = await linesOf(t, invoiceId);
  expect(left.map((line) => [line.label, line.eventId, line.needId])).toEqual([["Act 1", undefined, undefined]]);
  expect((await invoiceOf(t, invoiceId)).totalUsd).toBe(200);
  expect(await bookedOn(t, friday!.eventId)).toEqual({ acts: [friday!.organizationId], positions: 1 });
});

test("a void quote takes no events, and Create quote replaces a void invoice", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const voided = await seedInvoice(t, { status: "void" });
  const eventId = await seedEvent(t, { invoiceId: voided });

  await expect(
    staff.mutation(api.invoices.linkEvent, { id: voided, eventId: await seedEvent(t), as: "day" }),
  ).rejects.toThrow(/quote is void/);

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });
  expect(id).not.toBe(voided);
  expect((await eventOf(t, eventId)).invoiceId).toBe(id);
});

test("a cancelled event, or one from a booking request, gets no quote from the event", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const cancelled = await seedEvent(t, { status: "cancelled" });
  await expect(
    staff.mutation(api.invoices.createDraftForEvent, { eventId: cancelled, ...MANAGER }),
  ).rejects.toThrow(/event is cancelled/);

  const now = Date.now();
  const requestId = await t.run(async (ctx) =>
    ctx.db.insert("eventRequests", {
      status: "action_required",
      firstName: "Riley",
      lastName: "Requester",
      email: "riley@client.test",
      phone: "6505550100",
      sponsorType: "Large Voluntary Student Organization",
      eventDateText: "2027-01-17",
      eventStartTimeText: "18:00",
      eventEndTimeText: "22:00",
      earliestSetupText: "2 hours before",
      eventCategory: "Concert / Showcase",
      servicesNeeded: ["Sound"],
      expectedTurnout: 80,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const fromRequest = await seedEvent(t, { sourceEventRequestId: requestId });
  await expect(
    staff.mutation(api.invoices.createDraftForEvent, { eventId: fromRequest, ...MANAGER }),
  ).rejects.toThrow(/Create its quote from the request/);
});

test("the default due date follows an earlier day that joins; one staff set stays", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const later = await seedEvent(t, { title: "Gala — Saturday", startAt: now + 11 * DAY, endAt: now + 11 * DAY + 4 * HOUR });
  const earlierStart = now + 10 * DAY;
  const dueFor = (startAt: number) => pacificDateKey(addPacificCalendarDays(startAt, 30));

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId: later, ...MANAGER });
  expect((await invoiceOf(t, id)).dueDate).toBe(dueFor(now + 11 * DAY));
  const earlier = await seedEvent(t, { title: "Gala — Friday", startAt: earlierStart, endAt: earlierStart + 4 * HOUR });
  const moved = await staff.mutation(api.invoices.linkEvent, { id, eventId: earlier, as: "day", joinBooking: true });
  expect(moved.dueDate).toBe(dueFor(earlierStart));
  expect((await invoiceOf(t, id)).dueDate).toBe(dueFor(earlierStart));

  const custom = await staff.mutation(api.invoices.createDraftForEvent, {
    eventId: await seedEvent(t, { startAt: now + 21 * DAY, endAt: now + 21 * DAY + HOUR }),
    ...MANAGER,
  });
  await t.run(async (ctx) => ctx.db.patch(custom.id, { dueDate: "2030-01-15" }));
  const kept = await staff.mutation(api.invoices.linkEvent, {
    id: custom.id,
    eventId: await seedEvent(t, { startAt: now + 20 * DAY, endAt: now + 20 * DAY + HOUR }),
    as: "day",
    joinBooking: true,
  });
  expect(kept.dueDate).toBeNull();
  expect((await invoiceOf(t, custom.id)).dueDate).toBe("2030-01-15");
});
