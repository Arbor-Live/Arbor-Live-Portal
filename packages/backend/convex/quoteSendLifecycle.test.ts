// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { createDraftInvoiceFromBookingRequest } from "./lib/bookingRequestQuote";
import { resolvePortalTokenForInvoice } from "./lib/paymentProof";
import { syncInvoiceLineForSlot } from "./lib/artistLineSync";
import { quoteSentAt } from "./lib/quoteSendState";
import { REQUEST_PUBLIC_TOKEN_TTL_MS } from "./lib/requestToken";
import { seedEvent, seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

const TOKEN = "quote-token-send-lifecycle";
const REQUEST_TOKEN = "request-token-send-lifecycle";

/** A blank standalone quote nobody has sent: one $500 fee line, a client email and a live link. */
async function seedUnsentQuote(t: Test, extra: Record<string, unknown> = {}) {
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-SENDLC1", clientEmail: "jordan@client.test" });
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(invoiceId, {
      clientContactName: "Jordan Client",
      publicApprovalToken: TOKEN,
      feesSubtotalUsd: 500,
      subtotalUsd: 500,
      totalUsd: 500,
      ...extra,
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
  });
  return invoiceId;
}

async function seedTerms(t: Test, label: string, extra: { isDefault?: boolean; active?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("invoiceTerms", {
      label,
      version: "v1",
      markdown: `${label} text`,
      active: extra.active ?? true,
      ...(extra.isDefault ? { isDefault: true } : {}),
      createdAt: now,
      updatedAt: now,
    });
  });
}

/** A booking-request quote that hasn't been sent, with a live request portal link. */
async function seedUnsentRequestQuote(t: Test, termsIds?: Id<"invoiceTerms">[]) {
  const requestId = await seedRequest(t, { requestNumber: "ALREQ-SENDLC1" });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-SENDLC2", sourceEventRequestId: requestId });
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(requestId, { publicToken: REQUEST_TOKEN, submittedAt: now, linkedInvoiceId: invoiceId });
    await ctx.db.patch(invoiceId, { termsIds, feesSubtotalUsd: 500, subtotalUsd: 500, totalUsd: 500 });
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
  });
  return { requestId, invoiceId };
}

async function arborStaff(t: Test) {
  const staff = await createUser(t, { role: "admin", name: "Sam Staff" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
  await setActiveOrg(t, staff._id, arbor.organizationId);
  return asUser(t, staff);
}

async function invoiceOf(t: Test, invoiceId: Id<"invoices">) {
  return (await t.run(async (ctx) => ctx.db.get(invoiceId)))!;
}

async function revisionsOf(t: Test, invoiceId: Id<"invoices">) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("invoiceRevisions")
      .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
      .take(50),
  );
}

async function emailsOf(t: Test, template: "quote_updated" | "booking_quote_ready") {
  return await t.run(async (ctx) =>
    (await ctx.db.query("emailNotifications").collect()).filter((row) => row.template === template),
  );
}

/** Staff change the photographer's rate and save, the way the editor's Save does. */
async function saveRate(
  staff: Awaited<ReturnType<typeof arborStaff>>,
  invoiceId: Id<"invoices">,
  rateUsd: number,
  termsIds?: Id<"invoiceTerms">[],
  notes?: string,
) {
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "manager",
    managerName: "Alex Manager",
    clientContactName: "Jordan Client",
    clientEmail: "jordan@client.test",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    termsIds,
    notes,
    lineItems: [{ section: "fee", order: 0, label: "Photographer", quantity: 1, rateUsd }],
  });
}

test("a blank quote stays closed to the client until its first send, which marks it sent", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);

  expect(await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN })).toBeNull();
  await expect(
    t.mutation(api.invoices.approveByToken, { token: TOKEN, signedName: "Jordan Client", clientIsPaymentSubmitter: true }),
  ).rejects.toThrow(/Quote not found/);
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toEqual({
    sentAt: null,
    sentNumber: null,
    hasUnsentChanges: false,
    unsentIfReset: false,
  });
  // Nothing has been sent, so there is nothing to revise yet.
  await expect(staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Hi" })).rejects.toThrow(
    /Send the quote to the client first/,
  );
  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "   " }),
  ).rejects.toThrow(/message to the client is required/);

  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  const sent = await invoiceOf(t, invoiceId);
  expect(sent.status).toBe("finalized");
  expect(sent.clientReviewReadyAt).toBeTypeOf("number");
  expect(sent.clientReadyMessage).toBe("Here's your quote.");
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind, r.note, r.totalUsd])).toEqual([
    [1, "sent", "Here's your quote.", 500],
  ]);
  expect((await emailsOf(t, "quote_updated")).map((email) => email.to)).toEqual(["jordan@client.test"]);

  const view = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(view?.invoice.totalUsd).toBe(500);
  expect(view?.updatePending).toBe(false);
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toMatchObject({
    sentAt: sent.clientReviewReadyAt,
    sentNumber: 1,
    hasUnsentChanges: false,
  });

  // The first send happens once; after it, changes go out as revised quotes.
  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Again" }),
  ).rejects.toThrow(/already has this quote/);
});

test("a blank quote with no client email can't be emailed, and nothing is recorded", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { clientEmail: undefined });
  const staff = await arborStaff(t);

  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." }),
  ).rejects.toThrow(/client's email/);
  expect((await invoiceOf(t, invoiceId)).status).toBe("draft");
  expect(await revisionsOf(t, invoiceId)).toEqual([]);
});

test("a booking-request quote's first send reaches the same sent state", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);

  expect(await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN })).toBeNull();

  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  const sent = await invoiceOf(t, invoiceId);
  expect(sent.status).toBe("finalized");
  expect(sent.clientReviewReadyAt).toBeTypeOf("number");
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind])).toEqual([[1, "sent"]]);
  expect(await emailsOf(t, "booking_quote_ready")).toHaveLength(1);
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toMatchObject({
    sentAt: sent.clientReviewReadyAt,
    sentNumber: 1,
  });

  // The request portal keeps showing what was sent while staff edit.
  await saveRate(staff, invoiceId, 800, [termsId]);
  const view = await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN });
  expect(view?.invoice.totalUsd).toBe(500);
  expect(view?.updatePending).toBe(true);
});

test("a booking-request quote with no terms is refused before anything is sent", async () => {
  const t = makeTest();
  const { invoiceId } = await seedUnsentRequestQuote(t);
  const staff = await arborStaff(t);

  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." }),
  ).rejects.toThrow(/terms template/);
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBeUndefined();
});

