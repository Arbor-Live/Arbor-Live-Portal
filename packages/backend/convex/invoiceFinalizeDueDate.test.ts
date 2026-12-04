// @vitest-environment edge-runtime
import { addPacificCalendarDays, pacificDateKey } from "@arbor/format";
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { recordInvoiceRevision, snapshotInvoice } from "./lib/invoiceRevisions";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

const DAY = 24 * 60 * 60 * 1000;
const dayKey = (offsetDays: number) => pacificDateKey(addPacificCalendarDays(Date.now(), offsetDays));

async function seedApprovedInvoice(t: Test, dueDate: string) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("invoices", {
      invoiceNumber: "ALINV-DUEDATE1",
      status: "finalized",
      issueDate: dayKey(-60),
      dueDate,
      managerUserId: "manager",
      managerName: "Alex Manager",
      clientEmail: "jordan@client.test",
      equipmentPricingMode: "subsidized",
      crewRateMode: "normal",
      discountType: "amount",
      discountValue: 0,
      discountAmountUsd: 0,
      equipmentSubtotalUsd: 0,
      externalRentalsSubtotalUsd: 0,
      artistsSubtotalUsd: 0,
      crewSubtotalUsd: 0,
      feesSubtotalUsd: 200,
      subtotalUsd: 200,
      totalUsd: 200,
      clientApprovalStatus: "approved",
      approvedAt: now - 60 * DAY,
      createdAt: now - 60 * DAY,
      updatedAt: now,
    }),
  );
}

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function dueDateOf(t: Test, invoiceId: Id<"invoices">) {
  return await t.run(async (ctx) => (await ctx.db.get(invoiceId))?.dueDate);
}

test("first finalize after the due date passed needs a new due date", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const pastDue = dayKey(-33);
  const invoiceId = await seedApprovedInvoice(t, pastDue);

  expect(await staff.query(api.invoices.getFinalizeDueDateCheck, { id: invoiceId, nowMs: Date.now() })).toEqual({
    needsNewDueDate: true,
  });
  await expect(staff.mutation(api.invoices.finalizeBilling, { id: invoiceId })).rejects.toThrow(
    /passed before payment opened/,
  );
  await expect(
    staff.mutation(api.invoices.finalizeBilling, { id: invoiceId, dueDate: dayKey(-1) }),
  ).rejects.toThrow(/today or later/);
  const nextYear = new Date().getUTCFullYear() + 1;
  for (const impossible of [`${nextYear}-02-31`, `${nextYear}-13-01`, `${nextYear}-01-32`, `${nextYear}-02-00`]) {
    await expect(
      staff.mutation(api.invoices.finalizeBilling, { id: invoiceId, dueDate: impossible }),
    ).rejects.toThrow(/today or later/);
  }

  const newDue = dayKey(30);
  await staff.mutation(api.invoices.finalizeBilling, { id: invoiceId, dueDate: newDue });
  expect(await dueDateOf(t, invoiceId)).toBe(newDue);
});

test("re-finalizing an invoice the client could already pay keeps its passed due date", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const pastDue = dayKey(-33);
  const invoiceId = await seedApprovedInvoice(t, pastDue);
  // First finalized a month before the due date, then reopened (e.g. to give a discount).
  await t.run(async (ctx) => {
    const invoice = (await ctx.db.get(invoiceId))!;
    await recordInvoiceRevision(ctx, invoiceId, await snapshotInvoice(ctx, invoice), {
      kind: "final",
      at: Date.now() - 60 * DAY,
    });
  });

  expect(await staff.query(api.invoices.getFinalizeDueDateCheck, { id: invoiceId, nowMs: Date.now() })).toEqual({
    needsNewDueDate: false,
  });
  await staff.mutation(api.invoices.finalizeBilling, { id: invoiceId });
  expect(await dueDateOf(t, invoiceId)).toBe(pastDue);
});

test("finalizing before the due date needs nothing extra", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const due = dayKey(10);
  const invoiceId = await seedApprovedInvoice(t, due);
  await staff.mutation(api.invoices.finalizeBilling, { id: invoiceId });
  expect(await dueDateOf(t, invoiceId)).toBe(due);
});
