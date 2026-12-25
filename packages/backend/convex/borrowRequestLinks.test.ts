// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { BORROW_AGREEMENT_TERM_KEYS, BORROW_AGREEMENT_VERSION } from "@arbor/format";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
  type Test,
  type TestOrg,
  type TestUser,
} from "./test/setup.helpers";

const HOUR = 3_600_000;

async function staff(t: Test, arbor: TestOrg, vertical: "Operations" | "Crew"): Promise<TestUser> {
  const user = await createUser(t);
  await addMembership(t, user._id, arbor.organizationId, "member");
  await setActiveOrg(t, user._id, arbor.organizationId);
  await setVerticals(t, user._id, [vertical]);
  return user;
}

async function seedType(t: Test): Promise<Id<"inventoryTypes">> {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("inventoryTypes", {
      name: "Powered Speaker",
      category: "sound",
      model: "K12",
      rentalPriceUsd: 75,
      manualUrls: [],
      capabilities: [],
      createdAt: now,
      updatedAt: now,
    }),
  );
}

function submission(token: string, typeId: Id<"inventoryTypes">) {
  const startAt = Date.now() + 24 * HOUR;
  return {
    token,
    name: " Riley Borrower ",
    email: "Riley@Example.com",
    request: {
      purpose: "Dorm showcase",
      usedOffCampus: false,
      startAt,
      endAt: startAt + 8 * HOUR,
      lines: [{ lineKind: "type" as const, typeId, quantity: 2 }],
      agreement: {
        version: BORROW_AGREEMENT_VERSION,
        acceptedTermKeys: [...BORROW_AGREEMENT_TERM_KEYS],
        signedName: "Riley Borrower",
      },
    },
  };
}

async function openLink(t: Test) {
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const ops = await staff(t, arbor, "Operations");
  const { token } = await asUser(t, ops).mutation(api.borrowRequestLinks.create, { label: "Riley" });
  return { arbor, ops, token };
}

test("only the Operations team creates, lists and revokes links", async () => {
  const t = makeTest();
  const { arbor, ops, token } = await openLink(t);
  const [link] = await asUser(t, ops).query(api.borrowRequestLinks.list, {});
  expect(link).toMatchObject({ token, status: "open", label: "Riley" });

  const crew = asUser(t, await staff(t, arbor, "Crew"));
  for (const caller of [t, crew]) {
    await expect(caller.mutation(api.borrowRequestLinks.create, {})).rejects.toThrow();
    await expect(caller.query(api.borrowRequestLinks.list, {})).rejects.toThrow();
    await expect(caller.mutation(api.borrowRequestLinks.revoke, { id: link!._id })).rejects.toThrow();
  }
});

test("a signed-out borrower submits once, then the link only shows their request", async () => {
  const t = makeTest();
  const { ops, token } = await openLink(t);
  const typeId = await seedType(t);

  const { requestNumber } = await t.mutation(api.borrowRequestLinks.submit, submission(token, typeId));

  const request = await t.run(async (ctx) => ctx.db.query("equipmentBorrowRequests").first());
  expect(request).toMatchObject({
    requestNumber,
    status: "submitted",
    requesterName: "Riley Borrower",
    requesterEmail: "riley@example.com",
    borrowLinkCreatedByName: ops.name,
  });
  expect(request?.requesterUserId).toBeUndefined();
  expect(request?.agreement?.signedEmail).toBe("riley@example.com");

  await expect(t.mutation(api.borrowRequestLinks.submit, submission(token, typeId))).rejects.toThrow(
    /already used/,
  );
  const requests = await t.run(async (ctx) => ctx.db.query("equipmentBorrowRequests").take(5));
  expect(requests).toHaveLength(1);

  // The whole projection: no email, signature, staff names or ids.
  expect(await t.query(api.borrowRequestLinks.getByToken, { token })).toEqual({
    status: "used",
    request: {
      requestNumber,
      status: "submitted",
      purpose: "Dorm showcase",
      startAt: request!.startAt,
      endAt: request!.endAt,
      lines: [{ label: "Powered Speaker", quantity: 2 }],
    },
  });
});

test("a failed submission leaves the link open", async () => {
  const t = makeTest();
  const { token } = await openLink(t);
  const valid = submission(token, await seedType(t));

  await expect(
    t.mutation(api.borrowRequestLinks.submit, { ...valid, email: "not-an-email" }),
  ).rejects.toThrow(/valid email/);
  await expect(
    t.mutation(api.borrowRequestLinks.submit, {
      ...valid,
      request: { ...valid.request, agreement: { ...valid.request.agreement, acceptedTermKeys: [] } },
    }),
  ).rejects.toThrow(/Tick every box/);

  expect(await t.query(api.borrowRequestLinks.getByToken, { token })).toEqual({
    status: "open",
    request: null,
  });
});