test("a booking-request quote with no terms picked goes out with the default terms", async () => {
  const t = makeTest();
  const standard = await seedTerms(t, "Standard", { isDefault: true });
  await seedTerms(t, "Discount Terms");
  const { invoiceId } = await seedUnsentRequestQuote(t);
  const staff = await arborStaff(t);

  // Nothing was picked, so the send says the default terms went with it.
  expect(
    await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." }),
  ).toEqual({ usedDefaultTerms: true });

  const sent = await invoiceOf(t, invoiceId);
  expect(sent.status).toBe("finalized");
  expect(sent.termsIds).toEqual([standard]);
  // The version they were sent carries those terms.
  const view = await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN });
  expect(view?.invoice.termsIds).toEqual([standard]);
  expect(view?.updatePending).toBe(false);
});

test("terms ticked on a booking-request quote that can't be saved still go out with it", async () => {
  const t = makeTest();
  const standard = await seedTerms(t, "Standard", { isDefault: true });
  const picked = await seedTerms(t, "Discount Terms");
  // The draft was created with the default terms; staff then ticked another
  // template instead, on a quote with no line to bill, so nothing was saved.
  const { invoiceId } = await seedUnsentRequestQuote(t, [standard]);
  const staff = await arborStaff(t);

  // The editor passes its ticked terms: the stored defaults would be the wrong contract.
  await staff.mutation(api.invoices.markReadyForClientReview, {
    id: invoiceId,
    clientMessage: "Here's your quote.",
    termsIds: [picked],
  });

  expect((await invoiceOf(t, invoiceId)).termsIds).toEqual([picked]);
  const view = await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN });
  expect(view?.invoice.termsIds).toEqual([picked]);
  expect(view?.invoice.requiresSponsorCredit).toBe(true);
});

test("copying an unsent quote's link shares it without an email", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { clientEmail: undefined });
  const staff = await arborStaff(t);

  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  const shared = await invoiceOf(t, invoiceId);
  expect(shared.status).toBe("finalized");
  expect(shared.clientReviewReadyAt).toBeTypeOf("number");
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind, r.note, r.actorName])).toEqual([
    [1, "sent", undefined, "Sam Staff"],
  ]);
  expect(await emailsOf(t, "quote_updated")).toEqual([]);
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(500);

  // Copying the link again later is just a copy.
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBe(shared.clientReviewReadyAt);
});

test("a booking-request quote can't be shared by link", async () => {
  const t = makeTest();
  const { invoiceId } = await seedUnsentRequestQuote(t);
  const staff = await arborStaff(t);

  await expect(staff.mutation(api.invoices.markSharedByLink, { id: invoiceId })).rejects.toThrow(/request portal/);
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBeUndefined();
});

test("the client keeps the version they were sent until staff send a revised quote", async () => {
  const t = makeTest();
  const sentTerms = await seedTerms(t, "Standard");
  const laterTerms = await seedTerms(t, "Late addition");
  const invoiceId = await seedUnsentQuote(t, { termsIds: [sentTerms] });
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  // Staff raise the price and add terms, and save. None of it reaches the client.
  await saveRate(staff, invoiceId, 800, [sentTerms, laterTerms]);

  const stale = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(stale?.invoice.totalUsd).toBe(500);
  expect(stale?.invoice.feesSubtotalUsd).toBe(500);
  expect(stale?.lineItems.map((line) => [line.label, line.rateUsd, line.amountUsd])).toEqual([
    ["Photographer", 500, 500],
  ]);
  expect(stale?.invoice.termsIds).toEqual([sentTerms]);
  expect(stale?.termsAndConditionsMarkdown).toBe("Standard text");
  expect(stale?.updatePending).toBe(true);
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toMatchObject({
    sentNumber: 1,
    hasUnsentChanges: true,
  });

  // Their PDF is the same version.
  const pdf = await t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId, asClientSees: true });
  expect(pdf?.invoice.totalUsd).toBe(500);
  expect(pdf?.lineItems.map((line) => line.amountUsd)).toEqual([500]);
  const staffPdf = await t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId });
  expect(staffPdf?.invoice.totalUsd).toBe(800);

  // They can't approve a quote that is being changed under them.
  await expect(
    t.mutation(api.invoices.approveByToken, { token: TOKEN, signedName: "Jordan Client", clientIsPaymentSubmitter: true }),
  ).rejects.toThrow(/updating this quote/);
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("pending");

  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Added a second shooter." });

  const fresh = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(fresh?.invoice.totalUsd).toBe(800);
  expect(fresh?.invoice.termsIds).toEqual([sentTerms, laterTerms]);
  expect(fresh?.updatePending).toBe(false);
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toMatchObject({
    sentNumber: 2,
    hasUnsentChanges: false,
  });

  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  expect((await invoiceOf(t, invoiceId)).approvedTotalUsd).toBe(800);
});

test("notes staff add after a send stay private too", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { notes: "Load in through the east door." });
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  await saveRate(staff, invoiceId, 500, undefined, "Internal: ask about the generator.");

  const view = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(view?.invoice.notes).toBe("Load in through the east door.");
  expect(view?.updatePending).toBe(true);
  const pdf = await t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId, asClientSees: true });
  expect(pdf?.invoice.notes).toBe("Load in through the east door.");
});

/**
 * A sent quote with two artist lines nobody is booked on yet. They share the
 * default name, as two open positions do, and each stands for its own lineup
 * position.
 */
async function seedSentQuoteWithOpenArtistLines(t: Test, staff: Awaited<ReturnType<typeof arborStaff>>) {
  const invoiceId = await seedUnsentQuote(t);
  const eventId = await seedEvent(t);
  const seeded = await t.run(async (ctx) => {
    const now = Date.now();
    const position = () => ctx.db.insert("eventArtistNeeds", { eventId, status: "open", createdAt: now, updatedAt: now });
    const [openerNeedId, headlinerNeedId] = [await position(), await position()];
    const line = (order: number, needId: Id<"eventArtistNeeds">, rateUsd: number) =>
      ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "artist",
        order,
        label: "Artist TBD",
        quantity: 1,
        rateUsd,
        amountUsd: rateUsd,
        needId,
        createdAt: now,
        updatedAt: now,
      });
    return { openerNeedId, headlinerNeedId, openerLineId: await line(1, openerNeedId, 300), headlinerLineId: await line(2, headlinerNeedId, 400) };
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  return { invoiceId, eventId, ...seeded };
}

