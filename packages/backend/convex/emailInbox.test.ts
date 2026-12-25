// @vitest-environment edge-runtime
import { describe, expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import { countUnreadInboxThreads } from "./emailInbox";
import { seedEvent, seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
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

async function opsViewer(t: Test, email = "ops@arbor.st") {
  const user = await createUser(t, { email });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  await setVerticals(t, user._id, ["Operations"]);
  return { user, as: asUser(t, user) };
}

function inbound(overrides: Record<string, unknown> = {}) {
  return {
    resendEmailId: "re_1",
    messageId: "m1@client.test",
    references: [],
    fromEmail: "maya@client.test",
    fromName: "Maya Rivera",
    to: ["alreq-aaaaaaa@arbor.st"],
    cc: [],
    receivedFor: [],
    subject: "Re: Your quote",
    text: "Can we add a second mic?",
    attachments: [],
    receivedAt: Date.UTC(2026, 10, 3, 18),
    ...overrides,
  };
}

async function seedBooking(t: Test, requestNumber = "ALREQ-AAAAAAA", invoiceNumber = "ALINV-BBBBBBB") {
  const requestId = await seedRequest(t, { requestNumber });
  const invoiceId = await seedInvoice(t, { invoiceNumber, sourceEventRequestId: requestId });
  await t.run(async (ctx) => ctx.db.patch(requestId, { linkedInvoiceId: invoiceId }));
  const eventId = await seedEvent(t, { invoiceId, sourceEventRequestId: requestId });
  return { requestId, invoiceId, eventId };
}

describe("emailInbox.listThreads", () => {
  it("lists conversations newest first, flagging the ones waiting on staff", async () => {
    const t = makeTest();
    await seedBooking(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    // Staff answered this one from their own mail: not waiting on anyone at Arbor.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_2",
        messageId: "m2@client.test",
        fromEmail: "alex@arbor.st",
        fromName: "Alex",
        to: ["alreq-ccccccc@arbor.st"],
        receivedAt: Date.UTC(2026, 10, 4, 18),
      }),
    );
    const { as } = await opsViewer(t);

    const { threads, truncated } = await as.query(api.emailInbox.listThreads, {});
    expect(truncated).toBe(false);
    expect(threads.map((row) => [row.reference, row.needsReply, row.unread])).toEqual([
      ["ALREQ-CCCCCCC", false, false],
      ["ALREQ-AAAAAAA", true, true],
    ]);
    expect(threads[1]).toMatchObject({
      clientName: "Maya Rivera",
      managerName: "Alex Manager",
      href: expect.stringMatching(/^\/dashboard\/ops-center\/requests\//),
      lastMessage: { direction: "inbound", snippet: "Can we add a second mic?", fromName: "Maya Rivera" },
    });
  });

  it("clears unread once opened and brings it back when the client writes again", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { user, as } = await opsViewer(t);
    const [row] = (await as.query(api.emailInbox.listThreads, {})).threads;
    expect(row!.unread).toBe(true);

    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);

    // Opening again with nothing new writes nothing.
    const before = await t.run((ctx) => ctx.db.query("emailThreadReads").collect());
    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    const after = await t.run((ctx) => ctx.db.query("emailThreadReads").collect());
    expect(after).toEqual(before);

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_2", messageId: "m2@client.test", receivedAt: Date.now() + 60_000 }),
    );
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);

    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    await as.mutation(api.emailInbox.markUnread, { threadId: row!.threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
  });

  it("calls a booking Mine when the viewer manages, is assigned to, or follows it", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { user, as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(false);

    await as.mutation(api.bookingFollows.follow, { target: { kind: "event", eventId: ids.eventId } });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(true);

    await as.mutation(api.bookingFollows.unfollow, { target: { kind: "event", eventId: ids.eventId } });
    await t.run((ctx) => ctx.db.patch(ids.requestId, { assigneeUserId: user._id }));
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(true);
  });

  it("shows mail fetched late as unread, even when it was sent before the last open", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { as } = await opsViewer(t);
    const [row] = (await as.query(api.emailInbox.listThreads, {})).threads;
    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    const openedAt = Date.now() - 1_000;
    await t.run(async (ctx) => {
      const read = await ctx.db.query("emailThreadReads").first();
      await ctx.db.patch(read!._id, { readAt: openedAt });
    });

    // Sent before that open, stored after it (a fetch that had to be retried).
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_2", messageId: "m2@client.test", receivedAt: openedAt - 1_000 }),
    );
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);

    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
  });

  it("shows an older email stored late as unread, though a newer one was already there", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ receivedAt: Date.UTC(2026, 10, 5, 18) }));
    const { user, as } = await opsViewer(t);
    const [row] = (await as.query(api.emailInbox.listThreads, {})).threads;
    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    await new Promise((resolve) => setTimeout(resolve, 5));

    // Sent before the email already on the thread, stored after the last open.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_2", messageId: "m2@client.test", receivedAt: Date.UTC(2026, 10, 4, 18) }),
    );
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);

    await as.mutation(api.emailInbox.markRead, { threadId: row!.threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);
  });

  it("shows a late client email as unread to someone who never opened the thread, after our reply", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ receivedAt: Date.UTC(2026, 10, 4, 18) }));
    // Staff answered from their own mail: the newest message is ours.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_2",
        messageId: "m2@client.test",
        fromEmail: "alex@arbor.st",
        receivedAt: Date.UTC(2026, 10, 6, 18),
      }),
    );
    const { user, as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_3", messageId: "m3@client.test", receivedAt: Date.UTC(2026, 10, 5, 18) }),
    );
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);
  });

  it("counts a late client email after our outbound reply, in the list and the badge", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ receivedAt: Date.UTC(2026, 10, 4, 18) }));
    // Our reply, sent from the portal: the newest message is outbound.
    await t.run(async (ctx) => {
      const thread = await ctx.db.query("emailThreads").first();
      await ctx.db.insert("emailMessages", {
        threadId: thread!._id,
        direction: "outbound",
        resendEmailId: "re_out",
        references: [],
        fromEmail: "bookings@arbor.st",
        to: ["maya@client.test"],
        cc: [],
        subject: "Re: Your quote",
        bodyText: "Yes, we can add one.",
        attachments: [],
        receivedAt: Date.UTC(2026, 10, 6, 18),
      });
      await ctx.db.patch(thread!._id, { lastMessageAt: Date.UTC(2026, 10, 6, 18), messageCount: 2 });
    });
    const { user, as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);

    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_3", messageId: "m3@client.test", receivedAt: Date.UTC(2026, 10, 5, 18) }),
    );
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);

    await as.mutation(api.emailInbox.markRead, { threadId: (await as.query(api.emailInbox.listThreads, {})).threads[0]!.threadId });
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);
  });

  it("calls a booking Mine for whoever follows or runs any of its days", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    const otherDay = await seedEvent(t, { invoiceId: ids.invoiceId, sourceEventRequestId: ids.requestId });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { user, as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(false);

    await as.mutation(api.bookingFollows.follow, { target: { kind: "event", eventId: otherDay } });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(true);

    await as.mutation(api.bookingFollows.unfollow, { target: { kind: "event", eventId: otherDay } });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(false);
    await t.run((ctx) => ctx.db.patch(otherDay, { eventManagerUserId: user._id }));
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.mine).toBe(true);
  });

  it("is only for Operations and admins", async () => {
    const t = makeTest();
    const user = await createUser(t, { email: "crew@arbor.st" });
    const arbor = await createOrg(t, { type: "arbor_internal" });
    await addMembership(t, user._id, arbor.organizationId, "member", true);
    await setActiveOrg(t, user._id, arbor.organizationId);
    await setVerticals(t, user._id, ["Crew"]);
    await expect(asUser(t, user).query(api.emailInbox.listThreads, {})).rejects.toThrow(/Operations/);
  });
});

