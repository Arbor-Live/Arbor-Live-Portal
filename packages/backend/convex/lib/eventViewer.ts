import type { Doc } from "../_generated/dataModel";
import type { enrichPullListItems } from "../eventPullLists";

type PackageRow = Extract<
  Awaited<ReturnType<typeof enrichPullListItems>>[number],
  { lineKind: "package" }
>;

/**
 * What an Arbor member who can't edit an event (`canEditEventForUser`) gets of
 * it. Each list names the fields their screens read, so a field added to a
 * table stays private until it is added here. Pay rates, shift notes, costs,
 * budgets, expense reports and invoice summaries are left out on purpose.
 */
const EVENT_FIELDS = [
  "_id",
  "title",
  "status",
  "visibility",
  // Only a reference: the pull list loads its gear from this invoice.
  "invoiceId",
  "startAt",
  "endAt",
  "venueId",
  "venueName",
  "eventType",
  "rentalFulfillmentMode",
  "teamsInterested",
  "host",
  "dayOfLeadUserId",
  "eventManagerUserId",
  "operationsLeadUserId",
  "needsCart",
  "notes",
  "hashingEnabled",
] as const satisfies ReadonlyArray<keyof Doc<"events">>;

const SHIFT_FIELDS = [
  "_id",
  "_creationTime",
  "scheduleBlockId",
  "role",
  "userId",
  "crewApplicationId",
  "personName",
  "startsAt",
  "endsAt",
  "hours",
  "timesOverridden",
] as const satisfies ReadonlyArray<keyof Doc<"eventCrewShifts">>;

const BLOCK_FIELDS = [
  "_id",
  "blockType",
  "label",
  "dayIndex",
  "startsAt",
  "endsAt",
  "notes",
  "participationId",
  "needId",
] as const satisfies ReadonlyArray<keyof Doc<"eventScheduleBlocks">>;

const ARTIFACT_FIELDS = [
  "_id",
  "artifactType",
  "title",
  "markdown",
  "linkUrl",
] as const satisfies ReadonlyArray<keyof Doc<"eventArtifacts">>;

type PullListRow = Doc<"eventPullListItems"> &
  Pick<Awaited<ReturnType<typeof enrichPullListItems>>[number], "lineKind" | "typeCategory"> & {
    typeName?: string;
    packageName?: string;
    packageContents?: PackageRow["packageContents"];
  };

/** Crew pull and pack from this list, and edit it. */
const PULL_LIST_FIELDS = [
  "_id",
  "lineKind",
  "typeId",
  "packageId",
  "label",
  "typeName",
  "packageName",
  "packageContents",
  "typeCategory",
  "quantityRequired",
  "source",
  "sourcePackageId",
  "sourceInvoiceLineKey",
  "excludedTypeIds",
  "sortOrder",
  "notes",
] as const satisfies ReadonlyArray<keyof PullListRow>;

const SERIES_FIELDS = [
  "_id",
  "kind",
  "title",
  "status",
  "anchorStartAt",
  "anchorEndAt",
  "intervalWeeks",
  "academicSkipMode",
  "venueName",
  "eventType",
  "rentalFulfillmentMode",
  "host",
  "blockTemplates",
  "positionTemplates",
] as const satisfies ReadonlyArray<keyof Doc<"eventSeries">>;

const SERIES_DAY_FIELDS = [
  "_id",
  "title",
  "status",
  "startAt",
  "occurrenceIndex",
  "seriesDetached",
] as const satisfies ReadonlyArray<keyof Doc<"events">>;

type ShiftTemplate = NonNullable<Doc<"eventSeries">["shiftTemplates"]>[number];

const SHIFT_TEMPLATE_FIELDS = [
  "role",
  "blockTemplateIndex",
  "offsetMs",
  "durationMs",
  "hours",
] as const satisfies ReadonlyArray<keyof ShiftTemplate>;

/** The listed fields, with the rest typed as missing so callers must allow for that. */
type Limited<Row, Key extends keyof Row> = Pick<Row, Key> & Partial<Omit<Row, Key>>;

function limitTo<Row extends object, Key extends keyof Row>(row: Row, keys: readonly Key[]) {
  const limited: Partial<Row> = {};
  for (const key of keys) {
    if (row[key] !== undefined) limited[key] = row[key];
  }
  return limited as Limited<Row, Key>;
}

export const limitedEvent = (event: Doc<"events">) => limitTo(event, EVENT_FIELDS);
export const limitedShift = (shift: Doc<"eventCrewShifts">) => limitTo(shift, SHIFT_FIELDS);
export const limitedBlock = (block: Doc<"eventScheduleBlocks">) => limitTo(block, BLOCK_FIELDS);
export const limitedArtifact = (artifact: Doc<"eventArtifacts">) =>
  limitTo(artifact, ARTIFACT_FIELDS);
export const limitedPullListItem = (row: PullListRow) => limitTo(row, PULL_LIST_FIELDS);
export const limitedSeriesDay = (event: Doc<"events">) => limitTo(event, SERIES_DAY_FIELDS);

export function limitedSeries(series: Doc<"eventSeries">) {
  const shiftTemplates: Array<Limited<ShiftTemplate, (typeof SHIFT_TEMPLATE_FIELDS)[number]>> | undefined =
    series.shiftTemplates?.map((template) => limitTo(template, SHIFT_TEMPLATE_FIELDS));
  return {
    ...limitTo(series, SERIES_FIELDS),
    ...(shiftTemplates ? { shiftTemplates } : {}),
  };
}
