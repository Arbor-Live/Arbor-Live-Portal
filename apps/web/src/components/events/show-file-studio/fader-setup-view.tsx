"use client";

import { useMemo, useState, type DragEvent } from "react";
import { LockSimpleIcon } from "@phosphor-icons/react";
import {
  FADER_PRESETS,
  FADER_PRESET_HINT,
  FADER_PRESET_LABEL,
  GROUP_STYLE,
  MELODY_DCA_STYLE,
  VOCAL_FX_DCA_STYLE,
  customIndexToFader,
  faderRefsFromPages,
  faderToCustomIndex,
  portWingColor,
  wingColorHex,
  type EventPatchAllocation,
  type FaderRef,
  type LayerSlot,
  type PatchEditOp,
  type PatchPlan,
} from "@arbor/show-file";
import type { RiderSourceFamily } from "@arbor/rider-document";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Term } from "@/components/events/show-file-studio/learn-mode";

const FADERS = 24;
const USB_FADER = 12;
const DRAG_TYPE = "application/x-arbor-fader";

type Choice = { ref: FaderRef; label: string; detail: string };

/**
 * How the night lands on the WING Compact's 12 faders (USER1, two pages). Pick
 * a preset, or go Custom and arrange every fader: drag one onto another to
 * swap, click one to choose what it rides. Fader 12 is always the USB walk-in
 * music.
 */
