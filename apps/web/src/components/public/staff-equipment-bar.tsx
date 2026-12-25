"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { SignInIcon, WarningIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/convex-api";
import { formatDate } from "@/lib/format";
import { LIFECYCLE_LABELS } from "@/lib/inventory-lifecycle";

/**
 * Extra actions on the public finder page for signed-in Arbor staff, who land
 * here by scanning a tag with their phone camera. Renders nothing for anyone
 * else, so the finder page stays exactly what the public sees.
 */
export function StaffEquipmentBar({ assetId }: { assetId: string }) {
  const staff = useQuery(api.inventoryItems.staffFinderContext, { assetId });
  if (!staff) return null;
  const retired = staff.lifecycle === "retired";

  return (
    <div className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 lg:px-8" data-testid="staff-equipment-bar">
      <div className="flex flex-col gap-3 rounded-lg border bg-muted/40 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5 text-sm">
          <p className="font-medium">
            {staff.typeName} · <span className="font-mono">{staff.assetId}</span>
          </p>
          {staff.lifecycle !== "active" ? (
            <p className="font-medium" data-testid="staff-equipment-lifecycle">
              {LIFECYCLE_LABELS[staff.lifecycle]}
            </p>
          ) : null}
          {staff.outOnRental ? (
            <p data-testid="staff-equipment-out">
              Out on{" "}
              <Link className="underline" href={`/dashboard/events/${staff.outOnRental.eventId}`}>
                {staff.outOnRental.eventTitle}
              </Link>{" "}
              since {formatDate(staff.outOnRental.since)}
            </p>
          ) : null}
          {staff.outInCase ? (
            <p data-testid="staff-equipment-in-case">
              Inside {staff.outInCase.caseLabel ?? "a case"}, which is out on{" "}
              <Link className="underline" href={`/dashboard/events/${staff.outInCase.eventId}`}>
                {staff.outInCase.eventTitle}
              </Link>
            </p>
          ) : null}
          <p className="text-muted-foreground" data-testid="staff-equipment-home">
            {staff.outOnRental ? "Home" : "Location"}: {staff.locationPath ?? "No location"}
          </p>
          {staff.openDamageCount > 0 ? (
            <p className="flex items-center gap-1 text-status-amber-700 dark:text-status-amber-200">
              <WarningIcon className="size-3.5" weight="fill" aria-hidden />
              {staff.openDamageCount === 1 ? "Open damage report" : `${staff.openDamageCount} open damage reports`}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button asChild size="sm">
            <Link href={`/dashboard/inventory/items?item=${staff.itemId}`}>
              <SignInIcon aria-hidden />
              Open in inventory
            </Link>
          </Button>
          {retired ? null : (
            <Button asChild size="sm" variant="outline">
              <Link href={`/dashboard/inventory/damage?new=1&asset=${encodeURIComponent(staff.assetId)}`}>
                Report damage
              </Link>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
