// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { windowsOverlap } from "./lib/inventoryAvailability";
import { OUT_CAP, pickOutUnit } from "./lib/rentalOut";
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BASE = Date.UTC(2027, 2, 10, 18, 0, 0);

async function arborStaff(t: Test): Promise<TestUser> {
  const user = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  return user;
}

async function bandMember(t: Test): Promise<TestUser> {
  const user = await createUser(t);
  const band = await createOrg(t, { type: "band" });
  await addMembership(t, user._id, band.organizationId, "member", true);
  await setActiveOrg(t, user._id, band.organizationId);
  return user;
}

async function seedType(t: Test, name: string): Promise<Id<"inventoryTypes">> {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("inventoryTypes", {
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

async function seedUnits(
  t: Test,
  typeId: Id<"inventoryTypes">,
  count: number,
  lifecycle?: "retired" | "in_repair",
  prefix = "SM",
): Promise<Id<"inventoryItems">[]> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const ids: Id<"inventoryItems">[] = [];
    for (let index = 0; index < count; index += 1) {
      ids.push(
        await ctx.db.insert("inventoryItems", {
          assetId: `${prefix}${lifecycle ?? "ok"}${index}`,
          typeId,
          lifecycle,
          createdAt: now,
          updatedAt: now,
        }),
      );
    }
    return ids;
  });
}

async function seedEvent(
  t: Test,
  opts: {
    title: string;
    startAt: number;
    endAt: number;
    status?: Doc<"events">["status"];
    eventType?: string;
    lines?: Array<{ typeId?: Id<"inventoryTypes">; packageId?: Id<"inventoryPackages">; quantity: number }>;
  },
): Promise<Id<"events">> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const eventId = await ctx.db.insert("events", {
      title: opts.title,
      status: opts.status ?? "ready",
      visibility: "internal",
      startAt: opts.startAt,
      endAt: opts.endAt,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: false,
      eventType: opts.eventType ?? "Crewed Event",
      createdAt: now,
      updatedAt: now,
    });
    let sortOrder = 0;
    for (const line of opts.lines ?? []) {
      await ctx.db.insert("eventPullListItems", {
        eventId,
        lineKind: line.packageId ? "package" : "type",
        typeId: line.typeId,
        packageId: line.packageId,
        label: "line",
        quantityRequired: line.quantity,
        quantityPulled: 0,
        quantityCheckedOut: 0,
        source: "manual",
        sortOrder: sortOrder++,
        createdAt: now,
        updatedAt: now,
      });
    }
    return eventId;
  });
}

describe("windowsOverlap", () => {
  const window = { startAt: 100, endAt: 200 };
  test.each([
    ["inside", { startAt: 120, endAt: 150 }, true],
    ["straddles the start", { startAt: 50, endAt: 101 }, true],
    ["straddles the end", { startAt: 199, endAt: 300 }, true],
    ["swallows it", { startAt: 0, endAt: 500 }, true],
    ["ends exactly at the start", { startAt: 0, endAt: 100 }, false],
    ["starts exactly at the end", { startAt: 200, endAt: 300 }, false],
    ["before", { startAt: 0, endAt: 50 }, false],
    ["after", { startAt: 250, endAt: 300 }, false],
  ])("%s", (_name, other, expected) => {
    expect(windowsOverlap(other, window)).toBe(expected);
  });
});

