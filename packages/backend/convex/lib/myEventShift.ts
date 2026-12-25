import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { findAuthUsersByIds } from "./auth";
import { isShiftFilled, isTraineeShift } from "./crewShiftKinds";
import { normalizeEventStatus } from "./eventStatus";
import { isSectionBlockType } from "./scheduleBlockTypes";
import { resolveUserContact } from "./userContact";
import { resolveInheritedVenueFields } from "./venues";

const EVENT_ROW_CAP = 500;

export const myEventShiftValue = v.object({
  shifts: v.array(
    v.object({
      shiftId: v.id("eventCrewShifts"),
      section: v.string(),
      role: v.string(),
      startsAt: v.number(),
      endsAt: v.number(),
      callTime: v.optional(v.number()),
    }),
  ),
  venue: v.union(
    v.null(),
    v.object({
      name: v.optional(v.string()),
      address: v.optional(v.string()),
      googleMapsUrl: v.optional(v.string()),
    }),
  ),
  leads: v.array(
    v.object({
      roleLabel: v.string(),
      name: v.string(),
      email: v.optional(v.string()),
      phone: v.optional(v.string()),
    }),
  ),
  crew: v.array(
    v.object({
      section: v.string(),
      startsAt: v.optional(v.number()),
      people: v.array(v.object({ name: v.string(), role: v.string(), isYou: v.boolean() })),
    }),
  ),
});

type SectionBlock = Pick<Doc<"eventScheduleBlocks">, "_id" | "label" | "startsAt">;

/**
 * Address and maps link from the nearest venue that has each. The link is kept
 * only when it comes from the same venue as the address, or there is no address:
 * a link from further up the tree would open a different place than the one shown.
 */
async function resolveShiftVenue(ctx: QueryCtx, event: Doc<"events">) {
  const name = event.venueName?.trim() || undefined;
  const venue = event.venueId ? await ctx.db.get(event.venueId) : null;
  if (!venue) return name ? { name } : null;
  const inherited = await resolveInheritedVenueFields(ctx, venue.parentId);
  const pick = (own: string | undefined, found: { value: string; source: { path: string } } | undefined) =>
    own?.trim()
      ? { value: own.trim(), sourcePath: venue.path }
      : found?.value.trim()
        ? { value: found.value.trim(), sourcePath: found.source.path }
        : undefined;
  const address = pick(venue.address, inherited.address);
  const maps = pick(venue.googleMapsUrl, inherited.googleMapsUrl);
  return {
    name: name || venue.path || venue.name,
    address: address?.value,
    googleMapsUrl: maps && (!address || address.sourcePath === maps.sourcePath) ? maps.value : undefined,
  };
}

const sectionLabel = (block: SectionBlock | undefined) => block?.label.trim() || undefined;

/**
 * What a crew member needs about their own shift on one event: their sections
 * and times, the venue, who to call, and who else is working. Contact details
 * match what `eventContacts.getBoard` already shows every Arbor user; other
 * crew appear by name only. Trainees are not slots and never listed.
 */
export async function loadMyEventShift(ctx: QueryCtx, event: Doc<"events">, userId: string) {
  if (normalizeEventStatus(event.status) === "cancelled") return null;

  const [shiftRows, blockRows] = await Promise.all([
    ctx.db
      .query("eventCrewShifts")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", event._id))
      .take(EVENT_ROW_CAP),
    ctx.db
      .query("eventScheduleBlocks")
      .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", event._id))
      .take(EVENT_ROW_CAP),
  ]);
  const staffed = shiftRows.filter((shift) => !isTraineeShift(shift) && isShiftFilled(shift));
  const mine = staffed.filter((shift) => shift.userId?.trim() === userId);
  if (mine.length === 0) return null;

  const sectionById = new Map<Id<"eventScheduleBlocks">, SectionBlock>(
    blockRows.filter((block) => isSectionBlockType(block.blockType)).map((block) => [block._id, block]),
  );
  const sectionOf = (shift: Doc<"eventCrewShifts">) =>
    shift.scheduleBlockId ? sectionById.get(shift.scheduleBlockId) : undefined;

  const leadSlots = [
    { userId: event.dayOfLeadUserId?.trim(), roleLabel: "Day-of lead" },
    { userId: event.eventManagerUserId?.trim(), roleLabel: "Event manager" },
  ].filter((lead): lead is { userId: string; roleLabel: string } => Boolean(lead.userId));
  const leadSlotsDeduped = leadSlots.filter(
    (lead, index) => leadSlots.findIndex((other) => other.userId === lead.userId) === index,
  );

  const [usersById, venue, leadContacts] = await Promise.all([
    findAuthUsersByIds(ctx, staffed.map((shift) => shift.userId!)),
    resolveShiftVenue(ctx, event),
    Promise.all(leadSlotsDeduped.map((lead) => resolveUserContact(ctx, lead.userId))),
  ]);

  const leads = leadSlotsDeduped.flatMap((lead, index) => {
    const contact = leadContacts[index];
    if (!contact?.name && !contact?.email && !contact?.phone) return [];
    return [
      {
        roleLabel: lead.roleLabel,
        name: contact.name ?? contact.email ?? lead.roleLabel,
        email: contact.email,
        phone: contact.phone,
      },
    ];
  });

  type Group = { section: string; startsAt?: number; people: Map<string, { name: string; roles: string[]; isYou: boolean }> };
  const groups = new Map<string, Group>();
  for (const shift of [...staffed].sort((a, b) => a.startsAt - b.startsAt)) {
    const block = sectionOf(shift);
    const key = block?._id ?? "none";
    const group = groups.get(key) ?? {
      section: sectionLabel(block) ?? "Crew",
      startsAt: block?.startsAt,
      people: new Map(),
    };
    const shiftUserId = shift.userId!.trim();
    const person = group.people.get(shiftUserId) ?? {
      name: shift.personName?.trim() || usersById.get(shiftUserId)?.name?.trim() || "Crew member",
      roles: [],
      isYou: shiftUserId === userId,
    };
    const role = shift.role.trim();
    if (role && !person.roles.includes(role)) person.roles.push(role);
    group.people.set(shiftUserId, person);
    groups.set(key, group);
  }

  return {
    shifts: [...mine]
      .sort((a, b) => a.startsAt - b.startsAt)
      .map((shift) => ({
        shiftId: shift._id,
        section: sectionLabel(sectionOf(shift)) ?? (shift.role.trim() || "Shift"),
        role: shift.role.trim(),
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        callTime: shift.callTime !== undefined && shift.callTime < shift.startsAt ? shift.callTime : undefined,
      })),
    venue: venue && (venue.name || venue.address || venue.googleMapsUrl) ? venue : null,
    leads,
    crew: [...groups.values()]
      .sort((a, b) => (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity))
      .map((group) => ({
        section: group.section,
        startsAt: group.startsAt,
        people: [...group.people.values()]
          .map((person) => ({
            name: person.name,
            role: person.roles.join(", "),
            isYou: person.isYou,
          }))
          .sort((a, b) => Number(b.isYou) - Number(a.isYou) || a.name.localeCompare(b.name)),
      })),
  };
}
