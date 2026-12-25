"use client";

import { ArrowsClockwiseIcon, HeadphonesIcon, WarningIcon } from "@phosphor-icons/react";
import {
  countPatchEdits,
  isLayoutPinned,
  wingColorHex,
  type EventPatchAllocation,
  type PatchEditOp,
  type PatchPlan,
} from "@arbor/show-file";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAppDialog } from "@/components/ui/app-dialog";
import { Term } from "@/components/events/show-file-studio/learn-mode";

/**
 * The night at a glance, shown when no channel is picked: stage boxes, scene
 * recall, what needs a look, and the monitor plan. Also where the whole patch
 * goes back to automatic.
 */
export function NightPanel({
  allocation,
  plan,
  deskWarnings,
  apply,
  canEdit,
}: {
  allocation: EventPatchAllocation;
  plan: PatchPlan;
  /** Extra warnings from the chosen desk (X32 / X Air limits). */
  deskWarnings: string[];
  apply: (ops: PatchEditOp | PatchEditOp[], label?: string) => void;
  canEdit: boolean;
}) {
  const { confirm } = useAppDialog();
  const scopeScenes = plan.scopeScenes ?? true;
  const edits = countPatchEdits(plan);
  const pinned = isLayoutPinned(plan);
  const warnings = [...new Set([...allocation.warnings, ...deskWarnings])];

  return (
    <div className="space-y-4" data-testid="night-panel">
      <div className="divide-y border bg-card">
        <div className="space-y-2 p-4">
          <p className="text-sm font-medium">
            <Term id="stageBox">Stage boxes</Term>
          </p>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={plan.secondSnake ? "two" : "one"}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value) apply({ type: "setSecondSnake", on: value === "two" });
            }}
            aria-label="Stage boxes"
          >
            <ToggleGroupItem value="one" disabled={!allocation.fitsOneBox}>
              One snake
            </ToggleGroupItem>
            <ToggleGroupItem value="two">Two snakes</ToggleGroupItem>
          </ToggleGroup>
          <p className="text-xs text-muted-foreground">
            {!allocation.fitsOneBox
              ? "This bill needs both boxes. Leave an input off to fit one."
              : plan.secondSnake
                ? "Box A fills first; the rest continues on box B (A.17–32)."
                : allocation.monoToFit.length > 0
                  ? `${allocation.monoToFit.join(", ")} run${allocation.monoToFit.length === 1 ? "s" : ""} mono to fit one box.`
                  : "Everything fits on one SD16."}
          </p>
        </div>
        <div className="space-y-2 p-4">
          <p className="text-sm font-medium">
            <Term id="sceneScoping">Scene recall</Term>
          </p>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={scopeScenes ? "scoped" : "full"}
            disabled={!canEdit}
            onValueChange={(value) => {
              if (value) apply({ type: "setScopeScenes", on: value === "scoped" });
            }}
            aria-label="Scene recall"
          >
            <ToggleGroupItem value="scoped">Only what changes</ToggleGroupItem>
            <ToggleGroupItem value="full">Full recall</ToggleGroupItem>
          </ToggleGroup>
          <p className="text-xs text-muted-foreground">
            {scopeScenes
              ? "Band scenes never touch gain, so the kit keeps its soundcheck all night."
              : "Every scene recalls the whole desk. Expect to re-gain between sets."}
          </p>
        </div>
        {canEdit && (edits > 0 || pinned) ? (
          <div className="flex flex-wrap items-center justify-between gap-2 p-4">
            <p className="text-sm text-muted-foreground">
              {[
                edits > 0 ? `${edits} hand edit${edits === 1 ? "" : "s"}` : null,
                pinned ? "sockets arranged by hand" : null,
              ]
                .filter(Boolean)
                .join(" · ")
                .replace(/^./, (c) => c.toUpperCase())}
              .
            </p>
            <div className="flex gap-2">
              {pinned ? (
                <Button type="button" size="sm" variant="outline" onClick={() => apply({ type: "repack" })}>
                  <ArrowsClockwiseIcon />
                  Re-pack
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() =>
                  void (async () => {
                    const ok = await confirm({
                      title: "Reset the show file to the riders?",
                      description:
                        "Every rename, move, write-in and left-off input goes. Undo brings them back while this page is open.",
                      destructive: true,
                      confirmLabel: "Reset everything",
                    });
                    if (ok) apply({ type: "resetAll" });
                  })()
                }
              >
                Reset all
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {warnings.length > 0 ? (
        <div
          className="border border-status-amber-500/40 bg-status-amber-500/10 px-4 py-3"
          data-testid="show-file-warnings"
        >
          <p className="mb-1.5 text-xs font-semibold tracking-wide text-status-amber-700 uppercase dark:text-status-amber-500">
            {warnings.length} to check
          </p>
          <ul className="space-y-1.5 text-sm text-status-amber-700 dark:text-status-amber-500">
            {warnings.map((warning) => (
              <li key={warning} className="flex items-start gap-2">
                <WarningIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>{warning}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {allocation.monitors.length > 0 ? (
        <div className="border bg-card">
          <p className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-medium">
            <HeadphonesIcon className="size-4 text-muted-foreground" aria-hidden />
            <Term id="monitorMix">Monitors</Term>
          </p>
          <ul className="divide-y text-sm">
            {allocation.monitors.map((monitor) => (
              <li key={monitor.bus} className="flex items-center gap-3 px-4 py-2">
                <span
                  className="h-4 w-1 shrink-0"
                  style={{ backgroundColor: wingColorHex(monitor.col) }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{monitor.name}</span>
                  <span className="text-muted-foreground"> · bus {monitor.bus}</span>
                </span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {monitor.outputs.length > 0
                    ? `out ${monitor.outputs.join("+")}`
                    : "no output"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
