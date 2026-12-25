// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { scheduleBookingRequestReceivedEmail } from "./email/bookingRequestEmails";
import { HEADER_READ_BYTES, readThreadEnd } from "./emailOutbound";
import { moveThread } from "./lib/emailThreadMerge";
import { seedInvoice, seedRequest } from "./test/bookingSeeds.helpers";
import { countingReads } from "./test/countingReads.helpers";
import { createUser, makeTest, type Test } from "./test/setup.helpers";

/** The component's view of each email, keyed by component id, for `resendClient.get`. */
const componentEmails = vi.hoisted(
  () => new Map<string, { status: string; resendId?: string; errorMessage?: string }>(),
);

vi.mock("@convex-dev/resend", () => ({
  Resend: class {
    async get(_ctx: unknown, emailId: string) {
      return componentEmails.get(emailId) ?? null;
    }
  },
}));

/** Renders React Email (and a PDF for quotes); a loaded CI runner needs more than the 5s default. */
const SEND_TEST_TIMEOUT_MS = 15_000;

const SENT_AT = Date.UTC(2026, 10, 3, 18);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function seedThread(t: Test, staff: { assignee?: string; manager?: string } = {}) {
  const requestId = await seedRequest(t, {
    requestNumber: "ALREQ-AAAAAAA",
    assigneeUserId: staff.assignee,
  });
  const invoiceId = await seedInvoice(t, {
    invoiceNumber: "ALINV-BBBBBBB",
    sourceEventRequestId: requestId,
    managerUserId: staff.manager,
  });
  await t.run(async (ctx) => ctx.db.patch(requestId, { linkedInvoiceId: invoiceId }));
  const threadId = await t.run(async (ctx) =>
    ctx.db.insert("emailThreads", {
      requestId,
      invoiceId,
      lastMessageAt: SENT_AT,
      messageCount: 0,
      createdAt: SENT_AT,
    }),
  );
  return { requestId, invoiceId, threadId };
}

function outbound(threadId: Id<"emailThreads">, overrides = {}) {
  return {
    threadId,
    resendEmailId: "re_out_1",
    fromEmail: "bookings@arbor.st",
    fromName: "Alex Manager at Arbor Live",
    to: ["maya@client.test"],
    cc: ["alex@arbor.test"],
    subject: "Arbor Live booking: Winter Gala (ALREQ-AAAAAAA)",
    bodyText: "Your quote is ready.",
    attachments: [{ filename: "ALINV-BBBBBBB.pdf" }],
    references: [],
    sentAt: SENT_AT,
    ...overrides,
  };
}

let notificationSeq = 0;

/** Queue a booking notification and report it sent with `message`, as `sendQueuedEmail` does. */
async function markSent(t: Test, message: ReturnType<typeof outbound>) {
  notificationSeq += 1;
  const notificationId = await t.run(async (ctx) =>
    ctx.db.insert("emailNotifications", {
      template: "quote_updated",
      status: "queued",
      to: "maya@client.test",
      subject: message.subject,
      booking: { threadId: message.threadId, from: '"Arbor Live" <bookings@arbor.st>' },
      idempotencyKey: `quote_updated:${notificationSeq}`,
      payload: {},
      createdAt: SENT_AT,
    }),
  );
  const outcome = await t.mutation(internal.emailOutbound.markBookingEmailSent, {
    notificationId,
    resendId: "component-email-1",
    message,
  });
  return { notificationId, outcome };
}

async function insertMessage(t: Test, threadId: Id<"emailThreads">, n: number, messageId?: string) {
  await t.run(async (ctx) =>
    ctx.db.insert("emailMessages", {
      threadId,
      direction: n % 2 === 0 ? "outbound" : "inbound",
      resendEmailId: `re_${n}`,
      messageId,
      references: [],
      fromEmail: "maya@client.test",
      to: ["alreq-aaaaaaa@arbor.st"],
      cc: [],
      subject: "Re: Winter Gala",
      bodyText: "Hi",
      attachments: [],
      receivedAt: SENT_AT + n * 60_000,
    }),
  );
}

