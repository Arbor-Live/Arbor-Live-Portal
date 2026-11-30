// @vitest-environment edge-runtime
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { bandOnboardingProgress } from "./lib/bandOnboardingSteps";
import { onboardingUrl } from "./email/constants";
import {
  stampBandMembersIfPresent,
  stampBandRatesPayeeIfComplete,
} from "./lib/bandOnboardingStamps";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
  setVerticals,
} from "./test/setup.helpers";

async function onboardingRow(t: ReturnType<typeof makeTest>, organizationId: string) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );
}

async function bandWithOnboarding() {
  const t = makeTest();
  const band = await createOrg(t, { type: "band" });
  const now = Date.now();
  await t.run(async (ctx) => {
    await ctx.db.insert("organizationOnboarding", {
      organizationId: band.organizationId,
      status: "in_progress",
      createdAt: now,
      updatedAt: now,
    });
  });
  const admin = await createUser(t);
  await addMembership(t, admin._id, band.organizationId, "org_admin", true);
  return { t, band, admin };
}

const COMPLETE_PAYEE = {
  performerHourlyRateUsd: 150,
  designatedPayeeName: "Band Payee",
  designatedPayeeEmail: "payee@band.test",
  designatedPayeeMailingAddress: "1 Main St\nStanford, CA",
  designatedPayeePayoutMethod: "pickup" as const,
};

describe("Rates & payee saved outside the wizard", () => {
  test("payout settings with a complete payee record the step", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    await setActiveOrg(t, admin._id, band.organizationId);

    await asUser(t, admin).mutation(api.users.updateActiveBandProfile, COMPLETE_PAYEE);

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.ratesPayeeCompletedAt).toBeTypeOf("number");
  });

  test("an incomplete payee leaves the step open", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    await setActiveOrg(t, admin._id, band.organizationId);

    await asUser(t, admin).mutation(api.users.updateActiveBandProfile, {
      designatedPayeeName: "Band Payee",
      designatedPayeeEmail: "payee@band.test",
    });

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.ratesPayeeCompletedAt).toBeUndefined();
  });
});

async function setProfilePayee(
  t: ReturnType<typeof makeTest>,
  organizationId: string,
  updatedAt: number,
) {
  await t.run(async (ctx) => {
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique();
    if (!profile) throw new Error("setup: band profile missing");
    await ctx.db.patch(profile._id, { ...COMPLETE_PAYEE, updatedAt });
  });
}

describe("Rates & payee saved before onboarding was recorded", () => {
  const savedLastMonth = Date.UTC(2026, 9, 30);

  test("creating the onboarding row records a payee saved earlier", async () => {
    const t = makeTest();
    const band = await createOrg(t, { type: "band" });
    await setProfilePayee(t, band.organizationId, savedLastMonth);
    const admin = await createUser(t);
    await addMembership(t, admin._id, band.organizationId, "org_admin", true);
    await setActiveOrg(t, admin._id, band.organizationId);

    await asUser(t, admin).mutation(api.onboarding.saveBandOnboardingStep, {
      identityCompleted: true,
    });

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.ratesPayeeCompletedAt).toBe(savedLastMonth);
  });

  test("staff re-saving an existing band keeps the payee's own date", async () => {
    const t = makeTest();
    const band = await createOrg(t, { type: "band" });
    await setProfilePayee(t, band.organizationId, savedLastMonth);
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const staff = await createUser(t, { role: "admin" });
    await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
    await setActiveOrg(t, staff._id, arbor.organizationId);

    await asUser(t, staff).mutation(api.users.createOrganizationAdmin, {
      name: band.name,
      organizationType: "band",
    });

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.ratesPayeeCompletedAt).toBe(savedLastMonth);
  });

  test("a backfill dates the step to the payee save, not to the backfill", async () => {
    const { t, band } = await bandWithOnboarding();
    await setProfilePayee(t, band.organizationId, savedLastMonth);

    await t.run((ctx) => stampBandRatesPayeeIfComplete(ctx, band.organizationId));

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.ratesPayeeCompletedAt).toBe(savedLastMonth);
  });

  test("a payee saved outside the wizard doesn't read as the band starting it", async () => {
    const { t, band } = await bandWithOnboarding();
    await setProfilePayee(t, band.organizationId, savedLastMonth);

    await t.run((ctx) => stampBandRatesPayeeIfComplete(ctx, band.organizationId));

    const row = await onboardingRow(t, band.organizationId);
    expect(bandOnboardingProgress(row)).toEqual({ lastProgressAt: null, stoppedAtLabel: null });
  });
});