describe("inventoryAvailability.check", () => {
  async function seedScenario(t: Test) {
    const sm58 = await seedType(t, "SM58");
    await seedUnits(t, sm58, 6);
    await seedUnits(t, sm58, 2, "retired", "RET");
    await seedUnits(t, sm58, 1, "in_repair", "REP");
    const target = await seedEvent(t, {
      title: "Target show",
      startAt: BASE,
      endAt: BASE + 4 * HOUR,
      lines: [{ typeId: sm58, quantity: 8 }],
    });
    return { sm58, target };
  }

  test("owned active units minus overlapping pull lists, ignoring retired and in repair", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const { sm58, target } = await seedScenario(t);
    const overlapping = await seedEvent(t, {
      title: "Overlapping show",
      startAt: BASE + 2 * HOUR,
      endAt: BASE + 6 * HOUR,
      eventType: "Dry Rental",
      lines: [{ typeId: sm58, quantity: 4 }],
    });

    const result = await asUser(t, staff).query(api.inventoryAvailability.check, {
      eventId: target,
      lines: [{ typeId: sm58, quantity: 8 }],
    });

    expect(result.shortages).toHaveLength(1);
    expect(result.shortages[0]).toMatchObject({ typeName: "SM58", needed: 8, owned: 6, claimed: 4, free: 2 });
    expect(result.shortages[0]!.conflicts.map((claim) => [claim.eventId, claim.title, claim.quantity])).toEqual([
      [overlapping, "Overlapping show", 4],
    ]);
  });

  test("edges: touching events, cancelled events and far-off events never conflict", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const { sm58, target } = await seedScenario(t);
    const lines = [{ typeId: sm58, quantity: 5 }];
    await seedEvent(t, { title: "Ends as we start", startAt: BASE - 3 * HOUR, endAt: BASE, lines });
    await seedEvent(t, { title: "Starts as we end", startAt: BASE + 4 * HOUR, endAt: BASE + 8 * HOUR, lines });
    await seedEvent(t, {
      title: "Cancelled overlap",
      startAt: BASE,
      endAt: BASE + 4 * HOUR,
      status: "cancelled",
      lines,
    });
    await seedEvent(t, { title: "Next month", startAt: BASE + 30 * DAY, endAt: BASE + 30 * DAY + HOUR, lines });
    const result = await asUser(t, staff).query(api.inventoryAvailability.check, {
      eventId: target,
      lines: [{ typeId: sm58, quantity: 6 }],
    });
    expect(result.shortages).toEqual([]);

    const justInside = await seedEvent(t, {
      title: "One minute of overlap",
      startAt: BASE + 4 * HOUR - 60_000,
      endAt: BASE + 9 * HOUR,
      lines: [{ typeId: sm58, quantity: 1 }],
    });
    const tight = await asUser(t, staff).query(api.inventoryAvailability.check, {
      eventId: target,
      lines: [{ typeId: sm58, quantity: 6 }, { typeId: sm58, quantity: 1 }],
    });
    expect(tight.shortages[0]).toMatchObject({ needed: 7, claimed: 1, free: 5 });
    expect(tight.shortages[0]!.conflicts.map((claim) => claim.eventId)).toEqual([justInside]);
  });

  test("a long event that began before the window still counts", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    await seedUnits(t, sm58, 3);
    await seedEvent(t, {
      title: "Week-long rental",
      startAt: BASE - 6 * DAY,
      endAt: BASE + 1 * DAY,
      eventType: "Dry Rental",
      lines: [{ typeId: sm58, quantity: 3 }],
    });

    const result = await asUser(t, staff).query(api.inventoryAvailability.check, {
      startAt: BASE,
      endAt: BASE + 4 * HOUR,
      lines: [{ typeId: sm58, quantity: 1 }],
    });

    expect(result.shortages[0]).toMatchObject({ needed: 1, owned: 3, claimed: 3, free: 0 });
  });

  test("shows that run one after another share the same units; overlapping ones add up", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    await seedUnits(t, sm58, 6);
    await seedEvent(t, { title: "Friday show", startAt: BASE + 6 * HOUR, endAt: BASE + 10 * HOUR, lines: [{ typeId: sm58, quantity: 4 }] });
    await seedEvent(t, { title: "Saturday show", startAt: BASE + DAY + 6 * HOUR, endAt: BASE + DAY + 10 * HOUR, lines: [{ typeId: sm58, quantity: 4 }] });
    const window = { startAt: BASE, endAt: BASE + 2 * DAY };

    const sequential = await asUser(t, staff).query(api.inventoryAvailability.check, {
      ...window,
      lines: [{ typeId: sm58, quantity: 2 }],
    });
    expect(sequential.shortages).toEqual([]);

    await seedEvent(t, { title: "Late Friday add-on", startAt: BASE + 8 * HOUR, endAt: BASE + 12 * HOUR, lines: [{ typeId: sm58, quantity: 1 }] });
    const stacked = await asUser(t, staff).query(api.inventoryAvailability.check, {
      ...window,
      lines: [{ typeId: sm58, quantity: 2 }],
    });
    expect(stacked.shortages[0]).toMatchObject({ needed: 2, owned: 6, claimed: 5, free: 1 });
    expect(stacked.shortages[0]!.conflicts).toHaveLength(3);
  });

  test("package lines count their contents, on both sides", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    await seedUnits(t, sm58, 6);
    const now = Date.now();
    const packageId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("inventoryPackages", {
        name: "Vocal kit",
        packagePriceCents: 0,
        active: true,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("inventoryPackageItems", {
        packageId: id,
        typeId: sm58,
        quantity: 2,
        createdAt: now,
        updatedAt: now,
      });
      return id;
    });
    await seedEvent(t, {
      title: "Two vocal kits",
      startAt: BASE,
      endAt: BASE + 4 * HOUR,
      lines: [{ packageId, quantity: 2 }],
    });

    const result = await asUser(t, staff).query(api.inventoryAvailability.check, {
      startAt: BASE,
      endAt: BASE + 4 * HOUR,
      lines: [{ lineKind: "package", packageId, quantity: 2 }],
    });

    expect(result.shortages[0]).toMatchObject({ needed: 4, owned: 6, claimed: 4, free: 2 });
  });

  test("only staff in Arbor Live can ask", async () => {
    const t = makeTest();
    const band = await bandMember(t);
    const sm58 = await seedType(t, "SM58");

    await expect(
      asUser(t, band).query(api.inventoryAvailability.check, {
        startAt: BASE,
        endAt: BASE + HOUR,
        lines: [{ typeId: sm58, quantity: 1 }],
      }),
    ).rejects.toThrow();
  });
});

