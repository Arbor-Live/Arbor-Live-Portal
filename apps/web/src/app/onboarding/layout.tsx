import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth-server";
import { RETURN_TO_HEADER, signInUrlFor } from "@/lib/safe-redirect";

export default async function OnboardingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const authed = await isAuthenticated();
  if (!authed) {
    redirect(signInUrlFor((await headers()).get(RETURN_TO_HEADER), "/onboarding"));
  }

  return <div className="min-h-dvh bg-background">{children}</div>;
}