/** What the lineup does when an outside act is named on a position: the position's line takes the name. */
async function bookAct(t: Test, needId: Id<"eventArtistNeeds">, name: string) {
  await t.run(async (ctx) => {
    await ctx.db.patch(needId, { externalArtistName: name });
    await syncInvoiceLineForSlot(ctx, needId, Date.now());
  });
}

async function clientLabels(t: Test) {
  const view = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  return { updatePending: view?.updatePending, labels: view?.lineItems.map((line) => line.label) };
}

test("booking an act on a sent quote shows right away and doesn't block approval, even with two lines by one name", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, headlinerNeedId, openerNeedId } = await seedSentQuoteWithOpenArtistLines(t, staff);

  await bookAct(t, headlinerNeedId, "The Night Owls");
  expect(await clientLabels(t)).toEqual({
    updatePending: false,
    labels: ["Photographer", "Artist TBD", "The Night Owls"],
  });

  await bookAct(t, openerNeedId, "Early Birds");
  expect(await clientLabels(t)).toEqual({
    updatePending: false,
    labels: ["Photographer", "Early Birds", "The Night Owls"],
  });

  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("approved");
});

test("staff swapping the act on a sent quote's artist line stays private until it is sent", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, headlinerLineId } = await seedSentQuoteWithOpenArtistLines(t, staff);

  // A quote edit: same price, a different act. Nothing tells the sent version to follow.
  await t.run(async (ctx) => ctx.db.patch(headlinerLineId, { label: "Some Other Band" }));

  expect(await clientLabels(t)).toEqual({
    updatePending: true,
    labels: ["Photographer", "Artist TBD", "Artist TBD"],
  });
  await expect(
    t.mutation(api.invoices.approveByToken, { token: TOKEN, signedName: "Jordan Client", clientIsPaymentSubmitter: true }),
  ).rejects.toThrow(/updating this quote/);
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("pending");
});

test("booking an act on a line the client was never sent doesn't rename a line they were", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, eventId } = await seedSentQuoteWithOpenArtistLines(t, staff);
  // Staff add a third open line and save, without sending.
  const unsentNeedId = await t.run(async (ctx) => {
    const now = Date.now();
    const needId = await ctx.db.insert("eventArtistNeeds", { eventId, status: "open", createdAt: now, updatedAt: now });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "artist",
      order: 3,
      label: "Artist TBD",
      quantity: 1,
      rateUsd: 900,
      amountUsd: 900,
      needId,
      createdAt: now,
      updatedAt: now,
    });
    return needId;
  });

  await bookAct(t, unsentNeedId, "The Night Owls");

  expect(await clientLabels(t)).toEqual({
    updatePending: true,
    labels: ["Photographer", "Artist TBD", "Artist TBD"],
  });
});

test("an act booked while the quote is approved doesn't read as an unsent edit after the approval is reset", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, headlinerNeedId } = await seedSentQuoteWithOpenArtistLines(t, staff);
  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });

  await bookAct(t, headlinerNeedId, "The Night Owls");
  await staff.mutation(api.invoices.resetApprovalToPending, { id: invoiceId });

  expect(await clientLabels(t)).toEqual({
    updatePending: false,
    labels: ["Photographer", "Artist TBD", "The Night Owls"],
  });
});

test("renaming an inventory type doesn't hold up a sent quote that excludes it", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const typeId = await t.run(async (ctx) => {
    const now = Date.now();
    const excludedTypeId = await ctx.db.insert("inventoryTypes", {
      name: "Wireles mic",
      category: "Audio",
      model: "",
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_package",
      order: 1,
      label: "PA package",
      quantity: 1,
      rateUsd: 200,
      amountUsd: 200,
      excludedTypeIds: [excludedTypeId],
      createdAt: now,
      updatedAt: now,
    });
    return excludedTypeId;
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  await t.run(async (ctx) => ctx.db.patch(typeId, { name: "Wireless mic" }));

  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.updatePending).toBe(false);
});

test("a package change that only alters its printed note still waits for a send", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const packageLineId = await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_package",
      order: 1,
      label: "PA package",
      quantity: 1,
      rateUsd: 200,
      amountUsd: 200,
      packageOriginalRateUsd: 260,
      packageExclusionDiscountUsd: 60,
      createdAt: now,
      updatedAt: now,
    });
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  // Same price, different make-up: the PDF's "Package price" note changes.
  await t.run(async (ctx) =>
    ctx.db.patch(packageLineId, { packageOriginalRateUsd: 280, packageExclusionDiscountUsd: 80 }),
  );

  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.updatePending).toBe(true);
  const pdf = await t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId, asClientSees: true });
  expect(pdf?.lineItems.find((line) => line.label === "PA package")?.detailNote).toContain("$260.00");
});

test("the client's quote page never carries a package line's internal pricing", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "equipment_package",
      order: 1,
      label: "PA package",
      quantity: 1,
      rateUsd: 200,
      amountUsd: 200,
      packageOriginalRateUsd: 260,
      packageExclusionDiscountUsd: 60,
      createdAt: now,
      updatedAt: now,
    });
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  const view = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(JSON.stringify(view)).not.toContain("Package price");
  expect(view?.lineItems.find((line) => line.label === "PA package")?.detailNote).toBeUndefined();
});

test("withdrawing a sent quote closes the client's link until the next send", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  await t.mutation(api.invoices.recordPublicQuoteView, { token: TOKEN });

  await staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId });

  const withdrawn = await invoiceOf(t, invoiceId);
  expect(withdrawn.status).toBe("draft");
  expect(withdrawn.clientReviewReadyAt).toBeUndefined();
  expect(quoteSentAt(withdrawn)).toBeNull();
  expect(await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN })).toBeNull();
  await expect(
    t.mutation(api.invoices.approveByToken, { token: TOKEN, signedName: "Jordan Client", clientIsPaymentSubmitter: true }),
  ).rejects.toThrow(/Quote not found/);
  // The history keeps what they were sent.
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);

  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Back to you." });
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(500);
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind])).toEqual([
    [1, "sent"],
    [2, "sent"],
  ]);
});

test("a withdrawn quote with an open change request can't be shared by a bare link", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  await t.mutation(api.invoices.requestChangesByToken, { token: TOKEN, note: "Drop the photographer" });
  await staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId });

  await expect(staff.mutation(api.invoices.markSharedByLink, { id: invoiceId })).rejects.toThrow(
    /asked for changes/,
  );
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBeUndefined();

  // Sending it with a message answers them: the request stays in the history and approval reopens.
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Removed it." });
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("pending");
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind])).toEqual([
    [1, "sent"],
    [2, "changes_requested"],
    [3, "sent"],
  ]);
});

