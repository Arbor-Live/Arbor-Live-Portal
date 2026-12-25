// @vitest-environment edge-runtime
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { seedEvent, seedInvoice } from "./test/bookingSeeds.helpers";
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

const IMMICH_URL = "https://photos.arbor.test";
const LIBRARY_PHOTO = "photo-nobody-shared";

/** Stands in for the photo library: which assets each Immich album really holds. */
let immichAlbums: Map<string, Set<string>>;
/** Answer every call, or only some calls for one album, with this status. */
let immichFailure: { status: number; albumId?: string; method?: string } | null;

async function immichFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(input);
  const method = init?.method ?? "GET";
  if (
    immichFailure &&
    input.includes(immichFailure.albumId ?? "") &&
    method === (immichFailure.method ?? method)
  ) {
    return new Response("down", { status: immichFailure.status });
  }
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;

  if (method === "GET" && url.pathname === "/api/albums") {
    const assetId = url.searchParams.get("assetId") ?? "";
    return Response.json(
      [...immichAlbums]
        .filter(([, assets]) => assets.has(assetId))
        .map(([id]) => ({ id, albumName: id })),
    );
  }
  if (method === "POST" && url.pathname === "/api/search/metadata") {
    const assets = immichAlbums.get(body.albumIds[0]) ?? new Set();
    return Response.json({
      assets: {
        items: [...assets].map((id) => ({ id, type: "IMAGE", originalFileName: `${id}.jpg` })),
        nextPage: null,
      },
    });
  }
  const [, albumId = "", assetsPath] = url.pathname.match(/^\/api\/albums\/([^/]+)(\/assets)?$/) ?? [];
  const album = immichAlbums.get(albumId);
  if (album && method === "PUT" && assetsPath) {
    for (const id of body.ids) album.add(id);
    return Response.json([]);
  }
  if (method === "GET" && albumId) {
    return album ? Response.json({ id: albumId }) : new Response("Not found", { status: 400 });
  }
  if (method === "POST" && url.pathname === "/api/albums") {
    immichAlbums.set("album-new", new Set());
    return Response.json({ id: "album-new" });
  }
  if (method === "POST" && url.pathname === "/api/shared-links") {
    return Response.json({ id: "link-new", key: "key-new" });
  }
  throw new Error(`Unexpected Immich call: ${method} ${input}`);
}

