"use client";

import { useState } from "react";
import { RIDER_SOURCES, RIDER_SOURCE_FAMILY_LABELS } from "@arbor/rider-document";
import {
  MAX_DESK_NAME,
  newCustomInputId,
  portLabel,
  type EventPatchAllocation,
  type PatchEditOp,
  type SnakeId,
} from "@arbor/show-file";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { SearchableSelect } from "@/components/inventory/searchable-select";

const SOURCE_OPTIONS = RIDER_SOURCES.map((source) => ({
  value: source.key,
  label: source.label,
  description: RIDER_SOURCE_FAMILY_LABELS[source.family],
}));

/** Quick picks for the write-ins crews add most. */
const PRESETS: Array<{ name: string; sourceKey: string; stereo?: boolean; di?: boolean }> = [
  { name: "Host mic", sourceKey: "vox.mc" },
  { name: "Spare vox", sourceKey: "vox.lead" },
  { name: "Laptop", sourceKey: "pb", stereo: true, di: true },
  { name: "DJ", sourceKey: "pb.dj", stereo: true, di: true },
  { name: "Crowd mic", sourceKey: "util.ambient" },
  { name: "Acoustic", sourceKey: "gtr.acoustic", di: true },
];

export type WriteInTarget = { snake: SnakeId; port: number } | null;

/**
 * Add an input no rider lists. It patches like a rider row: the role picks its
 * group and colour, and it is live in every set unless limited to some.
 */
export function WriteInDialog({
  open,
  onOpenChange,
  target,
  allocation,
  apply,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Socket to put it on (an empty socket that was clicked), else automatic. */
  target: WriteInTarget;
  allocation: EventPatchAllocation;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="write-in-dialog">
        {open ? (
          <WriteInForm
            target={target}
            allocation={allocation}
            onDone={() => onOpenChange(false)}
            apply={apply}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function WriteInForm({
  target,
  allocation,
  apply,
  onDone,
}: {
  target: WriteInTarget;
  allocation: EventPatchAllocation;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  onDone: () => void;
}) {
  const [name, setName] = useState("");
  const [sourceKey, setSourceKey] = useState("");
  const [stereo, setStereo] = useState(false);
  const [phantom, setPhantom] = useState(false);
  const [di, setDi] = useState(false);
  const [bands, setBands] = useState<string[]>([]);

  function submit() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const id = newCustomInputId();
    const ops: PatchEditOp[] = [
      {
        type: "addCustom",
        input: { id, name: trimmed, sourceKey: sourceKey || undefined, stereo, phantom, di, bands },
      },
    ];
    if (target) ops.push({ type: "move", key: `custom:${id}`, snake: target.snake, port: target.port });
    apply(ops, `Add ${trimmed}`);
    onDone();
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <DialogHeader>
        <DialogTitle>Add a write-in input</DialogTitle>
        <DialogDescription>
          {target
            ? `Patched on socket ${portLabel(target.snake, target.port)}.`
            : "Packed with its family on the next free socket."}{" "}
          For a host mic, a laptop, a guest — anything no rider lists.
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((preset) => (
          <Button
            key={preset.name}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setName(preset.name);
              setSourceKey(preset.sourceKey);
              setStereo(Boolean(preset.stereo));
              setDi(Boolean(preset.di));
            }}
          >
            {preset.name}
          </Button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="write-in-name">Desk name</Label>
          <Input
            id="write-in-name"
            autoFocus
            value={name}
            maxLength={MAX_DESK_NAME}
            placeholder="Host mic"
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="write-in-role">What it is</Label>
          <SearchableSelect
            id="write-in-role"
            value={sourceKey}
            options={SOURCE_OPTIONS}
            placeholder="Pick a role"
            clearable
            onChange={setSourceKey}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <SwitchField id="write-in-stereo" label="Stereo" checked={stereo} onChange={setStereo} />
        <SwitchField id="write-in-di" label="DI" checked={di} onChange={setDi} />
        <SwitchField id="write-in-phantom" label="48V" checked={phantom} onChange={setPhantom} />
      </div>

      {allocation.bandOrder.length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Sets</legend>
          <p className="text-xs text-muted-foreground">Leave all unticked to keep it live all night.</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {allocation.bandOrder.map((band) => (
              <div key={band.fileStem} className="flex items-center gap-2">
                <Checkbox
                  id={`write-in-band-${band.fileStem}`}
                  checked={bands.includes(band.fileStem)}
                  onCheckedChange={(value) =>
                    setBands((current) =>
                      value ? [...current, band.fileStem] : current.filter((stem) => stem !== band.fileStem),
                    )
                  }
                />
                <Label htmlFor={`write-in-band-${band.fileStem}`} className="font-normal">
                  {band.bandName}
                </Label>
              </div>
            ))}
          </div>
        </fieldset>
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim()}>
          Add input
        </Button>
      </DialogFooter>
    </form>
  );
}

function SwitchField({
  id,
  label,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border px-3 py-2">
      <Label htmlFor={id}>{label}</Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
