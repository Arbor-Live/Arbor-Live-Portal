import { components } from "../_generated/api";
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

async function firstPendingInviteFromMember(
  ctx: MutationCtx,
  organizationId: string,
  memberIds: ReadonlySet<string>,
) {
  const result = await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "invitation",
    where: [{ field: "organizationId", value: organizationId }],
    paginationOpts: { cursor: null, numItems: 100 },
  });
  const sentAt = (
    (result?.page ?? []) as Array<{ status?: string; inviterId?: string; createdAt?: number }>
  )
    .filter((invite) => invite.status === "pending" && memberIds.has(invite.inviterId ?? ""))
    .map((invite) => invite.createdAt ?? Date.now());
  return sentAt.length > 0 ? Math.min(...sentAt) : null;
}

export async function stampBandMembersIfPresent(
  ctx: MutationCtx,
  organizationId: string,
): Promise<boolean> {
  const onboarding = await openOnboardingRow(ctx, organizationId);
  if (!onboarding || membersStepDone(onboarding)) return false;
  const members = (
    await ctx.db
      .query("userOrganizationMemberships")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", organizationId))
      .take(100)
  )
    .filter((membership) => membership.active)
    .sort((a, b) => a.createdAt - b.createdAt);
  const secondJoinedAt = members[1]?.createdAt ?? null;
  const invitedAt = await firstPendingInviteFromMember(
    ctx,
    organizationId,
    new Set(members.map((membership) => membership.userId)),
  );
  const doneAt = [secondJoinedAt, invitedAt].filter((at): at is number => at !== null);
  if (doneAt.length === 0) return false;
  await markStep(ctx, onboarding, { membersCompletedAt: Math.min(...doneAt) });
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