test("revoked and expired links can't be used", async () => {
  const t = makeTest();
  const typeId = await seedType(t);
  const { ops, token: revoked } = await openLink(t);
  const [link] = await asUser(t, ops).query(api.borrowRequestLinks.list, {});
  await asUser(t, ops).mutation(api.borrowRequestLinks.revoke, { id: link!._id });

  const { token: expired } = await asUser(t, ops).mutation(api.borrowRequestLinks.create, {});
  const [second] = await asUser(t, ops).query(api.borrowRequestLinks.list, {});
  await t.mutation(internal.borrowRequestLinks.expire, { id: second!._id });

  // Past its expiry, but the scheduled job hasn't run yet.
  const { token: overdue } = await asUser(t, ops).mutation(api.borrowRequestLinks.create, {});
  const [third] = await asUser(t, ops).query(api.borrowRequestLinks.list, {});
  await t.run(async (ctx) => ctx.db.patch(third!._id, { expiresAt: Date.now() - 1 }));

  for (const token of [revoked, expired, overdue]) {
    await expect(t.mutation(api.borrowRequestLinks.submit, submission(token, typeId))).rejects.toThrow(
      /no longer works/,
    );
  }
  await expect(
    t.mutation(api.borrowRequestLinks.submit, submission("NOT-A-TOKEN", typeId)),
  ).rejects.toThrow(/isn't valid/);
});

test("gear search needs an open link and never returns prices", async () => {
  const t = makeTest();
  const { token } = await openLink(t);
  const typeId = await seedType(t);
  const search = { kind: "type" as const, search: "speaker" };

  expect(await t.query(api.borrowRequestLinks.searchGear, { token, ...search })).toEqual([
    { id: typeId, label: "Powered Speaker · K12", description: "sound" },
  ]);
  expect(await t.query(api.borrowRequestLinks.searchGear, { token: "WRONG", ...search })).toEqual([]);
  expect(
    await t.query(api.borrowRequestLinks.getGear, { token: "WRONG", kind: "type", id: typeId }),
  ).toBeNull();

  await t.mutation(api.borrowRequestLinks.submit, submission(token, typeId));
  expect(await t.query(api.borrowRequestLinks.searchGear, { token, ...search })).toEqual([]);
});

test("deactivated packages can't be found or requested", async () => {
  const t = makeTest();
  const { token } = await openLink(t);
  const typeId = await seedType(t);
  const now = Date.now();
  const [activeId, retiredId] = await t.run(async (ctx) => {
    const row = { packagePriceCents: 5000, createdAt: now, updatedAt: now };
    return [
      await ctx.db.insert("inventoryPackages", { ...row, name: "DJ Package", active: true }),
      await ctx.db.insert("inventoryPackages", { ...row, name: "Old DJ Package", active: false }),
    ];
  });

  expect(
    await t.query(api.borrowRequestLinks.searchGear, { token, kind: "package", search: "dj" }),
  ).toEqual([{ id: activeId, label: "DJ Package" }]);

  const valid = submission(token, typeId);
  const withPackage = (packageId: Id<"inventoryPackages">) => ({
    ...valid,
    request: { ...valid.request, lines: [{ lineKind: "package" as const, packageId, quantity: 1 }] },
  });
  await expect(
    t.mutation(api.borrowRequestLinks.submit, withPackage(retiredId!)),
  ).rejects.toThrow(/isn't available anymore/);
  await t.mutation(api.borrowRequestLinks.submit, withPackage(activeId!));
});

test("the decision email points a link borrower back to their link", async () => {
  const t = makeTest();
  const { arbor, token } = await openLink(t);
  await t.mutation(api.borrowRequestLinks.submit, submission(token, await seedType(t)));

  const admin = await createUser(t, { role: "admin" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin");
  await setActiveOrg(t, admin._id, arbor.organizationId);
  const request = await t.run(async (ctx) => ctx.db.query("equipmentBorrowRequests").first());
  await asUser(t, admin).mutation(api.equipmentBorrowRequests.approve, { id: request!._id });

  const emails = await t.run(async (ctx) => ctx.db.query("emailNotifications").take(10));
  const decided = emails.find((email) => email.template === "equipment_borrow_request_decided");
  expect(decided?.to).toBe("riley@example.com");
  expect(decided?.payload).toMatchObject({
    approved: true,
    viaLink: true,
    requestsUrl: expect.stringContaining(`/borrow/${token}`),
  });
});
