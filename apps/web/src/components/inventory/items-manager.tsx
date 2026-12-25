"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { ArrowsLeftRightIcon, CameraIcon, PackageIcon, PlusIcon } from "@phosphor-icons/react";
import { activeFilters, FilterBar, type FilterDefinition, type FilterState } from "@/components/filter-bar";
import { EmptyState, ListSummary, RowCell, RowFlag, RowMenu, RowText } from "@/components/list-page";
import { ListRow } from "@/components/list-row";
import { MetaItem, PageHeader } from "@/components/page-header";
import { useAppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useSheetParam } from "@/hooks/use-sheet-param";
import { api, type Id } from "@/lib/convex-api";
import { useSessionViewer } from "@/components/session-shell-provider";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { LIFECYCLE_OPTIONS, lifecycleSummary } from "@/lib/inventory-lifecycle";
import { notify } from "@/lib/notify";
import { AssetScanner } from "./asset-scanner";
import { BulkPlaceDialog, type BulkPlaceKind } from "./bulk-place-dialog";
import { inventoryItemLabel, toCategoryOptions } from "./constants";
import { CreateAssetWizard } from "./create-asset-wizard";
import { DamageReportWizard } from "./damage-report-wizard";
import { RetagItemDialog, RetireItemDialog, type LifecycleTarget } from "./item-lifecycle-dialogs";
import { ItemSheet } from "./item-sheet";
import { MoveModePanel } from "./move-mode-panel";
import { useBulkInventoryActions } from "./use-bulk-inventory-actions";
import { formatTypeDisplay } from "./package-section-utils";

const CONTAINER_OPTIONS = [
  { value: "inside", label: "Inside a container" },
  { value: "top", label: "Not inside anything" },
];

const TAG_OPTIONS = [
  { value: "tagged", label: "Has an asset tag" },
  { value: "serial_only", label: "Serial only" },
];

const OUT_OPTIONS = [
  { value: "out", label: "Out on a rental" },
  { value: "in", label: "Not out" },
];

const DAMAGE_OPTIONS = [
  { value: "open", label: "Has open damage" },
  { value: "none", label: "No open damage" },
];

/** Retired units stay on record but out of the way: the list opens without them. */
const HIDE_RETIRED: FilterState = { lifecycle: { operator: "is_not", values: ["retired"] } };

function initialFilters(typeId: string | null): FilterState {
  return typeId ? { ...HIDE_RETIRED, type: { operator: "is", values: [typeId] } } : HIDE_RETIRED;
}

function hidesRetired(filters: FilterState) {
  const lifecycle = filters.lifecycle;
  return lifecycle?.operator === "is_not" && lifecycle.values.length === 1 && lifecycle.values[0] === "retired";
}

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Every unit of gear: filter, scan to find one, open it in a side panel to
 * edit, nest or report damage. New units come in through the create wizard.
 */
