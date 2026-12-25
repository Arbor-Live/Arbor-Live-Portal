"use client";

import { useEffect, useMemo, useState } from "react";
import { useAction, useQuery } from "convex/react";
import { CircleNotchIcon, InfoIcon, MicrophoneStageIcon, WarningIcon, WaveformIcon } from "@phosphor-icons/react";
import {
  SHOW_TARGET_LABEL,
  isVocalPort,
  showTargetDesk,
  type EventPatchAllocation,
  type FxRack,
  type FxRackSlot,
  type PatchEditOp,
  type ShowTarget,
  type VocalFxEffect,
} from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import type { SaveStatus } from "@/components/events/show-file-studio/use-show-file-studio";

/**
 * The FX view: every effect slot the downloaded file holds on the desk picked
 * in the toolbar, with what each effect does, what feeds it and where it comes
 * back. The rack is read off the real build (`previewByEventId`), so it shows
 * what the file carries, not a guess. On the WING, each vocal's pitch
 * correction and de-esser switch here, one undo step each.
 */
export function FxRackView({
  eventId,
  target,
  allocation,
  saveStatus,
  apply,
  canEdit,
}: {
  eventId: Id<"events">;
  target: ShowTarget;
  allocation: EventPatchAllocation;
  saveStatus: SaveStatus;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  canEdit: boolean;
}) {
  const { rack, updating, failed } = useFxRack(eventId, target, allocation, saveStatus);
  const desk = showTargetDesk(target);

  return (
    <div className="space-y-3" data-testid="fx-rack">
      <VocalChain allocation={allocation} desk={desk} apply={apply} canEdit={canEdit} />

      <div className="border bg-card">
        <div className="flex items-center gap-2 border-b px-4 py-2.5">
          <WaveformIcon className="size-4 text-muted-foreground" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm font-medium">FX rack · {SHOW_TARGET_LABEL[target]}</p>
          {updating ? (
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />
              Updating
            </span>
          ) : null}
        </div>
        {rack ? (
          <>
            <p className="border-b px-4 py-2.5 text-sm text-muted-foreground">{rack.summary}</p>
            <ul className="divide-y" aria-label="FX slots">
              {groupSlots(rack.slots).map((group) =>
                group.length === 1 && group[0]!.state !== "free" && group[0]!.state !== "desk" ? (
                  <SlotRow key={group[0]!.slot} slot={group[0]!} />
                ) : (
                  <IdleRow key={group[0]!.slot} slots={group} />
                ),
              )}
            </ul>
          </>
        ) : (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {failed ? "Couldn't read the FX rack. Try picking the desk again." : "Reading the FX rack…"}
          </p>
        )}
      </div>

      {rack && rack.notes.length > 0 ? <Notes notes={rack.notes} /> : null}
    </div>
  );
}

/**
 * The rack for the chosen desk, re-read when something it depends on settles:
 * the channels and their vocal switches, or the starting file underneath.
 */
