import { BandOnboardingGate } from "@/components/onboarding/artist/band-onboarding-gate";

export default async function BandOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string | string[] }>;
}) {
  // `?org=<id>` comes from band reminder emails and picks which band to onboard.
  const { org } = await searchParams;
  return <BandOnboardingGate organizationId={typeof org === "string" && org ? org : undefined} />;
}
