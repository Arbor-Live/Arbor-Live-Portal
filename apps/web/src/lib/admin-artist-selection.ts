export const ADMIN_ARTIST_PARAM = "artist";

export function resolveAdminArtistId(args: {
  fromUrl: string | null;
  fromStorage: string | null;
  knownIds: readonly string[] | undefined;
}): string | null {
  const { fromUrl, fromStorage, knownIds } = args;
  if (knownIds === undefined) return fromUrl ?? fromStorage;
  if (knownIds.length === 0) return null;
  if (fromUrl && knownIds.includes(fromUrl)) return fromUrl;
  if (fromStorage && knownIds.includes(fromStorage)) return fromStorage;
  return knownIds[0] ?? null;
}

export function withArtistParam(href: string, artistId: string | null | undefined) {
  if (!artistId) return href;
  const hashIndex = href.indexOf("#");
  const base = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const hash = hashIndex === -1 ? "" : href.slice(hashIndex);
  const [path, query = ""] = base.split("?");
  const params = new URLSearchParams(query);
  params.set(ADMIN_ARTIST_PARAM, artistId);
  return `${path}?${params.toString()}${hash}`;
}
