"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { assetSearchVariants } from "@/lib/asset-scan";
import { SearchableSelect, type SearchableSelectOption } from "./searchable-select";

export type BulkPlaceKind = "location" | "container";

/** Pick where the selected units go: a storage location or a container. */
export function BulkPlaceDialog({
  kind,
  count,
  options,
  busy,
  onOpenChange,
  onConfirm,
}: {
  kind: BulkPlaceKind | null;
  count: number;
  options: SearchableSelectOption[];
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: (option: SearchableSelectOption) => void | Promise<void>;
}) {
  const [value, setValue] = useState("");
  const noun = kind === "container" ? "container" : "location";
  const picked = options.find((option) => option.value === value);

  return (
    <Dialog
      open={kind !== null}
      onOpenChange={(open) => {
        if (!open) setValue("");
        onOpenChange(open);
      }}
    >
      <DialogContent className="sm:max-w-md" data-testid="bulk-place-dialog">
        <DialogHeader>
          <DialogTitle>
            {kind === "container" ? "Put in container" : "Move to location"}
          </DialogTitle>
          <DialogDescription>
            {count.toLocaleString()} item{count === 1 ? "" : "s"} selected.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="bulk-place-select">{kind === "container" ? "Container" : "Location"}</Label>
          <SearchableSelect
            id="bulk-place-select"
            value={value}
            onChange={setValue}
            options={options}
            placeholder={`Choose a ${noun}`}
            emptyLabel={`No ${noun} found`}
            queryVariants={kind === "container" ? assetSearchVariants : undefined}
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!picked || busy}
            onClick={() => picked && void onConfirm(picked)}
          >
            {kind === "container" ? "Put inside" : "Move here"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