test("a quote PDF attached to an email is the version sent, and a never-sent quote's is as it stands", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const attachment = () =>
    t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId, asClientSees: true });

  // Staff may attach a draft to a reply on purpose: there is no sent version to prefer.
  await saveRate(staff, invoiceId, 600);
  expect((await attachment())?.invoice.totalUsd).toBe(600);

  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  await saveRate(staff, invoiceId, 900);
  expect((await attachment())?.invoice.totalUsd).toBe(600);

  // A send queued before a withdraw must not pick up edits made after it.
  await staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId });
  expect((await attachment())?.invoice.totalUsd).toBe(600);
});

test("voiding then restoring a quote shared before sends were recorded keeps the client's link", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { status: "finalized" });
  const staff = await arborStaff(t);

  await staff.mutation(api.invoices.voidInvoice, { id: invoiceId });
  expect(await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN })).toBeNull();
  await staff.mutation(api.invoices.unvoidInvoice, { id: invoiceId });

  const restored = await invoiceOf(t, invoiceId);
  expect(restored.status).toBe("finalized");
  // No send time is invented for it.
  expect(restored.clientReviewReadyAt).toBeUndefined();
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(500);
});

test("a void quote is restored to what it was", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);

  await staff.mutation(api.invoices.voidInvoice, { id: invoiceId });
  await staff.mutation(api.invoices.unvoidInvoice, { id: invoiceId });

  const restored = await invoiceOf(t, invoiceId);
  expect(restored.status).toBe("draft");
  expect(quoteSentAt(restored)).toBeNull();
});

test("emails only carry a quote link the client can open", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);

  expect(await t.run(async (ctx) => resolvePortalTokenForInvoice(ctx, (await ctx.db.get(invoiceId))!))).toBeNull();
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  expect(await t.run(async (ctx) => resolvePortalTokenForInvoice(ctx, (await ctx.db.get(invoiceId))!))).toEqual({
    token: TOKEN,
    portal: "quote",
  });
});

test("a void quote and an approved standalone quote can't be withdrawn", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });

  await expect(staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId })).rejects.toThrow(
    /Reset the approval/,
  );
  await staff.mutation(api.invoices.voidInvoice, { id: invoiceId });
  await expect(staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId })).rejects.toThrow(/void/);
  expect((await invoiceOf(t, invoiceId)).status).toBe("void");
});

test("quotes shared before sends were recorded still count as sent", () => {
  const base = { status: "draft" as const, createdAt: 1000 };
  expect(quoteSentAt(base)).toBeNull();
  expect(quoteSentAt({ ...base, clientReviewReadyAt: 5000 })).toBe(5000);
  // Standalone: published, approved, or a link someone opened.
  expect(quoteSentAt({ ...base, status: "finalized" })).toBe(1000);
  expect(quoteSentAt({ ...base, approvedAt: 3000 })).toBe(3000);
  expect(quoteSentAt({ ...base, publicQuoteOpenCount: 2, publicQuoteLastOpenedAt: 4000 })).toBe(4000);
  // A booking-request quote is on the portal or it isn't.
  const requestId = "request" as Id<"eventRequests">;
  expect(quoteSentAt({ ...base, status: "finalized", sourceEventRequestId: requestId })).toBeNull();
  expect(quoteSentAt({ ...base, sourceEventRequestId: requestId, clientReviewReadyAt: 5000 })).toBe(5000);
  // A void quote answers for what it would be restored to.
  expect(quoteSentAt({ ...base, status: "void", statusBeforeVoid: "finalized" })).toBe(1000);
  expect(quoteSentAt({ ...base, status: "void", statusBeforeVoid: "draft" })).toBeNull();
});

test("a quote shared before sends were recorded is served as it stands", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { status: "finalized" });
  const staff = await arborStaff(t);

  // No sent version exists to hold a copy, so an edit shows right away, as it did before.
  await saveRate(staff, invoiceId, 800);
  const view = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(view?.invoice.totalUsd).toBe(800);
  expect(view?.updatePending).toBe(false);

  // Its next send starts the copy.
  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Updated." });
  await saveRate(staff, invoiceId, 900);
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(800);
});

test("a booking-request draft starts with the default terms, so its first send goes through", async () => {
  const t = makeTest();
  const standard = await seedTerms(t, "Standard", { isDefault: true });
  const cancellation = await seedTerms(t, "Cancellation", { isDefault: true });
  await seedTerms(t, "Discount Terms");
  await seedTerms(t, "Retired default", { isDefault: true, active: false });
  const requestId = await seedRequest(t, { requestNumber: "ALREQ-SENDLC3" });
  const staff = await arborStaff(t);

  const invoiceId = await t.run(async (ctx) => {
    await ctx.db.patch(requestId, { publicToken: REQUEST_TOKEN, submittedAt: Date.now() });
    const request = (await ctx.db.get(requestId))!;
    const created = await createDraftInvoiceFromBookingRequest(ctx, {
      request,
      managerUserId: "manager",
      managerName: "Alex Manager",
    });
    await ctx.db.patch(requestId, { linkedInvoiceId: created.invoiceId });
    return created.invoiceId;
  });

  // Label order, active defaults only.
  expect((await invoiceOf(t, invoiceId)).termsIds).toEqual([cancellation, standard]);

  // It starts with no lines; staff add one in the editor.
  await saveRate(staff, invoiceId, 500, [cancellation, standard]);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  expect((await invoiceOf(t, invoiceId)).status).toBe("finalized");
});

test("with no default terms a booking-request draft starts with none", async () => {
  const t = makeTest();
  await seedTerms(t, "Standard");
  const requestId = await seedRequest(t, { requestNumber: "ALREQ-SENDLC4" });

  const invoiceId = await t.run(async (ctx) => {
    const request = (await ctx.db.get(requestId))!;
    return (
      await createDraftInvoiceFromBookingRequest(ctx, {
        request,
        managerUserId: "manager",
        managerName: "Alex Manager",
      })
    ).invoiceId;
  });

  expect((await invoiceOf(t, invoiceId)).termsIds).toBeUndefined();
});

