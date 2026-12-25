"use client";

import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { ArrowUUpLeftIcon, XIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { cn } from "@/lib/utils";
import { AssetScanner } from "./asset-scanner";
import { SearchableSelect, type SearchableSelectOption } from "./searchable-select";
import type { PlacedEntry } from "./use-bulk-inventory-actions";

type MovedEntry = {
  key: number;
  label: string;
  destination: string;
  placed: PlacedEntry;
  /** `kept`: it was moved again (or retired, or deleted) since, so the undo left it alone. */
  state: "live" | "undone" | "kept";
};

/** Move mode: scan units one after another into a chosen location; every line can be undone. */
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
  const [undoing, setUndoing] = useState<Set<number>>(() => new Set());
  const undoingRef = useRef<Set<number>>(new Set());
  const location = locations.find((option) => option.value === locationId);
  const live = entries.filter((entry) => entry.state === "live");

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
      if (result.status === "already_there") {
        setMessage({ tone: "info", text: `${result.label} was already in ${location.label}.` });
        return true;
      }
      setEntries((prev) => [
        { key: nextKey, label: result.label, destination: location.label, placed: result.entry, state: "live" },
        ...prev,
      ]);
      setNextKey((key) => key + 1);
      setMessage(
        result.outOnRental
          ? {
              tone: "info",
              text: `${result.label} is still out on ${result.outOnRental}. Only its home changed to ${location.label}; process the return on the event to bring it back.`,
            }
          : null,
      );
      return true;
    } catch (error) {
      setMessage({ tone: "error", text: getConvexErrorMessage(error, "Could not move it.") });
      return false;
    }
  }

  async function undo(entry: MovedEntry) {
    // A double tap must not send a second undo: it would find the unit already back and call it "moved since".
    if (undoingRef.current.has(entry.key)) return;
    undoingRef.current.add(entry.key);
    setUndoing(new Set(undoingRef.current));
    try {
      const result = await restorePlacement({ entries: [entry.placed] });
      const reason = result.skipped[0]?.reason;
      setEntries((prev) =>
        prev.map((row) => (row.key === entry.key ? { ...row, state: reason ? "kept" : "undone" } : row)),
      );
      setMessage(reason ? { tone: "info", text: reason } : null);
    } catch (error) {
      setMessage({ tone: "error", text: getConvexErrorMessage(error, "Could not undo it.") });
    } finally {
      undoingRef.current.delete(entry.key);
      setUndoing(new Set(undoingRef.current));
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
          collapseCamera={entries.length > 0}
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
              disabled={live.length === 0 || undoing.has(live[0]!.key)}
              onClick={() => void undo(live[0]!)}
            >
              <ArrowUUpLeftIcon />
              Undo last
            </Button>
          </div>
          <ul className="max-h-56 divide-y overflow-y-auto border bg-background">
            {entries.map((entry) => (
              <li key={entry.key} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span
                  className={cn(
                    "min-w-0 flex-1 truncate font-medium",
                    entry.state !== "live" && "text-muted-foreground",
                    entry.state === "undone" && "line-through",
                  )}
                >
                  {entry.label}
                </span>
                <span className="hidden truncate text-xs text-muted-foreground sm:block">{entry.destination}</span>
                {entry.state === "undone" ? (
                  <span className="text-xs text-muted-foreground">Put back</span>
                ) : entry.state === "kept" ? (
                  <span className="text-xs text-muted-foreground">Left as is</span>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={undoing.has(entry.key)}
                    onClick={() => void undo(entry)}
                  >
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
