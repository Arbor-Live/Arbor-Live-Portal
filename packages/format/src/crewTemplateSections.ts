/**
 * Run of Show sections and the crew template slots that sit on them, for an
 * event group's templates. Shared by the server, which saves and applies the
 * templates, and the group page, which holds unsaved drafts of them.
 */

/** A section as the matcher sees it. Times are in any one unit. */
export type MatchableSection = {
  blockType: string;
  label: string;
  startsAt: number;
  endsAt: number;
};

type SectionTemplate = { blockType: string; label: string; offsetMs: number; durationMs: number };
type CrewSlot = { blockTemplateIndex: number; offsetMs: number; durationMs: number };

const nameOf = (section: MatchableSection) => section.label.trim().toLowerCase();
const windowOf = (section: MatchableSection) => `${section.startsAt}-${section.endsAt}`;

type IdentityKey = (section: MatchableSection, positionInType: number) => string;
const EXACT_ROUNDS: IdentityKey[] = [
  (section) => `${nameOf(section)}\n${windowOf(section)}`,
  (section) => nameOf(section),
  (section) => windowOf(section),
];
const GUESSING_ROUNDS: IdentityKey[] = [
  (_section, positionInType) => String(positionInType),
  () => "",
];

function identityKeys(sections: readonly MatchableSection[], keyOf: IdentityKey) {
  const seenOfType = new Map<string, number>();
  return sections.map((section) => {
    const positionInType = seenOfType.get(section.blockType) ?? 0;
    seenOfType.set(section.blockType, positionInType + 1);
    return `${section.blockType}\n${keyOf(section, positionInType)}`;
  });
}

/**
 * Pair each section in `previous` with the one in `next` that stands for it.
 * Sections carry no stable key, so the pairing is inferred, always within one
 * block type and each section claimed once: the same name and times, else the
 * same name, else the same times (a renamed section). Unless `exactOnly`, two
 * guessing rounds follow: the same place among sections of that type, then the
 * next unclaimed one. A guess can pair a removed section with one of its type
 * added in the same edit. Both lists are in start order. Returns, per section
 * in `previous`, the index of its counterpart in `next`, or `undefined`.
 */
export function matchSections(
  previous: readonly MatchableSection[],
  next: readonly MatchableSection[],
  options: { exactOnly?: boolean } = {},
): Array<number | undefined> {
  const counterparts: Array<number | undefined> = previous.map(() => undefined);
  const claimed = new Set<number>();
  const rounds = options.exactOnly ? EXACT_ROUNDS : [...EXACT_ROUNDS, ...GUESSING_ROUNDS];
  for (const keyOf of rounds) {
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

/** Section templates in offset order, the order `blockTemplateIndex` counts in. */
export function sectionTemplatesInOffsetOrder<T extends { offsetMs: number }>(
  templates: readonly T[],
): T[] {
  return templates.slice().sort((a, b) => a.offsetMs - b.offsetMs);
}

const sitsOn = (slot: CrewSlot, section: SectionTemplate) =>
  slot.offsetMs === section.offsetMs && slot.durationMs === section.durationMs;

/**
 * Put each crew slot back on the section it was made for. A slot names its
 * section by number, and templates saved before `remapCrewSlots` existed kept
 * their numbers when sections were added or removed. A slot whose number is
 * out of range, or whose times are not its section's, moves to the one section
 * whose times it has exactly. With no such section, or several, it is left as
 * it is.
 */
export function repairCrewSlotSections<S extends CrewSlot>(
  blockTemplates: readonly SectionTemplate[],
  slots: readonly S[],
): S[] {
  const sections = sectionTemplatesInOffsetOrder(blockTemplates);
  return slots.map((slot) => {
    const own = sections[slot.blockTemplateIndex];
    if (own && sitsOn(slot, own)) return slot;
    const sameTimes = sections.flatMap((section, index) => (sitsOn(slot, section) ? [index] : []));
    return sameTimes.length === 1 ? { ...slot, blockTemplateIndex: sameTimes[0]! } : slot;
  });
}

/**
 * Move crew slots with their sections when the section templates change.
 * Slots are repaired against the old sections first
 * (`repairCrewSlotSections`). Each then goes to the section that stands for
 * its old one (`matchSections`, guesses included), and a slot that sat on its
 * section's exact times takes the section's new times. A slot whose section
 * has no stand-in is taken out and counted in `removedCount`. Because of the
 * guesses, a slot on a removed section moves to a section of the same type
 * added in the same edit instead. A slot whose number still points at no
 * section is kept as it is and not counted.
 */
export function remapCrewSlots<S extends CrewSlot>(
  previousBlockTemplates: readonly SectionTemplate[],
  nextBlockTemplates: readonly SectionTemplate[],
  slots: readonly S[],
): { slots: S[]; removedCount: number } {
  const previous = sectionTemplatesInOffsetOrder(previousBlockTemplates);
  const next = sectionTemplatesInOffsetOrder(nextBlockTemplates);
  const asSection = (template: SectionTemplate): MatchableSection => ({
    blockType: template.blockType,
    label: template.label,
    startsAt: template.offsetMs,
    endsAt: template.offsetMs + template.durationMs,
  });
  const counterparts = matchSections(previous.map(asSection), next.map(asSection));
  let removedCount = 0;
  const remapped = repairCrewSlotSections(previous, slots).flatMap((slot) => {
    const from = previous[slot.blockTemplateIndex];
    if (!from) return [slot];
    const blockTemplateIndex = counterparts[slot.blockTemplateIndex];
    if (blockTemplateIndex === undefined) {
      removedCount += 1;
      return [];
    }
    const to = next[blockTemplateIndex]!;
    return [
      {
        ...slot,
        blockTemplateIndex,
        ...(sitsOn(slot, from) ? { offsetMs: to.offsetMs, durationMs: to.durationMs } : {}),
      },
    ];
  });
  return { slots: remapped, removedCount };
}

/** Whether two sets of section templates lay out the same sections. */
export function sameSectionTemplates(
  a: readonly SectionTemplate[],
  b: readonly SectionTemplate[],
): boolean {
  const key = (templates: readonly SectionTemplate[]) =>
    JSON.stringify(
      sectionTemplatesInOffsetOrder(templates).map((template) => [
        template.blockType,
        template.label,
        template.offsetMs,
        template.durationMs,
      ]),
    );
  return key(a) === key(b);
}
