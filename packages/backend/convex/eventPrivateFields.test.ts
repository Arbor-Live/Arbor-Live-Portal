// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { nightKeyForEvent } from "./lib/crewNights";
import { seedInvoice } from "./test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
  type TestOrg,
} from "./test/setup.helpers";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 30, 2);
const SECRET = "Private: late last time";

async function member(t: Test, org: TestOrg, role: "member" | "org_admin" = "member") {
  const user = await createUser(t, { role: role === "org_admin" ? "admin" : "member" });
  await addMembership(t, user._id, org.organizationId, role, true);
  await setActiveOrg(t, user._id, org.organizationId);
  return user;
}

/**
 * A two-day series with money, private notes and an invoice on it, its manager,
 * a crew member working day 1, and someone who manages an unrelated event.
 */
async function world() {
  const t = makeTest();
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const band = await createOrg(t, { type: "band" });
  const crew = await member(t, arbor);
  const teammate = await member(t, arbor);
  const manager = await member(t, arbor);
  const otherManager = await member(t, arbor);
  const operations = await member(t, arbor);
  await setVerticals(t, operations._id, ["Operations"]);
  const admin = await member(t, arbor, "org_admin");
  const bandAdmin = await member(t, band, "org_admin");
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-PRIVATE" });

  const ids = await t.run(async (ctx) => {
    await ctx.db.insert("userCompensationRates", {
      userId: teammate._id,
      rateMode: "custom",
      hourlyRateUsd: 41,
      createdAt: START,
      updatedAt: START,
    });
    const seriesId = await ctx.db.insert("eventSeries", {
      kind: "recurring",
      title: "Weekly jazz",
      status: "active",
      anchorStartAt: START,
      anchorEndAt: START + 4 * HOUR,
      intervalWeeks: 1,
      occurrenceCount: 2,
      timezone: "America/Los_Angeles",
      requiresShowWindow: false,
      eventType: "Crewed Event",
      venueName: "Bing",
      host: "Jazz Club",
      notes: SECRET,
      budgetUsd: 5000,
      occurrenceBandsCostUsd: 300,
      seriesOtherCostUsd: 75,
      invoiceId,
      blockTemplates: [
        { blockType: "show", label: "Show", dayIndex: 0, offsetMs: 0, durationMs: 4 * HOUR },
      ],
      shiftTemplates: [
        {
          role: "FOH",
          blockTemplateIndex: 0,
          offsetMs: 0,
          durationMs: 4 * HOUR,
          estimatedHourlyRateUsd: 38,
          notes: SECRET,
        },
      ],
      createdAt: START,
      updatedAt: START,
    });
    const addEvent = (occurrenceIndex: number | undefined, eventManagerUserId: string | undefined) =>
      ctx.db.insert("events", {
        title: occurrenceIndex === undefined ? "Unrelated" : `Jazz ${occurrenceIndex + 1}`,
        status: "ready",
        visibility: "internal",
        ...(occurrenceIndex === undefined ? {} : { seriesId, occurrenceIndex, invoiceId }),
        publicToken: `evt_${occurrenceIndex}`,
        startAt: START + (occurrenceIndex ?? 5) * 24 * HOUR,
        endAt: START + (occurrenceIndex ?? 5) * 24 * HOUR + 4 * HOUR,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: false,
        venueName: "Bing",
        eventType: "Crewed Event",
        teamsInterested: ["Sound"],
        host: "Jazz Club",
        notes: "Park behind the hall",
        eventManagerUserId,
        budgetUsd: 2500,
        otPremium: true,
        crewCostBufferPercent: 10,
        crewCostUsd: 410,
        bandsCostUsd: 300,
        externalRentalsCostUsd: 120,
        otherCostUsd: 60,
        cancelReasonNote: SECRET,
        createdAt: START,
        updatedAt: START,
      });
    const eventId = await addEvent(0, manager._id);
    await addEvent(1, undefined);
    await addEvent(undefined, otherManager._id);
    const blockId = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: "show",
      label: "Show",
      dayIndex: 0,
      startsAt: START,
      endsAt: START + 4 * HOUR,
      notes: "Doors at 7",
      createdAt: START,
      updatedAt: START,
    });
    const expenseReportId = await ctx.db.insert("eventExpenseReports", {
      eventId,
      title: "Crew pay",
      status: "draft",
      totalAmountUsd: 410,
      createdAt: START,
      updatedAt: START,
    });
    for (const [userId, rate] of [
      [crew._id, 25],
      [teammate._id, 41],
    ] as const) {
      await ctx.db.insert("eventCrewShifts", {
        eventId,
        scheduleBlockId: blockId,
        expenseReportId,
        role: "FOH",
        userId,
        personName: "Someone",
        callTime: START - HOUR,
        startsAt: START,
        endsAt: START + 4 * HOUR,
        hours: 4,
        timesOverridden: true,
        estimatedHourlyRateUsd: rate,
        postedToExpense: true,
        notes: SECRET,
        createdAt: START,
        updatedAt: START,
      });
    }
    await ctx.db.insert("eventArtifacts", {
      eventId,
      artifactType: "note",
      title: "Load-in",
      markdown: "Use the dock",
      version: 1,
      active: true,
      createdAt: START,
      updatedAt: START,
    });
    await ctx.db.insert("eventPullListItems", {
      eventId,
      lineKind: "type",
      label: "XLR",
      quantityRequired: 4,
      quantityPulled: 0,
      quantityCheckedOut: 0,
      source: "manual",
      sortOrder: 0,
      notes: "Long ones",
      createdAt: START,
      updatedAt: START,
    });
    return { seriesId, eventId };
  });
  return {
    t,
    ...ids,
    invoiceId,
    crew,
    manager,
    otherManager,
    operations,
    admin,
    bandAdmin,
    teammate,
  };
}