describe("pickOutUnit", () => {
  const packed = (
    overrides: Partial<Doc<"eventRentalUnits">> = {},
    fulfillment: Partial<Doc<"eventRentalFulfillments">> | null = { status: "completed", completedAt: 100 },
  ) => ({
    unit: {
      _id: "unit" as Id<"eventRentalUnits">,
      outboundStatus: "scanned",
      inventoryItemId: "item" as Id<"inventoryItems">,
      updatedAt: 1,
      ...overrides,
    } as Doc<"eventRentalUnits">,
    fulfillment: fulfillment as Doc<"eventRentalFulfillments"> | null,
  });

  test("out until the return is processed", () => {
    expect(pickOutUnit([packed()])?.since).toBe(100);
    expect(pickOutUnit([packed({ returnStatus: "pending" })])).not.toBeNull();
    expect(pickOutUnit([packed({ returnStatus: "scanned" })])).toBeNull();
    expect(pickOutUnit([packed({ returnStatus: "manual" })])).toBeNull();
  });

  test("a missing or damaged return counts as processed, so the unit isn't out", () => {
    expect(pickOutUnit([packed({ returnStatus: "missing" })])).toBeNull();
    expect(pickOutUnit([packed({ returnStatus: "damaged" })])).toBeNull();
    expect(pickOutUnit([packed({ returnStatus: "no_tag" })])).toBeNull();
  });

  test("two rentals both still out: the one that completed last is the one it's on", () => {
    const older = packed({ _id: "a" as Id<"eventRentalUnits"> }, { status: "completed", completedAt: 100 });
    const newer = packed({ _id: "b" as Id<"eventRentalUnits"> }, { status: "completed", completedAt: 200 });
    expect(pickOutUnit([older, newer])?.unit._id).toBe("b");
    expect(pickOutUnit([newer, older])?.unit._id).toBe("b");
  });

  test("a late return on the earlier rental doesn't hide the later one still out", () => {
    const earlierReturnedLate = packed(
      { _id: "a" as Id<"eventRentalUnits">, returnStatus: "scanned", updatedAt: 9_999 },
      { status: "completed", completedAt: 100 },
    );
    const laterStillOut = packed({ _id: "b" as Id<"eventRentalUnits">, updatedAt: 1 }, { status: "completed", completedAt: 200 });
    expect(pickOutUnit([laterStillOut, earlierReturnedLate])?.unit._id).toBe("b");
  });

  test("a delivery without a completion time is dated by when it started, not by row edits", () => {
    const noCompletedAt = packed({ updatedAt: 9_999 }, { status: "completed", completedAt: undefined, startedAt: 50 });
    expect(pickOutUnit([noCompletedAt])?.since).toBe(50);
  });

  test("gear still being packed, or never packed, is not out", () => {
    expect(pickOutUnit([packed({}, { status: "in_progress" })])).toBeNull();
    expect(pickOutUnit([packed({}, null)])).toBeNull();
    expect(pickOutUnit([packed({ outboundStatus: "pending", inventoryItemId: undefined })])).toBeNull();
  });

  test("the delivery that completed last decides, whatever order the rows were created in", () => {
    const returnedEarlier = packed({ _id: "a" as Id<"eventRentalUnits">, returnStatus: "scanned" }, { status: "completed", completedAt: 50 });
    const outNow = packed({ _id: "b" as Id<"eventRentalUnits"> }, { status: "completed", completedAt: 200 });
    expect(pickOutUnit([returnedEarlier, outNow])?.unit._id).toBe("b");
    expect(pickOutUnit([outNow, returnedEarlier])?.unit._id).toBe("b");
    const returnedLater = packed({ _id: "c" as Id<"eventRentalUnits">, returnStatus: "scanned" }, { status: "completed", completedAt: 300 });
    expect(pickOutUnit([outNow, returnedLater])).toBeNull();
  });
});

