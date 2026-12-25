// @vitest-environment edge-runtime
import { describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { bookingAddressFor } from "./lib/emailAddresses";
import { mergeBookingThreads } from "./lib/emailThreadMerge";
import { seedEvent, seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import { countingReads } from "./test/countingReads.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
} from "./test/setup.helpers";

const DAY = 86_400_000;

async function opsViewer(t: Test) {
  const user = await createUser(t, { email: "ops@arbor.st" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  await setVerticals(t, user._id, ["Operations"]);
  return { user, as: asUser(t, user) };
}

let sequence = 0;
function inbound(overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return {
    resendEmailId: `re_${sequence}`,
    messageId: `m${sequence}@client.test`,
    references: [],
    fromEmail: "maya@client.test",
    fromName: "Maya Rivera",
    to: ["hello@arbor.st"],
    cc: [],
    receivedFor: [],
    subject: "About our booking",
    text: `Email ${sequence}`,
    attachments: [],
    receivedAt: Date.UTC(2026, 10, 3, 18) + sequence * 60_000,
    ...overrides,
  };
}

/** A quote and an event that each picked up a thread before they were linked. */
async function seedSplitBooking(t: Test) {
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
  const eventId = await seedEvent(t, {});
  await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-bbbbbbb@arbor.st"] }));
  await t.mutation(
    internal.emailInbound.recordInboundEmail,
    inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })] }),
  );
  const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
  expect(threads).toHaveLength(2);
  const quoteThread = threads.find((thread) => thread.invoiceId === invoiceId)!;
  const eventThread = threads.find((thread) => thread.eventId === eventId)!;
  return { invoiceId, eventId, quoteThreadId: quoteThread._id, eventThreadId: eventThread._id };
}

async function linkEventToQuote(t: Test, eventId: Id<"events">, invoiceId: Id<"invoices">) {
  await t.run((ctx) => ctx.db.patch(eventId, { invoiceId }));
}

