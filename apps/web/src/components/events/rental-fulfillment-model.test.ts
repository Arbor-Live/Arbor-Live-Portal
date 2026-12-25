import { describe, expect, it } from "vitest";
import type { Id } from "@/lib/convex-api";
import {
  NO_LOCATION_TITLE,
  buildOutboundSections,
  type OutboundUnit,
  type PickHint,
} from "./rental-fulfillment-model";

const mic = "type-mic" as Id<"inventoryTypes">;
const stand = "type-stand" as Id<"inventoryTypes">;
const cable = "type-cable" as Id<"inventoryTypes">;

function unit(
  id: string,
  label: string,
  typeId: Id<"inventoryTypes">,
  outboundStatus: OutboundUnit["outboundStatus"] = "pending",
  assetId?: string,
): OutboundUnit {
  return { _id: id as Id<"eventRentalUnits">, label, typeId, outboundStatus, assetId };
}

const hints: PickHint[] = [
  { typeId: mic, locationPath: "Warehouse > Shelf B", tags: ["ALE-1", "ALE-2", "ALE-3"] },
  { typeId: stand, locationPath: "Warehouse > Shelf A", tags: ["ALE-10"] },
  { typeId: cable, locationPath: null, tags: [] },
];

describe("buildOutboundSections", () => {
  it("groups pending lines by shelf, then lines without one, then what is already packed", () => {
    const sections = buildOutboundSections(
      [
        unit("u1", "SM58", mic),
        unit("u2", "Mic stand", stand),
        unit("u3", "XLR cable", cable),
        unit("u4", "SM58", mic, "scanned", "ALE-2"),
      ],
      hints,
    );
    expect(sections.map((section) => section.title)).toEqual([
      "Warehouse > Shelf A",
      "Warehouse > Shelf B",
      NO_LOCATION_TITLE,
      "Packed",
    ]);
  });

  it("lists candidate tags for pending lines, skipping tags already packed", () => {
    const all = [unit("u1", "SM58", mic), unit("u4", "SM58", mic, "scanned", "ALE-2")];
    const sections = buildOutboundSections(all, hints);
    const pendingGroup = sections.find((section) => section.title === "Warehouse > Shelf B")!.groups[0]!;
    expect(pendingGroup.tags).toEqual(["ALE-1", "ALE-3"]);
  });

  it("skips packed tags even when only the pending lines are shown", () => {
    const pending = unit("u1", "SM58", mic);
    const packed = unit("u4", "SM58", mic, "scanned", "ALE-1");
    const sections = buildOutboundSections([pending], hints, [pending, packed]);
    expect(sections[0]!.groups[0]!.tags).toEqual(["ALE-2", "ALE-3"]);
  });

  it("drops section titles when nothing has a usual shelf", () => {
    const sections = buildOutboundSections([unit("u3", "XLR cable", cable)], hints);
    expect(sections).toHaveLength(1);
    expect(sections[0]!.title).toBeNull();
  });

  it("works before the hints arrive", () => {
    const sections = buildOutboundSections([unit("u1", "SM58", mic)], undefined);
    expect(sections[0]!.groups[0]!.tags).toEqual([]);
  });
});
