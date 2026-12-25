const encoder = new TextEncoder();

/**
 * A document's size as Convex counts it, near enough: its JSON in UTF-8 bytes.
 * `JSON.stringify(doc).length` counts UTF-16 units, which undercounts text
 * outside ASCII up to three times, so a budget kept in it could still pass the
 * 16 MiB read limit.
 */
export function docBytes(doc: object) {
  return encoder.encode(JSON.stringify(doc)).length;
}
