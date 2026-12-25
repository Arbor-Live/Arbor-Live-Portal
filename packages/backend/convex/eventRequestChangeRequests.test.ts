// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import { addMembership, asUser, createOrg, createUser, makeTest, setActiveOrg, type Test } from "./test/setup.helpers";

const REQUEST_TOKEN = "req_change_request_visible";

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function seedSentRequest(t: Test, requestNumber: string) {
  const requestId = await seedRequest(t, { requestNumber });
  const invoiceId = await seedInvoice(t, {
    invoiceNumber: `ALINV-${requestNumber}`,
    sourceEventRequestId: requestId,
  });
  await t.run(async (ctx) => {
    const now = Date.now();
    const termsId = await ctx.db.insert("invoiceTerms", {
      label: "Standard",
      version: "1",
      markdown: "Terms",
      active: true,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(invoiceId, {
      status: "finalized",
      clientReviewReadyAt: now,
      termsIds: [termsId],
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "fee",
      order: 0,
      label: "Photographer",
      quantity: 1,
      rateUsd: 500,
      amountUsd: 500,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(requestId, {
      status: "pending_client",
      linkedInvoiceId: invoiceId,
      publicToken: REQUEST_TOKEN,
    });
  });
  return { requestId, invoiceId };
}

test("staff see what the client asked for once they request changes", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { requestId, invoiceId } = await seedSentRequest(t, "ALREQ-CHG1");

  const before = await staff.query(api.eventRequests.get, { id: requestId });
  expect(before?.status).toBe("pending_client");
  expect(before?.changeRequest).toBeUndefined();

  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "Please drop the second monitor",
  });

  const detail = await staff.query(api.eventRequests.get, { id: requestId });
  expect(detail).toMatchObject({
    status: "action_required",
    clientApprovalStatus: "changes_requested",
    changeRequest: { note: "Please drop the second monitor" },
  });
  expect(detail?.changeRequest?.requestedAt).toBeGreaterThan(0);

  const rows = await staff.query(api.eventRequests.list, {});
  const row = rows.find((candidate) => candidate._id === requestId);
  expect(row).toMatchObject({
    clientApprovalStatus: "changes_requested",
    changeRequest: { note: "Please drop the second monitor" },
  });

  const revisions = await t.run(async (ctx) =>
    ctx.db
      .query("invoiceRevisions")
      .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
      .take(10),
  );
  expect(revisions.map((revision) => revision.kind)).toEqual(["changes_requested"]);
});

test("the note comes from the newest change request, and clears once staff reply", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { requestId, invoiceId } = await seedSentRequest(t, "ALREQ-CHG2");

  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "First ask",
  });
  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Done." });
  expect((await staff.query(api.eventRequests.get, { id: requestId }))?.changeRequest).toBeUndefined();

  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "Second ask",
  });
  const detail = await staff.query(api.eventRequests.get, { id: requestId });
  expect(detail?.changeRequest?.note).toBe("Second ask");
});

test("a request made before revisions existed still shows the note from the invoice", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { requestId, invoiceId } = await seedSentRequest(t, "ALREQ-CHG3");
  await t.run(async (ctx) => {
    await ctx.db.patch(invoiceId, {
      clientApprovalStatus: "changes_requested",
      clientApprovalNote: "Older request",
      changesRequestedAt: 1_700_000_000_000,
    });
    await ctx.db.patch(requestId, { status: "action_required" });
  });

  const detail = await staff.query(api.eventRequests.get, { id: requestId });
  expect(detail?.changeRequest).toMatchObject({ note: "Older request", requestedAt: 1_700_000_000_000 });
});

test("a withdrawn quote still shows the client's note but is off the portal", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { requestId, invoiceId } = await seedSentRequest(t, "ALREQ-CHG5");

  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "Move load-in earlier",
  });
  expect((await staff.query(api.eventRequests.get, { id: requestId }))?.quoteOnPortal).toBe(true);

  await staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId });
  const detail = await staff.query(api.eventRequests.get, { id: requestId });
  expect(detail).toMatchObject({ quoteOnPortal: false, changeRequest: { note: "Move load-in earlier" } });
  const row = (await staff.query(api.eventRequests.list, {})).find((candidate) => candidate._id === requestId);
  expect(row?.quoteOnPortal).toBe(false);
});

test("a declined request carries no change request, in the page or the inbox", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { requestId } = await seedSentRequest(t, "ALREQ-CHG6");
  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "Too late",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(requestId, { status: "declined" });
  });

  const detail = await staff.query(api.eventRequests.get, { id: requestId });
  expect(detail?.changeRequest).toBeUndefined();
  const rows = await staff.query(api.eventRequests.list, { includeTerminal: true });
  expect(rows.find((row) => row._id === requestId)?.changeRequest).toBeUndefined();
});

test("requests with no change request carry no change fields", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const bare = await seedRequest(t, { requestNumber: "ALREQ-BARE" });
  const { requestId } = await seedSentRequest(t, "ALREQ-CHG4");

  const rows = await staff.query(api.eventRequests.list, {});
  for (const id of [bare, requestId] as Id<"eventRequests">[]) {
    const row = rows.find((candidate) => candidate._id === id);
    expect(row?.changeRequest).toBeUndefined();
  }
  expect(rows.find((row) => row._id === bare)?.clientApprovalStatus).toBeUndefined();
});

test("a cancelled quote's link says so and names who to contact", async () => {
  const t = makeTest();
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-VOID1" });
  await t.run(async (ctx) => {
    await ctx.db.patch(invoiceId, {
      status: "void",
      publicApprovalToken: "void-token",
      managerEmail: "alex@arbor.test",
    });
  });

  expect(await t.query(api.invoices.getPublicQuoteByToken, { token: "void-token" })).toBeNull();
  expect(await t.query(api.invoices.getVoidedQuoteNoticeByToken, { token: "void-token" })).toEqual({
    invoiceNumber: "ALINV-VOID1",
    manager: { name: "Alex Manager", email: "alex@arbor.test" },
  });
  expect(await t.query(api.invoices.getVoidedQuoteNoticeByToken, { token: "unknown" })).toBeNull();
});

test("only a cancelled quote gets the notice, not a live one or an expired link", async () => {
  const t = makeTest();
  const live = await seedInvoice(t, { invoiceNumber: "ALINV-LIVE1" });
  const expired = await seedInvoice(t, { invoiceNumber: "ALINV-EXP1" });
  await t.run(async (ctx) => {
    await ctx.db.patch(live, { publicApprovalToken: "live-token" });
    await ctx.db.patch(expired, {
      status: "void",
      publicApprovalToken: "expired-token",
      publicApprovalTokenExpiresAt: Date.now() - 1000,
    });
  });
  expect(await t.query(api.invoices.getVoidedQuoteNoticeByToken, { token: "live-token" })).toBeNull();
  expect(await t.query(api.invoices.getVoidedQuoteNoticeByToken, { token: "expired-token" })).toBeNull();
});