describe("out on a rental", () => {
  async function seedRental(
    t: Test,
    itemId: Id<"inventoryItems">,
    opts: {
      eventId: Id<"events">;
      outbound?: "in_progress" | "completed";
      returnStatus?: Doc<"eventRentalUnits">["returnStatus"];
      completedAt?: number;
    },
  ) {
    const now = Date.now();
    await t.run(async (ctx) => {
      const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
        eventId: opts.eventId,
        direction: "outbound",
        status: opts.outbound ?? "completed",
        startedAt: now,
        completedAt: (opts.outbound ?? "completed") === "completed" ? (opts.completedAt ?? now) : undefined,
      });
      await ctx.db.insert("eventRentalUnits", {
        eventId: opts.eventId,
        fulfillmentId,
        inventoryItemId: itemId,
        label: "SM58",
        outboundStatus: "scanned",
        returnStatus: opts.returnStatus,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  test("a delivered, unreturned unit reports the event and date, and the Out filter finds it", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    const [out, shelved] = await seedUnits(t, sm58, 2);
    const eventId = await seedEvent(t, {
      title: "Spring formal rental",
      startAt: BASE,
      endAt: BASE + DAY,
      eventType: "Dry Rental",
    });
    await seedRental(t, out!, { eventId, completedAt: BASE - HOUR });

    const detail = await asUser(t, staff).query(api.inventoryItems.get, { id: out! });
    expect(detail?.outOnRental).toEqual({ eventId, eventTitle: "Spring formal rental", since: BASE - HOUR });
    const onShelf = await asUser(t, staff).query(api.inventoryItems.get, { id: shelved! });
    expect(onShelf?.outOnRental).toBeNull();

    const page = await asUser(t, staff).query(api.inventoryItems.list, {
      paginationOpts: { numItems: 50, cursor: null },
      out: { operator: "is", values: ["out"] },
    });
    expect(page.page.map((row) => row._id)).toEqual([out]);
    const outRows = await asUser(t, staff).query(api.inventoryItems.listOut, {});
    expect(outRows).toEqual({
      rows: [{ itemId: out, eventId, eventTitle: "Spring formal rental", since: BASE - HOUR }],
      truncated: false,
    });
    expect(shelved).toBeDefined();
    const inList = await asUser(t, staff).query(api.inventoryItems.list, {
      paginationOpts: { numItems: 50, cursor: null },
      out: { operator: "is", values: ["in"] },
    });
    expect(inList.page.map((row) => row._id)).toEqual([shelved]);
  });

  test("back on the shelf once returned, and not out while the delivery is still being packed", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    const [returned, packing] = await seedUnits(t, sm58, 2);
    const eventId = await seedEvent(t, { title: "Rental", startAt: BASE, endAt: BASE + DAY, eventType: "Dry Rental" });
    await seedRental(t, returned!, { eventId, returnStatus: "scanned" });
    await seedRental(t, packing!, { eventId, outbound: "in_progress" });

    expect((await asUser(t, staff).query(api.inventoryItems.get, { id: returned! }))?.outOnRental).toBeNull();
    expect((await asUser(t, staff).query(api.inventoryItems.get, { id: packing! }))?.outOnRental).toBeNull();
    const page = await asUser(t, staff).query(api.inventoryItems.list, {
      paginationOpts: { numItems: 50, cursor: null },
      out: { operator: "is", values: ["out"] },
    });
    expect(page.page).toEqual([]);
  });

  test("a stale unreturned row doesn't make a unit out once a later rental came back", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const sm58 = await seedType(t, "SM58");
    const [item] = await seedUnits(t, sm58, 1);
    const first = await seedEvent(t, { title: "Old rental", startAt: BASE - 30 * DAY, endAt: BASE - 29 * DAY });
    const second = await seedEvent(t, { title: "Newer rental", startAt: BASE, endAt: BASE + DAY });
    await seedRental(t, item!, { eventId: first, completedAt: BASE - 30 * DAY });
    await seedRental(t, item!, { eventId: second, returnStatus: "scanned", completedAt: BASE });

    expect((await asUser(t, staff).query(api.inventoryItems.get, { id: item! }))?.outOnRental).toBeNull();
    const page = await asUser(t, staff).query(api.inventoryItems.list, {
      paginationOpts: { numItems: 50, cursor: null },
      out: { operator: "is", values: ["out"] },
    });
    expect(page.page).toEqual([]);
  });
});

