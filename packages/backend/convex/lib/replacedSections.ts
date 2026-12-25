import type { ScheduleBlockType } from "./scheduleBlockTypes";

type Section = { blockType: ScheduleBlockType; label: string };

const IDENTITY_PASSES_STRONGEST_FIRST: Array<(section: Section, position: number) => string> = [
  (section) => `${section.blockType}\n${section.label.trim().toLowerCase()}`,
  (section, position) => `${section.blockType}\n${position}`,
  (section) => section.blockType,
];

/**
 * When a template replaces a day's sections, pair each old section with the
 * new one that stands for it. Templates carry no stable key, so the pairing is
 * inferred: the same type and name, else the same type at the same place in
 * the order (a renamed section), else the next unclaimed section of that type.
 * A section never pairs with one of another type. Both lists are in start
 * order. Returns, per old section, the index of its counterpart in `next`, or
 * `undefined` when it has none.
 */
export function matchReplacedSections(
  previous: readonly Section[],
  next: readonly Section[],
): Array<number | undefined> {
  const counterparts: Array<number | undefined> = previous.map(() => undefined);
  const claimed = new Set<number>();
  for (const keyOf of IDENTITY_PASSES_STRONGEST_FIRST) {
    const unclaimed = new Map<string, number[]>();
    next.forEach((section, position) => {
      if (claimed.has(position)) return;
      const key = keyOf(section, position);
      unclaimed.set(key, [...(unclaimed.get(key) ?? []), position]);
    });
    previous.forEach((section, position) => {
      if (counterparts[position] !== undefined) return;
      const match = unclaimed.get(keyOf(section, position))?.shift();
      if (match === undefined) return;
      counterparts[position] = match;
      claimed.add(match);
    });
  }
  return counterparts;
}
