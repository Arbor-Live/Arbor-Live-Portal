import {
  matchSections,
  repairCrewSlotSections,
  occurrenceEndAtFromAnchor,
  occurrenceStartAt,
  addPacificWeeks,
  pacificDateKey,
  PORTAL_TIMEZONE,
} from "@arbor/format";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { crewCostNeighborEventIds, syncEventCrewCostUsd } from "./crewCost";
import { isShiftFilled, isTraineeShift } from "./crewShiftKinds";
import { appError } from "./errors";
import { detachInvoiceFromAdditionalLinks } from "./eventInvoiceLinks";
import {
  normalizeEventStatus,
  syncEventStatusForLinkedInvoice,
  type EventStatus,
} from "./eventStatus";
import {
  hasPendingInquiry,
  MAX_INQUIRIES_CHECKED,
  MAX_OCCURRENCE_ACTS,
  MAX_OCCURRENCE_POSITIONS,
  planPositionTemplateApplication,
  positionWindowFromTemplate,
  type EventSeriesPositionTemplate,
} from "./eventSeriesPositions";
import { artistTypesOf } from "./artistNeedTypes";
import { removePositionRow } from "./positionRows";
import { isActBlock, syncNeedBlocks } from "./runOfShow";
import { isSectionBlockType, type ScheduleBlockType } from "./scheduleBlockTypes";
import { isMultiDayGroup } from "./eventGroupKind";
import { listGroupDays, selectDaysInScope, type GroupApplyScope } from "./eventGroupDays";
import { formatPacificShortDate } from "./bookingDayLoad";

export const EVENT_TIMEZONE = PORTAL_TIMEZONE;

export type EventSeriesBlockTemplate = {
  blockType: ScheduleBlockType;
  label: string;
  dayIndex: number;
  offsetMs: number;
  durationMs: number;
  notes?: string;
};

export type EventSeriesShiftTemplate = {
  role: string;
  blockTemplateIndex: number;
  offsetMs: number;
  durationMs: number;
  hours?: number;
  estimatedHourlyRateUsd?: number;
  notes?: string;
};

function hoursBetween(start: number, end: number) {
  return Number(((end - start) / 3_600_000).toFixed(2));
}

export async function resolveDefaultCrewHourlyRateUsd(ctx: MutationCtx) {
  const settings = await ctx.db
    .query("invoiceSettings")
    .withIndex("by_key", (q) => q.eq("key", "default"))
    .unique();
  const normal = settings?.crewNormalRateUsd;
  const lead = settings?.crewLeadRateUsd ?? settings?.crewOtRateUsd;
  const rates = [normal, lead].filter(
    (rate): rate is number => rate !== undefined && Number.isFinite(rate) && rate > 0,
  );
  if (rates.length === 0) return undefined;
  return Math.round((rates.reduce((sum, rate) => sum + rate, 0) / rates.length) * 100) / 100;
}

export function sortedBlockTemplates(templates: EventSeriesBlockTemplate[]) {
  return templates.slice().sort((a, b) => a.offsetMs - b.offsetMs);
}

type DayBlock = Pick<
  Doc<"eventScheduleBlocks">,
  "_id" | "blockType" | "label" | "startsAt" | "endsAt"
>;

/**
 * Which of a day's blocks stands for each block template, keyed by the
 * template's place in offset order (what `blockTemplateIndex` refers to).
 * Paired by `matchSections` without its guessing rounds: a block stands for a
 * template only by name and times, by name, or by times. Each block is claimed
 * once, so two sections that start together are told apart. A template with no
 * such block on the day has no entry.
 */
export function blockIdsByTemplateIndex(
  blocks: readonly DayBlock[],
  blockTemplates: EventSeriesBlockTemplate[] | undefined,
  occurrenceStartAt: number,
) {
  const byIndex = new Map<number, Id<"eventScheduleBlocks">>();
  if (!blockTemplates || blockTemplates.length === 0) return byIndex;
  const templateSections = sortedBlockTemplates(blockTemplates).map((template) => ({
    blockType: template.blockType,
    label: template.label,
    startsAt: occurrenceStartAt + template.offsetMs,
    endsAt: occurrenceStartAt + template.offsetMs + template.durationMs,
  }));
  const sortedBlocks = blocks.slice().sort((a, b) => a.startsAt - b.startsAt);
  matchSections(templateSections, sortedBlocks, { exactOnly: true }).forEach(
    (counterpart, index) => {
      if (counterpart !== undefined) byIndex.set(index, sortedBlocks[counterpart]!._id);
    },
  );
  return byIndex;
}

