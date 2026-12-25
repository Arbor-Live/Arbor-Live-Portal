// @vitest-environment edge-runtime
import { expect, it } from "vitest";
import { api } from "./_generated/api";
import { seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
} from "./test/setup.helpers";

async function world() {
  const t = makeTest();
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const admin = await createUser(t, { role: "admin" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, admin._id, arbor.organizationId);
  return { t, api: asUser(t, admin) };
}

it("points a booking-request quote at the request portal and any other quote at the public quote page", async () => {
  const { t, api: admin } = await world();
  const requestId = await seedRequest(t);
  await t.run(async (ctx) => ctx.db.patch(requestId, { publicToken: "req-token" }));
  const fromRequest = await seedInvoice(t, {
    invoiceNumber: "ALINV-PORTAL01",
    sourceEventRequestId: requestId,
  });
  const standalone = await seedInvoice(t, { invoiceNumber: "ALINV-PORTAL02" });
  await t.run(async (ctx) => {
    await ctx.db.patch(fromRequest, { publicApprovalToken: "quote-token-a" });
    await ctx.db.patch(standalone, { publicApprovalToken: "quote-token-b" });
  });

  const rows = await admin.query(api.invoices.listEnriched, {});
  const portalFor = (id: typeof fromRequest) => rows.find((row) => row._id === id)?.clientPortal;
  expect(portalFor(fromRequest)).toEqual({ portal: "request", path: "/request/track/req-token" });
  expect(portalFor(standalone)).toEqual({ portal: "quote", path: "/event/quote-token-b" });

  const sheet = await admin.query(api.invoices.get, { id: fromRequest });
  expect(sheet?.clientPortal).toEqual({ portal: "request", path: "/request/track/req-token" });
}, 30_000);

it("offers no link when the request portal has expired", async () => {
  const { t, api: admin } = await world();
  const requestId = await seedRequest(t);
  await t.run(async (ctx) =>
    ctx.db.patch(requestId, { publicToken: "old-token", submittedAt: Date.now() - 400 * 24 * 60 * 60 * 1000 }),
  );
  const invoiceId = await seedInvoice(t, {
    invoiceNumber: "ALINV-PORTAL03",
    sourceEventRequestId: requestId,
  });
  await t.run(async (ctx) => ctx.db.patch(invoiceId, { publicApprovalToken: "quote-token-c" }));

  const rows = await admin.query(api.invoices.listEnriched, {});
  expect(rows.find((row) => row._id === invoiceId)?.clientPortal).toBeNull();
});

it("offers no link for a void quote, an expired quote link, or a request quote whose request has no portal token", async () => {
  const { t, api: admin } = await world();
  const voided = await seedInvoice(t, { invoiceNumber: "ALINV-PORTAL04" });
  const expired = await seedInvoice(t, { invoiceNumber: "ALINV-PORTAL05" });
  const requestId = await seedRequest(t);
  const noRequestToken = await seedInvoice(t, {
    invoiceNumber: "ALINV-PORTAL06",
    sourceEventRequestId: requestId,
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(voided, { status: "void", publicApprovalToken: "quote-token-d" });
    await ctx.db.patch(expired, {
      publicApprovalToken: "quote-token-e",
      publicApprovalTokenExpiresAt: Date.now() - 1000,
    });
    await ctx.db.patch(noRequestToken, { publicApprovalToken: "quote-token-f" });
  });

  const rows = await admin.query(api.invoices.listEnriched, { status: undefined });
  for (const id of [voided, expired, noRequestToken]) {
    const row = rows.find((candidate) => candidate._id === id);
    expect(row).toBeDefined();
    expect(row!.clientPortal).toBeNull();
  }
}, 30_000);
