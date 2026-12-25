import { v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import {
  getUserId,
  listAdminEmailsForVertical,
  requireAdminOrOperations,
} from "./lib/auth";
import {
  bandApplicationsAdminUrl,
  SITE_URL,
  subjectForTemplate,
} from "./email/constants";
import { enqueueEmail } from "./email/enqueue";
import { ensureOrganizationOnboarding } from "./onboarding";
import { enforceRateLimit, HOUR_MS } from "./rateLimit";
import { inviteEmailToBandOrg, isValidEmail } from "./lib/bandOrgInvite";
import { marketingDesignLinkValue, normalizeMarketingLinks } from "./lib/marketingLinks";
import { artistOrganizationTypeValue, isArtistOrganizationType } from "./lib/organizationType";
import { checkArtistName, resolveOrCreateOrganization } from "./users";
import { appError, withReportableErrors } from "./lib/errors";
import { uniqueBandMemberNames } from "./lib/bandMembers";

const memberValue = v.object({
  name: v.string(),
  email: v.optional(v.string()),
});

const applicationStatusValue = v.union(
  v.literal("submitted"),
  v.literal("approved"),
  v.literal("declined"),
);

function trimOptional(value: string | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeEmail(email: string) {
  return email.trim().toLowerCase();
}

function isStanfordEmail(email: string) {
  return /^[^\s@]+@(?:stanford\.edu|alumni\.stanford\.edu)$/i.test(email.trim());
}

async function scheduleApplicationReceivedEmails(
  ctx: MutationCtx,
  args: {
    applicationId: string;
    bandName: string;
    contactName: string;
    contactEmail: string;
  },
) {
  const recipients = await listAdminEmailsForVertical(ctx, "Crew");
  const reviewUrl = bandApplicationsAdminUrl();
  for (const to of recipients) {
    await enqueueEmail(ctx, {
      template: "band_application_received",
      to,
      subject: subjectForTemplate("band_application_received", args.bandName),
      idempotencyKey: `band_application_received:${args.applicationId}:${to}`,
      payload: {
        bandName: args.bandName,
        contactName: args.contactName,
        contactEmail: args.contactEmail,
        reviewUrl,
      },
    });
  }
}

export const submitPublic = mutation({
  args: {
    website: v.optional(v.string()),
    contactName: v.string(),
    contactEmail: v.string(),
    contactPhone: v.optional(v.string()),
    bandDisplayName: v.string(),
    oneLiner: v.optional(v.string()),
    bio: v.optional(v.string()),
    publicWebsiteUrl: v.optional(v.string()),
    publicInstagramUrl: v.optional(v.string()),
    publicYoutubeUrl: v.optional(v.string()),
    demoURL: v.optional(v.string()),
    publicHeroImageUrl: v.optional(v.string()),
    genres: v.optional(v.array(v.string())),
    isSolo: v.boolean(),
    members: v.array(memberValue),
    artistLinks: v.optional(v.array(marketingDesignLinkValue)),
    organizationType: v.optional(artistOrganizationTypeValue),
  },
  returns: v.object({ applicationId: v.id("bandApplications") }),
  handler: async (ctx, args) => {
    if (args.website?.trim()) {
      // Honeypot — pretend success without writing.
      appError("APPLICATION_SUBMIT_BLOCKED", "Unable to submit application.");
    }

    const contactName = args.contactName.trim();
    const contactEmail = normalizeEmail(args.contactEmail);
    const bandDisplayName = args.bandDisplayName.trim();
    if (!contactName) appError("APPLICATION_NAME_REQUIRED", "Enter your name.");
    if (!isStanfordEmail(contactEmail)) {
      appError("APPLICATION_STANFORD_EMAIL", "Use a @stanford.edu email address.");
    }
    if (!bandDisplayName) {
      appError("APPLICATION_ARTIST_NAME_REQUIRED", "Enter your artist name.");
    }

    const members = args.isSolo
      ? []
      : args.members
          .map((member) => ({
            name: member.name.trim(),
            email: trimOptional(member.email)?.toLowerCase(),
          }))
          .filter((member) => member.name.length > 0);

    if (!args.isSolo && members.length === 0) {
      appError(
        "APPLICATION_MEMBERS_REQUIRED",
        "Add at least one member, or mark that you perform solo.",
      );
    }
    for (const member of members) {
      if (!member.email) {
        appError("APPLICATION_MEMBER_EMAIL_REQUIRED", `Enter an email for ${member.name}.`);
      }
      if (!isValidEmail(member.email)) {
        appError("APPLICATION_MEMBER_EMAIL_INVALID", `Enter a valid email for ${member.name}.`);
      }
    }

    // `normalizeMarketingLinks` is a shared helper that throws expected URL
    // errors, so it runs before the reportable wrapper.
    const artistLinks = args.artistLinks ? normalizeMarketingLinks(args.artistLinks) : undefined;

    await enforceRateLimit(ctx, `bandApply:${contactEmail}`, { limit: 3, windowMs: HOUR_MS });
    await enforceRateLimit(ctx, "bandApply:global", { limit: 40, windowMs: HOUR_MS });

    return await withReportableErrors("bandApplications.submitPublic", async () => {
    const now = Date.now();
    const applicationId = await ctx.db.insert("bandApplications", {
      status: "submitted",
      contactName,
      contactEmail,
      contactPhone: trimOptional(args.contactPhone),
      bandDisplayName,
      oneLiner: trimOptional(args.oneLiner),
      bio: trimOptional(args.bio),
      publicWebsiteUrl: trimOptional(args.publicWebsiteUrl),
      publicInstagramUrl: trimOptional(args.publicInstagramUrl),
      publicYoutubeUrl: trimOptional(args.publicYoutubeUrl),
      demoURL: trimOptional(args.demoURL),
      publicHeroImageUrl: trimOptional(args.publicHeroImageUrl),
      genres: args.genres?.map((g) => g.trim()).filter(Boolean),
      isSolo: args.isSolo,
      members,
      artistLinks,
      organizationType: args.organizationType,
      submittedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await scheduleApplicationReceivedEmails(ctx, {
      applicationId,
      bandName: bandDisplayName,
      contactName,
      contactEmail,
    });

    await enqueueEmail(ctx, {
      template: "band_application_confirmation",
      to: contactEmail,
      subject: subjectForTemplate("band_application_confirmation", bandDisplayName),
      idempotencyKey: `band_application_confirmation:${applicationId}`,
      payload: {
        recipientName: contactName.split(" ")[0] ?? contactName,
        bandName: bandDisplayName,
      },
    });

    return { applicationId };
    });
  },
});

/**
 * Application links for the admin view, falling back to the legacy fixed URL
 * fields for rows the backfill migration hasn't touched yet.
 */
function applicationLinks(row: Doc<"bandApplications">) {
  if (row.artistLinks?.length) return row.artistLinks;
  const links: Array<{ label: string; url: string; icon?: string }> = [];
  const push = (label: string, url: string | undefined, icon: string) => {
    const trimmed = url?.trim();
    if (trimmed) links.push({ label, url: trimmed, icon });
  };
  push("Website", row.publicWebsiteUrl, "Globe");
  push("Instagram", row.publicInstagramUrl, "InstagramLogo");
  push("YouTube", row.publicYoutubeUrl, "YoutubeLogo");
  return links;
}

export const listAdmin = query({
  args: {
    status: v.optional(applicationStatusValue),
  },
  returns: v.array(
    v.object({
      _id: v.id("bandApplications"),
      status: applicationStatusValue,
      contactName: v.string(),
      contactEmail: v.string(),
      contactPhone: v.optional(v.string()),
      bandDisplayName: v.string(),
      oneLiner: v.optional(v.string()),
      bio: v.optional(v.string()),
      publicWebsiteUrl: v.optional(v.string()),
      publicInstagramUrl: v.optional(v.string()),
      publicYoutubeUrl: v.optional(v.string()),
      demoURL: v.optional(v.string()),
      publicHeroImageUrl: v.optional(v.string()),
      genres: v.optional(v.array(v.string())),
      isSolo: v.boolean(),
      members: v.array(memberValue),
      artistLinks: v.optional(v.array(marketingDesignLinkValue)),
      organizationType: v.optional(artistOrganizationTypeValue),
      submittedAt: v.number(),
      reviewedAt: v.optional(v.number()),
      declineReason: v.optional(v.string()),
      organizationId: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    const rows = args.status
      ? await ctx.db
          .query("bandApplications")
          .withIndex("by_status_and_submittedAt", (q) => q.eq("status", args.status!))
          .order("desc")
          .take(200)
      : await ctx.db.query("bandApplications").withIndex("by_submittedAt").order("desc").take(200);

    return rows
      .map((row) => ({
        _id: row._id,
        status: row.status,
        contactName: row.contactName,
        contactEmail: row.contactEmail,
        contactPhone: row.contactPhone,
        bandDisplayName: row.bandDisplayName,
        oneLiner: row.oneLiner,
        bio: row.bio,
        publicWebsiteUrl: row.publicWebsiteUrl,
        publicInstagramUrl: row.publicInstagramUrl,
        publicYoutubeUrl: row.publicYoutubeUrl,
        demoURL: row.demoURL,
        publicHeroImageUrl: row.publicHeroImageUrl,
        genres: row.genres,
        isSolo: row.isSolo,
        members: row.members,
        artistLinks: applicationLinks(row),
        organizationType:
          row.organizationType ??
          (isArtistOrganizationType(row.artistType)
            ? (row.artistType as "band" | "dj" | "singer_songwriter" | "other")
            : undefined),
        submittedAt: row.submittedAt,
        reviewedAt: row.reviewedAt,
        declineReason: row.declineReason,
        organizationId: row.organizationId,
      }));
  },
});

export const countPendingSubmitted = query({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    await requireAdminOrOperations(ctx);
    const rows = await ctx.db
      .query("bandApplications")
      .withIndex("by_status", (q) => q.eq("status", "submitted"))
      .take(200);
    return rows.length;
  },
});

const artistNameCheckValue = v.union(
  v.object({ status: v.literal("available") }),
  v.object({ status: v.literal("taken"), message: v.string() }),
  v.object({ status: v.literal("unusable"), message: v.string() }),
);

export const checkName = query({
  args: { name: v.string() },
  returns: artistNameCheckValue,
  handler: async (ctx, args) => {
    await requireAdminOrOperations(ctx);
    return await checkArtistName(ctx, args.name);
  },
});

export const approve = mutation({
  args: {
    applicationId: v.id("bandApplications"),
    artistName: v.optional(v.string()),
  },
  returns: v.object({ organizationId: v.string() }),
  handler: async (ctx, args) => {
    const admin = await requireAdminOrOperations(ctx);
    return await withReportableErrors("bandApplications.approve", async () => {
    const adminId = getUserId(admin);
    if (!adminId) throw new Error("Unable to resolve admin user.");

    const application = await ctx.db.get(args.applicationId);
    if (!application) appError("APPLICATION_NOT_FOUND", "Application not found.");
    if (application.status !== "submitted") {
      appError("APPLICATION_APPROVE_REQUIRES_SUBMITTED", "Only submitted applications can be approved.");
    }

    const artistName = trimOptional(args.artistName) ?? application.bandDisplayName;
    const nameCheck = await checkArtistName(ctx, artistName);
    if (nameCheck.status !== "available") {
      appError(
        nameCheck.status === "taken" ? "ARTIST_NAME_TAKEN" : "ARTIST_NAME_UNUSABLE",
        nameCheck.message,
      );
    }

    const now = Date.now();
    const resolved = await resolveOrCreateOrganization(ctx, artistName);

    const bandMemberNames = uniqueBandMemberNames(
      application.isSolo
        ? [application.contactName]
        : [application.contactName, ...application.members.map((member) => member.name)],
    );

    const hasArtistLinks = Boolean(application.artistLinks?.length);
    const profileFields = {
      displayName: artistName,
      bio: application.bio,
      oneLiner: application.oneLiner,
      // Keep a single source of truth: when the application carries flexible
      // links, drop the deprecated fixed URL fields.
      publicWebsiteUrl: hasArtistLinks ? undefined : application.publicWebsiteUrl,
      publicInstagramUrl: hasArtistLinks ? undefined : application.publicInstagramUrl,
      publicYoutubeUrl: hasArtistLinks ? undefined : application.publicYoutubeUrl,
      artistLinks: application.artistLinks,
      demoURL: application.demoURL,
      publicHeroImageUrl: application.publicHeroImageUrl,
      genres: application.genres,
      organizationType:
        application.organizationType ??
        (isArtistOrganizationType(application.artistType)
          ? (application.artistType as "band" | "dj" | "singer_songwriter" | "other")
          : "band"),
      mainContactName: application.contactName,
      mainContactEmail: application.contactEmail,
      mainContactPhone: application.contactPhone,
      bandMembers: bandMemberNames,
      status: "active",
      publicListing: false,
      updatedAt: now,
    };

    await ensureOrganizationOnboarding(ctx, resolved.id);
    await ctx.db.insert("organizationProfiles", {
      organizationId: resolved.id,
      ...profileFields,
    });

    const onboarding = await ctx.db
      .query("organizationOnboarding")
      .withIndex("by_organizationId", (q) => q.eq("organizationId", resolved.id))
      .unique();
    if (onboarding) {
      // Do not stamp identityCompletedAt — name is prefilled from the
      // application, but the band still needs the identity step for bio.
      const stampPatch: Partial<Doc<"organizationOnboarding">> = {
        status: "in_progress",
        updatedAt: now,
      };
      if (application.publicHeroImageUrl) stampPatch.heroCompletedAt = now;
      if (
        application.artistLinks?.length ||
        application.publicWebsiteUrl ||
        application.publicInstagramUrl ||
        application.publicYoutubeUrl ||
        application.demoURL
      ) {
        stampPatch.socialsCompletedAt = now;
      }
      if (application.isSolo) {
        stampPatch.soloAcknowledgedAt = now;
        stampPatch.membersCompletedAt = now;
      } else {
        stampPatch.membersCompletedAt = now;
      }
      await ctx.db.patch(onboarding._id, stampPatch);
    }

    const contactInvite = await inviteEmailToBandOrg(ctx, {
      email: application.contactEmail,
      organizationId: resolved.id,
      role: "org_admin",
      inviterId: adminId,
      // Existing users may already belong to other bands — keep their default.
      preserveDefaultOrganization: true,
    });

    const invitedEmails = new Set<string>([normalizeEmail(application.contactEmail)]);
    if (!application.isSolo) {
      for (const member of application.members) {
        const email = member.email ? normalizeEmail(member.email) : "";
        if (!email || invitedEmails.has(email)) continue;
        invitedEmails.add(email);
        await inviteEmailToBandOrg(ctx, {
          email,
          organizationId: resolved.id,
          role: "org_member",
          inviterId: adminId,
          preserveDefaultOrganization: true,
        });
      }
    }

    await ctx.db.patch(application._id, {
      status: "approved",
      bandDisplayName: artistName,
      reviewedAt: now,
      reviewedByUserId: adminId,
      organizationId: resolved.id,
      updatedAt: now,
    });

    const acceptInviteUrl = `${SITE_URL}/sign-in?email=${encodeURIComponent(application.contactEmail)}&redirect=${encodeURIComponent("/onboarding/artist")}`;

    await enqueueEmail(ctx, {
      template: "band_application_approved",
      to: application.contactEmail,
      subject: subjectForTemplate("band_application_approved", artistName),
      idempotencyKey: `band_application_approved:${application._id}`,
      payload: {
        recipientName: application.contactName.split(" ")[0] ?? application.contactName,
        bandName: artistName,
        acceptInviteUrl,
      },
    });

    return { organizationId: resolved.id };
    });
  },
});

export const decline = mutation({
  args: {
    applicationId: v.id("bandApplications"),
    declineReason: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const admin = await requireAdminOrOperations(ctx);
    return await withReportableErrors("bandApplications.decline", async () => {
    const adminId = getUserId(admin);
    const application = await ctx.db.get(args.applicationId);
    if (!application) appError("APPLICATION_NOT_FOUND", "Application not found.");
    if (application.status !== "submitted") {
      appError(
        "APPLICATION_DECLINE_REQUIRES_SUBMITTED",
        "Only submitted applications can be declined.",
      );
    }

    const now = Date.now();
    const declineReason = trimOptional(args.declineReason);
    await ctx.db.patch(application._id, {
      status: "declined",
      reviewedAt: now,
      reviewedByUserId: adminId || undefined,
      declineReason,
      updatedAt: now,
    });

    await enqueueEmail(ctx, {
      template: "band_application_declined",
      to: application.contactEmail,
      subject: subjectForTemplate("band_application_declined", application.bandDisplayName),
      idempotencyKey: `band_application_declined:${application._id}`,
      payload: {
        recipientName: application.contactName.split(" ")[0] ?? application.contactName,
        bandName: application.bandDisplayName,
        declineReason,
      },
    });

    return null;
    });
  },
});