describe("getThreadHeaders", () => {
  it("lists inbound and outbound message ids in order, skipping messages with no id yet", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await markSent(t, outbound(threadId, { messageId: "out1@resend.dev" }));
    await t.mutation(internal.emailInbound.recordInboundEmail, {
      resendEmailId: "re_in_1",
      messageId: "reply1@client.test",
      inReplyTo: "out1@resend.dev",
      references: ["out1@resend.dev"],
      fromEmail: "maya@client.test",
      to: ["alreq-aaaaaaa@arbor.st"],
      cc: [],
      receivedFor: ["alreq-aaaaaaa@arbor.st"],
      subject: "Re: Arbor Live booking: Winter Gala (ALREQ-AAAAAAA)",
      text: "Thanks!",
      attachments: [],
      receivedAt: SENT_AT + 60_000,
    });
    await markSent(t, outbound(threadId, { resendEmailId: "re_out_2", sentAt: SENT_AT + 120_000 }));

    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual({
      inReplyTo: "reply1@client.test",
      references: ["out1@resend.dev", "reply1@client.test"],
    });
  });

  it("keeps the thread's first id plus the last 9 on a long thread", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await insertMessage(t, threadId, 0);
    for (let n = 1; n <= 20; n += 1) await insertMessage(t, threadId, n, `m${n}@x.test`);

    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual({
      inReplyTo: "m20@x.test",
      references: [
        "m1@x.test",
        "m12@x.test",
        "m13@x.test",
        "m14@x.test",
        "m15@x.test",
        "m16@x.test",
        "m17@x.test",
        "m18@x.test",
        "m19@x.test",
        "m20@x.test",
      ],
    });
  });

  it("reads the thread the email is on now, after a merge moved it there", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await insertMessage(t, threadId, 1, "m1@x.test");
    // The send loaded its email on a thread that has since merged away and been deleted.
    const { retired, notificationId } = await t.run(async (ctx) => {
      const retired = await ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0 });
      const notificationId = await ctx.db.insert("emailNotifications", {
        template: "booking_reply",
        status: "queued",
        to: "maya@client.test",
        subject: "Re: Winter Gala",
        booking: { threadId, from: '"Arbor Live" <bookings@arbor.st>' },
        idempotencyKey: "booking_reply:moved",
        payload: {},
        createdAt: SENT_AT,
      });
      await ctx.db.delete(retired);
      return { retired, notificationId };
    });

    expect(
      await t.query(internal.emailOutbound.getThreadHeaders, { threadId: retired, notificationId }),
    ).toEqual({ inReplyTo: "m1@x.test", references: ["m1@x.test"] });
  });

  it("reads the thread a mid-merge thread is emptying into, where its earlier mail went", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await insertMessage(t, threadId, 1, "m1@x.test");
    const { emptying, notificationId } = await t.run(async (ctx) => {
      const emptying = await ctx.db.insert("emailThreads", {
        lastMessageAt: 0,
        messageCount: 0,
        createdAt: 0,
        mergingIntoId: threadId,
      });
      // Its email hasn't moved yet: the next batch takes it.
      const notificationId = await ctx.db.insert("emailNotifications", {
        template: "booking_reply",
        status: "queued",
        to: "maya@client.test",
        subject: "Re: Winter Gala",
        booking: { threadId: emptying, from: '"Arbor Live" <bookings@arbor.st>' },
        idempotencyKey: "booking_reply:mid-merge",
        payload: {},
        createdAt: SENT_AT,
      });
      return { emptying, notificationId };
    });

    expect(
      await t.query(internal.emailOutbound.getThreadHeaders, { threadId: emptying, notificationId }),
    ).toEqual({ inReplyTo: "m1@x.test", references: ["m1@x.test"] });
  });

  it("keeps a reply on its thread until the merge has moved every email ahead of it", async () => {
    const t = makeTest();
    const { threadId: intoId } = await seedThread(t);
    const fromId = await t.run(async (ctx) =>
      ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 101, createdAt: 0 }),
    );
    // More emails than one batch moves: the newest is still on the source after it.
    for (let n = 1; n <= 101; n += 1) await insertMessage(t, fromId, n, `m${n}@x.test`);
    const notificationId = await t.run(async (ctx) =>
      ctx.db.insert("emailNotifications", {
        template: "booking_reply",
        status: "queued",
        to: "maya@client.test",
        subject: "Re: Winter Gala",
        booking: { threadId: fromId, from: '"Arbor Live" <bookings@arbor.st>' },
        idempotencyKey: "booking_reply:batched",
        payload: {},
        createdAt: SENT_AT,
      }),
    );

    await t.run(async (ctx) => {
      const [from, into] = await Promise.all([ctx.db.get(fromId), ctx.db.get(intoId)]);
      expect(await moveThread(ctx, from!, into!)).toBe("continuing");
    });

    const notification = await t.run((ctx) => ctx.db.get(notificationId));
    expect(notification?.booking?.threadId).toBe(fromId);
    const headers = await t.query(internal.emailOutbound.getThreadHeaders, { threadId: fromId, notificationId });
    expect(headers.inReplyTo).toBe("m101@x.test");
  });

  it("reads threads still emptying into the reply's own, and those along a chain", async () => {
    const t = makeTest();
    const { threadId: end } = await seedThread(t);
    const emptyingInto = (mergingIntoId: Id<"emailThreads">) =>
      t.run((ctx) =>
        ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 1, createdAt: 0, mergingIntoId }),
      );
    const middle = await emptyingInto(end);
    const start = await emptyingInto(middle);
    const unrelated = await t.run((ctx) =>
      ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 1, createdAt: 0 }),
    );
    await insertMessage(t, end, 1, "m1@x.test");
    await insertMessage(t, middle, 2, "m2@x.test");
    await insertMessage(t, start, 3, "m3@x.test");
    await insertMessage(t, unrelated, 4, "m4@x.test");

    const whole = { inReplyTo: "m3@x.test", references: ["m1@x.test", "m2@x.test", "m3@x.test"] };
    for (const threadId of [end, middle, start]) {
      expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual(whole);
    }
  });

  it("stops reading long emails for headers at its size limit, newest first", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    for (let n = 1; n <= 30; n += 1) await insertMessage(t, threadId, n, `m${n}@x.test`);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { fullText: "x".repeat(900_000) });
      }
    });
    const headers = await t.query(internal.emailOutbound.getThreadHeaders, { threadId });
    expect(headers.inReplyTo).toBe("m30@x.test");
    expect(headers.references[0]).toBe("m1@x.test");
    // The root, then the newest four (3 MB of 900 kB emails).
    expect(headers.references).toHaveLength(5);
  });

  it("stops at the same size limit looking for the first id among long emails", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    for (let n = 1; n <= 20; n += 1) await insertMessage(t, threadId, n, n % 10 === 0 ? `m${n}@x.test` : undefined);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { fullText: "x".repeat(900_000) });
      }
    });
    // Reaching m10 from the oldest end would load 9 MB, so neither end reads it.
    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual({
      inReplyTo: "m20@x.test",
      references: ["m20@x.test"],
    });
  });

  it("replies to the newest email when only the newest end of a long thread reaches an id", async () => {
    const t = makeTest();
    const { threadId: into } = await seedThread(t);
    for (let n = 1; n <= 6; n += 1) await insertMessage(t, into, n, n === 6 ? "m6@x.test" : undefined);
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { fullText: "x".repeat(900_000) });
      }
    });
    const source = await t.run((ctx) =>
      ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 1, createdAt: 0, mergingIntoId: into }),
    );
    await insertMessage(t, source, 7, "m7@x.test");
    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId: into })).toEqual({
      inReplyTo: "m7@x.test",
      references: ["m6@x.test", "m7@x.test"],
    });
  });

  it("stays under Convex's read limit with long emails at both ends of eight threads", async () => {
    const t = makeTest();
    const { threadId: into } = await seedThread(t);
    const threads = [into];
    for (let n = 0; n < 7; n += 1) {
      threads.push(
        await t.run((ctx) =>
          ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 4, createdAt: 0, mergingIntoId: into }),
        ),
      );
    }
    // From each end: 350 kB with no id, then 800 kB.
    for (const [index, threadId] of threads.entries()) {
      for (let n = 1; n <= 4; n += 1) await insertMessage(t, threadId, index * 4 + n);
    }
    await t.run(async (ctx) => {
      for (const threadId of threads) {
        const rows = await ctx.db
          .query("emailMessages")
          .withIndex("by_threadId_and_receivedAt", (q) => q.eq("threadId", threadId))
          .collect();
        for (const [index, row] of rows.entries()) {
          await ctx.db.patch(row._id, { fullText: "x".repeat(index === 0 || index === 3 ? 350_000 : 800_000) });
        }
      }
    });
    const tally = { bytes: 0 };
    await t.run(async (ctx) => {
      const budget = { left: HEADER_READ_BYTES, share: HEADER_READ_BYTES / threads.length };
      const counted = countingReads(ctx, tally);
      for (const order of ["desc", "asc"] as const) {
        for (const threadId of threads) await readThreadEnd(counted, threadId, order, budget);
      }
    });
    expect(tally.bytes).toBeLessThan(12_000_000);
  });

  it("keeps emails received at the same instant in the order they were stored", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    for (let n = 1; n <= 3; n += 1) {
      vi.advanceTimersByTime(1);
      await insertMessage(t, threadId, n, `m${n}@x.test`);
    }
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("emailMessages").collect()) {
        await ctx.db.patch(row._id, { receivedAt: SENT_AT });
      }
    });
    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual({
      inReplyTo: "m3@x.test",
      references: ["m1@x.test", "m2@x.test", "m3@x.test"],
    });
  });

  it("keeps the newest id when another thread of the merge has many newer emails without one", async () => {
    const t = makeTest();
    const { threadId: into } = await seedThread(t);
    for (let n = 1; n <= 3; n += 1) await insertMessage(t, into, n, `m${n}@x.test`);
    const source = await t.run((ctx) =>
      ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 30, createdAt: 0, mergingIntoId: into }),
    );
    for (let n = 4; n <= 33; n += 1) await insertMessage(t, source, n);
    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId: into })).toEqual({
      inReplyTo: "m3@x.test",
      references: ["m1@x.test", "m2@x.test", "m3@x.test"],
    });
  });

  it("finds the newest email on any of seven threads emptying into one", async () => {
    const t = makeTest();
    const { threadId: into } = await seedThread(t);
    await insertMessage(t, into, 1, "m1@x.test");
    const sources: Id<"emailThreads">[] = [];
    for (let n = 2; n <= 8; n += 1) {
      const source = await t.run((ctx) =>
        ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 1, createdAt: 0, mergingIntoId: into }),
      );
      await insertMessage(t, source, n, `m${n}@x.test`);
      sources.push(source);
    }
    for (const threadId of [into, sources[0]!, sources[6]!]) {
      const headers = await t.query(internal.emailOutbound.getThreadHeaders, { threadId });
      expect(headers.inReplyTo).toBe("m8@x.test");
      expect(headers.references).toHaveLength(8);
    }
  });

  it("is empty for a thread with no messages", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    expect(await t.query(internal.emailOutbound.getThreadHeaders, { threadId })).toEqual({
      inReplyTo: undefined,
      references: [],
    });
  });
});