function useFxRack(
  eventId: Id<"events">,
  target: ShowTarget,
  allocation: EventPatchAllocation,
  saveStatus: SaveStatus,
): { rack: FxRack | null; updating: boolean; failed: boolean } {
  const preview = useAction(api.eventShowFileDownload.previewByEventId);
  const [result, setResult] = useState<{ key: string; rack: FxRack | null; failed: boolean } | null>(null);
  const startingFile = useQuery(api.showTemplates.forEvent, { eventId });
  const settled = startingFile !== undefined && (saveStatus === "idle" || saveStatus === "saved");
  const key = useMemo(
    () =>
      JSON.stringify([
        target,
        startingFile?.source,
        startingFile?.active?.uploadedAt,
        allocation.ports
          .filter((port) => port.used && port.strip !== null)
          .map((port) => [port.strip, port.rowKey, port.label, port.groupId, port.vocalFx]),
      ]),
    [target, startingFile, allocation.ports],
  );
  useEffect(() => {
    if (!settled) return;
    let cancelled = false;
    preview({ eventId, target })
      .then((report) => {
        if (!cancelled) setResult({ key, rack: report.fxRack, failed: false });
      })
      .catch(() => {
        if (!cancelled) setResult({ key, rack: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, target, settled, key, preview]);

  // Keep the last rack for this desk on screen while a change saves.
  const rack = result?.rack && result.rack.target === target ? result.rack : null;
  return { rack, updating: rack !== null && result?.key !== key, failed: result?.failed === true };
}

/** Free (or untouched) slots side by side fold into one row: "3–8 · Free". */
function groupSlots(slots: FxRackSlot[]): FxRackSlot[][] {
  const groups: FxRackSlot[][] = [];
  for (const slot of slots) {
    const last = groups.at(-1);
    const idle = slot.state === "free" || slot.state === "desk";
    const head = last?.[0];
    if (
      idle &&
      head &&
      head.state === slot.state &&
      head.model === slot.model &&
      head.premium === slot.premium &&
      head.feedNote === slot.feedNote
    ) {
      last.push(slot);
    } else {
      groups.push([slot]);
    }
  }
  return groups;
}

function slotRange(slots: FxRackSlot[]): string {
  const first = slots[0]!.slot;
  const last = slots.at(-1)!.slot;
  return first === last ? String(first) : `${first}–${last}`;
}

function SlotNumber({ label, premium }: { label: string; premium: boolean | null }) {
  return (
    <div className="w-12 shrink-0">
      <p className="text-sm font-semibold tabular-nums">{label}</p>
      {premium ? (
        <p className="text-3xs tracking-wide text-muted-foreground uppercase" title="Can run the big reverbs and delays">
          Premium
        </p>
      ) : null}
    </div>
  );
}

function SlotRow({ slot }: { slot: FxRackSlot }) {
  return (
    <li className="flex gap-3 px-4 py-3" data-testid={`fx-slot-${slot.slot}`}>
      <SlotNumber label={String(slot.slot)} premium={slot.premium} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-medium">{slot.name}</p>
          {slot.model ? (
            <span className="border px-1.5 text-2xs text-muted-foreground tabular-nums">{slot.model}</span>
          ) : null}
          {slot.state === "loaded" ? (
            <span className="border border-status-blue-500/40 bg-status-blue-500/10 px-1.5 text-2xs text-status-blue-700 dark:text-status-blue-200">
              Nothing sent yet
            </span>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground">{slot.purpose}</p>
        {slot.detail ? <p className="text-xs text-muted-foreground">{slot.detail}</p> : null}
        <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[5rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Fed by</dt>
          <dd className="min-w-0 break-words">
            {slot.feeds.length > 0 ? slot.feeds.join(" · ") : <span className="text-muted-foreground">Nothing yet</span>}
            {slot.feedNote ? <span className="block text-muted-foreground">{slot.feedNote}</span> : null}
          </dd>
          {slot.returns ? (
            <>
              <dt className="text-muted-foreground">Comes back</dt>
              <dd className="min-w-0 break-words">{slot.returns}</dd>
            </>
          ) : null}
        </dl>
      </div>
    </li>
  );
}

/** Free slots, or slots the file leaves as the desk has them. */
function IdleRow({ slots }: { slots: FxRackSlot[] }) {
  const head = slots[0]!;
  const free = head.state === "free";
  return (
    <li className="flex gap-3 px-4 py-2.5" data-testid={`fx-slot-${head.slot}`}>
      <SlotNumber label={slotRange(slots)} premium={head.premium} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className={cn("text-sm", free ? "text-muted-foreground" : "font-medium")}>{head.name}</p>
          {head.model ? (
            <span className="border px-1.5 text-2xs text-muted-foreground">{head.model}</span>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">{free ? head.purpose : head.feedNote ?? head.purpose}</p>
        {!free && head.model ? <p className="text-xs text-muted-foreground">{head.purpose}</p> : null}
      </div>
    </li>
  );
}

const VOCAL_EFFECTS: Array<{ effect: VocalFxEffect; label: string; hint: string }> = [
  { effect: "pitchCorrection", label: "Pitch correction", hint: "Pre insert" },
  { effect: "deEsser", label: "De-esser", hint: "Post insert" },
];

/** Per-vocal pitch correction and de-esser switches (written on the WING only). */
function VocalChain({
  allocation,
  desk,
  apply,
  canEdit,
}: {
  allocation: EventPatchAllocation;
  desk: ReturnType<typeof showTargetDesk>;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  canEdit: boolean;
}) {
  const vocals = allocation.ports
    .filter(isVocalPort)
    .sort((a, b) => (a.strip ?? 0) - (b.strip ?? 0));
  if (vocals.length === 0) return null;
  const wing = desk === "wing";

  return (
    <div className="border bg-card" data-testid="vocal-chain">
      <p className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-medium">
        <MicrophoneStageIcon className="size-4 text-muted-foreground" aria-hidden />
        Vocal chain
      </p>
      <p className="border-b px-4 py-2.5 text-sm text-muted-foreground">
        {wing
          ? "Every vocal gets pitch correction and a de-esser. Switch one off for a singer who doesn't want it, and its FX slot frees up."
          : "Pitch correction and de-essers are written on the WING only. This desk's file doesn't set them, so these switches apply when you build for the WING."}
      </p>
      <ul className="divide-y">
        {vocals.map((port) => (
          <li
            key={port.rowKey}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5"
            data-testid={`vocal-chain-${port.rowKey}`}
          >
            <p className="min-w-0 flex-1 basis-32 truncate text-sm">
              <span className="font-medium">{port.label}</span>
              <span className="text-muted-foreground tabular-nums"> · ch {port.strip}</span>
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              {VOCAL_EFFECTS.map(({ effect, label, hint }) => {
                const id = `vocal-fx-${effect}-${port.rowKey}`;
                const on = port.vocalFx?.[effect] ?? true;
                return (
                  <label key={effect} htmlFor={id} className="flex items-center gap-2 text-sm" title={hint}>
                    <Switch
                      id={id}
                      size="sm"
                      checked={on}
                      disabled={!canEdit}
                      onCheckedChange={(value) =>
                        apply({ type: "setVocalFx", key: port.rowKey, effect, on: value })
                      }
                    />
                    <span className={cn(!on && "text-muted-foreground")}>{label}</span>
                  </label>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A vocal that ran past the engines is a warning; everything else is information. */
function Notes({ notes }: { notes: string[] }) {
  return (
    <ul className="space-y-2" data-testid="fx-rack-notes">
      {notes.map((note) => {
        const warning = /^.+ gets no /.test(note);
        const Icon = warning ? WarningIcon : InfoIcon;
        return (
          <li
            key={note}
            className={cn(
              "flex items-start gap-2 border px-3 py-2 text-sm",
              warning
                ? "border-status-amber-500/40 bg-status-amber-500/10 text-status-amber-700 dark:text-status-amber-500"
                : "border-status-blue-500/40 bg-status-blue-500/10 text-status-blue-700 dark:text-status-blue-200",
            )}
          >
            <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{note}</span>
          </li>
        );
      })}
    </ul>
  );
}
