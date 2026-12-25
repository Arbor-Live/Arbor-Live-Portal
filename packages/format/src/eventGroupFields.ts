/**
 * Which fields of an `events.update` edit an event group shares between its
 * days. A group is a recurring series or a multi-day booking. A scoped save
 * ("this and later", "all") spreads only the shared fields that the edit set.
 * Every other field belongs to its own day: it never spreads, never asks for a
 * scope, and never detaches a series occurrence. Shared by the save path
 * (Convex) and the scope prompt (web) so the two cannot disagree.
 */

export type EventGroupFieldKind = "recurring" | "multi_day";

/** Shared on both kinds of group. */
export const SHARED_DAY_FIELDS = [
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
] as const;

export type SharedDayField = (typeof SHARED_DAY_FIELDS)[number];

/** A series occurrence also follows its template for these. A booking's days keep their own. */
export const SERIES_TEMPLATE_FIELDS = [
  "title",
  "budgetUsd",
  "externalRentalsCostUsd",
  "otherCostUsd",
] as const;

export type SeriesTemplateField = SharedDayField | (typeof SERIES_TEMPLATE_FIELDS)[number];

const SERIES_TIME_FIELDS = ["startAt", "endAt"] as const;

/** A booking's days also move together on these. A series occurrence keeps its own. */
const MULTI_DAY_STATE_FIELDS = ["status", "visibility", "needsCart"] as const;

const GROUP_FIELDS = {
  recurring: [...SERIES_TEMPLATE_FIELDS, ...SERIES_TIME_FIELDS, ...SHARED_DAY_FIELDS, "invoiceId"],
  multi_day: [...SHARED_DAY_FIELDS, ...MULTI_DAY_STATE_FIELDS, "invoiceId"],
} as const satisfies Record<EventGroupFieldKind, readonly string[]>;

export type GroupField = (typeof GROUP_FIELDS)[EventGroupFieldKind][number];

/** Fields the server rewrites whenever the field they follow is edited. */
const FOLLOWS: ReadonlyArray<readonly [GroupField, GroupField]> = [
  ["venueId", "venueName"],
  ["hostGroupId", "host"],
  ["eventType", "rentalFulfillmentMode"],
  // The invoice's group is the primary host.
  ["invoiceId", "hostGroupId"],
  ["invoiceId", "host"],
];

const GROUP_FIELD_LABELS: Record<GroupField, string> = {
  title: "Title",
  startAt: "Date and time",
  endAt: "Date and time",
  venueId: "Venue",
  venueName: "Venue",
  eventType: "Event type",
  rentalFulfillmentMode: "Fulfillment",
  teamsInterested: "Teams interested",
  category: "Category",
  hostGroupId: "Primary host",
  host: "Primary host",
  additionalHostGroupIds: "Co-hosts",
  expectedTurnout: "Expected turnout",
  budgetUsd: "Budget",
  externalRentalsCostUsd: "External rentals cost",
  otherCostUsd: "Other costs",
  eventManagerUserId: "Event manager",
  dayOfLeadUserId: "Day-of lead",
  operationsLeadUserId: "Operations lead",
  requiresShowWindow: "Show window",
  invoiceId: "Invoice",
  status: "Status",
  visibility: "Visibility",
  needsCart: "Cart event",
};

/**
 * The group fields an edit set, in a stable order. `edit` is `events.update`
 * args, which carry only what changed: `undefined` means untouched.
 */
export function editedGroupFields(
  kind: EventGroupFieldKind,
  edit: Readonly<Record<string, unknown>>,
): GroupField[] {
  const fields: readonly GroupField[] = GROUP_FIELDS[kind];
  const edited = new Set(fields.filter((field) => edit[field] !== undefined));
  for (const [source, follower] of FOLLOWS) {
    if (edited.has(source) && fields.includes(follower)) edited.add(follower);
  }
  return fields.filter((field) => edited.has(field));
}

/**
 * What the scope prompt lists: one label per group field the edit itself set,
 * without repeats. Fields that only follow another one are left out.
 */
export function editedGroupFieldLabels(
  kind: EventGroupFieldKind,
  edit: Readonly<Record<string, unknown>>,
): string[] {
  const fields: readonly GroupField[] = GROUP_FIELDS[kind];
  const set = fields.filter((field) => edit[field] !== undefined);
  return [...new Set(set.map((field) => GROUP_FIELD_LABELS[field]))];
}
