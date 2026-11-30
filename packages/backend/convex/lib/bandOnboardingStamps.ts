import type { Doc } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isBandOrgOnboardingComplete, isBandPayeeComplete } from "./bandPayments";

async function openOnboardingRow(ctx: MutationCtx, organizationId: string) {
  const onboarding = await ctx.db
    .query("organizationOnboarding")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (!onboarding || isBandOrgOnboardingComplete(onboarding.status)) return null;
  return onboarding;
}

async function markStep(
  ctx: MutationCtx,
  onboarding: Doc<"organizationOnboarding">,
  step: Partial<Pick<Doc<"organizationOnboarding">, "ratesPayeeCompletedAt" | "membersCompletedAt">>,
) {
  await ctx.db.patch(onboarding._id, {
    ...step,
    ...(onboarding.status === "not_started" ? { status: "in_progress" as const } : {}),
    updatedAt: Date.now(),
  });
}

export async function stampBandRatesPayeeIfComplete(
  ctx: MutationCtx,
  organizationId: string,
): Promise<boolean> {
  const onboarding = await openOnboardingRow(ctx, organizationId);
  if (!onboarding || onboarding.ratesPayeeCompletedAt) return false;
  const profile = await ctx.db
    .query("organizationProfiles")
    .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
    .unique();
  if (!profile || !isBandPayeeComplete(profile)) return false;
  await markStep(ctx, onboarding, { ratesPayeeCompletedAt: profile.updatedAt });
  return true;
}

function membersStepDone(onboarding: Doc<"organizationOnboarding">) {
  return Boolean(onboarding.membersCompletedAt || onboarding.soloAcknowledgedAt);
}

export async function stampBandMembersIfJoined(
  ctx: MutationCtx,
  organizationId: string,
): Promise<boolean> {
  const onboarding = await openOnboardingRow(ctx, organizationId);
  if (!onboarding || membersStepDone(onboarding)) return false;
  const joinTimes = (
    await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .take(100)
  )
    .filter((membership) => membership.active)
    .map((membership) => membership.createdAt)
    .sort((a, b) => a - b);
  if (joinTimes.length < 2) return false;
  await markStep(ctx, onboarding, { membersCompletedAt: joinTimes[1] });
  return true;
}

export async function stampBandMembersInvited(
  ctx: MutationCtx,
  organizationId: string,
): Promise<boolean> {
  const onboarding = await openOnboardingRow(ctx, organizationId);
  if (!onboarding || membersStepDone(onboarding)) return false;
  await markStep(ctx, onboarding, { membersCompletedAt: Date.now() });
  return true;
}
