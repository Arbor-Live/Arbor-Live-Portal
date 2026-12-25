// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { reminderDayKey } from "./email/constants";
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

const DAY = 24 * 60 * 60 * 1000;

const arborOrgs = new WeakMap<Test, Promise<{ organizationId: string }>>();

async function arborStaff(t: Test, role: "admin" | "member"): Promise<TestUser> {
  const user = await createUser(t, { role });
  if (!arborOrgs.has(t)) arborOrgs.set(t, createOrg(t, { type: "arbor_internal" }));
  const arbor = await arborOrgs.get(t)!;
  await addMembership(t, user._id, arbor.organizationId, role === "admin" ? "org_admin" : "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  return user;
}

type InvoiceSeed = {
  number: string;
  /** Days before now the invoice was due (negative: still in the future). */
  dueDaysAgo?: number;
  open?: boolean;
  approval?: "approved" | "pending";
  status?: "draft" | "finalized" | "void";
  paidDaysAgo?: number;
  totalUsd?: number;
  /** Days from now the linked event starts (negative: already over). */
  eventStartsInDays?: number;
};

async function seedInvoice(t: Test, seed: InvoiceSeed): Promise<Id<"invoices">> {
  const now = Date.now();
  return await t.run(async (ctx) => {
    const invoiceId = await ctx.db.insert("invoices", {
      invoiceNumber: seed.number,
      status: seed.status ?? "finalized",
      issueDate: "2026-01-01",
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
      subtotalUsd: seed.totalUsd ?? 1000,
      totalUsd: seed.totalUsd ?? 1000,
      clientApprovalStatus: seed.approval ?? "approved",
      approvedAt: now - 200 * DAY,
      billingFinalizedAt: seed.open === false ? undefined : now - 200 * DAY,
      dueDate:
        seed.dueDaysAgo === undefined ? undefined : reminderDayKey(now - seed.dueDaysAgo * DAY),
      paymentReceivedAt: seed.paidDaysAgo === undefined ? undefined : now - seed.paidDaysAgo * DAY,
      createdAt: now - 200 * DAY,
      updatedAt: now - 200 * DAY,
    });
    if (seed.eventStartsInDays !== undefined) {
      const startAt = now + seed.eventStartsInDays * DAY;
      await ctx.db.insert("events", {
        title: `Event for ${seed.number}`,
        status: "ready",
        visibility: "internal",
        invoiceId,
        startAt,
        endAt: startAt + 4 * 3_600_000,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    return invoiceId;
  });
}

const getInvoice = (t: Test, id: Id<"invoices">) => t.run((ctx) => ctx.db.get(id));

describe("markPaymentReceived", () => {
  test("one tap records it paid now, who recorded it, and when", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const id = await seedInvoice(t, { number: "INV-1", dueDaysAgo: -10 });

    const before = Date.now();
    await asUser(t, staff).mutation(api.paymentProof.markPaymentReceived, { invoiceId: id });

    const invoice = await getInvoice(t, id);
    expect(invoice?.paymentReceivedAt).toBeGreaterThanOrEqual(before);
    expect(invoice?.paymentReceivedByUserId).toBe(staff._id);
    expect(invoice?.paymentRecordedAt).toBeGreaterThanOrEqual(before);
    expect(invoice?.paymentReceivedAmountUsd).toBeUndefined();
    expect(invoice?.paymentReceivedReference).toBeUndefined();
  });

  test("stores the received day, amount and reference staff entered", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const id = await seedInvoice(t, { number: "INV-2", dueDaysAgo: -10 });
    const receivedDate = reminderDayKey(Date.now() - 5 * DAY);

    await asUser(t, staff).mutation(api.paymentProof.markPaymentReceived, {
      invoiceId: id,
      receivedDate,
      amountUsd: 987.654,
      reference: "  ASSU ePay 24278  ",
    });

    const invoice = await getInvoice(t, id);
    expect(reminderDayKey(invoice!.paymentReceivedAt!)).toBe(receivedDate);
    expect(invoice?.paymentReceivedAmountUsd).toBe(987.65);
    expect(invoice?.paymentReceivedReference).toBe("ASSU ePay 24278");
  });

  test("refuses a future date, a negative amount, and a second mark", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const id = await seedInvoice(t, { number: "INV-3", dueDaysAgo: -10 });
    const as = asUser(t, staff);

    await expect(
      as.mutation(api.paymentProof.markPaymentReceived, {
        invoiceId: id,
        receivedDate: reminderDayKey(Date.now() + 3 * DAY),
      }),
    ).rejects.toThrow(/future/);
    await expect(
      as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id, amountUsd: -1 }),
    ).rejects.toThrow(/\$0 or more/);

    await as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id });
    await expect(as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id })).rejects.toThrow(
      /already marked received/,
    );
  });

  test("refuses a date that doesn't exist on the calendar", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const id = await seedInvoice(t, { number: "INV-8", dueDaysAgo: -10 });
    const as = asUser(t, staff);

    for (const receivedDate of ["2026-02-31", "2026-13-01", "2025-02-29"]) {
      await expect(
        as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id, receivedDate }),
      ).rejects.toThrow(/YYYY-MM-DD/);
    }
    expect((await getInvoice(t, id))?.paymentReceivedAt).toBeUndefined();
  });

  test("warns when payment isn't open yet, and records it anyway on request", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const id = await seedInvoice(t, { number: "INV-4", open: false, eventStartsInDays: 20 });
    const as = asUser(t, staff);

    await expect(as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id })).rejects.toThrow(
      /isn't open yet/,
    );
    expect((await getInvoice(t, id))?.paymentReceivedAt).toBeUndefined();

    await as.mutation(api.paymentProof.markPaymentReceived, { invoiceId: id, recordAnyway: true });
    expect((await getInvoice(t, id))?.paymentReceivedAt).toBeDefined();
  });
});

