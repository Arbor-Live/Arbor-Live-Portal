"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { WarningIcon } from "@phosphor-icons/react";
import { api, type Id } from "@/lib/convex-api";
import { formatDate } from "@/lib/format";

export type AvailabilityLine = {
  lineKind?: "type" | "package";
  typeId?: Id<"inventoryTypes">;
  packageId?: Id<"inventoryPackages">;
  excludedTypeIds?: Id<"inventoryTypes">[];
  quantity: number;
};

type Window = { eventId: Id<"events"> } | { startAt: number; endAt: number };

export type Shortage = FunctionReturnType<typeof api.inventoryAvailability.check>["shortages"][number];

/**
 * Types these lines ask for that Arbor can't cover on the dates: more needed
 * than owned minus what other events already claim. Only a warning; nothing
 * here stops a save or an approval.
 */
export function useShortages(
  window: Window | null,
  lines: AvailabilityLine[],
): { shortages: Shortage[]; truncated: boolean } {
  const result = useQuery(
    api.inventoryAvailability.check,
    window && lines.length > 0 ? { ...window, lines } : "skip",
  );
  return { shortages: result?.shortages ?? [], truncated: result?.truncated ?? false };
}

/** The check stopped reading events at its cap, so a clean result may be wrong. */
export function AvailabilityIncomplete() {
  return (
    <p className="text-xs text-status-amber-700 dark:text-status-amber-200" data-testid="availability-incomplete">
      Availability may be incomplete for these dates.
    </p>
  );
}

/** "8 needed · 6 free on these dates", then the events holding the rest. */
export function AvailabilityWarning({ shortage, showName = false }: { shortage: Shortage; showName?: boolean }) {
  return (
    <p
      className="flex items-start gap-1.5 text-xs text-status-amber-700 dark:text-status-amber-200"
      data-testid="availability-warning"
    >
      <WarningIcon className="mt-px size-3.5 shrink-0" weight="fill" aria-hidden />
      <span>
        {showName ? <span className="font-medium">{shortage.typeName}: </span> : null}
        {shortage.needed} needed · {shortage.free} free on these dates
        {shortage.conflicts.length > 0 ? (
          <>
            {" · also on "}
            {shortage.conflicts.map((claim, index) => (
              <span key={claim.eventId}>
                {index > 0 ? ", " : null}
                <Link className="underline" href={`/dashboard/events/${claim.eventId}`}>
                  {claim.title}
                </Link>{" "}
                ({claim.quantity}, {formatDate(claim.startAt)})
              </span>
            ))}
          </>
        ) : null}
      </span>
    </p>
  );
}

/** Warnings for one pull-list line: its own type, or whichever contents of its package run short. */
export function LineAvailability({
  item,
  shortages,
}: {
  item: {
    lineKind: "type" | "package";
    typeId?: string;
    packageContents?: Array<{ typeId?: string; typeName: string }>;
  };
  shortages: Shortage[];
}) {
  const mine = shortages.filter((shortage) =>
    item.lineKind === "package"
      ? item.packageContents?.some((content) =>
          content.typeId ? content.typeId === shortage.typeId : content.typeName === shortage.typeName,
        )
      : shortage.typeId === item.typeId,
  );
  if (mine.length === 0) return null;
  return (
    <div className="mt-1 space-y-0.5">
      {mine.map((shortage) => (
        <AvailabilityWarning key={shortage.typeId} shortage={shortage} showName={item.lineKind === "package"} />
      ))}
    </div>
  );
}
