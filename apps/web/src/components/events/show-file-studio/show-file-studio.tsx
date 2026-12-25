"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useAction, useQuery } from "convex/react";
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CheckIcon,
  CircleNotchIcon,
  DownloadSimpleIcon,
  FadersIcon,
  FileArrowUpIcon,
  KeyboardIcon,
  WarningIcon,
} from "@phosphor-icons/react";
import {
  SHOW_TARGETS,
  SHOW_TARGET_LABEL,
  BOX_CAPACITY,
  showTargetDesk,
  type PortAssignment,
  type ShowTarget,
  type SnakeId,
} from "@arbor/show-file";
import { api, type Id } from "@/lib/convex-api";
import { downloadBytes } from "@/lib/download-bytes";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { ChannelInspector } from "@/components/events/show-file-studio/channel-inspector";
import { ChannelList } from "@/components/events/show-file-studio/channel-list";
import { DeskImportDialog, type DeskFileText } from "@/components/events/show-file-studio/desk-import-dialog";
import { FxRackView } from "@/components/events/show-file-studio/fx-rack-view";
import { NightPanel } from "@/components/events/show-file-studio/night-panel";
import { FaderSetupView } from "@/components/events/show-file-studio/fader-setup-view";
import { LearnModeToggle, Term } from "@/components/events/show-file-studio/learn-mode";
import { SignalFlowView } from "@/components/events/show-file-studio/signal-flow-view";
import { StageBoxFaceplate } from "@/components/events/show-file-studio/stage-box-faceplate";
import { StartingFileCard } from "@/components/events/show-file-studio/starting-file-card";
import {
  useShowFileStudio,
  type SaveStatus,
  type ShowFileStudio as StudioState,
} from "@/components/events/show-file-studio/use-show-file-studio";
import { WriteInDialog, type WriteInTarget } from "@/components/events/show-file-studio/write-in-dialog";

type DeskReport = { target: ShowTarget; warnings: string[]; scenes: string[] };

/**
 * The Show File Studio: the night's patch, generated from the riders and
 * editable by hand. Every edit re-allocates in the browser (instant), lands on
 * the undo stack, and autosaves to `events.patchPlan` — which is what the
 * downloads, the brief and the night rider all read.
 */
