import type { Id } from "@/lib/convex-api";

export type OutboundStatus = "pending" | "scanned" | "replace" | "no_tag" | "removed";
export type ReturnStatus = "pending" | "scanned" | "no_tag" | "missing" | "damaged" | "manual";

export type OutboundUnit = {
  _id: Id<"eventRentalUnits">;
  label: string;
  assetId?: string;
  outboundStatus: OutboundStatus;
  pullListItemId?: Id<"eventPullListItems">;
  typeId?: Id<"inventoryTypes">;
};

export type ReturnUnit = {
  _id: Id<"eventRentalUnits">;
  label: string;
  assetId?: string;
  inventoryItemId?: Id<"inventoryItems">;
  returnStatus?: ReturnStatus;
};

export type PickHint = {
  typeId: Id<"inventoryTypes">;
  locationPath: string | null;
  tags: string[];
};

export type OutboundGroup = { label: string; units: OutboundUnit[]; tags: string[] };
export type OutboundSection = { title: string | null; groups: OutboundGroup[] };

export const NO_LOCATION_TITLE = "No usual location";
const PACKED_TITLE = "Packed";
const MAX_TAGS_SHOWN = 4;

export const OUTBOUND_OPTIONS = [
  { status: "replace", label: "Replace", hint: "Sent a different one. Scan its tag if you can." },
  { status: "no_tag", label: "No tag", hint: "Sent, but not scanned or it has no tag." },
  { status: "removed", label: "Removed", hint: "Not going out." },
] as const;

export const RETURN_OPTIONS = [
  { status: "no_tag", label: "No tag", hint: "Came back with no tag." },
  { status: "manual", label: "Checked by hand", hint: "Came back, confirmed without scanning." },
  { status: "missing", label: "Missing", hint: "Did not come back." },
] as const;

export const DAMAGED_HINT = "Came back damaged. Opens a damage report.";

export function statusLabel(status: string) {
  return status === "no_tag" ? "No tag" : status[0]!.toUpperCase() + status.slice(1).replace("_", " ");
}

/**
 * Pending lines group under the shelf they usually live on, so one trip through
 * the warehouse covers the whole list. Lines that are already packed sit apart.
 */
export function buildOutboundSections(
  units: OutboundUnit[],
  hints: PickHint[] | undefined,
  /** Every unit on the delivery, so tags already packed drop out of the suggestions. */
  allUnits: OutboundUnit[] = units,
): OutboundSection[] {
  const hintByType = new Map((hints ?? []).map((hint) => [hint.typeId, hint]));
  const usedTags = new Set(allUnits.map((unit) => unit.assetId).filter(Boolean));
  const byLocation = new Map<string | null, Map<string, OutboundUnit[]>>();

  for (const unit of units) {
    const hint = unit.typeId ? hintByType.get(unit.typeId) : undefined;
    const key = unit.outboundStatus === "pending" ? (hint?.locationPath ?? NO_LOCATION_TITLE) : null;
    const groups = byLocation.get(key) ?? new Map<string, OutboundUnit[]>();
    const list = groups.get(unit.label) ?? [];
    list.push(unit);
    groups.set(unit.label, list);
    byLocation.set(key, groups);
  }

  const rank = (key: string | null) => (key === null ? 2 : key === NO_LOCATION_TITLE ? 1 : 0);
  const keys = [...byLocation.keys()].sort(
    (a, b) => rank(a) - rank(b) || (a ?? "").localeCompare(b ?? ""),
  );
  const showTitles = keys.length > 1 || keys.some((key) => key !== null && key !== NO_LOCATION_TITLE);

  return keys.map((key) => ({
    title: showTitles ? (key ?? PACKED_TITLE) : null,
    groups: [...byLocation.get(key)!.entries()].map(([label, groupUnits]) => {
      const typeId = groupUnits[0]?.typeId;
      const hint = typeId ? hintByType.get(typeId) : undefined;
      const hasPending = groupUnits.some((unit) => unit.outboundStatus === "pending");
      return {
        label,
        units: groupUnits,
        tags: hasPending
          ? (hint?.tags ?? []).filter((tag) => !usedTags.has(tag)).slice(0, MAX_TAGS_SHOWN)
          : [],
      };
    }),
  }));
}
