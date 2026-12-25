"use client";

import { useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { chunk, chunkKeepingCasesTogether } from "@/lib/bulk-chunks";
import { notify } from "@/lib/notify";

type Slot = { storageLocationId?: Id<"storageLocations">; containedInAssetId?: Id<"inventoryItems"> };

/** A unit a move changed, with where it was and where the move left it. Undo needs both. */
export type PlacedEntry = { id: Id<"inventoryItems">; before: Slot; after: Slot };

type Skipped = { id: Id<"inventoryItems">; reason: string };
type MoveResult = { moved: PlacedEntry[]; skipped: Skipped[] };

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

  /** Undo a move one call at a time, in the groups the move used, so a case and its contents go back together. */
  const undoPlacement = useCallback(
    async (groups: PlacedEntry[][]) => {
      let restored = 0;
      const left: Skipped[] = [];
      try {
        for (const group of groups) {
          const result = await restorePlacement({ entries: group });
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
      const groups: PlacedEntry[][] = [];
      const skipped: MoveResult["skipped"] = [];
      const movedCount = () => groups.reduce((sum, group) => sum + group.length, 0);
      try {
        for (const part of chunkKeepingCasesTogether(ids, parentOf)) {
          const result = await run(part);
          if (result.moved.length) groups.push(result.moved);
          skipped.push(...result.skipped);
        }
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not move the items."));
        if (groups.length) {
          notify.undoable(`Moved ${plural(movedCount(), "item")} before it stopped.`, () => undoPlacement(groups));
        }
        return false;
      } finally {
        setPending(false);
      }
      if (groups.length) notify.undoable(`Moved ${plural(movedCount(), "item")} ${destination}.`, () => undoPlacement(groups));
      if (skipped.length) {
        notify.warning(`${plural(skipped.length, "item")} skipped: ${skipped[0]!.reason}`);
      }
      return groups.length > 0;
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
