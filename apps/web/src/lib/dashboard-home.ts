import { isArtistOrganizationType } from "@/lib/artist-types";

export type DashboardHomeView = "loading" | "admin" | "artist" | "crew" | "events";

export function resolveDashboardHome(args: {
  viewer: { isAdmin: boolean; isCrewOnly: boolean } | null | undefined;
  activeOrganizationType: string | null | undefined;
  organizationLoaded: boolean;
}): DashboardHomeView {
  const { viewer, activeOrganizationType, organizationLoaded } = args;
  if (!viewer || !organizationLoaded) return "loading";
  if (viewer.isAdmin && activeOrganizationType === "arbor_internal") return "admin";
  if (isArtistOrganizationType(activeOrganizationType)) return "artist";
  if (viewer.isAdmin || !viewer.isCrewOnly) return "events";
  return "crew";
}