describe("undoPaymentReceived", () => {
  test("an admin clears what was recorded and the invoice is unpaid again", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const admin = await arborStaff(t, "admin");
    const id = await seedInvoice(t, { number: "INV-5", dueDaysAgo: -10 });
    await asUser(t, staff).mutation(api.paymentProof.markPaymentReceived, {
      invoiceId: id,
      amountUsd: 1000,
      reference: "check 118",
    });

    const before = Date.now();
    await asUser(t, admin).mutation(api.paymentProof.undoPaymentReceived, { invoiceId: id });

    const invoice = await getInvoice(t, id);
    expect(invoice?.paymentReceivedAt).toBeUndefined();
    expect(invoice?.paymentReceivedByUserId).toBeUndefined();
    expect(invoice?.paymentReceivedAmountUsd).toBeUndefined();
    expect(invoice?.paymentReceivedReference).toBeUndefined();
    expect(invoice?.paymentUndoneByUserId).toBe(admin._id);
    expect(invoice?.paymentUndoneAt).toBeGreaterThanOrEqual(before);

    await asUser(t, staff).mutation(api.paymentProof.markPaymentReceived, { invoiceId: id });
    expect((await getInvoice(t, id))?.paymentUndoneAt).toBeUndefined();
  });

  test("is admin only, and only for an invoice that is marked received", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    const admin = await arborStaff(t, "admin");
    const paid = await seedInvoice(t, { number: "INV-6", dueDaysAgo: -10, paidDaysAgo: 1 });
    const unpaid = await seedInvoice(t, { number: "INV-7", dueDaysAgo: -10 });

    await expect(
      asUser(t, staff).mutation(api.paymentProof.undoPaymentReceived, { invoiceId: paid }),
    ).rejects.toThrow(/Admin access required/);
    expect((await getInvoice(t, paid))?.paymentReceivedAt).toBeDefined();
    await expect(
      asUser(t, admin).mutation(api.paymentProof.undoPaymentReceived, { invoiceId: unpaid }),
    ).rejects.toThrow(/isn't marked received/);
  });
});

describe("Payments tab membership", () => {
  async function boardGroups(t: Test, user: TestUser) {
    const { items: board } = await asUser(t, user).query(api.paymentProof.listPaymentsBoard, {});
    const numbers = board.map((item) => item.row.invoiceNumber);
    // A duplicated row would collapse in the lookup below, so count them first.
    expect(new Set(numbers).size).toBe(numbers.length);
    return Object.fromEntries(board.map((item) => [item.row.invoiceNumber, item.group]));
  }

  test("puts every invoice in one group and leaves out what isn't collectable", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    await seedInvoice(t, { number: "WAITING", dueDaysAgo: -10, eventStartsInDays: -5 });
    await seedInvoice(t, { number: "PAST-DUE", dueDaysAgo: 10, eventStartsInDays: -20 });
    await seedInvoice(t, { number: "OVERDUE", dueDaysAgo: 40, eventStartsInDays: -60 });
    await seedInvoice(t, { number: "NOT-OPEN", open: false, dueDaysAgo: -30, eventStartsInDays: 20 });
    await seedInvoice(t, { number: "OLD-UNPAID", dueDaysAgo: 400, eventStartsInDays: -420 });
    await seedInvoice(t, { number: "OLD-NO-EVENT", dueDaysAgo: 300 });
    await seedInvoice(t, { number: "PAID-RECENT", paidDaysAgo: 10, eventStartsInDays: -30 });
    await seedInvoice(t, { number: "PAID-LONG-AGO", paidDaysAgo: 120, eventStartsInDays: -150 });
    await seedInvoice(t, { number: "UNAPPROVED", approval: "pending", status: "draft" });
    await seedInvoice(t, { number: "VOID", status: "void", dueDaysAgo: 10 });

    const groups = await boardGroups(t, staff);
    expect(Object.keys(groups)).toHaveLength(7);
    expect(groups).toEqual({
      WAITING: "pending",
      "PAST-DUE": "pending",
      OVERDUE: "overdue",
      "NOT-OPEN": "not_open",
      "OLD-UNPAID": "overdue",
      "OLD-NO-EVENT": "overdue",
      "PAID-RECENT": "received",
    });
  });

  test("rows carry what mark received prefills: total plus late fee, and days past due", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    await seedInvoice(t, { number: "PAST-DUE", dueDaysAgo: 10, totalUsd: 500 });
    await seedInvoice(t, { number: "OVERDUE", dueDaysAgo: 40, totalUsd: 500 });
    await seedInvoice(t, { number: "NOT-OPEN", open: false, dueDaysAgo: 40, totalUsd: 500 });

    const { items: board, openTruncated, paidTruncated } = await asUser(t, staff).query(
      api.paymentProof.listPaymentsBoard,
      {},
    );
    expect(openTruncated).toBe(false);
    expect(paidTruncated).toBe(false);
    const row = (number: string) => board.find((item) => item.row.invoiceNumber === number)!.row;
    expect(row("PAST-DUE")).toMatchObject({ daysPastDue: 10, amountDueUsd: 500, isOverdue: false });
    expect(row("OVERDUE")).toMatchObject({ daysPastDue: 40, amountDueUsd: 525, lateFeeUsd: 25, isOverdue: true });
    expect(row("NOT-OPEN")).toMatchObject({ paymentOpen: false, amountDueUsd: 500 });
  });
});

