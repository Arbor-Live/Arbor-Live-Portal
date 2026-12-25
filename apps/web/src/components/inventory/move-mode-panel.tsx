"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { ArrowUUpLeftIcon, XIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { AssetScanner } from "./asset-scanner";
import { SearchableSelect, type SearchableSelectOption } from "./searchable-select";
import type { Placement } from "./use-bulk-inventory-actions";

type MovedEntry = {
  key: number;
  label: string;
  destination: string;
  previous: Placement;
  alreadyThere: boolean;
  undone: boolean;
};

/**
 * Move mode: pick a storage location, then scan units one after another and
 * each lands there. The list below is the running tally, and every line can
 * be undone, so a wrong scan costs one tap.
 */
export function MoveModePanel({
  locations,
  onClose,
}: {
  locations: SearchableSelectOption[];
  onClose: () => void;
}) {
  const moveScanned = useMutation(api.inventoryBulk.moveScanned);
  const restorePlacement = useMutation(api.inventoryBulk.restorePlacement);
  const [locationId, setLocationId] = useState("");
  const [entries, setEntries] = useState<MovedEntry[]>([]);
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const [nextKey, setNextKey] = useState(1);
  const location = locations.find((option) => option.value === locationId);
  const live = entries.filter((entry) => !entry.undone);

  async function onScan(raw: string): Promise<boolean> {
    if (!location) return false;
    try {
      const result = await moveScanned({
        raw,
        storageLocationId: locationId as Id<"storageLocations">,
      });
      if (result.status === "not_found") {
        setMessage({ tone: "error", text: `No item found for “${raw}”.` });
        return false;
      }
      if (result.status === "skipped") {
        setMessage({ tone: "error", text: result.reason });
        return false;
      }
      setEntries((prev) => [
        { key: nextKey, label: result.label, destination: location.label, previous: result.previous, alreadyThere: result.alreadyThere, undone: false },
        ...prev,
      ]);
      setNextKey((key) => key + 1);
      setMessage(
        result.alreadyThere ? { tone: "info", text: `${result.label} was already in ${location.label}.` } : null,
      );
      return true;
    } catch (error) {
      setMessage({ tone: "error", text: getConvexErrorMessage(error, "Could not move it.") });
      return false;
    }
  }

  async function undo(entry: MovedEntry) {
    try {
      await restorePlacement({ entries: [entry.previous] });
      setEntries((prev) => prev.map((row) => (row.key === entry.key ? { ...row, undone: true } : row)));
      setMessage(null);
    } catch (error) {
      setMessage({ tone: "error", text: getConvexErrorMessage(error, "Could not undo it.") });
    }
  }

  return (
    <div className="space-y-3 border bg-muted/20 p-3" data-testid="move-mode-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Move mode</p>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close move mode" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="move-mode-location">Move scanned items to</Label>
        <SearchableSelect
          id="move-mode-location"
          value={locationId}
          onChange={setLocationId}
          options={locations}
          placeholder="Choose a location"
          emptyLabel="No location found"
        />
      </div>
      {location ? (
        <AssetScanner
          key={locationId}
          onSubmit={onScan}
          autoFocus
          placeholder={`Scan to put in ${location.label}`}
        />
      ) : null}
      {message ? (
        <p className={cn("text-sm", message.tone === "error" ? "text-destructive" : "text-muted-foreground")}>
          {message.text}
        </p>
      ) : null}
      {entries.length ? (
        <div className="space-y-1.5" data-testid="move-mode-log">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {live.length} scanned
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={live.length === 0}
              onClick={() => void undo(live[0]!)}
            >
              <ArrowUUpLeftIcon />
              Undo last
            </Button>
          </div>
          <ul className="max-h-56 divide-y overflow-y-auto border bg-background">
            {entries.map((entry) => (
              <li
                key={entry.key}
                className={cn("flex items-center gap-2 px-3 py-2 text-sm", entry.undone && "text-muted-foreground line-through")}
              >
                <span className="min-w-0 flex-1 truncate font-medium">{entry.label}</span>
                <span className="hidden truncate text-xs text-muted-foreground sm:block">{entry.destination}</span>
                {entry.undone ? (
                  <span className="text-xs no-underline">Put back</span>
                ) : (
                  <Button type="button" variant="ghost" size="sm" onClick={() => void undo(entry)}>
                    Undo
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