beforeEach(() => {
  vi.useFakeTimers();
  immichAlbums = new Map();
  immichFailure = null;
  vi.stubEnv("IMMICH_URL", IMMICH_URL);
  vi.stubEnv("IMMICH_API_KEY", "test-key");
  vi.stubGlobal("fetch", vi.fn(immichFetch));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function seedAlbum(t: Test, entityType: "band" | "event", entityId: string) {
  const immichAlbumId = `album-${entityType}-${entityId}`;
  immichAlbums.set(immichAlbumId, new Set());
  const albumLinkId = await t.run(async (ctx) =>
    ctx.db.insert("immichAlbumLinks", {
      entityType,
      entityId,
      immichAlbumId,
      albumName: immichAlbumId,
      sharedLinkId: "link",
      sharedLinkKey: `key-${entityId}`,
      shareUrl: `${IMMICH_URL}/share/key-${entityId}`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  return { albumLinkId, immichAlbumId };
}

type Album = Awaited<ReturnType<typeof seedAlbum>>;

/** Org admins of any org, artists included, carry the `admin` user role; only Arbor's are staff admins. */
async function member(t: Test, org: TestOrg, role: "member" | "org_admin" = "member") {
  const user = await createUser(t, { role: role === "org_admin" ? "admin" : "member" });
  await addMembership(t, user._id, org.organizationId, role, true);
  await setActiveOrg(t, user._id, org.organizationId);
  return user;
}

/** Two artists, each with an album, and an event only the second one played. */
async function world() {
  const t = makeTest();
  const arbor = await createOrg(t, { type: "arbor_internal" });
  const artist = await createOrg(t, { type: "singer_songwriter" });
  const otherArtist = await createOrg(t, { type: "band" });
  const invoiceId = await seedInvoice(t, { invoiceNumber: "ALINV-MEDIA02" });
  const eventId = await seedEvent(t, { invoiceId });
  await t.run(async (ctx) =>
    ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: otherArtist.organizationId,
      role: "headliner",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
  return {
    t,
    arbor,
    eventId,
    artistUser: await member(t, artist, "org_admin"),
    otherArtistUser: await member(t, otherArtist, "org_admin"),
    artistAlbum: await seedAlbum(t, "band", artist.organizationId),
    otherArtistAlbum: await seedAlbum(t, "band", otherArtist.organizationId),
    eventAlbum: await seedAlbum(t, "event", eventId),
  };
}

/** What Immich does with a file sent through an album's share link, new or already in the library. */
function uploadThroughShareLink(album: Album, assetId: string) {
  immichAlbums.get(album.immichAlbumId)!.add(assetId);
}

async function seedRecord(t: Test, album: Album, immichAssetId: string) {
  uploadThroughShareLink(album, immichAssetId);
  await t.run(async (ctx) =>
    ctx.db.insert("immichAssetRecords", {
      albumLinkId: album.albumLinkId,
      immichAssetId,
      originalFileName: `${immichAssetId}.jpg`,
      type: "IMAGE",
      createdAt: Date.now(),
    }),
  );
}

async function record(t: Test, user: TestUser, album: Album, immichAssetId: string) {
  await asUser(t, user).mutation(api.immich.recordUploadedAsset, {
    albumLinkId: album.albumLinkId,
    immichAssetId,
    originalFileName: "photo.jpg",
    type: "IMAGE",
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function recordedIn(t: Test, albumLinkId: Id<"immichAlbumLinks">) {
  const rows = await t.run(async (ctx) =>
    ctx.db
      .query("immichAssetRecords")
      .withIndex("by_albumLinkId", (q) => q.eq("albumLinkId", albumLinkId))
      .collect(),
  );
  return rows.map((row) => row.immichAssetId);
}

async function expectRefused(t: Test, album: Album, assetId: string) {
  expect(await recordedIn(t, album.albumLinkId)).not.toContain(assetId);
  expect([...immichAlbums.get(album.immichAlbumId)!]).not.toContain(assetId);
}

describe("adding a photo the caller may not see", () => {
  it("refuses an artist naming a photo from the library", async () => {
    const { t, artistUser, artistAlbum } = await world();
    await record(t, artistUser, artistAlbum, LIBRARY_PHOTO);
    await expectRefused(t, artistAlbum, LIBRARY_PHOTO);
  });

  it("refuses an artist naming a photo from another artist's album or an event they didn't play", async () => {
    const { t, artistUser, artistAlbum, otherArtistAlbum, eventAlbum } = await world();
    await seedRecord(t, otherArtistAlbum, "other-artist-photo");
    await seedRecord(t, eventAlbum, "event-photo");
    await record(t, artistUser, artistAlbum, "other-artist-photo");
    await record(t, artistUser, artistAlbum, "event-photo");
    await expectRefused(t, artistAlbum, "other-artist-photo");
    await expectRefused(t, artistAlbum, "event-photo");
  });

  it("refuses a photo taken out of the only album the caller saw it in", async () => {
    const { t, arbor, otherArtistUser, otherArtistAlbum, eventAlbum } = await world();
    await seedRecord(t, eventAlbum, "taken-down");
    immichAlbums.get(eventAlbum.immichAlbumId)!.delete("taken-down");
    await record(t, otherArtistUser, otherArtistAlbum, "taken-down");
    await expectRefused(t, otherArtistAlbum, "taken-down");
    const crew = await member(t, arbor);
    await record(t, crew, otherArtistAlbum, "taken-down");
    await expectRefused(t, otherArtistAlbum, "taken-down");
  });

  it("refuses crew naming a library photo that is in no portal album", async () => {
    const { t, arbor, eventAlbum, otherArtistAlbum } = await world();
    const crew = await member(t, arbor);
    await record(t, crew, eventAlbum, LIBRARY_PHOTO);
    await expectRefused(t, eventAlbum, LIBRARY_PHOTO);
    await expectRefused(t, otherArtistAlbum, LIBRARY_PHOTO);
  });

  it("refuses another artist and a signed-out caller outright", async () => {
    const { t, artistUser, otherArtistAlbum } = await world();
    uploadThroughShareLink(otherArtistAlbum, "uploaded");
    await expect(record(t, artistUser, otherArtistAlbum, "uploaded")).rejects.toThrow(
      "do not have access",
    );
    await expect(
      t.mutation(api.immich.recordUploadedAsset, {
        albumLinkId: otherArtistAlbum.albumLinkId,
        immichAssetId: "uploaded",
        originalFileName: "photo.jpg",
        type: "IMAGE",
      }),
    ).rejects.toThrow();
    expect(await recordedIn(t, otherArtistAlbum.albumLinkId)).toEqual([]);
  });

  it("refuses a client portal link naming a library photo", async () => {
    const { t, eventId, eventAlbum, otherArtistAlbum } = await world();
    const token = await endedQuotePortal(t, eventId);
    await recordByToken(t, token, eventId, LIBRARY_PHOTO);
    await expectRefused(t, eventAlbum, LIBRARY_PHOTO);
    await expectRefused(t, otherArtistAlbum, LIBRARY_PHOTO);
  });
});

async function endedQuotePortal(t: Test, eventId: Id<"events">) {
  const token = "quote-portal-token-for-media";
  await t.run(async (ctx) => {
    const event = (await ctx.db.get(eventId))!;
    await ctx.db.patch(event.invoiceId!, {
      publicApprovalToken: token,
      clientReviewReadyAt: Date.now() - 24 * 3_600_000,
    });
    await ctx.db.patch(eventId, {
      startAt: Date.now() - 5 * 3_600_000,
      endAt: Date.now() - 3_600_000,
    });
  });
  return token;
}

async function recordByToken(t: Test, token: string, eventId: Id<"events">, immichAssetId: string) {
  await t.mutation(api.publicMedia.recordMediaUploadByToken, {
    portal: "quote",
    token,
    eventId,
    immichAssetId,
    originalFileName: "photo.jpg",
    type: "IMAGE",
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

describe("adding a photo the caller uploaded or can already see", () => {
  it("records an artist's own upload once, however often it is reported", async () => {
    const { t, artistUser, artistAlbum } = await world();
    uploadThroughShareLink(artistAlbum, "fresh");
    await record(t, artistUser, artistAlbum, "fresh");
    await record(t, artistUser, artistAlbum, "fresh");
    expect(await recordedIn(t, artistAlbum.albumLinkId)).toEqual(["fresh"]);
  });

  it("records an upload Immich recognises as a file from someone else's album", async () => {
    const { t, artistUser, artistAlbum, otherArtistAlbum } = await world();
    await seedRecord(t, otherArtistAlbum, "same-file");
    uploadThroughShareLink(artistAlbum, "same-file");
    await record(t, artistUser, artistAlbum, "same-file");
    expect(await recordedIn(t, artistAlbum.albumLinkId)).toEqual(["same-file"]);
  });

  it("records crew and client uploads to an event, and mirrors them to the lineup", async () => {
    const { t, arbor, eventId, eventAlbum, otherArtistAlbum } = await world();
    const crew = await member(t, arbor);
    uploadThroughShareLink(eventAlbum, "crew-photo");
    await record(t, crew, eventAlbum, "crew-photo");
    const token = await endedQuotePortal(t, eventId);
    uploadThroughShareLink(eventAlbum, "client-photo");
    await recordByToken(t, token, eventId, "client-photo");
    expect(await recordedIn(t, eventAlbum.albumLinkId)).toEqual(["crew-photo", "client-photo"]);
    expect(await recordedIn(t, otherArtistAlbum.albumLinkId)).toEqual(["crew-photo", "client-photo"]);
  });

  it("lets an artist reuse a photo from an event they played", async () => {
    const { t, otherArtistUser, otherArtistAlbum, eventAlbum } = await world();
    await seedRecord(t, eventAlbum, "from-the-show");
    await record(t, otherArtistUser, otherArtistAlbum, "from-the-show");
    expect(await recordedIn(t, otherArtistAlbum.albumLinkId)).toEqual(["from-the-show"]);
  });

  it("lets crew add a photo that is already in a portal album", async () => {
    const { t, arbor, eventAlbum, artistAlbum } = await world();
    const crew = await member(t, arbor);
    await seedRecord(t, artistAlbum, "portal-photo");
    await record(t, crew, eventAlbum, "portal-photo");
    expect(await recordedIn(t, eventAlbum.albumLinkId)).toEqual(["portal-photo"]);
    expect([...immichAlbums.get(eventAlbum.immichAlbumId)!]).toEqual(["portal-photo"]);
  });

  it("lets admins and Marketing, who browse the whole library, add any photo", async () => {
    const { t, arbor, eventAlbum } = await world();
    const admin = await member(t, arbor, "org_admin");
    const marketing = await member(t, arbor);
    await setVerticals(t, marketing._id, ["Marketing"]);
    await record(t, admin, eventAlbum, "library-1");
    await record(t, marketing, eventAlbum, "library-2");
    expect(await recordedIn(t, eventAlbum.albumLinkId)).toEqual(["library-1", "library-2"]);
  });

  it("keeps an upload when Immich can't be reached at first", async () => {
    const { t, artistUser, artistAlbum } = await world();
    uploadThroughShareLink(artistAlbum, "fresh");
    immichFailure = { status: 503 };
    await asUser(t, artistUser).mutation(api.immich.recordUploadedAsset, {
      albumLinkId: artistAlbum.albumLinkId,
      immichAssetId: "fresh",
      originalFileName: "photo.jpg",
      type: "IMAGE",
    });
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    expect(await recordedIn(t, artistAlbum.albumLinkId)).toEqual([]);
    immichFailure = null;
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await recordedIn(t, artistAlbum.albumLinkId)).toEqual(["fresh"]);
  });
});

it.each([
  ["can't be opened", "GET"],
  ["refuses the photo", "PUT"],
])("an artist album that %s gets it on a retry, and doesn't hold up the others", async (_, method) => {
  const { t, arbor, eventId, eventAlbum, artistAlbum, otherArtistAlbum } = await world();
  await t.run(async (ctx) => {
    const artist = (await ctx.db.get(artistAlbum.albumLinkId))!;
    await ctx.db.insert("eventBandParticipations", {
      eventId,
      organizationId: artist.entityId,
      role: "headliner",
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  const crew = await member(t, arbor);
  uploadThroughShareLink(eventAlbum, "crew-photo");
  immichFailure = { status: 502, albumId: otherArtistAlbum.immichAlbumId, method };
  await asUser(t, crew).mutation(api.immich.recordUploadedAsset, {
    albumLinkId: eventAlbum.albumLinkId,
    immichAssetId: "crew-photo",
    originalFileName: "photo.jpg",
    type: "IMAGE",
  });
  vi.advanceTimersByTime(1);
  await t.finishInProgressScheduledFunctions();
  expect(await recordedIn(t, eventAlbum.albumLinkId)).toEqual(["crew-photo"]);
  expect(await recordedIn(t, artistAlbum.albumLinkId)).toEqual(["crew-photo"]);
  expect(await recordedIn(t, otherArtistAlbum.albumLinkId)).toEqual([]);

  immichFailure = null;
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  for (const album of [eventAlbum, artistAlbum, otherArtistAlbum]) {
    expect(await recordedIn(t, album.albumLinkId)).toEqual(["crew-photo"]);
  }
});

it("still picks up photos added in Immich when an artist album keeps refusing", async () => {
  const { t, arbor, eventAlbum, otherArtistAlbum } = await world();
  const crew = await member(t, arbor);
  uploadThroughShareLink(eventAlbum, "crew-photo");
  uploadThroughShareLink(eventAlbum, "added-in-immich");
  immichFailure = { status: 502, albumId: otherArtistAlbum.immichAlbumId, method: "PUT" };
  await record(t, crew, eventAlbum, "crew-photo");
  expect((await recordedIn(t, eventAlbum.albumLinkId)).sort()).toEqual([
    "added-in-immich",
    "crew-photo",
  ]);
  expect(await recordedIn(t, otherArtistAlbum.albumLinkId)).toEqual([]);
});

it("keeps the album when Immich fails to answer, and replaces one that is gone", async () => {
  const { t, eventId, eventAlbum } = await world();
  const ensure = () =>
    t.action(internal.immichActions.ensureEventAlbumBestEffort, { eventId });
  const linkedAlbum = () =>
    t.run(async (ctx) => {
      const link = await ctx.db
        .query("immichAlbumLinks")
        .withIndex("by_entityType_and_entityId", (q) =>
          q.eq("entityType", "event").eq("entityId", eventId),
        )
        .unique();
      return link?.immichAlbumId;
    });
  for (const status of [503, 404]) {
    immichFailure = { status };
    expect((await ensure())?.error).toBeDefined();
    expect(await linkedAlbum()).toBe(eventAlbum.immichAlbumId);
  }

  immichFailure = null;
  immichAlbums.delete(eventAlbum.immichAlbumId);
  await ensure();
  expect(await linkedAlbum()).toBe("album-new");
});
