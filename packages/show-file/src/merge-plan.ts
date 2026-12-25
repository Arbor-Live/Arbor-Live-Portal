import { DEFAULT_PATCH_PLAN } from "./allocate";
import type { PatchPlan } from "./types";

/**
 * Two people can have the Studio open. A plan is saved whole, so without a
 * merge the last save would drop whatever the other person did in between.
 */

type KeyedList = {
  /** The field that identifies an entry. */
  id: string;
  /** What a missing entry means: nothing changed on it, or it was deleted. */
  missing: "unchanged" | "deleted";
};

const KEYED_LISTS: Record<string, KeyedList> = {
  "edits.rows": { id: "key", missing: "unchanged" },
  "edits.custom": { id: "id", missing: "deleted" },
  "fx.vocals": { id: "key", missing: "unchanged" },
};

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stable = (value: unknown): string =>
  JSON.stringify(value, (_field, entry: unknown) =>
    isFields(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1)))
      : entry,
  ) ?? "";

/**
 * A plan as a comparable string. Fields are sorted, because the database hands
 * them back in its own order. No saved plan means the default one.
 */
export function patchPlanKey(plan: PatchPlan | null | undefined): string {
  return stable(plan ?? DEFAULT_PATCH_PLAN);
}

/**
 * Bring `mine` up to date with `theirs`, both made from `base`: every setting
 * only one side changed keeps that side's value, and where both changed the
 * same one, `mine` wins.
 */
export function mergePatchPlans(base: PatchPlan, mine: PatchPlan, theirs: PatchPlan): PatchPlan {
  return mergeFields(base as Fields, mine as Fields, theirs as Fields, "") as PatchPlan;
}

function mergeValue(base: unknown, mine: unknown, theirs: unknown, path: string): unknown {
  const was = stable(base);
  if (stable(mine) === was) return theirs;
  if (stable(theirs) === was) return mine;
  const list = KEYED_LISTS[path];
  if (list) return mergeKeyed(base, mine, theirs, list, path);
  if (isFields(mine) && isFields(theirs)) return mergeFields(isFields(base) ? base : {}, mine, theirs, path);
  // One side has no such group at all (no hand edits yet): merge it as empty.
  if ((isFields(mine) || isFields(theirs)) && (mine === undefined || theirs === undefined)) {
    return mergeFields(
      isFields(base) ? base : {},
      isFields(mine) ? mine : {},
      isFields(theirs) ? theirs : {},
      path,
    );
  }
  return mine;
}

function mergeFields(base: Fields, mine: Fields, theirs: Fields, path: string): Fields | undefined {
  const merged: Fields = {};
  for (const field of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const value = mergeValue(base[field], mine[field], theirs[field], path ? `${path}.${field}` : field);
    if (value !== undefined) merged[field] = value;
  }
  return path === "" || Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeKeyed(
  base: unknown,
  mine: unknown,
  theirs: unknown,
  { id, missing }: KeyedList,
  path: string,
): Fields[] | undefined {
  const index = (list: unknown) =>
    new Map((Array.isArray(list) ? (list as Fields[]) : []).map((entry) => [String(entry[id]), entry]));
  const [was, ours, others] = [index(base), index(mine), index(theirs)];
  const merged: Fields[] = [];
  for (const key of new Set([...others.keys(), ...ours.keys()])) {
    const [b, m, t] = [was.get(key), ours.get(key), others.get(key)];
    if (missing === "deleted" && !(m && t)) {
      // Gone on one side: deleted there if it was in the base, new here if not.
      // Taking a write-in away beats changing it.
      if (!b) merged.push((m ?? t)!);
      continue;
    }
    const blank = { [id]: key };
    const entry = mergeFields(b ?? blank, m ?? blank, t ?? blank, `${path}[]`);
    if (entry && Object.keys(entry).length > 1) merged.push(entry);
  }
  return merged.length > 0 ? merged : undefined;
}