describe("markBookingEmailSent", () => {
  it("marks the notification sent and records the outbound row in one call, notifying nobody", async () => {
    const t = makeTest();
    const manager = await createUser(t, { name: "Alex Manager", email: "alex@arbor.test" });
    const { threadId } = await seedThread(t, { assignee: manager._id, manager: manager._id });

    const { notificationId, outcome } = await markSent(
      t,
      outbound(threadId, { messageId: "out1@resend.dev" }),
    );

    expect(outcome).toBe("recorded");
    expect(await t.run(async (ctx) => ctx.db.get(notificationId))).toMatchObject({
      status: "sent",
      resendId: "component-email-1",
    });
    const messages = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      threadId,
      direction: "outbound",
      resendEmailId: "re_out_1",
      messageId: "out1@resend.dev",
      fromEmail: "bookings@arbor.st",
      fromName: "Alex Manager at Arbor Live",
      to: ["maya@client.test"],
      cc: ["alex@arbor.test"],
      subject: "Arbor Live booking: Winter Gala (ALREQ-AAAAAAA)",
      bodyText: "Your quote is ready.",
      attachments: [{ filename: "ALINV-BBBBBBB.pdf" }],
      receivedAt: SENT_AT,
    });
    const thread = await t.run(async (ctx) => ctx.db.get(threadId));
    expect(thread).toMatchObject({ messageCount: 1, lastMessageAt: SENT_AT });
    expect(await t.run(async (ctx) => ctx.db.query("notifications").collect())).toHaveLength(0);
  });

  it("is idempotent by Resend email id", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await markSent(t, outbound(threadId, { messageId: "a@b.test" }));
    expect((await markSent(t, outbound(threadId, { messageId: "a@b.test" }))).outcome).toBe(
      "duplicate",
    );
    const thread = await t.run(async (ctx) => ctx.db.get(threadId));
    expect(thread!.messageCount).toBe(1);
  });

  it("reports a deleted thread as thread_missing and still marks the email sent", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    const message = outbound(threadId, { messageId: "a@b.test" });
    await t.run(async (ctx) => ctx.db.delete(threadId));

    const { notificationId, outcome } = await markSent(t, message);

    expect(outcome).toBe("thread_missing");
    expect((await t.run(async (ctx) => ctx.db.get(notificationId)))!.status).toBe("sent");
    expect(await t.run(async (ctx) => ctx.db.query("emailMessages").collect())).toHaveLength(0);
  });

  it("records the email on the thread its booking merged into while it was sending", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    const merged = await t.run(async (ctx) =>
      ctx.db.insert("emailThreads", { lastMessageAt: 0, messageCount: 0, createdAt: 0 }),
    );
    // The send captured `threadId`; the merge then moved the notification and deleted the thread.
    const notificationId = await t.run(async (ctx) =>
      ctx.db.insert("emailNotifications", {
        template: "quote_updated",
        status: "queued",
        to: "maya@client.test",
        subject: "Your quote",
        booking: { threadId: merged, from: '"Arbor Live" <bookings@arbor.st>' },
        idempotencyKey: "quote_updated:merged",
        payload: {},
        createdAt: SENT_AT,
      }),
    );
    await t.run(async (ctx) => ctx.db.delete(threadId));

    const outcome = await t.mutation(internal.emailOutbound.markBookingEmailSent, {
      notificationId,
      resendId: "component-email-merged",
      message: outbound(threadId, { messageId: "merged@b.test" }),
    });

    expect(outcome).toBe("recorded");
    const [message] = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());
    expect(message!.threadId).toBe(merged);
    expect((await t.run(async (ctx) => ctx.db.get(merged)))!.messageCount).toBe(1);
  });

  it("caps the stored body at 20,000 characters", async () => {
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await markSent(t, outbound(threadId, { messageId: "a@b.test", bodyText: "x".repeat(25_000) }));
    const [message] = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());
    expect(message!.bodyText).toHaveLength(20_000);
  });
});