const keys = (row: object | null | undefined) => Object.keys(row ?? {}).sort();

/** Every key anywhere in a result, to catch a private field at any depth. */
function deepKeys(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) deepKeys(item, into);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      into.add(key);
      deepKeys(item, into);
    }
  }
  return into;
}

const MONEY_KEY = /Usd$|cost|budget|rate(?!d)|expense|linkedInvoices|invoiceNumber|publicToken/i;

function expectNothingPrivate(result: unknown) {
  expect([...deepKeys(result)].filter((key) => MONEY_KEY.test(key))).toEqual([]);
  expect(JSON.stringify(result)).not.toContain(SECRET);
}

describe("events.get for someone who can't edit the event", () => {
  test("refuses an artist org admin and a signed-out caller", async () => {
    const { t, eventId, bandAdmin } = await world();
    await expect(asUser(t, bandAdmin).query(api.events.get, { id: eventId })).rejects.toThrow(
      "only available in Arbor internal",
    );
    await expect(t.query(api.events.get, { id: eventId })).rejects.toThrow();
  });

  test.each(["crew", "otherManager"] as const)("sends %s only the listed fields", async (who) => {
    const w = await world();
    const result = (await asUser(w.t, w[who]).query(api.events.get, { id: w.eventId }))!;

    expectNothingPrivate(result);
    expect(keys(result)).toEqual([
      "artifacts",
      "blocks",
      "canEdit",
      "event",
      "pullListItems",
      "series",
      "shifts",
    ]);
    expect(result.canEdit).toBe(false);
    expect(keys(result.event)).toEqual([
      "_id",
      "endAt",
      "eventManagerUserId",
      "eventType",
      "host",
      "invoiceId",
      "notes",
      "startAt",
      "status",
      "teamsInterested",
      "title",
      "venueName",
      "visibility",
    ]);
    expect(result.shifts).toHaveLength(2);
    for (const shift of result.shifts) {
      expect(keys(shift)).toEqual([
        "_creationTime",
        "_id",
        "endsAt",
        "hours",
        "personName",
        "role",
        "scheduleBlockId",
        "startsAt",
        "timesOverridden",
        "userId",
      ]);
    }
    expect(keys(result.blocks[0])).toEqual([
      "_id",
      "blockType",
      "dayIndex",
      "endsAt",
      "label",
      "notes",
      "startsAt",
    ]);
    expect(keys(result.artifacts[0])).toEqual(["_id", "artifactType", "markdown", "title"]);
    expect(keys(result.pullListItems[0])).toEqual([
      "_id",
      "label",
      "lineKind",
      "notes",
      "quantityRequired",
      "sortOrder",
      "source",
      "typeCategory",
      "typeName",
    ]);
    expect(keys(result.series)).toEqual([
      "_id",
      "intervalWeeks",
      "kind",
      "occurrenceIndex",
      "occurrencePosition",
      "seriesDetached",
      "status",
      "title",
      "totalOccurrences",
    ]);
  });

  test("the schedule-only version is limited too", async () => {
    const { t, eventId, crew } = await world();
    const result = await asUser(t, crew).query(api.events.get, { id: eventId, detail: "schedule" });
    expectNothingPrivate(result);
    expect(result?.event.title).toBe("Jazz 1");
    expect(result?.shifts).toHaveLength(2);
  });
});