describe("merging a booking's email threads", () => {
  it("folds the event's thread into the quote's once the event is on the quote", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const { user, as } = await opsViewer(t);
    await as.mutation(api.emailInbox.markRead, { threadId: ids.eventThreadId });
    await t.run((ctx) =>
      ctx.db.insert("emailNotifications", {
        template: "booking_reply",
        status: "failed",
        to: "maya@client.test",
        subject: "Re: About our booking",
        booking: { threadId: ids.eventThreadId, from: "bookings@arbor.st" },
        idempotencyKey: "reply-1",
        payload: { body: "On it." },
        error: "Bounced",
        createdAt: Date.now(),
      }),
    );

    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));

    const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    expect(threads).toEqual([
      expect.objectContaining({
        _id: ids.quoteThreadId,
        invoiceId: ids.invoiceId,
        eventId: ids.eventId,
        messageCount: 2,
      }),
    ]);
    const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
    expect(messages.map((message) => message.threadId)).toEqual([ids.quoteThreadId, ids.quoteThreadId]);
    // They had read the event's thread but never the quote's: the merged thread has mail they haven't seen.
    expect(user._id).toBeTruthy();
    expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([]);

    // Both pages show the whole conversation, failed reply included.
    for (const args of [{ invoiceId: ids.invoiceId }, { eventId: ids.eventId }]) {
      const view = await as.query(api.emailThreads.getForRecord, args);
      expect(view.thread?.id).toBe(ids.quoteThreadId);
      expect(view.messages.map((message) => message.bodyText)).toEqual(["Email 1", "Email 2"]);
      expect(view.failedReplies).toHaveLength(1);
    }
  });

  it("merges on the next email when nothing merged at link time", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    await linkEventToQuote(t, ids.eventId, ids.invoiceId);

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: ids.eventId })] }),
    );

    const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    expect(threads).toEqual([expect.objectContaining({ _id: ids.quoteThreadId, messageCount: 3 })]);
  });

  it("keeps a reply to the old thread on the merged one", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const eventMessage = await t.run(async (ctx) =>
      (await ctx.db.query("emailMessages").collect()).find((row) => row.threadId === ids.eventThreadId),
    );
    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { invoiceId: ids.invoiceId }));

    // No booking address, only the header of a message from the folded thread.
    expect(
      await t.mutation(
        internal.emailInbound.recordInboundEmail,
        inbound({ fromEmail: "venue@hall.test", inReplyTo: eventMessage!.messageId }),
      ),
    ).toBe("matched");
    const thread = await t.run((ctx) => ctx.db.get(ids.quoteThreadId));
    expect(thread?.messageCount).toBe(3);
  });

  it("keeps two quotes' conversations apart when an event moves between them", async () => {
    const t = makeTest();
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA" });
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", clientEmail: "kim@other.test" });
    const eventId = await seedEvent(t, { invoiceId: quoteA });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-aaaaaaa@arbor.st"] }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-bbbbbbb@arbor.st"] }),
    );
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));
    // The next email on B's quote doesn't pull A's conversation in either.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-bbbbbbb@arbor.st"] }),
    );

    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);
    const { as } = await opsViewer(t);
    const viewA = await as.query(api.emailThreads.getForRecord, { invoiceId: quoteA });
    const viewB = await as.query(api.emailThreads.getForRecord, { invoiceId: quoteB });
    expect(viewA.messages.map((message) => message.fromEmail)).toEqual(["maya@client.test"]);
    expect(viewB.messages.map((message) => message.fromEmail)).toEqual(["kim@other.test", "kim@other.test"]);
  });

  it("opens each client's own conversation when a converted event moved to another client's quote", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: requestId });
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", clientEmail: "kim@other.test" });
    const eventId = await seedEvent(t, { invoiceId: quoteA, sourceEventRequestId: requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-bbbbbbb@arbor.st"] }),
    );
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));

    const { as } = await opsViewer(t);
    const senders = async (args: { requestId: typeof requestId } | { invoiceId: typeof quoteB }) =>
      (await as.query(api.emailThreads.getForRecord, args)).messages.map((message) => message.fromEmail);
    expect(await senders({ requestId })).toEqual(["maya@client.test"]);
    expect(await senders({ invoiceId: quoteB })).toEqual(["kim@other.test"]);
    // The reply on B's quote goes to B's client, not the one the event came from.
    const viewB = await as.query(api.emailThreads.getForRecord, { invoiceId: quoteB });
    expect(viewB.clientEmail).toBe("kim@other.test");
    const { threads } = await as.query(api.emailInbox.listThreads, {});
    expect(threads.map((row) => row.reference).sort()).toEqual(["ALINV-BBBBBBB", "ALREQ-AAAAAAA"]);
  });

  it("keeps a reply to a thread that hasn't merged yet on the merged one", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const eventMessage = await t.run(async (ctx) =>
      (await ctx.db.query("emailMessages").collect()).find((row) => row.threadId === ids.eventThreadId),
    );
    // Linked behind the hooks' back: nothing merged yet.
    await linkEventToQuote(t, ids.eventId, ids.invoiceId);

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "venue@hall.test", inReplyTo: eventMessage!.messageId }),
    );
    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
      expect.objectContaining({ _id: ids.quoteThreadId, messageCount: 3 }),
    ]);
  });

  it("keeps two clients apart when the request's own quote was voided before its event moved", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: requestId });
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", clientEmail: "kim@other.test" });
    const eventId = await seedEvent(t, { invoiceId: quoteA, sourceEventRequestId: requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-bbbbbbb@arbor.st"] }),
    );
    await t.run((ctx) => ctx.db.patch(quoteA, { status: "void" }));
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));
    await t.run((ctx) => mergeBookingThreads(ctx, { requestId }));

    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);
    const { as } = await opsViewer(t);
    const senders = async (args: { requestId: typeof requestId } | { invoiceId: typeof quoteB }) =>
      (await as.query(api.emailThreads.getForRecord, args)).messages.map((message) => message.fromEmail);
    expect(await senders({ requestId })).toEqual(["maya@client.test"]);
    expect(await senders({ invoiceId: quoteB })).toEqual(["kim@other.test"]);
  });

  it("keeps a request with no quote apart from the quote its event moved onto", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", clientEmail: "kim@other.test" });
    const eventId = await seedEvent(t, { sourceEventRequestId: requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-bbbbbbb@arbor.st"] }),
    );
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));
    // The request's own address, after the move.
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));

    const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    expect(threads.map((thread) => thread.messageCount).sort()).toEqual([1, 2]);
    const { as } = await opsViewer(t);
    const view = await as.query(api.emailThreads.getForRecord, { requestId });
    expect(view.messages.map((message) => message.fromEmail)).toEqual(["maya@client.test", "maya@client.test"]);
  });

  it("puts an event moved onto another request's quote in that booking, even for the same client", async () => {
    const t = makeTest();
    const first = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const second = await seedRequest(t, { requestNumber: "ALREQ-BBBBBBB" });
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: first });
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", sourceEventRequestId: second });
    const eventId = await seedEvent(t, { invoiceId: quoteA, sourceEventRequestId: first });
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: ["alreq-aaaaaaa@arbor.st"], text: "About the first booking" }),
    );
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: ["alreq-bbbbbbb@arbor.st"], text: "About the second booking" }),
    );
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));

    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);
    const { as } = await opsViewer(t);
    const view = await as.query(api.emailThreads.getForRecord, { eventId });
    expect(view.messages.map((message) => message.bodyText)).toEqual(["About the second booking"]);
    expect(view.address).toBe("alreq-bbbbbbb@arbor.st");
  });

  it("shows a thread still emptying into another as the one it merges into", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    await t.run((ctx) => ctx.db.patch(ids.eventThreadId, { mergingIntoId: ids.quoteThreadId }));

    const { as } = await opsViewer(t);
    const { threads } = await as.query(api.emailInbox.listThreads, {});
    expect(threads.map((row) => row.threadId)).toEqual([ids.quoteThreadId]);
    const summary = await as.query(api.emailInbox.getThreadSummary, { threadId: ids.eventThreadId });
    expect(summary?.threadId).toBe(ids.quoteThreadId);
  });

  it("keeps one conversation when a request's voided quote is re-issued to its billing contact", async () => {
    const t = makeTest();
    const contactId = await t.run((ctx) =>
      ctx.db.insert("invoiceContacts", { email: "treasurer@client.test", active: true, createdAt: 0, updatedAt: 0 }),
    );
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: requestId });
    const eventId = await seedEvent(t, { invoiceId: quoteA, sourceEventRequestId: requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    // A duplicate of the voided quote, billed to the treasurer.
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB", clientEmail: "treasurer@client.test" });
    await t.run(async (ctx) => {
      await ctx.db.patch(quoteA, { status: "void", contactId });
      await ctx.db.patch(quoteB, { contactId });
    });
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));

    const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    // One conversation, now on the quote that replaced the voided one.
    expect(threads).toEqual([expect.objectContaining({ requestId, invoiceId: quoteB, messageCount: 1 })]);
    const { as } = await opsViewer(t);
    for (const args of [{ eventId }, { invoiceId: quoteB }] as const) {
      const view = await as.query(api.emailThreads.getForRecord, args);
      expect(view.messages).toHaveLength(1);
      expect(view.clientEmail).toBe("maya@client.test");
    }
  });

  it("keeps one conversation when a plain event's voided quote is replaced", async () => {
    const t = makeTest();
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA" });
    const eventId = await seedEvent(t, { invoiceId: quoteA });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-aaaaaaa@arbor.st"] }));
    await t.run((ctx) => ctx.db.patch(quoteA, { status: "void" }));
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));

    const { as } = await opsViewer(t);
    expect((await as.query(api.emailThreads.getForRecord, { eventId })).messages).toHaveLength(1);
    expect((await as.query(api.emailThreads.getForRecord, { invoiceId: quoteB })).messages).toHaveLength(1);
    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
      expect.objectContaining({ invoiceId: quoteB }),
    ]);
  });

  it("keeps another client's mail apart when an event leaves its voided quote for theirs", async () => {
    const t = makeTest();
    const quoteA = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA" });
    const quoteC = await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC", clientEmail: "kim@other.test" });
    const eventId = await seedEvent(t, { invoiceId: quoteA });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-aaaaaaa@arbor.st"] }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "kim@other.test", to: ["alinv-ccccccc@arbor.st"] }),
    );
    await t.run((ctx) => ctx.db.patch(quoteA, { status: "void" }));
    await linkEventToQuote(t, eventId, quoteC);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));

    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);
    const { as } = await opsViewer(t);
    const view = await as.query(api.emailThreads.getForRecord, { invoiceId: quoteC });
    expect(view.messages.map((message) => message.fromEmail)).toEqual(["kim@other.test"]);
  });

  it("keeps an event's conversation on its page after it's taken off its own quote", async () => {
    const t = makeTest();
    const eventId = await seedEvent(t, {});
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })!] }),
    );
    const quoteB = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
    await linkEventToQuote(t, eventId, quoteB);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));
    await t.run((ctx) => ctx.db.patch(eventId, { invoiceId: undefined }));

    const { as } = await opsViewer(t);
    expect((await as.query(api.emailThreads.getForRecord, { eventId })).messages).toHaveLength(1);
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })!] }),
    );
    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
      expect.objectContaining({ messageCount: 2 }),
    ]);
  });

  it("merges the threads of two quotes made for one request", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: requestId });
    const second = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-bbbbbbb@arbor.st"] }));
    await t.run((ctx) => ctx.db.patch(second, { sourceEventRequestId: requestId }));
    await t.run((ctx) => mergeBookingThreads(ctx, { invoiceId: second }));

    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
      expect.objectContaining({ requestId, messageCount: 2 }),
    ]);
  });

  it("keeps the conversation when its request or quote is deleted", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", sourceEventRequestId: requestId });
    const eventId = await seedEvent(t, { invoiceId, sourceEventRequestId: requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alreq-aaaaaaa@arbor.st"] }));
    const replacement = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
    await t.run(async (ctx) => {
      await ctx.db.delete(requestId);
      await ctx.db.delete(invoiceId);
      await ctx.db.patch(eventId, { invoiceId: replacement, sourceEventRequestId: undefined });
    });

    const { as } = await opsViewer(t);
    expect((await as.query(api.emailThreads.getForRecord, { eventId })).messages).toHaveLength(1);
  });

  it("teaches an event's thread its quote when the event joins one", async () => {
    const t = makeTest();
    const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
    const eventId = await seedEvent(t, {});
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })] }),
    );
    const [eventThread] = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    await linkEventToQuote(t, eventId, invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { invoiceId }));

    expect(await t.run((ctx) => ctx.db.get(eventThread!._id))).toMatchObject({ invoiceId, eventId });
    const { as } = await opsViewer(t);
    const view = await as.query(api.emailThreads.getForRecord, { invoiceId });
    expect(view.thread?.id).toBe(eventThread!._id);
  });

  it("merges a stale thread when someone opens it, and points them at the merged one", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    const { as } = await opsViewer(t);

    expect(await as.mutation(api.emailInbox.markRead, { threadId: ids.eventThreadId })).toEqual({
      threadId: ids.quoteThreadId,
    });
    expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([
      expect.objectContaining({ threadId: ids.quoteThreadId }),
    ]);
  });

  it("keeps a conversation read when its viewer had read both halves", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const { as } = await opsViewer(t);
    await as.mutation(api.emailInbox.markRead, { threadId: ids.quoteThreadId });
    // Newer mail on the event's thread, read after the quote's was.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: ids.eventId })], receivedAt: Date.now() + 60_000 }),
    );
    await as.mutation(api.emailInbox.markRead, { threadId: ids.eventThreadId });

    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));

    const [row] = (await as.query(api.emailInbox.listThreads, {})).threads;
    expect(row).toMatchObject({ threadId: ids.quoteThreadId, messageCount: 3, unread: false });
  });

  it("keeps Mark unread from either half, though only that half had been opened", async () => {
    for (const marked of ["event", "quote"] as const) {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      // Our reply is the newest email, so only the mark can make it unread.
      await t.run(async (ctx) => {
        const quoteThread = (await ctx.db.get(ids.quoteThreadId))!;
        await ctx.db.insert("emailMessages", {
          threadId: ids.quoteThreadId,
          direction: "outbound",
          resendEmailId: `re_ours_${marked}`,
          references: [],
          fromEmail: "bookings@arbor.st",
          to: ["maya@client.test"],
          cc: [],
          subject: "Re: About our booking",
          bodyText: "Here's the plan.",
          attachments: [],
          receivedAt: Date.UTC(2026, 10, 20, 18),
        });
        await ctx.db.patch(ids.quoteThreadId, {
          messageCount: quoteThread.messageCount + 1,
          lastMessageAt: Date.UTC(2026, 10, 20, 18),
        });
      });
      const { as } = await opsViewer(t);
      await as.mutation(api.emailInbox.markUnread, {
        threadId: marked === "event" ? ids.eventThreadId : ids.quoteThreadId,
      });

      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));

      expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([
        expect.objectContaining({ threadId: ids.quoteThreadId, markedUnread: true }),
      ]);
      const [row] = (await as.query(api.emailInbox.listThreads, {})).threads;
      expect(row).toMatchObject({ threadId: ids.quoteThreadId, needsReply: false, unread: true });
    }
  });

  it("sends someone opening a thread mid-merge to the one it is emptying into", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      // Six long emails: more than one mutation moves, so the merge goes on in the background.
      await t.run(async (ctx) => {
        const message = (await ctx.db.query("emailMessages").collect()).find(
          (row) => row.threadId === ids.eventThreadId,
        )!;
        const { _id, _creationTime, ...copy } = message;
        for (let index = 0; index < 6; index += 1) {
          await ctx.db.insert("emailMessages", {
            ...copy,
            resendEmailId: `re_long_${index}`,
            messageId: `long${index}@client.test`,
            fullText: "x".repeat(900_000),
            receivedAt: copy.receivedAt + index + 1,
          });
        }
        await ctx.db.patch(ids.eventThreadId, { messageCount: 7 });
      });
      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      const { as } = await opsViewer(t);

      expect(await as.mutation(api.emailInbox.markRead, { threadId: ids.eventThreadId })).toEqual({
        threadId: ids.quoteThreadId,
      });
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toMatchObject({
        mergingIntoId: ids.quoteThreadId,
      });

      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
        expect.objectContaining({ _id: ids.quoteThreadId, messageCount: 8 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves large booking emails within the same budget, finishing in the background", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      await t.run(async (ctx) => {
        for (let index = 0; index < 6; index += 1) {
          await ctx.db.insert("emailNotifications", {
            template: "booking_reply",
            status: "failed",
            to: "maya@client.test",
            subject: "Re: About our booking",
            booking: { threadId: ids.eventThreadId, from: "bookings@arbor.st" },
            idempotencyKey: `reply-long-${index}`,
            payload: { body: "x".repeat(900_000) },
            error: "Bounced",
            createdAt: Date.now(),
          });
        }
      });
      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));

      // Not everything fit in one mutation: the event's thread is still emptying.
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toMatchObject({
        mergingIntoId: ids.quoteThreadId,
      });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toBeNull();
      const notifications = await t.run((ctx) => ctx.db.query("emailNotifications").collect());
      expect(notifications.map((row) => row.booking?.threadId)).toEqual(Array(6).fill(ids.quoteThreadId));
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers whole threads once one mutation's budget is spent across many of them", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
      await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-bbbbbbb@arbor.st"] }));
      // Eight days of one booking, each with its own thread and one long failed reply.
      const eventIds: Id<"events">[] = [];
      for (let index = 0; index < 8; index += 1) {
        const eventId = await seedEvent(t, {});
        eventIds.push(eventId);
        await t.mutation(
          internal.emailInbound.recordInboundEmail,
          inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })] }),
        );
        await t.run(async (ctx) => {
          const thread = await ctx.db
            .query("emailThreads")
            .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
            .first();
          await ctx.db.insert("emailNotifications", {
            template: "booking_reply",
            status: "failed",
            to: "maya@client.test",
            subject: "Re: About our booking",
            booking: { threadId: thread!._id, from: "bookings@arbor.st" },
            idempotencyKey: `reply-day-${index}`,
            payload: { body: "x".repeat(900_000) },
            error: "Bounced",
            createdAt: Date.now(),
          });
          await ctx.db.patch(eventId, { invoiceId });
        });
      }

      const tally = { bytes: 0 };
      await t.run((ctx) => mergeBookingThreads(countingReads(ctx, tally), { invoiceId }));
      // About the 4 MB budget plus the row that crossed it, not every thread's long reply (7+ MB).
      expect(tally.bytes).toBeLessThan(5_000_000);
      // The first mutation stopped at its budget: some days' threads wait, untouched, for the follow-up.
      const waiting = await t.run(async (ctx) =>
        (await ctx.db.query("emailThreads").collect()).filter((thread) => thread.mergingIntoId),
      );
      expect(waiting.length).toBeGreaterThan(1);
      const untouched = await t.run(async (ctx) =>
        (await ctx.db.query("emailNotifications").collect()).filter((row) =>
          waiting.some((thread) => thread._id === row.booking?.threadId),
        ),
      );
      expect(untouched.length).toBeGreaterThan(1);

      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
      expect(threads).toEqual([expect.objectContaining({ invoiceId, messageCount: 9 })]);
      const notifications = await t.run((ctx) => ctx.db.query("emailNotifications").collect());
      expect(new Set(notifications.map((row) => row.booking?.threadId))).toEqual(new Set([threads[0]!._id]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes a merge it began on the first quote when the event moves to another meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      // Long emails on the event's thread: its merge takes more than one mutation.
      await t.run(async (ctx) => {
        const message = (await ctx.db.query("emailMessages").collect()).find(
          (row) => row.threadId === ids.eventThreadId,
        )!;
        const { _id, _creationTime, ...copy } = message;
        for (let index = 0; index < 6; index += 1) {
          await ctx.db.insert("emailMessages", {
            ...copy,
            resendEmailId: `re_long_${index}`,
            messageId: `long${index}@client.test`,
            fullText: "x".repeat(900_000),
            receivedAt: copy.receivedAt + index + 1,
          });
        }
        await ctx.db.patch(ids.eventThreadId, { messageCount: 7 });
      });
      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toMatchObject({
        mergingIntoId: ids.quoteThreadId,
      });

      // Before the rest moves, staff put the event on another quote that has its own thread.
      const otherQuote = await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC" });
      await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-ccccccc@arbor.st"] }));
      const otherThread = (await t.run((ctx) => ctx.db.query("emailThreads").collect())).find(
        (thread) => thread.invoiceId === otherQuote,
      )!;
      await linkEventToQuote(t, ids.eventId, otherQuote);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      // The event's whole conversation went to the first quote; the other quote kept only its own.
      const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
      expect(messages.filter((message) => message.threadId === ids.quoteThreadId)).toHaveLength(8);
      expect(messages.filter((message) => message.threadId === otherThread._id)).toHaveLength(1);
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  /** Threads as an unfinished merge leaves them, with `count` emails on the first. */
  async function seedMergeChain(t: Test, count: number) {
    return await t.run(async (ctx) => {
      const thread = (mergingIntoId?: Id<"emailThreads">, messageCount = 0) =>
        ctx.db.insert("emailThreads", { lastMessageAt: Date.now(), messageCount, createdAt: Date.now(), mergingIntoId });
      const end = await thread();
      const middle = await thread(end);
      const source = await thread(middle, count);
      for (let index = 0; index < count; index += 1) {
        await ctx.db.insert("emailMessages", {
          threadId: source,
          direction: "inbound",
          resendEmailId: `re_rest_${index}`,
          references: [],
          fromEmail: "maya@client.test",
          to: ["hello@arbor.st"],
          cc: [],
          subject: "About our booking",
          bodyText: `Rest ${index}`,
          attachments: [],
          receivedAt: Date.UTC(2026, 10, 3, 18) + index,
        });
      }
      return { end, middle, source };
    });
  }

  it("follows a destination that merges on, so the rest lands with the first batches", async () => {
    const t = makeTest();
    const { end, middle, source } = await seedMergeChain(t, 2);

    await t.mutation(internal.emailThreadMerge.continueMerge, { fromId: source, intoId: middle });

    const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
    expect(messages.map((message) => message.threadId)).toEqual([end, end]);
    expect(await t.run((ctx) => ctx.db.get(source))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(end))).toMatchObject({ messageCount: 2 });
  });

  it("keeps following a valid chain longer than one look, though the event moved meanwhile", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      // The source's event now sits on another quote, which has its own conversation.
      const otherQuote = await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC" });
      const eventId = await seedEvent(t, { invoiceId: otherQuote });
      await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-ccccccc@arbor.st"] }));
      const otherThread = (await t.run((ctx) => ctx.db.query("emailThreads").first()))!;
      const { chain, source } = await t.run(async (ctx) => {
        // A chain of 12 unfinished merges, newest link first.
        const chain = [await ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0 })];
        for (let index = 0; index < 12; index += 1) {
          chain.unshift(
            await ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0, mergingIntoId: chain[0] }),
          );
        }
        const source = await ctx.db.insert("emailThreads", {
          lastMessageAt: 0,
          messageCount: 1,
          createdAt: 0,
          eventId,
          mergingIntoId: chain[0],
        });
        await ctx.db.insert("emailMessages", {
          threadId: source,
          direction: "inbound",
          resendEmailId: "re_rest",
          references: [],
          fromEmail: "maya@client.test",
          to: ["hello@arbor.st"],
          cc: [],
          subject: "About our booking",
          bodyText: "The rest",
          attachments: [],
          receivedAt: Date.UTC(2026, 10, 3, 18),
        });
        return { chain, source };
      });

      await t.mutation(internal.emailThreadMerge.continueMerge, { fromId: source, intoId: chain[0]! });
      const rest = (await t.run((ctx) => ctx.db.query("emailMessages").collect())).find(
        (message) => message.resendEmailId === "re_rest",
      )!;
      // Not the other quote's conversation: somewhere along the chain, which carries it on.
      expect(chain).toContain(rest.threadId);
      expect(rest.threadId).not.toBe(otherThread._id);
      expect(await t.run((ctx) => ctx.db.get(source))).toBeNull();

      // Each link finishing its own merge hands the mail on to the chain's end.
      for (const link of chain.slice(0, -1)) {
        await t.mutation(internal.emailThreadMerge.continueMerge, { fromId: link, intoId: chain.at(-1)! });
      }
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
      expect(messages.find((message) => message.resendEmailId === "re_rest")!.threadId).toBe(chain.at(-1));
      expect(messages.filter((message) => message.threadId === otherThread._id)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hands the threads still emptying into one on, when it finishes merging", async () => {
    const t = makeTest();
    const { end, middle, source } = await seedMergeChain(t, 1);

    await t.mutation(internal.emailThreadMerge.continueMerge, { fromId: middle, intoId: end });
    expect(await t.run((ctx) => ctx.db.get(middle))).toBeNull();
    expect(await t.run((ctx) => ctx.db.get(source))).toMatchObject({ mergingIntoId: end });

    // The source's own follow-up still names the thread that is gone.
    await t.mutation(internal.emailThreadMerge.continueMerge, { fromId: source, intoId: middle });
    const messages = await t.run((ctx) => ctx.db.query("emailMessages").collect());
    expect(messages.map((message) => message.threadId)).toEqual([end]);
  });

  it("starts a booking's own thread rather than adopt one emptying into another booking", async () => {
    const t = makeTest();
    const first = await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA" });
    const second = await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC" });
    const eventId = await seedEvent(t, { invoiceId: second });
    // The event's old thread is still emptying into the first quote's; the second quote has none.
    const { firstThread, emptying } = await t.run(async (ctx) => {
      const firstThread = await ctx.db.insert("emailThreads", {
        invoiceId: first,
        lastMessageAt: 0,
        messageCount: 0,
        createdAt: 0,
      });
      const emptying = await ctx.db.insert("emailThreads", {
        eventId,
        lastMessageAt: 0,
        messageCount: 0,
        createdAt: 0,
        mergingIntoId: firstThread,
      });
      return { firstThread, emptying };
    });

    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["alinv-ccccccc@arbor.st"] }));
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    expect([firstThread, emptying]).not.toContain(message.threadId);
    expect(await t.run((ctx) => ctx.db.get(message.threadId!))).toMatchObject({ invoiceId: second });
    const stillEmptying = (await t.run((ctx) => ctx.db.get(emptying)))!;
    expect(stillEmptying.mergingIntoId).toBe(firstThread);
    expect(stillEmptying.invoiceId).toBeUndefined();
  });

  it("keeps two former quotes' conversations apart when an event has left both", async () => {
    const t = makeTest();
    const eventId = await seedEvent(t, {});
    // Two clients' quotes the event was on, one after the other; it is on neither now.
    const quotes = [
      await seedInvoice(t, { invoiceNumber: "ALINV-AAAAAAA", clientEmail: "maya@client.test" }),
      await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC", clientEmail: "sam@other.test" }),
    ];
    const threads = await t.run(async (ctx) => {
      const ids = [];
      for (const invoiceId of quotes) {
        ids.push(
          await ctx.db.insert("emailThreads", { invoiceId, eventId, lastMessageAt: 0, messageCount: 0, createdAt: 0 }),
        );
      }
      return ids;
    });

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ to: [bookingAddressFor({ kind: "event", id: eventId })] }),
    );
    for (const thread of threads) expect(await t.run((ctx) => ctx.db.get(thread))).not.toBeNull();
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    expect(threads).not.toContain(message.threadId);
  });

  it("leaves the merged thread unread for mail that reached one half after it was read", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const { user } = await opsViewer(t);
    const quoteRead = Date.now();
    await t.run((ctx) =>
      ctx.db.insert("emailThreadReads", { userId: user._id, threadId: ids.quoteThreadId, readAt: quoteRead }),
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Delivered late: dated before that read, newest on its thread all the same.
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(ids.quoteThreadId))!;
      const existing = (await ctx.db.query("emailMessages").collect()).find(
        (row) => row.threadId === ids.quoteThreadId,
      )!;
      const { _id, _creationTime, ...copy } = existing;
      await ctx.db.insert("emailMessages", {
        ...copy,
        resendEmailId: "re_late",
        messageId: "late@client.test",
        receivedAt: thread.lastMessageAt + 1,
      });
      await ctx.db.patch(ids.quoteThreadId, { messageCount: 2, lastMessageAt: thread.lastMessageAt + 1 });
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.run((ctx) =>
      ctx.db.insert("emailThreadReads", { userId: user._id, threadId: ids.eventThreadId, readAt: Date.now() }),
    );

    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
    const reads = await t.run((ctx) => ctx.db.query("emailThreadReads").collect());
    expect(reads).toEqual([expect.objectContaining({ readAt: quoteRead })]);
  });

  it("keeps an unread client email unread when the merge puts our newer email in front of it", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    // The quote's thread ends with our email, newer than the client's email on the event's thread.
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(ids.quoteThreadId))!;
      const existing = (await ctx.db.query("emailMessages").collect()).find(
        (row) => row.threadId === ids.quoteThreadId,
      )!;
      const { _id, _creationTime, ...copy } = existing;
      await ctx.db.insert("emailMessages", {
        ...copy,
        direction: "outbound",
        fromEmail: "bookings@arbor.st",
        resendEmailId: "re_ours",
        messageId: "ours@arbor.st",
        receivedAt: Date.UTC(2026, 11, 1),
      });
      await ctx.db.patch(ids.quoteThreadId, { messageCount: thread.messageCount + 1, lastMessageAt: Date.UTC(2026, 11, 1) });
    });
    const { as } = await opsViewer(t);
    const eventRow = async () =>
      (await as.query(api.emailInbox.listThreads, {})).threads.find((row) => row.unread);
    expect(await eventRow()).toBeDefined();

    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
    const rows = (await as.query(api.emailInbox.listThreads, {})).threads;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ unread: true });
  });

  /** Our reply after the client's email on `threadId`, `at`; with `big`, the client's emails fill a move batch first. */
  async function answer(t: Test, threadId: Id<"emailThreads">, at: number, big = false) {
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadId))!;
      const existing = (await ctx.db.query("emailMessages").collect()).find((row) => row.threadId === threadId)!;
      const { _id, _creationTime, ...copy } = existing;
      let added = 0;
      if (big) {
        for (let index = 0; index < 5; index += 1) {
          await ctx.db.insert("emailMessages", {
            ...copy,
            resendEmailId: `re_long_${threadId}_${index}`,
            messageId: `long${index}.${threadId}@client.test`,
            fullText: "x".repeat(900_000),
            receivedAt: copy.receivedAt + index + 1,
          });
          added += 1;
        }
      }
      await ctx.db.insert("emailMessages", {
        ...copy,
        direction: "outbound",
        fromEmail: "bookings@arbor.st",
        resendEmailId: `re_ours_${threadId}`,
        messageId: `ours.${threadId}@arbor.st`,
        receivedAt: at,
      });
      await ctx.db.patch(threadId, { messageCount: thread.messageCount + added + 1, lastMessageAt: at });
    });
  }

  it("leaves conversations we had answered read after they merge, whichever was newer", async () => {
    for (const [quoteAt, eventAt] of [
      [Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 2)],
      [Date.UTC(2026, 11, 2), Date.UTC(2026, 11, 1)],
    ]) {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      await answer(t, ids.quoteThreadId, quoteAt!);
      await answer(t, ids.eventThreadId, eventAt!);
      // Someone who never opened either.
      const { as } = await opsViewer(t);
      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
      const rows = (await as.query(api.emailInbox.listThreads, {})).threads;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ unread: false });
    }
  });

  it("leaves an answered conversation read when the client's email and our reply move in different batches", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const ids = await seedSplitBooking(t);
      await answer(t, ids.quoteThreadId, Date.UTC(2026, 11, 1));
      await answer(t, ids.eventThreadId, Date.UTC(2026, 11, 2), true);
      const { as } = await opsViewer(t);
      await linkEventToQuote(t, ids.eventId, ids.invoiceId);
      await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toMatchObject({ mergingIntoId: ids.quoteThreadId });
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      expect(await t.run((ctx) => ctx.db.get(ids.eventThreadId))).toBeNull();
      const rows = (await as.query(api.emailInbox.listThreads, {})).threads;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ unread: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a merge's unread mark when another email is taken off the thread", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    // Our reply ends the quote's thread; the event's client email ends up behind it.
    await answer(t, ids.quoteThreadId, Date.UTC(2026, 11, 1));
    await linkEventToQuote(t, ids.eventId, ids.invoiceId);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
    const { as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]).toMatchObject({ unread: true });

    // A newer email filed there by mistake, then taken off again.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ fromEmail: "stranger@else.test", receivedAt: Date.UTC(2026, 11, 3) }),
    );
    const stray = (await t.run((ctx) => ctx.db.query("emailMessages").collect())).find(
      (row) => row.fromEmail === "stranger@else.test",
    )!;
    await as.mutation(api.emailInbox.fileEmail, { messageId: stray._id, reference: "ALINV-BBBBBBB", fromThreadId: null });
    await as.mutation(api.emailInbox.unfileEmail, { messageId: stray._id, fromThreadId: ids.quoteThreadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]).toMatchObject({ unread: true });
  });

  it("doesn't merge an event's request into a quote the event was moved onto and off", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    const eventId = await seedEvent(t, { sourceEventRequestId: requestId });
    const otherQuote = await seedInvoice(t, { invoiceNumber: "ALINV-CCCCCCC", clientEmail: "sam@other.test" });
    const threads = await t.run(async (ctx) => [
      await ctx.db.insert("emailThreads", { requestId, lastMessageAt: 0, messageCount: 0, createdAt: 0 }),
      // The other client's conversation, from while the event was on their quote.
      await ctx.db.insert("emailThreads", {
        invoiceId: otherQuote,
        eventId,
        lastMessageAt: 0,
        messageCount: 0,
        createdAt: 0,
      }),
    ]);

    await t.run((ctx) => mergeBookingThreads(ctx, { eventId }));
    for (const thread of threads) expect(await t.run((ctx) => ctx.db.get(thread))).not.toBeNull();
  });

  it("follows a chain of unfinished merges to the conversation a deep link opens", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    const first = await t.run(async (ctx) => {
      const middle = await ctx.db.insert("emailThreads", {
        lastMessageAt: 0,
        messageCount: 0,
        createdAt: 0,
        mergingIntoId: ids.quoteThreadId,
      });
      return await ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0, mergingIntoId: middle });
    });
    const { as } = await opsViewer(t);
    expect(await as.query(api.emailInbox.getThreadSummary, { threadId: first })).toMatchObject({
      threadId: ids.quoteThreadId,
    });
  });

  it("finds a series' conversation on an occurrence past the first look", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-BBBBBBB" });
      for (let index = 0; index < 25; index += 1) await seedEvent(t, { invoiceId });
      // The 26th occurrence was emailed before it joined the series' quote.
      const late = await seedEvent(t, {});
      await t.mutation(
        internal.emailInbound.recordInboundEmail,
        inbound({ to: [bookingAddressFor({ kind: "event", id: late })] }),
      );
      await linkEventToQuote(t, late, invoiceId);

      await t.run((ctx) => mergeBookingThreads(ctx, { invoiceId }));
      await t.finishAllScheduledFunctions(vi.runAllTimers);

      const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
      expect(threads).toEqual([expect.objectContaining({ eventId: late, invoiceId, messageCount: 1 })]);
      const { as } = await opsViewer(t);
      const view = await as.query(api.emailThreads.getForRecord, { invoiceId });
      expect(view.thread?.id).toBe(threads[0]!._id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves two bookings' threads apart", async () => {
    const t = makeTest();
    const ids = await seedSplitBooking(t);
    await t.run((ctx) => mergeBookingThreads(ctx, { eventId: ids.eventId }));
    expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toHaveLength(2);
  });
});

