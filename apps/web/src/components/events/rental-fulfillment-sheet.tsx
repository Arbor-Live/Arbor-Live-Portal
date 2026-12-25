"use client";

import { useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { DotsThreeIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { AssetScanner } from "@/components/inventory/asset-scanner";
import { DamageReportWizard } from "@/components/inventory/damage-report-wizard";
import { useSessionViewer } from "@/components/session-shell-provider";
import { Button } from "@/components/ui/button";
import { useAppDialog } from "@/components/ui/app-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";
import {
  optimisticCompleteOutbound,
  optimisticCompleteReturn,
  optimisticResendOutboundEmail,
  optimisticResendReturnEmail,
  optimisticSetOutboundDisposition,
  optimisticSetReturnDisposition,
  optimisticUndoOutboundUnit,
  optimisticUndoReturnUnit,
} from "@/lib/rental-fulfillment-optimistic";
import { cn } from "@/lib/utils";
import {
  DAMAGED_HINT,
  OUTBOUND_OPTIONS,
  RETURN_OPTIONS,
  buildOutboundSections,
  statusLabel,
  type OutboundUnit,
  type ReturnUnit,
} from "./rental-fulfillment-model";

type Direction = "outbound" | "return";
type ListFilter = "remaining" | "done" | "all";
type Phase = "pack" | "exceptions";

type RentalFulfillmentSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  eventId: Id<"events">;
  direction: Direction;
  onMessage?: (message: string) => void;
  onError?: (message: string) => void;
};

// Everything the sheet says about a scan or a settle shares one toast, so the newest replaces the last.
const SHEET_TOAST_ID = "rental-fulfillment-sheet";

function say(message: string) {
  notify.success(message, { id: SHEET_TOAST_ID });
}

const UNDOABLE_RETURN_STATUSES = new Set(["scanned", "manual", "no_tag"]);

function ProgressBar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className="h-full rounded-full bg-foreground transition-[width] duration-200"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function FilterChips({
  value,
  onChange,
  remainingCount,
  doneCount,
}: {
  value: ListFilter;
  onChange: (next: ListFilter) => void;
  remainingCount: number;
  doneCount: number;
}) {
  const chips: Array<{ id: ListFilter; label: string; count: number }> = [
    { id: "remaining", label: "Remaining", count: remainingCount },
    { id: "done", label: "Done", count: doneCount },
    { id: "all", label: "All", count: remainingCount + doneCount },
  ];
  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <button
          key={chip.id}
          type="button"
          onClick={() => onChange(chip.id)}
          className={cn(
            "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
            value === chip.id
              ? "bg-foreground text-background"
              : "bg-muted text-muted-foreground hover:text-foreground",
          )}
        >
          {chip.label} {chip.count}
        </button>
      ))}
    </div>
  );
}

function OptionGuide({ options }: { options: ReadonlyArray<{ label: string; hint: string }> }) {
  return (
    <dl className="space-y-0.5 text-xs">
      {options.map((option) => (
        <div key={option.label} className="flex gap-1.5">
          <dt className="shrink-0 font-medium">{option.label}</dt>
          <dd className="text-muted-foreground">{option.hint}</dd>
        </div>
      ))}
    </dl>
  );
}