export function ShowFileStudio({
  eventId,
  eventTitle,
  canEdit,
  slots,
}: {
  eventId: Id<"events">;
  eventTitle: string;
  canEdit: boolean;
  /** Extra toolbar content (the assistant plugs in here). */
  slots?: { assistant?: (studio: StudioState) => ReactNode };
}) {
  const studio = useShowFileStudio(eventId);
  const { allocation, diffs, apply, undo, redo, plan, bandOrder } = studio;

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scene, setScene] = useState<string | null>(null);
  const [view, setView] = useState<"faceplate" | "list" | "layers" | "fx" | "flow">("faceplate");
  const [writeIn, setWriteIn] = useState<{ open: boolean; target: WriteInTarget }>({
    open: false,
    target: null,
  });
  const [target, setTarget] = useState<ShowTarget>("wing");
  const [deskImport, setDeskImport] = useState<{ open: boolean; file: DeskFileText | null }>({
    open: false,
    file: null,
  });
  const [fileOver, setFileOver] = useState(false);

  const selectedPort = useMemo(
    () =>
      selectedKey && allocation
        ? allocation.ports.find((p) => p.used && p.strip !== null && p.rowKey === selectedKey) ?? null
        : null,
    [allocation, selectedKey],
  );

  const onMove = useCallback(
    (key: string, snake: SnakeId, port: number) => {
      apply({ type: "move", key, snake, port });
      setSelectedKey(key);
    },
    [apply],
  );

  useStudioShortcuts({
    enabled: studio.status === "ready",
    // Socket keys act on what is on screen: only where the sockets or channels are.
    channelKeys: view === "faceplate" || view === "list",
    canEdit,
    selected: selectedPort,
    ports: allocation?.ports ?? [],
    onSelect: setSelectedKey,
    onMove,
    undo,
    redo,
    apply,
  });
  const startingFile = useQuery(api.showTemplates.forEvent, { eventId });
  const deskWarnings = useDeskWarnings(eventId, target, plan, studio.saveStatus);

  if (studio.status === "loading") {
    return (
      <Card>
        <CardContent className="py-6 text-sm text-muted-foreground">Reading the riders…</CardContent>
      </Card>
    );
  }

  if (!allocation) {
    return (
      <Card data-testid="show-file-studio-empty">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FadersIcon className="size-4 text-muted-foreground" />
            Show file
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
            No rider inputs yet. Book artists on the{" "}
            <Link className="text-primary hover:underline" href={`/dashboard/events/${eventId}/artists`}>
              Lineup
            </Link>{" "}
            and the patch builds itself from their technical riders.
          </p>
        </CardContent>
      </Card>
    );
  }

  const channels = allocation.ports.filter((p) => p.used && p.strip !== null);
  const sockets = allocation.ports.filter((p) => p.used).length;
  const warnings = allocation.warnings.length;
  const summary = [
    `${channels.length} channel${channels.length === 1 ? "" : "s"}`,
    `${sockets}/${allocation.snakes.length * BOX_CAPACITY} sockets`,
    `${bandOrder.length + 1} scenes`,
    `${allocation.monitors.length} monitor mix${allocation.monitors.length === 1 ? "" : "es"}`,
    warnings === 0 ? "nothing to check" : `${warnings} to check`,
  ].join(" · ");

  return (
    <div
      className={cn("relative space-y-4", fileOver && "outline-2 outline-offset-4 outline-primary outline-dashed")}
      data-testid="show-file-studio"
      onDragOver={(event) => {
        // A desk file dragged in from the desktop (not a channel being moved).
        if (!canEdit || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setFileOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFileOver(false);
      }}
      onDrop={(event) => {
        const file = event.dataTransfer.files?.[0];
        if (!canEdit || !file) return;
        event.preventDefault();
        setFileOver(false);
        file
          .text()
          .then((text) => setDeskImport({ open: true, file: { name: file.name, text } }))
          .catch(() => notify.error("Couldn't read that file."));
      }}
    >
      <div className="flex flex-wrap items-center gap-2 border bg-card px-3 py-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!canEdit || !studio.undoLabel}
            onClick={undo}
            aria-label={studio.undoLabel ? `Undo: ${studio.undoLabel}` : "Undo"}
            title={studio.undoLabel ? `Undo: ${studio.undoLabel} (⌘Z)` : "Nothing to undo"}
          >
            <ArrowCounterClockwiseIcon />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={!canEdit || !studio.redoLabel}
            onClick={redo}
            aria-label={studio.redoLabel ? `Redo: ${studio.redoLabel}` : "Redo"}
            title={studio.redoLabel ? `Redo: ${studio.redoLabel} (⇧⌘Z)` : "Nothing to redo"}
          >
            <ArrowClockwiseIcon />
          </Button>
          <SaveIndicator status={studio.saveStatus} onRetry={() => void studio.flush()} />
        </div>

        <div className="order-last w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
          {slots?.assistant?.(studio)}
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <LearnModeToggle />
          <ShortcutsHelp />
          {canEdit ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Import names and settings from a desk file"
              title="Import from the desk (.snap / .scn) — or drop the file here"
              onClick={() => setDeskImport({ open: true, file: null })}
              data-testid="desk-import-open"
            >
              <FileArrowUpIcon />
            </Button>
          ) : null}
          <Select value={target} onValueChange={(value) => setTarget(value as ShowTarget)}>
            <SelectTrigger className="h-8 w-[13.5rem] max-w-full" aria-label="Console">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SHOW_TARGETS.map((value) => (
                <SelectItem key={value} value={value}>
                  {SHOW_TARGET_LABEL[value]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <DownloadButton eventId={eventId} target={target} flush={studio.flush} />
        </div>
      </div>

      <p className="text-sm" data-testid="show-file-summary">
        {summary}
      </p>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={scene ?? "night"}
              onValueChange={(value) => {
                if (value) setScene(value === "night" ? null : value);
              }}
              className="flex-wrap"
              aria-label="Scene"
            >
              <ToggleGroupItem value="night">Default</ToggleGroupItem>
              {bandOrder.map((band) => (
                <ToggleGroupItem key={band.fileStem} value={band.fileStem}>
                  {band.bandName}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <ToggleGroup
              type="single"
              size="sm"
              value={view}
              onValueChange={(value) => {
                if (value) setView(value as typeof view);
              }}
              aria-label="View"
            >
              <ToggleGroupItem value="faceplate">Stage box</ToggleGroupItem>
              <ToggleGroupItem value="list">Channels</ToggleGroupItem>
              <ToggleGroupItem value="layers">Faders</ToggleGroupItem>
              <ToggleGroupItem value="fx">FX</ToggleGroupItem>
              <ToggleGroupItem value="flow">Signal flow</ToggleGroupItem>
            </ToggleGroup>
          </div>

          {scene && view === "faceplate" ? <SceneLegend /> : null}

          {view === "faceplate" ? (
            <StageBoxFaceplate
              allocation={allocation}
              diffs={diffs}
              scene={scene}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
              onMove={onMove}
              onAddAt={(snake, port) => setWriteIn({ open: true, target: { snake, port } })}
              canEdit={canEdit}
            />
          ) : view === "flow" ? (
            <SignalFlowView
              allocation={allocation}
              plan={plan}
              wing={showTargetDesk(target) === "wing"}
              rig={startingFile?.active?.summary}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />
          ) : view === "list" ? (
            <ChannelList
              allocation={allocation}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
              apply={apply}
              onAddWriteIn={() => setWriteIn({ open: true, target: null })}
              canEdit={canEdit}
            />
          ) : view === "fx" ? (
            <FxRackView
              eventId={eventId}
              target={target}
              allocation={allocation}
              saveStatus={studio.saveStatus}
              apply={apply}
              canEdit={canEdit}
            />
          ) : (
            <FaderSetupView
              allocation={allocation}
              plan={plan}
              wing={showTargetDesk(target) === "wing"}
              apply={apply}
              canEdit={canEdit}
            />
          )}

          {view === "faceplate" && allocation.removed.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              Left off tonight: {allocation.removed.map((row) => row.name).join(", ")} ·{" "}
              <button type="button" className="text-primary hover:underline" onClick={() => setView("list")}>
                put back
              </button>
            </p>
          ) : null}
          {view === "faceplate" && canEdit ? (
            <p className="text-xs text-muted-foreground">
              Drag a channel to another socket to move it · click an empty socket for a write-in ·{" "}
              <span className="text-foreground">{eventTitle}</span> downloads exactly what you see.
            </p>
          ) : null}
        </div>

        <aside className="min-w-0">
          {selectedPort ? (
            <ChannelInspector
              key={selectedPort.rowKey}
              port={selectedPort}
              allocation={allocation}
              plan={plan}
              bandOrder={bandOrder}
              apply={apply}
              canEdit={canEdit}
              onClose={() => setSelectedKey(null)}
            />
          ) : (
            <div className="space-y-4">
              <NightPanel
                allocation={allocation}
                plan={plan}
                deskWarnings={deskWarnings}
                apply={apply}
                canEdit={canEdit}
              />
              <StartingFileCard eventId={eventId} canEdit={canEdit} />
            </div>
          )}
        </aside>
      </div>

      <DeskImportDialog
        open={deskImport.open}
        onOpenChange={(open) => setDeskImport((current) => ({ open, file: open ? current.file : null }))}
        eventId={eventId}
        allocation={allocation}
        apply={apply}
        initialFile={deskImport.file}
      />

      <WriteInDialog
        open={writeIn.open}
        onOpenChange={(open) => setWriteIn((current) => ({ ...current, open }))}
        target={writeIn.target}
        allocation={allocation}
        apply={apply}
      />
    </div>
  );
}

function SceneLegend() {
  return (
    <div className="flex flex-wrap gap-3 text-2xs text-muted-foreground">
      <span className="flex items-center gap-1">
        <span className="size-2 border border-status-emerald-500/40 bg-status-emerald-500/10" />
        Same as the set before
      </span>
      <span className="flex items-center gap-1">
        <span className="size-2 border border-status-amber-500/50 bg-status-amber-500/15" />
        <Term id="changeover">Swap on stage</Term>
      </span>
      <span className="line-through">Muted this set</span>
    </div>
  );
}

function SaveIndicator({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  if (status === "idle") return null;
  return (
    <span
      className={cn(
        "ml-1 flex items-center gap-1 text-xs",
        status === "error" ? "text-destructive" : "text-muted-foreground",
      )}
      data-testid="show-file-save-status"
      aria-live="polite"
    >
      {status === "saved" ? (
        <>
          <CheckIcon className="size-3" weight="bold" aria-hidden />
          Saved
        </>
      ) : status === "error" ? (
        <>
          <WarningIcon className="size-3" aria-hidden />
          Not saved
          <button type="button" className="underline underline-offset-2" onClick={onRetry}>
            Try again
          </button>
        </>
      ) : (
        <>
          <CircleNotchIcon className="size-3 animate-spin" aria-hidden />
          Saving
        </>
      )}
    </span>
  );
}

function DownloadButton({
  eventId,
  target,
  flush,
}: {
  eventId: Id<"events">;
  target: ShowTarget;
  flush: () => Promise<boolean>;
}) {
  const download = useAction(api.eventShowFileDownload.downloadByEventId);
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      disabled={busy}
      data-testid="show-file-download"
      onClick={() =>
        void (async () => {
          setBusy(true);
          try {
            // The download builds from the saved plan: land every edit first.
            if (!(await flush())) return;
            const result = await download({ eventId, target });
            downloadBytes(result.bytes, result.fileName, "application/zip");
            if (result.startingFileWarning) notify.warning(result.startingFileWarning);
          } catch (error) {
            notify.error(getConvexErrorMessage(error, "Could not build the show file."));
          } finally {
            setBusy(false);
          }
        })()
      }
    >
      {busy ? <CircleNotchIcon className="animate-spin" /> : <DownloadSimpleIcon />}
      {busy ? "Building…" : "Download"}
    </Button>
  );
}

/**
 * What the chosen desk adds to the allocation's warnings (X32 has no stereo
 * strips, the XR18 no second snake). Re-read after each save settles.
 */
function useDeskWarnings(
  eventId: Id<"events">,
  target: ShowTarget,
  plan: StudioState["plan"],
  saveStatus: SaveStatus,
): string[] {
  const preview = useAction(api.eventShowFileDownload.previewByEventId);
  const [report, setReport] = useState<DeskReport | null>(null);
  const settled = saveStatus === "idle" || saveStatus === "saved";
  const planKey = JSON.stringify(plan);
  useEffect(() => {
    if (!settled || target === "wing") return;
    let cancelled = false;
    preview({ eventId, target })
      .then((result) => {
        if (!cancelled) setReport(result);
      })
      .catch(() => {
        if (!cancelled) setReport(null);
      });
    return () => {
      cancelled = true;
    };
  }, [eventId, target, settled, planKey, preview]);
  return target !== "wing" && report?.target === target ? report.warnings : [];
}

function ShortcutsHelp() {
  const rows: Array<[string, string]> = [
    ["Click / drag", "Inspect / move a channel"],
    ["← → ↑ ↓", "Pick the next socket"],
    ["⌥ + arrows", "Move the channel"],
    ["Enter", "Rename"],
    ["S", "Stereo on/off"],
    ["Delete", "Leave off tonight"],
    ["⌘Z / ⇧⌘Z", "Undo / redo"],
    ["Esc", "Back to the night"],
  ];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Keyboard shortcuts" title="Keyboard shortcuts">
          <KeyboardIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <p className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">Shortcuts</p>
        <ul className="space-y-1.5 text-sm">
          {rows.map(([keys, label]) => (
            <li key={keys} className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">{label}</span>
              <Kbd>{keys}</Kbd>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Socket grid position (box, row of 8, column) for arrow-key navigation. */
function socketIndex(port: Pick<PortAssignment, "snake" | "port">): number {
  return (port.snake === "B" ? BOX_CAPACITY : 0) + port.port - 1;
}

function useStudioShortcuts({
  enabled,
  channelKeys,
  canEdit,
  selected,
  ports,
  onSelect,
  onMove,
  undo,
  redo,
  apply,
}: {
  enabled: boolean;
  /** Whether arrows, Enter, S and Delete act on the selected channel here. */
  channelKeys: boolean;
  canEdit: boolean;
  selected: PortAssignment | null;
  ports: PortAssignment[];
  onSelect: (key: string | null) => void;
  onMove: (key: string, snake: SnakeId, port: number) => void;
  undo: () => void;
  redo: () => void;
  apply: StudioState["apply"];
}) {
  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        target.closest(
          "input, textarea, [contenteditable='true'], [role='dialog'], [role='listbox'], [role='combobox'], [role='menu']",
        )
      ) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      if (mod && event.key.toLowerCase() === "z") {
        if (!canEdit) return;
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        if (!canEdit) return;
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === "Escape") {
        onSelect(null);
        return;
      }
      if (!selected || !channelKeys || mod) return;
      // A focused button, link or toggle keeps its own keys (Enter presses it,
      // arrows walk a toggle group). A socket or a channel number is the
      // exception: it picks the thing being steered.
      if (
        target?.closest("button, a, [role='radio'], [role='switch']") &&
        !target.closest("[data-testid='faceplate-socket'], [data-channel-select]")
      ) {
        return;
      }

      const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -8, ArrowDown: 8 };
      const delta = step[event.key];
      if (delta !== undefined) {
        event.preventDefault();
        const snakes = [...new Set(ports.map((p) => p.snake))];
        const total = snakes.length * BOX_CAPACITY;
        const width = selected.stereo ? 2 : 1;
        const from = socketIndex(selected);
        let to = from + (delta === 1 ? width : delta);
        if (to < 0 || to >= total) return;
        if (event.altKey && canEdit) {
          const snake: SnakeId = to >= BOX_CAPACITY ? "B" : "A";
          onMove(selected.rowKey, snake, (to % BOX_CAPACITY) + 1);
          return;
        }
        // Walk to the next live channel in that direction.
        while (to >= 0 && to < total) {
          const snake: SnakeId = to >= BOX_CAPACITY ? "B" : "A";
          const port = ports.find(
            (p) => p.snake === snake && p.port === (to % BOX_CAPACITY) + 1 && p.used,
          );
          if (port && port.rowKey !== selected.rowKey) {
            onSelect(port.rowKey);
            return;
          }
          to += Math.sign(delta) * (Math.abs(delta) === 8 ? 8 : 1);
        }
        return;
      }
      if (!canEdit) return;
      if (event.key === "Enter") {
        event.preventDefault();
        document.querySelector<HTMLInputElement>("[data-testid='channel-inspector'] input")?.focus();
        return;
      }
      if (event.key.toLowerCase() === "s") {
        event.preventDefault();
        apply({ type: "setStereo", key: selected.rowKey, stereo: !selected.stereo });
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        apply({ type: "remove", key: selected.rowKey });
        onSelect(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, channelKeys, canEdit, selected, ports, onSelect, onMove, undo, redo, apply]);
}
