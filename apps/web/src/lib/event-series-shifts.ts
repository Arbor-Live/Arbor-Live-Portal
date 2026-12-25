import { remapCrewSlots, repairCrewSlotSections } from "@arbor/format";
import type { SeriesBlockTemplate } from "@/lib/event-series-schedule";

export type SeriesShiftTemplate = {
  role: string;
  blockTemplateIndex: number;
  offsetMs: number;
  durationMs: number;
  estimatedHourlyRateUsd?: number;
  notes?: string;
};

export type SeriesShiftTemplateDraft = {
  clientId: string;
  role: string;
  blockTemplateIndex: number;
  offsetMs: number;
  durationMs: number;
  estimatedHourlyRateUsd: string;
  notes: string;
};

export function sortedBlockTemplateOptions(blockTemplates: SeriesBlockTemplate[]) {
  return blockTemplates
    .slice()
    .sort((a, b) => a.offsetMs - b.offsetMs)
    .map((template, index) => ({
      index,
      label: template.label || `Block ${index + 1}`,
      blockType: template.blockType,
      offsetMs: template.offsetMs,
      durationMs: template.durationMs,
    }));
}

/**
 * Drafts of the saved crew template, each slot under the section it was made
 * for (templates saved before slots followed their sections can carry stale
 * section numbers).
 */
export function shiftTemplatesToDrafts(
  templates: SeriesShiftTemplate[],
  defaultHourlyRateUsd?: number,
  blockTemplates: SeriesBlockTemplate[] = [],
): SeriesShiftTemplateDraft[] {
  return repairCrewSlotSections(blockTemplates, templates).map((template, index) => ({
    clientId: `shift-template-${index}`,
    role: template.role,
    blockTemplateIndex: template.blockTemplateIndex,
    offsetMs: template.offsetMs,
    durationMs: template.durationMs,
    estimatedHourlyRateUsd:
      template.estimatedHourlyRateUsd !== undefined
        ? String(template.estimatedHourlyRateUsd)
        : defaultHourlyRateUsd !== undefined
          ? String(defaultHourlyRateUsd)
          : "",
    notes: template.notes ?? "",
  }));
}

/**
 * An unsaved crew template draft after the group's sections changed under it:
 * each slot stays on its section, and a slot whose section is gone goes too.
 */
export function carryShiftDraftsToSections(
  drafts: SeriesShiftTemplateDraft[],
  madeAgainst: SeriesBlockTemplate[],
  sections: SeriesBlockTemplate[],
): SeriesShiftTemplateDraft[] {
  return remapCrewSlots(madeAgainst, sections, drafts).slots;
}

export function shiftDraftsToTemplates(
  drafts: SeriesShiftTemplateDraft[],
  blockTemplates?: SeriesBlockTemplate[],
): SeriesShiftTemplate[] {
  const blockOptions = blockTemplates ? sortedBlockTemplateOptions(blockTemplates) : [];
  return drafts.map((draft) => {
    const block = blockOptions.find((option) => option.index === draft.blockTemplateIndex);
    const role = draft.role.trim() || block?.label || "Crew";
    return {
      role,
      blockTemplateIndex: draft.blockTemplateIndex,
      offsetMs: draft.offsetMs,
      durationMs: Math.max(draft.durationMs, 15 * 60 * 1000),
      estimatedHourlyRateUsd: draft.estimatedHourlyRateUsd.trim()
        ? Number(draft.estimatedHourlyRateUsd)
        : undefined,
      notes: draft.notes.trim() ? draft.notes.trim() : undefined,
    };
  });
}

export function createShiftDraftForBlock(args: {
  blockTemplateIndex: number;
  block: { offsetMs: number; durationMs: number; label: string; blockType: string };
  defaultHourlyRateUsd?: number;
  clientId: string;
}): SeriesShiftTemplateDraft {
  return {
    clientId: args.clientId,
    role: args.block.label || args.block.blockType,
    blockTemplateIndex: args.blockTemplateIndex,
    offsetMs: args.block.offsetMs,
    durationMs: args.block.durationMs,
    estimatedHourlyRateUsd:
      args.defaultHourlyRateUsd !== undefined ? String(args.defaultHourlyRateUsd) : "",
    notes: "",
  };
}

export function formatOffsetHours(offsetMs: number) {
  const hours = offsetMs / 3_600_000;
  if (Math.abs(hours) < 1) return `${Math.round(offsetMs / 60_000)}m from start`;
  return `${hours.toFixed(1)}h from start`;
}

export function formatDurationHours(durationMs: number) {
  const hours = durationMs / 3_600_000;
  if (hours < 1) return `${Math.round(durationMs / 60_000)}m`;
  return `${hours.toFixed(1)}h`;
}

export function estimatedShiftCostUsd(
  draft: SeriesShiftTemplateDraft,
  defaultHourlyRateUsd?: number,
) {
  const explicit = draft.estimatedHourlyRateUsd.trim()
    ? Number(draft.estimatedHourlyRateUsd)
    : undefined;
  const rate =
    explicit !== undefined && Number.isFinite(explicit) && explicit > 0
      ? explicit
      : defaultHourlyRateUsd !== undefined && defaultHourlyRateUsd > 0
        ? defaultHourlyRateUsd
        : 0;
  if (rate <= 0) return 0;
  const hours = draft.durationMs / 3_600_000;
  return Math.round(rate * hours * 100) / 100;
}

export function totalEstimatedShiftCostUsd(
  drafts: SeriesShiftTemplateDraft[],
  defaultHourlyRateUsd?: number,
) {
  return drafts.reduce((sum, draft) => sum + estimatedShiftCostUsd(draft, defaultHourlyRateUsd), 0);
}
