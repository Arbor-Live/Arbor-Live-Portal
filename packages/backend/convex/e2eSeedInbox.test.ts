// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import { seedRequest } from "./test/bookingSeeds.helpers";
import { makeTest } from "./test/setup.helpers";

beforeEach(() => {
  vi.stubEnv("E2E_HELPERS", "true");
  vi.stubEnv("SITE_URL", "http://localhost:3000");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("e2eHelpers.seedEmailInbox reset", () => {
  it("leaves a real booking that a seeded email was moved onto", async () => {
    const t = makeTest();
    await t.mutation(api.e2eHelpers.seedEmailInbox, {});
    const requestId = await seedRequest(t, { requestNumber: "ALREQ-REAL000" });
    const threadId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("emailThreads", {
        requestId,
        lastMessageAt: Date.now(),
        messageCount: 1,
        createdAt: Date.now(),
      });
      // Staff moved the sender-matched fixture onto the real booking.
      const moved = (await ctx.db.query("emailMessages").collect()).find((row) => row.matchedBy === "sender")!;
      await ctx.db.patch(moved._id, { threadId: id });
      return id;
    });

    await t.mutation(api.e2eHelpers.seedEmailInbox, { reset: true });

    expect(await t.run((ctx) => ctx.db.get(requestId))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.get(threadId))).not.toBeNull();
  });
});