export function ItemsManager() {
  const { confirm } = useAppDialog();
  const searchParams = useSearchParams();
  const siteBase = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  const [search, setSearch] = useState("");
  // `?type=` comes from a type's panel ("See its units").
  const [filters, setFilters] = useState<FilterState>(() => initialFilters(searchParams.get("type")));
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [selectedId, setSelectedId] = useSheetParam("item");
  const [damageItemId, setDamageItemId] = useState<Id<"inventoryItems"> | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [moveModeOpen, setMoveModeOpen] = useState(false);
  const [placeKind, setPlaceKind] = useState<BulkPlaceKind | null>(null);
  const [scanRaw, setScanRaw] = useState("");
  const [scanError, setScanError] = useState<string | null>(null);
  const [bulkPending, setBulkPending] = useState(false);
  const [retireTarget, setRetireTarget] = useState<LifecycleTarget | null>(null);
  const [retagTarget, setRetagTarget] = useState<{ _id: Id<"inventoryItems">; assetId: string } | null>(null);
  const viewer = useSessionViewer();
  const canManage = Boolean(viewer?.isAdmin || viewer?.verticals?.includes("Operations"));

  const categories = useQuery(api.inventoryCategories.list, { activeOnly: true });
  const { results: items, status, loadMore } = usePaginatedQuery(
    api.inventoryItems.list,
    { search: search || undefined, ...activeFilters(filters) },
    { initialNumItems: 100 },
  );
  const outList = useQuery(api.inventoryItems.listOut, {});
  const outOnById = useMemo(() => new Map((outList?.rows ?? []).map((row) => [row.itemId, row])), [outList]);
  const itemSummaries = useQuery(api.inventoryItems.listSummaries, {});
  const types = useQuery(api.inventoryTypes.listOptions, {});
  const locations = useQuery(api.storageLocations.list, {});
  const removeItem = useMutation(api.inventoryItems.remove);
  const reinstateItem = useMutation(api.inventoryLifecycle.reinstate);
  const scanResolved = useQuery(api.inventoryItems.resolveByScan, scanRaw.trim() ? { raw: scanRaw } : "skip");

  /** How many items each container holds, from summaries so the list query skips per-row child scans. */
  const childCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of itemSummaries ?? []) {
      if (item.containedInAssetId) map.set(item.containedInAssetId, (map.get(item.containedInAssetId) ?? 0) + 1);
    }
    return map;
  }, [itemSummaries]);
  const containerOf = useMemo(() => {
    const map = new Map<Id<"inventoryItems">, Id<"inventoryItems"> | undefined>(
      (itemSummaries ?? []).map((item) => [item._id, item.containedInAssetId]),
    );
    // The summary is capped at 1,000 rows; the loaded pages carry containment too.
    for (const item of items) map.set(item._id, item.containedInAssetId);
    return map;
  }, [itemSummaries, items]);
  const bulk = useBulkInventoryActions(useCallback((id: Id<"inventoryItems">) => containerOf.get(id), [containerOf]));
  const inService = itemSummaries?.filter((item) => item.lifecycle !== "retired");
  const retiredCount = (itemSummaries?.length ?? 0) - (inService?.length ?? 0);

  const filterDefinitions = useMemo<FilterDefinition[]>(
    () => [
      {
        id: "category",
        label: "Category",
        options: toCategoryOptions(categories).map((entry) => ({ value: entry.value, label: entry.label })),
      },
      {
        id: "type",
        label: "Type",
        options: (types ?? []).map((type) => ({ value: type._id, label: formatTypeDisplay(type) })),
      },
      {
        id: "location",
        label: "Location",
        options: [
          { value: "none", label: "Unassigned" },
          ...(locations ?? []).map((location) => ({ value: location._id, label: location.path })),
        ],
      },
      { id: "lifecycle", label: "Status", options: LIFECYCLE_OPTIONS },
      { id: "out", label: "Out", options: OUT_OPTIONS, single: true },
      { id: "damage", label: "Damage", options: DAMAGE_OPTIONS, single: true },
      { id: "container", label: "Container", options: CONTAINER_OPTIONS, single: true },
      { id: "tag", label: "Asset tag", options: TAG_OPTIONS, single: true },
    ],
    [categories, locations, types],
  );

  /**
   * Scan to find: select the scanned row and open its panel. The scanner and
   * the filters stay as they were, so the next scan is one beep away. Only a
   * unit that isn't in the loaded page narrows the search to its tag, which
   * the search box's clear button undoes.
   */
  useEffect(() => {
    if (!scanRaw.trim() || scanResolved === undefined) return;
    if (scanResolved === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- consume the one-shot scan resolution
      setScanError(`No item found for “${scanRaw.trim()}”.`);
      setScanRaw("");
      return;
    }
    setScanError(null);
    if (!items.some((item) => item._id === scanResolved._id)) setSearch(scanResolved.assetId);
    setSelected((prev) => new Set(prev).add(scanResolved._id));
    setSelectedId(scanResolved._id);
    setScanRaw("");
  }, [scanResolved, scanRaw, items, setSelectedId]);

  const locationOptions = useMemo(
    () => (locations ?? []).map((location) => ({ value: location._id, label: location.path })),
    [locations],
  );

  const selectedIds = items.filter((item) => selected.has(item._id)).map((item) => item._id);
  const inContainers = items.filter((item) => item.containedInAssetId).length;
  const unassigned = items.filter((item) => !item.storageLocationId).length;
  const narrowed =
    Boolean(search.trim()) || Object.keys(activeFilters(hidesRetired(filters) ? {} : filters)).length > 0;
  const allSelected = items.length > 0 && items.every((item) => selected.has(item._id));

  const containerOptions = useMemo(
    () =>
      (inService ?? [])
        .filter((item) => !selected.has(item._id))
        .map((item) => ({
          value: item._id,
          label: inventoryItemLabel(item),
          description: item.type ? formatTypeDisplay(item.type) : undefined,
          keywords: item.serialNumber,
        })),
    [inService, selected],
  );

  function withClearedSelection<T>(setter: (value: T) => void) {
    return (value: T) => {
      setter(value);
      setSelected(new Set());
    };
  }

  async function reinstate(target: LifecycleTarget) {
    const ok = await confirm({
      title: `Reinstate ${target.label}?`,
      description:
        "It goes back in service. Anything retired along with it that's still packed inside comes back too.",
      confirmLabel: "Reinstate",
    });
    if (!ok) return false;
    try {
      const result = await reinstateItem({ id: target._id, includeContents: true });
      notify.success(
        result.reinstatedCount > 1
          ? `Reinstated ${target.label} and ${result.reinstatedCount - 1} inside it.`
          : `Reinstated ${target.label}.`,
      );
      return true;
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not reinstate the item."));
      return false;
    }
  }

  async function deleteItem(item: { _id: Id<"inventoryItems">; label: string }) {
    const ok = await confirm({
      title: `Delete ${item.label}?`,
      description:
        "Only for records entered by mistake: the unit and its history leave inventory and its public page stops working. For gear that was lost, sold or broken, retire it instead. A container that still holds anything can't be deleted; move its contents out first.",
      destructive: true,
      confirmLabel: "Delete item",
    });
    if (!ok) return false;
    try {
      await removeItem({ id: item._id });
      notify.success(`Deleted ${item.label}.`);
      return true;
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Could not delete the item."));
      return false;
    }
  }

  async function bulkDelete() {
    const ok = await confirm({
      title: `Delete ${plural(selectedIds.length, "item")}?`,
      description: "Containers that still hold anything are skipped with an error; the rest leave inventory.",
      destructive: true,
      confirmLabel: `Delete ${plural(selectedIds.length, "item")}`,
    });
    if (!ok) return;
    setBulkPending(true);
    const outcomes = await Promise.allSettled(selectedIds.map((id) => removeItem({ id })));
    setBulkPending(false);
    const failed = outcomes.filter((outcome) => outcome.status === "rejected");
    if (outcomes.length - failed.length) notify.success(`Deleted ${plural(outcomes.length - failed.length, "item")}.`);
    if (failed.length) {
      notify.error(
        `${plural(failed.length, "item")} couldn't be deleted: ${getConvexErrorMessage((failed[0] as PromiseRejectedResult).reason)}`,
      );
    }
    setSelected(new Set());
  }

  return (
    <div className="space-y-4 pb-24" data-testid="items-page">
      <PageHeader
        title="Inventory items"
        description="Every unit of gear Arbor owns. Scan a tag to find one, open it to edit, nest it in a case, or report damage."
        actions={
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => setScanOpen((open) => !open)}>
              <CameraIcon />
              Scan
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => setMoveModeOpen((open) => !open)}>
              <ArrowsLeftRightIcon />
              Move mode
            </Button>
            <Button type="button" size="sm" onClick={() => setWizardOpen(true)}>
              <PlusIcon />
              New item
            </Button>
          </>
        }
        meta={
          inService ? (
            <MetaItem icon={PackageIcon}>
              {plural(inService.length, "unit")} in service
              {retiredCount ? ` · ${retiredCount.toLocaleString()} retired` : ""}
            </MetaItem>
          ) : null
        }
      />

      {scanOpen ? (
        <div className="border bg-muted/20 p-3" data-testid="items-scanner">
          <AssetScanner onSubmit={(raw) => setScanRaw(raw)} autoFocus />
          {scanError ? <p className="mt-2 text-sm text-destructive">{scanError}</p> : null}
        </div>
      ) : null}

      {moveModeOpen ? (
        <MoveModePanel locations={locationOptions} onClose={() => setMoveModeOpen(false)} />
      ) : null}

      <FilterBar
        search={search}
        onSearchChange={withClearedSelection(setSearch)}
        searchPlaceholder="Search by asset ID, serial, model"
        searchLabel="Search items"
        filters={filterDefinitions}
        value={filters}
        onChange={withClearedSelection(setFilters)}
      />

      {status === "LoadingFirstPage" ? (
        <div className="space-y-2">
          <Skeleton className="h-5 w-72" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <>
          <ListSummary testId="items-summary" order="By asset tag, then serial.">
            {plural(items.length, "item")}
            {status === "CanLoadMore" ? "+" : ""} · {inContainers} inside containers · {unassigned} without a location
            {hidesRetired(filters) && retiredCount ? (
              <>
                {" · "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => {
                    const { lifecycle: _hidden, ...rest } = filters;
                    setFilters(rest);
                    setSelected(new Set());
                  }}
                >
                  Show {retiredCount.toLocaleString()} retired
                </button>
              </>
            ) : null}
          </ListSummary>
          {outList?.truncated ? (
            <p className="text-xs text-status-amber-700 dark:text-status-amber-200" data-testid="items-out-truncated">
              Some gear that&apos;s out on a rental may still show as in.
            </p>
          ) : null}

          {selectedIds.length ? (
            <div
              className="flex flex-wrap items-center gap-2 border border-status-blue-500/40 bg-status-blue-500/10 px-3 py-2 text-sm"
              data-testid="items-bulk-bar"
            >
              <span className="mr-auto font-medium">{plural(selectedIds.length, "item")} selected</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear selection
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={bulk.pending} onClick={() => setPlaceKind("location")}>
                Move to…
              </Button>
              <Button type="button" size="sm" variant="outline" disabled={bulk.pending} onClick={() => setPlaceKind("container")}>
                Put in container…
              </Button>
              {canManage ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulk.pending}
                  onClick={() => void bulk.setInRepair(selectedIds, true)}
                >
                  Mark in repair
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="destructive" disabled={bulkPending || bulk.pending} onClick={() => void bulkDelete()}>
                Delete selected
              </Button>
            </div>
          ) : null}

          {items.length === 0 ? (
            <EmptyState
              action={
                narrowed ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearch("");
                      setFilters(HIDE_RETIRED);
                      setSelected(new Set());
                    }}
                  >
                    Clear search and filters
                  </Button>
                ) : (
                  <Button type="button" size="sm" variant="outline" onClick={() => setWizardOpen(true)}>
                    Add the first item
                  </Button>
                )
              }
            >
              {status === "CanLoadMore"
                ? "Nothing matches in the items checked so far. Load more to keep looking."
                : narrowed
                  ? "No items match this search and these filters."
                  : "No inventory yet."}
            </EmptyState>
          ) : (
            <div className="border" data-testid="items-list">
              <div className="flex items-center gap-2 border-b bg-muted/20 py-2 pr-1 pl-3 text-xs font-medium text-muted-foreground">
                <Checkbox
                  aria-label="Select all items shown"
                  checked={allSelected ? true : selectedIds.length ? "indeterminate" : false}
                  onCheckedChange={(checked) =>
                    setSelected(checked === true ? new Set(items.map((item) => item._id)) : new Set())
                  }
                />
                <span className="flex-1">Item</span>
                <span className="hidden w-48 md:block">Location</span>
                <span className="hidden w-36 lg:block">Container</span>
                <span className="w-8" />
              </div>
              <ul className="divide-y [&>li]:border-0">
                {items.map((item) => {
                  const label = inventoryItemLabel(item);
                  const holds = childCount.get(item._id) ?? 0;
                  const lifecycle = item.lifecycle ?? "active";
                  const openDamage = item.openDamageCount ?? 0;
                  return (
                    <ListRow
                      key={item._id}
                      data-testid={`item-row-${item._id}`}
                      onOpen={() => setSelectedId(item._id)}
                      className={
                        selectedId === item._id
                          ? "bg-muted/40"
                          : lifecycle === "retired"
                            ? "text-muted-foreground"
                            : undefined
                      }
                      leading={
                        <Checkbox
                          aria-label={`Select ${label}`}
                          checked={selected.has(item._id)}
                          onCheckedChange={(checked) =>
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (checked === true) next.add(item._id);
                              else next.delete(item._id);
                              return next;
                            })
                          }
                        />
                      }
                      actions={
                        <RowMenu label={`More for ${label}`}>
                          <DropdownMenuItem onSelect={() => setSelectedId(item._id)}>Open details</DropdownMenuItem>
                          {lifecycle !== "retired" ? (
                            <DropdownMenuItem onSelect={() => setDamageItemId(item._id)}>Report damage</DropdownMenuItem>
                          ) : null}
                          {canManage && item.assetId ? (
                            <DropdownMenuItem
                              onSelect={() => setRetagTarget({ _id: item._id, assetId: item.assetId! })}
                            >
                              Replace tag…
                            </DropdownMenuItem>
                          ) : null}
                          {item.assetId ? (
                            <DropdownMenuItem asChild>
                              <a href={`${siteBase}/e/${encodeURIComponent(item.assetId)}`} target="_blank" rel="noreferrer">
                                Open public page
                              </a>
                            </DropdownMenuItem>
                          ) : null}
                          <DropdownMenuSeparator />
                          {canManage ? (
                            lifecycle === "retired" ? (
                              <DropdownMenuItem onSelect={() => void reinstate({ _id: item._id, label, holds })}>
                                Reinstate
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                variant="destructive"
                                onSelect={() => setRetireTarget({ _id: item._id, label, holds })}
                              >
                                Retire…
                              </DropdownMenuItem>
                            )
                          ) : null}
                          <DropdownMenuItem variant="destructive" onSelect={() => void deleteItem({ _id: item._id, label })}>
                            Delete item
                          </DropdownMenuItem>
                        </RowMenu>
                      }
                    >
                      <RowText
                        eyebrow={item.type?.category ?? "Unknown category"}
                        title={label}
                        detail={[
                          formatTypeDisplay(item.type ?? { name: "Unknown type", model: "Unknown type" }),
                          item.assetId && item.serialNumber ? `SN ${item.serialNumber}` : null,
                          item.condition,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                      {lifecycle !== "retired" && outOnById.has(item._id) ? (
                        <RowFlag tone="sky" className="inline-block max-w-40 truncate md:hidden">
                          Out on {outOnById.get(item._id)!.eventTitle}
                        </RowFlag>
                      ) : null}
                      {lifecycle !== "active" ? (
                        <RowFlag tone={lifecycle === "in_repair" ? "amber" : "neutral"}>
                          {lifecycleSummary(lifecycle, item.retirement?.reason)}
                        </RowFlag>
                      ) : null}
                      {openDamage > 0 && lifecycle !== "retired" ? (
                        <RowFlag tone="rose">{openDamage === 1 ? "Open damage" : `${openDamage} open damage`}</RowFlag>
                      ) : null}
                      <RowCell className="w-48 truncate" align="left" hideBelow="md" muted>
                        {lifecycle === "retired"
                          ? "—"
                          : outOnById.has(item._id)
                            ? `Out on ${outOnById.get(item._id)!.eventTitle}`
                            : (item.location?.path ?? "No location")}
                      </RowCell>
                      <RowCell className="w-36 truncate" align="left" hideBelow="lg" muted>
                        {item.containedInAsset
                          ? `In ${inventoryItemLabel(item.containedInAsset)}`
                          : holds
                            ? `Holds ${holds}`
                            : "—"}
                      </RowCell>
                    </ListRow>
                  );
                })}
              </ul>
            </div>
          )}

          {status === "CanLoadMore" || status === "LoadingMore" ? (
            <Button type="button" variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(100)}>
              {status === "LoadingMore" ? "Loading…" : "Load more"}
            </Button>
          ) : null}
        </>
      )}

      <ItemSheet
        itemId={selectedId}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null);
        }}
        options={{
          types: types ?? [],
          locations: locations ?? [],
          // Retired units can't hold or be put in anything.
          items: (inService ?? []).map((item) => ({
            _id: item._id,
            assetId: item.assetId,
            serialNumber: item.serialNumber,
            type: item.type ?? undefined,
          })),
        }}
        siteBase={siteBase}
        holds={selectedId ? (childCount.get(selectedId) ?? 0) : 0}
        actions={{
          onReportDamage: (id) => setDamageItemId(id),
          onRetire: setRetireTarget,
          onReinstate: reinstate,
          onRetag: setRetagTarget,
          onDelete: deleteItem,
        }}
      />
      <BulkPlaceDialog
        kind={placeKind}
        count={selectedIds.length}
        options={placeKind === "container" ? containerOptions : locationOptions}
        busy={bulk.pending}
        onOpenChange={(open) => !open && setPlaceKind(null)}
        onConfirm={async (option) => {
          const stillOut = selectedIds.filter((id) => outOnById.has(id)).length;
          const done =
            placeKind === "container"
              ? await bulk.putInContainer(selectedIds, option.value as Id<"inventoryItems">, option.label)
              : await bulk.moveToLocation(selectedIds, option.value as Id<"storageLocations">, option.label);
          if (done) {
            if (stillOut) {
              notify.warning(
                `${plural(stillOut, "unit")} still ${stillOut === 1 ? "shows" : "show"} out on a rental. Only the home changed; process the return on the event to bring ${stillOut === 1 ? "it" : "them"} back.`,
              );
            }
            setPlaceKind(null);
            setSelected(new Set());
          }
        }}
      />
      <RetireItemDialog target={retireTarget} onOpenChange={(open) => !open && setRetireTarget(null)} />
      <RetagItemDialog target={retagTarget} onOpenChange={(open) => !open && setRetagTarget(null)} />
      <DamageReportWizard
        open={Boolean(damageItemId)}
        onOpenChange={(open) => {
          if (!open) setDamageItemId(null);
        }}
        initialInventoryItemId={damageItemId ?? undefined}
      />
      <CreateAssetWizard open={wizardOpen} onOpenChange={setWizardOpen} />
    </div>
  );
}