describe("out on a rental, overlapping packing sessions", () => {
  test("a row created first but delivered last still decides", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "SM58");
    const [item] = await seedUnits(t, typeId, 1);
    const now = Date.now();
    const eventA = await seedEvent(t, { title: "Rental A", startAt: BASE, endAt: BASE + DAY, eventType: "Dry Rental" });
    const eventB = await seedEvent(t, { title: "Rental B", startAt: BASE, endAt: BASE + DAY, eventType: "Dry Rental" });
    await t.run(async (ctx) => {
      const make = async (eventId: Id<"events">, completedAt: number, returnStatus?: "scanned") => {
        const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
          eventId,
          direction: "outbound",
          status: "completed",
          startedAt: now,
          completedAt,
        });
        await ctx.db.insert("eventRentalUnits", {
          eventId,
          fulfillmentId,
          inventoryItemId: item!,
          label: "SM58",
          outboundStatus: "scanned",
          returnStatus,
          createdAt: now,
          updatedAt: now,
        });
      };
      await make(eventA, BASE + DAY);
      await make(eventB, BASE, "scanned");
    });

    const detail = await asUser(t, staff).query(api.inventoryItems.get, { id: item! });
    expect(detail?.outOnRental).toMatchObject({ eventId: eventA, eventTitle: "Rental A" });
    const { rows } = await asUser(t, staff).query(api.inventoryItems.listOut, {});
    expect(rows.map((row) => [row.itemId, row.eventId])).toEqual([[item, eventA]]);
  });

  test("artists and anonymous viewers get no rental lookup", async () => {
    const t = makeTest();
    const band = await bandMember(t);
    const typeId = await seedType(t, "SM58");
    const [item] = await seedUnits(t, typeId, 1);
    const none = { rows: [], truncated: false };
    expect(await asUser(t, band).query(api.inventoryItems.listOut, {})).toEqual(none);
    expect(await t.query(api.inventoryItems.listOut, {})).toEqual(none);
    expect(item).toBeDefined();
  });
});

