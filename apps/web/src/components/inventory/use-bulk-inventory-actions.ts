"use client";

import { useCallback, useState } from "react";
import { useMutation } from "convex/react";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

/** The backend moves at most this many units per call. */
const CALL_SIZE = 100;

export type Placement = {
  id: Id<"inventoryItems">;
  storageLocationId?: Id<"storageLocations">;
  containedInAssetId?: Id<"inventoryItems">;
};

type MoveResult = { moved: Placement[]; skipped: { id: Id<"inventoryItems">; reason: string }[] };

function chunk<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < rows.length; index += CALL_SIZE) out.push(rows.slice(index, index + CALL_SIZE));
  return out;
}

function plural(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}

/** Every bulk chore on the items list: one await each, one toast, an Undo on whatever changed. */
export function useBulkInventoryActions() {
  const moveMany = useMutation(api.inventoryBulk.moveMany);
  const putManyInContainer = useMutation(api.inventoryBulk.putManyInContainer);
  const restorePlacement = useMutation(api.inventoryBulk.restorePlacement);
  const setManyInRepair = useMutation(api.inventoryLifecycle.setManyInRepair);
  const [pending, setPending] = useState(false);

  const undoPlacement = useCallback(
    async (entries: Placement[]) => {
      try {
        for (const part of chunk(entries)) await restorePlacement({ entries: part });
        notify.success(`Put ${plural(entries.length, "item")} back.`);
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not undo the move."));
      }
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
      const moved: Placement[] = [];
      const skipped: MoveResult["skipped"] = [];
      try {
        for (const part of chunk(ids)) {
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
    [undoPlacement],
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
      try {
        for (const part of chunk(ids)) {
          const result = await setManyInRepair({ ids: part, inRepair });
          changed.push(...result.changed);
          skipped += result.skipped.length;
        }
      } catch (error) {
        notify.error(getConvexErrorMessage(error, "Could not update the items."));
        return false;
      } finally {
        setPending(false);
      }
      if (changed.length) {
        notify.undoable(
          `${plural(changed.length, "item")} ${inRepair ? "marked in repair" : "back in service"}${skipped ? `, ${skipped} skipped` : ""}.`,
          async () => {
            try {
              for (const part of chunk(changed)) await setManyInRepair({ ids: part, inRepair: !inRepair });
              notify.success(`Undid it for ${plural(changed.length, "item")}.`);
            } catch (error) {
              notify.error(getConvexErrorMessage(error, "Could not undo it."));
            }
          },
        );
      } else {
        notify.warning(skipped ? `Nothing changed: ${plural(skipped, "item")} skipped.` : "Nothing changed.");
      }
      return changed.length > 0;
    },
    [setManyInRepair],
  );

  return { pending, moveToLocation, putInContainer, setInRepair, undoPlacement };
}