test("the default flag is saved on a terms template", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const staff = await arborStaff(t);

  await staff.mutation(api.invoiceTerms.update, { id: termsId, isDefault: true });
  expect((await staff.query(api.invoiceTerms.list, { activeOnly: true })).map((row) => [row.label, row.isDefault])).toEqual([
    ["Standard", true],
  ]);
  await staff.mutation(api.invoiceTerms.update, { id: termsId, isDefault: false });
  expect((await staff.query(api.invoiceTerms.list, { activeOnly: true }))[0]?.isDefault).toBe(false);
});

test("a client can't approve a version they haven't seen", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  // The client opens v1 ($500) and leaves the tab open.
  const opened = await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN });
  expect(opened?.shownVersion).toBe(1);

  await saveRate(staff, invoiceId, 800);
  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Added a second shooter." });

  const approve = (seen: { seenVersion?: number; seenTotalUsd?: number }) =>
    t.mutation(api.invoices.approveByToken, {
      token: TOKEN,
      signedName: "Jordan Client",
      clientIsPaymentSubmitter: true,
      ...seen,
    });
  await expect(approve({ seenVersion: 1, seenTotalUsd: 500 })).rejects.toThrow(/updated this quote while you had it open/);
  await expect(
    t.mutation(api.invoices.requestChangesByToken, { token: TOKEN, note: "Looks good, one tweak", seenVersion: 1 }),
  ).rejects.toThrow(/updated this quote while you had it open/);
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("pending");

  await approve({ seenVersion: 2, seenTotalUsd: 800 });
  expect((await invoiceOf(t, invoiceId)).approvedTotalUsd).toBe(800);
});

test("a quote with no version is checked by the total the client saw", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { status: "finalized" });
  const staff = await arborStaff(t);
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.shownVersion).toBeNull();

  // Served live, as before: the price moves under an open tab.
  await saveRate(staff, invoiceId, 800);

  await expect(
    t.mutation(api.invoices.approveByToken, {
      token: TOKEN,
      signedName: "Jordan Client",
      clientIsPaymentSubmitter: true,
      seenTotalUsd: 500,
    }),
  ).rejects.toThrow(/updated this quote while you had it open/);
  // A tab from before this check sends nothing and is taken at its word.
  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  expect((await invoiceOf(t, invoiceId)).approvedTotalUsd).toBe(800);
});

test("a booking-request quote is sent for the first time only once", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);
  const send = () =>
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  expect(await send()).toEqual({ usedDefaultTerms: false });
  // A second click, or a second person.
  await expect(send()).rejects.toThrow(/already has this quote/);

  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
  expect(await emailsOf(t, "booking_quote_ready")).toHaveLength(1);
  // A revised send still goes out.
  expect(await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Moved load-in." })).toEqual({
    number: 2,
  });
});

test("a first send on an expired request portal is refused", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { requestId, invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);
  await t.run(async (ctx) => ctx.db.patch(requestId, { submittedAt: Date.now() - REQUEST_PUBLIC_TOKEN_TTL_MS - 1 }));

  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." }),
  ).rejects.toThrow(/request portal link has expired/);
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBeUndefined();
});

test("a revised send with every terms template unticked is refused, not filled with the defaults", async () => {
  const t = makeTest();
  const standard = await seedTerms(t, "Standard", { isDefault: true });
  const { invoiceId } = await seedUnsentRequestQuote(t, [standard]);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  // Staff untick everything and save.
  await saveRate(staff, invoiceId, 500, undefined);
  expect((await invoiceOf(t, invoiceId)).termsIds).toBeUndefined();

  await expect(staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "No terms." })).rejects.toThrow(
    /terms template/,
  );
  expect((await invoiceOf(t, invoiceId)).termsIds).toBeUndefined();
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
});

test("the revised-quote sheet and the editor agree on what is unsent, terms and notes included", async () => {
  const t = makeTest();
  const sentTerms = await seedTerms(t, "Standard");
  const laterTerms = await seedTerms(t, "Late addition");
  const invoiceId = await seedUnsentQuote(t, { termsIds: [sentTerms] });
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  const state = async () => ({
    sheet: (await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId }))?.unsent,
    editor: (await staff.query(api.invoices.get, { id: invoiceId }))?.send.hasUnsentChanges,
  });

  expect(await state()).toEqual({ sheet: { lines: false, terms: false, notes: false }, editor: false });

  // Only the terms change: same lines, same total.
  await saveRate(staff, invoiceId, 500, [sentTerms, laterTerms]);
  expect(await state()).toEqual({ sheet: { lines: false, terms: true, notes: false }, editor: true });

  // Then only the notes.
  await saveRate(staff, invoiceId, 500, [sentTerms], "Bring the long cables.");
  expect(await state()).toEqual({ sheet: { lines: false, terms: false, notes: true }, editor: true });
});

test("moving a line, or a reworded quantity, is not an unsent change", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const secondLineId = await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "fee",
      order: 1,
      label: "Travel",
      quantity: 1,
      rateUsd: 50,
      amountUsd: 50,
      createdAt: now,
      updatedAt: now,
    });
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  // Staff drag Travel above Photographer.
  await t.run(async (ctx) => {
    const lines = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoiceId))
      .take(10);
    for (const line of lines) await ctx.db.patch(line._id, { order: line._id === secondLineId ? 0 : 1 });
  });
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.updatePending).toBe(false);

  // A day added to a series can reword the quantity with the same quantity and amount.
  await t.run(async (ctx) => {
    const [sent] = await ctx.db
      .query("invoiceRevisions")
      .withIndex("by_invoiceId_and_number", (q) => q.eq("invoiceId", invoiceId))
      .take(1);
    await ctx.db.patch(sent!._id, {
      lines: sent!.lines.map((line) => ({ ...line, quantityDetail: "1 per occurrence × 1" })),
    });
  });
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.updatePending).toBe(false);
});

test("an approved booking-request quote can't be withdrawn either", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  // The approval lands while the withdraw confirm is still open.
  await t.run(async (ctx) => ctx.db.patch(invoiceId, { clientApprovalStatus: "approved", approvedAt: Date.now() }));

  await expect(staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId })).rejects.toThrow(
    /Reset the approval/,
  );
  expect((await invoiceOf(t, invoiceId)).clientReviewReadyAt).toBeTypeOf("number");
});

test("a first send goes to the client email the editor shows, even when it couldn't be saved", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { clientEmail: "old@client.test" });
  const staff = await arborStaff(t);

  await staff.mutation(api.invoices.markReadyForClientReview, {
    id: invoiceId,
    clientMessage: "Here's your quote.",
    clientEmail: " new@client.test ",
  });

  expect((await invoiceOf(t, invoiceId)).clientEmail).toBe("new@client.test");
  expect((await emailsOf(t, "quote_updated")).map((email) => email.to)).toEqual(["new@client.test"]);
});