async function scheduledCaptures(t: Test) {
  return await t.run(async (ctx) => {
    const rows = await ctx.db.system.query("_scheduled_functions").collect();
    return rows
      .filter((row) => row.name.endsWith("captureMessageId"))
      .map((row) => ({
        args: row.args[0] as {
          messageRowId: Id<"emailMessages">;
          attempt: number;
          componentEmailId?: string;
        },
        scheduledTime: row.scheduledTime,
      }));
  });
}

describe("captureMessageId", () => {
  async function recordPending(t: Test, overrides = {}) {
    const { threadId } = await seedThread(t);
    await markSent(t, outbound(threadId, overrides));
    const [message] = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());
    return message!._id;
  }

  it("schedules the first lookup 10 seconds after a send with no message id", async () => {
    const t = makeTest();
    await recordPending(t);
    const [capture] = await scheduledCaptures(t);
    expect(capture!.args.attempt).toBe(0);
    expect(capture!.scheduledTime - Date.now()).toBe(10_000);
  });

  it("stores the message id without angle brackets", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchMock = vi.fn(async () =>
      Response.json({ id: "re_out_1", message_id: "<abc123@email.resend.com>" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const t = makeTest();
    const messageRowId = await recordPending(t);

    await t.action(internal.emailOutbound.captureMessageId, { messageRowId, attempt: 0 });

    expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails/re_out_1", {
      headers: { Authorization: "Bearer re_test" },
    });
    const message = await t.run(async (ctx) => ctx.db.get(messageRowId));
    expect(message!.messageId).toBe("abc123@email.resend.com");
  });

  it("retries on the backoff while message_id is missing, then gives up", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "re_out_1", message_id: null })));
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = makeTest();
    const messageRowId = await recordPending(t);

    for (let attempt = 0; attempt <= 4; attempt += 1) {
      await t.action(internal.emailOutbound.captureMessageId, { messageRowId, attempt });
    }

    const captures = await scheduledCaptures(t);
    expect(captures.map((c) => c.args.attempt)).toEqual([0, 1, 2, 3, 4]);
    expect(captures.slice(1).map((c) => c.scheduledTime - Date.now())).toEqual([
      60_000,
      5 * 60_000,
      10 * 60_000,
      15 * 60_000,
    ]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const message = await t.run(async (ctx) => ctx.db.get(messageRowId));
    expect(message!.messageId).toBeUndefined();
  });

  it("retries when Resend answers with a server error", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const t = makeTest();
    const messageRowId = await recordPending(t);

    await t.action(internal.emailOutbound.captureMessageId, { messageRowId, attempt: 0 });

    expect((await scheduledCaptures(t)).map((c) => c.args.attempt)).toEqual([0, 1]);
  });

  it("does not call Resend when the id is already stored", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const t = makeTest();
    const { threadId } = await seedThread(t);
    await markSent(t, outbound(threadId, { messageId: "a@b.test" }));
    const [message] = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());

    await t.action(internal.emailOutbound.captureMessageId, { messageRowId: message!._id, attempt: 0 });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  describe("for a component send", () => {
    afterEach(() => {
      componentEmails.clear();
    });

    it("waits for the component to send, then resolves Resend's id and the message id", async () => {
      vi.stubEnv("RESEND_API_KEY", "re_test");
      const fetchMock = vi.fn(async () =>
        Response.json({ id: "re_live_9", message_id: "<live9@email.resend.com>" }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const t = makeTest();
      const messageRowId = await recordPending(t, {
        resendEmailId: "component-email-9",
        componentEmailId: "component-email-9",
      });
      const [first] = await scheduledCaptures(t);
      expect(first!.args).toEqual({ messageRowId, attempt: 0, componentEmailId: "component-email-9" });

      componentEmails.set("component-email-9", { status: "queued" });
      await t.action(internal.emailOutbound.captureMessageId, first!.args);
      expect(fetchMock).not.toHaveBeenCalled();
      expect((await scheduledCaptures(t)).map((c) => c.args.attempt)).toEqual([0, 1]);

      componentEmails.set("component-email-9", { status: "sent", resendId: "re_live_9" });
      await t.action(internal.emailOutbound.captureMessageId, {
        messageRowId,
        attempt: 1,
        componentEmailId: "component-email-9",
      });

      expect(fetchMock).toHaveBeenCalledWith("https://api.resend.com/emails/re_live_9", {
        headers: { Authorization: "Bearer re_test" },
      });
      const message = await t.run(async (ctx) => ctx.db.get(messageRowId));
      expect(message).toMatchObject({
        resendEmailId: "re_live_9",
        messageId: "live9@email.resend.com",
      });
    });

    it("keeps Resend's id and retries when message_id is still missing", async () => {
      vi.stubEnv("RESEND_API_KEY", "re_test");
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id: "re_live_9", message_id: null })));
      const t = makeTest();
      const messageRowId = await recordPending(t, {
        resendEmailId: "component-email-9",
        componentEmailId: "component-email-9",
      });
      componentEmails.set("component-email-9", { status: "sent", resendId: "re_live_9" });

      await t.action(internal.emailOutbound.captureMessageId, {
        messageRowId,
        attempt: 0,
        componentEmailId: "component-email-9",
      });

      const message = await t.run(async (ctx) => ctx.db.get(messageRowId));
      expect(message!.resendEmailId).toBe("re_live_9");
      expect(message!.messageId).toBeUndefined();
      expect((await scheduledCaptures(t)).map((c) => c.args.attempt)).toEqual([0, 1]);
    });

    it("stops loudly when the component failed the email", async () => {
      vi.stubEnv("RESEND_API_KEY", "re_test");
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const t = makeTest();
      const messageRowId = await recordPending(t, {
        resendEmailId: "component-email-9",
        componentEmailId: "component-email-9",
      });
      componentEmails.set("component-email-9", { status: "failed", errorMessage: "422 invalid" });

      await t.action(internal.emailOutbound.captureMessageId, {
        messageRowId,
        attempt: 0,
        componentEmailId: "component-email-9",
      });

      expect(errorSpy).toHaveBeenCalledWith(
        "Booking email component-email-9 has no Message-ID: failed in the Resend component: 422 invalid",
      );
      expect((await scheduledCaptures(t)).map((c) => c.args.attempt)).toEqual([0]);
    });
  });
});

