// @vitest-environment edge-runtime
import { addPacificCalendarDays, pacificDateKey } from "@arbor/format";
import { afterEach, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { bookingAddressFor } from "./lib/emailAddresses";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

afterEach(() => {
  vi.useRealTimers();
});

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
  // Like a series quote, the draft has no lines of its own.
  expect(await linesOf(t, fromEvent.id)).toEqual([]);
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

const pullRowsOf = (t: Test, eventId: Id<"events">) =>
  t.run(async (ctx) =>
    (
      await ctx.db
        .query("eventPullListItems")
        .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
        .take(20)
    ).map((row) => ({
      label: row.label,
      quantityRequired: row.quantityRequired,
      quantityPulled: row.quantityPulled,
      source: row.source,
    })),
  );

async function seedGear(t: Test, eventId: Id<"events">, name: string, quantityRequired: number) {
  const now = Date.now();
  await t.run(async (ctx) => {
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
      quantityPulled: 1,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    });
  });
}

test("the quote takes its host, sole contact and due date from the event, and leaves the pull list alone", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { groupId, contactIds } = await seedHost(t, [{ firstName: "Jordan", email: "jordan@client.test" }]);
  const eventId = await seedEvent(t, { hostGroupId: groupId, host: "Stanford Jazz Society" });
  await seedGear(t, eventId, "Console", 2);
  const typed = await pullRowsOf(t, eventId);

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  const event = await eventOf(t, eventId);
  expect(await invoiceOf(t, id)).toMatchObject({
    groupId,
    clientGroupName: "Stanford Jazz Society",
    clientGroupType: "vso",
    equipmentPricingMode: "subsidized",
    contactId: contactIds[0],
    clientContactName: "Jordan Rivera",
    clientEmail: "jordan@client.test",
    dueDate: pacificDateKey(addPacificCalendarDays(event.startAt, 30)),
    equipmentSubtotalUsd: 0,
    totalUsd: 0,
  });
  expect(event.hostGroupId).toBe(groupId);
  // Pull rows are exactly as staff typed them, progress included, and nothing
  // was billed from them. The editor is told a day has gear, to say so.
  expect(await pullRowsOf(t, eventId)).toEqual(typed);
  expect(typed).toEqual([{ label: "Console", quantityRequired: 2, quantityPulled: 1, source: "manual" }]);
  expect(await linesOf(t, id)).toEqual([]);
  const linked = await staff.query(api.events.getByInvoiceId, { invoiceId: id });
  expect(linked?.daysWithPullListGear).toBe(1);
});

test("the contact is filled only when it is the host's one contact, with every contact read", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const several = await seedHost(t, [
    { firstName: "Jordan", email: "jordan@client.test" },
    { firstName: "Casey", email: "casey@client.test" },
  ]);
  const first = await staff.mutation(api.invoices.createDraftForEvent, {
    eventId: await seedEvent(t, { hostGroupId: several.groupId }),
    ...MANAGER,
  });
  expect(await invoiceOf(t, first.id)).toMatchObject({ groupId: several.groupId });
  expect((await invoiceOf(t, first.id)).contactId).toBeUndefined();
  expect((await invoiceOf(t, first.id)).clientEmail).toBeUndefined();

  // One active contact among more archived ones than a single read covers:
  // there may be another active one past the read, so none is chosen.
  const crowded = await seedHost(t, [{ firstName: "Jordan", email: "jordan@client.test" }]);
  const now = Date.now();
  await t.run(async (ctx) => {
    for (let index = 0; index < 50; index += 1) {
      await ctx.db.insert("invoiceContacts", {
        groupId: crowded.groupId,
        firstName: `Archived ${index}`,
        lastName: "Contact",
        active: false,
        createdAt: now,
        updatedAt: now,
      });
    }
  });
  const second = await staff.mutation(api.invoices.createDraftForEvent, {
    eventId: await seedEvent(t, { hostGroupId: crowded.groupId }),
    ...MANAGER,
  });
  expect((await invoiceOf(t, second.id)).contactId).toBeUndefined();
});

