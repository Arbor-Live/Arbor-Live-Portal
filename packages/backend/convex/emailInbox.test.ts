// @vitest-environment edge-runtime
import { describe, expect, it } from "vitest";
import { api, internal } from "./_generated/api";
import { countUnreadInboxThreads, INBOX_READ_BYTES } from "./emailInbox";
import { LATE_SCAN_BYTES, lateMarkFromMessages } from "./lib/emailInboxState";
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
      as.mutation(api.emailInbox.fileEmail, { messageId, reference: "ALREQ-NOPE123", fromThreadId: null }),
    ).rejects.toThrow(/No booking matches/);

    const { threadId } = await as.mutation(api.emailInbox.fileEmail, {
      messageId,
      reference: " alreq-aaaaaaa ",
      fromThreadId: null,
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

describe("emailInbox unread state", () => {
  /** A client email, then our answer from staff's own mail: the newest message is ours. */
  async function seedAnswered(t: Test) {
    const ids = await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ receivedAt: Date.UTC(2026, 10, 4, 18) }));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_ours",
        messageId: "ours@arbor.st",
        fromEmail: "alex@arbor.st",
        receivedAt: Date.UTC(2026, 10, 6, 18),
      }),
    );
    const thread = (await t.run((ctx) => ctx.db.query("emailThreads").first()))!;
    return { ...ids, threadId: thread._id };
  }

  it("keeps a conversation waiting on the client unread after Mark unread, until it's opened", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    const { user, as } = await opsViewer(t);
    await as.mutation(api.emailInbox.markRead, { threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);

    await as.mutation(api.emailInbox.markUnread, { threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);

    await as.mutation(api.emailInbox.markRead, { threadId });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);
  });

  it("doesn't count a late email from the quote's manager as new mail", async () => {
    const t = makeTest();
    const { invoiceId } = await seedAnswered(t);
    // The manager writes from a personal address, outside our domain.
    await t.run((ctx) => ctx.db.patch(invoiceId, { managerEmail: "alex.manager@gmail.com" }));
    const { user, as } = await opsViewer(t);
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_manager",
        messageId: "manager@gmail.com",
        fromEmail: "Alex.Manager@gmail.com",
        receivedAt: Date.UTC(2026, 10, 5, 18),
      }),
    );
    expect((await t.run((ctx) => ctx.db.query("emailThreads").first()))!.lateInboundAt).toBeUndefined();
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(0);
  });

  it("stops showing a conversation unread once its late email is moved off it", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    const { as } = await opsViewer(t);
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({ resendEmailId: "re_late", messageId: "late@client.test", receivedAt: Date.UTC(2026, 10, 5, 18) }),
    );
    const late = (await t.run((ctx) => ctx.db.query("emailMessages").collect())).find(
      (message) => message.resendEmailId === "re_late",
    )!;
    const unreadOf = async (id: typeof threadId) =>
      (await as.query(api.emailInbox.listThreads, {})).threads.find((row) => row.threadId === id)?.unread;
    expect(await unreadOf(threadId)).toBe(true);
    // Filed on its sender (only mail filed for a booking moves off it).
    await t.run((ctx) => ctx.db.patch(late._id, { matchedBy: "sender" }));

    await as.mutation(api.emailInbox.fileEmail, { messageId: late._id, reference: "ALREQ-CCCCCCC", fromThreadId: late.threadId ?? null });
    expect((await t.run((ctx) => ctx.db.get(threadId)))!.lateInboundAt).toBeUndefined();
    expect(await unreadOf(threadId)).toBe(false);
  });

  it("keeps the late-mail mark on a thread longer than one read when another late email remains", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    // 200 newer client emails, stored in date order (none of them late), and read.
    const newest = Date.UTC(2026, 10, 7, 18) + 199 * 60_000;
    await t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadId))!;
      for (let index = 0; index < 200; index += 1) {
        await ctx.db.insert("emailMessages", {
          threadId,
          direction: "inbound",
          resendEmailId: `re_old_${index}`,
          references: [],
          fromEmail: "maya@client.test",
          to: ["alreq-aaaaaaa@arbor.st"],
          cc: [],
          subject: "Re: Your quote",
          bodyText: `Old ${index}`,
          attachments: [],
          receivedAt: Date.UTC(2026, 10, 7, 18) + index * 60_000,
        });
      }
      await ctx.db.patch(threadId, { messageCount: thread.messageCount + 200, lastMessageAt: newest });
    });
    const { as } = await opsViewer(t);
    await as.mutation(api.emailInbox.markRead, { threadId });
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Two late emails, dated before all of those, so past the newest 200: one stays, one moves away.
    for (const [index, day] of [1, 2].entries()) {
      await t.mutation(
        internal.emailInbound.recordInboundEmail,
        inbound({ resendEmailId: `re_late_${index}`, messageId: `late${index}@client.test`, receivedAt: Date.UTC(2026, 10, day, 18) }),
      );
    }
    const moved = (await t.run((ctx) => ctx.db.query("emailMessages").collect())).find(
      (message) => message.resendEmailId === "re_late_1",
    )!;
    await t.run((ctx) => ctx.db.patch(moved._id, { matchedBy: "sender" }));

    await as.mutation(api.emailInbox.fileEmail, { messageId: moved._id, reference: "ALREQ-CCCCCCC", fromThreadId: moved.threadId ?? null });
    expect((await t.run((ctx) => ctx.db.get(threadId)))!.lateInboundAt).toEqual(expect.any(Number));
    const row = (await as.query(api.emailInbox.listThreads, {})).threads.find((thread) => thread.threadId === threadId);
    expect(row?.unread).toBe(true);
  });

  it("shows an older email filed under our newer reply as new to staff who had read the thread", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    const { user, as } = await opsViewer(t);
    await as.mutation(api.emailInbox.markRead, { threadId });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_lost",
        messageId: "lost@client.test",
        to: ["hello@arbor.st"],
        fromEmail: "maya.personal@client.test",
        receivedAt: Date.UTC(2026, 10, 5, 18),
      }),
    );
    const lost = (await t.run((ctx) => ctx.db.query("emailMessages").collect())).find(
      (message) => message.resendEmailId === "re_lost",
    )!;
    expect(lost.threadId).toBeUndefined();

    await as.mutation(api.emailInbox.fileEmail, { messageId: lost._id, reference: "ALREQ-AAAAAAA", fromThreadId: lost.threadId ?? null });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(true);
    expect(await t.run((ctx) => countUnreadInboxThreads(ctx, user._id))).toBe(1);
  });

  it("doesn't mark a conversation read while another thread is still emptying into it", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const thread = (await t.run((ctx) => ctx.db.query("emailThreads").first()))!;
    const draining = await t.run((ctx) =>
      ctx.db.insert("emailThreads", {
        lastMessageAt: Date.now(),
        messageCount: 3,
        createdAt: Date.now(),
        mergingIntoId: thread._id,
      }),
    );
    const { as } = await opsViewer(t);
    expect((await as.query(api.emailThreads.getForRecord, { requestId: ids.requestId })).thread).toMatchObject({
      merging: true,
    });

    await as.mutation(api.emailInbox.markRead, { threadId: thread._id });
    expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([]);

    await t.run((ctx) => ctx.db.delete(draining));
    expect((await as.query(api.emailThreads.getForRecord, { requestId: ids.requestId })).thread).toMatchObject({
      merging: false,
    });
    await as.mutation(api.emailInbox.markRead, { threadId: thread._id });
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]!.unread).toBe(false);
  });

  it("puts Mark unread on the thread an emptying one is merging into", async () => {
    const t = makeTest();
    await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const thread = (await t.run((ctx) => ctx.db.query("emailThreads").first()))!;
    // The pane still names the half that is emptying; it is deleted once done.
    const draining = await t.run((ctx) =>
      ctx.db.insert("emailThreads", {
        lastMessageAt: Date.now(),
        messageCount: 3,
        createdAt: Date.now(),
        mergingIntoId: thread._id,
      }),
    );
    const { as } = await opsViewer(t);

    await as.mutation(api.emailInbox.markUnread, { threadId: draining });
    expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([
      expect.objectContaining({ threadId: thread._id, markedUnread: true }),
    ]);
  });

  it("stops working out the late-mail mark again once the mail it reads gets too big", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    // Newer client emails, each near the size limit: together past one transaction's reads.
    await t.run(async (ctx) => {
      for (let index = 0; index < 10; index += 1) {
        await ctx.db.insert("emailMessages", {
          threadId,
          direction: "inbound",
          resendEmailId: `re_long_${index}`,
          references: [],
          fromEmail: "maya@client.test",
          to: ["alreq-aaaaaaa@arbor.st"],
          cc: [],
          subject: "Re: Your quote",
          bodyText: `Long ${index}`,
          fullText: "x".repeat(900_000),
          attachments: [],
          receivedAt: Date.UTC(2026, 10, 7, 18) + index * 60_000,
        });
      }
      await ctx.db.patch(threadId, { lateInboundAt: Date.now() });
    });
    const thread = (await t.run((ctx) => ctx.db.get(threadId)))!;
    const tally = { bytes: 0 };

    const mark = await t.run((ctx) => lateMarkFromMessages(countingReads(ctx, tally), thread));
    expect(mark).toBe(thread.lateInboundAt);
    expect(tally.bytes).toBeLessThan(LATE_SCAN_BYTES + 1_000_000);
  });

  it("moves booked mail only in Arbor Live's context, where its booking page is read", async () => {
    const t = makeTest();
    await seedAnswered(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    const booked = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    expect(booked.threadId).toBeDefined();
    const admin = await createUser(t, { role: "admin", email: "admin@arbor.st" });
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const band = await createOrg(t, { type: "band" });
    await addMembership(t, admin._id, arbor.organizationId, "admin", true);
    await addMembership(t, admin._id, band.organizationId, "admin", true);
    await setActiveOrg(t, admin._id, band.organizationId);
    const as = asUser(t, admin);

    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: booked._id, reference: "ALREQ-CCCCCCC", fromThreadId: booked.threadId ?? null }),
    ).rejects.toThrow(/Arbor internal/);
    await expect(as.mutation(api.emailInbox.unfileEmail, { messageId: booked._id, fromThreadId: booked.threadId ?? null })).rejects.toThrow(
      /Arbor internal/,
    );
  });

  it("refuses Mark unread on a conversation that has gone, rather than marking nothing", async () => {
    const t = makeTest();
    const { threadId } = await seedAnswered(t);
    const { as } = await opsViewer(t);
    await t.run((ctx) => ctx.db.delete(threadId));

    await expect(as.mutation(api.emailInbox.markUnread, { threadId })).rejects.toThrow(/has moved/);
    expect(await t.run((ctx) => ctx.db.query("emailThreadReads").collect())).toEqual([]);
  });

  it("marks and merges conversations only in Arbor Live's context", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound());
    const thread = (await t.run((ctx) => ctx.db.query("emailThreads").first()))!;
    // A split half of the same booking that opening the thread would merge.
    const split = await t.run((ctx) =>
      ctx.db.insert("emailThreads", { eventId: ids.eventId, lastMessageAt: 0, messageCount: 0, createdAt: 0 }),
    );
    const admin = await createUser(t, { role: "admin", email: "admin@arbor.st" });
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const band = await createOrg(t, { type: "band" });
    await addMembership(t, admin._id, arbor.organizationId, "admin", true);
    await addMembership(t, admin._id, band.organizationId, "admin", true);
    await setActiveOrg(t, admin._id, band.organizationId);
    const as = asUser(t, admin);

    await expect(as.mutation(api.emailInbox.markRead, { threadId: split })).rejects.toThrow(/Arbor internal/);
    await expect(as.mutation(api.emailInbox.markUnread, { threadId: thread._id })).rejects.toThrow(/Arbor internal/);
    expect(await t.run((ctx) => ctx.db.get(split))).not.toBeNull();
  });

  it("refuses to file an email someone else filed since it was opened", async () => {
    const t = makeTest();
    await seedBooking(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["hello@arbor.st"] }));
    const lost = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    const { as } = await opsViewer(t);
    // Two people had it open in Unmatched.
    const { threadId } = await as.mutation(api.emailInbox.fileEmail, {
      messageId: lost._id,
      reference: "ALREQ-AAAAAAA",
      fromThreadId: null,
    });
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: lost._id, reference: "ALREQ-CCCCCCC", fromThreadId: null }),
    ).rejects.toThrow(/moved since you opened it/);
    await expect(as.mutation(api.emailInbox.unfileEmail, { messageId: lost._id, fromThreadId: null })).rejects.toThrow(
      /moved since you opened it/,
    );
    expect((await t.run((ctx) => ctx.db.get(lost._id)))!.threadId).toBe(threadId);
  });

  it.each([undefined, "alex at stanford"])(
    "knows the quote's manager by their account email when the quote's is %s",
    async (managerEmail) => {
    const t = makeTest();
    const manager = await createUser(t, { email: "alex@stanford.edu" });
    const ids = await seedBooking(t);
    await t.run((ctx) => ctx.db.patch(ids.invoiceId, { managerUserId: manager._id, managerEmail }));
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ receivedAt: Date.UTC(2026, 10, 4, 18) }));
    // The manager replies all from the address replies copy them on.
    await t.mutation(
      internal.emailInbound.recordInboundEmail,
      inbound({
        resendEmailId: "re_manager",
        messageId: "manager@stanford.edu",
        fromEmail: "Alex@Stanford.edu",
        receivedAt: Date.UTC(2026, 10, 5, 18),
      }),
    );
    const { as } = await opsViewer(t);
    expect((await as.query(api.emailInbox.listThreads, {})).threads[0]).toMatchObject({ needsReply: false });
    },
  );

  it("lists less of Unmatched rather than read past one query's limit", async () => {
    const t = makeTest();
    for (let index = 0; index < 10; index += 1) {
      await t.mutation(
        internal.emailInbound.recordInboundEmail,
        inbound({
          resendEmailId: `re_big_${index}`,
          messageId: `big${index}@client.test`,
          to: ["hello@arbor.st"],
          fromEmail: `sender${index}@client.test`,
          receivedAt: Date.UTC(2026, 10, 3, 18) + index,
        }),
      );
    }
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { fullText: "x".repeat(900_000) });
      }
    });
    const { as } = await opsViewer(t);
    const listed = await as.query(api.emailInbox.listUnmatched, { now: Date.now() });
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.length).toBeLessThanOrEqual(Math.ceil(INBOX_READ_BYTES / 900_000));
  });

  it("refuses a move made on a view of a conversation that has since merged away", async () => {
    const t = makeTest();
    await seedAnswered(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    await t.run((ctx) => ctx.db.patch(message._id, { matchedBy: "manual" }));
    // Opened on a thread that merged and was deleted; where the email went since is unknown.
    const gone = await t.run(async (ctx) => {
      const id = await ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0 });
      await ctx.db.delete(id);
      return id;
    });
    const { as } = await opsViewer(t);
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: message._id, reference: "ALREQ-CCCCCCC", fromThreadId: gone }),
    ).rejects.toThrow(/moved since you opened it/);
    await expect(as.mutation(api.emailInbox.unfileEmail, { messageId: message._id, fromThreadId: gone })).rejects.toThrow(
      /moved since you opened it/,
    );
  });

  it("keeps mail that named its booking on it, as the card offers moving only mail filed for it", async () => {
    const t = makeTest();
    await seedAnswered(t);
    await seedBooking(t, "ALREQ-CCCCCCC", "ALINV-DDDDDDD");
    const message = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    const { as } = await opsViewer(t);
    for (const matchedBy of ["address", "header", undefined] as const) {
      await t.run((ctx) => ctx.db.patch(message._id, { matchedBy }));
      await expect(
        as.mutation(api.emailInbox.fileEmail, {
          messageId: message._id,
          reference: "ALREQ-CCCCCCC",
          fromThreadId: message.threadId ?? null,
        }),
      ).rejects.toThrow(/sent to its booking/);
      await expect(
        as.mutation(api.emailInbox.unfileEmail, { messageId: message._id, fromThreadId: message.threadId ?? null }),
      ).rejects.toThrow(/sent to its booking/);
    }
    expect((await t.run((ctx) => ctx.db.get(message._id)))?.threadId).toBe(message.threadId);
  });

  it("counts text outside ASCII as the bytes it takes when budgeting a read", async () => {
    const t = makeTest();
    for (let index = 0; index < 10; index += 1) {
      await t.mutation(
        internal.emailInbound.recordInboundEmail,
        inbound({
          resendEmailId: `re_euro_${index}`,
          messageId: `euro${index}@client.test`,
          to: ["hello@arbor.st"],
          fromEmail: `sender${index}@client.test`,
          receivedAt: Date.UTC(2026, 10, 3, 18) + index,
        }),
      );
    }
    // 300k characters, 900 kB in UTF-8.
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { fullText: "€".repeat(300_000) });
      }
    });
    const { as } = await opsViewer(t);
    const listed = await as.query(api.emailInbox.listUnmatched, { now: Date.now() });
    expect(listed.length).toBeLessThanOrEqual(Math.ceil(INBOX_READ_BYTES / 900_000));
  });

  it("keeps Unmatched in Arbor Live's context, like the rest of the Inbox", async () => {
    const t = makeTest();
    const ids = await seedBooking(t);
    await t.mutation(internal.emailInbound.recordInboundEmail, inbound({ to: ["hello@arbor.st"] }));
    const lost = (await t.run((ctx) => ctx.db.query("emailMessages").first()))!;
    // A portal admin previewing an artist's organization.
    const admin = await createUser(t, { role: "admin", email: "admin@arbor.st" });
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const band = await createOrg(t, { type: "band" });
    await addMembership(t, admin._id, arbor.organizationId, "admin", true);
    await addMembership(t, admin._id, band.organizationId, "admin", true);
    await setActiveOrg(t, admin._id, band.organizationId);
    const as = asUser(t, admin);

    await expect(as.query(api.emailInbox.listUnmatched, { now: Date.now() })).rejects.toThrow(/Arbor internal/);
    await expect(as.mutation(api.emailInbox.dismissUnmatched, { messageId: lost._id })).rejects.toThrow(
      /Arbor internal/,
    );
    await expect(
      as.mutation(api.emailInbox.fileEmail, { messageId: lost._id, reference: "ALREQ-AAAAAAA", fromThreadId: lost.threadId ?? null }),
    ).rejects.toThrow(/Arbor internal/);
    expect(ids.requestId).toBeTruthy();
  });
});