test("moving acts on the lineup changes neither what the client was sent nor whether they can approve", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, eventId, openerNeedId, headlinerNeedId } = await seedSentQuoteWithOpenArtistLines(t, staff);
  await bookAct(t, openerNeedId, "Early Birds");
  await bookAct(t, headlinerNeedId, "The Night Owls");
  const sent = { updatePending: false, labels: ["Photographer", "Early Birds", "The Night Owls"] };
  expect(await clientLabels(t)).toEqual(sent);

  // The Lineup's own swap: the acts trade positions and their invoice lines go with them.
  await staff.mutation(api.eventArtistNeeds.swapPositions, {
    eventId,
    needIdA: openerNeedId,
    needIdB: headlinerNeedId,
  });
  expect(await clientLabels(t)).toEqual(sent);

  // A later booking on a position lands on the line that stands for it now:
  // the opener position is held by the $400 line that was the headliner's.
  await bookAct(t, openerNeedId, "Late Larks");
  expect(await clientLabels(t)).toEqual({
    updatePending: false,
    labels: ["Photographer", "Early Birds", "Late Larks"],
  });

  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("approved");
});

test("an act moved to a position with no line of its own is still found by a later booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { eventId, headlinerNeedId } = await seedSentQuoteWithOpenArtistLines(t, staff);
  await bookAct(t, headlinerNeedId, "The Night Owls");
  const emptyNeedId = await t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("eventArtistNeeds", { eventId, status: "open", createdAt: now, updatedAt: now });
  });
  const sent = { updatePending: false, labels: ["Photographer", "Artist TBD", "The Night Owls"] };

  await staff.mutation(api.eventArtistNeeds.swapPositions, {
    eventId,
    needIdA: headlinerNeedId,
    needIdB: emptyNeedId,
  });
  expect(await clientLabels(t)).toEqual(sent);

  await bookAct(t, emptyNeedId, "Late Larks");
  expect(await clientLabels(t)).toEqual({
    updatePending: false,
    labels: ["Photographer", "Artist TBD", "Late Larks"],
  });
});

test("a line that gets its lineup position after the send doesn't block approval once an act is booked", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  // Sent before any event was linked: the artist line stands for no position yet.
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: "artist",
      order: 1,
      label: "Artist TBD",
      quantity: 1,
      rateUsd: 400,
      amountUsd: 400,
      createdAt: now,
      updatedAt: now,
    });
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  // Staff link the event and save: the same lines, and the artist line now gets a position on the bill.
  const eventId = await seedEvent(t, { invoiceId });
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "manager",
    managerName: "Alex Manager",
    clientContactName: "Jordan Client",
    clientEmail: "jordan@client.test",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: [
      { section: "fee", order: 0, label: "Photographer", quantity: 1, rateUsd: 500 },
      { section: "artist", order: 1, label: "Artist TBD", quantity: 1, rateUsd: 400, eventId },
    ],
  });
  const needId = await t.run(async (ctx) => {
    const lines = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoiceId))
      .take(10);
    return lines.find((line) => line.section === "artist")?.needId;
  });
  expect(needId).toBeDefined();
  expect(await clientLabels(t)).toEqual({ updatePending: false, labels: ["Photographer", "Artist TBD"] });

  await bookAct(t, needId!, "The Night Owls");

  expect(await clientLabels(t)).toEqual({ updatePending: false, labels: ["Photographer", "The Night Owls"] });
  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("approved");
});

test("the editor is told when resetting an approval would leave unsent changes", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  await t.mutation(api.invoices.approveByToken, {
    token: TOKEN,
    signedName: "Jordan Client",
    clientIsPaymentSubmitter: true,
  });
  const send = async () => (await staff.query(api.invoices.get, { id: invoiceId }))?.send;
  expect(await send()).toMatchObject({ hasUnsentChanges: false, unsentIfReset: false });

  // A change kept under the approval: the client was never sent it as a version.
  await staff.mutation(api.invoices.updateDraft, {
    id: invoiceId,
    issueDate: "2026-11-03",
    managerUserId: "manager",
    managerName: "Alex Manager",
    clientContactName: "Jordan Client",
    clientEmail: "jordan@client.test",
    equipmentPricingMode: "subsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    lineItems: [{ section: "fee", order: 0, label: "Photographer", quantity: 1, rateUsd: 800 }],
    approvedChange: { decision: "keep_approval", note: "Internal rate correction" },
  });

  expect(await send()).toMatchObject({ hasUnsentChanges: false, unsentIfReset: true });

  // The revised-quote sheet compares with the version the client sees (v2,
  // approved at $500), not the latest version of any kind (v3, kept at $800).
  await staff.mutation(api.invoices.resetApprovalToPending, { id: invoiceId });
  expect(await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId })).toMatchObject({
    basis: { kind: "revision", number: 2, totalUsd: 500 },
    current: { totalUsd: 800 },
    unsent: { lines: true, terms: false, notes: false },
  });
});

test("the revised-quote sheet shows no artist change after a lineup booking", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const { invoiceId, headlinerNeedId } = await seedSentQuoteWithOpenArtistLines(t, staff);

  await bookAct(t, headlinerNeedId, "The Night Owls");

  const preview = await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId });
  expect(preview?.unsent).toEqual({ lines: false, terms: false, notes: false });
  expect(preview?.basis?.lines?.map((line) => line.label)).toEqual(preview?.current?.lines.map((line) => line.label));
});

test("a page that showed a quote with no version can't approve one that has a version now", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, { status: "finalized" });
  const staff = await arborStaff(t);
  const approve = (seenVersion: number | null) =>
    t.mutation(api.invoices.approveByToken, {
      token: TOKEN,
      signedName: "Jordan Client",
      clientIsPaymentSubmitter: true,
      seenVersion,
      seenTotalUsd: 500,
    });
  // The client opened it before any version existed; then staff sent one at the same total.
  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Here it is again." });

  await expect(approve(null)).rejects.toThrow(/updated this quote while you had it open/);
  await approve(1);
  expect((await invoiceOf(t, invoiceId)).clientApprovalStatus).toBe("approved");
});

