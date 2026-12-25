import type { SearchableSelectOption } from "@/components/inventory/searchable-select";
import { formatVenueKindLabel, type VenueKind } from "@/lib/validations/venues";

export type VenueOption = {
  _id: string;
  name: string;
  path: string;
  kind: string;
  venueType: string;
  nicknames: string[];
};

function toSelectOption(venue: VenueOption): SearchableSelectOption {
  return {
    value: venue._id,
    label: venue.name,
    description: [
      venue.path !== venue.name ? venue.path : null,
      `${formatVenueKindLabel(venue.kind as VenueKind)} · ${venue.venueType}`,
      venue.nicknames.length ? venue.nicknames.join(" · ") : null,
    ]
      .filter(Boolean)
      .join(" · "),
    keywords: [venue.path, ...venue.nicknames].join(" "),
  };
}

/**
 * The venue picker's options: none, the selected venue, and the search
 * results. A selected venue that hasn't loaded reads "Loading…", so the
 * picker never says there is no venue when there is one.
 */
export function venuePickerOptions(args: {
  value: string;
  emptyLabel: string;
  /** The selected venue's row; undefined while it loads. */
  selectedRows: readonly VenueOption[] | undefined;
  searchRows: readonly VenueOption[] | undefined;
}): SearchableSelectOption[] {
  const byId = new Map<string, SearchableSelectOption>();
  byId.set("", { value: "", label: args.emptyLabel });
  if (args.value && args.selectedRows === undefined) {
    byId.set(args.value, { value: args.value, label: "Loading…" });
  }
  for (const venue of [...(args.selectedRows ?? []), ...(args.searchRows ?? [])]) {
    byId.set(venue._id, toSelectOption(venue));
  }
  return [...byId.values()];
}
