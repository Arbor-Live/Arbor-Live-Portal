import { describe, expect, it } from "vitest";
import { type VenueOption, venuePickerOptions } from "@/lib/venue-picker-options";

const treehouse: VenueOption = {
  _id: "venue-1",
  name: "Treehouse",
  path: "Tresidder > Treehouse",
  kind: "building",
  venueType: "Restaurant",
  nicknames: [],
};

function shownLabel(args: Partial<Parameters<typeof venuePickerOptions>[0]>) {
  const value = args.value ?? "";
  return venuePickerOptions({ value, emptyLabel: "No venue", selectedRows: undefined, searchRows: undefined, ...args }).find(
    (option) => option.value === value,
  )?.label;
}

describe("venuePickerOptions", () => {
  it("says the selected venue is loading until it arrives, not that there is none", () => {
    expect(shownLabel({ value: "venue-1" })).toBe("Loading…");
    expect(shownLabel({ value: "venue-1", selectedRows: [treehouse] })).toBe("Treehouse");
  });

  it("names a venue just picked from the search before its own row loads", () => {
    expect(shownLabel({ value: "venue-1", searchRows: [treehouse] })).toBe("Treehouse");
  });

  it("says there is no venue only when none is selected", () => {
    expect(shownLabel({ value: "" })).toBe("No venue");
  });
});