describe("out on a rental: one rule for the list, the panel and the QR bar", () => {
  async function addRow(
    t: Test,
    itemId: Id<"inventoryItems">,
    eventId: Id<"events">,
    opts: { completedAt?: number; delivery?: "completed" | "in_progress"; returnStatus?: Doc<"eventRentalUnits">["returnStatus"] } = {},
  ) {
    const now = Date.now();
    await t.run(async (ctx) => {
      const delivery = opts.delivery ?? "completed";
      const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
        eventId,
        direction: "outbound",
        status: delivery,
        startedAt: now,
        completedAt: delivery === "completed" ? (opts.completedAt ?? BASE - HOUR) : undefined,
      });
      await ctx.db.insert("eventRentalUnits", {
        eventId,
        fulfillmentId,
        inventoryItemId: itemId,
        label: "unit",
        outboundStatus: "scanned",
        returnStatus: opts.returnStatus,
        createdAt: now,
        updatedAt: now,
      });
    });
  }

  async function rental(t: Test, title: string) {
    return await seedEvent(t, { title, startAt: BASE, endAt: BASE + DAY, eventType: "Dry Rental" });
  }

  /** What the list, the panel and the QR bar each say about one unit. */
  async function answers(t: Test, staff: TestUser, itemId: Id<"inventoryItems">) {
    const asStaff = asUser(t, staff);
    const panel = await asStaff.query(api.inventoryItems.get, { id: itemId });
    const assetId = await t.run(async (ctx) => (await ctx.db.get(itemId))!.assetId!);
    const bar = await asStaff.query(api.inventoryItems.staffFinderContext, { assetId });
    const { rows } = await asStaff.query(api.inventoryItems.listOut, {});
    const filtered = await asStaff.query(api.inventoryItems.list, {
      paginationOpts: { numItems: 100, cursor: null },
      out: { operator: "is", values: ["out"] },
    });
    const listed = rows.find((row) => row.itemId === itemId)?.eventId ?? null;
    expect(bar?.outOnRental?.eventId ?? null).toBe(panel?.outOnRental?.eventId ?? null);
    expect(listed).toBe(panel?.outOnRental?.eventId ?? null);
    expect(filtered.page.some((row) => row._id === itemId)).toBe(listed !== null);
    return { panel, bar };
  }

  test("a mic scanned back in is not out just because its case is", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Case");
    const [caseItem, mic] = await seedUnits(t, typeId, 2);
    await t.run(async (ctx) => ctx.db.patch(mic!, { containedInAssetId: caseItem }));
    const eventId = await rental(t, "Gala rental");
    await addRow(t, caseItem!, eventId);
    await addRow(t, mic!, eventId, { returnStatus: "scanned" });

    const caseAnswer = await answers(t, staff, caseItem!);
    expect(caseAnswer.panel?.outOnRental).toMatchObject({ eventId });
    const micAnswer = await answers(t, staff, mic!);
    expect(micAnswer.panel?.outOnRental).toBeNull();
    expect(micAnswer.panel?.outInCase).toBeNull();
    expect(micAnswer.bar?.outInCase).toBeNull();
  });

  test("a unit moved into an out case keeps its shelf; the case is the fact", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Case");
    const [caseItem, moved] = await seedUnits(t, typeId, 2);
    await t.run(async (ctx) => ctx.db.patch(moved!, { containedInAssetId: caseItem }));
    const eventId = await rental(t, "Gala rental");
    await addRow(t, caseItem!, eventId);
    const caseTag = await t.run(async (ctx) => (await ctx.db.get(caseItem!))!.assetId!);

    const { panel, bar } = await answers(t, staff, moved!);
    expect(panel?.outOnRental).toBeNull();
    expect(panel?.outInCase).toMatchObject({ caseItemId: caseItem, caseLabel: caseTag, eventId, eventTitle: "Gala rental" });
    expect(bar?.outInCase).toMatchObject({ caseItemId: caseItem });
  });

  test("a retired unit is never out, and the QR bar says it's retired", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Mic");
    const [gone] = await seedUnits(t, typeId, 1);
    await t.run(async (ctx) =>
      ctx.db.patch(gone!, { lifecycle: "retired", retirement: { reason: "lost", retiredAt: BASE, retiredByUserId: "u" } }),
    );
    await addRow(t, gone!, await rental(t, "Old rental"));

    const { panel, bar } = await answers(t, staff, gone!);
    expect(panel?.outOnRental).toBeNull();
    expect(bar).toMatchObject({ lifecycle: "retired", outOnRental: null });
  });

  test("a real rental under many staged deliveries is still found", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Mic");
    const [mic] = await seedUnits(t, typeId, 1);
    const real = await rental(t, "Real rental");
    await addRow(t, mic!, real, { completedAt: BASE - 2 * HOUR });
    for (let index = 0; index < 12; index += 1) {
      await addRow(t, mic!, await rental(t, `Staged ${index}`), { delivery: "in_progress" });
    }

    const { panel } = await answers(t, staff, mic!);
    expect(panel?.outOnRental).toMatchObject({ eventId: real, eventTitle: "Real rental" });
  });

  test("a later rental that was returned puts the unit back, in every view", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Mic");
    const [mic] = await seedUnits(t, typeId, 1);
    await addRow(t, mic!, await rental(t, "Forgotten return"), { completedAt: BASE - 30 * DAY });
    await addRow(t, mic!, await rental(t, "Later, returned"), { completedAt: BASE - DAY, returnStatus: "scanned" });

    const { panel } = await answers(t, staff, mic!);
    expect(panel?.outOnRental).toBeNull();
  });

  test("a unit far down a long list is still marked out, and the filter finds it", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const typeId = await seedType(t, "Cable");
    const now = Date.now();
    const lastId = await t.run(async (ctx) => {
      let id: Id<"inventoryItems"> | undefined;
      for (let index = 0; index < 620; index += 1) {
        id = await ctx.db.insert("inventoryItems", {
          assetId: `CBL-${String(index).padStart(4, "0")}`,
          typeId,
          createdAt: now,
          updatedAt: now,
        });
      }
      return id!;
    });
    await addRow(t, lastId, await rental(t, "Late rental"));

    const { panel } = await answers(t, staff, lastId);
    expect(panel?.outOnRental).toMatchObject({ eventTitle: "Late rental" });
  });

  test("artists get no out state from the panel or the Out filter", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const band = await bandMember(t);
    const typeId = await seedType(t, "Mic");
    const [mic] = await seedUnits(t, typeId, 1);
    await addRow(t, mic!, await rental(t, "Gala rental"));
    expect((await asUser(t, staff).query(api.inventoryItems.get, { id: mic! }))?.outOnRental).not.toBeNull();

    const detail = await asUser(t, band).query(api.inventoryItems.get, { id: mic! });
    expect(detail?.outOnRental).toBeNull();
    expect(detail?.outInCase).toBeNull();
    const out = await asUser(t, band).query(api.inventoryItems.list, {
      paginationOpts: { numItems: 50, cursor: null },
      out: { operator: "is", values: ["out"] },
    });
    expect(out.page).toEqual([]);
  });

  async function seedManyOut(t: Test, count: number) {
    const typeId = await seedType(t, "Cable");
    const eventId = await rental(t, "Big rental");
    const now = Date.now();
    await t.run(async (ctx) => {
      const fulfillmentId = await ctx.db.insert("eventRentalFulfillments", {
        eventId,
        direction: "outbound",
        status: "completed",
        startedAt: now,
        completedAt: BASE - HOUR,
      });
      for (let index = 0; index < count; index += 1) {
        const itemId = await ctx.db.insert("inventoryItems", { assetId: `OUT-${index}`, typeId, createdAt: now, updatedAt: now });
        await ctx.db.insert("eventRentalUnits", {
          eventId,
          fulfillmentId,
          inventoryItemId: itemId,
          label: "Cable",
          outboundStatus: "scanned",
          createdAt: now,
          updatedAt: now,
        });
      }
    });
  }

  test("exactly the cap is complete; one more says it may be incomplete", async () => {
    const exact = makeTest();
    const staffA = await arborStaff(exact);
    await seedManyOut(exact, OUT_CAP);
    const atCap = await asUser(exact, staffA).query(api.inventoryItems.listOut, {});
    expect(atCap.truncated).toBe(false);
    expect(atCap.rows.length).toBe(OUT_CAP);

    const over = makeTest();
    const staffB = await arborStaff(over);
    await seedManyOut(over, OUT_CAP + 1);
    const pastCap = await asUser(over, staffB).query(api.inventoryItems.listOut, {});
    expect(pastCap.truncated).toBe(true);
    expect(pastCap.rows.length).toBe(OUT_CAP);
  });
});