describe("who can merge a booking's mail by linking it", () => {
  /** An Arbor member who neither works in Operations nor leads any of these events. */
  async function crewViewer(t: Test) {
    const user = await createUser(t, { email: "crew@arbor.st" });
    const arbor = await createOrg(t, { type: "arbor_internal" });
    await addMembership(t, user._id, arbor.organizationId, "member", true);
    await setActiveOrg(t, user._id, arbor.organizationId);
    return { user, as: asUser(t, user) };
  }

  /** A series with one occurrence that has its own email thread, and another client's quote thread. */
  async function seedSeriesAndQuote(t: Test) {
    const ids = await seedSplitBooking(t);
    const now = Date.now();
    const seriesId = await t.run(async (ctx) => {
      const seriesId = await ctx.db.insert("eventSeries", {
        kind: "recurring",
        title: "Friday Jams",
        status: "active",
        anchorStartAt: now + 20 * DAY,
        anchorEndAt: now + 20 * DAY + 3_600_000,
        timezone: "America/Los_Angeles",
        requiresShowWindow: false,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.patch(ids.eventId, { seriesId, occurrenceIndex: 0 });
      return seriesId;
    });
    return { ...ids, seriesId };
  }

  async function threadCounts(t: Test) {
    const threads = await t.run((ctx) => ctx.db.query("emailThreads").collect());
    return threads.map((thread) => [thread._id, thread.messageCount, thread.mergingIntoId ?? null]);
  }

  it("refuses to link a series to a quote for someone who can't edit it, and moves nothing", async () => {
    vi.useFakeTimers();
    try {
      const t = makeTest();
      const ids = await seedSeriesAndQuote(t);
      const before = await threadCounts(t);
      const crew = await crewViewer(t);

      await expect(
        crew.as.mutation(api.eventSeries.linkInvoice, { id: ids.seriesId, invoiceId: ids.invoiceId }),
      ).rejects.toThrow(/permission to edit/);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await threadCounts(t)).toEqual(before);
      expect(await t.run((ctx) => ctx.db.get(ids.seriesId))).not.toHaveProperty("invoiceId");
      expect((await t.run((ctx) => ctx.db.get(ids.eventId)))?.invoiceId).toBeUndefined();

      // A day's lead still links it, as before: the conversations then merge.
      await t.run((ctx) => ctx.db.patch(ids.eventId, { eventManagerUserId: crew.user._id }));
      await crew.as.mutation(api.eventSeries.linkInvoice, { id: ids.seriesId, invoiceId: ids.invoiceId });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect(await t.run((ctx) => ctx.db.query("emailThreads").collect())).toEqual([
        expect.objectContaining({ _id: ids.quoteThreadId, messageCount: 2 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the lead of only a day past the 200th link the series' quote", async () => {
    const t = makeTest();
    const ids = await seedSeriesAndQuote(t);
    const crew = await crewViewer(t);
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...day } = (await ctx.db.get(ids.eventId))!;
      for (let index = 1; index <= 201; index += 1) {
        await ctx.db.insert("events", {
          ...day,
          occurrenceIndex: index,
          ...(index === 201 ? { dayOfLeadUserId: crew.user._id } : {}),
        });
      }
    });
    await crew.as.mutation(api.eventSeries.linkInvoice, { id: ids.seriesId, invoiceId: ids.invoiceId });
    expect((await t.run((ctx) => ctx.db.get(ids.seriesId)))?.invoiceId).toBe(ids.invoiceId);
    expect((await crew.as.query(api.eventSeries.get, { id: ids.seriesId }))?.canEdit).toBe(true);
  });

  it("refuses to start a series' quote for someone who can't edit it", async () => {
    const t = makeTest();
    const ids = await seedSeriesAndQuote(t);
    const before = await threadCounts(t);
    const crew = await crewViewer(t);

    await expect(
      crew.as.mutation(api.invoices.createDraftForSeries, {
        seriesId: ids.seriesId,
        managerUserId: crew.user._id,
        managerName: "Crew",
      }),
    ).rejects.toThrow(/permission to edit/);
    expect(await threadCounts(t)).toEqual(before);
    expect(await t.run((ctx) => ctx.db.query("invoices").collect())).toHaveLength(1);
  });

  it("refuses to reattach an occurrence for someone who can't edit it, and moves nothing", async () => {
    const t = makeTest();
    const ids = await seedSeriesAndQuote(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(ids.seriesId, { invoiceId: ids.invoiceId });
      await ctx.db.patch(ids.eventId, { seriesDetached: true });
    });
    const before = await threadCounts(t);
    const crew = await crewViewer(t);

    await expect(
      crew.as.mutation(api.eventSeries.reattachOccurrence, { eventId: ids.eventId }),
    ).rejects.toThrow(/permission to edit/);
    expect(await threadCounts(t)).toEqual(before);
    const event = await t.run((ctx) => ctx.db.get(ids.eventId));
    expect(event).toMatchObject({ seriesDetached: true });
    expect(event?.invoiceId).toBeUndefined();
  });
});

describe("matching mail by its sender", () => {
  async function liveRequest(t: Test, requestNumber: string, eventName: string) {
    const requestId = await seedRequest(t, { requestNumber });
    const eventId = await seedEvent(t, { sourceEventRequestId: requestId });
    await t.run(async (ctx) => {
      await ctx.db.patch(requestId, { eventName });
      await ctx.db.patch(eventId, { startAt: Date.now() + 10 * DAY, endAt: Date.now() + 10 * DAY + 3_600_000 });
    });
    return requestId;
  }

  it("files a fresh email on the sender's one live booking", async () => {
    const t = makeTest();
    const requestId = await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    // A past, finished booking under the same address does not compete.
    const pastId = await seedRequest(t, { requestNumber: "ALREQ-OLD0000" });
    const pastEvent = await seedEvent(t, { sourceEventRequestId: pastId });
    await t.run((ctx) => ctx.db.patch(pastEvent, { startAt: Date.now() - 90 * DAY, endAt: Date.now() - 90 * DAY }));

    expect(await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ fromEmail: "Maya@Client.test" }))).toBe(
      "matched",
    );
    const message = await t.run((ctx) => ctx.db.query("emailMessages").first());
    const thread = await t.run((ctx) => ctx.db.get(message!.threadId!));
    expect(message?.matchedBy).toBe("sender");
    expect(thread?.requestId).toBe(requestId);
  });

  it("offers the bookings instead when the sender has several live ones", async () => {
    const t = makeTest();
    await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await liveRequest(t, "ALREQ-CCCCCCC", "Winter Formal");
    expect(await t.mutation(internal.emailInbound.recordInboundEmail, inbound())).toBe("unmatched");

    const { as } = await opsViewer(t);
    const [row] = await as.query(api.emailInbox.listUnmatched, { now: Date.now() });
    expect(row!.suggestions.map((suggestion) => suggestion.reference).sort()).toEqual([
      "ALREQ-AAAAAAA",
      "ALREQ-CCCCCCC",
    ]);
    expect(row!.suggestions[0]).toMatchObject({ label: expect.any(String), detail: "2026-12-01", live: true });
  });

  it("leaves mail unmatched when the sender has more bookings than one look reads", async () => {
    const t = makeTest();
    await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await liveRequest(t, "ALREQ-CCCCCCC", "Winter Formal");
    // Nineteen newer, declined requests: one look reads Winter Formal but not Spring Gala.
    for (let index = 0; index < 19; index += 1) {
      const requestId = await seedRequest(t, { requestNumber: `ALREQ-D${String(index).padStart(6, "0")}` });
      await t.run((ctx) => ctx.db.patch(requestId, { status: "declined" }));
    }
    expect(await t.mutation(internal.emailInbound.recordInboundEmail, inbound())).toBe("unmatched");
  });

  it("never files mail from our own addresses by sender", async () => {
    const t = makeTest();
    const requestId = await liveRequest(t, "ALREQ-AAAAAAA", "Staff Party");
    await t.run((ctx) => ctx.db.patch(requestId, { email: "alex@arbor.st" }));
    expect(
      await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ fromEmail: "alex@arbor.st" })),
    ).toBe("unmatched");
  });

  it("counts a quote made without a request as a booking, so two make it staff's call", async () => {
    const t = makeTest();
    await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await seedInvoice(t, { invoiceNumber: "ALINV-STANDAL" });
    expect(await t.mutation(internal.emailInbound.recordInboundEmail, inbound())).toBe("unmatched");

    const { as } = await opsViewer(t);
    const [row] = await as.query(api.emailInbox.listUnmatched, { now: Date.now() });
    expect(row!.suggestions.map((suggestion) => suggestion.reference).sort()).toEqual([
      "ALINV-STANDAL",
      "ALREQ-AAAAAAA",
    ]);
  });

  it("lets staff confirm a sender match, without making the email new again", async () => {
    const t = makeTest();
    await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { as } = await opsViewer(t);
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    expect(message.matchedBy).toBe("sender");
    await as.mutation(api.emailInbox.markRead, { threadId: message.threadId! });

    const crew = await createUser(t, { email: "crew@arbor.st" });
    await expect(
      asUser(t, crew).mutation(api.emailInbox.confirmBooking, {
        messageId: message._id,
        fromThreadId: message.threadId!,
      }),
    ).rejects.toThrow();
    await expect(
      as.mutation(api.emailInbox.confirmBooking, { messageId: message._id, fromThreadId: null }),
    ).rejects.toThrow(/moved since you opened it/);
    expect((await t.run((ctx) => ctx.db.get(message._id)))?.matchedBy).toBe("sender");

    await as.mutation(api.emailInbox.confirmBooking, { messageId: message._id, fromThreadId: message.threadId! });
    expect(await t.run((ctx) => ctx.db.get(message._id))).toMatchObject({
      matchedBy: "manual",
      threadId: message.threadId,
    });
    const row = (await as.query(api.emailInbox.listThreads, {})).threads.find(
      (thread) => thread.threadId === message.threadId,
    );
    expect(row?.unread).toBe(false);
  });

  it("names the events that keep a file copied from an email that moves", async () => {
    const t = makeTest();
    await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    await seedRequest(t, { requestNumber: "ALREQ-CCCCCCC", email: "someone@else.test" });
    const { as } = await opsViewer(t);
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    const copyOnto = (eventId: Id<"events">, index: number, active: boolean) =>
      t.run((ctx) =>
        ctx.db.insert("eventArtifacts", {
          eventId,
          artifactType: "document",
          title: `file-${index}.pdf`,
          sourceEmailAttachment: { messageId: message._id, index },
          version: 1,
          active,
          createdAt: 0,
          updatedAt: 0,
        }),
      );
    const event = (await t.run((ctx) => ctx.db.query("events").first()))!;
    // Its first file there was replaced; two others are still in use.
    await copyOnto(event._id, 0, false);
    await copyOnto(event._id, 1, true);
    await copyOnto(event._id, 2, true);
    await copyOnto(await seedEvent(t, {}), 0, false);

    const moved = await as.mutation(api.emailInbox.fileEmail, {
      messageId: message._id,
      reference: "ALREQ-CCCCCCC",
      fromThreadId: message.threadId!,
    });
    expect(moved.filesStillOn).toEqual([event.title]);
    expect(
      await as.mutation(api.emailInbox.unfileEmail, { messageId: message._id, fromThreadId: moved.threadId }),
    ).toEqual({ filesStillOn: [event.title] });
    // The copies themselves are staff's to remove.
    expect(await t.run((ctx) => ctx.db.query("eventArtifacts").collect())).toHaveLength(4);
  });

  it("moves an email that landed on the wrong booking, or back to Unmatched", async () => {
    const t = makeTest();
    const springId = await liveRequest(t, "ALREQ-AAAAAAA", "Spring Gala");
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    await seedRequest(t, { requestNumber: "ALREQ-CCCCCCC", email: "someone@else.test" });
    const { as } = await opsViewer(t);
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    const springThread = message.threadId!;

    const { threadId } = await as.mutation(api.emailInbox.fileEmail, {
      messageId: message._id,
      reference: "ALREQ-CCCCCCC",
      fromThreadId: springThread,
    });
    expect(threadId).not.toBe(springThread);
    expect(await t.run((ctx) => ctx.db.get(springThread))).toMatchObject({ requestId: springId, messageCount: 0 });
    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ messageCount: 1 });
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: message._id, reference: "ALREQ-CCCCCCC", fromThreadId: threadId }),
    ).rejects.toThrow(/already on that booking/);

    // A change request stays where its quote is.
    await t.run((ctx) => ctx.db.patch(message._id, { changeRequestedAt: Date.now() }));
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: message._id, reference: "ALREQ-AAAAAAA", fromThreadId: threadId }),
    ).rejects.toThrow(/change request/);
    await t.run((ctx) => ctx.db.patch(message._id, { changeRequestedAt: undefined }));

    await as.mutation(api.emailInbox.unfileEmail, { messageId: message._id, fromThreadId: threadId });
    expect(await t.run((ctx) => ctx.db.get(threadId))).toMatchObject({ messageCount: 0 });
    expect((await as.query(api.emailInbox.listUnmatched, { now: Date.now() })).map((row) => row._id)).toEqual([message._id]);
  });
});
