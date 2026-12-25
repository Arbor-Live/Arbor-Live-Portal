"use client";

import { useMemo, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { PackageIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { useAppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import {
  InventoryPackageSearchSelect,
  InventoryTypeSearchSelect,
  type InventoryPackageOption,
  type InventoryTypeOption,
} from "@/components/inventory/inventory-search-select";
import { AvailabilityIncomplete, LineAvailability, useShortages } from "@/components/inventory/availability-warning";
import { DamageReportWizard } from "@/components/inventory/damage-report-wizard";
import { RentalFulfillmentSheet } from "@/components/events/rental-fulfillment-sheet";
import { useDebouncedAutosave, type AutosaveStatus } from "@/hooks/use-debounced-autosave";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

type PackageContent = {
  typeName: string;
  quantity: number;
};

export type PullListItemDraft = {
  id?: Id<"eventPullListItems">;
  lineKind: "type" | "package";
  typeId?: Id<"inventoryTypes">;
  packageId?: Id<"inventoryPackages">;
  label: string;
  typeName?: string;
  packageName?: string;
  packageContents?: PackageContent[];
  typeCategory?: string;
  quantityRequired: number;
  source: "manual" | "invoice_package" | "invoice_type";
  sourcePackageId?: Id<"inventoryPackages">;
  sourceInvoiceLineKey?: string;
  /** Package lines only: BOM types excluded by the source invoice's ala-carte discount. */
  excludedTypeIds?: Id<"inventoryTypes">[];
  sortOrder: number;
  notes: string;
};

export type EnrichedPullListRow = PullListItemDraft & {
  _id: Id<"eventPullListItems">;
};

export function mapPullListRow(
  row: Omit<EnrichedPullListRow, "notes"> & { notes?: string },
): PullListItemDraft {
  const lineKind = row.lineKind ?? (row.packageId ? "package" : "type");
  return {
    id: row._id,
    lineKind,
    typeId: row.typeId,
    packageId: row.packageId,
    label: row.label,
    typeName: lineKind === "type" ? row.typeName : undefined,
    packageName: lineKind === "package" ? row.packageName : undefined,
    packageContents: row.packageContents,
    typeCategory: row.typeCategory,
    quantityRequired: row.quantityRequired,
    source: row.source,
    sourcePackageId: row.sourcePackageId,
    sourceInvoiceLineKey: row.sourceInvoiceLineKey,
    excludedTypeIds: row.excludedTypeIds,
    sortOrder: row.sortOrder,
    notes: row.notes ?? "",
  };
}

type EventPullListProps = {
  eventId: Id<"events"> | undefined;
  eventType: string;
  rentalFulfillmentMode?: "delivery" | "will_call";
  invoiceId?: Id<"invoices">;
  seriesLinked?: boolean;
  initialItems: PullListItemDraft[];
  onSaved?: (message: string) => void;
  onError?: (message: string) => void;
};

const RENTAL_EVENT_TYPES = new Set(["Dry Hire", "Dry Rental", "Rental with Crew"]);

function isRentalEventType(eventType: string) {
  return RENTAL_EVENT_TYPES.has(eventType);
}

const qtyFormatter = new Intl.NumberFormat("en-US");

function formatQty(value: number) {
  return qtyFormatter.format(value);
}

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function formatPackageContents(contents: PackageContent[] | undefined, packageQty: number) {
  if (!contents?.length) return null;
  const perPackage = contents.map((row) => `${formatQty(row.quantity)}× ${row.typeName}`).join(", ");
  if (packageQty <= 1) return `Includes: ${perPackage}`;
  return `Each includes: ${perPackage}`;
}

function displayName(item: PullListItemDraft) {
  if (item.lineKind === "package") return item.packageName ?? item.label;
  return item.typeName ?? item.label;
}

function groupCategory(item: PullListItemDraft) {
  if (item.lineKind === "package") return "Packages";
  return item.typeCategory?.trim() || "Other";
}

export function EventPullList({
  eventId,
  eventType,
  rentalFulfillmentMode,
  invoiceId,
  seriesLinked,
  initialItems,
  onSaved,
  onError,
}: EventPullListProps) {
  const { confirm } = useAppDialog();
  const [addKind, setAddKind] = useState<"type" | "package">("type");
  const [newTypeId, setNewTypeId] = useState("");
  const [newPackageId, setNewPackageId] = useState("");
  const [selectedType, setSelectedType] = useState<InventoryTypeOption | null>(null);
  const [selectedPackage, setSelectedPackage] = useState<InventoryPackageOption | null>(null);
  const [newQty, setNewQty] = useState("1");
  const [showManage, setShowManage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editedThisSession, setEditedThisSession] = useState(false);
  const [fulfillmentOpen, setFulfillmentOpen] = useState(false);
  const [fulfillmentDirection, setFulfillmentDirection] = useState<"outbound" | "return">(
    "outbound",
  );
  const [damageOpen, setDamageOpen] = useState(false);

  // Search-on-demand pickers — do not preload inventoryTypes/packages catalogs here.
  const convex = useConvex();
  const addItem = useMutation(api.eventPullLists.addItem);
  const setQuantities = useMutation(api.eventPullLists.setQuantities);
  const scaffoldFromInvoice = useMutation(api.eventPullLists.scaffoldFromInvoice);
  const removeItem = useMutation(api.eventPullLists.removeItem);
  const resyncInvoiceFromPullList = useMutation(api.invoices.resyncEquipmentFromPullList);

  const fulfillmentSummary = useQuery(
    api.eventRentalFulfillment.getFulfillmentSummary,
    eventId && isRentalEventType(eventType) ? { eventId } : "skip",
  );
  const showRentalFulfillment = Boolean(eventId && isRentalEventType(eventType));
  const syncStatus = useQuery(
    api.eventPullLists.getInvoiceSyncStatus,
    eventId && !seriesLinked ? { eventId } : "skip",
  );

  // Quantities save themselves a moment after the last change, like add and
  // remove do. The persisted rows arrive live through `initialItems`, so only
  // edits still on their way live here.
  const quantities = useDebouncedAutosave<number>({
    unloadMessage: "Pull list changes are still saving.",
    save: async (updates) => {
      if (!eventId) return;
      try {
        await setQuantities({
          eventId,
          updates: updates.map(({ id, value }) => ({
            id: id as Id<"eventPullListItems">,
            quantityRequired: value,
          })),
        });
      } catch (error) {
        onError?.(getConvexErrorMessage(error, "Could not save the pull list."));
        throw error;
      }
    },
  });

  const items = useMemo(
    () =>
      initialItems.map((item) => {
        const pending = item.id ? quantities.draft[item.id] : undefined;
        return pending === undefined ? item : { ...item, quantityRequired: pending };
      }),
    [initialItems, quantities.draft],
  );

  // From the saved list, not the draft: the check reads every overlapping event, so it runs once per save, not per keystroke.
  const availabilityLines = useMemo(
    () =>
      initialItems.map((item) => ({
        lineKind: item.lineKind,
        typeId: item.typeId,
        packageId: item.packageId,
        excludedTypeIds: item.excludedTypeIds,
        quantity: item.quantityRequired,
      })),
    [initialItems],
  );
  const { shortages, truncated: availabilityTruncated } = useShortages(eventId ? { eventId } : null, availabilityLines);

  const totalPieces = useMemo(
    () => items.reduce((sum, item) => sum + item.quantityRequired, 0),
    [items],
  );

  const groupedItems = useMemo(() => {
    const groups = new Map<string, PullListItemDraft[]>();
    for (const item of items) {
      const key = groupCategory(item);
      const bucket = groups.get(key) ?? [];
      bucket.push(item);
      groups.set(key, bucket);
    }
    // `typeCategory` holds an inventory category key (or "Packages"), not a
    // label, so only these buckets are pinned ahead of alphabetical order.
    const order = ["Packages", "Other"];
    return [...groups.entries()]
      .sort(([a], [b]) => {
        const ai = order.indexOf(a);
        const bi = order.indexOf(b);
        if (ai === -1 && bi === -1) return a.localeCompare(b);
        if (ai === -1) return 1;
        if (bi === -1) return -1;
        return ai - bi;
      })
      .map(([category, rows]) => ({
        category,
        rows: rows.sort((a, b) => displayName(a).localeCompare(displayName(b))),
      }));
  }, [items]);

  const returnAvailable = Boolean(
    fulfillmentSummary?.outboundCompleted || fulfillmentSummary?.activeRentedCount,
  );

  const fulfillmentHelp =
    rentalFulfillmentMode === "will_call"
      ? "Will-call: customer checks out and returns equipment on schedule."
      : rentalFulfillmentMode === "delivery"
        ? "Delivery: drop-off and pickup on schedule."
        : eventType === "Dry Hire"
          ? "Set fulfillment on Overview: Delivery or Will-call."
          : null;

  async function offerInvoiceResync() {
    if (!eventId || !invoiceId || seriesLinked) return;
    const status = await convex.query(api.eventPullLists.getInvoiceSyncStatus, { eventId });
    if (!status.hasInvoice || status.inSync !== false) return;
    const shouldResync = await confirm({
      title: "Update the invoice to match?",
      description: "This pull list no longer matches the linked invoice's equipment lines.",
      confirmLabel: "Update invoice",
    });
    if (!shouldResync) return;
    await resyncInvoiceFromPullList({ id: invoiceId, eventId });
    onSaved?.("Pull list updated and invoice equipment lines resynced.");
  }

  /** Saves what is pending and only then hides the editor, so a failed save keeps its Retry in view. */
  async function closeEditor() {
    setBusy(true);
    try {
      await quantities.flush();
    } catch {
      // The save callback already reported it; the editor stays open with its Retry.
      return;
    } finally {
      setBusy(false);
    }
    setShowManage(false);
    if (!editedThisSession) return;
    setEditedThisSession(false);
    try {
      await offerInvoiceResync();
    } catch (error) {
      onError?.(getConvexErrorMessage(error));
    }
  }

  async function handleScaffold() {
    if (!eventId) return;
    setBusy(true);
    try {
      try {
        await quantities.flush();
      } catch {
        // Already reported by the save callback. Show the editor so its Retry is in view.
        setShowManage(true);
        return;
      }
      const preview = await convex.query(api.eventPullLists.getScaffoldPreview, { eventId });
      if (preview.replaced > 0) {
        const parts = [
          `Replaces ${plural(preview.replaced, "invoice line")}${preview.kept ? `, keeps ${plural(preview.kept, "line")} you added` : ""}.`,
        ];
        if (preview.quantityReset) {
          parts.push(
            `${plural(preview.quantityReset, "line")} with a changed quantity will go back to the invoice's.`,
          );
        }
        if (preview.notesLost) parts.push(`Notes on replaced lines are cleared.`);
        const ok = await confirm({
          title: "Load from invoice?",
          description: parts.join(" "),
          confirmLabel: "Load from invoice",
        });
        if (!ok) return;
      }
      const result = await scaffoldFromInvoice({ eventId });
      onSaved?.(
        `Pull list loaded from invoice (${result.insertedCount} line${result.insertedCount === 1 ? "" : "s"}, ${formatQty(result.summary.totalPieces)} piece${result.summary.totalPieces === 1 ? "" : "s"}).`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function addManualLine() {
    if (!eventId) return;
    const quantityRequired = Math.max(1, Math.floor(Number(newQty) || 1));
    const line =
      addKind === "package"
        ? selectedPackage && newPackageId
          ? { lineKind: "package" as const, packageId: selectedPackage._id, label: selectedPackage.name }
          : null
        : selectedType && newTypeId
          ? { lineKind: "type" as const, typeId: selectedType._id, label: selectedType.name }
          : null;
    if (!line) return;
    setBusy(true);
    try {
      await addItem({ eventId, item: { ...line, quantityRequired, source: "manual" } });
      setEditedThisSession(true);
      setNewPackageId("");
      setSelectedPackage(null);
      setNewTypeId("");
      setSelectedType(null);
      setNewQty("1");
      onSaved?.(addKind === "package" ? "Added package to pull list." : "Added to pull list.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(index: number) {
    const item = items[index];
    if (!item?.id || !eventId) return;
    const removedId = item.id;
    quantities.discard(removedId);
    setBusy(true);
    try {
      await removeItem({ id: removedId });
      setEditedThisSession(true);
    } finally {
      setBusy(false);
    }
    notify.undoable(`Removed ${displayName(item)}.`, async () => {
      try {
        await addItem({
          eventId,
          item: {
            lineKind: item.lineKind,
            typeId: item.typeId,
            packageId: item.packageId,
            label: item.label,
            quantityRequired: item.quantityRequired,
            source: item.source,
            sourcePackageId: item.sourcePackageId,
            sourceInvoiceLineKey: item.sourceInvoiceLineKey,
            excludedTypeIds: item.excludedTypeIds,
            sortOrder: item.sortOrder,
            notes: item.notes || undefined,
          },
        });
        notify.success(`Put ${displayName(item)} back.`);
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not put it back."));
      }
    });
  }

  function updateQuantityAt(index: number, quantityRequired: number) {
    const item = items[index];
    if (!item?.id) return;
    setEditedThisSession(true);
    quantities.setValue(item.id, Math.max(1, Math.floor(quantityRequired)));
  }

  return (
    <div className="space-y-4 pb-20">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">What to pull</h3>
          {items.length > 0 ? (
            <p className="text-sm text-muted-foreground">
              {items.length} line{items.length === 1 ? "" : "s"} · {formatQty(totalPieces)} piece
              {totalPieces === 1 ? "" : "s"} total
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Build the pull list from a linked invoice or add items.</p>
          )}
          {fulfillmentHelp ? <p className="mt-1 text-xs text-muted-foreground">{fulfillmentHelp}</p> : null}
          {seriesLinked ? (
            <p className="mt-1 text-xs text-muted-foreground">
              This event is part of a billed series. Invoice lines define billing totals; use the series pull
              list template for per-show quantities. Load from invoice uses per-occurrence qty when series-linked.
            </p>
          ) : null}
          {syncStatus?.hasInvoice && syncStatus.inSync === false ? (
            <p className="mt-1 inline-flex items-center rounded-md border border-status-amber-500/40 bg-status-amber-500/10 px-2 py-1 text-xs text-status-amber-800">
              Out of sync with the linked invoice&apos;s equipment lines.
            </p>
          ) : null}
          {syncStatus?.hasInvoice && syncStatus.inSync === null ? (
            <p className="mt-1 inline-flex items-center rounded-md border border-status-amber-500/40 bg-status-amber-500/10 px-2 py-1 text-xs text-status-amber-800">
              Couldn&apos;t verify against the linked invoice
              {syncStatus.verifyError ? `: ${syncStatus.verifyError}` : "."}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {showRentalFulfillment ? (
            <>
              <Button
                type="button"
                variant="default"
                disabled={!eventId}
                onClick={() => {
                  setFulfillmentDirection("outbound");
                  setFulfillmentOpen(true);
                }}
              >
                Process delivery
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!eventId || !returnAvailable}
                onClick={() => {
                  setFulfillmentDirection("return");
                  setFulfillmentOpen(true);
                }}
              >
                Process return
              </Button>
              {fulfillmentSummary && !returnAvailable ? (
                <p className="basis-full text-xs text-muted-foreground">Complete the delivery first</p>
              ) : null}
            </>
          ) : null}
          <Button
            type="button"
            variant="outline"
            disabled={!eventId}
            onClick={() => setDamageOpen(true)}
          >
            Report damage
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!eventId || !invoiceId || busy}
            onClick={() => void handleScaffold().catch((error) => onError?.(getConvexErrorMessage(error)))}
          >
            Load from invoice
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!eventId || busy}
            onClick={() => (showManage ? void closeEditor() : setShowManage(true))}
          >
            {showManage ? "Hide editor" : "Edit list"}
          </Button>
        </div>
      </div>

      {availabilityTruncated ? <AvailabilityIncomplete /> : null}
      {items.length === 0 ? (
        <div className="rounded-lg border border-dashed px-6 py-10 text-center">
          <p className="text-sm text-muted-foreground">
            No equipment on this pull list yet. Link an invoice on Overview, then use{" "}
            <span className="font-medium text-foreground">Load from invoice</span>, or add items with{" "}
            <button
              type="button"
              className="font-medium text-foreground underline underline-offset-2"
              disabled={!eventId}
              onClick={() => setShowManage(true)}
            >
              Edit list
            </button>
            .
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          {groupedItems.map((group, groupIndex) => (
            <section key={group.category}>
              <div className="border-b bg-muted/40 px-4 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {group.category}
              </div>
              <ul className={groupIndex < groupedItems.length - 1 ? "border-b" : undefined}>
                {group.rows.map((item) => {
                  const globalIndex = items.findIndex((row) => row === item);
                  const name = displayName(item);
                  const contentsText = formatPackageContents(item.packageContents, item.quantityRequired);
                  return (
                    <li
                      key={item.id ?? `${item.lineKind}-${item.typeId ?? item.packageId}-${globalIndex}`}
                      className="flex items-start gap-4 border-b px-4 py-3 last:border-b-0"
                    >
                      <div className="flex min-w-14 shrink-0 justify-center rounded-md bg-primary/10 px-2 py-1 text-lg font-bold tabular-nums text-primary">
                        {formatQty(item.quantityRequired)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          {item.lineKind === "package" ? (
                            <PackageIcon className="size-4 shrink-0 text-muted-foreground" />
                          ) : null}
                          <p className="text-base font-medium leading-tight">{name}</p>
                          {item.lineKind === "package" ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-3xs font-medium uppercase tracking-wide text-muted-foreground">
                              Package
                            </span>
                          ) : null}
                        </div>
                        {contentsText ? (
                          <p className="mt-1 text-xs text-muted-foreground">{contentsText}</p>
                        ) : null}
                        {item.notes ? <p className="mt-1 text-xs text-muted-foreground">{item.notes}</p> : null}
                        <LineAvailability item={item} shortages={shortages} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}

      {showManage ? (
        <div className="space-y-3 rounded-lg border bg-muted/20 p-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-medium">Edit pull list</p>
            <SaveState status={quantities.status} onRetry={() => void quantities.flush().catch(() => undefined)} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant={addKind === "type" ? "default" : "outline"}
              onClick={() => setAddKind("type")}
            >
              Add type
            </Button>
            <Button
              type="button"
              size="sm"
              variant={addKind === "package" ? "default" : "outline"}
              onClick={() => setAddKind("package")}
            >
              Add package
            </Button>
          </div>
          <div className="grid gap-2 md:grid-cols-[1fr_120px_auto]">
            <div className="space-y-1">
              <Label>{addKind === "package" ? "Package" : "Inventory type"}</Label>
              {addKind === "package" ? (
                <InventoryPackageSearchSelect
                  value={newPackageId}
                  activeOnly
                  onChange={(id, option) => {
                    setNewPackageId(id);
                    setSelectedPackage(option);
                  }}
                />
              ) : (
                <InventoryTypeSearchSelect
                  value={newTypeId}
                  onChange={(id, option) => {
                    setNewTypeId(id);
                    setSelectedType(option);
                  }}
                />
              )}
            </div>
            <div className="space-y-1">
              <Label>Qty</Label>
              <Input value={newQty} onChange={(e) => setNewQty(e.target.value)} inputMode="numeric" />
            </div>
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                disabled={
                  busy || (addKind === "package" ? !newPackageId : !newTypeId)
                }
                onClick={() => void addManualLine().catch((error) => onError?.(getConvexErrorMessage(error)))}
              >
                Add
              </Button>
            </div>
          </div>

          {items.length > 0 ? (
            <div className="space-y-2">
              {items.map((item, index) => (
                <div
                  key={item.id ?? `${item.lineKind}-${item.typeId ?? item.packageId}-${index}`}
                  className="flex flex-wrap items-center gap-2 rounded-md border bg-background px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {item.lineKind === "package" ? "Package · " : ""}
                    {displayName(item)}
                  </span>
                  <NumberInput
                    className="h-8 w-20"
                    min={1}
                    value={item.quantityRequired}
                    onValueChange={(quantity) => updateQuantityAt(index, quantity)}
                    inputMode="numeric"
                    aria-label={`Quantity of ${displayName(item)}`}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void handleRemove(index).catch((error) => onError?.(getConvexErrorMessage(error)))}
                  >
                    Remove
                  </Button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {eventId ? (
        <>
          {showRentalFulfillment ? (
            <RentalFulfillmentSheet
              open={fulfillmentOpen}
              onOpenChange={setFulfillmentOpen}
              eventId={eventId}
              direction={fulfillmentDirection}
              onError={(message) => onError?.(message)}
            />
          ) : null}
          <DamageReportWizard
            open={damageOpen}
            onOpenChange={setDamageOpen}
            initialEventId={eventId}
            onCreated={() => onSaved?.("Damage report submitted.")}
          />
        </>
      ) : null}
    </div>
  );
}

function SaveState({ status, onRetry }: { status: AutosaveStatus; onRetry: () => void }) {
  if (status === "idle") return null;
  return (
    <p
      role="status"
      aria-live="polite"
      data-testid="pull-list-save-state"
      className={status === "error" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
    >
      {status === "saved" ? "Saved" : null}
      {status === "saving" || status === "pending" ? "Saving…" : null}
      {status === "error" ? (
        <>
          Couldn&apos;t save.{" "}
          <button type="button" className="underline underline-offset-2" onClick={onRetry}>
            Retry
          </button>
        </>
      ) : null}
    </p>
  );
}