test("a multi-day booking's quote makes its days' email threads one conversation", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const groupId = await t.run(async (ctx) =>
    ctx.db.insert("eventSeries", {
      kind: "multi_day",
      title: "Frost Fest",
      status: "active",
      anchorStartAt: now + 10 * DAY,
      anchorEndAt: now + 10 * DAY + 4 * HOUR,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const days = [];
  for (const index of [0, 1]) {
    const startAt = now + (10 + index) * DAY;
    days.push(
      await seedEvent(t, {
        title: `Frost Fest — Day ${index + 1}`,
        startAt,
        endAt: startAt + 4 * HOUR,
        seriesId: groupId,
        occurrenceIndex: index,
      }),
    );
  }
  // The client emailed each day's address before there was a quote.
  for (const [index, eventId] of days.entries()) {
    await t.mutation(internal.emailInbound.recordInboundEmail, {
      resendEmailId: `re_day_${index}`,
      messageId: `day${index}@client.test`,
      references: [],
      fromEmail: "maya@client.test",
      fromName: "Maya Rivera",
      to: [bookingAddressFor({ kind: "event", id: eventId })!],
      cc: [],
      receivedFor: [],
      subject: `Day ${index + 1}`,
      text: `About day ${index + 1}`,
      attachments: [],
      receivedAt: now - (2 - index) * HOUR,
    });
  }
  expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);

  const result = await staff.mutation(api.invoices.createDraftForEvent, { eventId: days[0]!, ...MANAGER });

  const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
  expect(threads).toHaveLength(1);
  expect(threads[0]).toMatchObject({ invoiceId: result.id, messageCount: 2 });
  const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
  expect(messages.map((message) => message.threadId)).toEqual([threads[0]!._id, threads[0]!._id]);
});

test("a multi-day booking's quote links every day, and says which days have gear", async () => {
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
  // Only day 1 has gear: the note still has to show.
  await seedGear(t, dayOne, "Console", 1);

  const result = await staff.mutation(api.invoices.createDraftForEvent, { eventId: dayTwo, ...MANAGER });

  expect(result.linkedEventIds).toEqual([dayOne, dayTwo]);
  for (const day of [dayOne, dayTwo]) {
    expect(await eventOf(t, day)).toMatchObject({ invoiceId: result.id, seriesId: groupId });
  }
  expect((await t.run(async (ctx) => ctx.db.get(groupId)))?.invoiceId).toBe(result.id);
  expect((await invoiceOf(t, result.id)).dueDate).toBe(
    pacificDateKey(addPacificCalendarDays(dayOneStart, 30)),
  );
  const linked = await staff.query(api.events.getByInvoiceId, { invoiceId: result.id });
  expect(linked?.daysWithPullListGear).toBe(1);
  expect(await pullRowsOf(t, dayOne)).toEqual([
    { label: "Console", quantityRequired: 1, quantityPulled: 1, source: "manual" },
  ]);
  expect(await linesOf(t, result.id)).toEqual([]);
});

test("Create quote is refused where another place owns the quote, and replaces a void invoice", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const create = (eventId: Id<"events">) =>
    staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  const billed = await seedEvent(t, { invoiceId: await seedInvoice(t) });
  await expect(create(billed)).rejects.toThrow(/already has an invoice/);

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
  await expect(create(await seedEvent(t, { seriesId, occurrenceIndex: 0 }))).rejects.toThrow(
    /series shares one invoice/,
  );
  await expect(create(await seedEvent(t, { status: "cancelled" }))).rejects.toThrow(/event is cancelled/);
  await expect(create(await seedEvent(t, { hashingEnabled: true }))).rejects.toThrow(
    /hash can't have an invoice/,
  );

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
  await expect(create(await seedEvent(t, { sourceEventRequestId: requestId }))).rejects.toThrow(
    /Create its quote from the request/,
  );

  const voided = await seedInvoice(t, { status: "void" });
  const onVoid = await seedEvent(t, { invoiceId: voided });
  const replaced = await create(onVoid);
  expect(replaced.id).not.toBe(voided);
  expect((await eventOf(t, onVoid)).invoiceId).toBe(replaced.id);
});

