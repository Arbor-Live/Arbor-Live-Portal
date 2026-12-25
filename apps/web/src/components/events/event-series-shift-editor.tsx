"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { api, type Id } from "@/lib/convex-api";
import { FormSaveBar } from "@/components/forms";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/inventory/searchable-select";
import { useConfirmCrewTimes } from "@/components/events/crew-time-changes";
import { SaveCalledOffError, useConvexForm } from "@/hooks/use-convex-form";
import { applyWithCrewTimes } from "@/lib/crew-time-changes";
import type { TimelineBlockDraft } from "@/components/events/event-timeline-scheduler";
import { RunOfShowEditor } from "@/components/events/workspace/run-of-show/run-of-show-editor";
import type { RunOfShowAct } from "@/lib/run-of-show";
import { isSectionBlockType } from "@/lib/schedule-block-types";
import {
  templatesToTimelineDrafts,
  type SeriesBlockTemplate,
} from "@/lib/event-series-schedule";
import {
  createShiftDraftForBlock,
  formatDurationHours,
  formatOffsetHours,
  carryShiftDraftsToSections,
  shiftDraftsToTemplates,
  shiftTemplatesToDrafts,
  sortedBlockTemplateOptions,
  totalEstimatedShiftCostUsd,
  type SeriesShiftTemplate,
  type SeriesShiftTemplateDraft,
} from "@/lib/event-series-shifts";
import {
  seriesShiftEditorSchema,
  type SeriesShiftEditorFormValues,
} from "@/lib/validations/event";
import { GroupApplyScopeFields } from "@/components/events/group-apply-scope-fields";
import {
  formatOccurrencePreview,
  groupDayLabel,
  groupDayNoun,
  setupApplyOutcome,
  type EventGroupKind,
} from "@/lib/event-series";
import { averageCrewHourlyRateUsd } from "@/lib/crew-rates";
import { formatUsd } from "@/lib/format";
import { notify } from "@/lib/notify";

type EventSeriesShiftEditorProps = {
  seriesId: Id<"eventSeries">;
  kind?: EventGroupKind;
  anchorStartAt: number;
  anchorEndAt: number;
  eventType?: string;
  rentalFulfillmentMode?: "delivery" | "will_call" | "pickup";
  blockTemplates?: SeriesBlockTemplate[];
  shiftTemplates?: SeriesShiftTemplate[];
  occurrences: Array<{ _id: Id<"events">; occurrenceIndex?: number; startAt: number }>;
  onMessage: (message: string) => void;
  /** Reports unsaved edits (the group page marks the tab). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Drop the card chrome when nested inside another section (the invoice Crew group). */
  embedded?: boolean;
  onShiftDraftsChange?: (drafts: SeriesShiftTemplateDraft[]) => void;
  title?: string;
  description?: string;
  billableOccurrenceCount?: number;
  /** For people who can't edit the group: the slots, without rates, notes or costs. */
  readOnly?: boolean;
};

function normalizeEventType(value: string | undefined) {
  if (value === "Dry Rental") return "Dry Hire" as const;
  if (
    value === "Crewed Event" ||
    value === "Rental with Crew" ||
    value === "Dry Hire" ||
    value === "Services Only"
  ) {
    return value;
  }
  return "Crewed Event" as const;
}

const NO_ACTS: RunOfShowAct[] = [];
const noActName = () => undefined;
const noSwaps = () => undefined;

function blocksFromTemplates(
  blockTemplates: SeriesBlockTemplate[] | undefined,
  anchorStartAt: number,
): TimelineBlockDraft[] {
  return templatesToTimelineDrafts(blockTemplates ?? [], anchorStartAt).map((block, index) => ({
    ...block,
    clientId: block.clientId ?? `template-${index}`,
  }));
}

const EMBEDDED_CARD =
  "gap-3 bg-transparent py-0 ring-0 *:data-[slot=card-content]:px-0 *:data-[slot=card-header]:px-0";