describe("inventoryItems.staffFinderContext", () => {
  async function seedTagged(t: Test) {
    const typeId = await seedType(t, "SM58");
    const [itemId] = await seedUnits(t, typeId, 1, undefined, "QR");
    const assetId = await t.run(async (ctx) => (await ctx.db.get(itemId!))!.assetId!);
    return { itemId: itemId!, assetId };
  }

  test("staff get the unit to act on; anonymous visitors and artists get nothing", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const band = await bandMember(t);
    const { itemId, assetId } = await seedTagged(t);

    const forStaff = await asUser(t, staff).query(api.inventoryItems.staffFinderContext, { assetId });
    expect(forStaff).toMatchObject({ itemId, assetId, typeName: "SM58", locationPath: null, outOnRental: null });
    expect(await t.query(api.inventoryItems.staffFinderContext, { assetId })).toBeNull();
    expect(await asUser(t, band).query(api.inventoryItems.staffFinderContext, { assetId })).toBeNull();
  });

  test("the public finder payload is unchanged for staff and anonymous alike", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const { assetId } = await seedTagged(t);

    const anonymous = await t.query(api.publicInventory.equipmentByAssetId, { assetId });
    const asStaff = await asUser(t, staff).query(api.publicInventory.equipmentByAssetId, { assetId });
    expect(asStaff).toEqual(anonymous);
    expect(Object.keys(anonymous ?? {}).sort()).toEqual(["assetId", "lostFound", "type"]);
  });
});

