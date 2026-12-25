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

/** Every bulk chore on the items list: one await each, one toast, an Undo on whatever changed. */
export function useBulkInventoryActions(
  parentOf: (id: Id<"inventoryItems">) => Id<"inventoryItems"> | undefined = () => undefined,
) {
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
            try {
              for (const part of chunk(changed)) await setManyInRepair({ ids: part, inRepair: !inRepair });
              notify.success(`Undid it for ${plural(changed.length, "item")}.`);
            } catch (error) {
              notify.error(getConvexErrorMessage(error, "Could not undo it."));
            }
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