export function EventSeriesShiftEditor({
  onDirtyChange,
  seriesId,
  kind = "recurring",
  anchorStartAt,
  eventType,
  blockTemplates,
  shiftTemplates,
  occurrences,
  onMessage,
  onShiftDraftsChange,
  title,
  description,
  billableOccurrenceCount = 1,
  embedded = false,
  readOnly = false,
}: EventSeriesShiftEditorProps) {
  const cardClassName = embedded ? EMBEDDED_CARD : undefined;
  const cardTitle = title ?? (kind === "multi_day" ? "Booking crew template" : "Series crew shift template");
  const cardDescription =
    description ??
    `Define open crew slots once for cost estimation. Applying syncs the Run of Show sections and replaces open slots on the selected ${groupDayNoun(kind, true)}; staffed shifts stay on their sections.`;
  const invoiceSettings = useQuery(api.invoiceSettings.get, {});
  const convex = useConvex();
  const confirmCrewTimes = useConfirmCrewTimes();
  const regenerateShifts = useMutation(api.eventSeries.regenerateFutureShifts);
  const importShifts = useMutation(api.eventSeries.importShiftsFromOccurrence);
  const localShiftCounterRef = useRef(0);
  const [shiftsOverride, setShiftsOverride] = useState<SeriesShiftTemplateDraft[] | null>(null);
  // The draft that was last saved. A draft is unsaved unless it is that one, so
  // an edit made while a save is running stays unsaved.
  const [savedOverride, setSavedOverride] = useState<SeriesShiftTemplateDraft[] | null>(null);
  const shiftsDirty = shiftsOverride !== null && shiftsOverride !== savedOverride;

  const form = useConvexForm<SeriesShiftEditorFormValues>({
    schema: seriesShiftEditorSchema,
    defaultValues: {
      applyScope: "all",
      fromOccurrenceIndex: "0",
      importOccurrenceId: "",
    },
    mode: "onChange",
  });

  const resolvedEventType = normalizeEventType(eventType);
  const hideSchedule = resolvedEventType === "Services Only";
  const defaultHourlyRateUsd = averageCrewHourlyRateUsd({
    normalRateUsd: invoiceSettings?.crewNormalRateUsd,
    leadRateUsd: invoiceSettings?.crewLeadRateUsd ?? invoiceSettings?.crewOtRateUsd,
  });
  const defaultRatePlaceholder =
    defaultHourlyRateUsd !== undefined ? formatUsd(defaultHourlyRateUsd) : "From crew rates";

  const blockOptions = useMemo(
    () => sortedBlockTemplateOptions(blockTemplates ?? []),
    [blockTemplates],
  );

  const timelineBlocks = useMemo(
    () => blocksFromTemplates(blockTemplates, anchorStartAt),
    [blockTemplates, anchorStartAt],
  );

  // Keyed on content, not identity: the series query re-runs on any occurrence
  // change and must not wipe unsaved edits.
  const shiftTemplatesSignature = JSON.stringify(shiftTemplates ?? []);
  const blockTemplatesSignature = JSON.stringify(blockTemplates ?? []);
  const initialShifts = useMemo(
    () =>
      shiftTemplatesToDrafts(
        JSON.parse(shiftTemplatesSignature) as SeriesShiftTemplate[],
        undefined,
        JSON.parse(blockTemplatesSignature) as SeriesBlockTemplate[],
      ),
    [shiftTemplatesSignature, blockTemplatesSignature],
  );

  // Adjusting state in response to a prop change, during render rather than in
  // an effect. A slot names its section by number, so when the sections change
  // (a Run of Show template save, an import, a colleague's edit) the draft is
  // carried onto the new sections.
  const [draftSectionsSignature, setDraftSectionsSignature] = useState(blockTemplatesSignature);
  if (blockTemplatesSignature !== draftSectionsSignature) {
    setDraftSectionsSignature(blockTemplatesSignature);
    if (shiftsDirty && shiftsOverride) {
      setShiftsOverride(
        carryShiftDraftsToSections(
          shiftsOverride,
          JSON.parse(draftSectionsSignature) as SeriesBlockTemplate[],
          blockTemplates ?? [],
        ),
      );
    }
  }
  // The saved template changed: follow it, unless there are unsaved edits,
  // which stay until they are saved or discarded.
  const [syncedInitialShifts, setSyncedInitialShifts] = useState(initialShifts);
  if (initialShifts !== syncedInitialShifts) {
    setSyncedInitialShifts(initialShifts);
    if (!shiftsDirty) setShiftsOverride(null);
  }
  const shifts = shiftsOverride ?? initialShifts;

  // Crew work sections; a block that already has shifts stays listed so none are hidden.
  const crewBlockOptions = blockOptions.filter(
    (block) =>
      isSectionBlockType(block.blockType) ||
      shifts.some((shift) => shift.blockTemplateIndex === block.index),
  );

  useEffect(() => {
    if (form.formState.isDirty) return;
    form.reset({
      applyScope: "all",
      fromOccurrenceIndex: "0",
      importOccurrenceId: "",
    });
  }, [initialShifts, form]);

  useEffect(() => {
    onShiftDraftsChange?.(shifts);
  }, [shifts, onShiftDraftsChange]);

  const occurrenceOptions = useMemo(
    () =>
      occurrences.map((row, position) => ({
        value: row._id,
        label: `${groupDayLabel(kind, position)} · ${formatOccurrencePreview(row.startAt)}`,
      })),
    [kind, occurrences],
  );

  const estimatedPerOccurrence = useMemo(
    () => totalEstimatedShiftCostUsd(shifts, defaultHourlyRateUsd),
    [shifts, defaultHourlyRateUsd],
  );
  const estimatedSeriesTotal = estimatedPerOccurrence * Math.max(1, billableOccurrenceCount);
  const isDirty = form.formState.isDirty || shiftsDirty;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  function updateShift(clientId: string, patch: Partial<SeriesShiftTemplateDraft>) {
    setShiftsOverride(shifts.map((row) => (row.clientId === clientId ? { ...row, ...patch } : row)));
  }

  function removeShift(clientId: string) {
    setShiftsOverride(shifts.filter((row) => row.clientId !== clientId));
  }

  function addShiftForBlock(blockTemplateIndex: number) {
    const block = blockOptions.find((option) => option.index === blockTemplateIndex);
    if (!block) return;
    setShiftsOverride([
      ...shifts,
      createShiftDraftForBlock({
        blockTemplateIndex,
        block,
        clientId: `local-shift-${(localShiftCounterRef.current += 1)}`,
      }),
    ]);
  }

  async function applyTemplate(values: SeriesShiftEditorFormValues) {
    if (shifts.length === 0) {
      throw new Error("Add at least one empty crew shift to the series template.");
    }
    if (blockOptions.length === 0) {
      throw new Error("Save schedule block templates before applying crew shift templates.");
    }
    const templates = shiftDraftsToTemplates(shifts, blockTemplates);
    if (templates.length === 0) {
      throw new Error("Add at least one crew shift to the series template.");
    }
    const parsedFromIndex = Number(values.fromOccurrenceIndex);
    if (!Number.isFinite(parsedFromIndex) || parsedFromIndex < 0) {
      throw new Error(`Pick a ${groupDayNoun(kind)} to apply from.`);
    }
    const sentOverride = shiftsOverride;
    const target = {
      id: seriesId,
      scope: values.applyScope,
      fromOccurrenceIndex: parsedFromIndex,
    };
    const result = await applyWithCrewTimes({
      preview: () => convex.query(api.eventCrewTimes.forTemplateApply, { ...target, now: Date.now() }),
      confirm: confirmCrewTimes,
      apply: (crewTimesShown) =>
        regenerateShifts({
          ...target,
          shiftTemplates: templates,
          madeAgainstBlockTemplates: blockTemplates,
          crewTimesShown,
        }),
    });
    if (!result) throw new SaveCalledOffError();
    onMessage(
      result.updatedCount === 0
        ? `Saved crew template. ${setupApplyOutcome(kind, result)}`
        : `Saved crew template and applied open slots on ${result.updatedCount} ${groupDayNoun(kind, result.updatedCount !== 1)}. ${setupApplyOutcome(kind, result)}`,
    );
    setSavedOverride(sentOverride);
    form.reset(values);
  }

  const onSaveTemplate = form.submitMutation(applyTemplate);

  async function handleImportFromOccurrence() {
    const importOccurrenceId = form.getValues("importOccurrenceId");
    if (!importOccurrenceId) {
      notify.error(`Select a ${groupDayNoun(kind)} to import from.`);
      return;
    }
    await form.runMutation(async () => {
      const result = await importShifts({
        id: seriesId,
        eventId: importOccurrenceId as Id<"events">,
      });
      setShiftsOverride(null);
      const skipped =
        result.skippedCount > 0
          ? ` Skipped ${result.skippedCount} that ${result.skippedCount === 1 ? "is" : "are"} not on a section of the template.`
          : "";
      onMessage(
        `Imported ${result.templateCount} empty shift${result.templateCount === 1 ? "" : "s"} into the ${kind === "multi_day" ? "booking" : "series"} template.${skipped}`,
      );
    });
  }

  function handleDiscard() {
    setShiftsOverride(null);
    form.reset({
      applyScope: "all",
      fromOccurrenceIndex: "0",
      importOccurrenceId: "",
    });
  }

  if (hideSchedule) {
    return (
      <Card className={cardClassName}>
        <CardHeader>
          <CardTitle>{cardTitle}</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">
            Services Only events do not use crew shift templates.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card className={cardClassName}>
        <CardHeader>
          <CardTitle>{cardTitle}</CardTitle>
          <p className="text-sm text-muted-foreground">{cardDescription}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          {readOnly ? null : (
            <Form {...form}>
              <div className="grid gap-3 md:grid-cols-3">
                <div className="space-y-1">
                  <Label>Default hourly rate</Label>
                  <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm font-medium">
                    {defaultHourlyRateUsd !== undefined
                      ? `${formatUsd(defaultHourlyRateUsd)}/hr`
                      : "Not set"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Average of Normal and Lead rates from{" "}
                    <Link href="/dashboard/users/crew-rates" className="underline underline-offset-2">
                      Crew Rates
                    </Link>
                    . Used for empty shifts without a per-shift rate.
                  </p>
                </div>
                <div className="space-y-1 md:col-span-2">
                  <Label>
                    Estimated template crew cost
                    {billableOccurrenceCount > 1
                      ? ` (${billableOccurrenceCount} ${groupDayNoun(kind, true)})`
                      : ` (per ${groupDayNoun(kind)})`}
                  </Label>
                  <p className="rounded-md border bg-muted/30 px-3 py-2 text-lg font-semibold">
                    {formatUsd(estimatedSeriesTotal)}
                    {billableOccurrenceCount > 1 ? (
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        ({formatUsd(estimatedPerOccurrence)} × {billableOccurrenceCount})
                      </span>
                    ) : null}
                  </p>
                </div>
              </div>

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                <div className="space-y-1">
                  <Label>Import open crew slots from {groupDayNoun(kind)}</Label>
                  <SearchableSelect
                    value={form.watch("importOccurrenceId")}
                    onChange={(value) =>
                      form.setValue("importOccurrenceId", value, { shouldDirty: true })
                    }
                    options={occurrenceOptions}
                    placeholder={`Select ${groupDayNoun(kind)}...`}
                    emptyLabel={`Select ${groupDayNoun(kind)}`}
                  />
                </div>
                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={form.saveStatus === "saving"}
                    onClick={() => void handleImportFromOccurrence()}
                  >
                    Import into template
                  </Button>
                </div>
              </div>
            </Form>
          )}

          {blockOptions.length === 0 ? (
            <p className="text-sm text-status-amber-700">
              Add schedule block templates first — crew shifts link to those blocks.
            </p>
          ) : (
            <>
              <div className="space-y-1">
                <p className="text-sm font-medium">Schedule blocks (from series template)</p>
                <p className="text-xs text-muted-foreground">
                  Edit blocks in the series schedule template. Crew shifts below attach to each block.
                </p>
              </div>
              <RunOfShowEditor
                blocks={timelineBlocks}
                onChange={() => {}}
                readOnly
                actsEditable={false}
                eventStartAt={anchorStartAt}
                acts={NO_ACTS}
                actName={noActName}
                swaps={noSwaps}
                crewFor={(block) => {
                  // Template shifts are empty slots, filled per occurrence.
                  const index = timelineBlocks.indexOf(block);
                  const total = shifts.filter((shift) => shift.blockTemplateIndex === index).length;
                  return { total, filled: 0 };
                }}
                quickAdd={{ label: "", disabled: true, run: () => {} }}
              />

              <div className="space-y-2 rounded-md border p-3">
                <p className="text-sm font-medium">Empty shifts by block</p>
                {crewBlockOptions.map((block) => {
                  const blockShifts = shifts.filter((shift) => shift.blockTemplateIndex === block.index);
                  return (
                    <div
                      key={block.index}
                      className="space-y-2 rounded-md border p-2"
                      data-testid="crew-template-section"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-medium">
                          {block.label} ({block.blockType})
                        </p>
                        {readOnly ? null : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => addShiftForBlock(block.index)}
                          >
                            Add empty shift
                          </Button>
                        )}
                      </div>
                      {blockShifts.length ? (
                        blockShifts.map((shift) => (
                          <div
                            key={shift.clientId}
                            className="grid gap-2 md:grid-cols-6"
                            data-testid="crew-template-slot"
                          >
                            <Input
                              placeholder="Role"
                              value={shift.role}
                              onChange={(event) => updateShift(shift.clientId, { role: event.target.value })}
                            />
                            <Input
                              readOnly
                              value={formatDurationHours(shift.durationMs)}
                              aria-label="Shift duration"
                            />
                            <Input
                              readOnly
                              value={formatOffsetHours(shift.offsetMs)}
                              aria-label="Shift offset"
                            />
                            {readOnly ? null : (
                              <>
                                <Input
                                  value={shift.estimatedHourlyRateUsd}
                                  onChange={(event) =>
                                    updateShift(shift.clientId, { estimatedHourlyRateUsd: event.target.value })
                                  }
                                  placeholder={defaultRatePlaceholder}
                                />
                                <Input
                                  value={shift.notes}
                                  onChange={(event) => updateShift(shift.clientId, { notes: event.target.value })}
                                  placeholder="Notes"
                                />
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => removeShift(shift.clientId)}
                                >
                                  Remove
                                </Button>
                              </>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-muted-foreground">No shift templates for this block yet.</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {readOnly ? null : (
            <>
              <Form {...form}>
                <div className="flex flex-wrap items-end gap-3">
                  <div className="min-w-0 flex-1">
                    <GroupApplyScopeFields
                      idPrefix="series-crew"
                      kind={kind}
                      days={occurrences}
                      scope={form.watch("applyScope")}
                      dayIndex={form.watch("fromOccurrenceIndex")}
                      onScopeChange={(value) => form.setValue("applyScope", value, { shouldDirty: true })}
                      onDayIndexChange={(value) =>
                        form.setValue("fromOccurrenceIndex", value, { shouldDirty: true })
                      }
                    />
                  </div>
                  <div className="flex items-end">
                    <Button
                      type="button"
                      disabled={form.saveStatus === "saving"}
                      onClick={() => void form.handleSubmit(onSaveTemplate)()}
                    >
                      Save template &amp; apply shifts
                    </Button>
                  </div>
                </div>
              </Form>
              <p className="text-xs text-muted-foreground">
                Applying syncs the Run of Show sections on each selected {groupDayNoun(kind)}, then
                replaces its open crew slots from this template. Assigned crew stay on their sections.
              </p>
              {form.saveError ? (
                <p className="text-sm text-destructive">{form.saveError}</p>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      {readOnly ? null : (
        <FormSaveBar
          tier="C"
          saveStatus={form.saveStatus}
          saveError={form.saveError}
          isDirty={isDirty}
          saveLabel="Save template & apply shifts"
          onSave={() => void form.handleSubmit(onSaveTemplate)()}
          onDiscard={handleDiscard}
          onRetry={() => void form.handleSubmit(onSaveTemplate)()}
        />
      )}
    </>
  );
}
