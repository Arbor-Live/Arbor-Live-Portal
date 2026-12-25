export type AssetIdSuggestion = {
  /** The tag as stored, e.g. "142" or "CASE-007". */
  assetId: string;
  /** How it reads on a printed label, e.g. "ALE-0142". */
  label: string;
};

const NUMERIC = /^\d+$/;
const PREFIXED = /^(.*\D)(\d+)$/;
/** Longer digit runs are serials and barcodes, not tags a person counts up from; they also exceed exact integer math. */
const MAX_TAG_DIGITS = 9;

type Group = { count: number; max: number; padTo: number };

/**
 * The next free tag in the format the org already uses: the most common
 * "prefix + number" pattern among `taken`, one past its highest number.
 * Bare numbers (stored without the ALE- prefix or zero padding) win a tie.
 */
export function suggestNextAssetId(taken: Iterable<string>): AssetIdSuggestion {
  const groups = new Map<string, Group>();
  const all = new Set<string>();
  for (const raw of taken) {
    const id = raw.trim();
    if (!id) continue;
    all.add(id.toLowerCase());
    const numeric = NUMERIC.test(id);
    const prefixed = numeric ? null : PREFIXED.exec(id);
    if (!numeric && !prefixed) continue;
    const prefix = numeric ? "" : prefixed![1]!;
    const digits = numeric ? id : prefixed![2]!;
    if (digits.length > MAX_TAG_DIGITS) continue;
    const group = groups.get(prefix) ?? { count: 0, max: 0, padTo: 0 };
    group.count += 1;
    group.max = Math.max(group.max, Number(digits));
    if (digits.length > 1 && digits.startsWith("0")) group.padTo = Math.max(group.padTo, digits.length);
    groups.set(prefix, group);
  }

  let prefix = "";
  let best: Group = groups.get("") ?? { count: 0, max: 0, padTo: 0 };
  for (const [candidate, group] of groups) {
    if (group.count > best.count) {
      prefix = candidate;
      best = group;
    }
  }

  const build = (value: number) => `${prefix}${prefix ? String(value).padStart(best.padTo, "0") : value}`;
  let next = best.max + 1;
  while (all.has(build(next).toLowerCase())) next += 1;
  const assetId = build(next);
  return { assetId, label: prefix ? assetId : `ALE-${String(next).padStart(4, "0")}` };
}
