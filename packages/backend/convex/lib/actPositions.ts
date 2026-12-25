import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { resolveBandName } from "./bandIdentity";

/**
 * Every act on the bill fills a lineup position (`eventArtistNeeds`), so the
 * bill has one kind of row. Acts added without one get a position here.
 */

const ROLE_LABELS: Record<Doc<"eventBandParticipations">["role"], string | undefined> = {
  headliner: "Headliner",
  support: "Support",
  other: undefined,
};

/**
 * A position's own name. Quotes used to name a new position after the act on
 * its line, and that name stayed when the act moved. A label that is only the
 * name of an act on the event says nothing about the position, so it reads as
 * unnamed.
 */
export function positionOwnLabel(label: string | undefined, actNames: Iterable<string>) {
  const own = label?.trim();
  if (!own) return undefined;
  for (const name of actNames) {
    if (name.trim().toLowerCase() === own.toLowerCase()) return undefined;
  }
  return own;
}

/** An act is leaving this position: a label that is only the act's name goes with it. */
export async function dropActNameLabel(
  ctx: MutationCtx,
  needId: Id<"eventArtistNeeds">,
  organizationId: string,
) {
  const slot = await ctx.db.get(needId);
  if (!slot?.label) return;
  if (positionOwnLabel(slot.label, [await resolveBandName(ctx, organizationId)])) return;
  const next: Doc<"eventArtistNeeds"> = { ...slot, updatedAt: Date.now() };
  delete next.label;
  await ctx.db.replace(slot._id, next);
}

/** Create a position at the bottom of the bill for an act that has none, and link it. */
export async function ensureActPosition(
  ctx: MutationCtx,
  participationId: Id<"eventBandParticipations">,
) {
  const row = await ctx.db.get(participationId);
  if (!row || row.needId) return row?.needId ?? null;
  const [slots, profile] = await Promise.all([
    ctx.db
      .query("eventArtistNeeds")
      .withIndex("by_eventId", (q) => q.eq("eventId", row.eventId))
      .take(100),
    ctx.db
      .query("organizationProfiles")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", row.organizationId))
      .unique(),
  ]);
  const now = Date.now();
  const lastOrder = slots.reduce(
    (max, slot) => Math.max(max, slot.sortOrder ?? slot.createdAt),
    Number.NEGATIVE_INFINITY,
  );
  const needId = await ctx.db.insert("eventArtistNeeds", {
    eventId: row.eventId,
    sortOrder: Number.isFinite(lastOrder) ? lastOrder + 1 : now,
    label: ROLE_LABELS[row.role],
    artistTypes:
      profile?.organizationType === "band" ||
      profile?.organizationType === "dj" ||
      profile?.organizationType === "singer_songwriter"
        ? [profile.organizationType]
        : [],
    status: "open",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.patch(participationId, { needId, updatedAt: now });
  return needId;
}

/**
 * An act leaving the bill hands its run-of-show times back to its position
 * (when the position has none), so the Run of Show keeps a placeholder.
 */
export async function returnActTimesToPosition(
  ctx: MutationCtx,
  row: Doc<"eventBandParticipations">,
) {
  if (!row.needId) return;
  const slot = await ctx.db.get(row.needId);
  if (!slot || slot.setStartsAt != null || slot.soundcheckStartsAt != null) return;
  const next: Doc<"eventArtistNeeds"> = { ...slot, updatedAt: Date.now() };
  if (row.setStartsAt != null && row.setEndsAt != null) {
    next.setStartsAt = row.setStartsAt;
    next.setEndsAt = row.setEndsAt;
  }
  if (row.soundcheckStartsAt != null && row.soundcheckEndsAt != null) {
    next.soundcheckStartsAt = row.soundcheckStartsAt;
    next.soundcheckEndsAt = row.soundcheckEndsAt;
  }
  await ctx.db.replace(slot._id, next);
}