/**
 * Capture shifts attached to matching block templates, ordered by start time,
 * with millisecond offsets from occurrence start. Trainees are always skipped;
 * assigned shifts are skipped unless `copyingDay` is enabled (see `options`).
 * Returns no templates when block templates are absent or no shifts match.
 */
export function shiftsToTemplates(
  shifts: Array<{
    role: string;
    scheduleBlockId?: Id<"eventScheduleBlocks">;
    userId?: string;
    crewApplicationId?: unknown;
    startsAt: number;
    endsAt: number;
    hours?: number;
    timesOverridden?: boolean;
    estimatedHourlyRateUsd?: number;
    notes?: string;
  }>,
  blocks: readonly DayBlock[],
  blockTemplates: EventSeriesBlockTemplate[] | undefined,
  occurrenceStartAt: number,
  /**
   * Copying a day: also capture staffed shifts as open slots (the day's crew
   * shape, never its people) and their billed hours. Imports take only open
   * slots, sized by their times, like the crew editor.
   */
  options: { copyingDay?: boolean } = {},
): EventSeriesShiftTemplate[] {
  if (!blockTemplates || blockTemplates.length === 0) return [];
  const blockIdToIndex = new Map<Id<"eventScheduleBlocks">, number>();
  const blockIds = blockIdsByTemplateIndex(blocks, blockTemplates, occurrenceStartAt);
  for (const [index, blockId] of blockIds.entries()) {
    blockIdToIndex.set(blockId, index);
  }

  return shifts
    // Trainees shadow one day; they're never part of the crew shape.
    .filter((shift) => !isTraineeShift(shift))
    .filter((shift) => options.copyingDay || !shift.userId?.trim())
    .slice()
    .sort((a, b) => a.startsAt - b.startsAt)
    .flatMap((shift) => {
      if (!shift.scheduleBlockId) return [];
      const blockTemplateIndex = blockIdToIndex.get(shift.scheduleBlockId);
      if (blockTemplateIndex === undefined) return [];
      return [
        {
          role: shift.role,
          blockTemplateIndex,
          offsetMs: shift.startsAt - occurrenceStartAt,
          durationMs: shift.endsAt - shift.startsAt,
          hours:
            options.copyingDay &&
            shift.hours !== undefined &&
            shift.hours > 0 &&
            shift.hours !== hoursBetween(shift.startsAt, shift.endsAt)
              ? shift.hours
              : undefined,
          estimatedHourlyRateUsd: shift.estimatedHourlyRateUsd,
          notes: shift.notes,
        },
      ];
    });
}

/**
 * Add open crew slots at millisecond offsets from occurrence start. A slot an
 * assigned shift already fills is not added, so re-applying never puts an open
 * duplicate next to staffed crew. A staffed shift fills a slot of its role, each
 * shift once, in three rounds over all slots: on the slot's section at its
 * exact times, then at its exact times, then on its section. Times come before
 * the section alone because series saved before crew slots followed their
 * sections (`remapCrewSlots`) can point a slot at the wrong section, and
 * someone else may be on that one. The section alone still counts, for a slot
 * whose stored times went stale when its section moved. Slots are put back on
 * their sections first (`repairCrewSlotSections`), so such a series applies
 * correctly even if its Run of Show template is never saved again.
 *
 * Matching reads at most 500 shifts and 500 blocks. Existing open slots are
 * not deduplicated. A positive template rate takes precedence over the default;
 * Billed hours use the template override or the duration in hours, rounded to
 * two decimals.
 */
