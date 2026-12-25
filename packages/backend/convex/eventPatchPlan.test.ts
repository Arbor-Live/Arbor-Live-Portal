// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api } from "./_generated/api";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  type Test,
} from "./test/setup.helpers";

async function staff(t: Test, role: "admin" | "member") {
  const user = await createUser(t, { role });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, user._id, arbor.organizationId, role === "admin" ? "org_admin" : "member", true);
  await setActiveOrg(t, user._id, arbor.organizationId);
  return asUser(t, user);
}

const seedEvent = (t: Test) =>
  t.run(async (ctx) => {
    const now = Date.now();
    return await ctx.db.insert("events", {
      title: "Night",
      status: "ready",
      visibility: "internal",
      startAt: now,
      endAt: now + 3_600_000,
      timezone: "America/Los_Angeles",
      spansMultipleDays: false,
      setupOnly: false,
      strikeOnly: false,
      requiresShowWindow: true,
      eventType: "Crewed Event",
      teamsInterested: [],
      createdAt: now,
      updatedAt: now,
    });
  });

test("a save made from an old plan is handed the newer one instead of overwriting it", async () => {
  const t = makeTest();
  const admin = await staff(t, "admin");
  const eventId = await seedEvent(t);
  const first = { secondSnake: false, edits: { rows: [{ key: "kick#0", name: "Kick In" }] } };
  const second = { secondSnake: true };

  // Nobody has saved: "no plan" and the default plan are the same thing.
  expect(
    await admin.mutation(api.eventPatchPlan.set, { eventId, plan: first, expected: { secondSnake: false } }),
  ).toEqual({ saved: true });
  expect(await admin.mutation(api.eventPatchPlan.set, { eventId, plan: second, expected: null })).toEqual({
    saved: false,
    current: first,
  });
  expect(await admin.query(api.eventPatchPlan.get, { eventId })).toEqual(first);
  expect(await admin.mutation(api.eventPatchPlan.set, { eventId, plan: second, expected: first })).toEqual({
    saved: true,
  });
});

test("only someone who can edit the event can change its patch", async () => {
  const t = makeTest();
  const member = await staff(t, "member");
  const eventId = await seedEvent(t);
  expect(await member.query(api.eventPatchPlan.get, { eventId })).toBeNull();
  await expect(
    member.mutation(api.eventPatchPlan.set, { eventId, plan: { secondSnake: true }, expected: null }),
  ).rejects.toThrow(/permission to edit/);
});
