"use client";

import { Suspense, useEffect } from "react";
import { useRouter } from "next/navigation";
import { AdminDashboard } from "@/components/admin-dashboard/admin-dashboard";
import { BandDashboard } from "@/components/bands/band-dashboard";
import { CrewDashboard } from "@/components/crew-portal/crew-dashboard";
import { useSessionShell } from "@/components/session-shell-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { useViewMode } from "@/components/view-mode-provider";
import { resolveDashboardHome } from "@/lib/dashboard-home";

export function DashboardHomeClient() {
  const router = useRouter();
  const shell = useSessionShell();
  const { viewMode } = useViewMode();
  const view = resolveDashboardHome({
    viewer: shell?.viewer,
    activeOrganizationType: shell?.activeOrganization?.organizationType,
    organizationLoaded: shell !== undefined,
  });

  useEffect(() => {
    if (view === "events") router.replace("/dashboard/events");
  }, [view, router]);

  if (view === "admin") {
    return viewMode === "crew" ? <CrewDashboard /> : <AdminDashboard />;
  }

  if (view === "artist") {
    // The shows list reads `?show=` with useSearchParams, which needs a Suspense boundary.
    return (
      <Suspense fallback={<Skeleton className="h-48 w-full" />}>
        <BandDashboard />
      </Suspense>
    );
  }

  if (view === "crew") return <CrewDashboard />;

  return <Skeleton className="h-48 w-full" />;
}
