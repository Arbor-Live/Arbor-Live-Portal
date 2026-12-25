import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { formatContactFullName, resolveContactNameParts } from "./contactName";

/**
 * A quote created from an event: who it bills, and how its crew lines are
 * told apart once it has (or loses) an event. No pricing lives here.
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
 * prices it. The contact is the host's only active contact. With several, or
 * with more contacts than were read, staff pick one, so a quote never goes to
 * a guessed person.
 */
export async function quoteClientFieldsFromEvent(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
): Promise<QuoteClientFields> {
  const group = event.hostGroupId ? await ctx.db.get(event.hostGroupId) : null;
  // No host yet: the same pricing default a series quote starts with.
  if (!group) return { equipmentPricingMode: "nonSubsidized" };

  const contacts = await ctx.db
    .query("invoiceContacts")
    .withIndex("by_groupId", (q) => q.eq("groupId", group._id))
    .take(MAX_HOST_CONTACTS + 1);
  // "The only one" is only known when every contact was read.
  const active = contacts.length <= MAX_HOST_CONTACTS ? contacts.filter((row) => row.active) : [];
  const contact = active.length === 1 ? active[0] : undefined;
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

/** Whether any event bills through this invoice as its primary. */
export async function invoiceHasPrimaryEvent(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices">) {
  const first = await ctx.db
    .query("events")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .first();
  return first !== null;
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