describe("borrow request loan progress", () => {
  test("approved requests carry when the pickup and return were completed", async () => {
    const t = makeTest();
    const staff = await arborStaff(t);
    const now = Date.now();
    const eventId = await seedEvent(t, {
      title: "Borrow",
      startAt: BASE,
      endAt: BASE + DAY,
      eventType: "Dry Rental",
    });
    const requestId = await t.run(async (ctx) => {
      await ctx.db.insert("eventRentalFulfillments", {
        eventId,
        direction: "outbound",
        status: "completed",
        startedAt: now,
        completedAt: BASE,
      });
      return await ctx.db.insert("equipmentBorrowRequests", {
        status: "approved",
        requestNumber: "ALBRW-TEST",
        requesterUserId: staff._id,
        requesterName: "Requester",
        requesterEmail: "requester@arbor.test",
        purpose: "Backyard show",
        startAt: BASE,
        endAt: BASE + DAY,
        lines: [],
        convertedEventId: eventId,
        createdAt: now,
        updatedAt: now,
      });
    });

    const rows = await asUser(t, staff).query(api.equipmentBorrowRequests.list, {});
    expect(rows.find((row) => row._id === requestId)).toMatchObject({ pickedUpAt: BASE, returnDueAt: BASE + DAY });
    expect(rows.find((row) => row._id === requestId)?.returnedAt).toBeUndefined();

    await t.run(async (ctx) => {
      await ctx.db.insert("eventRentalFulfillments", {
        eventId,
        direction: "return",
        status: "completed",
        startedAt: now,
        completedAt: BASE + DAY,
      });
    });
    const after = await asUser(t, staff).query(api.equipmentBorrowRequests.list, {});
    expect(after.find((row) => row._id === requestId)).toMatchObject({ pickedUpAt: BASE, returnedAt: BASE + DAY });
  });
});
