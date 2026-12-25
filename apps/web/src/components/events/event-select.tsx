"use client";

import { useMemo } from "react";
import { useQuery } from "convex/react";
import { api } from "@/lib/convex-api";
import { SearchableSelect, type SearchableSelectOption } from "@/components/inventory/searchable-select";
import { formatDate } from "@/lib/format";

/**
 * Searchable event picker — wraps `SearchableSelect`.
 * Use this (or SearchableSelect directly with event options) instead of native `<select>`.
 */
export function EventSelect({
  value,
  onChange,
  placeholder = "Search events…",
  emptyLabel = "Select an event",
  excludeIds,
  disabled,
}: {
  value: string;
  onChange: (eventId: string) => void;
  placeholder?: string;
  emptyLabel?: string;
  /** Events left out of the list (e.g. already linked). */
  excludeIds?: readonly string[];
  disabled?: boolean;
}) {
  const events = useQuery(api.events.list, {});

  const options = useMemo((): SearchableSelectOption[] => {
    const excluded = new Set(excludeIds ?? []);
    return (events ?? [])
      .filter((event) => !excluded.has(event._id))
      .sort((a, b) => b.startAt - a.startAt)
      .map((event) => ({
        value: event._id as string,
        label: event.title,
        description: [formatDate(event.startAt), event.venueName]
          .filter(Boolean)
          .join(" · "),
        keywords: [event.venueName, event.status, event.eventType].filter(Boolean).join(" "),
      }));
  }, [events, excludeIds]);

  return (
    <SearchableSelect
      value={value}
      onChange={onChange}
      options={options}
      placeholder={placeholder}
      emptyLabel={emptyLabel}
      disabled={disabled}
    />
  );
}
