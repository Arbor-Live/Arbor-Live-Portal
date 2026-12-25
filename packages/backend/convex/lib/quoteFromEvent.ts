import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { formatContactFullName, resolveContactNameParts } from "./contactName";

/** A quote created from an event: who it bills. No pricing lives here. */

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
 * prices it; an archived host is left for staff to replace. The contact is
 * the host's only active contact. With several, or with more contacts than
 * were read, staff pick one, so a quote never goes to a guessed person.
 */
export async function quoteClientFieldsFromEvent(
  ctx: QueryCtx | MutationCtx,
  event: Doc<"events">,
): Promise<QuoteClientFields> {
  const group = event.hostGroupId ? await ctx.db.get(event.hostGroupId) : null;
  // No host yet: the same pricing default a series quote starts with. An
  // archived host counts as none: the editor only lists active hosts, so its
  // next save would blank the name. Staff pick a host.
  if (!group || !group.active) return { equipmentPricingMode: "nonSubsidized" };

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