export function RentalFulfillmentSheet({
  open,
  onOpenChange,
  eventId,
  direction,
  onError,
}: RentalFulfillmentSheetProps) {
  const dialog = useAppDialog();
  const viewer = useSessionViewer();
  const canRetire = Boolean(viewer?.isAdmin || viewer?.verticals?.includes("Operations"));

  const startOutbound = useMutation(api.eventRentalFulfillment.startOutbound);
  const scanOutbound = useMutation(api.eventRentalFulfillment.scanOutboundAsset);
  const addToCompletedOutbound = useMutation(api.eventRentalFulfillment.addToCompletedOutbound);
  const setOutboundDisposition = useMutation(
    api.eventRentalFulfillment.setOutboundDisposition,
  ).withOptimisticUpdate(optimisticSetOutboundDisposition);
  const replaceOutboundUnit = useMutation(api.eventRentalFulfillment.replaceOutboundUnit);
  const resolveRemainingOutbound = useMutation(api.eventRentalFulfillment.resolveRemainingOutbound);
  const undoOutboundUnit = useMutation(
    api.eventRentalFulfillment.undoOutboundUnit,
  ).withOptimisticUpdate(optimisticUndoOutboundUnit);
  const completeOutbound = useMutation(
    api.eventRentalFulfillment.completeOutbound,
  ).withOptimisticUpdate(optimisticCompleteOutbound);
  const resendOutboundClientEmail = useMutation(
    api.eventRentalFulfillment.resendOutboundClientEmail,
  ).withOptimisticUpdate(optimisticResendOutboundEmail);
  const startReturn = useMutation(api.eventRentalFulfillment.startReturn);
  const scanReturn = useMutation(api.eventRentalFulfillment.scanReturnAsset);
  const lateCheckIn = useMutation(api.eventRentalFulfillment.lateCheckInReturnAsset);
  const setReturnDisposition = useMutation(
    api.eventRentalFulfillment.setReturnDisposition,
  ).withOptimisticUpdate(optimisticSetReturnDisposition);
  const resolveRemainingReturn = useMutation(api.eventRentalFulfillment.resolveRemainingReturn);
  const markMissingFound = useMutation(api.eventRentalFulfillment.markMissingFound);
  const retireItem = useMutation(api.inventoryLifecycle.retire);
  const undoReturnUnit = useMutation(
    api.eventRentalFulfillment.undoReturnUnit,
  ).withOptimisticUpdate(optimisticUndoReturnUnit);
  const completeReturn = useMutation(
    api.eventRentalFulfillment.completeReturn,
  ).withOptimisticUpdate(optimisticCompleteReturn);
  const resendReturnClientEmail = useMutation(
    api.eventRentalFulfillment.resendReturnClientEmail,
  ).withOptimisticUpdate(optimisticResendReturnEmail);

  const outbound = useQuery(
    api.eventRentalFulfillment.getOutboundWorkspace,
    open && direction === "outbound" ? { eventId } : "skip",
  );
  const returnWs = useQuery(
    api.eventRentalFulfillment.getReturnWorkspace,
    open && direction === "return" ? { eventId } : "skip",
  );

  const [busy, setBusy] = useState(false);
  const lateUndoRef = useRef(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [damageForUnitId, setDamageForUnitId] = useState<Id<"eventRentalUnits"> | null>(null);
  const [damageItemId, setDamageItemId] = useState<Id<"inventoryItems"> | undefined>();
  const [showReceipt, setShowReceipt] = useState(false);
  const [completeWarning, setCompleteWarning] = useState<string | null>(null);
  const [listFilter, setListFilter] = useState<ListFilter>("remaining");
  const [phase, setPhase] = useState<Phase>("pack");
  const [replaceTarget, setReplaceTarget] = useState<OutboundUnit | null>(null);

  const rented = useQuery(
    api.eventRentalFulfillment.listRentedEquipment,
    open &&
      (showReceipt || (direction === "outbound" && outbound?.status === "completed"))
      ? { eventId }
      : "skip",
  );
  const summary = useQuery(
    api.eventRentalFulfillment.getFulfillmentSummary,
    open ? { eventId } : "skip",
  );

  const outboundUnits = useMemo(
    () => (outbound?.units ?? []) as OutboundUnit[],
    [outbound?.units],
  );
  const hintTypeKey = useMemo(
    () => [...new Set(outboundUnits.map((unit) => unit.typeId).filter(Boolean))].sort().join(","),
    [outboundUnits],
  );
  const pickHints = useQuery(
    api.eventRentalFulfillment.getOutboundPickHints,
    open && direction === "outbound" && outbound?.status === "in_progress" && hintTypeKey
      ? { typeIds: hintTypeKey.split(",") as Id<"inventoryTypes">[] }
      : "skip",
  );
  const returnUnits = useMemo(
    () => (returnWs?.units ?? []) as ReturnUnit[],
    [returnWs?.units],
  );

  const pendingOutbound = useMemo(
    () => outboundUnits.filter((unit) => unit.outboundStatus === "pending"),
    [outboundUnits],
  );
  const doneOutbound = useMemo(
    () => outboundUnits.filter((unit) => unit.outboundStatus !== "pending"),
    [outboundUnits],
  );
  const pendingReturn = useMemo(
    () => returnUnits.filter((unit) => (unit.returnStatus ?? "pending") === "pending"),
    [returnUnits],
  );
  const doneReturn = useMemo(
    () => returnUnits.filter((unit) => (unit.returnStatus ?? "pending") !== "pending"),
    [returnUnits],
  );

  const pendingCount = direction === "outbound" ? pendingOutbound.length : pendingReturn.length;
  const doneCount = direction === "outbound" ? doneOutbound.length : doneReturn.length;
  const totalCount = pendingCount + doneCount;

  const progressDone =
    direction === "outbound"
      ? (outbound?.needs ?? []).reduce((sum, need) => sum + need.quantityFulfilled, 0)
      : doneCount;
  const progressTotal =
    direction === "outbound"
      ? (outbound?.needs ?? []).reduce((sum, need) => sum + need.quantityRequired, 0)
      : totalCount;

  const clientNotify =
    direction === "outbound" ? outbound?.clientNotify : returnWs?.clientNotify;
  const clientEmailAlreadyQueued =
    direction === "outbound"
      ? outbound?.clientEmailAlreadyQueued
      : returnWs?.clientEmailAlreadyQueued;

  const inProgress =
    direction === "outbound"
      ? outbound?.status === "in_progress"
      : returnWs?.status === "in_progress";
  const showCompletedOutbound =
    direction === "outbound" && (showReceipt || outbound?.status === "completed");
  const showCompletedReturn = direction === "return" && returnWs?.status === "completed";
  const isExceptions = phase === "exceptions" && inProgress && pendingCount > 0;
  const isLoading =
    open && (direction === "outbound" ? outbound === undefined : returnWs === undefined);
  const canLateAdd = showCompletedOutbound && !summary?.returnCompleted;
  const canLateCheckIn =
    showCompletedReturn && Boolean(returnWs?.missingUnits.some((missing) => !missing.retired));

  // A unit settled another way (here or by a teammate) must not keep Replace armed for the next scan.
  if (replaceTarget && outbound && !pendingOutbound.some((unit) => unit._id === replaceTarget._id)) {
    setReplaceTarget(null);
  }
  // Nothing left to settle: back to the normal view, so a later Undo doesn't reopen leftovers.
  if (phase === "exceptions" && inProgress && (direction === "outbound" ? outbound : returnWs) && pendingCount === 0) {
    setPhase("pack");
  }

  const visibleOutbound = useMemo(() => {
    if (listFilter === "remaining" || isExceptions) return pendingOutbound;
    if (listFilter === "done") return doneOutbound;
    return outboundUnits;
  }, [listFilter, isExceptions, pendingOutbound, doneOutbound, outboundUnits]);

  const visibleReturn = useMemo(() => {
    if (listFilter === "remaining" || isExceptions) return pendingReturn;
    if (listFilter === "done") return doneReturn;
    return returnUnits;
  }, [listFilter, isExceptions, pendingReturn, doneReturn, returnUnits]);

  const outboundSections = useMemo(
    () => buildOutboundSections(visibleOutbound, pickHints, outboundUnits),
    [visibleOutbound, pickHints, outboundUnits],
  );

  function resetUiState() {
    setShowReceipt(false);
    setCompleteWarning(null);
    setListFilter("remaining");
    setPhase("pack");
    setLocalError(null);
    setReplaceTarget(null);
  }

  function closeSheet() {
    resetUiState();
    onOpenChange(false);
  }

  function reportError(err: unknown) {
    const message = getConvexErrorMessage(err);
    setLocalError(message);
    onError?.(message);
  }

  async function ensureStarted() {
    if (busy) return;
    setBusy(true);
    setLocalError(null);
    try {
      if (direction === "outbound") {
        await startOutbound({ eventId });
      } else {
        await startReturn({ eventId });
      }
      setPhase("pack");
      setListFilter("remaining");
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  async function undoLateExtra(unitId: Id<"eventRentalUnits">) {
    if (lateUndoRef.current) return;
    lateUndoRef.current = true;
    try {
      await undoOutboundUnit({ unitId });
    } catch (err) {
      setLocalError(getConvexErrorMessage(err));
    } finally {
      lateUndoRef.current = false;
    }
  }

  async function undoScan(unitIds: Id<"eventRentalUnits">[]) {
    try {
      await Promise.all(unitIds.map((unitId) => undoOutboundUnit({ unitId })));
      say("Scan undone.");
    } catch (err) {
      reportError(err);
    }
  }

  async function scanForOutbound(raw: string) {
    if (replaceTarget) {
      const target = replaceTarget;
      const result = await replaceOutboundUnit({ unitId: target._id, raw });
      setReplaceTarget(null);
      say(`${target.label} replaced with ${result.assetId}.`);
      return;
    }
    if (!outbound) await startOutbound({ eventId });
    const result =
      outbound?.status === "completed"
        ? await addToCompletedOutbound({ eventId, raw })
        : await scanOutbound({ eventId, raw });

    if (result.addedCount > 0) {
      const extras = result.addedLabels.join(", ");
      notify.warning(
        result.checkedOffCount === 0
          ? `${extras} isn’t on the list. Added as an extra.`
          : `Checked ${result.checkedOffCount}. ${extras} isn’t on the list, so it was added as an extra.`,
        { id: SHEET_TOAST_ID, action: { label: "Undo", onClick: () => undoScan(result.unitIds) } },
      );
      return;
    }
    const total = result.checkedOffCount;
    say(
      total > 1
        ? `${result.assetId}: checked ${total} (incl. contents)`
        : `Checked ${result.assetId}`,
    );
  }

  async function scanForReturn(raw: string) {
    if (returnWs?.status === "completed") {
      const result = await lateCheckIn({ eventId, raw });
      say(
        result.checkedInCount > 1
          ? `${result.assetId}: found and checked in ${result.checkedInCount} (incl. contents)`
          : `${result.label} found and checked in.`,
      );
      return;
    }
    const result = await scanReturn({ eventId, raw });
    say(
      result.checkedInCount > 1
        ? `${result.assetId}: checked in ${result.checkedInCount} (incl. contents)`
        : `Checked in ${result.assetId}`,
    );
  }

  async function handleScan(raw: string) {
    setBusy(true);
    setLocalError(null);
    try {
      if (direction === "outbound") {
        await scanForOutbound(raw);
      } else {
        await scanForReturn(raw);
      }
      return true;
    } catch (err) {
      reportError(err);
      // Tells the scanner the read failed, so it doesn't confirm it.
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleComplete() {
    setReplaceTarget(null);
    setBusy(true);
    setLocalError(null);
    setCompleteWarning(null);
    if (direction === "outbound") {
      setShowReceipt(true);
    }
    try {
      if (direction === "outbound") {
        const result = await completeOutbound({ eventId });
        setPhase("pack");
        if (result.emailWarning) {
          setCompleteWarning(result.emailWarning);
        } else {
          say(
            `Delivery complete. ${result.rentedCount} item(s) rented. Client notified.`,
          );
        }
      } else {
        const result = await completeReturn({ eventId });
        setPhase("pack");
        if (result.emailWarning) {
          setCompleteWarning(result.emailWarning);
        } else {
          say("Return complete. Client notified.");
        }
        if (result.missingCount > 0) {
          notify.warning(
            `${result.missingCount} item${result.missingCount === 1 ? "" : "s"} missing. Scan or mark them found here if they turn up.`,
            { id: SHEET_TOAST_ID },
          );
        } else if (!result.emailWarning) {
          closeSheet();
        }
      }
    } catch (err) {
      if (direction === "outbound") {
        setShowReceipt(false);
      }
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  function requestComplete() {
    if (pendingCount > 0) {
      setPhase("exceptions");
      setListFilter("remaining");
      return;
    }
    void handleComplete();
  }

  async function handleResendClientEmail() {
    setBusy(true);
    setLocalError(null);
    try {
      const result =
        direction === "outbound"
          ? await resendOutboundClientEmail({ eventId })
          : await resendReturnClientEmail({ eventId });
      if (result.emailWarning) {
        setCompleteWarning(result.emailWarning);
      } else {
        setCompleteWarning(null);
        say("Client notification sent.");
      }
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  async function resolveAllRemaining() {
    setReplaceTarget(null);
    setBusy(true);
    setLocalError(null);
    try {
      const { resolvedCount } =
        direction === "outbound"
          ? await resolveRemainingOutbound({ eventId, status: "no_tag" })
          : await resolveRemainingReturn({ eventId, outcome: "came_back" });
      const noun = `${resolvedCount} item${resolvedCount === 1 ? "" : "s"}`;
      say(
        direction === "outbound" ? `${noun} sent without scanning.` : `${noun} marked as back.`,
      );
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  async function skipSubstituteScan() {
    if (!replaceTarget || busy) return;
    const target = replaceTarget;
    setBusy(true);
    try {
      await replaceOutboundUnit({ unitId: target._id });
      setReplaceTarget(null);
      say(`${target.label} marked replaced.`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  async function markFound(unitId: Id<"eventRentalUnits">, label: string) {
    if (busy) return;
    setBusy(true);
    try {
      await markMissingFound({ unitId });
      say(`${label} marked found.`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  async function retireAsLost(missing: { inventoryItemId?: Id<"inventoryItems">; label: string; assetId?: string }) {
    if (!missing.inventoryItemId || busy) return;
    const name = missing.assetId ? `${missing.label} (${missing.assetId})` : missing.label;
    const confirmed = await dialog.confirm({
      title: `Retire ${name} as lost?`,
      description: "It leaves service. You can reinstate it from Inventory if it turns up.",
      confirmLabel: "Retire as lost",
      destructive: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await retireItem({ id: missing.inventoryItemId, reason: "lost", includeContents: false });
      say(`${name} retired as lost.`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy(false);
    }
  }

  function setOutbound(unit: OutboundUnit, status: "replace" | "no_tag" | "removed") {
    if (status === "replace") {
      setReplaceTarget(unit);
      return;
    }
    void setOutboundDisposition({ unitId: unit._id, status }).catch((err) =>
      setLocalError(getConvexErrorMessage(err)),
    );
  }

  function setReturn(unit: ReturnUnit, status: "no_tag" | "missing" | "manual") {
    void setReturnDisposition({ unitId: unit._id, status }).catch((err) =>
      setLocalError(getConvexErrorMessage(err)),
    );
  }

  function startDamage(unit: ReturnUnit) {
    if (!unit.inventoryItemId) return;
    setDamageForUnitId(unit._id);
    setDamageItemId(unit.inventoryItemId);
  }

  const title = direction === "outbound" ? "Process delivery" : "Process return";
  const completeLabel = direction === "outbound" ? "Complete delivery" : "Complete return";
  const scannerLabel = replaceTarget
    ? `Scan what went instead of ${replaceTarget.label}`
    : canLateAdd
      ? "Add a forgotten item"
      : canLateCheckIn
        ? "Late check-in"
        : "Scan asset";

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) resetUiState();
          onOpenChange(next);
        }}
      >
        <SheetContent
          side="right"
          className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        >
          <SheetHeader className="shrink-0 border-b">
            <SheetTitle>{title}</SheetTitle>
            <SheetDescription>
              {isExceptions
                ? "Say what happened to what wasn’t scanned, then complete."
                : "Scan tags to check items off, or skip scanning and settle the rest when you complete."}
            </SheetDescription>
          </SheetHeader>

          <div className="flex min-h-0 flex-1 flex-col">
            {isLoading ? (
              <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            ) : null}

            {!isLoading && !inProgress && !showReceipt && !showCompletedReturn ? (
              <div className="space-y-3 p-4">
                {summary?.returnCompleted && direction === "return" ? (
                  <p className="text-sm text-muted-foreground">
                    Return already completed for this event.
                  </p>
                ) : outbound?.status === "completed" && direction === "outbound" ? (
                  <p className="text-sm text-muted-foreground">
                    Delivery already completed for this event.
                  </p>
                ) : (
                  <Button type="button" onClick={() => void ensureStarted()} disabled={busy}>
                    Start {direction === "outbound" ? "delivery" : "return"}
                  </Button>
                )}
              </div>
            ) : null}

            {inProgress || showCompletedOutbound || showCompletedReturn ? (
              <>
                <div className="shrink-0 space-y-3 border-b bg-popover px-4 py-3">
                  {inProgress ? (
                    <>
                      <div className="flex items-end justify-between gap-3">
                        <div>
                          <p className="text-2xl font-semibold tracking-tight tabular-nums">
                            {progressDone}
                            <span className="text-base font-normal text-muted-foreground">
                              {" "}
                              / {progressTotal}
                            </span>
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {direction === "outbound" ? "Packed" : "Checked in"}
                            {pendingCount > 0 ? ` · ${pendingCount} remaining` : " · all clear"}
                          </p>
                        </div>
                        {clientNotify && !clientNotify.canNotify ? (
                          <p className="max-w-40 text-right text-2xs leading-snug text-status-amber-700 dark:text-status-amber-300">
                            No invoice client email. Won’t notify on complete
                          </p>
                        ) : clientNotify?.email ? (
                          <p className="max-w-40 truncate text-right text-2xs text-muted-foreground">
                            Notify {clientNotify.email}
                          </p>
                        ) : null}
                      </div>
                      <ProgressBar value={progressDone} max={progressTotal || 1} />
                      {!isExceptions ? (
                        <FilterChips
                          value={listFilter}
                          onChange={setListFilter}
                          remainingCount={pendingCount}
                          doneCount={doneCount}
                        />
                      ) : (
                        <div className="space-y-2 rounded-md border border-status-amber-500/40 bg-status-amber-500/10 px-3 py-2 text-sm text-status-amber-900 dark:text-status-amber-200">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span>
                              {pendingCount} not scanned
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy || pendingCount === 0}
                              onClick={() => void resolveAllRemaining()}
                            >
                              {direction === "outbound"
                                ? "Sent without scanning"
                                : "All came back"}
                            </Button>
                          </div>
                          <OptionGuide
                            options={
                              direction === "outbound"
                                ? OUTBOUND_OPTIONS
                                : [...RETURN_OPTIONS, { label: "Damaged", hint: DAMAGED_HINT }]
                            }
                          />
                        </div>
                      )}
                    </>
                  ) : null}

                  {replaceTarget ? (
                    <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm">
                      <span className="min-w-0 truncate">Scan the substitute, or skip it.</span>
                      <div className="flex shrink-0 gap-1">
                        <Button type="button" size="sm" variant="outline" onClick={() => void skipSubstituteScan()}>
                          Skip scan
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setReplaceTarget(null)}>
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {inProgress || canLateAdd || canLateCheckIn ? (
                    <AssetScanner
                      key={inProgress ? "pack" : canLateAdd ? "late-add" : "late-check-in"}
                      onSubmit={handleScan}
                      disabled={busy}
                      autoFocus
                      label={scannerLabel}
                      collapseCamera={isExceptions && !replaceTarget}
                    />
                  ) : null}

                  {localError ? <p className="text-sm text-destructive">{localError}</p> : null}
                  {completeWarning ? (
                    <p className="rounded border border-status-amber-500/40 bg-status-amber-500/10 px-3 py-2 text-sm text-status-amber-900 dark:text-status-amber-200">
                      {completeWarning}
                    </p>
                  ) : null}
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                  {direction === "outbound" && outbound && inProgress ? (
                    <div className="space-y-4">
                      {outboundSections.map((section) => (
                        <section key={section.title ?? "all"} className="space-y-3">
                          {section.title ? (
                            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                              {section.title}
                            </h3>
                          ) : null}
                          {section.groups.map((group) => {
                            const need = outbound.needs.find((row) => row.label === group.label);
                            const groupDone = group.units.filter(
                              (unit) => unit.outboundStatus !== "pending",
                            ).length;
                            return (
                              <div key={group.label} className="space-y-1.5">
                                <div className="flex items-baseline justify-between gap-2">
                                  <h4 className="text-sm font-medium">{group.label}</h4>
                                  <span className="text-xs tabular-nums text-muted-foreground">
                                    {need
                                      ? `${need.quantityFulfilled}/${need.quantityRequired}`
                                      : `${groupDone}/${group.units.length}`}
                                  </span>
                                </div>
                                {group.tags.length ? (
                                  <p className="truncate text-xs text-muted-foreground">
                                    Try {group.tags.join(" · ")}
                                  </p>
                                ) : null}
                                <ul className="space-y-1">
                                  {group.units.map((unit) => {
                                    const isPending = unit.outboundStatus === "pending";
                                    const isExtra = !isPending && !unit.pullListItemId;
                                    return (
                                      <li
                                        key={unit._id}
                                        className={cn(
                                          "flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-sm",
                                          isPending ? "bg-background" : "bg-muted/40 text-muted-foreground",
                                        )}
                                      >
                                        <div className="min-w-0">
                                          <div className="truncate">
                                            {isPending ? "○" : "✓"}{" "}
                                            {unit.assetId ?? (isPending ? "Not scanned" : statusLabel(unit.outboundStatus))}
                                            {isExtra ? (
                                              <span className="ml-2 rounded-full bg-status-amber-500/15 px-2 py-0.5 text-2xs font-medium text-status-amber-800 dark:text-status-amber-200">
                                                Extra
                                              </span>
                                            ) : null}
                                          </div>
                                          {!isPending && unit.outboundStatus !== "scanned" ? (
                                            <div className="text-xs">{statusLabel(unit.outboundStatus)}</div>
                                          ) : null}
                                        </div>
                                        {isPending && isExceptions ? (
                                          <div className="flex shrink-0 flex-wrap gap-1">
                                            {OUTBOUND_OPTIONS.map((option) => (
                                              <Button
                                                key={option.status}
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                disabled={busy}
                                                onClick={() => setOutbound(unit, option.status)}
                                              >
                                                {option.label}
                                              </Button>
                                            ))}
                                          </div>
                                        ) : null}
                                        {isPending && !isExceptions ? (
                                          <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                              <Button
                                                type="button"
                                                size="icon-sm"
                                                variant="ghost"
                                                disabled={busy}
                                                aria-label={`Exceptions for ${unit.label}`}
                                              >
                                                <DotsThreeIcon />
                                              </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent align="end" className="w-64">
                                              {OUTBOUND_OPTIONS.map((option) => (
                                                <DropdownMenuItem
                                                  key={option.status}
                                                  onClick={() => setOutbound(unit, option.status)}
                                                >
                                                  <span className="flex flex-col">
                                                    <span>{option.label}</span>
                                                    <span className="text-xs text-muted-foreground">{option.hint}</span>
                                                  </span>
                                                </DropdownMenuItem>
                                              ))}
                                            </DropdownMenuContent>
                                          </DropdownMenu>
                                        ) : null}
                                        {!isPending ? (
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            disabled={busy}
                                            onClick={() =>
                                              void undoOutboundUnit({ unitId: unit._id }).catch((err) =>
                                                setLocalError(getConvexErrorMessage(err)),
                                              )
                                            }
                                          >
                                            Undo
                                          </Button>
                                        ) : null}
                                      </li>
                                    );
                                  })}
                                </ul>
                              </div>
                            );
                          })}
                        </section>
                      ))}
                      {!visibleOutbound.length ? (
                        <p className="text-sm text-muted-foreground">
                          {listFilter === "remaining"
                            ? "Nothing remaining. Ready to complete."
                            : "No items in this filter."}
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {direction === "return" && returnWs && inProgress ? (
                    <ul className="space-y-1.5">
                      {visibleReturn.map((unit) => {
                        const isPending = (unit.returnStatus ?? "pending") === "pending";
                        const canMarkDamaged =
                          !isPending &&
                          Boolean(unit.inventoryItemId) &&
                          UNDOABLE_RETURN_STATUSES.has(unit.returnStatus ?? "");
                        return (
                          <li
                            key={unit._id}
                            className={cn(
                              "flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-sm",
                              isPending ? "bg-background" : "bg-muted/40 text-muted-foreground",
                            )}
                          >
                            <div className="min-w-0">
                              <div className="font-medium text-foreground">{unit.label}</div>
                              <div className="truncate text-xs text-muted-foreground">
                                {isPending ? "○" : "✓"} {unit.assetId ?? "No tag"}
                                {!isPending && unit.returnStatus
                                  ? ` · ${unit.returnStatus.replace("_", " ")}`
                                  : ""}
                              </div>
                            </div>
                            {isPending && isExceptions ? (
                              <div className="flex shrink-0 flex-wrap gap-1">
                                {RETURN_OPTIONS.map((option) => (
                                  <Button
                                    key={option.status}
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={busy}
                                    onClick={() => setReturn(unit, option.status)}
                                  >
                                    {option.label}
                                  </Button>
                                ))}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="destructive"
                                  disabled={busy || !unit.inventoryItemId}
                                  onClick={() => startDamage(unit)}
                                >
                                  Damaged
                                </Button>
                              </div>
                            ) : null}
                            {isPending && !isExceptions ? (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    disabled={busy}
                                    aria-label={`Exceptions for ${unit.label}`}
                                  >
                                    <DotsThreeIcon />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end" className="w-64">
                                  {RETURN_OPTIONS.map((option) => (
                                    <DropdownMenuItem
                                      key={option.status}
                                      onClick={() => setReturn(unit, option.status)}
                                    >
                                      <span className="flex flex-col">
                                        <span>{option.label}</span>
                                        <span className="text-xs text-muted-foreground">{option.hint}</span>
                                      </span>
                                    </DropdownMenuItem>
                                  ))}
                                  <DropdownMenuItem
                                    disabled={!unit.inventoryItemId}
                                    onClick={() => startDamage(unit)}
                                  >
                                    <span className="flex flex-col">
                                      <span>Damaged…</span>
                                      <span className="text-xs text-muted-foreground">{DAMAGED_HINT}</span>
                                    </span>
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            ) : null}
                            {!isPending ? (
                              <div className="flex shrink-0 gap-1">
                                {canMarkDamaged ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="text-destructive"
                                    disabled={busy}
                                    onClick={() => startDamage(unit)}
                                  >
                                    Damaged
                                  </Button>
                                ) : null}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() =>
                                    void undoReturnUnit({ unitId: unit._id }).catch((err) =>
                                      setLocalError(getConvexErrorMessage(err)),
                                    )
                                  }
                                >
                                  Undo
                                </Button>
                              </div>
                            ) : null}
                          </li>
                        );
                      })}
                      {!visibleReturn.length ? (
                        <p className="text-sm text-muted-foreground">
                          {listFilter === "remaining"
                            ? "Nothing remaining. Ready to complete."
                            : "No items in this filter."}
                        </p>
                      ) : null}
                    </ul>
                  ) : null}

                  {showCompletedReturn && returnWs ? (
                    <div className="space-y-2">
                      <h3 className="text-sm font-medium">
                        {returnWs.missingUnits.length
                          ? `${returnWs.missingUnits.length} missing`
                          : "Everything came back"}
                      </h3>
                      <ul className="space-y-1.5">
                        {returnWs.missingUnits.map((missing) => (
                          <li
                            key={missing.unitId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-sm"
                          >
                            <div className="min-w-0">
                              <div className="font-medium">{missing.label}</div>
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                                <span>{missing.assetId ?? "No tag"}</span>
                                <span
                                  className={cn(
                                    "rounded-full px-2 py-0.5 text-2xs font-medium",
                                    missing.retired
                                      ? "bg-muted text-muted-foreground"
                                      : "bg-status-red-500/15 text-status-red-700 dark:text-status-red-500",
                                  )}
                                >
                                  {missing.retired ? "Lost" : `Missing from ${returnWs.eventTitle}`}
                                </span>
                              </div>
                            </div>
                            {missing.retired ? null : (
                              <div className="flex shrink-0 gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => void markFound(missing.unitId, missing.label)}
                                >
                                  Found
                                </Button>
                                {canRetire && missing.inventoryItemId ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="text-destructive"
                                    disabled={busy}
                                    onClick={() => void retireAsLost(missing)}
                                  >
                                    Lost
                                  </Button>
                                ) : null}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {showCompletedOutbound ? (
                    <div className="space-y-2">
                      <h3 className="text-sm font-medium">Rented equipment</h3>
                      <ul className="space-y-1 text-sm">
                        {(rented ?? []).map((unit) => (
                          <li key={unit._id} className="flex items-center justify-between gap-2">
                            <span className="min-w-0 truncate">
                              {unit.label}
                              {unit.assetId ? ` · ${unit.assetId}` : " · no tag"}
                              {unit.pullListItemId ? null : (
                                <span className="ml-2 rounded-full bg-status-amber-500/15 px-2 py-0.5 text-2xs font-medium text-status-amber-800 dark:text-status-amber-200">
                                  Extra
                                </span>
                              )}
                            </span>
                            {canLateAdd &&
                            unit.addedAfterCompletion &&
                            (unit.returnStatus ?? "pending") === "pending" &&
                            !unit.damageReportId ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={busy}
                                onClick={() => void undoLateExtra(unit._id)}
                              >
                                Undo
                              </Button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>

                <SheetFooter className="shrink-0 border-t bg-popover">
                  {inProgress ? (
                    <div className="flex w-full flex-col gap-2">
                      {isExceptions && pendingCount > 0 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setPhase("pack")}
                        >
                          Back to scanning
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        className="w-full"
                        disabled={busy || (isExceptions && pendingCount > 0)}
                        onClick={() => requestComplete()}
                      >
                        {pendingCount > 0 && !isExceptions
                          ? `Settle ${pendingCount} unscanned`
                          : completeLabel}
                      </Button>
                    </div>
                  ) : null}

                  {showCompletedOutbound || showCompletedReturn ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      disabled={busy || !clientNotify?.canNotify}
                      onClick={() => void handleResendClientEmail()}
                    >
                      {clientEmailAlreadyQueued ? "Resend client email" : "Send client email"}
                    </Button>
                  ) : null}
                </SheetFooter>
              </>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>

      <DamageReportWizard
        open={Boolean(damageForUnitId && damageItemId)}
        onOpenChange={(next) => {
          if (!next) {
            setDamageForUnitId(null);
            setDamageItemId(undefined);
          }
        }}
        initialInventoryItemId={damageItemId}
        initialEventId={eventId}
        onCreated={(reportIds) => {
          const reportId = reportIds[0];
          if (!damageForUnitId || !reportId) return;
          void setReturnDisposition({
            unitId: damageForUnitId,
            status: "damaged",
            damageReportId: reportId,
          })
            .then(() => {
              setDamageForUnitId(null);
              setDamageItemId(undefined);
              setPhase("exceptions");
              setListFilter("remaining");
              say("Damage reported and unit marked damaged.");
            })
            .catch((err) => setLocalError(getConvexErrorMessage(err)));
        }}
      />
    </>
  );
}
