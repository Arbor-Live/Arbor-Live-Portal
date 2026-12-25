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
  ).rejects.toThrow(/An artist named Moonlit Static already exists/);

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

async function renameArtist(t: Test, organizationId: string, displayName: string) {
  await t.run(async (ctx) => {
    const profile = await ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .unique();
    await ctx.db.patch(profile!._id, { displayName });
  });
}

async function organizationCount(t: Test) {
  return await t.run(async (ctx) => (await ctx.db.query("organizationProfiles").collect()).length);
}

test("checkName reports existing artists, the staff org and free names", async () => {
  const { t, asAdmin } = await setup();
  await createArtist(t, "Taken Name", "taken-name");

  const taken = await asAdmin.query(api.bandApplications.checkName, { name: "taken name" });
  expect(taken.status).toBe("taken");
  const staff = await asAdmin.query(api.bandApplications.checkName, { name: "Arbor Live" });
  expect(staff.status).toBe("taken");
  expect(await asAdmin.query(api.bandApplications.checkName, { name: "Brand New Act" })).toEqual({
    status: "available",
  });
});

test("a renamed artist's new name is taken", async () => {
  const { t, asAdmin } = await setup();
  const existingId = await createArtist(t, "Foo", "foo");
  await renameArtist(t, existingId, "Bar");
  const applicationId = await seedApplication(t, "bar");
  const before = await profileOf(t, existingId);

  const check = await asAdmin.query(api.bandApplications.checkName, { name: "Bar" });
  expect(check.status).toBe("taken");
  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/An artist named Bar already exists/);

  expect(await profileOf(t, existingId)).toEqual(before);
});

test("a renamed artist's old name is taken and names the current artist", async () => {
  const { t, asAdmin } = await setup();
  const existingId = await createArtist(t, "Foo", "foo");
  await renameArtist(t, existingId, "Bar");
  const applicationId = await seedApplication(t, "Foo");
  const before = await profileOf(t, existingId);

  const check = await asAdmin.query(api.bandApplications.checkName, { name: "Foo" });
  expect(check).toMatchObject({ status: "taken" });
  expect("message" in check && check.message).toContain("now called Bar");
  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/now called Bar/);

  expect(await profileOf(t, existingId)).toEqual(before);
  const application = await t.run(async (ctx) => ctx.db.get(applicationId));
  expect(application?.status).toBe("submitted");
});

test("a name that shares a slug with an artist reports that artist's own name", async () => {
  const { t, asAdmin } = await setup();
  await createArtist(t, "A & B", "a-b");
  const applicationId = await seedApplication(t, "A B");

  const check = await asAdmin.query(api.bandApplications.checkName, { name: "A B" });
  expect(check).toMatchObject({ status: "taken" });
  expect("message" in check && check.message).toContain("An artist named A & B already exists.");
  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/An artist named A & B already exists\./);
});

test("a name with no English letters or numbers is unusable, not a duplicate", async () => {
  const { t, asAdmin } = await setup();
  await createArtist(t, "東京", "tokyo");
  const applicationId = await seedApplication(t, "夜猫");
  const orgsBefore = await organizationCount(t);

  const check = await asAdmin.query(api.bandApplications.checkName, { name: "夜猫" });
  expect(check).toMatchObject({ status: "unusable" });
  expect("message" in check && check.message).toMatch(/English letter or number/);
  await expect(
    asAdmin.mutation(api.bandApplications.approve, { applicationId }),
  ).rejects.toThrow(/English letter or number/);

  expect(await organizationCount(t)).toBe(orgsBefore);
  const application = await t.run(async (ctx) => ctx.db.get(applicationId));
  expect(application?.status).toBe("submitted");

  const { organizationId } = await asAdmin.mutation(api.bandApplications.approve, {
    applicationId,
    artistName: "Yaneko",
  });
  expect((await profileOf(t, organizationId))?.displayName).toBe("Yaneko");
});