describe("Members a band already has", () => {
  test("an invite sent from the Team page records the step", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    await setActiveOrg(t, admin._id, band.organizationId);

    await asUser(t, admin).mutation(api.users.inviteMemberToActiveOrganization, {
      email: "drummer@band.test",
      role: "org_member",
    });

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.membersCompletedAt).toBeTypeOf("number");
  });

  test("a second member joining records the step at their join time", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    const drummer = await createUser(t);
    await addMembership(t, drummer._id, band.organizationId, "org_member", true);
    const joinedAt = Date.UTC(2026, 10, 19);
    await t.run(async (ctx) => {
      for (const [userId, createdAt] of [
        [admin._id, Date.UTC(2026, 10, 3)],
        [drummer._id, joinedAt],
      ] as const) {
        const membership = await ctx.db
          .query("userOrganizationMemberships")
          .withIndex("by_userId_and_organizationId", (q) =>
            q.eq("userId", userId).eq("organizationId", band.organizationId),
          )
          .unique();
        await ctx.db.patch(membership!._id, { createdAt });
      }
    });

    await t.run((ctx) => stampBandMembersIfPresent(ctx, band.organizationId));

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.membersCompletedAt).toBe(joinedAt);
  });

  test("an invite already pending from the Team page counts, and re-sending records it", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    await setActiveOrg(t, admin._id, band.organizationId);
    await asUser(t, admin).mutation(api.users.inviteMemberToActiveOrganization, {
      email: "drummer@band.test",
      role: "org_member",
    });
    const clearMembers = () =>
      t.run(async (ctx) => {
        const row = await ctx.db
          .query("organizationOnboarding")
          .withIndex("by_organizationId", (q) => q.eq("organizationId", band.organizationId))
          .unique();
        await ctx.db.patch(row!._id, { membersCompletedAt: undefined });
      });

    await clearMembers();
    await t.run((ctx) => stampBandMembersIfPresent(ctx, band.organizationId));
    expect((await onboardingRow(t, band.organizationId))?.membersCompletedAt).toBeTypeOf("number");

    await clearMembers();
    await asUser(t, admin).mutation(api.users.inviteMemberToActiveOrganization, {
      email: "drummer@band.test",
      role: "org_member",
    });
    expect((await onboardingRow(t, band.organizationId))?.membersCompletedAt).toBeTypeOf("number");
  });

  test("a new band's own pending admin invite doesn't count as members", async () => {
    const t = makeTest();
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const staff = await createUser(t);
    await addMembership(t, staff._id, arbor.organizationId, "member", true);
    await setActiveOrg(t, staff._id, arbor.organizationId);
    await setVerticals(t, staff._id, ["Operations"]);
    const now = Date.now();
    const eventId = await t.run((ctx) =>
      ctx.db.insert("events", {
        title: "Show",
        status: "tentative",
        visibility: "internal",
        startAt: now,
        endAt: now + 3_600_000,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: false,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const { organizationId } = await asUser(t, staff).mutation(
      api.eventBands.inviteBandFromEvent,
      { eventId, email: "newband@band.test", artistName: "New Band", role: "headliner" },
    );

    await t.run((ctx) => stampBandMembersIfPresent(ctx, organizationId));

    expect((await onboardingRow(t, organizationId))?.membersCompletedAt).toBeUndefined();
  });

  test("a member added by staff from the Users dashboard records the step", async () => {
    const { t, band } = await bandWithOnboarding();
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const staff = await createUser(t, { role: "admin" });
    await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
    await setActiveOrg(t, staff._id, arbor.organizationId);
    const drummer = await createUser(t);

    await asUser(t, staff).mutation(api.users.addUserOrganizationMembershipAdmin, {
      userId: drummer._id,
      organizationId: band.organizationId,
      role: "org_member",
    });

    expect((await onboardingRow(t, band.organizationId))?.membersCompletedAt).toBeTypeOf("number");
  });

  test("staff re-sending a new band's admin invite leaves the step open", async () => {
    const t = makeTest();
    const arbor = await createOrg(t, { type: "arbor_internal" });
    const staff = await createUser(t, { role: "admin" });
    await addMembership(t, staff._id, arbor.organizationId, "org_admin", true);
    await setActiveOrg(t, staff._id, arbor.organizationId);
    const now = Date.now();
    const eventId = await t.run((ctx) =>
      ctx.db.insert("events", {
        title: "Show",
        status: "tentative",
        visibility: "internal",
        startAt: now,
        endAt: now + 3_600_000,
        timezone: "America/Los_Angeles",
        spansMultipleDays: false,
        setupOnly: false,
        strikeOnly: false,
        requiresShowWindow: false,
        createdAt: now,
        updatedAt: now,
      }),
    );
    const { organizationId } = await asUser(t, staff).mutation(
      api.eventBands.inviteBandFromEvent,
      { eventId, email: "newband@band.test", artistName: "New Band", role: "headliner" },
    );
    await setActiveOrg(t, staff._id, organizationId);

    await asUser(t, staff).mutation(api.users.inviteMemberToActiveOrganization, {
      email: "newband@band.test",
      role: "org_admin",
    });

    expect((await onboardingRow(t, organizationId))?.membersCompletedAt).toBeUndefined();
  });

  test("an admin on their own still has the step open", async () => {
    const { t, band } = await bandWithOnboarding();

    await t.run((ctx) => stampBandMembersIfPresent(ctx, band.organizationId));

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.membersCompletedAt).toBeUndefined();
  });

  test("creating the onboarding row records members who already joined", async () => {
    const t = makeTest();
    const band = await createOrg(t, { type: "band" });
    const admin = await createUser(t);
    await addMembership(t, admin._id, band.organizationId, "org_admin", true);
    const drummer = await createUser(t);
    await addMembership(t, drummer._id, band.organizationId, "org_member", true);
    await setActiveOrg(t, admin._id, band.organizationId);

    await asUser(t, admin).mutation(api.onboarding.saveBandOnboardingStep, {
      identityCompleted: true,
    });

    const row = await onboardingRow(t, band.organizationId);
    expect(row?.membersCompletedAt).toBeTypeOf("number");
  });
});

