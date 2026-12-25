import {
  sortedBlockTemplates,
  type EventSeriesBlockTemplate,
  type EventSeriesShiftTemplate,
} from "./eventSeriesGeneration";
import { matchReplacedSections } from "./replacedSections";

const asSection = (template: EventSeriesBlockTemplate) => ({
  blockType: template.blockType,
  label: template.label,
  startsAt: template.offsetMs,
  endsAt: template.offsetMs + template.durationMs,
});

/**
 * A crew slot names its section by that section's place in the offset-sorted
 * block templates, so the slots have to move whenever the block templates
 * change. Each slot goes to the section that stands for its old one
 * (`matchReplacedSections`), and one that sat on its section's exact times
 * takes the section's new times. A slot whose section is gone is taken off the
 * crew template and counted in `removedCount`. It is never moved to another
 * section.
 */
export function remapShiftTemplates(
  previousBlockTemplates: EventSeriesBlockTemplate[] | undefined,
  nextBlockTemplates: EventSeriesBlockTemplate[],
  shiftTemplates: EventSeriesShiftTemplate[] | undefined,
): { shiftTemplates: EventSeriesShiftTemplate[] | undefined; removedCount: number } {
  if (!shiftTemplates || shiftTemplates.length === 0 || !previousBlockTemplates) {
    return { shiftTemplates, removedCount: 0 };
  }
  const previous = sortedBlockTemplates(previousBlockTemplates);
  const next = sortedBlockTemplates(nextBlockTemplates);
  const counterparts = matchReplacedSections(previous.map(asSection), next.map(asSection));
  const remapped = shiftTemplates.flatMap((slot) => {
    const blockTemplateIndex = counterparts[slot.blockTemplateIndex];
    if (blockTemplateIndex === undefined) return [];
    const from = previous[slot.blockTemplateIndex]!;
    const to = next[blockTemplateIndex]!;
    const followsSection = slot.offsetMs === from.offsetMs && slot.durationMs === from.durationMs;
    return [
      {
        ...slot,
        blockTemplateIndex,
        ...(followsSection ? { offsetMs: to.offsetMs, durationMs: to.durationMs } : {}),
      },
    ];
  });
  return { shiftTemplates: remapped, removedCount: shiftTemplates.length - remapped.length };
}
