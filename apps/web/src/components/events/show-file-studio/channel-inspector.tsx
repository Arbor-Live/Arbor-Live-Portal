"use client";

import { useMemo, useRef, useState } from "react";
import {
  ArrowCounterClockwiseIcon,
  CheckIcon,
  EyeSlashIcon,
  TrashIcon,
  XIcon,
} from "@phosphor-icons/react";
import { RIDER_SOURCES, RIDER_SOURCE_FAMILY_LABELS, type RiderSourceFamily } from "@arbor/rider-document";
import {
  DESK_GROUP_ORDER,
  MAX_DESK_NAME,
  SNAKE_SHORT_LABEL,
  WING_COLOR_SWATCHES,
  customIdFromKey,
  deskGroupLabel,
  portLabel,
  portWingColor,
  type EventPatchAllocation,
  type PatchEditOp,
  type PatchPlan,
  type PortAssignment,
  type SnakeId,
} from "@arbor/show-file";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useAppDialog } from "@/components/ui/app-dialog";
import { SearchableSelect } from "@/components/inventory/searchable-select";
import type { GlossaryKey } from "@/components/events/show-file-studio/glossary";
import { Term, TermLabel } from "@/components/events/show-file-studio/learn-mode";
import { cn } from "@/lib/utils";

const NEVER_PHANTOM = new Set(["kick", "snare"]);

const SOURCE_OPTIONS = RIDER_SOURCES.map((source) => ({
  value: source.key,
  label: source.label,
  description: RIDER_SOURCE_FAMILY_LABELS[source.family],
}));

/**
 * Everything about one channel, editable in place: desk name, socket, width,
 * 48V, DCA group, colour, and (for a write-in) its role and which sets use it.
 * Every control applies immediately as one undoable step.
 */