export function FaderSetupView({
  allocation,
  plan,
  wing,
  apply,
  canEdit,
}: {
  allocation: EventPatchAllocation;
  plan: PatchPlan;
  /** Whether the desk picked in the toolbar is the WING, the only one these are written for. */
  wing: boolean;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  canEdit: boolean;
}) {
  const custom = plan.faders?.custom;
  const mode = custom ? "custom" : (plan.faders?.preset ?? "smart");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dropOn, setDropOn] = useState<number | null>(null);
  /** The fader whose picker is open. */
  const [picking, setPicking] = useState<number | null>(null);

  // Fader number → what sits there now.
  const byFader = useMemo(() => {
    const map = new Map<number, LayerSlot>();
    for (const page of allocation.layers) {
      page.slots.forEach((slot, index) => {
        map.set((page.page - 1) * 12 + page.positions[index]!, slot);
      });
    }
    return map;
  }, [allocation.layers]);

  const live = useMemo(
    () => allocation.ports.filter((port) => port.used && port.strip !== null),
    [allocation.ports],
  );
  const portByKey = new Map(live.map((port) => [port.rowKey, port]));

  const choices = useMemo<Choice[]>(() => {
    const dcas: Choice[] = allocation.groups.map((group) => ({
      ref: { kind: "dca", group: group.id },
      label: `${group.label} DCA`,
      detail: `Rides every ${group.label.toLowerCase()} channel`,
    }));
    if (allocation.fxDca) {
      dcas.push({ ref: { kind: "dca", group: "fx" }, label: allocation.fxDca.name, detail: "Rides the vocal reverbs" });
    }
    if (allocation.melodyDca) {
      dcas.push({ ref: { kind: "dca", group: "melody" }, label: allocation.melodyDca.name, detail: "Rides the whole band" });
    }
    const channels: Choice[] = [...live]
      .sort((a, b) => a.strip! - b.strip!)
      .map((port) => ({
        ref: { kind: "channel", key: port.rowKey },
        label: port.label,
        detail: `Channel ${port.strip}`,
      }));
    return [{ ref: { kind: "empty" }, label: "Nothing", detail: "Leave this fader blank" }, ...dcas, ...channels];
  }, [allocation, live]);

  const color = (slot: LayerSlot | undefined) => {
    if (!slot) return undefined;
    if (slot.kind === "usb") return wingColorHex(8);
    if (slot.kind === "channel") {
      const port = portByKey.get(slot.key);
      return port ? wingColorHex(portWingColor(port)) : undefined;
    }
    if (slot.ref === "fx") return wingColorHex(VOCAL_FX_DCA_STYLE.col);
    if (slot.ref === "melody") return wingColorHex(MELODY_DCA_STYLE.col);
    return wingColorHex(GROUP_STYLE[slot.ref as RiderSourceFamily]?.col);
  };

  function setMode(next: string) {
    if (next === mode) return;
    if (next === "custom") {
      apply({ type: "setFaderLayout", custom: faderRefsFromPages(allocation.layers) }, "Customise the faders");
      return;
    }
    apply({ type: "setFaderPreset", preset: next as (typeof FADER_PRESETS)[number] });
  }

  /** The custom layout to edit: the stored one, or what's on screen now. */
  const editable = (): FaderRef[] => {
    const base = custom ?? faderRefsFromPages(allocation.layers);
    return Array.from({ length: 23 }, (_, i) => base[i] ?? { kind: "empty" });
  };

  function place(fader: number, ref: FaderRef) {
    const next = editable();
    // A channel or DCA lives on one fader: placing it again moves it.
    const sameAs = (other: FaderRef) =>
      (ref.kind === "channel" && other.kind === "channel" && other.key === ref.key) ||
      (ref.kind === "dca" && other.kind === "dca" && other.group === ref.group);
    if (ref.kind !== "empty") {
      next.forEach((other, i) => {
        if (sameAs(other)) next[i] = { kind: "empty" };
      });
    }
    next[faderToCustomIndex(fader)] = ref;
    apply({ type: "setFaderLayout", custom: next }, `Fader ${fader}: ${labelFor(ref)}`);
  }

  function swap(from: number, to: number) {
    if (from === to || from === USB_FADER || to === USB_FADER) return;
    const next = editable();
    const a = faderToCustomIndex(from);
    const b = faderToCustomIndex(to);
    [next[a], next[b]] = [next[b]!, next[a]!];
    apply({ type: "setFaderLayout", custom: next }, `Swap faders ${from} and ${to}`);
  }

  const labelFor = (ref: FaderRef) =>
    choices.find(
      (choice) =>
        choice.ref.kind === ref.kind &&
        (ref.kind === "empty" ||
          (ref.kind === "channel" && choice.ref.kind === "channel" && choice.ref.key === ref.key) ||
          (ref.kind === "dca" && choice.ref.kind === "dca" && choice.ref.group === ref.group)),
    )?.label ?? "Nothing";

  // Channels with no fader of their own: say how they are reached.
  const onFader = new Set([...byFader.values()].flatMap((slot) => (slot.kind === "channel" ? [slot.key] : [])));
  const dcaOnFader = new Set([...byFader.values()].flatMap((slot) => (slot.kind === "dca" ? [slot.ref] : [])));
  const offFader = live
    .filter((port) => !onFader.has(port.rowKey))
    .sort((a, b) => a.strip! - b.strip!)
    .map((port) => {
      const viaMelody = allocation.melodyDca && port.tags.includes(`#D${allocation.melodyDca.dca}`) && dcaOnFader.has("melody");
      const viaGroup = dcaOnFader.has(port.groupId);
      const via = viaGroup
        ? allocation.groups.find((group) => group.id === port.groupId)?.label
        : viaMelody
          ? allocation.melodyDca!.name
          : null;
      return { port, via };
    });

  return (
    <div className="space-y-3" data-testid="fader-setup">
      <div className="space-y-2 border bg-card px-4 py-3">
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={mode}
          disabled={!canEdit}
          onValueChange={(value) => value && setMode(value)}
          aria-label="Fader setup"
          className="flex-wrap"
        >
          {FADER_PRESETS.map((preset) => (
            <ToggleGroupItem key={preset} value={preset}>
              {FADER_PRESET_LABEL[preset]}
            </ToggleGroupItem>
          ))}
          <ToggleGroupItem value="custom">Custom</ToggleGroupItem>
        </ToggleGroup>
        <p className="text-xs text-muted-foreground" data-testid="fader-setup-hint">
          {mode === "custom"
            ? "Your own order. Drag a fader onto another to swap them, or click one to choose what it rides."
            : FADER_PRESET_HINT[mode]}
        </p>
        {!wing ? (
          <p className="text-xs text-muted-foreground" data-testid="fader-setup-wing-only">
            Faders are written for the WING Compact only. The desk you picked keeps its own layout.
          </p>
        ) : null}
        {mode === "custom" && canEdit ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => apply({ type: "resetFaders" })}>
            Back to smart
          </Button>
        ) : null}
      </div>

      {[0, 1].map((page) => (
        <div key={page} className="border bg-card">
          <p className="border-b px-3 py-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            <Term id="userLayer">USER1</Term> · page {page + 1} · faders {page * 12 + 1}–{page * 12 + 12}
          </p>
          <div className="grid grid-cols-6 gap-px bg-border sm:grid-cols-12">
            {Array.from({ length: 12 }, (_, i) => {
              const fader = page * 12 + i + 1;
              const slot = byFader.get(fader);
              const locked = fader === USB_FADER;
              const editableFader = mode === "custom" && canEdit && !locked;
              const cell = (
                <FaderCell
                  fader={fader}
                  slot={slot}
                  color={color(slot)}
                  locked={locked}
                  draggable={editableFader}
                  dragging={dragFrom === fader}
                  dropTarget={dropOn === fader}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(DRAG_TYPE, String(fader));
                    event.dataTransfer.effectAllowed = "move";
                    setDragFrom(fader);
                  }}
                  onDragEnd={() => {
                    setDragFrom(null);
                    setDropOn(null);
                  }}
                  onDragOver={(event) => {
                    if (!editableFader || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    setDropOn(fader);
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const from = Number(event.dataTransfer.getData(DRAG_TYPE));
                    setDropOn(null);
                    setDragFrom(null);
                    if (from) swap(from, fader);
                  }}
                />
              );
              if (!editableFader) return <div key={fader}>{cell}</div>;
              return (
                <Popover
                  key={fader}
                  open={picking === fader}
                  onOpenChange={(open) => setPicking(open ? fader : null)}
                >
                  <PopoverTrigger asChild>{cell}</PopoverTrigger>
                  <PopoverContent align="start" className="max-h-80 w-64 overflow-y-auto p-1">
                    <p className="px-2 py-1 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
                      Fader {fader} rides
                    </p>
                    {choices.map((choice, index) => (
                      <button
                        key={index}
                        type="button"
                        className="block w-full px-2 py-1.5 text-left text-sm hover:bg-muted"
                        onClick={() => {
                          place(fader, choice.ref);
                          setPicking(null);
                        }}
                      >
                        <span className="block font-medium">{choice.label}</span>
                        <span className="block text-xs text-muted-foreground">{choice.detail}</span>
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              );
            })}
          </div>
        </div>
      ))}

      {offFader.length > 0 ? (
        <div className="border border-dashed px-4 py-3 text-sm" data-testid="faders-off">
          <p className="mb-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            Not on a fader of their own · {offFader.length}
          </p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {offFader.map(({ port, via }) => (
              <li key={port.rowKey}>
                <span className="text-foreground">{port.label}</span> (ch {port.strip}) —{" "}
                {via ? (
                  <>
                    ridden from the {via} <Term id="dca">DCA</Term>
                  </>
                ) : (
                  "only on the desk's channel layers"
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function FaderCell({
  fader,
  slot,
  color,
  locked,
  draggable,
  dragging,
  dropTarget,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  ...rest
}: {
  fader: number;
  slot: LayerSlot | undefined;
  color: string | undefined;
  locked: boolean;
  draggable: boolean;
  dragging: boolean;
  dropTarget: boolean;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (event: DragEvent<HTMLButtonElement>) => void;
}) {
  const kind = !slot ? "" : slot.kind === "dca" ? "DCA" : slot.kind === "usb" ? "USB" : `CH ${slot.strip}`;
  return (
    <button
      type="button"
      {...rest}
      // Only a fader you can rearrange is a control; the rest are a picture.
      disabled={!draggable}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      title={locked ? "Fader 12 is always the USB walk-in music" : slot ? slot.name : "Empty fader"}
      aria-label={`Fader ${fader}: ${slot ? slot.name : "empty"}`}
      data-testid="fader-cell"
      data-fader={fader}
      className={cn(
        "relative flex h-full min-h-20 w-full flex-col justify-between overflow-hidden bg-background px-1.5 pt-2 pb-1 text-left",
        draggable && "cursor-grab hover:bg-muted/50 active:cursor-grabbing",
        dragging && "opacity-40",
        dropTarget && "bg-primary/10 ring-2 ring-primary/60 ring-inset",
      )}
    >
      {color ? <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: color }} aria-hidden /> : null}
      <span className="flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
        {fader}
        {locked ? <LockSimpleIcon className="size-3" aria-hidden /> : null}
      </span>
      <span className="truncate text-2xs font-medium">{slot?.name ?? ""}</span>
      <span className="text-3xs text-muted-foreground uppercase">{kind}</span>
    </button>
  );
}
