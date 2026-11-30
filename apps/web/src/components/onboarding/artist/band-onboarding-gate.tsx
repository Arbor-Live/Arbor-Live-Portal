"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery } from "convex/react";
import { api } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { useDevPreviewReady } from "@/hooks/use-dev-preview";
import { BandOnboardingWizard } from "@/components/onboarding/artist-onboarding-wizard";

function Loading() {
  return (
    <div className="flex min-h-dvh items-center justify-center">
      <p className="text-sm text-muted-foreground">Loading your artist onboarding…</p>
    </div>
  );
}

/**
 * The wizard reads the active org. Someone in crew and a band can arrive with
 * Arbor Live active, so switch to their band first (`?org=` from reminder
 * emails picks which one) instead of letting the band queries fail.
 */
export function BandOnboardingGate({ organizationId }: { organizationId?: string }) {
  const router = useRouter();
  const { ready, devPreview } = useDevPreviewReady();
  const target = useQuery(
    api.onboarding.getBandOnboardingTarget,
    devPreview ? "skip" : { organizationId },
  );
  const setActiveOrganization = useMutation(api.users.setActiveOrganization);
  const requestedSwitchRef = useRef<string | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const targetId = target?.targetOrganizationId ?? null;
  const needsSwitch = Boolean(targetId && targetId !== target?.activeOrganizationId);

  useEffect(() => {
    if (!targetId || !needsSwitch || requestedSwitchRef.current === targetId) return;
    requestedSwitchRef.current = targetId;
    setActiveOrganization({ organizationId: targetId }).catch((error: unknown) => {
      setSwitchError(getConvexErrorMessage(error));
    });
  }, [needsSwitch, setActiveOrganization, targetId]);

  useEffect(() => {
    if (!ready || devPreview || target === undefined || targetId) return;
    router.replace("/dashboard");
  }, [devPreview, ready, router, target, targetId]);

  if (!ready) return <Loading />;
  if (devPreview) return <BandOnboardingWizard />;
  if (switchError) {
    return (
      <div className="flex min-h-dvh items-center justify-center px-4">
        <p className="text-sm text-destructive">{switchError}</p>
      </div>
    );
  }
  if (!target || !targetId || needsSwitch) return <Loading />;
  return <BandOnboardingWizard />;
}