describe("amounts and paid invoices on the board", () => {
  async function row(t: Test, user: TestUser, number: string) {
    const { items } = await asUser(t, user).query(api.paymentProof.listPaymentsBoard, {});
    return items.find((item) => item.row.invoiceNumber === number)!.row;
  }

  test("rounds the amount due to whole cents, so the prefill has no float drift", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    // 100.02 + 50 is 150.01999999999998 in floating point.
    await seedInvoice(t, { number: "DRIFT", dueDaysAgo: 65, totalUsd: 100.02 });
    const drift = await row(t, staff, "DRIFT");
    expect(drift.lateFeeUsd).toBe(50);
    expect(drift.amountDueUsd).toBe(150.02);
    expect(String(drift.amountDueUsd)).toBe("150.02");
  });

  test("a paid invoice shows no late fee, no days past due and no overdue state", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    // Due 100 days ago and paid 10 days ago: three late fees would otherwise be showing.
    await seedInvoice(t, { number: "PAID-LATE", dueDaysAgo: 100, paidDaysAgo: 10, totalUsd: 400 });
    const paid = await row(t, staff, "PAID-LATE");
    expect(paid).toMatchObject({
      lateFeeUsd: 0,
      daysPastDue: 0,
      isOverdue: false,
      amountDueUsd: 400,
    });
    const details = await asUser(t, staff).query(api.paymentProof.getByInvoiceId, {
      invoiceId: (await t.run((ctx) => ctx.db.query("invoices").collect())).find((i) => i.invoiceNumber === "PAID-LATE")!._id,
    });
    expect(details).toMatchObject({ lateFeeUsd: 0, daysPastDue: 0, isOverdue: false, status: "payment_received" });
    expect(await asUser(t, staff).query(api.paymentProof.listByQueue, { queue: "overdue" })).toEqual([]);
  });
});

describe("listBoard for the previous frontend bundle", () => {
  test("is a bare array that files not-open estimates as waiting", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    await seedInvoice(t, { number: "WAITING", dueDaysAgo: -10, eventStartsInDays: -5 });
    await seedInvoice(t, { number: "NOT-OPEN", open: false, dueDaysAgo: -30, eventStartsInDays: 20 });

    const board = await asUser(t, staff).query(api.paymentProof.listBoard, {});
    expect(Array.isArray(board)).toBe(true);
    expect(board).toHaveLength(2);
    expect(Object.fromEntries(board.map((item) => [item.row.invoiceNumber, item.group]))).toEqual({
      WAITING: "pending",
      "NOT-OPEN": "pending",
    });
  });
});

describe("invoice list rows for old and new bundles", () => {
  async function listRow(t: Test, user: TestUser, number: string) {
    const rows = await asUser(t, user).query(api.invoices.listEnriched, { excludeClosed: true });
    return rows.find((invoice) => invoice.invoiceNumber === number)!;
  }

  test("a past due invoice is `overdue` in paymentStatus for tabs opened before the deploy, `past_due` in paymentStage", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    await seedInvoice(t, { number: "PAST", dueDaysAgo: 10, totalUsd: 300 });
    const past = await listRow(t, staff, "PAST");
    expect(past).toMatchObject({
      paymentStatus: "overdue",
      paymentStage: "past_due",
      daysPastDue: 10,
      daysOverdue: 10,
    });
  });

  test("a truly overdue invoice reads overdue in both, and other stages are the same in both", async () => {
    const t = makeTest();
    const staff = await arborStaff(t, "member");
    await seedInvoice(t, { number: "LATE", dueDaysAgo: 40 });
    await seedInvoice(t, { number: "WAITING", dueDaysAgo: -10 });
    expect(await listRow(t, staff, "LATE")).toMatchObject({ paymentStatus: "overdue", paymentStage: "overdue" });
    expect(await listRow(t, staff, "WAITING")).toMatchObject({
      paymentStatus: "payment_pending",
      paymentStage: "payment_pending",
    });
  });
});