test("a booking-request quote with no terms isn't offered a revised send", async () => {
  const t = makeTest();
  const standard = await seedTerms(t, "Standard");
  const { invoiceId } = await seedUnsentRequestQuote(t, [standard]);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  await saveRate(staff, invoiceId, 500, undefined);

  expect((await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId }))?.blocked).toMatch(/terms template/);
});

test("a quote created from an event stays closed to the client while its draft autosaves", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const defaultTerms = await seedTerms(t, "Standard", { isDefault: true });
  const eventId = await seedEvent(t);
  const created = await staff.mutation(api.invoices.createDraftForEvent, {
    eventId,
    managerUserId: "manager",
    managerName: "Alex Manager",
  });
  const invoiceId = created.id;
  const token = (await invoiceOf(t, invoiceId)).publicApprovalToken!;
  // It starts with the default terms, like every new draft.
  expect((await invoiceOf(t, invoiceId)).termsIds).toEqual([defaultTerms]);

  // The editor saves what the link fills in, twice, without anyone clicking Send.
  await saveRate(staff, invoiceId, 500, [defaultTerms]);
  await saveRate(staff, invoiceId, 650, [defaultTerms]);

  const draft = await invoiceOf(t, invoiceId);
  expect([draft.status, draft.clientReviewReadyAt, quoteSentAt(draft)]).toEqual(["draft", undefined, null]);
  expect(await revisionsOf(t, invoiceId)).toEqual([]);
  expect(await t.query(api.invoices.getPublicQuoteByToken, { token })).toBeNull();
  await expect(
    t.mutation(api.invoices.approveByToken, { token, signedName: "Jordan Client", clientIsPaymentSubmitter: true }),
  ).rejects.toThrow(/Quote not found/);
  // A quote nobody was sent has no "unsent changes".
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.send).toEqual({
    sentAt: null,
    sentNumber: null,
    hasUnsentChanges: false,
    unsentIfReset: false,
  });

  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token }))?.invoice.totalUsd).toBe(650);
});

test("a client's change request on the request portal is answered by one revised send", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { requestId, invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });

  await t.mutation(api.eventRequests.requestQuoteChangesByRequestToken, {
    token: REQUEST_TOKEN,
    note: "Move load-in earlier",
  });
  // Staff see the request on the booking, and the answer is a revised send, never a second first send.
  expect((await staff.query(api.eventRequests.get, { id: requestId }))?.changeRequest).toMatchObject({
    note: "Move load-in earlier",
  });
  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Again" }),
  ).rejects.toThrow(/already has this quote/);

  expect(await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Moved it to 4pm." })).toEqual({
    number: 3,
  });

  expect((await staff.query(api.eventRequests.get, { id: requestId }))?.changeRequest).toBeUndefined();
  const answered = await invoiceOf(t, invoiceId);
  expect([answered.status, answered.clientApprovalStatus]).toEqual(["finalized", "pending"]);
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind, r.note])).toEqual([
    [1, "sent", "Here's your quote."],
    [2, "changes_requested", "Move load-in earlier"],
    [3, "sent", "Moved it to 4pm."],
  ]);
  expect(await emailsOf(t, "booking_quote_ready")).toHaveLength(2);
});

test("the version a client was sent keeps hand-added crew hours marked as hand-added", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const handAddedLineId = await t.run(async (ctx) => {
    const now = Date.now();
    const crewLine = (order: number, label: string, crewSource: "manual" | "event" | "typed") =>
      ctx.db.insert("invoiceLineItems", {
        invoiceId,
        section: "crew",
        order,
        label,
        quantity: 3,
        rateUsd: 25,
        amountUsd: 75,
        memberCount: 2,
        performanceHours: 1.5,
        crewSource,
        createdAt: now,
        updatedAt: now,
      });
    const handAdded = await crewLine(1, "Extra hands", "manual");
    await crewLine(2, "Setup — Sound (Open slot)", "event");
    await crewLine(3, "Stage manager", "typed");
    return handAdded;
  });
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  const crewSources = async () =>
    (await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.lineItems
      .filter((line) => line.section === "crew")
      .map((line) => [line.crewSource, line.amountUsd]);

  // Only a hand-added line is marked for the client, as on the live quote.
  expect(await crewSources()).toEqual([
    ["manual", 75],
    [undefined, 75],
    [undefined, 75],
  ]);
  const [sent] = await revisionsOf(t, invoiceId);
  expect(sent!.lines.filter((line) => line.section === "crew").map((line) => line.crewSource)).toEqual([
    "manual",
    undefined,
    undefined,
  ]);

  // Staff reprice the hand-added line: the client keeps the copy they were sent, still marked.
  await t.run(async (ctx) => ctx.db.patch(handAddedLineId, { rateUsd: 30, amountUsd: 90 }));
  expect(await crewSources()).toEqual([
    ["manual", 75],
    [undefined, 75],
    [undefined, 75],
  ]);
  const pdf = await t.query(internal.email.invoiceEmailData.getInvoiceDocument, { invoiceId, asClientSees: true });
  expect(pdf?.lineItems.filter((line) => line.section === "crew").map((line) => line.crewSource)).toEqual([
    "manual",
    undefined,
    undefined,
  ]);
});

test("an unsent quote's link is offered for staff to share, and opens only once copying it has marked the quote sent", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  const row = async () => (await staff.query(api.invoices.listEnriched, {})).find((quote) => quote._id === invoiceId);
  const link = { portal: "quote", path: `/event/${TOKEN}` };

  // Staff can copy it, since students share links over text. The page asks
  // first, because `sentAt` says nobody has it; emails never carry it.
  expect(await row()).toMatchObject({ clientPortal: link, sentAt: null });
  expect((await staff.query(api.invoices.get, { id: invoiceId }))?.clientPortal).toEqual(link);
  expect(await staff.query(api.invoices.shareByLinkBlocker, { id: invoiceId })).toBeNull();
  expect(await t.run(async (ctx) => resolvePortalTokenForInvoice(ctx, (await ctx.db.get(invoiceId))!))).toBeNull();
  // Until that copy, the link shows nothing.
  expect(await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN })).toBeNull();

  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });

  const shared = await row();
  expect(shared?.clientPortal).toEqual(link);
  expect(shared?.sentAt).toBeTypeOf("number");
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(500);
});

