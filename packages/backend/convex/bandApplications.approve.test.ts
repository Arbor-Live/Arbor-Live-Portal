// @vitest-environment edge-runtime
import { expect, test } from "vitest";
import { api, components } from "./_generated/api";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  type Test,
} from "./test/setup.helpers";

async function setup() {
  const t = makeTest();
  const admin = await createUser(t, { role: "admin" });
  const arbor = await createOrg(t, { type: "arbor_internal" });
  await addMembership(t, admin._id, arbor.organizationId, "org_admin", true);
  return { t, arbor, asAdmin: asUser(t, admin) };
}

async function seedApplication(t: Test, bandDisplayName: string) {
  const now = Date.now();
  return await t.run(async (ctx) =>
    ctx.db.insert("bandApplications", {
      status: "submitted",
      contactName: "Casey Singer",
      contactEmail: "casey@stanford.edu",
      bandDisplayName,
      bio: "Applicant bio",
      isSolo: true,
      members: [],
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    }),
  );
}

async function createArtist(t: Test, name: string, slug: string) {
  const now = Date.now();
  const created = (await t.run(async (ctx) =>
    ctx.runMutation(components.betterAuth.adapter.create, {
      input: { model: "organization", data: { name, slug, createdAt: now } },
    }),
  )) as { _id?: string; id?: string };
  const organizationId = (created.id ?? created._id)!;
  await t.run(async (ctx) => {
    await ctx.db.insert("organizationProfiles", {
      organizationId,
      organizationType: "band",
      displayName: name,
      bio: "Original bio",
      bandMembers: ["Original Member"],
      publicListing: true,
      updatedAt: now,
    });
  });
  return organizationId;
}

async function profileOf(t: Test, organizationId: string) {
  return await t.run(async (ctx) =>
    ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique(),
  );
}

test("approving creates a new artist org for a free name", async () => {
  const { t, asAdmin } = await setup();
  const applicationId = await seedApplication(t, "Moonlit Static");

  const { organizationId } = await asAdmin.mutation(api.bandApplications.approve, { applicationId });

  const profile = await profileOf(t, organizationId);
  expect(profile?.displayName).toBe("Moonlit Static");
  expect(profile?.bio).toBe("Applicant bio");
  expect(profile?.publicListing).toBe(false);
});

test("approving refuses a name that matches an existing artist and leaves it untouched", async () => {
  const { t, asAdmin } = await setup();
  const existingId = await createArtist(t, "Moonlit Static", "moonlit-static");
  const before = await profileOf(t, existingId);
  const applicationId = await seedApplication(t, "Moonlit  Static!");

  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/An artist named Moonlit {2}Static! already exists/);

  expect(await profileOf(t, existingId)).toEqual(before);
  const application = await t.run(async (ctx) => ctx.db.get(applicationId));
  expect(application?.status).toBe("submitted");
  const memberships = await t.run(async (ctx) =>
    ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", existingId))
      .collect(),
  );
  expect(memberships).toHaveLength(0);
});

test("approving refuses a name that resolves to the Arbor Live staff org", async () => {
  const { t, arbor, asAdmin } = await setup();
  const applicationId = await seedApplication(t, "Arbor Live");
  const before = await profileOf(t, arbor.organizationId);

  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/An artist named Arbor Live already exists/);

  expect(await profileOf(t, arbor.organizationId)).toEqual(before);
  expect(before?.organizationType).toBe("arbor_internal");
  const application = await t.run(async (ctx) => ctx.db.get(applicationId));
  expect(application?.status).toBe("submitted");
});

test("an admin can approve under a different artist name", async () => {
  const { t, arbor, asAdmin } = await setup();
  const applicationId = await seedApplication(t, "Arbor Live");

  const { organizationId } = await asAdmin.mutation(api.bandApplications.approve, {
    applicationId,
    artistName: "  Arbor Live Collective ",
  });

  expect(organizationId).not.toBe(arbor.organizationId);
  const profile = await profileOf(t, organizationId);
  expect(profile?.displayName).toBe("Arbor Live Collective");
  expect(profile?.organizationType).toBe("band");
  const application = await t.run(async (ctx) => ctx.db.get(applicationId));
  expect(application?.status).toBe("approved");
  expect(application?.bandDisplayName).toBe("Arbor Live Collective");
});

test("a renamed approval still refuses a name that is taken", async () => {
  const { t, asAdmin } = await setup();
  const applicationId = await seedApplication(t, "Arbor Live");

  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId, artistName: "arbor live" }),
  ).rejects.toThrow(/already exists/);
});

test("isArtistNameTaken reports existing artists and the staff org", async () => {
  const { t, asAdmin } = await setup();
  await createArtist(t, "Taken Name", "taken-name");

  expect(await asAdmin.query(api.bandApplications.isArtistNameTaken, { name: "Arbor Live" })).toBe(true);
  expect(await asAdmin.query(api.bandApplications.isArtistNameTaken, { name: "taken name" })).toBe(true);
  expect(await asAdmin.query(api.bandApplications.isArtistNameTaken, { name: "Brand New Act" })).toBe(false);
  expect(await asAdmin.query(api.bandApplications.isArtistNameTaken, { name: "  " })).toBe(false);
});