test.each(["manager", "operations", "admin"] as const)(
  "%s, who can edit the event, still gets all of it",
  async (who) => {
    const w = await world();
    const result = (await asUser(w.t, w[who]).query(api.events.get, { id: w.eventId }))!;
    const stored = await w.t.run(async (ctx) => ({
      event: await ctx.db.get(w.eventId),
      shifts: await ctx.db
        .query("eventCrewShifts")
        .withIndex("by_eventId", (q) => q.eq("eventId", w.eventId))
        .collect(),
    }));
    expect(result.canEdit).toBe(true);
    expect(result.event).toEqual(stored.event);
    expect(result.shifts).toEqual(stored.shifts);
    expect(result.linkedInvoices?.map((row) => row.invoiceNumber)).toEqual(["ALINV-PRIVATE"]);
    expect(result.expenseReports).toHaveLength(1);
    expect(result.series).toMatchObject({
      budgetUsd: 5000,
      occurrenceBandsCostUsd: 300,
      seriesOtherCostUsd: 75,
      invoiceId: w.invoiceId,
    });
    expect(result.series?.costSummary?.budgetUsd).toBe(5000);
  },
);

describe("the group page", () => {
  test.each(["crew", "otherManager"] as const)("sends %s no costs", async (who) => {
    const w = await world();
    const api_ = asUser(w.t, w[who]);
    // A tab opened before costs were withheld would crash on a result without them.
    expect(await api_.query(api.eventSeries.get, { id: w.seriesId })).toBeNull();

    const result = (await api_.query(api.eventSeries.get, { id: w.seriesId, allowLimited: true }))!;
    expectNothingPrivate(result);
    expect(keys(result)).toEqual(["canEdit", "occurrences", "series", "totalOccurrences"]);
    expect(keys(result.series)).toEqual([
      "_id",
      "anchorEndAt",
      "anchorStartAt",
      "blockTemplates",
      "eventType",
      "host",
      "intervalWeeks",
      "kind",
      "shiftTemplates",
      "status",
      "title",
      "venueName",
    ]);
    expect(result.series.shiftTemplates?.map(keys)).toEqual([
      ["blockTemplateIndex", "durationMs", "offsetMs", "role"],
    ]);
    expect(result.occurrences).toHaveLength(2);
    expect(keys(result.occurrences[0])).toEqual([
      "_id",
      "assignedShifts",
      "backupShifts",
      "isCrewConfirmed",
      "occurrenceIndex",
      "startAt",
      "status",
      "title",
      "totalShifts",
    ]);
  });

  test("refuses writes that would erase what the reader wasn't sent", async () => {
    const { t, seriesId, eventId, crew } = await world();
    const crewApi = asUser(t, crew);
    for (const importFrom of [
      api.eventSeries.importScheduleFromOccurrence,
      api.eventSeries.importShiftsFromOccurrence,
      api.eventSeries.importPositionsFromOccurrence,
    ]) {
      await expect(crewApi.mutation(importFrom, { id: seriesId, eventId })).rejects.toThrow(
        "do not have permission",
      );
    }
    for (const apply of [
      api.eventSeries.regenerateFutureBlocks,
      api.eventSeries.regenerateFuturePositions,
    ]) {
      await expect(
        crewApi.mutation(apply, { id: seriesId, scope: "all", fromOccurrenceIndex: 0 }),
      ).rejects.toThrow("do not have permission");
    }
    await expect(
      crewApi.mutation(api.eventSeries.updateSeriesCosts, { id: seriesId, budgetUsd: 1 }),
    ).rejects.toThrow("do not have permission");
    await expect(
      crewApi.mutation(api.eventSeries.regenerateFutureShifts, {
        id: seriesId,
        scope: "all",
        fromOccurrenceIndex: 0,
        shiftTemplates: [{ role: "FOH", blockTemplateIndex: 0, offsetMs: 0, durationMs: HOUR }],
      }),
    ).rejects.toThrow("do not have permission");
    const series = await t.run(async (ctx) => ctx.db.get(seriesId));
    expect(series?.budgetUsd).toBe(5000);
    expect(series?.shiftTemplates?.[0]?.notes).toBe(SECRET);
  });

  test.each(["manager", "operations", "admin"] as const)("sends %s everything", async (who) => {
    const w = await world();
    const result = await asUser(w.t, w[who]).query(api.eventSeries.get, { id: w.seriesId });
    expect(result?.canEdit).toBe(true);
    expect(result?.series.budgetUsd).toBe(5000);
    expect(result?.series.shiftTemplates?.[0]?.estimatedHourlyRateUsd).toBe(38);
    expect(result?.occurrences[0]?.costSummary?.crewUsd).toBe(410);
    expect(result?.costSummary?.budgetUsd).toBe(5000);
    expect(result?.invoiceNumber).toBe("ALINV-PRIVATE");
  });
});