describe("getBandOnboardingTarget", () => {
  test("points crew-active members at their band", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    const arbor = await createOrg(t, { type: "arbor_internal" });
    await addMembership(t, admin._id, arbor.organizationId, "member", true);
    await setActiveOrg(t, admin._id, arbor.organizationId);

    const target = await asUser(t, admin).query(api.onboarding.getBandOnboardingTarget, {});
    expect(target).toEqual({
      activeOrganizationId: arbor.organizationId,
      targetOrganizationId: band.organizationId,
    });
  });

  test("keeps an active band and honours ?org= for another band", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    const other = await createOrg(t, { type: "band" });
    await addMembership(t, admin._id, other.organizationId, "org_admin", true);
    await setActiveOrg(t, admin._id, band.organizationId);

    const kept = await asUser(t, admin).query(api.onboarding.getBandOnboardingTarget, {});
    expect(kept.targetOrganizationId).toBe(band.organizationId);

    const requested = await asUser(t, admin).query(api.onboarding.getBandOnboardingTarget, {
      organizationId: other.organizationId,
    });
    expect(requested.targetOrganizationId).toBe(other.organizationId);
  });

  test("ignores ?org= for a band the user isn't in", async () => {
    const { t, band, admin } = await bandWithOnboarding();
    const stranger = await createOrg(t, { type: "band" });
    await setActiveOrg(t, admin._id, band.organizationId);

    const target = await asUser(t, admin).query(api.onboarding.getBandOnboardingTarget, {
      organizationId: stranger.organizationId,
    });
    expect(target.targetOrganizationId).toBe(band.organizationId);
  });
});

describe("bandOnboardingProgress", () => {
  const base = {
    organizationId: "org",
    status: "in_progress",
    createdAt: 1,
    updatedAt: 1,
  } as Doc<"organizationOnboarding">;

  test("approval stamps alone don't count as starting", () => {
    expect(
      bandOnboardingProgress({ ...base, membersCompletedAt: 5, socialsCompletedAt: 5 }),
    ).toEqual({ lastProgressAt: null, stoppedAtLabel: null });
  });

  test("reports the first open wizard step and the latest save", () => {
    expect(
      bandOnboardingProgress({
        ...base,
        identityCompletedAt: 10,
        heroCompletedAt: 11,
        socialsCompletedAt: 12,
      }),
    ).toEqual({ lastProgressAt: 12, stoppedAtLabel: "Members" });
  });
});

test("band reminder links name the band", () => {
  expect(onboardingUrl("/onboarding/artist", "jh7abc")).toMatch(/\/onboarding\/artist\?org=jh7abc$/);
  expect(onboardingUrl("/onboarding/artist")).toMatch(/\/onboarding\/artist$/);
});
