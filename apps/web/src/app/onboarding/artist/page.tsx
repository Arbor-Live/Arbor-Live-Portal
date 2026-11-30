import { BandOnboardingGate } from "@/components/onboarding/artist/band-onboarding-gate";

export default async function BandOnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ org?: string | string[] }>;
}) {
  const { org } = await searchParams;
  return <BandOnboardingGate organizationId={typeof org === "string" && org ? org : undefined} />;
}
