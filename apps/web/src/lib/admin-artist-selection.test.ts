import { describe, expect, it } from "vitest";
import { resolveAdminArtistId, withArtistParam } from "./admin-artist-selection";

const known = ["org_a", "org_b", "org_c"];

describe("resolveAdminArtistId", () => {
  it("prefers the URL over the stored pick", () => {
    expect(resolveAdminArtistId({ fromUrl: "org_c", fromStorage: "org_b", knownIds: known })).toBe(
      "org_c",
    );
  });

  it("falls back to the stored pick, then the first artist", () => {
    expect(resolveAdminArtistId({ fromUrl: null, fromStorage: "org_b", knownIds: known })).toBe(
      "org_b",
    );
    expect(resolveAdminArtistId({ fromUrl: null, fromStorage: null, knownIds: known })).toBe(
      "org_a",
    );
  });

  it("ignores a URL or stored id that is not an artist the admin can manage", () => {
    expect(resolveAdminArtistId({ fromUrl: "gone", fromStorage: "org_b", knownIds: known })).toBe(
      "org_b",
    );
    expect(resolveAdminArtistId({ fromUrl: "gone", fromStorage: "also_gone", knownIds: known })).toBe(
      "org_a",
    );
  });

  it("trusts the URL, then storage, while the list is still loading", () => {
    expect(resolveAdminArtistId({ fromUrl: "org_c", fromStorage: "org_b", knownIds: undefined })).toBe(
      "org_c",
    );
    expect(resolveAdminArtistId({ fromUrl: null, fromStorage: "org_b", knownIds: undefined })).toBe(
      "org_b",
    );
  });

  it("is null when there are no artists", () => {
    expect(resolveAdminArtistId({ fromUrl: "org_a", fromStorage: null, knownIds: [] })).toBeNull();
  });
});

describe("withArtistParam", () => {
  it("adds the artist, keeping other params and the hash", () => {
    expect(withArtistParam("/dashboard/artists", "org_a")).toBe("/dashboard/artists?artist=org_a");
    expect(withArtistParam("/dashboard/artists/riders?x=1#top", "org_a")).toBe(
      "/dashboard/artists/riders?x=1&artist=org_a#top",
    );
    expect(withArtistParam("/dashboard/artists?artist=old", "org_a")).toBe(
      "/dashboard/artists?artist=org_a",
    );
  });

  it("leaves the link alone without an artist", () => {
    expect(withArtistParam("/dashboard/artists", null)).toBe("/dashboard/artists");
  });
});
