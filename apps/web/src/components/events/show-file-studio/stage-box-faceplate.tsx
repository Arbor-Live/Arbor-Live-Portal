"use client";

import { useState, type DragEvent } from "react";
import { PlusIcon } from "@phosphor-icons/react";
import {
  BOX_CAPACITY,
  SNAKE_LABEL,
  portLabel,
  portWingColor,
  wingColorHex,
  type EventPatchAllocation,
  type PatchDiffPlan,
  type PortAssignment,
  type SnakeId,
  type StageBoxPort,
} from "@arbor/show-file";
import { Term, useLearnMode } from "@/components/events/show-file-studio/learn-mode";
import { cn } from "@/lib/utils";

const DRAG_TYPE = "application/x-arbor-row";

type SceneChange = StageBoxPort["change"];

/**
 * The stage box as the crew sees it: 16 sockets per box, two rows of eight,
 * each showing what plugs in. Drag a channel onto another socket to move it
 * (a same-width channel swaps); click to inspect; an empty socket takes a
 * write-in. With a band scene picked, sockets tint by what that set does.
 */
export function StageBoxFaceplate({
  allocation,
  diffs,
  scene,
  selectedKey,
  onSelect,
  onMove,
  onAddAt,
  canEdit,
}: {
  allocation: EventPatchAllocation;
  diffs: PatchDiffPlan | null;
  /** Band fileStem whose scene tints the sockets, or null for the night. */
  scene: string | null;
  selectedKey: string | null;
  onSelect: (key: string | null) => void;
  onMove: (key: string, snake: SnakeId, port: number) => void;
  onAddAt: (snake: SnakeId, port: number) => void;
  canEdit: boolean;
}) {
  const { on: learning } = useLearnMode();
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);

  const sceneChanges = new Map<string, SceneChange>();
  if (scene && diffs) {
    const step = diffs.steps.find((s) => s.fileStem === scene);
    for (const port of step?.ports ?? []) sceneChanges.set(`${port.snake}:${port.port}`, port.change);
  }

  return (
    <div className="space-y-3" data-testid="stage-box-faceplate">
      {allocation.snakes.map((snake) => {
        const ports = allocation.ports.filter((port) => port.snake === snake);
        return (
          <div key={snake} className="border bg-background">
            <div className="flex items-baseline justify-between gap-2 border-b bg-muted/40 px-3 py-1.5">
              <p className="text-xs font-semibold">
                <Term id="snake">{SNAKE_LABEL[snake]}</Term>
              </p>
              <p className="text-2xs text-muted-foreground tabular-nums">
                {ports.filter((p) => p.used).length}/{BOX_CAPACITY} in use
              </p>
            </div>
            <div className="grid grid-cols-4 gap-1.5 p-2 sm:grid-cols-8">
              {ports.map((port) => {
                // A stereo pair is one wide cell; its right socket draws nothing.
                if (port.used && port.strip === null) return null;
                const id = `${snake}:${port.port}`;
                return (
                  <SocketCell
                    key={id}
                    port={port}
                    selected={port.used && port.rowKey === selectedKey}
                    dropTarget={dropTarget === id}
                    dragging={dragging !== null && dragging === port.rowKey}
                    change={sceneChanges.get(id)}
                    scene={scene}
                    canEdit={canEdit}
                    onClick={() => (port.used ? onSelect(port.rowKey) : canEdit ? onAddAt(snake, port.port) : onSelect(null))}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(DRAG_TYPE, port.rowKey);
                      event.dataTransfer.effectAllowed = "move";
                      setDragging(port.rowKey);
                      onSelect(port.rowKey);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setDropTarget(null);
                    }}
                    onDragOver={(event) => {
                      if (!canEdit || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = "move";
                      setDropTarget(id);
                    }}
                    onDragLeave={() => setDropTarget((current) => (current === id ? null : current))}
                    onDrop={(event) => {
                      event.preventDefault();
                      const key = event.dataTransfer.getData(DRAG_TYPE);
                      setDropTarget(null);
                      setDragging(null);
                      if (key) onMove(key, snake, port.port);
                    }}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
      {learning ? (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-2xs text-muted-foreground" data-testid="faceplate-legend">
          <span>
            Each cell is a <Term id="socket">socket</Term>, numbered as printed on the{" "}
            <Term id="stageBox">stage box</Term>
          </span>
          <span>
            ST <Term id="stereoPair">stereo pair</Term>
          </span>
          <span>
            48V <Term id="phantom">phantom power</Term>
          </span>
          <span>
            DI <Term id="di">direct input</Term>
          </span>
        </p>
      ) : null}
    </div>
  );
}

function SocketCell({
  port,
  selected,
  dropTarget,
  dragging,
  change,
  scene,
  canEdit,
  onClick,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  port: PortAssignment;
  selected: boolean;
  dropTarget: boolean;
  dragging: boolean;
  change: SceneChange;
  scene: string | null;
  canEdit: boolean;
  onClick: () => void;
  onDragStart: (event: DragEvent<HTMLButtonElement>) => void;
  onDragEnd: () => void;
  onDragOver: (event: DragEvent<HTMLButtonElement>) => void;
  onDragLeave: () => void;
  onDrop: (event: DragEvent<HTMLButtonElement>) => void;
}) {
  const label = portLabel(port.snake, port.port);
  const wide = port.used && port.stereo;

  if (!port.used) {
    return (
      <button
        type="button"
        onClick={onClick}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        aria-label={canEdit ? `Add a write-in on socket ${label}` : `Socket ${label}, empty`}
        data-testid="faceplate-socket-empty"
        className={cn(
          "group flex min-h-16 flex-col justify-between border border-dashed px-2 py-1.5 text-left text-muted-foreground transition-colors",
          canEdit && "hover:border-foreground/40 hover:bg-muted/40",
          dropTarget && "border-primary bg-primary/10",
        )}
      >
        <span className="text-2xs tabular-nums">{label}</span>
        {canEdit ? (
          <PlusIcon className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100" aria-hidden />
        ) : null}
      </button>
    );
  }

  const live = scene ? port.bandLabels[scene] !== undefined : true;
  const name = scene && port.bandLabels[scene] ? port.bandLabels[scene] : port.label;
  const color = wingColorHex(portWingColor(port));
  const flags = [port.stereo ? "ST" : null, port.phantom ? "48V" : null, port.di ? "DI" : null].filter(
    Boolean,
  ) as string[];

  return (
    <button
      type="button"
      draggable={canEdit}
      onClick={onClick}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      aria-pressed={selected}
      aria-label={`Socket ${label}: ${port.label}${port.stereo ? ", stereo" : ""}${port.phantom ? ", 48V" : ""}`}
      title={canEdit ? "Click to edit · drag to another socket" : port.label}
      data-testid="faceplate-socket"
      data-row-key={port.rowKey}
      className={cn(
        "relative flex min-h-16 min-w-0 flex-col justify-between overflow-hidden border bg-card px-2 pt-2 pb-1.5 text-left transition-[box-shadow,background-color,opacity]",
        wide && "col-span-2",
        canEdit && "cursor-grab active:cursor-grabbing",
        selected && "ring-2 ring-primary ring-offset-1 ring-offset-background",
        dropTarget && "bg-primary/10 ring-2 ring-primary/60",
        dragging && "opacity-40",
        change === "same" && "border-status-emerald-500/40 bg-status-emerald-500/10",
        change === "physical" && "border-status-amber-500/50 bg-status-amber-500/15",
        scene && !live && "opacity-50",
      )}
    >
      <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: color }} aria-hidden />
      <span className="flex items-center justify-between gap-1 text-2xs text-muted-foreground tabular-nums">
        <span>
          {label}
          {port.stereo ? `–${portLabel(port.snake, port.port + 1).split(" ")[0]}` : ""}
        </span>
        {port.edited.length > 0 || port.custom ? (
          <span
            className="size-1.5 rounded-full bg-status-blue-500"
            title={port.custom ? "Write-in" : "Edited by hand"}
            aria-hidden
          />
        ) : null}
      </span>
      <span className={cn("truncate text-sm font-medium", scene && !live && "line-through")}>{name}</span>
      <span className="flex min-h-4 gap-1">
        {flags.map((flag) => (
          <span
            key={flag}
            className={cn(
              "rounded-md px-1 text-3xs font-semibold",
              flag === "48V"
                ? "bg-status-rose-500/15 text-status-rose-700 dark:text-status-rose-500"
                : "bg-muted text-muted-foreground",
            )}
          >
            {flag}
          </span>
        ))}
      </span>
    </button>
  );
}
