import type { ScheduleBlockType } from "./scheduleBlockTypes";

type Section = { blockType: ScheduleBlockType; label: string; startsAt: number; endsAt: number };

const nameOf = (section: Section) => section.label.trim().toLowerCase();
const windowOf = (section: Section) => `${section.startsAt}-${section.endsAt}`;

const IDENTITY_PASSES_STRONGEST_FIRST: Array<(section: Section, positionInType: number) => string> = [
  (section) => `${nameOf(section)}\n${windowOf(section)}`,
  (section) => nameOf(section),
  (section) => windowOf(section),
  (_section, positionInType) => String(positionInType),
  () => "",
];

function identityKeys(sections: readonly Section[], keyOf: (typeof IDENTITY_PASSES_STRONGEST_FIRST)[number]) {
  const seenOfType = new Map<ScheduleBlockType, number>();
  return sections.map((section) => {
    const positionInType = seenOfType.get(section.blockType) ?? 0;
    seenOfType.set(section.blockType, positionInType + 1);
    return `${section.blockType}\n${keyOf(section, positionInType)}`;
  });
}

/**
 * When a template replaces a day's sections, pair each old section with the
 * new one that stands for it. Templates carry no stable key, so the pairing is
 * inferred, always within one block type: the same name and times, else the
 * same name, else the same times (a renamed section), else the same place
 * among sections of that type, else the next unclaimed one. Both lists are in
 * start order. Returns, per old section, the index of its counterpart in
 * `next`, or `undefined` when it has none.
 */
export function matchReplacedSections(
  previous: readonly Section[],
  next: readonly Section[],
): Array<number | undefined> {
  const counterparts: Array<number | undefined> = previous.map(() => undefined);
  const claimed = new Set<number>();
  for (const keyOf of IDENTITY_PASSES_STRONGEST_FIRST) {
    const unclaimed = new Map<string, number[]>();
    identityKeys(next, keyOf).forEach((key, position) => {
      if (claimed.has(position)) return;
      unclaimed.set(key, [...(unclaimed.get(key) ?? []), position]);
    });
    identityKeys(previous, keyOf).forEach((key, position) => {
      if (counterparts[position] !== undefined) return;
      const match = unclaimed.get(key)?.shift();
      if (match === undefined) return;
      counterparts[position] = match;
      claimed.add(match);
    });
  }
  return counterparts;
}