describe("the other queries the event pages call", () => {
  async function linkedInvoiceReads(t: Test, user: { _id: string; email: string; name: string }, invoiceId: Id<"invoices">) {
    const caller = asUser(t, user);
    return {
      invoice: await caller.query(api.invoices.get, { id: invoiceId }),
      event: await caller.query(api.events.getByInvoiceId, { invoiceId }),
    };
  }

  test("the linked invoice is not sent to crew or another event's manager", async () => {
    const { t, invoiceId, crew, otherManager } = await world();
    expect(await linkedInvoiceReads(t, crew, invoiceId)).toEqual({ invoice: null, event: null });
    expect(await linkedInvoiceReads(t, otherManager, invoiceId)).toEqual({ invoice: null, event: null });
  });

  test("the linked invoice still reaches the event's manager, Operations and admins", async () => {
    const { t, invoiceId, manager, operations, admin } = await world();
    for (const user of [manager, operations, admin]) {
      const { invoice, event } = await linkedInvoiceReads(t, user, invoiceId);
      expect(invoice?.invoice.invoiceNumber).toBe("ALINV-PRIVATE");
      expect(event?.shifts.map((shift) => shift.estimatedHourlyRateUsd)).toEqual([25, 41]);
      expect(event?.crewCostUsd).toBe(820);
    }
  });

  test("the events list has no costs or notes for anyone", async () => {
    const { t, crew, admin } = await world();
    for (const user of [crew, admin]) {
      const { events } = await asUser(t, user).query(api.events.listForDashboard, {});
      const day = events.find((row) => row.title === "Jazz 1");
      expectNothingPrivate(events);
      expect(keys(day)).toEqual([
        "_id",
        "assignedCrew",
        "assignedCrewCount",
        "endAt",
        "eventType",
        "invoiceId",
        "occurrenceLabel",
        "pullListSummary",
        "scheduleSummary",
        "seriesTitle",
        "startAt",
        "status",
        "teamsInterested",
        "title",
        "venueName",
      ]);
    }
  });

  test("the staff picker sends pay rates only to admins and Operations", async () => {
    const { t, crew, manager, operations, admin, teammate } = await world();
    const rateSeenBy = async (user: typeof crew) => {
      const list = await asUser(t, user).query(api.invoices.listManagers, {});
      const row = list.find((person) => person.id === teammate._id);
      expect(row?.name).toBe(teammate.name);
      return row?.hourlyRateUsd;
    };
    expect(await rateSeenBy(crew)).toBeUndefined();
    expect(await rateSeenBy(manager)).toBeUndefined();
    expect(await rateSeenBy(operations)).toBe(41);
    expect(await rateSeenBy(admin)).toBe(41);
  });

  test("the crew cost breakdown needs edit access", async () => {
    const { t, eventId, crew, otherManager, manager } = await world();
    for (const user of [crew, otherManager]) {
      await expect(
        asUser(t, user).query(api.eventCrew.getComputedCrewCost, { eventId }),
      ).rejects.toThrow("do not have permission");
    }
    const cost = await asUser(t, manager).query(api.eventCrew.getComputedCrewCost, { eventId });
    expect(cost.byUser.length).toBeGreaterThan(0);
  });

  test("a note to the scheduler reaches crew only once its writer is on the shift", async () => {
    const { t, eventId, crew, teammate, otherManager, manager, operations } = await world();
    await t.run(async (ctx) => {
      const event = (await ctx.db.get(eventId))!;
      for (const user of [teammate, otherManager]) {
        await ctx.db.insert("userAdminProfiles", {
          userId: user._id,
          status: "active",
          verticals: ["Crew"],
          disciplines: ["Sound"],
          createdAt: START,
          updatedAt: START,
        });
      }
      for (const [userId, notes] of [
        [teammate._id, "Leaving by 11"],
        [otherManager._id, SECRET],
      ] as const) {
        await ctx.db.insert("crewAvailabilityNights", {
          userId,
          nightKey: nightKeyForEvent(event),
          status: "no",
          windows: [],
          notes,
          respondedAt: START,
          createdAt: START,
          updatedAt: START,
        });
      }
    });
    const notesSeenBy = async (user: typeof crew) => {
      const summary = await asUser(t, user).query(api.eventCrewAvailability.getSummaryForEvent, {
        eventId,
      });
      return new Map(summary?.responders.map((person) => [person.userId, person.notes]));
    };
    const crewSees = await notesSeenBy(crew);
    expect(crewSees.has(otherManager._id)).toBe(true);
    expect(crewSees.get(otherManager._id)).toBeUndefined();
    expect(crewSees.get(teammate._id)).toBe("Leaving by 11");
    for (const user of [manager, operations]) {
      expect((await notesSeenBy(user)).get(otherManager._id)).toBe(SECRET);
    }

    const overviewNotesSeenBy = async (user: typeof crew) => {
      const [day] = await asUser(t, user).query(api.eventCrewAvailability.listForAdminOverview, {
        rangeStart: START - HOUR,
        rangeEnd: START + HOUR,
        unconfirmedOnly: false,
      });
      return day?.responders.map((person) => person.notes ?? null).sort();
    };
    expect(await overviewNotesSeenBy(crew)).toEqual([null, null]);
    expect(await overviewNotesSeenBy(operations)).toEqual(["Leaving by 11", SECRET]);
  });

  test("a quote can't be saved by someone who isn't sent the pay rates it bills from", async () => {
    const { t, invoiceId, manager } = await world();
    const draft = {
      issueDate: "2026-11-03",
      managerUserId: manager._id,
      managerName: manager.name,
      equipmentPricingMode: "subsidized" as const,
      crewRateMode: "normal" as const,
      discountType: "amount" as const,
      discountValue: 0,
      lineItems: [],
    };
    const caller = asUser(t, manager);
    await expect(
      caller.mutation(api.invoices.updateDraft, { id: invoiceId, ...draft }),
    ).rejects.toThrow("Only Operations and admins");
    await expect(caller.mutation(api.invoices.createDraft, draft)).rejects.toThrow(
      "Only Operations and admins",
    );
  });
});