test("no link is offered for a withdrawn quote with a change request open, or a booking-request quote's own token", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  await t.mutation(api.invoices.requestChangesByToken, { token: TOKEN, note: "Drop the photographer" });
  await staff.mutation(api.invoices.withdrawFromClientReview, { id: invoiceId });
  const termsId = await seedTerms(t, "Standard");
  const { invoiceId: requestQuoteId } = await seedUnsentRequestQuote(t, [termsId]);

  const rows = await staff.query(api.invoices.listEnriched, {});
  // A bare link can't answer their request: it is answered by a send with a message.
  expect(rows.find((quote) => quote._id === invoiceId)?.clientPortal).toBeNull();
  // A request's client link is its portal, which shows no quote until one is sent.
  expect(rows.find((quote) => quote._id === requestQuoteId)?.clientPortal).toEqual({
    portal: "request",
    path: `/request/track/${REQUEST_TOKEN}`,
  });
  expect(await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN })).toBeNull();
});

test("a quote created from an event can't be shared by its link until its lines are saved", async () => {
  const t = makeTest();
  const staff = await arborStaff(t);
  const eventId = await seedEvent(t);
  const { id: invoiceId } = await staff.mutation(api.invoices.createDraftForEvent, {
    eventId,
    managerUserId: "manager",
    managerName: "Alex Manager",
  });
  const token = (await invoiceOf(t, invoiceId)).publicApprovalToken!;

  // Copied from the list or the side panel before the editor has saved anything:
  // refused before the confirm, and by the mutation itself.
  expect(await staff.query(api.invoices.shareByLinkBlocker, { id: invoiceId })).toMatch(/no lines yet/);
  await expect(staff.mutation(api.invoices.markSharedByLink, { id: invoiceId })).rejects.toThrow(/no lines yet/);
  const refused = await invoiceOf(t, invoiceId);
  expect([refused.status, refused.clientReviewReadyAt, quoteSentAt(refused)]).toEqual(["draft", undefined, null]);
  expect(await revisionsOf(t, invoiceId)).toEqual([]);
  expect(await t.query(api.invoices.getPublicQuoteByToken, { token })).toBeNull();
  // The editor asks before it saves the lines it has typed, so it isn't refused for the stored ones.
  expect(await staff.query(api.invoices.shareByLinkBlocker, { id: invoiceId, savesLinesFirst: true })).toBeNull();

  await saveRate(staff, invoiceId, 500);

  expect(await staff.query(api.invoices.shareByLinkBlocker, { id: invoiceId })).toBeNull();
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind, r.totalUsd])).toEqual([[1, "sent", 500]]);
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token }))?.invoice.totalUsd).toBe(500);
});

test("copying the link of a quote the client already has is never refused for its lines", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  // Staff clear every line afterwards: the client still has the version sent, and the link is just copied.
  await clearLines(t, invoiceId);

  expect(await staff.query(api.invoices.shareByLinkBlocker, { id: invoiceId })).toBeNull();
  await staff.mutation(api.invoices.markSharedByLink, { id: invoiceId });
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
});

async function clearLines(t: Test, invoiceId: Id<"invoices">) {
  await t.run(async (ctx) => {
    const lines = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoiceId))
      .take(10);
    for (const line of lines) await ctx.db.delete(line._id);
  });
}

test("a standalone quote with no lines is refused by both sends, and nothing is written or queued", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t);
  const staff = await arborStaff(t);
  await clearLines(t, invoiceId);
  const unsent = await invoiceOf(t, invoiceId);

  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, {
      id: invoiceId,
      clientMessage: "Here's your quote.",
      clientEmail: "typed@client.test",
    }),
  ).rejects.toThrow(/no lines yet/);
  expect(await invoiceOf(t, invoiceId)).toEqual(unsent);

  // With a line it goes out; emptied afterwards, a revised send is refused too.
  await saveRate(staff, invoiceId, 500);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  await clearLines(t, invoiceId);
  const sent = await invoiceOf(t, invoiceId);
  expect((await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId }))?.blocked).toMatch(/no lines yet/);
  await expect(
    staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Updated.", clientEmail: "typed@client.test" }),
  ).rejects.toThrow(/no lines yet/);
  expect(await invoiceOf(t, invoiceId)).toEqual(sent);
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
  expect(await emailsOf(t, "quote_updated")).toHaveLength(1);

  // Lines typed in the editor are saved before the send, so the sheet isn't blocked for the stored ones.
  expect(
    (await staff.query(api.invoices.revisedQuotePreview, { id: invoiceId, savesLinesFirst: true }))?.blocked,
  ).toBeNull();
  await saveRate(staff, invoiceId, 650);
  expect(await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Updated." })).toEqual({
    number: 2,
  });
});

test("a booking-request quote with no lines is refused by both sends, and the request stays as it was", async () => {
  const t = makeTest();
  const termsId = await seedTerms(t, "Standard");
  const { requestId, invoiceId } = await seedUnsentRequestQuote(t, [termsId]);
  const staff = await arborStaff(t);
  const requestStatus = async () => (await t.run(async (ctx) => ctx.db.get(requestId)))?.status;
  await clearLines(t, invoiceId);
  const before = { quote: await invoiceOf(t, invoiceId), request: await requestStatus() };

  await expect(
    staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." }),
  ).rejects.toThrow(/no lines yet/);
  expect({ quote: await invoiceOf(t, invoiceId), request: await requestStatus() }).toEqual(before);
  expect(await t.query(api.eventRequests.getPublicRequestQuoteByToken, { token: REQUEST_TOKEN })).toBeNull();

  await saveRate(staff, invoiceId, 500, [termsId]);
  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "Here's your quote." });
  await clearLines(t, invoiceId);
  await expect(
    staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Updated." }),
  ).rejects.toThrow(/no lines yet/);
  expect(await revisionsOf(t, invoiceId)).toHaveLength(1);
  expect(await emailsOf(t, "booking_quote_ready")).toHaveLength(1);
});

test("a quote whose lines are discounted to $0 still sends", async () => {
  const t = makeTest();
  const invoiceId = await seedUnsentQuote(t, {
    discountValue: 500,
    discountAmountUsd: 500,
    totalUsd: 0,
  });
  const staff = await arborStaff(t);

  await staff.mutation(api.invoices.markReadyForClientReview, { id: invoiceId, clientMessage: "On us." });
  await staff.mutation(api.invoices.sendRevisedQuote, { id: invoiceId, message: "Still on us." });

  expect((await revisionsOf(t, invoiceId)).map((r) => [r.number, r.kind, r.totalUsd])).toEqual([
    [1, "sent", 0],
    [2, "sent", 0],
  ]);
  expect((await t.query(api.invoices.getPublicQuoteByToken, { token: TOKEN }))?.invoice.totalUsd).toBe(0);
});
