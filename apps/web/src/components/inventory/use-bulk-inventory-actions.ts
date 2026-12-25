"use client";

import { useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

/** The backend moves at most this many units per call. */
const CALL_SIZE = 100;

type Slot = { storageLocationId?: Id<"storageLocations">; containedInAssetId?: Id<"inventoryItems"> };

/** A unit a move changed, with where it was and where the move left it. Undo needs both. */
export type PlacedEntry = { id: Id<"inventoryItems">; before: Slot; after: Slot };

type Skipped = { id: Id<"inventoryItems">; reason: string };
type MoveResult = { moved: PlacedEntry[]; skipped: Skipped[] };

function chunk<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < rows.length; index += CALL_SIZE) out.push(rows.slice(index, index + CALL_SIZE));
  return out;
}

/**
 * Split a selection into calls without parting a selected case from its
 * selected contents, since the server keeps contents in a case only when both
 * travel in the same call.
 */
export function chunkKeepingCasesTogether(
  ids: Id<"inventoryItems">[],
  parentOf: (id: Id<"inventoryItems">) => Id<"inventoryItems"> | undefined,
): Id<"inventoryItems">[][] {
  const selected = new Set(ids);
  const rootOf = (id: Id<"inventoryItems">) => {
    let root = id;
    for (let hops = 0; hops < 50; hops += 1) {
      const parent = parentOf(root);
      if (!parent || !selected.has(parent)) break;
      root = parent;
    }
    return root;
  };
  const groups = new Map<Id<"inventoryItems">, Id<"inventoryItems">[]>();
  for (const id of ids) {
    const root = rootOf(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  const calls: Id<"inventoryItems">[][] = [];
  let current: Id<"inventoryItems">[] = [];
  for (const group of groups.values()) {
    if (current.length && current.length + group.length > CALL_SIZE) {
      calls.push(current);
      current = [];
    }
    current.push(...group);
    while (current.length > CALL_SIZE) calls.push(current.splice(0, CALL_SIZE));
  }
  if (current.length) calls.push(current);
  return calls;
}

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

export function useBulkInventoryActions(
  parentOf: (id: Id<"inventoryItems">) => Id<"inventoryItems"> | undefined = () => undefined,
) {
  const moveMany = useMutation(api.inventoryBulk.moveMany);
  const putManyInContainer = useMutation(api.inventoryBulk.putManyInContainer);
  const restorePlacement = useMutation(api.inventoryBulk.restorePlacement);
  const setManyInRepair = useMutation(api.inventoryLifecycle.setManyInRepair);
  const [pending, setPending] = useState(false);

  const undoPlacement = useCallback(
    async (entries: PlacedEntry[]) => {
      let restored = 0;
      const left: Skipped[] = [];
      try {
        for (const part of chunk(entries)) {
          const result = await restorePlacement({ entries: part });
          restored += result.restored.length;
          left.push(...result.skipped);
        }
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not undo the move."));
        return;
      }
      if (left.length === 0) notify.success(`Put ${plural(restored, "item")} back.`);
      else if (restored === 0) notify.warning(`Nothing put back: ${left[0]!.reason}`);
      else notify.warning(`Put ${plural(restored, "item")} back. ${plural(left.length, "item")} stayed: ${left[0]!.reason}`);
    },
    [restorePlacement],
  );

  const place = useCallback(
    async (
      run: (ids: Id<"inventoryItems">[]) => Promise<MoveResult>,
      ids: Id<"inventoryItems">[],
      destination: string,
    ): Promise<boolean> => {
      setPending(true);
      const moved: PlacedEntry[] = [];
      const skipped: MoveResult["skipped"] = [];
      try {
        for (const part of chunkKeepingCasesTogether(ids, parentOf)) {
          const result = await run(part);
          moved.push(...result.moved);
          skipped.push(...result.skipped);
        }
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not move the items."));
        if (moved.length) notify.undoable(`Moved ${plural(moved.length, "item")} before it stopped.`, () => undoPlacement(moved));
        return false;
      } finally {
        setPending(false);
      }
      if (moved.length) notify.undoable(`Moved ${plural(moved.length, "item")} ${destination}.`, () => undoPlacement(moved));
      if (skipped.length) {
        notify.warning(`${plural(skipped.length, "item")} skipped: ${skipped[0]!.reason}`);
      }
      return moved.length > 0;
    },
    [parentOf, undoPlacement],
  );

  const moveToLocation = useCallback(
    (ids: Id<"inventoryItems">[], storageLocationId: Id<"storageLocations">, locationPath: string) =>
      place((part) => moveMany({ ids: part, storageLocationId }), ids, `to ${locationPath}`),
    [moveMany, place],
  );

  const putInContainer = useCallback(
    (ids: Id<"inventoryItems">[], containerId: Id<"inventoryItems">, containerLabel: string) =>
      place((part) => putManyInContainer({ ids: part, containerId }), ids, `into ${containerLabel}`),
    [place, putManyInContainer],
  );

  const setInRepair = useCallback(
    async (ids: Id<"inventoryItems">[], inRepair: boolean): Promise<boolean> => {
      setPending(true);
      const changed: Id<"inventoryItems">[] = [];
      let skipped = 0;
      let failure: unknown = null;
      try {
        for (const part of chunk(ids)) {
          const result = await setManyInRepair({ ids: part, inRepair });
          changed.push(...result.changed);
          skipped += result.skipped.length;
        }
      } catch (error) {
        failure = error;
      } finally {
        setPending(false);
      }
      if (failure) notify.error(getConvexErrorMessage(failure, "Could not update the items."));
      if (changed.length) {
        const what = inRepair ? "marked in repair" : "back in service";
        notify.undoable(
          failure
            ? `${plural(changed.length, "item")} ${what} before it stopped.`
            : `${plural(changed.length, "item")} ${what}${skipped ? `, ${skipped} skipped` : ""}.`,
          async () => {
            let undone = 0;
            let left = 0;
            try {
              for (const part of chunk(changed)) {
                const result = await setManyInRepair({ ids: part, inRepair: !inRepair });
                undone += result.changed.length;
                left += result.skipped.length;
              }
            } catch (error) {
              notify.error(getConvexErrorMessage(error, "Could not undo it."));
              return;
            }
            if (left === 0) notify.success(`Undid it for ${plural(undone, "item")}.`);
            else if (undone === 0) notify.warning(`Nothing undone: ${plural(left, "item")} had changed since.`);
            else notify.warning(`Undid it for ${plural(undone, "item")}. ${plural(left, "item")} had changed since and stayed.`);
          },
        );
      } else if (!failure) {
        notify.warning(skipped ? `Nothing changed: ${plural(skipped, "item")} skipped.` : "Nothing changed.");
      }
      return changed.length > 0 && !failure;
    },
    [setManyInRepair],
  );

  return { pending, moveToLocation, putInContainer, setInRepair, undoPlacement };
}
