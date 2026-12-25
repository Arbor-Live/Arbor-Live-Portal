"use client";

import { ArrowUUpLeftIcon, PlusIcon } from "@phosphor-icons/react";
import {
  deskGroupLabel,
  portLabel,
  portWingColor,
  wingColorHex,
  type EventPatchAllocation,
  type PatchEditOp,
} from "@arbor/show-file";
import { Button } from "@/components/ui/button";
import { NameInput } from "@/components/events/show-file-studio/channel-inspector";
import { Term } from "@/components/events/show-file-studio/learn-mode";
import { cn } from "@/lib/utils";

/**
 * Every channel in strip order, with its desk name editable inline — Tab
 * walks down the list, so naming a whole night is a run of keystrokes. Inputs
 * left off tonight sit underneath, one click from coming back.
 */
export function ChannelList({
  allocation,
  selectedKey,
  onSelect,
  apply,
  onAddWriteIn,
  canEdit,
}: {
  allocation: EventPatchAllocation;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  onAddWriteIn: () => void;
  canEdit: boolean;
}) {
  const channels = allocation.ports
    .filter((port) => port.used && port.strip !== null)
    .sort((a, b) => (a.strip ?? 0) - (b.strip ?? 0));
  const bandCount = allocation.bandOrder.length;

  return (
    <div className="space-y-3" data-testid="channel-list">
      <div className="border bg-card">
        <div className="hidden grid-cols-[3rem_4.5rem_minmax(0,1fr)_7rem_6rem] gap-3 border-b px-3 py-1.5 text-2xs font-medium tracking-wide text-muted-foreground uppercase md:grid">
          <span>
            <Term id="channelStrip">Ch</Term>
          </span>
          <span>
            <Term id="socket">Socket</Term>
          </span>
          <span>Desk name</span>
          <span>
            <Term id="dca">DCA</Term>
          </span>
          <span className="text-right">
            <Term id="scene">Sets</Term>
          </span>
        </div>
        <ul className="divide-y">
          {channels.map((port) => {
            const sets = Object.keys(port.bandLabels).length;
            return (
              <li
                key={port.rowKey}
                data-testid="channel-row"
                data-row-key={port.rowKey}
                className={cn(
                  "grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-1.5 md:grid-cols-[3rem_4.5rem_minmax(0,1fr)_7rem_6rem]",
                  port.rowKey === selectedKey && "bg-primary/5",
                )}
              >
                <button
                  type="button"
                  className="flex items-center gap-2 text-left text-sm text-muted-foreground tabular-nums hover:text-foreground"
                  data-channel-select=""
                  onClick={() => onSelect(port.rowKey)}
                  aria-label={`Open ${port.label}`}
                >
                  <span
                    className="h-5 w-1 shrink-0"
                    style={{ backgroundColor: wingColorHex(portWingColor(port)) }}
                    aria-hidden
                  />
                  {port.strip}
                </button>
                <span className="hidden text-sm text-muted-foreground tabular-nums md:block">
                  {portLabel(port.snake, port.port)}
                  {port.stereo ? "+" : ""}
                </span>
                <div className="flex min-w-0 items-center gap-2">
                  <NameInput
                    key={`${port.rowKey}:${port.label}`}
                    value={port.label}
                    disabled={!canEdit}
                    ariaLabel={`Desk name for channel ${port.strip}`}
                    className="h-8 min-w-0 border-transparent bg-transparent px-1.5 shadow-none hover:border-input focus-visible:border-input"
                    onCommit={(name) => apply({ type: "rename", key: port.rowKey, name })}
                  />
                  {port.custom ? (
                    <span className="shrink-0 rounded-md bg-status-blue-500/15 px-1.5 py-0.5 text-2xs text-status-blue-700 dark:text-status-blue-200">
                      Write-in
                    </span>
                  ) : port.edited.length > 0 ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-status-blue-500" title="Edited by hand" />
                  ) : null}
                </div>
                <span className="hidden truncate text-sm text-muted-foreground md:block">
                  {deskGroupLabel(port.groupId)}
                </span>
                <span
                  className="text-right text-xs text-muted-foreground tabular-nums"
                  title={Object.keys(port.bandLabels).join(", ")}
                >
                  {bandCount > 0 && sets === bandCount ? "All" : `${sets}/${bandCount}`}
                </span>
              </li>
            );
          })}
        </ul>
        {canEdit ? (
          <div className="border-t px-3 py-2">
            <Button type="button" variant="ghost" size="sm" onClick={onAddWriteIn}>
              <PlusIcon weight="bold" />
              Add a write-in input
            </Button>
          </div>
        ) : null}
      </div>

      {allocation.removed.length > 0 ? (
        <div className="border border-dashed" data-testid="removed-rows">
          <p className="border-b border-dashed px-3 py-1.5 text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            Left off tonight · {allocation.removed.length}
          </p>
          <ul className="divide-y divide-dashed">
            {allocation.removed.map((row) => (
              <li key={row.key} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
                <span className="min-w-0 truncate text-muted-foreground line-through">{row.name}</span>
                {canEdit ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => apply({ type: "restore", key: row.key })}
                  >
                    <ArrowUUpLeftIcon />
                    Put back
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