test("creating a quote books, moves and pays nobody", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const eventId = await seedEvent(t);
  const needId = await t.run(async (ctx) =>
    ctx.db.insert("eventArtistNeeds", {
      eventId,
      label: "Headliner",
      status: "open",
      price: { pricingMode: "fixed_total", totalUsd: 500 },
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
  const lineupState = () =>
    t.run(async (ctx) => ({
      acts: (
        await ctx.db
          .query("eventBandParticipations")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(10)
      ).map((row) => [row.organizationId, row.needId]),
      positions: (
        await ctx.db
          .query("eventArtistNeeds")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(10)
      ).map((row) => [row._id, row.price?.totalUsd]),
      payouts: (
        await ctx.db
          .query("eventBandPayments")
          .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
          .take(10)
      ).length,
      emails: (await ctx.db.query("emailNotifications").take(50)).length,
      scheduled: (await ctx.db.system.query("_scheduled_functions").take(50)).length,
    }));
  const before = await lineupState();

  await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  // Nothing about the lineup changed, and nothing was queued to change it.
  expect(await lineupState()).toEqual(before);
});

for (const payoutBefore of ["none", "signed at the agreed price"] as const) {
  test(`saving the lineup lines the editor fills in changes no booking (payout before: ${payoutBefore})`, async () => {
    // The payout is started by a scheduled function (the price module can't
    // import the payouts module), so the timers have to be run to see it.
    vi.useFakeTimers();
    const t = makeTest();
    const staff = await arborStaff(t);
    const now = Date.now();
    const eventId = await seedEvent(t);
    const needId = await t.run(async (ctx) =>
      ctx.db.insert("eventArtistNeeds", {
        eventId,
        label: "Headliner",
        status: "open",
        price: { pricingMode: "fixed_total", totalUsd: 500 },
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
    if (payoutBefore !== "none") {
      await t.run(async (ctx) =>
        ctx.db.insert("eventBandPayments", {
          eventId,
          organizationId: band.organizationId,
          pricingMode: "fixed_total",
          totalUsd: 500,
          status: "confirmed",
          confirmationToken: "token-signed",
          confirmedAt: now,
          signatureTypedName: "Robin Bandleader",
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const booking = () =>
      t.run(async (ctx) => ({
        acts: (
          await ctx.db
            .query("eventBandParticipations")
            .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
            .take(10)
        ).map((row) => [row.organizationId, row.needId, row.role]),
        positions: (
          await ctx.db
            .query("eventArtistNeeds")
            .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
            .take(10)
        ).map((row) => [row._id, row.price]),
        emails: (await ctx.db.query("emailNotifications").take(50)).length,
      }));
    const payouts = () =>
      t.run(async (ctx) =>
        (
          await ctx.db
            .query("eventBandPayments")
            .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
            .take(10)
        ).map((row) => ({
          organizationId: row.organizationId,
          totalUsd: row.totalUsd,
          status: row.status,
          confirmedAt: row.confirmedAt,
          signatureTypedName: row.signatureTypedName,
        })),
      );
    const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });
    const before = { booking: await booking(), payouts: await payouts() };
    const invoice = await invoiceOf(t, id);

    // The line the editor fills in for this act: its position, at its price.
    await staff.mutation(api.invoices.updateDraft, {
      id,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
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
          label: band.name,
          quantity: 1,
          rateUsd: 500,
          organizationId: band.organizationId,
          eventId,
          needId,
        },
      ],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    // Nobody was seated, moved, repriced or emailed.
    expect(await booking()).toEqual(before.booking);
    if (payoutBefore === "none") {
      // The agreed price gets its payout started, as on any quote.
      expect(await payouts()).toMatchObject([{ organizationId: band.organizationId, totalUsd: 500 }]);
      expect((await payouts())[0]?.confirmedAt).toBeUndefined();
    } else {
      expect(await payouts()).toEqual(before.payouts);
    }
  });
}

test("a void quote's line doesn't keep the act off the quote that replaces it", async () => {
  vi.useFakeTimers();
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const eventId = await seedEvent(t);
  const needId = await t.run(async (ctx) =>
    ctx.db.insert("eventArtistNeeds", {
      eventId,
      label: "Headliner",
      status: "open",
      price: { pricingMode: "fixed_total", totalUsd: 500 },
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
  const saveActLine = async (id: Id<"invoices">) => {
    const invoice = await invoiceOf(t, id);
    await staff.mutation(api.invoices.updateDraft, {
      id,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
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
          label: band.name,
          quantity: 1,
          rateUsd: 500,
          organizationId: band.organizationId,
          eventId,
          needId,
        },
      ],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const position = async () =>
    (await staff.query(api.eventArtistNeeds.listNeedStatusForEvents, { eventIds: [eventId] })).find(
      (row) => row.needId === needId,
    );

  const first = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });
  await saveActLine(first.id);
  expect((await position())?.invoiceIds).toEqual([first.id]);

  await staff.mutation(api.invoices.voidInvoice, { id: first.id });
  const replacement = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  // The void quote keeps its line, and no longer counts as billing the position:
  // the editor fills the act in at its price on the replacement.
  expect((await linesOf(t, first.id)).map((line) => line.needId)).toEqual([needId]);
  expect(await position()).toMatchObject({
    invoiceIds: [],
    actOrganizationId: band.organizationId,
    price: { pricingMode: "fixed_total", totalUsd: 500 },
  });

  await saveActLine(replacement.id);
  expect((await position())?.invoiceIds).toEqual([replacement.id]);
});

test("a position with more void quote lines than are read still counts as billed", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  const eventId = await seedEvent(t);
  const needId = await t.run(async (ctx) =>
    ctx.db.insert("eventArtistNeeds", { eventId, label: "Headliner", status: "open", createdAt: now, updatedAt: now }),
  );
  const addLine = async (status: Doc<"invoices">["status"]) => {
    const invoiceId = await seedInvoice(t, { status });
    await t.run(async (ctx) =>
      ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "artist",
        order: 0,
        label: "TBD artist",
        quantity: 1,
        rateUsd: 500,
        amountUsd: 500,
        eventId,
        needId,
        createdAt: now,
        updatedAt: now,
      }),
    );
    return invoiceId;
  };
  const position = async () =>
    (await staff.query(api.eventArtistNeeds.listNeedStatusForEvents, { eventIds: [eventId] })).find(
      (row) => row.needId === needId,
    );

  for (let index = 0; index < 9; index += 1) await addLine("void");
  expect((await position())?.invoiceIds).toEqual([]);

  // The tenth void line fills the read, so the live quote after it can't be
  // seen. The position must not read as open for another quote to bill.
  await addLine("void");
  await addLine("draft");
  expect((await position())?.invoiceIds.length).toBeGreaterThan(0);
});

test("a booking's quote leaves cancelled days off, and no day is lost or left on a missing booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const now = Date.now();
  async function seedBooking(statuses: Array<Doc<"events">["status"]>) {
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
      for (const [index, status] of statuses.entries()) {
        eventIds.push(
          await ctx.db.insert("events", {
            title: `Frost Fest — Day ${index + 1}`,
            status,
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
          }),
        );
      }
      return { groupId, eventIds };
    });
  }
  const groupOf = (groupId: Id<"eventSeries">) => t.run(async (ctx) => ctx.db.get(groupId));

  // Day 1 is cancelled: the quote bills days 2 and 3, and is due from day 2.
  const three = await seedBooking(["cancelled", "tentative", "tentative"]);
  const first = await staff.mutation(api.invoices.createDraftForEvent, { eventId: three.eventIds[2]!, ...MANAGER });
  expect(first.linkedEventIds).toEqual([three.eventIds[1], three.eventIds[2]]);
  expect((await invoiceOf(t, first.id)).dueDate).toBe(pacificDateKey(addPacificCalendarDays(now + 11 * DAY, 30)));
  const cancelled = await eventOf(t, three.eventIds[0]!);
  expect(cancelled).toMatchObject({ status: "cancelled" });
  expect(cancelled.invoiceId).toBeUndefined();
  // It is a plain cancelled event now; the booking is the two billed days.
  expect(cancelled.seriesId).toBeUndefined();
  expect((await groupOf(three.groupId))?.invoiceId).toBe(first.id);
  expect((await eventOf(t, three.eventIds[1]!)).seriesId).toBe(three.groupId);

  // One active day left: one day is not a booking, so the group goes and both
  // days stay, as plain events.
  const two = await seedBooking(["tentative", "cancelled"]);
  const second = await staff.mutation(api.invoices.createDraftForEvent, { eventId: two.eventIds[0]!, ...MANAGER });
  expect(second.linkedEventIds).toEqual([two.eventIds[0]]);
  expect(await groupOf(two.groupId)).toBeNull();
  const [active, off] = [await eventOf(t, two.eventIds[0]!), await eventOf(t, two.eventIds[1]!)];
  expect(active).toMatchObject({ invoiceId: second.id });
  expect(active.seriesId).toBeUndefined();
  expect(off).toMatchObject({ status: "cancelled" });
  expect(off.seriesId).toBeUndefined();
  expect(off.invoiceId).toBeUndefined();
});

test("an archived host counts as no host, so staff pick one", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { groupId } = await seedHost(t, [{ firstName: "Jordan", email: "jordan@client.test" }]);
  await t.run(async (ctx) => ctx.db.patch(groupId, { active: false }));
  const eventId = await seedEvent(t, { hostGroupId: groupId, host: "Stanford Jazz Society" });

  const { id } = await staff.mutation(api.invoices.createDraftForEvent, { eventId, ...MANAGER });

  const invoice = await invoiceOf(t, id);
  expect(invoice.groupId).toBeUndefined();
  expect(invoice.clientGroupName).toBeUndefined();
  expect(invoice.contactId).toBeUndefined();
  // The event keeps what it had; nothing was written back to it.
  expect(await eventOf(t, eventId)).toMatchObject({ hostGroupId: groupId, host: "Stanford Jazz Society" });
});

const crewSources = async (t: Test, invoiceId: Id<"invoices">) =>
  Object.fromEntries((await linesOf(t, invoiceId)).map((line) => [line.label, line.crewSource]));

test("a crew line keeps the source it was saved with through unlink, relink, duplicate and save", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t);
  // An older quote: its schedule line was saved before sources were recorded.
  await seedCrewLine(t, invoiceId, "Load-in — Sound (Open slot)");
  await seedCrewLine(t, invoiceId, "Late strike", "manual");
  await seedCrewLine(t, invoiceId, "Stage manager", "typed");
  const eventId = await seedEvent(t, { invoiceId });
  const asSaved = {
    "Load-in — Sound (Open slot)": undefined,
    "Late strike": "manual",
    "Stage manager": "typed",
  };

  // Nothing on the server re-marks a line. The line with no source keeps
  // none, so the editor goes on reading it as a schedule line once linked.
  await staff.mutation(api.events.update, { id: eventId, invoiceId: null, additionalInvoiceIds: [] });
  expect(await crewSources(t, invoiceId)).toEqual(asSaved);
  await staff.mutation(api.events.update, { id: eventId, invoiceId, additionalInvoiceIds: [] });
  expect(await crewSources(t, invoiceId)).toEqual(asSaved);

  const copy = await staff.mutation(api.invoices.duplicate, { id: invoiceId });
  expect(await crewSources(t, copy.id)).toEqual(asSaved);

  // A save writes each line back with the source it was sent with.
  const invoice = await invoiceOf(t, copy.id);
  await staff.mutation(api.invoices.updateDraft, {
    id: copy.id,
    issueDate: invoice.issueDate,
    managerUserId: invoice.managerUserId,
    managerName: invoice.managerName,
    equipmentPricingMode: invoice.equipmentPricingMode,
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: (await linesOf(t, copy.id)).map((line, order) => ({
      section: "crew" as const,
      order,
      label: line.label,
      quantity: line.quantity,
      rateUsd: line.rateUsd,
      ...(line.crewSource ? { crewSource: line.crewSource } : {}),
    })),
  });
  expect(await crewSources(t, copy.id)).toEqual(asSaved);
});

