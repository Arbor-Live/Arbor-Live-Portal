import type { MutationCtx } from "../_generated/server";
import { isBandOrgOnboardingComplete, isBandPayeeComplete } from "./bandPayments";

/**
 * Payee details can be saved outside the wizard (Payments → payout settings).
 * Record the Rates & payee step once they're complete, or staff keep seeing it
 * as missing and the wizard asks for it again.
 */
export async function stampBandRatesPayeeIfComplete(
  ctx: MutationCtx,
  organizationId: string,
): Promise<boolean> {
  const onboarding = await ctx.db
    .query("organizationOnboarding")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (
    !onboarding ||
    onboarding.ratesPayeeCompletedAt ||
    isBandOrgOnboardingComplete(onboarding.status)
  ) {
    return false;
  }
  const profile = await ctx.db
    .query("organizationProfiles")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (!profile || !isBandPayeeComplete(profile)) return false;
  const now = Date.now();
  await ctx.db.patch(onboarding._id, {
    ratesPayeeCompletedAt: now,
    ...(onboarding.status === "not_started" ? { status: "in_progress" as const } : {}),
    updatedAt: now,
  });
  return true;
}