export function ChannelInspector({
  port,
  allocation,
  plan,
  bandOrder,
  apply,
  canEdit,
  onClose,
}: {
  port: PortAssignment;
  allocation: EventPatchAllocation;
  plan: PatchPlan;
  bandOrder: EventPatchAllocation["bandOrder"];
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  canEdit: boolean;
  onClose: () => void;
}) {
  const { confirm } = useAppDialog();
  const key = port.rowKey;
  const customId = customIdFromKey(key);
  const custom = customId ? plan.edits?.custom?.find((entry) => entry.id === customId) : undefined;
  const color = portWingColor(port);
  const phantomLocked = NEVER_PHANTOM.has(port.family);
  const idPrefix = `inspector-${key.replace(/[^a-z0-9]/gi, "-")}`;

  const socketOptions = useMemo(() => {
    const options: Array<{ value: string; label: string; description?: string }> = [];
    for (const snake of allocation.snakes) {
      for (let socket = 1; socket <= 16; socket++) {
        if (port.stereo && socket % 2 === 0) continue;
        const occupant = allocation.ports.find(
          (p) => p.snake === snake && p.port === socket && p.used,
        );
        options.push({
          value: `${snake}:${socket}`,
          label: `${SNAKE_SHORT_LABEL[snake]} · ${portLabel(snake, socket)}${port.stereo ? `–${socket + 1}` : ""}`,
          description:
            occupant?.rowKey === key ? "Here now" : occupant ? `Swap with ${occupant.label}` : "Free",
        });
      }
    }
    return options;
  }, [allocation, port.stereo, key]);

  const riderNames = bandOrder
    .filter((band) => port.bandLabels[band.fileStem] !== undefined)
    .map((band) => ({ band: band.bandName, name: port.bandLabels[band.fileStem]! }));

  return (
    <div className="border bg-card" data-testid="channel-inspector">
      <div className="flex items-start justify-between gap-2 border-b px-4 py-3">
        <div className="min-w-0">
          <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {port.custom ? <Term id="writeIn">Write-in</Term> : <Term id="channelStrip">Channel</Term>} {port.strip} ·{" "}
            <Term id="socket">socket</Term> {portLabel(port.snake, port.port)}
          </p>
          <p className="truncate font-semibold">{port.label}</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Close channel details" onClick={onClose}>
          <XIcon />
        </Button>
      </div>

      <section className="space-y-3 px-4 py-4">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-name`}>Desk name</Label>
          <NameInput
            key={`${key}:${port.label}`}
            id={`${idPrefix}-name`}
            value={port.label}
            disabled={!canEdit}
            onCommit={(name) => apply({ type: "rename", key, name })}
          />
          {riderNames.length > 0 && !port.custom ? (
            <p className="text-xs text-muted-foreground">
              Riders call it{" "}
              {riderNames.map((entry, index) => (
                <span key={entry.band}>
                  {index > 0 ? " · " : ""}
                  <span className="text-foreground">{entry.name}</span> ({entry.band})
                </span>
              ))}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <TermLabel htmlFor={`${idPrefix}-socket`} term="socket">
            Socket
          </TermLabel>
          <SearchableSelect
            id={`${idPrefix}-socket`}
            value={`${port.snake}:${port.port}`}
            options={socketOptions}
            placeholder="Pick a socket"
            disabled={!canEdit}
            onChange={(value) => {
              const [snake, socket] = value.split(":");
              if (!snake || !socket) return;
              apply({ type: "move", key, snake: snake as SnakeId, port: Number(socket) });
            }}
          />
        </div>

        {custom ? (
          <div className="space-y-1.5">
            <Label htmlFor={`${idPrefix}-role`}>What it is</Label>
            <SearchableSelect
              id={`${idPrefix}-role`}
              value={custom.sourceKey ?? ""}
              options={SOURCE_OPTIONS}
              placeholder="Pick a role (sets the group and colour)"
              clearable
              disabled={!canEdit}
              onChange={(sourceKey) =>
                apply({ type: "updateCustom", id: custom.id, patch: { sourceKey: sourceKey || undefined } })
              }
            />
          </div>
        ) : null}
      </section>

      <section className="space-y-3 border-t px-4 py-4">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Signal</h3>
        <ToggleRow
          id={`${idPrefix}-stereo`}
          label="Stereo pair"
          term="stereoPair"
          hint="Two adjacent sockets on one strip, starting on an odd socket."
          checked={port.stereo}
          disabled={!canEdit}
          onChange={(stereo) => apply({ type: "setStereo", key, stereo })}
        />
        <ToggleRow
          id={`${idPrefix}-phantom`}
          label="48V phantom"
          term="phantom"
          hint={phantomLocked ? `A ${port.family} never gets 48V.` : "For condensers and active DIs."}
          checked={port.phantom}
          disabled={!canEdit || phantomLocked}
          onChange={(phantom) => apply({ type: "setPhantom", key, phantom })}
        />
      </section>

      <section className="space-y-3 border-t px-4 py-4">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">Desk</h3>
        <div className="space-y-1.5">
          <TermLabel htmlFor={`${idPrefix}-group`} term="dca">
            DCA group
          </TermLabel>
          <SearchableSelect
            id={`${idPrefix}-group`}
            value={port.groupId}
            options={DESK_GROUP_ORDER.map((group) => ({ value: group, label: deskGroupLabel(group) }))}
            placeholder="Group"
            disabled={!canEdit}
            onChange={(group) => apply({ type: "setGroup", key, group: group as RiderSourceFamily })}
          />
        </div>
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Colour</p>
          <div className="grid grid-cols-9 gap-1" role="radiogroup" aria-label="Desk colour">
            {WING_COLOR_SWATCHES.map((swatch) => (
              <button
                key={swatch.col}
                type="button"
                role="radio"
                aria-checked={swatch.col === color}
                aria-label={swatch.name}
                title={swatch.name}
                disabled={!canEdit}
                onClick={() => apply({ type: "setColor", key, color: swatch.col })}
                className={cn(
                  "flex aspect-square items-center justify-center border border-black/10 transition-transform hover:scale-110 disabled:pointer-events-none",
                  swatch.col === color && "ring-2 ring-foreground ring-offset-1 ring-offset-background",
                )}
                style={{ backgroundColor: swatch.hex }}
              >
                {swatch.col === color ? <CheckIcon className="size-3 text-white mix-blend-difference" weight="bold" /> : null}
              </button>
            ))}
          </div>
          {port.edited.includes("color") ? (
            <button
              type="button"
              className="text-xs text-primary hover:underline"
              onClick={() => apply({ type: "setColor", key, color: null })}
            >
              Use the group colour
            </button>
          ) : null}
        </div>
      </section>

      <section className="space-y-3 border-t px-4 py-4">
        <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
          <Term id="scene">Sets</Term>
        </h3>
        {custom ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">Live in the sets ticked. None ticked means every set.</p>
            {bandOrder.map((band) => {
              const listed = custom.bands ?? [];
              const checked = listed.includes(band.fileStem);
              return (
                <div key={band.fileStem} className="flex items-center gap-2">
                  <Checkbox
                    id={`${idPrefix}-band-${band.fileStem}`}
                    checked={checked}
                    disabled={!canEdit}
                    onCheckedChange={(value) => {
                      const next = value
                        ? [...listed, band.fileStem]
                        : listed.filter((stem) => stem !== band.fileStem);
                      apply({ type: "updateCustom", id: custom.id, patch: { bands: next } });
                    }}
                  />
                  <Label htmlFor={`${idPrefix}-band-${band.fileStem}`} className="font-normal">
                    {band.bandName}
                  </Label>
                </div>
              );
            })}
          </div>
        ) : (
          <ul className="space-y-1 text-sm">
            {bandOrder.map((band) => {
              const name = port.bandLabels[band.fileStem];
              return (
                <li key={band.fileStem} className="flex items-center justify-between gap-2">
                  <span className={cn(!name && "text-muted-foreground")}>{band.bandName}</span>
                  <span className="truncate text-xs text-muted-foreground">{name ?? "Muted"}</span>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {canEdit ? (
        <div className="flex flex-wrap justify-end gap-2 border-t px-4 py-3">
          {!port.custom && port.edited.length > 0 ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => apply({ type: "reset", key })}>
              <ArrowCounterClockwiseIcon />
              Reset to rider
            </Button>
          ) : null}
          {port.custom ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-destructive"
              onClick={() =>
                void (async () => {
                  const ok = await confirm({
                    title: `Delete ${port.label}?`,
                    description: "The write-in comes off the patch and every scene. Undo brings it back.",
                    destructive: true,
                    confirmLabel: "Delete write-in",
                  });
                  if (ok) {
                    apply({ type: "remove", key });
                    onClose();
                  }
                })()
              }
            >
              <TrashIcon />
              Delete
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                apply({ type: "remove", key });
                onClose();
              }}
            >
              <EyeSlashIcon />
              Leave off tonight
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ToggleRow({
  id,
  label,
  term,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  term: GlossaryKey;
  hint: string;
  checked: boolean;
  disabled: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="space-y-0.5">
        <TermLabel htmlFor={id} term={term}>
          {label}
        </TermLabel>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** Commits on Enter or blur; Escape puts the old name back. */
export function NameInput({
  id,
  value,
  disabled,
  onCommit,
  className,
  ariaLabel,
}: {
  id?: string;
  value: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
  className?: string;
  ariaLabel?: string;
}) {
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  const commit = () => {
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(value);
      return;
    }
    const next = draft.trim();
    if (next && next !== value) onCommit(next);
    else setDraft(value);
  };
  return (
    <Input
      id={id}
      value={draft}
      maxLength={MAX_DESK_NAME}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
          (event.target as HTMLInputElement).blur();
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          (event.target as HTMLInputElement).blur();
        }
      }}
    />
  );
}
