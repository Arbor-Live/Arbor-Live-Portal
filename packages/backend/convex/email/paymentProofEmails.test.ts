// @vitest-environment edge-runtime
import { expect, it } from "vitest";
import { seedEvent, seedInvoice } from "../test/bookingSeeds.helpers";
import {
  addMembership,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
} from "../test/setup.helpers";
import { schedulePaymentProofSubmittedEmails } from "./paymentProofEmails";

async function staffUser(
  t: ReturnType<typeof makeTest>,
  arbor: { organizationId: string },
  email: string,
) {
  const user = await createUser(t, { email });
  await addMembership(t, user._id, arbor.organizationId, "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  await setVerticals(t, user._id, ["Operations"]);
  return user;
}

it("sends staff the internal invoice link and the client the public one", async () => {
  const t = makeTest();
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const manager = await staffUser(t, arbor, "alex@arbor.test");
  const follower = await staffUser(t, arbor, "sam@arbor.test");
  const client = await createUser(t, { email: "maya@client.test" });
  const invoiceId = await seedInvoice(t, {
    invoiceNumber: "ALINV-PROOF01",
    managerUserId: manager._id,
    clientEmail: "maya@client.test",
  });
  await t.run(async (ctx) => {
    await ctx.db.patch(invoiceId, { managerEmail: manager.email });
    await ctx.db.insert("bookingFollows", {
      kind: "invoice",
      invoiceId,
      userId: follower._id,
      createdAt: Date.now(),
    });
  });
  await seedEvent(t, { invoiceId });

  await t.run(async (ctx) => {
    await schedulePaymentProofSubmittedEmails(ctx, {
      invoice: (await ctx.db.get(invoiceId))!,
      event: null,
      paymentMethod: "assu_epay",
      paymentReference: "ref-1",
      financeContactEmail: "finance@client.test",
      publicQuoteToken: "tok123",
      portal: "quote",
    });
  });

  const rows = await t.run(async (ctx) => ctx.db.query("emailNotifications").collect());
  const payloadFor = (to: string) =>
    rows.find((row) => row.to === to)?.payload as { portalUrl: string; ctaLabel?: string };
  const internalUrl = expect.stringMatching(
    new RegExp(`/dashboard/ops-center/invoices/${invoiceId}$`),
  );

  expect(rows.map((row) => row.to).sort()).toEqual([
    "alex@arbor.test",
    "finance@client.test",
    "maya@client.test",
    "sam@arbor.test",
  ]);
  expect(payloadFor("alex@arbor.test")).toMatchObject({
    portalUrl: internalUrl,
    ctaLabel: "Open invoice",
  });
  expect(payloadFor("sam@arbor.test")).toMatchObject({
    portalUrl: internalUrl,
    ctaLabel: "Open invoice",
  });
  for (const to of ["maya@client.test", "finance@client.test"]) {
    expect(payloadFor(to).portalUrl).toMatch(/\/event\/tok123$/);
    expect(payloadFor(to).ctaLabel).toBeUndefined();
  }

  const bell = async (userId: string) =>
    (
      await t.run(async (ctx) =>
        ctx.db
          .query("notifications")
          .withIndex("by_userId_and_dedupeKey", (q) => q.eq("userId", userId))
          .collect(),
      )
    )[0];
  expect((await bell(manager._id))?.path).toBe(`/dashboard/ops-center/invoices/${invoiceId}`);
  expect((await bell(follower._id))?.path).toBe(`/dashboard/ops-center/invoices/${invoiceId}`);
  expect((await bell(client._id))?.path).toBe("/event/tok123");
});