describe("sendQueuedEmail with the e2e mock", () => {
  it("sends a booking email from the booking sender and records it with a mock message id", async () => {
    vi.stubEnv("E2E_EMAIL_MOCK", "true");
    vi.stubEnv("E2E_HELPERS", "true");
    vi.stubEnv("SITE_URL", "http://localhost:3000");
    const t = makeTest();
    const assignee = await createUser(t, { name: "Rory Assignee", email: "rory@arbor.test" });
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-AAAAAAA", assigneeUserId: assignee._id });
    await t.run(async (ctx) =>
      ctx.db.patch(requestId, { eventName: "Winter Gala", publicToken: "tok" }),
    );
    const notificationId = await t.run(async (ctx) => {
      await scheduleBookingRequestReceivedEmail(ctx, (await ctx.db.get(requestId))!);
      const rows = await ctx.db.query("emailNotifications").collect();
      return rows.find((row) => row.template === "booking_request_received")!._id;
    });

    await t.action(internal.email.send.sendQueuedEmail, { notificationId });

    const notification = await t.run(async (ctx) => ctx.db.get(notificationId));
    expect(notification).toMatchObject({ status: "sent", resendId: `e2e-mock:${notificationId}` });
    const [message] = await t.run(async (ctx) => ctx.db.query("emailMessages").collect());
    expect(message).toMatchObject({
      direction: "outbound",
      threadId: notification!.booking!.threadId,
      resendEmailId: `e2e-mock:${notificationId}`,
      messageId: `e2e-mock-${notificationId}@arbor.st`,
      fromEmail: "bookings@arbor.st",
      fromName: "Arbor Live",
      to: ["maya@client.test"],
      cc: ["arborlive@stanford.edu"],
      subject: "Arbor Live booking: Winter Gala (ALREQ-AAAAAAA)",
      attachments: [],
    });
    expect(message!.bodyText.startsWith("REQUEST RECEIVED\n\nHi Maya,")).toBe(true);
    expect(await scheduledCaptures(t)).toHaveLength(0);
  }, SEND_TEST_TIMEOUT_MS);

  it("leaves a non-booking email unrecorded", async () => {
    vi.stubEnv("E2E_EMAIL_MOCK", "true");
    vi.stubEnv("E2E_HELPERS", "true");
    vi.stubEnv("SITE_URL", "http://localhost:3000");
    const t = makeTest();
    const notificationId = await t.run(async (ctx) =>
      ctx.db.insert("emailNotifications", {
        template: "password_reset",
        status: "queued",
        to: "someone@arbor.test",
        subject: "Reset your Arbor Live password",
        idempotencyKey: "reset-1",
        payload: { recipientName: "Sam", resetUrl: "http://localhost:3000/reset" },
        createdAt: Date.now(),
      }),
    );

    await t.action(internal.email.send.sendQueuedEmail, { notificationId });

    expect(await t.run(async (ctx) => ctx.db.query("emailMessages").collect())).toHaveLength(0);
    expect((await t.run(async (ctx) => ctx.db.get(notificationId)))!.status).toBe("sent");
  });
});