describe("emailInbox unmatched mail", () => {
  async function seedUnmatched(t: Test) {
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_lost",
        messageId: "lost@client.test",
        fromEmail: "lena@client.test",
        fromName: "Lena",
        to: ["hello@arbor.st"],
        subject: "Sound for our showcase?",
      }),
    );
    return (await t.run((ctx) => ctx.db.query("emailMessages").first()))!._id;
  }

  it("lists mail that named no booking, and files it by request number", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    const messageId = await seedUnmatched(t);
    const { as } = await opsViewer(t);

    expect((await as.query(api.emailInbox.listUnmatched, { now: Date.now() })).map((row) => row.subject)).toEqual([
      "Sound for our showcase?",
    ]);
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId, reference: "ALREQ-NOPE123" }),
    ).rejects.toThrow(/No booking matches/);

    const { threadId } = await as.mutation(api.emailInbox.fileEmail, {
      messageId,
      reference: " alreq-aaaaaaa ",
    });
    expect(await as.query(api.emailInbox.listUnmatched, { now: Date.now() })).toEqual([]);
    const thread = await t.run((ctx) => ctx.db.get(threadId));
    expect(thread).toMatchObject({ requestId: ids.requestId, messageCount: 1 });
    const view = await as.query(api.emailThreads.getForRecord, { eventId: ids.eventId });
    expect(view.messages).toMatchObject([{ fromEmail: "lena@client.test", matchedBy: "manual" }]);
  });

  it("sets junk aside without deleting it", async () => {
    const t = makeTest();
    const messageId = await seedUnmatched(t);
    const { as } = await opsViewer(t);
    await as.mutation(api.emailInbox.dismissUnmatched, { messageId });
    expect(await as.query(api.emailInbox.listUnmatched, { now: Date.now() })).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(messageId))).toMatchObject({ dismissedAt: expect.any(Number) });
  });
});

describe("emailInbox deleted bookings", () => {
  it("drops a conversation whose booking no longer exists", async () => {
    const t = makeTest();
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA" });
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const { user, as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads).toHaveLength(1);

    await t.run((ctx) => ctx.db.delete(requestId));
    expect((await as.query(api.emailInbox.listThreads, {})).threads).toEqual([]);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);
  });
});
