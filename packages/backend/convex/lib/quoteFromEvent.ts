import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { formatContactFullName, resolveContactNameParts } from "./contactName";

/**
 * A quote created from an event, or linked to one from the quote editor: who
 * it bills, which gear it starts with, and how its crew lines are told apart.
 * Pricing stays in `invoices.ts` (`computeTotals`); nothing here does math
 * beyond adding pull-list quantities.
 */

/** A host has few billing contacts; past this the quote starts without one. */
const MAX_HOST_CONTACTS = 50;

export type QuoteClientFields = {
  groupId?: Id<"invoiceGroups">;
  contactId?: Id<"invoiceContacts">;
  clientGroupName?: string;
  clientGroupType?: Doc<"invoiceGroups">["type"];
  clientContactName?: string;
  clientEmail?: string;
  clientPhone?: string;
  equipmentPricingMode: Doc<"invoices">["equipmentPricingMode"];
};

/**
 * The host and billing contact a new quote takes from its event. The host is
 * the event's primary host, priced the way picking that host in the editor
 * prices it. The contact is the person who made the booking request behind
 * the event, else the host's only active contact. Several contacts and no
 * request means staff pick one, so a quote never goes to a guessed person.
 */
export async function quoteClientFieldsFromEvent(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
): Promise<QuoteClientFields> {
  const group = event.hostGroupId ? await ctx.db.get(event.hostGroupId) : null;
  // No host yet: the same pricing default a series quote starts with.
  if (!group) return { equipmentPricingMode: "nonSubsidized" };

  const contacts = (
    await ctx.db
      .query("invoiceContacts")
      .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
      .take(MAX_HOST_CONTACTS + 1)
  ).filter((contact) => contact.active);
  const request = event.sourceEventRequestId ? await ctx.db.get(event.sourceEventRequestId) : null;
  const contact =
    contacts.find((row) => row._id === request?.invoiceContactId) ??
    (contacts.length === 1 ? contacts[0] : undefined);
  const name = contact ? resolveContactNameParts(contact) : null;

  return {
    groupId: group._id,
    clientGroupName: group.name,
    clientGroupType: group.type,
    equipmentPricingMode: group.equipmentPricingMode ?? "subsidized",
    contactId: contact?._id,
    clientContactName: name ? formatContactFullName(name.firstName, name.lastName) || undefined : undefined,
    clientEmail: contact?.email,
    clientPhone: contact?.phone,
  };
}

export type PullListEquipmentLine = {
  section: "equipment_package" | "equipment_type";
  label: string;
  quantity: number;
  packageId?: Id<"inventoryPackages">;
  typeId?: Id<"inventoryTypes">;
  excludedTypeIds?: Id<"inventoryTypes">[];
};

type PullListRow = Pick<
  Doc<"eventPullListItems">,
  "lineKind" | "packageId" | "typeId" | "label" | "quantityRequired" | "excludedTypeIds"
>;

export function pullListRowKind(row: Pick<PullListRow, "lineKind" | "packageId">) {
  return row.lineKind ?? (row.packageId ? "package" : "type");
}

/**
 * Pure: the equipment lines that bill the given pull-list rows, one per
 * package or type. Rows for the same item add up, across days too, so a
 * booking's line carries every day's gear (its basis is "total"). A package
 * listed twice only leaves out the types every row leaves out, as the pull
 * list scaffold does.
 */
export function equipmentLinesFromPullListRows(rows: readonly PullListRow[]): PullListEquipmentLine[] {
  const merged = new Map<string, PullListEquipmentLine>();
  for (const row of rows) {
    const quantity = Math.max(0, row.quantityRequired);
    if (quantity <= 0) continue;
    const kind = pullListRowKind(row);
    if (kind === "package" && row.packageId) {
      const key = `package:${row.packageId}`;
      const existing = merged.get(key);
      if (existing) {
        existing.quantity += quantity;
        const rowExcluded = new Set(row.excludedTypeIds ?? []);
        existing.excludedTypeIds = (existing.excludedTypeIds ?? []).filter((id) => rowExcluded.has(id));
      } else {
        merged.set(key, {
          section: "equipment_package",
          label: row.label,
          quantity,
          packageId: row.packageId,
          excludedTypeIds: [...(row.excludedTypeIds ?? [])],
        });
      }
    } else if (kind === "type" && row.typeId) {
      const key = `type:${row.typeId}`;
      const existing = merged.get(key);
      if (existing) existing.quantity += quantity;
      else merged.set(key, { section: "equipment_type", label: row.label, quantity, typeId: row.typeId });
    }
  }
  return [...merged.values()].map((line) => ({
    ...line,
    excludedTypeIds: line.excludedTypeIds?.length ? line.excludedTypeIds : undefined,
  }));
}

/**
 * After a quote took its equipment lines from these pull-list rows, the rows
 * follow the quote like rows scaffolded from an invoice: the sync check
 * compares them, and they are not added a second time on the next scaffold.
 * Pull and check-out progress stays on the rows.
 */
export async function attachPullListRowsToQuote(
  ctx: MutationCtx,
  rows: readonly Doc<"eventPullListItems">[],
  quoteLines: readonly Doc<"invoiceLineItems">[],
  now: number,
) {
  const lineKeyByItem = new Map<string, string>();
  for (const line of quoteLines) {
    if (line.section === "equipment_package" && line.packageId) {
      lineKeyByItem.set(`package:${line.packageId}`, `pkg:${line._id}`);
    } else if (line.section === "equipment_type" && line.typeId) {
      lineKeyByItem.set(`type:${line.typeId}`, `type:${line._id}`);
    }
  }
  for (const row of rows) {
    const kind = pullListRowKind(row);
    const sourceInvoiceLineKey = lineKeyByItem.get(
      kind === "package" ? `package:${row.packageId}` : `type:${row.typeId}`,
    );
    if (!sourceInvoiceLineKey) continue;
    await ctx.db.patch(row._id, {
      source: kind === "package" ? "invoice_package" : "invoice_type",
      sourcePackageId: kind === "package" ? row.packageId : undefined,
      sourceInvoiceLineKey,
      updatedAt: now,
    });
  }
}

/** Whether any event bills through this invoice as its primary. */
export async function invoiceHasPrimaryEvent(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  const first = await ctx.db
    .query("events")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .first();
  return first !== null;
}

/**
 * Whether every day's pull list asks for the same gear in the same amounts,
 * so one equipment line split evenly across the days stands for all of them.
 */
export function pullListsMatch(rowsByDay: ReadonlyArray<readonly PullListRow[]>): boolean {
  const signature = (rows: readonly PullListRow[]) =>
    equipmentLinesFromPullListRows(rows)
      .map((line) =>
        [line.packageId ?? line.typeId, line.quantity, [...(line.excludedTypeIds ?? [])].sort().join("+")].join(":"),
      )
      .sort()
      .join("|");
  const first = rowsByDay[0];
  if (!first) return true;
  const expected = signature(first);
  return rowsByDay.every((rows) => signature(rows) === expected);
}

/**
 * Call when a quote has just lost its last event. While it was linked, a crew
 * line with no recorded source came from the schedule (hand-added lines are
 * "manual" or "typed"). Recording that now keeps the next link from reading
 * those lines as typed and billing the schedule twice.
 */
export async function markUnsourcedCrewLinesAsSchedule(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  now: number,
) {
  const lines = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .take(500);
  for (const line of lines) {
    if (line.section !== "crew" || line.crewSource !== undefined) continue;
    await ctx.db.patch(line._id, { crewSource: "event", updatedAt: now });
  }
}