export async function insertShiftsFromTemplates(
  ctx: MutationCtx,
  eventId: Id<"events">,
  occurrenceStartAt: number,
  shiftTemplates: EventSeriesShiftTemplate[] | undefined,
  blockTemplates: EventSeriesBlockTemplate[] | undefined,
  defaultHourlyRateUsd: number | undefined,
  now: number,
) {
  if (!shiftTemplates || shiftTemplates.length === 0) return;
  // Templates never include an act's soundcheck/set blocks.
  const blocks = (
    await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
      .take(500)
  ).filter((block) => !isActBlock(block));
  const blockIdByIndex = blockIdsByTemplateIndex(blocks, blockTemplates, occurrenceStartAt);

  const staffed = (
    await ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
      .take(500)
  ).filter((shift) => Boolean(shift.userId?.trim()));
  const slots = repairCrewSlotSections(blockTemplates ?? [], shiftTemplates).map((template) => {
    const startsAt = occurrenceStartAt + template.offsetMs;
    return {
      template,
      role: template.role.trim(),
      startsAt,
      endsAt: startsAt + template.durationMs,
      scheduleBlockId: blockIdByIndex.get(template.blockTemplateIndex),
    };
  });
  type Slot = (typeof slots)[number];
  type Staffed = (typeof staffed)[number];
  const onSection = (slot: Slot, shift: Staffed) =>
    slot.scheduleBlockId !== undefined && shift.scheduleBlockId === slot.scheduleBlockId;
  const atTimes = (slot: Slot, shift: Staffed) =>
    shift.startsAt === slot.startsAt && shift.endsAt === slot.endsAt;
  const rounds: Array<(slot: Slot, shift: Staffed) => boolean> = [
    (slot, shift) => onSection(slot, shift) && atTimes(slot, shift),
    atTimes,
    onSection,
  ];
  let open = slots;
  for (const fills of rounds) {
    open = open.filter((slot) => {
      const index = staffed.findIndex(
        (shift) => shift.role.trim() === slot.role && fills(slot, shift),
      );
      if (index >= 0) staffed.splice(index, 1);
      return index < 0;
    });
  }

  for (const { template, role, startsAt, endsAt, scheduleBlockId } of open) {
    const estimatedHourlyRateUsd =
      template.estimatedHourlyRateUsd !== undefined && template.estimatedHourlyRateUsd > 0
        ? template.estimatedHourlyRateUsd
        : defaultHourlyRateUsd !== undefined && defaultHourlyRateUsd > 0
          ? defaultHourlyRateUsd
          : undefined;
    await ctx.db.insert("eventCrewShifts", {
      eventId,
      scheduleBlockId,
      role,
      startsAt,
      endsAt,
      hours: template.hours ?? hoursBetween(startsAt, endsAt),
      estimatedHourlyRateUsd,
      postedToExpense: false,
      notes: template.notes?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/**
 * Delete open non-trainee slots among the first 500 shifts, then insert the
 * template slots. Assigned crew and trainees remain; absent or empty templates
 * still clear open slots. The caller must recalculate crew cost afterward.
 */
export async function replaceEmptyShiftsFromTemplates(
  ctx: MutationCtx,
  eventId: Id<"events">,
  occurrenceStartAt: number,
  shiftTemplates: EventSeriesShiftTemplate[] | undefined,
  blockTemplates: EventSeriesBlockTemplate[] | undefined,
  defaultHourlyRateUsd: number | undefined,
  now: number,
) {
  const existingShifts = await ctx.db
    .query("eventCrewShifts")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(500);
  for (const shift of existingShifts) {
    // Open staffing slots are the template's; a trainee (an applicant
    // shadowing this day) isn't a slot and stays.
    if (!shift.userId?.trim() && !isTraineeShift(shift)) {
      await ctx.db.delete(shift._id);
    }
  }
  await insertShiftsFromTemplates(
    ctx,
    eventId,
    occurrenceStartAt,
    shiftTemplates,
    blockTemplates,
    defaultHourlyRateUsd,
    now,
  );
}

export type SeriesTemplateFields = Pick<
  Doc<"eventSeries">,
  | "title"
  | "requiresShowWindow"
  | "venueId"
  | "venueName"
  | "eventType"
  | "teamsInterested"
  | "category"
  | "hostGroupId"
  | "host"
  | "additionalHostGroupIds"
  | "expectedTurnout"
  | "budgetUsd"
  | "occurrenceBandsCostUsd"
  | "occurrenceExternalRentalsCostUsd"
  | "occurrenceOtherCostUsd"
  | "dayOfLeadUserId"
  | "eventManagerUserId"
  | "operationsLeadUserId"
  | "rentalFulfillmentMode"
  | "notes"
>;

export function makePublicToken() {
  return `evt_${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
}

export function blocksToTemplates(
  blocks: Array<{
    blockType: ScheduleBlockType;
    label: string;
    dayIndex: number;
    startsAt: number;
    endsAt: number;
    notes?: string;
  }>,
  anchorStartAt: number,
): EventSeriesBlockTemplate[] {
  return blocks
    .slice()
    .sort((a, b) => a.startsAt - b.startsAt)
    .map((block) => ({
      blockType: block.blockType,
      label: block.label,
      dayIndex: block.dayIndex,
      offsetMs: block.startsAt - anchorStartAt,
      durationMs: block.endsAt - block.startsAt,
      notes: block.notes,
    }));
}

export function occurrenceEndAt(startAt: number, anchorStartAt: number, anchorEndAt: number) {
  return occurrenceEndAtFromAnchor(startAt, anchorStartAt, anchorEndAt);
}

export function spansMultipleDays(startAt: number, endAt: number) {
  return pacificDateKey(startAt) !== pacificDateKey(endAt);
}

export async function insertScheduleBlocksFromTemplates(
  ctx: MutationCtx,
  eventId: Id<"events">,
  occurrenceStartAt: number,
  templates: EventSeriesBlockTemplate[] | undefined,
  now: number,
) {
  const inserted: Array<
    Pick<Doc<"eventScheduleBlocks">, "_id" | "blockType" | "label" | "startsAt" | "endsAt">
  > = [];
  for (const template of templates ?? []) {
    const startsAt = occurrenceStartAt + template.offsetMs;
    const endsAt = startsAt + template.durationMs;
    const _id = await ctx.db.insert("eventScheduleBlocks", {
      eventId,
      blockType: template.blockType,
      label: template.label,
      dayIndex: template.dayIndex,
      startsAt,
      endsAt,
      notes: template.notes,
      createdAt: now,
      updatedAt: now,
    });
    inserted.push({ _id, blockType: template.blockType, label: template.label, startsAt, endsAt });
  }
  return inserted;
}

/**
 * Replace a day's sections with the template's, among its first 500 blocks and
 * 500 shifts. Crew move with their section: every shift on a replaced section
 * is relinked to its counterpart (`matchSections`) and takes that
 * section's times, unless its own times were customized. Its call time moves
 * by as much as its start. A shift whose section
 * has no counterpart is kept and unlinked, so the crew board shows it. When a
 * shift's times moved, crew cost is recalculated here and on the events that
 * shared its time. Acts' soundcheck/set blocks belong to the day's lineup and
 * are never touched.
 *
 * Returns how many assigned shifts are on no section once the apply is done,
 * including ones that were already unlinked.
 */
export async function replaceScheduleBlocksFromTemplates(
  ctx: MutationCtx,
  eventId: Id<"events">,
  occurrenceStartAt: number,
  templates: EventSeriesBlockTemplate[] | undefined,
  now: number,
) {
  const replaced = (
    await ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
      .take(500)
  ).filter((block) => !isActBlock(block));
  const inserted = (
    await insertScheduleBlocksFromTemplates(ctx, eventId, occurrenceStartAt, templates, now)
  ).sort((a, b) => a.startsAt - b.startsAt);
  const counterparts = matchSections(replaced, inserted);
  const nextByReplacedId = new Map(
    replaced.map((block, position) => {
      const counterpart = counterparts[position];
      return [block._id, counterpart === undefined ? undefined : inserted[counterpart]] as const;
    }),
  );
  const replacedById = new Map(replaced.map((block) => [block._id, block]));

  const shifts = await ctx.db
    .query("eventCrewShifts")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(500);
  const moves = shifts.flatMap((shift) => {
    const block = shift.scheduleBlockId ? replacedById.get(shift.scheduleBlockId) : undefined;
    if (!block) return [];
    const next = nextByReplacedId.get(block._id);
    const followsSection =
      next !== undefined &&
      !shift.timesOverridden &&
      shift.startsAt === block.startsAt &&
      shift.endsAt === block.endsAt &&
      (next.startsAt !== block.startsAt || next.endsAt !== block.endsAt);
    return [{ shift, next, followsSection }];
  });
  const shiftTimesMove = moves.some((move) => move.followsSection);
  const previousNeighborEventIds = shiftTimesMove
    ? await crewCostNeighborEventIds(ctx, eventId)
    : undefined;

  const sectionIdByShiftId = new Map(shifts.map((shift) => [shift._id, shift.scheduleBlockId]));
  for (const { shift, next, followsSection } of moves) {
    sectionIdByShiftId.set(shift._id, next?._id);
    await ctx.db.patch(shift._id, {
      scheduleBlockId: next?._id,
      ...(next && followsSection
        ? {
            startsAt: next.startsAt,
            endsAt: next.endsAt,
            hours: hoursBetween(next.startsAt, next.endsAt),
            callTime:
              shift.callTime === undefined
                ? undefined
                : shift.callTime + (next.startsAt - shift.startsAt),
          }
        : {}),
      updatedAt: now,
    });
  }
  for (const block of replaced) {
    await ctx.db.delete(block._id);
  }
  if (shiftTimesMove) {
    await syncEventCrewCostUsd(ctx, eventId, now, { previousNeighborEventIds });
  }

  const sectionIds = new Set(
    inserted.filter((block) => isSectionBlockType(block.blockType)).map((block) => block._id),
  );
  const unplacedCrewCount = shifts.filter((shift) => {
    const sectionId = sectionIdByShiftId.get(shift._id);
    return isShiftFilled(shift) && !(sectionId && sectionIds.has(sectionId));
  }).length;
  return { unplacedCrewCount };
}

/** An occurrence's positions, failing loudly past the cap rather than missing some. */
export async function listOccurrencePositions(ctx: MutationCtx, eventId: Id<"events">) {
  const slots = await ctx.db
    .query("eventArtistNeeds")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(MAX_OCCURRENCE_POSITIONS + 1);
  if (slots.length > MAX_OCCURRENCE_POSITIONS) {
    appError(
      "OCCURRENCE_POSITION_LIMIT",
      `An occurrence can have at most ${MAX_OCCURRENCE_POSITIONS} positions for templates to apply, got more.`,
    );
  }
  return slots;
}

/**
 * Positions a template apply must not move or remove: a platform act fills it,
 * an outside act is named on it, it isn't open, an artist has a submitted
 * inquiry on it (staff can set a position back to "open" while inquiries are
 * pending), or an invoice artist line stands for it.
 */
async function lockedPositionIds(
  ctx: MutationCtx,
  eventId: Id<"events">,
  slots: readonly Doc<"eventArtistNeeds">[],
) {
  const participations = await ctx.db
    .query("eventBandParticipations")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(MAX_OCCURRENCE_ACTS + 1);
  if (participations.length > MAX_OCCURRENCE_ACTS) {
    // Can't tell which positions are filled: refuse rather than risk changing one.
    appError(
      "OCCURRENCE_ACT_LIMIT",
      `An occurrence can have at most ${MAX_OCCURRENCE_ACTS} acts for templates to apply, got more.`,
    );
  }
  const locked = new Set(participations.flatMap((row) => (row.needId ? [row.needId] : [])));
  for (const slot of slots) {
    if (locked.has(slot._id)) continue;
    if (slot.externalArtistName?.trim() || slot.status !== "open") {
      locked.add(slot._id);
      continue;
    }
    const [inquiries, invoiceLine] = await Promise.all([
      ctx.db
        .query("eventArtistInquiries")
        .withIndex("by_needId", (q) => q.eq("needId", slot._id))
        .take(MAX_INQUIRIES_CHECKED + 1),
      ctx.db
        .query("invoiceLineItems")
        .withIndex("by_needId", (q) => q.eq("needId", slot._id))
        .first(),
    ]);
    if (invoiceLine || hasPendingInquiry(inquiries)) {
      locked.add(slot._id);
    }
  }
  return locked;
}

/**
 * Apply the series position templates to one occurrence: add missing open
 * template positions, move/refresh the open ones, and drop open template
 * positions whose template is gone. Locked positions (see `lockedPositionIds`)
 * are never touched.
 */
export async function applyPositionTemplates(
  ctx: MutationCtx,
  eventId: Id<"events">,
  occurrenceStartAt: number,
  templates: readonly EventSeriesPositionTemplate[],
  now: number,
): Promise<number> {
  const slots = await listOccurrencePositions(ctx, eventId);
  const lockedIds = await lockedPositionIds(ctx, eventId, slots);
  const plan = planPositionTemplateApplication(
    slots.map((slot) => ({
      _id: slot._id,
      templateKey: slot.templateKey,
      label: slot.label,
      locked: lockedIds.has(slot._id),
    })),
    templates,
  );
  const orderByKey = new Map(templates.map((template, index) => [template.templateKey, index]));

  for (const needId of plan.removeIds) {
    await removePositionRow(ctx, needId);
  }
  for (const { needId, templateKey } of plan.stampKeys) {
    await ctx.db.patch(needId, { templateKey, updatedAt: now });
  }

  for (const action of plan.actions) {
    const template = action.template;
    const window = positionWindowFromTemplate(template, occurrenceStartAt);
    const fields = {
      templateKey: template.templateKey,
      sortOrder: orderByKey.get(template.templateKey) ?? 0,
      label: template.label.trim() || undefined,
      artistTypes: artistTypesOf(template),
      genres: template.genres?.trim() || undefined,
      ...window,
    };
    if (action.kind === "insert") {
      const needId = await ctx.db.insert("eventArtistNeeds", {
        eventId,
        status: "open",
        ...fields,
        createdAt: now,
        updatedAt: now,
      });
      await syncNeedBlocks(ctx, needId);
      continue;
    }
    const existing = await ctx.db.get(action.needId);
    if (!existing) continue;
    // `replace` (not `patch`) so a template that dropped a set/soundcheck
    // window actually clears the stored times.
    const next: Doc<"eventArtistNeeds"> = { ...existing, ...fields, updatedAt: now };
    delete next.artistType;
    delete next.setStartsAt;
    delete next.setEndsAt;
    delete next.soundcheckStartsAt;
    delete next.soundcheckEndsAt;
    Object.assign(next, window);
    await ctx.db.replace(action.needId, next);
    await syncNeedBlocks(ctx, action.needId);
  }

  return plan.actions.length + plan.removeIds.length + plan.stampKeys.length;
}

export async function materializeOccurrence(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  occurrenceIndex: number,
  startAt: number,
  now: number,
): Promise<Id<"events">> {
  const endAt = occurrenceEndAt(startAt, series.anchorStartAt, series.anchorEndAt);
  const eventId = await ctx.db.insert("events", {
    title: isMultiDayGroup(series) ? multiDayTitle(series.title, startAt) : series.title,
    status: "tentative",
    visibility: "public",
    invoiceId: series.invoiceId,
    seriesId: series._id,
    occurrenceIndex,
    seriesDetached: false,
    startAt,
    endAt,
    timezone: series.timezone,
    spansMultipleDays: spansMultipleDays(startAt, endAt),
    setupOnly: false,
    strikeOnly: false,
    requiresShowWindow: series.requiresShowWindow,
    venueId: series.venueId,
    venueName: series.venueName,
    eventType: series.eventType,
    teamsInterested: series.teamsInterested,
    category: series.category,
    hostGroupId: series.hostGroupId,
    host: series.host,
    additionalHostGroupIds: series.additionalHostGroupIds,
    expectedTurnout: series.expectedTurnout,
    budgetUsd: series.budgetUsd,
    externalRentalsCostUsd: series.occurrenceExternalRentalsCostUsd,
    otherCostUsd: series.occurrenceOtherCostUsd,
    crewCostUsd: series.occurrenceBudgetCrewCostUsd,
    dayOfLeadUserId: series.dayOfLeadUserId,
    eventManagerUserId: series.eventManagerUserId,
    operationsLeadUserId: series.operationsLeadUserId,
    rentalFulfillmentMode: series.rentalFulfillmentMode,
    notes: series.notes,
    createdAt: now,
    updatedAt: now,
    publicToken: makePublicToken(),
  });
  await insertScheduleBlocksFromTemplates(
    ctx,
    eventId,
    startAt,
    series.blockTemplates ?? undefined,
    now,
  );
  await insertShiftsFromTemplates(
    ctx,
    eventId,
    startAt,
    series.shiftTemplates ?? undefined,
    series.blockTemplates ?? undefined,
    await resolveDefaultCrewHourlyRateUsd(ctx),
    now,
  );
  if (series.shiftTemplates && series.shiftTemplates.length > 0) {
    await syncEventCrewCostUsd(ctx, eventId, now);
  }
  await applyPositionTemplates(ctx, eventId, startAt, series.positionTemplates ?? [], now);
  if (series.invoiceId) {
    await syncEventStatusForLinkedInvoice(ctx, eventId, series.invoiceId, "tentative");
  }
  return eventId;
}

/**
 * Fields every day of a group shares. A multi-day booking's days keep their
 * own title (dated), times and per-day costs, so only these propagate there.
 */
const SHARED_DAY_FIELDS = [
  "venueId",
  "venueName",
  "eventType",
  "teamsInterested",
  "category",
  "hostGroupId",
  "host",
  "additionalHostGroupIds",
  "expectedTurnout",
  "dayOfLeadUserId",
  "eventManagerUserId",
  "operationsLeadUserId",
  "rentalFulfillmentMode",
  "requiresShowWindow",
] as const satisfies ReadonlyArray<keyof Doc<"events"> & keyof Doc<"eventSeries">>;

export type SharedDayField = (typeof SHARED_DAY_FIELDS)[number];
type SharedDayFields = Pick<Doc<"events">, SharedDayField>;

/** The shared fields an event edit touched (args carry only what changed). */
export function editedSharedDayFields(args: Partial<Record<string, unknown>>): SharedDayField[] {
  const edited = new Set(SHARED_DAY_FIELDS.filter((field) => args[field] !== undefined));
  // The venue and host names follow their links.
  if (edited.has("venueId")) edited.add("venueName");
  if (edited.has("hostGroupId")) edited.add("host");
  return SHARED_DAY_FIELDS.filter((field) => edited.has(field));
}

function pickSharedDayFields(source: Partial<SharedDayFields>): Partial<SharedDayFields> {
  const out: Partial<SharedDayFields> = {};
  for (const field of SHARED_DAY_FIELDS) {
    if (field in source) Object.assign(out, { [field]: source[field] });
  }
  return out;
}

export function buildSharedDayPatchFromGroup(group: Doc<"eventSeries">): Partial<Doc<"events">> {
  return pickSharedDayFields(group);
}

/**
 * Copy the shared fields from `source` onto `target`, dropping any the source
 * doesn't have (for `replace`, so a cleared venue or lead clears everywhere).
 */
export function withSharedDayFields<T extends Partial<SharedDayFields>>(
  target: T,
  source: Partial<SharedDayFields>,
  fields: readonly SharedDayField[] = SHARED_DAY_FIELDS,
): T {
  const next = { ...target };
  for (const field of fields) {
    const value = source[field];
    if (value === undefined) delete next[field];
    else Object.assign(next, { [field]: value });
  }
  return next;
}

/**
 * Multi-day "all days / this day and later" edit: the shared fields this edit
 * touched (`fields`) become the group's and reach the other days in scope, as
 * the edited day now has them (so a clear clears). Everything else on those
 * days — other shared fields, title, times, costs — stays; `overrides` carries
 * status/visibility only when the edit set them.
 */
export async function propagateSharedDayFields(
  ctx: MutationCtx,
  groupId: Id<"eventSeries">,
  sourceDay: Doc<"events">,
  scope: SeriesEditScope,
  now: number,
  overrides: SeriesOverviewOverride,
  fields: readonly SharedDayField[],
): Promise<SeriesOverviewAffectedOccurrence[]> {
  const group = await ctx.db.get(groupId);
  if (!group) throw new Error("Event group not found.");
  if (
    fields.length === 0 &&
    overrides.status === undefined &&
    overrides.visibility === undefined &&
    overrides.needsCart === undefined
  ) {
    return [];
  }
  await ctx.db.replace(groupId, {
    ...withSharedDayFields(group, sourceDay, fields),
    updatedAt: now,
  });
  const days = selectDaysInScope(
    await listGroupDays(ctx, groupId),
    scope,
    sourceDay.occurrenceIndex ?? 0,
    now,
  ).filter((day) => day._id !== sourceDay._id);
  const affected: SeriesOverviewAffectedOccurrence[] = [];
  for (const day of days) {
    const next = withSharedDayFields({ ...day, ...overrides }, sourceDay, fields);
    await ctx.db.replace(day._id, { ...next, updatedAt: now });
    affected.push({
      id: day._id,
      prevStatus: day.status,
      nextStatus: normalizeEventStatus(next.status),
      invoiceId: day.invoiceId,
    });
  }
  return affected;
}

/** Where a group day starts: recurring days follow the rule; multi-day days are their own. */
export function groupDayStartAt(
  group: Doc<"eventSeries">,
  day: Pick<Doc<"events">, "startAt" | "occurrenceIndex">,
) {
  if (isMultiDayGroup(group) || group.intervalWeeks === undefined) return day.startAt;
  return occurrenceStartAt(group.anchorStartAt, day.occurrenceIndex ?? 0, group.intervalWeeks);
}

/** A multi-day booking's day title: "<group> — <short date>". */
export function multiDayTitle(groupTitle: string, startAt: number) {
  return `${groupTitle} — ${formatPacificShortDate(pacificDateKey(startAt))}`;
}

/**
 * Build shared-field updates for a multi-day booking, preserving day-specific
 * title, times, and costs. Recurring groups also supply those fields and derive
 * the end time from their anchor window and `startAt` (Unix milliseconds).
 */
export function buildEventPatchFromSeriesTemplate(
  series: Doc<"eventSeries">,
  startAt: number,
): Partial<Doc<"events">> {
  if (isMultiDayGroup(series)) return buildSharedDayPatchFromGroup(series);
  const endAt = occurrenceEndAt(startAt, series.anchorStartAt, series.anchorEndAt);
  return {
    title: series.title,
    venueId: series.venueId,
    venueName: series.venueName,
    eventType: series.eventType,
    teamsInterested: series.teamsInterested,
    category: series.category,
    hostGroupId: series.hostGroupId,
    host: series.host,
    additionalHostGroupIds: series.additionalHostGroupIds,
    expectedTurnout: series.expectedTurnout,
    budgetUsd: series.budgetUsd,
    externalRentalsCostUsd: series.occurrenceExternalRentalsCostUsd,
    otherCostUsd: series.occurrenceOtherCostUsd,
    dayOfLeadUserId: series.dayOfLeadUserId,
    eventManagerUserId: series.eventManagerUserId,
    operationsLeadUserId: series.operationsLeadUserId,
    rentalFulfillmentMode: series.rentalFulfillmentMode,
    notes: series.notes,
    requiresShowWindow: series.requiresShowWindow,
    startAt,
    endAt,
    spansMultipleDays: spansMultipleDays(startAt, endAt),
    timezone: series.timezone,
  };
}

export type SeriesEditScope = GroupApplyScope;

export async function propagateInvoiceIdToSeriesOccurrences(
  ctx: MutationCtx,
  seriesId: Id<"eventSeries">,
  invoiceId: Id<"invoices"> | undefined,
  referenceOccurrenceIndex: number,
  scope: SeriesEditScope,
  now: number,
) {
  const occurrences = selectDaysInScope(
    await listGroupDays(ctx, seriesId),
    scope,
    referenceOccurrenceIndex,
    now,
  );

  for (const occurrence of occurrences) {

    await ctx.db.patch(occurrence._id, { invoiceId, updatedAt: now });
    if (invoiceId) {
      await detachInvoiceFromAdditionalLinks(ctx, occurrence._id, invoiceId);
      await syncEventStatusForLinkedInvoice(ctx, occurrence._id, invoiceId, occurrence.status);
    }
  }
}
export type SeriesOverviewOverride = {
  status?: EventStatus;
  visibility?: "public" | "internal" | "informational";
  otPremium?: boolean;
  needsCart?: boolean;
  crewCostBufferPercent?: number;
};

export type SeriesOverviewAffectedOccurrence = {
  id: Id<"events">;
  prevStatus: string;
  /** The day's own status after the edit, when it can differ from the edited day's. */
  nextStatus?: EventStatus;
  invoiceId: Id<"invoices"> | undefined;
};

export async function propagateOverviewToSeriesOccurrences(
  ctx: MutationCtx,
  series: Doc<"eventSeries">,
  referenceOccurrenceIndex: number,
  scope: SeriesEditScope,
  now: number,
  overrides?: SeriesOverviewOverride,
): Promise<SeriesOverviewAffectedOccurrence[]> {
  const occurrences = selectDaysInScope(
    await listGroupDays(ctx, series._id),
    scope,
    referenceOccurrenceIndex,
    now,
  );

  const affected: SeriesOverviewAffectedOccurrence[] = [];

  for (const occurrence of occurrences) {

    const patch = buildEventPatchFromSeriesTemplate(series, groupDayStartAt(series, occurrence));
    await ctx.db.patch(occurrence._id, { ...patch, ...overrides, updatedAt: now });
    affected.push({
      id: occurrence._id,
      prevStatus: occurrence.status,
      invoiceId: occurrence.invoiceId,
    });
  }

  return affected;
}
