// @vitest-environment edge-runtime
import { describe, expect, it } from "vitest";
import { seedEvent, seedInvoice } from "../test/bookingSeeds.helpers";
import {
  addMembership,
  asUser,
  createOrg,
  createUser,
  makeTest,
  setActiveOrg,
} from "../test/setup.helpers";
import { requireBandAlbumAccess, requireEventMediaAccess } from "./immichAccess";

const ARTIST_TYPES = ["band", "dj", "singer_songwriter", "other"] as const;

describe.each(ARTIST_TYPES)("%s organization media access", (type) => {
  async function world() {
    const t = makeTest();
    const org = await createOrg(t, { type });
    const other = await createOrg(t, { type });
    const user = await createUser(t);
    await addMembership(t, user._id, org.organizationId, "org_admin", true);
    await setActiveOrg(t, user._id, org.organizationId);
    return { t, org, other, api: asUser(t, user) };
  }

  it("opens its own artist album and refuses another artist's", async () => {
    const { org, other, api } = await world();
    const context = await api.run((ctx) => requireBandAlbumAccess(ctx, org.organizationId));
    expect(context.organizationType).toBe(type);
    await expect(
      api.run((ctx) => requireBandAlbumAccess(ctx, other.organizationId)),
    ).rejects.toThrow("do not have access");
  });

  it("opens the media of an event it plays and refuses the rest", async () => {
    const { t, org, api } = await world();
    const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-MEDIA01" });
    const playing = await seedEvent(t, { invoiceId });
    const notPlaying = await seedEvent(t, { invoiceId });
    await t.run(async (ctx) =>
      ctx.db.insert("eventBandParticipations", {
        eventId: playing,
        organizationId: org.organizationId,
        role: "headliner",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }),
    );

    await expect(api.run((ctx) => requireEventMediaAccess(ctx, playing))).resolves.toBeTruthy();
    await expect(api.run((ctx) => requireEventMediaAccess(ctx, notPlaying))).rejects.toThrow(
      "not linked to this event",
    );
  });
});