test("an event joins an invoice that bills another event only by choice", async () => {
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

  // A save that doesn't carry the choice (an open tab from before the question
  // existed) is refused, with what to do.
  await expect(
    staff.mutation(api.events.update, { id: second, invoiceId, additionalInvoiceIds: [] }),
  ).rejects.toThrow(/already bills another event\. Reload the page/);
  expect((await eventOf(t, second)).invoiceId).toBeUndefined();
  expect((await eventOf(t, first)).seriesId).toBeUndefined();

  // "Bill these as days of one booking".
  await staff.mutation(api.events.update, {
    id: second,
    invoiceId,
    additionalInvoiceIds: [],
    joinBooking: true,
  });
  const [dayOne, dayTwo] = [await eventOf(t, first), await eventOf(t, second)];
  expect(dayTwo.invoiceId).toBe(invoiceId);
  expect(dayOne.seriesId).toBeDefined();
  expect(dayTwo.seriesId).toBe(dayOne.seriesId);
  expect([dayOne.occurrenceIndex, dayTwo.occurrenceIndex]).toEqual([0, 1]);
});

test("keeping the event separate adds the invoice as an extra and forms no booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const invoiceId = await seedInvoice(t);
  const first = await seedEvent(t, { invoiceId, title: "Gala — Friday" });
  const separate = await seedEvent(t, { title: "Afterparty" });

  // The Billing tab's "separate event" choice saves no primary with the extra.
  await staff.mutation(api.events.update, {
    id: separate,
    invoiceId: null,
    additionalInvoiceIds: [invoiceId],
  });

  const event = await eventOf(t, separate);
  expect(event.invoiceId).toBeUndefined();
  expect(event.seriesId).toBeUndefined();
  expect((await extraLinksOf(t, separate)).map((link) => link.invoiceId)).toEqual([invoiceId]);
  expect((await eventOf(t, first)).seriesId).toBeUndefined();
  expect(
    (await staff.query(api.invoices.listPrimaryEvents, { id: invoiceId })).map((linked) => linked._id),
  ).toEqual([first]);
});
