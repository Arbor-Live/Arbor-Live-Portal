"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "convex/react";
import { api } from "@/lib/convex-api";
import { ADMIN_ARTIST_PARAM, resolveAdminArtistId } from "@/lib/admin-artist-selection";
import { isArtistOrganizationType } from "@/lib/artist-types";
import { artistWorkspaceTabFromPathname } from "@/lib/artist-workspace-tabs";
import { useSessionShell, useSessionViewer } from "@/components/session-shell-provider";

const STORAGE_KEY = "arbor.adminBandOrganizationId";

const adminBandOrgStorageListeners = new Set<() => void>();

function subscribeAdminBandOrgStorage(onStoreChange: () => void) {
  adminBandOrgStorageListeners.add(onStoreChange);
  return () => adminBandOrgStorageListeners.delete(onStoreChange);
}

function getAdminBandOrgStorageSnapshot() {
  try {
    return sessionStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function getAdminBandOrgStorageServerSnapshot() {
  return null;
}

function setAdminBandOrgStorage(next: string) {
  try {
    sessionStorage.setItem(STORAGE_KEY, next);
  } catch {
    // ignore
  }
  for (const listener of adminBandOrgStorageListeners) {
    listener();
  }
}

type AdminBandSelectionContextValue = {
  /** When set, rider/profile APIs should target this band (admin mode). */
  organizationId: string | null;
  setOrganizationId: (organizationId: string) => void;
  isAdminManaging: boolean;
};

const AdminBandSelectionContext = createContext<AdminBandSelectionContextValue>({
  organizationId: null,
  setOrganizationId: () => undefined,
  isAdminManaging: false,
});

export function useAdminBandSelection() {
  return useContext(AdminBandSelectionContext);
}

export function AdminBandSelectionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const shell = useSessionShell();
  const viewer = useSessionViewer();
  const activeOrg = shell?.activeOrganization;
  const isBandContext = isArtistOrganizationType(activeOrg?.organizationType);
  const isAdminManaging = Boolean(viewer?.isAdmin && !isBandContext);
  const bands = useQuery(
    api.users.listBandOrganizationsAdmin,
    isAdminManaging ? { includeArchived: false } : "skip",
  );

  const organizationIdState = useSyncExternalStore(
    subscribeAdminBandOrgStorage,
    getAdminBandOrgStorageSnapshot,
    getAdminBandOrgStorageServerSnapshot,
  );

  const urlArtistId = searchParams.get(ADMIN_ARTIST_PARAM);
  const organizationId = useMemo(() => {
    if (!isAdminManaging) return null;
    return resolveAdminArtistId({
      fromUrl: urlArtistId,
      fromStorage: organizationIdState,
      knownIds: bands?.map((band) => band.organizationId),
    });
  }, [bands, isAdminManaging, organizationIdState, urlArtistId]);

  useEffect(() => {
    if (!artistWorkspaceTabFromPathname(pathname)) return;
    if (organizationId && organizationId === urlArtistId && organizationId !== organizationIdState) {
      setAdminBandOrgStorage(organizationId);
    }
  }, [organizationId, urlArtistId, organizationIdState, pathname]);

  const setOrganizationId = useCallback(
    (next: string) => {
      setAdminBandOrgStorage(next);
      const params = new URLSearchParams(searchParams.toString());
      params.set(ADMIN_ARTIST_PARAM, next);
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  return (
    <AdminBandSelectionContext.Provider
      value={{
        organizationId,
        setOrganizationId,
        isAdminManaging,
      }}
    >
      {children}
    </AdminBandSelectionContext.Provider>
  );
}
