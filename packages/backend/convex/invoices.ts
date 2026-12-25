import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { components } from "./_generated/api";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  findAuthUsersByIds,
  hasOperationsAccess,
  requireArborInternalContext,
  requireAuth,
  type AuthUser,
} from "./lib/auth";
import { mergeBookingThreads } from "./lib/emailThreadMerge";
import { appError, withReportableErrors } from "./lib/errors";
import { resolveParticipationFlags } from "./lib/userParticipation";
import { isAlumniStatus, resolveUserStatus } from "./lib/userStatus";
import { loadActiveOrgMemberUserIds } from "./lib/orgMembership";
import {
  normalizeEventStatus,
  syncEventStatusForLinkedInvoice,
  syncLinkedEventStatusFromInvoice,
} from "./lib/eventStatus";
import { syncBookingRequestStatusFromInvoice } from "./lib/bookingRequestStatus";
import { recordInvoiceStatusTransition } from "./lib/statusTransitions";
import { listAdditionallyLinkedEvents } from "./lib/eventInvoiceLinks";
import {
  canSeeInvoiceForUser,
  requireEventEditAccess,
  requireEventGroupEditAccess,
} from "./lib/eventAccess";
import { isHashEvent } from "./lib/hashEvent";
import { listGroupDays } from "./lib/eventGroupDays";
import { syncMultiDayGroupsForInvoices } from "./lib/eventGroups";
import { invoiceDueDateFromFirstDay } from "./lib/bookingRequestQuote";
import { quoteClientFieldsFromEvent, type QuoteClientFields } from "./lib/quoteFromEvent";
import { unclaimSlot, upsertEventBandParticipation } from "./eventBands";
import { listEventsByInvoiceId } from "./lib/invoiceEvents";
import {
  addPublicEventContact,
  deletePublicEventContact,
  requirePublicEditableEvent,
} from "./lib/publicEventContacts";
import { resolveArtistLineDayScope } from "./lib/invoiceArtistDays";
import { isMultiDayGroup, isRecurringGroup } from "./lib/eventGroupKind";
import { clientPortalPathForInvoice } from "./lib/clientPortalLink";
import { getActivePaymentProofSubmissionForInvoice } from "./lib/paymentProof";
import { finalizeNeedsNewDueDate, invoiceDueEndMs } from "./lib/invoicePaymentStatus";
import { formatDateKeyRange, pacificDateKey } from "@arbor/format";
import { isRequestPublicTokenExpired } from "./lib/requestToken";
import {
  computeInvoiceListLabels,
  computeInvoiceListPaymentStatus,
  loadInvoiceListJoins,
} from "./lib/invoiceListRows";
import { matchDiscountToApproval, type ApprovalDiscountMatch } from "./lib/approvalDiscount";
import {
  billingQuantityForEquipmentLine,
  findSeriesByInvoiceId,
  isEquipmentSection,
  resolveBillableOccurrenceCount,
  resolveSeriesMetadataForInvoice,
  type EquipmentQuantityBasis,
} from "./lib/invoiceSeries";
import { buildInvoiceDocumentData } from "./lib/invoiceDocumentBuild";
import {
  approveInvoiceQuote,
  incrementPublicQuoteView,
  loadPublicQuoteView,
  requestInvoiceQuoteChanges,
  updateInvoicePaymentContacts,
} from "./lib/publicQuoteView";
import { listFulfillmentPackageBom } from "./lib/packageBom";
import { allocateInvoiceNumber } from "./lib/publicReferenceIds";
import { syncLinkedEventsPrimaryHostFromInvoice } from "./lib/hostOrgs";
import { enforceRateLimit, HOUR_MS } from "./rateLimit";
import {
  ensureApprovedRevision,
  ensureChangeRequestRevision,
  firstFinalizedAt,
  latestInvoiceRevision,
  listInvoiceRevisions,
  recordInvoiceRevision,
  resolveInvoiceTermsIds,
  snapshotFromRows,
  snapshotInvoice,
} from "./lib/invoiceRevisions";
import { loadClientQuoteCopy, loadSentQuoteCopy, recordPositionOnSentCopy } from "./lib/quoteClientCopy";
import { isQuoteSent, quoteSentAt } from "./lib/quoteSendState";
import { defaultTermsIds } from "./lib/invoiceTermsDefaults";
import { asManagerUserIdValidator, resolveSenderName, sendAsValidator } from "./lib/bookingEmail";
import { scheduleQuoteUpdatedEmail } from "./email/quoteUpdatedEmails";
import { scheduleBookingQuoteReadyEmail } from "./email/bookingRequestEmails";
import {
  markPayingPartyNotified,
  schedulePayingPartyAddedEmail,
} from "./email/payingPartyEmails";
import {
  loadCompensationRatesByUserIds,
  loadInvoiceCrewRateSettings,
  normalizeCompensationRateMode,
  resolveUserCompensationHourlyRateUsd,
} from "./lib/crewCompensation";
import {
  buildUserProfileImageByUserId,
  loadAdminProfilesByUserIds,
} from "./lib/userProfileImage";
import {
  invoicePassThroughUsd,
  netProfitFromInvoiceUsd,
} from "./lib/invoiceProfit";
import { deleteActBlocks, syncNeedBlocks } from "./lib/runOfShow";
import { ensureActPosition, returnActTimesToPosition } from "./lib/actPositions";
import { scheduleBandTimeEmails } from "./email/bandScheduleEmails";
import { type AdoptablePosition, pickPositionForLine } from "./lib/artistLineSync";
import {
  artistLineBillsPrice,
  artistLineFieldsFromPrice,
  bookingPriceFromLine,
  type BookingPrice,
} from "./lib/bookingPrice";
import {
  scheduleSeedPayoutFromBooking,
  setPositionPrice,
  syncEventBandsCost,
} from "./lib/bookingPriceSync";

const equipmentPricingModeValue = v.union(v.literal("subsidized"), v.literal("nonSubsidized"));
const crewRateModeValue = v.union(
  v.literal("normal"),
  v.literal("lead"),
  v.literal("custom"),
  v.literal("ot"),
);
const discountTypeValue = v.union(v.literal("amount"), v.literal("percent"));

const groupTypeValue = v.union(
  v.literal("vso"),
  v.literal("house"),
  v.literal("department"),
  v.literal("individual"),
);

const lineSectionValue = v.union(
  v.literal("equipment_package"),
  v.literal("equipment_type"),
  v.literal("external_rental"),
  v.literal("artist"),
  v.literal("crew"),
  v.literal("fee"),
);

const lineItemInput = v.object({
  section: lineSectionValue,
  order: v.number(),
  provider: v.optional(v.string()),
  label: v.string(),
  notes: v.optional(v.string()),
  quantity: v.number(),
  rateUsd: v.number(),
  packageId: v.optional(v.id("inventoryPackages")),
  typeId: v.optional(v.id("inventoryTypes")),
  feeDefinitionId: v.optional(v.id("invoiceFeeDefinitions")),
  equipmentQuantityBasis: v.optional(v.union(v.literal("total"), v.literal("per_occurrence"))),
  excludedTypeIds: v.optional(v.array(v.id("inventoryTypes"))),
  packageExclusionDiscountUsd: v.optional(v.number()),
  organizationId: v.optional(v.string()),
  eventId: v.optional(v.id("events")),
  needId: v.optional(v.id("eventArtistNeeds")),
  memberCount: v.optional(v.number()),
  performanceHours: v.optional(v.number()),
  crewSource: v.optional(v.union(v.literal("manual"), v.literal("event"), v.literal("typed"))),
  /** Artist lines: a line added as a new act opens its own position (no adoption). */
  opensPosition: v.optional(v.boolean()),
});

type LineInput = {
  section: Doc<"invoiceLineItems">["section"];
  order: number;
  provider?: string;
  label: string;
  notes?: string;
  quantity: number;
  rateUsd: number;
  packageId?: Id<"inventoryPackages">;
  typeId?: Id<"inventoryTypes">;
  feeDefinitionId?: Id<"invoiceFeeDefinitions">;
  equipmentQuantityBasis?: EquipmentQuantityBasis;
  /** Package lines only: BOM types excluded from this instance (ala-carte discount). */
  excludedTypeIds?: Id<"inventoryTypes">[];
  /** Package lines only: staff override for the exclusion discount; falls back to a suggested amount. */
  packageExclusionDiscountUsd?: number;
  /** Artist lines: linked band/DJ org id. */
  organizationId?: string;
  /** Artist lines: linked day/event on multi-day bookings. */
  eventId?: Id<"events">;
  /** Artist lines: the position this line stands for. */
  needId?: Id<"eventArtistNeeds">;
  /** Artist and crew lines: number of people. */
  memberCount?: number;
  /** Artist and crew lines: hours each person works or performs. */
  performanceHours?: number;
  /** Crew lines: where the line came from (see `invoiceLineItems.crewSource`). */
  crewSource?: "manual" | "event" | "typed";
  /** Artist lines: added as a new act, so it opens its own position (not stored). */
  opensPosition?: boolean;
};

function trimOptional(raw: string | undefined) {
  const out = raw?.trim();
  return out ? out : undefined;
}

function normalizeTermsIds(termsIds: Id<"invoiceTerms">[] | undefined) {
  if (!termsIds?.length) return undefined;
  const seen = new Set<Id<"invoiceTerms">>();
  const normalized: Id<"invoiceTerms">[] = [];
  for (const id of termsIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }
  return normalized.length ? normalized : undefined;
}

function makePublicApprovalToken() {
  const partA = crypto.randomUUID().replaceAll("-", "");
  const partB = crypto.randomUUID().replaceAll("-", "");
  return `quote_${partA}.${partB}`;
}

async function generateUniquePublicApprovalToken(ctx: MutationCtx) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = makePublicApprovalToken();
    const existing = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", token))
      .unique();
    if (!existing) return token;
  }
  throw new Error("Unable to generate public quote token.");
}

// Public quote links grant approve / request-changes power, so they expire.
// Staff can mint a fresh 6-month window at any time via
// `regeneratePublicApprovalToken`.
function publicApprovalTokenExpiry(now: number): number {
  const expiresAt = new Date(now);
  expiresAt.setMonth(expiresAt.getMonth() + 6);
  return expiresAt.getTime();
}

function typeRentalRate(
  type: Doc<"inventoryTypes">,
  equipmentPricingMode: "subsidized" | "nonSubsidized",
) {
  return equipmentPricingMode === "subsidized"
    ? (type.subsidizedRentalPriceUsd ?? type.nonSubsidizedRentalPriceUsd ?? type.rentalPriceUsd ?? 0)
    : (type.nonSubsidizedRentalPriceUsd ?? type.rentalPriceUsd ?? 0);
}

/** Sum of (excluded BOM type qty × current type rental rate) for a package's ala-carte discount suggestion. */
async function suggestPackageExclusionDiscount(
  ctx: QueryCtx | MutationCtx,
  packageId: Id<"inventoryPackages">,
  excludedTypeIds: Id<"inventoryTypes">[],
  equipmentPricingMode: "subsidized" | "nonSubsidized",
) {
  if (!excludedTypeIds.length) return 0;
  const excludedSet = new Set(excludedTypeIds);
  const packageItems = await listFulfillmentPackageBom(ctx, packageId);
  let total = 0;
  for (const item of packageItems) {
    if (!excludedSet.has(item.typeId)) continue;
    const type = await ctx.db.get(item.typeId);
    if (!type) continue;
    total += item.quantity * typeRentalRate(type, equipmentPricingMode);
  }
  return Number(total.toFixed(2));
}

async function computeLineAmount(
  ctx: QueryCtx | MutationCtx,
  line: LineInput,
  equipmentPricingMode: "subsidized" | "nonSubsidized",
  crewRateMode: "normal" | "lead" | "custom" | "ot",
  crewRates: { normal: number; lead: number; ot: number },
  billableOccurrenceCount: number,
) {
  if (line.section !== "external_rental" && line.quantity < 0) {
    appError("LINE_QUANTITY_NEGATIVE", "Line quantity cannot be negative.");
  }
  let rate = line.rateUsd;
  let packageOriginalRateUsd: number | undefined;
  let packageExclusionDiscountUsd: number | undefined;

  if (line.section === "equipment_package" && line.packageId) {
    const pkg = await ctx.db.get(line.packageId);
    if (!pkg) appError("LINE_PACKAGE_MISSING", "Package line references a missing package.");
    const originalRate =
      equipmentPricingMode === "subsidized"
        ? (pkg.subsidizedPackagePriceUsd ?? pkg.nonSubsidizedPackagePriceUsd ?? pkg.packagePriceCents / 100)
        : (pkg.nonSubsidizedPackagePriceUsd ?? pkg.packagePriceCents / 100);
    packageOriginalRateUsd = originalRate;

    const excludedTypeIds = line.excludedTypeIds ?? [];
    const suggestedDiscount = await suggestPackageExclusionDiscount(
      ctx,
      line.packageId,
      excludedTypeIds,
      equipmentPricingMode,
    );
    packageExclusionDiscountUsd = Math.max(
      0,
      line.packageExclusionDiscountUsd ?? suggestedDiscount,
    );
    rate = Math.max(0, originalRate - packageExclusionDiscountUsd);
  }

  if (line.section === "equipment_type" && line.typeId) {
    const type = await ctx.db.get(line.typeId);
    if (!type) appError("LINE_TYPE_MISSING", "Type line references a missing type.");
    rate = typeRentalRate(type, equipmentPricingMode);
  }

  if (line.section === "crew") {
    // Prefer the stamped line rate (per-assignee Lead/Normal/Custom, or open-slot
    // default). Fall back to invoice crewRateMode for legacy lines with rate 0.
    if (line.rateUsd > 0) {
      rate = line.rateUsd;
    } else if (crewRateMode === "custom") {
      rate = line.rateUsd;
    } else if (crewRateMode === "lead" || crewRateMode === "ot") {
      rate = crewRates.lead;
    } else {
      rate = crewRates.normal;
    }
  }

  const billingQuantity = isEquipmentSection(line.section)
    ? billingQuantityForEquipmentLine(
        line.quantity,
        line.equipmentQuantityBasis,
        billableOccurrenceCount,
      )
    : line.section === "external_rental"
      ? line.quantity
      : Math.max(0, line.quantity);

  const effectiveRate = line.section === "external_rental" ? rate : Math.max(0, rate);
  const amount = Number((billingQuantity * effectiveRate).toFixed(2));
  return { rate, amount, packageOriginalRateUsd, packageExclusionDiscountUsd };
}

async function computeTotals(
  ctx: QueryCtx | MutationCtx,
  lineItems: LineInput[],
  equipmentPricingMode: "subsidized" | "nonSubsidized",
  crewRateMode: "normal" | "lead" | "custom" | "ot",
  discountType: "amount" | "percent",
  discountValue: number,
  invoiceId?: Id<"invoices">,
) {
  const settings = await ctx.db.query("invoiceSettings").withIndex("by_key", (q) => q.eq("key", "default")).unique();
  const crewRates = {
    normal: settings?.crewNormalRateUsd ?? 0,
    lead: settings?.crewLeadRateUsd ?? settings?.crewOtRateUsd ?? settings?.crewNormalRateUsd ?? 0,
    ot: settings?.crewOtRateUsd ?? settings?.crewNormalRateUsd ?? 0,
  };

  const billableOccurrenceCount = invoiceId
    ? await resolveBillableOccurrenceCount(ctx, invoiceId)
    : 0;

  let equipmentSubtotalUsd = 0;
  let externalRentalsSubtotalUsd = 0;
  let artistsSubtotalUsd = 0;
  let crewSubtotalUsd = 0;
  let feesSubtotalUsd = 0;

  const normalized: Array<
    LineInput & {
      rateUsd: number;
      amountUsd: number;
      packageOriginalRateUsd?: number;
      packageExclusionDiscountUsd?: number;
    }
  > = [];
  for (const line of lineItems) {
    const { rate, amount, packageOriginalRateUsd, packageExclusionDiscountUsd } =
      await computeLineAmount(
        ctx,
        line,
        equipmentPricingMode,
        crewRateMode,
        crewRates,
        billableOccurrenceCount,
      );
    normalized.push({
      ...line,
      rateUsd: rate,
      amountUsd: amount,
      packageOriginalRateUsd,
      packageExclusionDiscountUsd,
    });
    if (line.section === "equipment_package" || line.section === "equipment_type") equipmentSubtotalUsd += amount;
    else if (line.section === "external_rental") externalRentalsSubtotalUsd += amount;
    else if (line.section === "artist") artistsSubtotalUsd += amount;
    else if (line.section === "crew") crewSubtotalUsd += amount;
    else if (line.section === "fee") feesSubtotalUsd += amount;
  }

  const subtotalUsd = Number(
    (equipmentSubtotalUsd + externalRentalsSubtotalUsd + artistsSubtotalUsd + crewSubtotalUsd + feesSubtotalUsd).toFixed(2),
  );

  const discountAmountUsd =
    discountType === "percent"
      ? Number((subtotalUsd * Math.max(0, discountValue) / 100).toFixed(2))
      : Number(Math.max(0, discountValue).toFixed(2));
  const totalUsd = Number(Math.max(0, subtotalUsd - discountAmountUsd).toFixed(2));
  const discountWarning =
    discountAmountUsd > equipmentSubtotalUsd
      ? "Discount exceeds equipment rental subtotal."
      : undefined;

  return {
    normalized,
    equipmentSubtotalUsd: Number(equipmentSubtotalUsd.toFixed(2)),
    externalRentalsSubtotalUsd: Number(externalRentalsSubtotalUsd.toFixed(2)),
    artistsSubtotalUsd: Number(artistsSubtotalUsd.toFixed(2)),
    crewSubtotalUsd: Number(crewSubtotalUsd.toFixed(2)),
    feesSubtotalUsd: Number(feesSubtotalUsd.toFixed(2)),
    subtotalUsd,
    discountAmountUsd,
    totalUsd,
    discountWarning,
  };
}

/**
 * What the client agreed to on a quote: its lines and amounts, pricing and
 * discount, and terms. Manager, contact, due date and notes aren't part of it,
 * so they save freely on an approved quote.
 */
function approvalContentSignature(
  rows: Array<
    Pick<
      Doc<"invoiceLineItems">,
      | "section"
      | "label"
      | "provider"
      | "notes"
      | "quantity"
      | "rateUsd"
      | "amountUsd"
      | "equipmentQuantityBasis"
      | "memberCount"
      | "performanceHours"
    >
  >,
  invoice: Pick<
    Doc<"invoices">,
    "equipmentPricingMode" | "crewRateMode" | "discountType" | "discountValue" | "additionalTermsMarkdown"
  > & { termsIds: string[] },
) {
  // Order-independent: moving a line isn't a change the client needs to approve.
  const lines = rows
    .map((row) =>
      [
        row.section,
        row.label.trim(),
        row.provider?.trim() ?? "",
        row.notes?.trim() ?? "",
        row.quantity,
        Number(row.rateUsd.toFixed(2)),
        Number(row.amountUsd.toFixed(2)),
        row.equipmentQuantityBasis ?? "",
        row.memberCount ?? "",
        row.performanceHours ?? "",
      ].join("|"),
    )
    .sort();
  return JSON.stringify({
    lines,
    equipmentPricingMode: invoice.equipmentPricingMode,
    crewRateMode: invoice.crewRateMode,
    discountType: invoice.discountType,
    discountValue: Number(Math.max(0, invoice.discountValue).toFixed(2)),
    termsIds: [...invoice.termsIds].sort(),
    additionalTermsMarkdown: invoice.additionalTermsMarkdown?.trim() ?? "",
  });
}

const approvedChangeValue = v.object({
  decision: v.union(
    v.literal("request_reapproval"),
    v.literal("keep_approval"),
    /**
     * Keep the new lines and set one amount discount so the total stays what
     * the client approved: raised when the total went up, lowered (never past
     * the existing discount, never below zero) when it went down. See
     * `matchDiscountToApproval`.
     */
    v.literal("match_approval"),
  ),
  /** Why it changed. Required to keep an approval; shown to the client either way. */
  note: v.optional(v.string()),
});

/** Refuse a change to an approved quote made outside the editor's decision flow. */
function assertApprovedQuoteUnchanged(
  invoice: Doc<"invoices">,
  before: Parameters<typeof approvalContentSignature>[0],
  after: Parameters<typeof approvalContentSignature>[0],
) {
  if ((invoice.clientApprovalStatus ?? "pending") !== "approved") return;
  const terms = { ...invoice, termsIds: resolveInvoiceTermsIds(invoice) };
  if (approvalContentSignature(before, terms) === approvalContentSignature(after, terms)) return;
  appError(
    "QUOTE_APPROVED_EDIT_IN_EDITOR",
    "This quote is approved, and this would change it. Make the change in the quote editor, where you can send it to the client for re-approval.",
  );
}

/** Back to awaiting approval: clears the client's decision, keeps the record of what they approved. */
async function resetInvoiceApproval(ctx: MutationCtx, invoice: Doc<"invoices">, at: number) {
  const fromStatus = invoice.clientApprovalStatus ?? "pending";
  await ctx.db.patch(invoice._id, {
    clientApprovalStatus: "pending",
    approvedAt: undefined,
    changesRequestedAt: undefined,
    clientApprovalNote: undefined,
    clientApprovalSignedName: undefined,
    paymentFinanceContactEmail: undefined,
    clientIsPaymentSubmitter: undefined,
    paymentSubmitterName: undefined,
    paymentSubmitterEmail: undefined,
    payingPartyNotifiedEmail: undefined,
    payingPartyNotifiedAt: undefined,
    termsVersionAccepted: undefined,
    termsAcceptedAt: undefined,
    // Re-approval makes it an estimate again.
    billingFinalizedAt: undefined,
    billingFinalizedByName: undefined,
    updatedAt: at,
  });
  if (fromStatus !== "pending") {
    await recordInvoiceStatusTransition(ctx, invoice._id, fromStatus, "pending", { at });
  }
  await syncLinkedEventStatusFromInvoice(ctx, invoice._id, "pending");
  const updated = await ctx.db.get(invoice._id);
  if (updated?.sourceEventRequestId) {
    await syncBookingRequestStatusFromInvoice(ctx, updated, { at });
  }
}

function lineDocToInput(line: Doc<"invoiceLineItems">): LineInput {
  return {
    section: line.section,
    order: line.order,
    provider: line.provider,
    label: line.label,
    notes: line.notes,
    quantity: line.quantity,
    rateUsd: line.rateUsd,
    packageId: line.packageId,
    typeId: line.typeId,
    feeDefinitionId: line.feeDefinitionId,
    equipmentQuantityBasis: line.equipmentQuantityBasis,
    excludedTypeIds: line.excludedTypeIds,
    packageExclusionDiscountUsd: line.packageExclusionDiscountUsd,
    organizationId: line.organizationId,
    eventId: line.eventId,
    needId: line.needId,
    memberCount: line.memberCount,
    performanceHours: line.performanceHours,
    crewSource: line.crewSource,
  };
}


/** Positions on a day that no artist line stands for yet, for unlinked lines to adopt. */
async function listAdoptablePositions(
  ctx: MutationCtx,
  eventId: Id<"events">,
  invoiceId: Id<"invoices">,
  claimed: ReadonlySet<Id<"eventArtistNeeds">>,
): Promise<AdoptablePosition[]> {
  const slots = await ctx.db
    .query("eventArtistNeeds")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .take(100);
  const out: AdoptablePosition[] = [];
  for (const slot of slots) {
    if (claimed.has(slot._id)) continue;
    // Another invoice on this day (an extra invoice) may already bill it.
    const heldElsewhere = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_needId", (q) => q.eq("needId", slot._id))
      .take(10);
    if (heldElsewhere.some((line) => line.invoiceId !== invoiceId)) continue;
    const seated = await ctx.db
      .query("eventBandParticipations")
      .withIndex("by_needId", (q) => q.eq("needId", slot._id))
      .first();
    out.push({
      needId: slot._id,
      label: slot.label,
      seatedOrganizationId: seated?.organizationId,
      externalArtistName: slot.externalArtistName,
      sortOrder: slot.sortOrder ?? slot.createdAt,
    });
  }
  return out;
}

/**
 * Keep `eventArtistNeeds` in step with the invoice's artist lines: a line tied
 * to a day stands for a position there, and an assigned line books it.
 *
 * A line without a position first adopts one the day already has (its act's,
 * one with its name, then the first empty one) and only opens a new position
 * when the bill has none to spare — so a quote fills the event's bill instead
 * of adding duplicates to it. A line whose position staff removed on the event
 * (`positionRemoved`) adopts only an exact match and never opens a new one.
 * Lines in `opensPosition` were added as new acts and always open their own.
 */
async function syncArtistSlotsForInvoice(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  now: number,
  opensPosition: ReadonlySet<Id<"invoiceLineItems">> = new Set(),
) {
  const lines = (
    await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
      .take(500)
  ).filter((line) => line.section === "artist" && line.eventId);

  const claimed = new Set<Id<"eventArtistNeeds">>();
  const slotIdByLine = new Map<Id<"invoiceLineItems">, Id<"eventArtistNeeds">>();
  for (const line of lines) {
    const linked = line.needId ? await ctx.db.get(line.needId) : null;
    // A position stands for one line. A duplicate id is treated as unlinked, so
    // the second line finds its own instead of shadowing the first.
    if (linked && linked.eventId === line.eventId && !claimed.has(linked._id)) {
      claimed.add(linked._id);
      slotIdByLine.set(line._id, linked._id);
    }
  }

  const unlinked = lines.filter(
    (line) => !slotIdByLine.has(line._id) && !opensPosition.has(line._id),
  );
  const candidatesByEvent = new Map<Id<"events">, AdoptablePosition[]>();
  for (const line of unlinked) {
    if (!candidatesByEvent.has(line.eventId!)) {
      candidatesByEvent.set(
        line.eventId!,
        await listAdoptablePositions(ctx, line.eventId!, invoiceId, claimed),
      );
    }
  }
  // Exact matches across every line first, so a loose match can't take the
  // position another line names.
  for (const exact of [true, false]) {
    for (const line of unlinked) {
      if (slotIdByLine.has(line._id)) continue;
      if (!exact && line.positionRemoved) continue;
      const candidates = (candidatesByEvent.get(line.eventId!) ?? []).filter(
        (slot) => !claimed.has(slot.needId),
      );
      const pick = pickPositionForLine(line, candidates, exact);
      if (!pick) continue;
      claimed.add(pick.needId);
      slotIdByLine.set(line._id, pick.needId);
    }
  }

  for (const line of lines) {
    let slotId = slotIdByLine.get(line._id);
    if (!slotId) {
      if (line.positionRemoved) continue;
      slotId = await ctx.db.insert("eventArtistNeeds", {
        eventId: line.eventId!,
        // The act on the line is booked here below; its name isn't the position's.
        label: line.organizationId?.trim() ? undefined : trimOptional(line.label),
        artistTypes: [],
        status: "open",
        createdAt: now,
        updatedAt: now,
      });
      claimed.add(slotId);
    }
    if (line.needId !== slotId || line.positionRemoved) {
      const next: Doc<"invoiceLineItems"> = { ...line, needId: slotId, updatedAt: now };
      delete next.positionRemoved;
      await ctx.db.replace(line._id, next);
      // The version a client was sent learns the position too, so a booking on it finds its line there.
      await recordPositionOnSentCopy(ctx, line, slotId);
    }
    const slot = await ctx.db.get(slotId);
    if (!slot) continue;
    // The quote prices the booking: the line's people × hours × rate is the
    // position's price, which the act's unpaid payout follows. A $0 line is a
    // placeholder and leaves the booking's price alone.
    if (line.amountUsd > 0) await setPositionPrice(ctx, slot._id, bookingPriceFromLine(line));
    // An outside act already fills this position; the line still bills for its
    // own act, and saving an invoice must never fail on that disagreement.
    if (slot.externalArtistName?.trim()) continue;

    // An act named on the line is booked on the bill too, so it reaches the
    // lineup, the band dashboard and media rather than only the invoice.
    const organizationId = line.organizationId?.trim();
    const seated = await ctx.db
      .query("eventBandParticipations")
      .withIndex("by_needId", (q) => q.eq("needId", slot._id))
      .first();
    if (!organizationId) {
      // Back to TBD: the act stays on the bill, but no longer holds the position.
      if (seated) {
        await unclaimSlot(ctx, seated._id);
        // Every act fills a position: the act gets its own, and the reopened
        // one shows its own run-of-show times again.
        await ensureActPosition(ctx, seated._id);
        await syncNeedBlocks(ctx, slot._id);
      }
      continue;
    }
    if (seated?.organizationId === organizationId) {
      // Priced after the act was booked: the payout can start from this price.
      await scheduleSeedPayoutFromBooking(ctx, slot._id);
      continue;
    }
    const current = await ctx.db
      .query("eventBandParticipations")
      .withIndex("by_eventId_and_organizationId", (q) =>
        q.eq("eventId", line.eventId!).eq("organizationId", organizationId),
      )
      .unique();
    await upsertEventBandParticipation(ctx, {
      eventId: line.eventId!,
      organizationId,
      role: current?.role ?? "headliner",
      needId: slot._id,
    });
  }
}

async function resolveBillableCountAtSave(ctx: MutationCtx, invoiceId: Id<"invoices">) {
  const series = await findSeriesByInvoiceId(ctx, invoiceId);
  if (!series) return undefined;
  const count = await resolveBillableOccurrenceCount(ctx, invoiceId);
  return count > 0 ? count : undefined;
}

async function replaceLineItems(
  ctx: MutationCtx,
  invoiceId: Id<"invoices">,
  rows: Array<
    LineInput & {
      rateUsd: number;
      amountUsd: number;
      packageOriginalRateUsd?: number;
      packageExclusionDiscountUsd?: number;
    }
  >,
) {
  const artistEventIds = [
    ...new Set(
      rows
        .filter((row) => row.section === "artist" && row.eventId)
        .map((row) => row.eventId!),
    ),
  ];
  if (artistEventIds.length) {
    const linkedEventIds = new Set(
      (await listEventsByInvoiceId(ctx, invoiceId)).map((event) => event._id),
    );
    const orphan = artistEventIds.find((eventId) => !linkedEventIds.has(eventId));
    if (orphan) {
      appError(
        "LINE_ARTIST_EVENT_NOT_ON_INVOICE",
        "Artist line is linked to an event that is not on this invoice.",
      );
    }
  }
  const existing = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .take(500);
  const previousNeedIds = existing.flatMap((row) =>
    row.section === "artist" && row.needId ? [row.needId] : [],
  );
  // The editor hydrates once, so it posts the same lines without `needId` on
  // every later save. Reuse the position a line already had (same event and
  // order) instead of minting a new one and stranding the old.
  const previousLineByKey = new Map<
    string,
    {
      needId?: Id<"eventArtistNeeds">;
      positionRemoved?: boolean;
      label: string;
      organizationId?: string;
    }
  >();
  for (const row of existing) {
    if (row.section === "artist" && row.eventId && (row.needId || row.positionRemoved)) {
      previousLineByKey.set(`${row.eventId}:${row.order}`, {
        needId: row.needId,
        positionRemoved: row.positionRemoved,
        label: row.label,
        organizationId: row.organizationId,
      });
    }
  }
  for (const row of existing) {
    await ctx.db.delete(row._id);
  }
  const now = Date.now();
  const opensPosition = new Set<Id<"invoiceLineItems">>();
  for (const row of rows.sort((a, b) => a.order - b.order)) {
    // Only reuse the previous position when this slot is the same act, so a row
    // shifting into another's order cannot adopt its position and inquiries.
    const previous =
      row.section === "artist" && row.eventId
        ? previousLineByKey.get(`${row.eventId}:${row.order}`)
        : undefined;
    const sameLine =
      previous &&
      previous.label === row.label.trim() &&
      previous.organizationId === trimOptional(row.organizationId);
    // An editor opened before staff removed this line's position still posts
    // its id; the removal stands rather than the save opening it again.
    const postedNeedGone =
      row.section === "artist" && row.needId ? !(await ctx.db.get(row.needId)) : false;
    const needId =
      row.section === "artist" && row.eventId && !postedNeedGone
        ? (row.needId ?? (sameLine ? previous.needId : undefined))
        : undefined;
    const positionRemoved =
      row.section === "artist" && row.eventId && !needId
        ? postedNeedGone || (sameLine && previous.positionRemoved) || undefined
        : undefined;
    const lineId = await ctx.db.insert("invoiceLineItems", {
      invoiceId,
      section: row.section,
      order: row.order,
      provider: trimOptional(row.provider),
      label: row.label.trim(),
      notes: trimOptional(row.notes),
      quantity: row.quantity,
      rateUsd: row.rateUsd,
      amountUsd: row.amountUsd,
      packageId: row.packageId,
      typeId: row.typeId,
      excludedTypeIds: row.excludedTypeIds?.length ? row.excludedTypeIds : undefined,
      packageOriginalRateUsd: row.packageOriginalRateUsd,
      packageExclusionDiscountUsd: row.packageExclusionDiscountUsd,
      feeDefinitionId: row.feeDefinitionId,
      equipmentQuantityBasis: row.equipmentQuantityBasis,
      organizationId: trimOptional(row.organizationId),
      eventId: row.section === "artist" ? row.eventId : undefined,
      // A position only means something next to an event; an unscoped artist row
      // must not keep one alive.
      needId,
      positionRemoved,
      // Artist and crew lines keep their people × hours split; `quantity` is still
      // the billed person-hours.
      memberCount:
        (row.section === "artist" || row.section === "crew") &&
        row.memberCount !== undefined &&
        row.memberCount > 0
          ? row.memberCount
          : undefined,
      performanceHours:
        (row.section === "artist" || row.section === "crew") &&
        row.performanceHours !== undefined &&
        row.performanceHours > 0
          ? row.performanceHours
          : undefined,
      crewSource: row.section === "crew" ? row.crewSource : undefined,
      createdAt: now,
      updatedAt: now,
    });
    if (row.section === "artist" && row.opensPosition && !needId) opensPosition.add(lineId);
  }

  await syncArtistSlotsForInvoice(ctx, invoiceId, now, opensPosition);

  // A line the editor dropped leaves its position on the bill: the quote only
  // stops pricing it (staff remove positions from the event explicitly). A line
  // moved to another day takes the position it opened with it, unless that
  // position carries inquiries of its own or the act is still billed on that
  // day by a surviving line.
  const movedNeedIds = new Set(
    rows.flatMap((row) => (row.section === "artist" && row.needId ? [row.needId] : [])),
  );
  const surviving = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoiceId))
    .take(500);
  const kept = new Set(surviving.flatMap((row) => (row.needId ? [row.needId] : [])));
  const stillBilledOn = new Set(
    surviving.flatMap((row) =>
      row.section === "artist" && row.eventId && row.organizationId
        ? [`${row.eventId}:${row.organizationId}`]
        : [],
    ),
  );
  // The act each departing line claimed its position with, so we can tell the
  // claim this invoice made from a booking somebody else made.
  const departedOrgByNeed = new Map<Id<"eventArtistNeeds">, string>();
  for (const row of existing) {
    if (row.section === "artist" && row.needId && row.organizationId) {
      departedOrgByNeed.set(row.needId, row.organizationId);
    }
  }
  for (const needId of previousNeedIds) {
    if (kept.has(needId) || !movedNeedIds.has(needId)) continue;
    const slot = await ctx.db.get(needId);
    if (!slot) continue;
    // Filled by an outside act — the line is gone, the booking is not.
    if (slot.externalArtistName?.trim()) continue;
    const filled = await ctx.db
      .query("eventBandParticipations")
      .withIndex("by_needId", (q) => q.eq("needId", needId))
      .first();
    if (filled) {
      const departedOrg = departedOrgByNeed.get(needId);
      // A booking for another act is not ours to remove, and an act another
      // surviving line still bills on this day keeps its seat.
      if (
        !departedOrg ||
        filled.organizationId !== departedOrg ||
        stillBilledOn.has(`${slot.eventId}:${departedOrg}`)
      ) {
        continue;
      }
      await returnActTimesToPosition(ctx, filled);
      await ctx.db.delete(filled._id);
      await scheduleBandTimeEmails(ctx, filled, null);
      await deleteActBlocks(ctx, { participationId: filled._id });
    }
    const inquiries = await ctx.db
      .query("eventArtistInquiries")
      .withIndex("by_needId", (q) => q.eq("needId", needId))
      .take(1);
    if (inquiries.length > 0) {
      // The position stays (its inquiries are kept) and is open again.
      await syncNeedBlocks(ctx, needId);
      continue;
    }
    await ctx.db.delete(needId);
    await deleteActBlocks(ctx, { needId });
    await syncEventBandsCost(ctx, slot.eventId);
  }
}

/**
 * Every quote line ever linked to one position. Real positions have a handful,
 * but a lock check that misses one could silently change an approved quote,
 * so a read that hits the bound refuses rather than guessing.
 */
const MAX_LINES_PER_POSITION = 200;

async function readPositionLines(ctx: QueryCtx | MutationCtx, needId: Id<"eventArtistNeeds">) {
  const lines = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_needId", (q) => q.eq("needId", needId))
    .take(MAX_LINES_PER_POSITION + 1);
  if (lines.length > MAX_LINES_PER_POSITION) {
    appError(
      "POSITION_TOO_MANY_QUOTE_LINES",
      "This position has too many quote lines to check safely. Change its price from the quote instead.",
    );
  }
  return lines;
}

/** The quotes (not void) whose artist line bills a position, and whether each still takes edits. */
export async function quoteLinesForPosition(
  ctx: QueryCtx | MutationCtx,
  needId: Id<"eventArtistNeeds">,
) {
  const lines = await readPositionLines(ctx, needId);
  const out: Array<{
    invoiceId: Id<"invoices">;
    invoiceNumber: string;
    /** "final": reopen billing first; "approved": change it from the quote editor. */
    locked: "final" | "approved" | null;
  }> = [];
  for (const line of lines) {
    if (line.section !== "artist") continue;
    const invoice = await ctx.db.get(line.invoiceId);
    if (!invoice || invoice.status === "void") continue;
    out.push({
      invoiceId: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      locked: invoice.billingFinalizedAt
        ? "final"
        : (invoice.clientApprovalStatus ?? "pending") === "approved"
          ? "approved"
          : null,
    });
  }
  return out;
}

/**
 * A price set on the Lineup rebills the quote line that stands for the
 * position, so billed stays equal to paid. A quote the client approved, or
 * the final invoice, never changes silently: that edit is refused and staff
 * make it from the quote editor (approval decision) or reopen billing.
 */
export async function applyBookingPriceToQuoteLines(
  ctx: MutationCtx,
  needId: Id<"eventArtistNeeds">,
  price: BookingPrice,
) {
  const lines = await readPositionLines(ctx, needId);
  const touched = new Set<Id<"invoices">>();
  const now = Date.now();
  for (const line of lines) {
    if (line.section !== "artist" || artistLineBillsPrice(line, price)) continue;
    const invoice = await ctx.db.get(line.invoiceId);
    if (!invoice || invoice.status === "void") continue;
    if (invoice.billingFinalizedAt) {
      appError(
        "INVOICE_FINAL_REOPEN_TO_CHANGE",
        `${invoice.invoiceNumber} is the final invoice and bills this act. Reopen billing on it to change the price.`,
      );
    }
    if ((invoice.clientApprovalStatus ?? "pending") === "approved") {
      appError(
        "QUOTE_APPROVED_EDIT_IN_EDITOR",
        `The client approved ${invoice.invoiceNumber}, which bills this act. Change the price in the quote editor, where you can send it back for approval.`,
      );
    }
    // `replace`, since a fixed price clears the people × hours split.
    const next: Doc<"invoiceLineItems"> = { ...line, updatedAt: now };
    delete next.memberCount;
    delete next.performanceHours;
    await ctx.db.replace(line._id, { ...next, ...withoutUndefined(artistLineFieldsFromPrice(price)) });
    touched.add(invoice._id);
  }
  for (const invoiceId of touched) {
    const invoice = await ctx.db.get(invoiceId);
    if (invoice) await patchTotalsFromStoredLines(ctx, invoice);
  }
}

function withoutUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;
}

/** Re-total an invoice from the lines it has stored. */
async function patchTotalsFromStoredLines(ctx: MutationCtx, invoice: Doc<"invoices">) {
  const lineItems = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId", (q) => q.eq("invoiceId", invoice._id))
    .take(500);
  const totals = await computeTotals(
    ctx,
    lineItems.map(lineDocToInput),
    invoice.equipmentPricingMode,
    invoice.crewRateMode,
    invoice.discountType,
    invoice.discountValue,
    invoice._id,
  );
  await ctx.db.patch(invoice._id, {
    discountAmountUsd: totals.discountAmountUsd,
    discountWarning: totals.discountWarning,
    equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
    externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
    artistsSubtotalUsd: totals.artistsSubtotalUsd,
    crewSubtotalUsd: totals.crewSubtotalUsd,
    feesSubtotalUsd: totals.feesSubtotalUsd,
    subtotalUsd: totals.subtotalUsd,
    totalUsd: totals.totalUsd,
    updatedAt: Date.now(),
  });
}

/**
 * Assignable staff for every people picker. Pay rates come only for admins and
 * Operations, who bill crew from them in the invoice editor.
 */
export const listManagers = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireAuth(ctx);
    const orgContext = await requireArborInternalContext(ctx);
    const orgUserIds = await loadActiveOrgMemberUserIds(ctx, orgContext.organizationId);
    const userByKey = await findAuthUsersByIds(ctx, [...orgUserIds]);
    // Arbor staff quoting events need per-person Normal/Lead/Custom rates so
    // assigned leads bill at lead rate on the invoice (not only global Normal).
    const settings = await loadInvoiceCrewRateSettings(ctx);
    const rateRows = (await hasOperationsAccess(ctx, user))
      ? await loadCompensationRatesByUserIds(ctx, orgUserIds)
      : [];
    const rateByUserId = new Map(
      rateRows.map((rate) => [
        rate.userId,
        {
          rateMode: normalizeCompensationRateMode(rate.rateMode),
          hourlyRateUsd: resolveUserCompensationHourlyRateUsd(rate, settings),
        },
      ]),
    );
    const profileByUserId = await loadAdminProfilesByUserIds(ctx, [...orgUserIds]);
    const imageByUserId = await buildUserProfileImageByUserId(
      ctx,
      [...orgUserIds],
      userByKey,
      profileByUserId,
    );
    return [...orgUserIds]
      .map((userId) => {
        const user = userByKey.get(userId);
        if (!user) return null;
        const profile = profileByUserId.get(userId);
        // Alumni keep no dashboard access and are not selectable for events;
        // inactive crew stay assignable and are flagged in the picker.
        if (isAlumniStatus(resolveUserStatus(profile))) {
          return null;
        }
        if (profile && !resolveParticipationFlags(profile).assignableAsCrew) {
          return null;
        }
        const compensation = rateByUserId.get(userId);
        const avatarUrl = imageByUserId.get(userId);
        return {
          id: userId,
          name: user.name ?? user.email ?? "Unknown user",
          email: user.email,
          role: user.role ?? undefined,
          status: resolveUserStatus(profile),
          image: user.image ?? undefined,
          avatarUrl,
          hourlyRateUsd: compensation?.hourlyRateUsd,
          rateMode: compensation?.rateMode,
          pronouns: profile?.pronouns ?? undefined,
          gradYear: profile?.gradYear ?? undefined,
          cartEligible: profile?.cartEligible === true,
        };
      })
      .filter((user): user is NonNullable<typeof user> => user !== null)
      .sort((a, b) => a.name.localeCompare(b.name));
  },
});

const INVOICE_LIST_LIMIT = 200;

const invoiceListStatusValue = v.union(
  v.literal("draft"),
  v.literal("finalized"),
  v.literal("void"),
);

/**
 * Newest `INVOICE_LIST_LIMIT` invoices. Both branches read a createdAt-ordered
 * index descending so the take is a recency cap, not an arbitrary slice — a
 * `.take()` that needs a JS re-sort afterwards already picked the wrong rows.
 */
async function recentInvoices(
  ctx: QueryCtx,
  status: "draft" | "finalized" | "void" | undefined,
  excludeClosed = false,
) {
  if (status) {
    return await ctx.db
      .query("invoices")
      .withIndex("by_status_and_createdAt", (q) => q.eq("status", status))
      .order("desc")
      .take(INVOICE_LIST_LIMIT);
  }
  if (excludeClosed) {
    // Active view: everything except void, and except paid (payment received).
    // Merge the two live statuses recency-first, then drop paid so the cap is
    // spent on rows the default view actually shows.
    const draft = await ctx.db
      .query("invoices")
      .withIndex("by_status_and_createdAt", (q) => q.eq("status", "draft"))
      .order("desc")
      .take(INVOICE_LIST_LIMIT);
    const finalized = await ctx.db
      .query("invoices")
      .withIndex("by_status_and_createdAt", (q) => q.eq("status", "finalized"))
      .order("desc")
      .take(INVOICE_LIST_LIMIT);
    return [...draft, ...finalized]
      .sort((a, b) => b.createdAt - a.createdAt)
      .filter((invoice) => !invoice.paymentReceivedAt)
      .slice(0, INVOICE_LIST_LIMIT);
  }
  return await ctx.db
    .query("invoices")
    .withIndex("by_createdAt")
    .order("desc")
    .take(INVOICE_LIST_LIMIT);
}

/**
 * Invoice list rows. Returns an explicit slim projection rather than spreading
 * the whole doc — the list table renders seven columns, not sixty fields.
 * Joins for the page are batched in `loadInvoiceListJoins`; the label and
 * payment-status math lives in `lib/invoiceListRows.ts`.
 */
export const listEnriched = query({
  args: {
    status: v.optional(invoiceListStatusValue),
    // Active view (default): drop void and paid before the recency cap applies.
    excludeClosed: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const rows = await recentInvoices(ctx, args.status, args.excludeClosed);
    const joins = await loadInvoiceListJoins(ctx, rows);
    const portals = await Promise.all(rows.map((invoice) => clientPortalPathForInvoice(ctx, invoice)));
    const nowMs = Date.now();
    return rows.map((invoice, index) => {
      const join = joins.get(invoice._id)!;
      const labels = computeInvoiceListLabels({
        series: join.series,
        inferredSeries: join.inferredSeries,
        linkedEvents: join.linkedEvents,
      });
      const { paymentStatus, daysPastDue } = computeInvoiceListPaymentStatus({
        invoice,
        primaryEvent: labels.primaryEvent,
        hasActiveSubmission: Boolean(join.activePaymentProof),
        nowMs,
      });
      return {
        _id: invoice._id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        clientApprovalStatus: invoice.clientApprovalStatus,
        paymentReceivedAt: invoice.paymentReceivedAt,
        billingFinalizedAt: invoice.billingFinalizedAt,
        // The previous frontend bundle has no group for "past_due" and would hide those invoices, so it
        // keeps seeing "overdue" as before; the current page reads `paymentStage`. Remove with `daysOverdue`.
        paymentStatus: paymentStatus === "past_due" ? ("overdue" as const) : paymentStatus,
        paymentStage: paymentStatus,
        daysPastDue,
        // The previous frontend bundle reads this name; remove with `paymentProof.listBoard`.
        daysOverdue: daysPastDue,
        managerName: invoice.managerName,
        issueDate: invoice.issueDate,
        totalUsd: invoice.totalUsd,
        netProfitUsd:
          labels.eventCostsUsd == null || labels.eventPassThroughCostsUsd == null
            ? null
            : netProfitFromInvoiceUsd(
                invoice.totalUsd,
                invoicePassThroughUsd(
                  invoice.artistsSubtotalUsd,
                  invoice.externalRentalsSubtotalUsd,
                ),
                labels.eventCostsUsd,
                labels.eventPassThroughCostsUsd,
              ),
        publicApprovalToken: invoice.publicApprovalToken,
        clientPortal: portals[index],
        clientGroupName: invoice.clientGroupName,
        clientContactName: invoice.clientContactName,
        createdAt: invoice.createdAt,
        clientReviewReadyAt: invoice.clientReviewReadyAt,
        /** When the client got the quote, or null while it's unsent (`quoteSentAt`). */
        sentAt: quoteSentAt(invoice),
        changesRequestedAt: invoice.changesRequestedAt,
        seriesTitle: labels.seriesTitle,
        linkedEventTitle: labels.linkedEventTitle,
        primaryEventEndAt: labels.primaryEvent?.endAt,
      };
    });
  },
});

export const list = query({
  args: { status: v.optional(invoiceListStatusValue) },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await recentInvoices(ctx, args.status);
  },
});

export const get = query({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    const user = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    // Null, not an error: the event page of a crew member's open tab asks for this.
    if (!invoice || !(await canSeeInvoiceForUser(ctx, user, args.id))) return null;
    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.id))
      .take(500);
    const series = await resolveSeriesMetadataForInvoice(ctx, args.id);
    const additionallyLinkedEvents = (await listAdditionallyLinkedEvents(ctx, args.id)).map(
      (event) => ({
        _id: event._id,
        title: event.title,
        startAt: event.startAt,
        endAt: event.endAt,
      }),
    );
    const sentAt = quoteSentAt(invoice);
    const { sentNumber, updatePending } =
      sentAt === null
        ? { sentNumber: null, updatePending: false }
        : await loadClientQuoteCopy(ctx, invoice);
    const unsentIfReset =
      sentAt !== null && invoice.clientApprovalStatus === "approved"
        ? (await loadClientQuoteCopy(ctx, invoice, { evenIfApproved: true })).updatePending
        : false;
    const clientPortal = await clientPortalPathForInvoice(ctx, invoice);
    return {
      invoice,
      lineItems,
      series,
      additionallyLinkedEvents,
      clientPortal,
      /**
       * Where the quote is with the client: when they got it (null while
       * unsent), the version they see, and whether saved changes still wait
       * for a send. `unsentIfReset` is the same question for an approved
       * quote once its approval is reset to pending.
       */
      send: { sentAt, sentNumber, hasUnsentChanges: updatePending, unsentIfReset },
    };
  },
});

/** The quote's versions, newest first: approvals and every change after one. */
export const listRevisions = query({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await listInvoiceRevisions(ctx, args.id);
  },
});

/**
 * Price an unsaved draft exactly as a save would, next to what the client
 * approved, so the editor can show the change before anyone commits to it.
 * `approved` is null when the quote isn't approved. For quotes approved
 * before revisions existed, it's the quote as currently saved.
 */
export const previewApprovedChange = query({
  args: {
    id: v.id("invoices"),
    equipmentPricingMode: equipmentPricingModeValue,
    crewRateMode: crewRateModeValue,
    discountType: discountTypeValue,
    discountValue: v.number(),
    lineItems: v.array(lineItemInput),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice || (invoice.clientApprovalStatus ?? "pending") !== "approved") {
      return { approved: null, proposed: null, discountMatch: null };
    }
    const approvedRevision = invoice.approvedRevisionId ? await ctx.db.get(invoice.approvedRevisionId) : null;
    const approvedSnapshot = approvedRevision ?? (await snapshotInvoice(ctx, invoice));
    const totals = await computeTotals(
      ctx,
      args.lineItems as LineInput[],
      args.equipmentPricingMode,
      args.crewRateMode,
      args.discountType,
      args.discountValue,
      args.id,
    );
    const billableOccurrenceCount = await resolveBillableOccurrenceCount(ctx, args.id);
    const proposed = snapshotFromRows(totals.normalized, billableOccurrenceCount, {
      discountType: args.discountType,
      discountValue: args.discountValue,
    });
    return {
      /** The discount that keeps the approved total, as `updateDraft` would set it for `match_approval`. */
      discountMatch: matchDiscountToApproval({
        subtotalUsd: totals.subtotalUsd,
        discountAmountUsd: totals.discountAmountUsd,
        approvedTotalUsd: approvedSnapshot.totalUsd,
      }),
      approved: {
        number: approvedRevision?.number ?? null,
        totalUsd: approvedSnapshot.totalUsd,
        lines: approvedSnapshot.lines,
        approvedAt: invoice.approvedAt ?? approvedRevision?.createdAt ?? null,
        approvedBy: invoice.clientApprovalSignedName ?? approvedRevision?.actorName ?? null,
        recordedLate: approvedRevision ? Boolean(approvedRevision.recordedLate) : true,
      },
      proposed,
    };
  },
});

/**
 * How artist lines scope to days on this invoice: the fallback day for unscoped
 * lines (the first linked event) and whether one recurring series owns every day.
 */
export const getArtistLineDayScope = query({
  args: { invoiceId: v.id("invoices") },
  returns: v.object({
    firstEventId: v.union(v.id("events"), v.null()),
    unscopedAppliesToEveryDay: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const events = await listEventsByInvoiceId(ctx, args.invoiceId);
    const scope = await resolveArtistLineDayScope(ctx, events);
    return {
      firstEventId: scope.firstEventId ?? null,
      unscopedAppliesToEveryDay: scope.unscopedAppliesToEveryDay,
    };
  },
});

export const getDocumentData = query({
  args: {
    id: v.id("invoices"),
    siteOrigin: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) return null;
    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.id))
      .take(500);
    // The PDF only links to the quote page once that page opens for the client.
    const digitalQuoteUrl =
      invoice.publicApprovalToken && args.siteOrigin && isQuoteSent(invoice)
        ? `${args.siteOrigin}/event/${invoice.publicApprovalToken}`
        : undefined;
    return await buildInvoiceDocumentData(ctx, invoice, lineItems, digitalQuoteUrl);
  },
});

export const getPublicQuoteByToken = query({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice) return null;
    if (invoice.sourceEventRequestId) return null;
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) return null;
    if (invoice.status === "void") return null;
    if (!isQuoteSent(invoice)) return null;

    return await loadPublicQuoteView(ctx, invoice);
  },
});

/**
 * Why a quote link shows nothing: the quote was cancelled. Only a standalone
 * quote's own live link answers, and only with who to contact.
 */
export const getVoidedQuoteNoticeByToken = query({
  args: { token: v.string() },
  returns: v.union(
    v.object({
      invoiceNumber: v.string(),
      manager: v.object({ name: v.string(), email: v.optional(v.string()) }),
    }),
    v.null(),
  ),
  handler: async (ctx, args) => {
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice || invoice.status !== "void" || invoice.sourceEventRequestId) return null;
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) return null;
    return {
      invoiceNumber: invoice.invoiceNumber,
      manager: {
        name: invoice.managerName,
        ...(invoice.managerEmail ? { email: invoice.managerEmail } : {}),
      },
    };
  },
});

export const recordPublicQuoteView = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `quoteView:${args.token}`, { limit: 120, windowMs: HOUR_MS });
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice || invoice.status === "void" || !isQuoteSent(invoice)) return null;
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
      return null;
    }
    await incrementPublicQuoteView(ctx, invoice);
    return null;
  },
});

/**
 * Who may save a quote from the editor. It prices crew from the pay rates
 * `listManagers` sends, and falls back to the default rate without them, so a
 * save from anyone who doesn't get them would carry the wrong total.
 */
async function requireInvoiceEditor(ctx: MutationCtx, viewer: AuthUser) {
  if (!(await hasOperationsAccess(ctx, viewer))) {
    appError("INVOICE_EDIT_FORBIDDEN", "Only Operations and admins can edit invoices.");
  }
}

export const createDraft = mutation({
  args: {
    issueDate: v.string(),
    dueDate: v.optional(v.string()),
    managerUserId: v.string(),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),
    groupId: v.optional(v.id("invoiceGroups")),
    contactId: v.optional(v.id("invoiceContacts")),
    clientGroupName: v.optional(v.string()),
    clientGroupType: v.optional(groupTypeValue),
    clientContactName: v.optional(v.string()),
    clientEmail: v.optional(v.string()),
    clientPhone: v.optional(v.string()),
    clientAddressLine1: v.optional(v.string()),
    clientAddressLine2: v.optional(v.string()),
    clientCity: v.optional(v.string()),
    clientState: v.optional(v.string()),
    clientPostalCode: v.optional(v.string()),
    equipmentPricingMode: equipmentPricingModeValue,
    crewRateMode: crewRateModeValue,
    discountType: discountTypeValue,
    discountValue: v.number(),
    notes: v.optional(v.string()),
    termsIds: v.optional(v.array(v.id("invoiceTerms"))),
    additionalTermsMarkdown: v.optional(v.string()),
    lineItems: v.array(lineItemInput),
  },
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.createDraft", async () => {
    await requireInvoiceEditor(ctx, viewer);
    const publicApprovalToken = await generateUniquePublicApprovalToken(ctx);
    const normalizedTermsIds = normalizeTermsIds(args.termsIds);
    const totals = await computeTotals(
      ctx,
      args.lineItems as LineInput[],
      args.equipmentPricingMode,
      args.crewRateMode,
      args.discountType,
      args.discountValue,
    );
    const now = Date.now();
    const id = await ctx.db.insert("invoices", {
      invoiceNumber: await allocateInvoiceNumber(ctx),
      status: "draft",
      issueDate: args.issueDate,
      dueDate: trimOptional(args.dueDate),
      managerUserId: args.managerUserId,
      managerName: args.managerName.trim(),
      managerEmail: trimOptional(args.managerEmail),
      groupId: args.groupId,
      contactId: args.contactId,
      clientGroupName: trimOptional(args.clientGroupName),
      clientGroupType: args.clientGroupType,
      clientContactName: trimOptional(args.clientContactName),
      clientEmail: trimOptional(args.clientEmail),
      clientPhone: trimOptional(args.clientPhone),
      clientAddressLine1: trimOptional(args.clientAddressLine1),
      clientAddressLine2: trimOptional(args.clientAddressLine2),
      clientCity: trimOptional(args.clientCity),
      clientState: trimOptional(args.clientState),
      clientPostalCode: trimOptional(args.clientPostalCode),
      equipmentPricingMode: args.equipmentPricingMode,
      crewRateMode: args.crewRateMode,
      discountType: args.discountType,
      discountValue: Math.max(0, args.discountValue),
      discountAmountUsd: totals.discountAmountUsd,
      discountWarning: totals.discountWarning,
      equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: totals.artistsSubtotalUsd,
      crewSubtotalUsd: totals.crewSubtotalUsd,
      feesSubtotalUsd: totals.feesSubtotalUsd,
      subtotalUsd: totals.subtotalUsd,
      totalUsd: totals.totalUsd,
      notes: trimOptional(args.notes),
      termsIds: normalizedTermsIds,
      termsId: undefined,
      additionalTermsMarkdown: trimOptional(args.additionalTermsMarkdown),
      clientApprovalStatus: "pending",
      publicApprovalToken,
      publicApprovalTokenExpiresAt: publicApprovalTokenExpiry(now),
      approvedAt: undefined,
      changesRequestedAt: undefined,
      clientApprovalNote: undefined,
      termsVersionAccepted: undefined,
      termsAcceptedAt: undefined,
      createdAt: now,
      updatedAt: now,
    });
    await replaceLineItems(ctx, id, totals.normalized);
    if (args.groupId) await ctx.db.patch(args.groupId, { lastUsedAt: now, updatedAt: now });
    if (args.contactId) await ctx.db.patch(args.contactId, { lastUsedAt: now, updatedAt: now });
    return { id, warning: totals.discountWarning, publicApprovalToken };
    });
  },
});

export const updateDraft = mutation({
  args: {
    id: v.id("invoices"),
    issueDate: v.string(),
    dueDate: v.optional(v.string()),
    managerUserId: v.string(),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),
    groupId: v.optional(v.id("invoiceGroups")),
    contactId: v.optional(v.id("invoiceContacts")),
    clientGroupName: v.optional(v.string()),
    clientGroupType: v.optional(groupTypeValue),
    clientContactName: v.optional(v.string()),
    clientEmail: v.optional(v.string()),
    clientPhone: v.optional(v.string()),
    clientAddressLine1: v.optional(v.string()),
    clientAddressLine2: v.optional(v.string()),
    clientCity: v.optional(v.string()),
    clientState: v.optional(v.string()),
    clientPostalCode: v.optional(v.string()),
    equipmentPricingMode: equipmentPricingModeValue,
    crewRateMode: crewRateModeValue,
    discountType: discountTypeValue,
    discountValue: v.number(),
    notes: v.optional(v.string()),
    termsIds: v.optional(v.array(v.id("invoiceTerms"))),
    additionalTermsMarkdown: v.optional(v.string()),
    lineItems: v.array(lineItemInput),
    /**
     * Required when the save changes what an approved client agreed to (see
     * `approvalContentSignature`): send it back for approval, or keep the
     * approval with a reason. Without it, such a save is refused, so a quote
     * can never change under an approval by accident.
     */
    approvedChange: v.optional(approvedChangeValue),
  },
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.updateDraft", async () => {
    await requireInvoiceEditor(ctx, viewer);
    const existing = await ctx.db.get(args.id);
    if (!existing) appError("INVOICE_NOT_FOUND", "Invoice not found.");
    const publicApprovalToken = existing.sourceEventRequestId
      ? undefined
      : existing.publicApprovalToken || (await generateUniquePublicApprovalToken(ctx));
    // Only start a fresh expiry window when we mint a brand-new token; editing an
    // invoice that already has a live link must not silently extend it.
    const mintedNewToken = Boolean(publicApprovalToken) && !existing.publicApprovalToken;
    const normalizedTermsIds = normalizeTermsIds(args.termsIds);
    let totals = await computeTotals(
      ctx,
      args.lineItems as LineInput[],
      args.equipmentPricingMode,
      args.crewRateMode,
      args.discountType,
      args.discountValue,
      args.id,
    );
    let discountType = args.discountType;
    let discountValue = args.discountValue;
    let discountMatch: ApprovalDiscountMatch | null = null;
    const now = Date.now();

    const beforeRows = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.id))
      .take(500);
    const approvedContentChanged =
      (existing.clientApprovalStatus ?? "pending") === "approved" &&
      approvalContentSignature(beforeRows, {
        ...existing,
        termsIds: resolveInvoiceTermsIds(existing),
      }) !==
        approvalContentSignature(totals.normalized, {
          equipmentPricingMode: args.equipmentPricingMode,
          crewRateMode: args.crewRateMode,
          discountType: args.discountType,
          discountValue: args.discountValue,
          additionalTermsMarkdown: args.additionalTermsMarkdown,
          termsIds: normalizedTermsIds ?? [],
        });
    const approvedChange = approvedContentChanged ? args.approvedChange : undefined;
    if (approvedContentChanged && existing.billingFinalizedAt) {
      appError("INVOICE_FINAL_REOPEN_TO_CHANGE", "This is the final invoice. Reopen it to make changes.");
    }
    if (approvedContentChanged) {
      if (!approvedChange) {
        appError(
          "QUOTE_APPROVED_CHANGE_NEEDS_DECISION",
          "This quote is approved. Choose whether to send the changes to the client for re-approval or keep the approval.",
        );
      }
      if (approvedChange.decision === "keep_approval" && !approvedChange.note?.trim()) {
        appError("QUOTE_KEEP_APPROVAL_NOTE_REQUIRED", "Say why the client's approval still stands.");
      }
      // Pin what the client approved before this change replaces it.
      await ensureApprovedRevision(ctx, existing);
      if (approvedChange.decision === "match_approval") {
        const pinned = await ctx.db.get(args.id);
        const approvedTotalUsd = pinned?.approvedTotalUsd ?? existing.totalUsd;
        discountMatch = matchDiscountToApproval({
          subtotalUsd: totals.subtotalUsd,
          discountAmountUsd: totals.discountAmountUsd,
          approvedTotalUsd,
        });
        if (!discountMatch) {
          appError(
            "QUOTE_MATCH_APPROVAL_UNAVAILABLE",
            totals.totalUsd < approvedTotalUsd
              ? "The total went down and there's no discount to lower, so there's nothing to match."
              : "The total already matches the approval.",
          );
        }
        // One amount discount: raised to cover everything above the approved
        // total (it replaces any earlier discount, which it already includes),
        // or lowered, never past the existing discount, when the total fell.
        discountType = "amount";
        discountValue = discountMatch.toUsd;
        totals = await computeTotals(
          ctx,
          args.lineItems as LineInput[],
          args.equipmentPricingMode,
          args.crewRateMode,
          discountType,
          discountValue,
          args.id,
        );
      }
    }

    await ctx.db.patch(args.id, {
      issueDate: args.issueDate,
      dueDate: trimOptional(args.dueDate),
      managerUserId: args.managerUserId,
      managerName: args.managerName.trim(),
      managerEmail: trimOptional(args.managerEmail),
      groupId: args.groupId,
      contactId: args.contactId,
      clientGroupName: trimOptional(args.clientGroupName),
      clientGroupType: args.clientGroupType,
      clientContactName: trimOptional(args.clientContactName),
      clientEmail: trimOptional(args.clientEmail),
      clientPhone: trimOptional(args.clientPhone),
      clientAddressLine1: trimOptional(args.clientAddressLine1),
      clientAddressLine2: trimOptional(args.clientAddressLine2),
      clientCity: trimOptional(args.clientCity),
      clientState: trimOptional(args.clientState),
      clientPostalCode: trimOptional(args.clientPostalCode),
      equipmentPricingMode: args.equipmentPricingMode,
      crewRateMode: args.crewRateMode,
      discountType,
      discountValue: Math.max(0, discountValue),
      discountAmountUsd: totals.discountAmountUsd,
      discountWarning: totals.discountWarning,
      equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: totals.artistsSubtotalUsd,
      crewSubtotalUsd: totals.crewSubtotalUsd,
      feesSubtotalUsd: totals.feesSubtotalUsd,
      subtotalUsd: totals.subtotalUsd,
      totalUsd: totals.totalUsd,
      notes: trimOptional(args.notes),
      termsIds: normalizedTermsIds,
      termsId: undefined,
      additionalTermsMarkdown: trimOptional(args.additionalTermsMarkdown),
      publicApprovalToken,
      ...(mintedNewToken ? { publicApprovalTokenExpiresAt: publicApprovalTokenExpiry(now) } : {}),
      billableOccurrenceCountAtSave: await resolveBillableCountAtSave(ctx, args.id),
      updatedAt: now,
    });
    await replaceLineItems(ctx, args.id, totals.normalized);
    if (args.groupId) await ctx.db.patch(args.groupId, { lastUsedAt: now, updatedAt: now });
    if (args.contactId) await ctx.db.patch(args.contactId, { lastUsedAt: now, updatedAt: now });
    if (args.groupId !== existing.groupId) {
      await syncLinkedEventsPrimaryHostFromInvoice(ctx, args.id);
    }

    let revision: { number: number; kind: Doc<"invoiceRevisions">["kind"] } | null = null;
    if (approvedChange) {
      const saved = await ctx.db.get(args.id);
      if (!saved) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      const snapshot = await snapshotInvoice(ctx, saved);
      const kind =
        approvedChange.decision === "request_reapproval"
          ? "reapproval_requested"
          : approvedChange.decision === "match_approval"
            ? "matched_approval"
            : "change_kept_approval";
      const matchedNote =
        kind !== "matched_approval" || !discountMatch
          ? undefined
          : discountMatch.kind === "raise"
            ? `Discounted $${discountValue.toFixed(2)} to keep the approved total.`
            : discountMatch.reachesApproved
              ? `Lowered the discount from $${discountMatch.fromUsd.toFixed(2)} to $${discountValue.toFixed(2)} to keep the approved total.`
              : `Removed the $${discountMatch.fromUsd.toFixed(2)} discount; the total is still below the approved amount.`;
      const { number } = await recordInvoiceRevision(ctx, args.id, snapshot, {
        kind,
        at: now,
        note: [approvedChange.note?.trim(), matchedNote].filter(Boolean).join(" ") || undefined,
        actorName: viewer.name,
        actorUserId: viewer._id ?? viewer.id,
      });
      revision = { number, kind };
      if (kind === "reapproval_requested") {
        await resetInvoiceApproval(ctx, saved, now);
        await scheduleQuoteUpdatedEmail(ctx, {
          invoice: saved,
          previousTotalUsd: saved.approvedTotalUsd ?? existing.totalUsd,
          newTotalUsd: snapshot.totalUsd,
          changeNote: approvedChange.note?.trim() || undefined,
          revisionNumber: number,
        });
      }
    }
    return {
      id: args.id,
      warning: totals.discountWarning,
      revision,
      /** Set when the server rewrote the discount (match_approval); the editor adopts it. */
      appliedDiscount:
        revision?.kind === "matched_approval" && discountMatch
          ? {
              discountType: "amount" as const,
              discountValue,
              reachesApproved: discountMatch.reachesApproved,
            }
          : null,
    };
    });
  },
});

export const regeneratePublicApprovalToken = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.regeneratePublicApprovalToken", async () => {
      const existing = await ctx.db.get(args.id);
      if (!existing) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (existing.sourceEventRequestId) {
        appError(
          "QUOTE_USE_REQUEST_PORTAL",
          "Booking-request quotes are reviewed on the request portal, not via a standalone link.",
        );
      }
      const now = Date.now();
      const token = await generateUniquePublicApprovalToken(ctx);
      await ctx.db.patch(args.id, {
        publicApprovalToken: token,
        publicApprovalTokenExpiresAt: publicApprovalTokenExpiry(now),
        updatedAt: now,
      });
      return { token };
    });
  },
});

export const approveByToken = mutation({
  args: {
    token: v.string(),
    signedName: v.string(),
    clientIsPaymentSubmitter: v.boolean(),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
    /** The version and total the client's page showed (see `QuoteSeen`). */
    seenVersion: v.optional(v.union(v.number(), v.null())),
    seenTotalUsd: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `quoteToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    return await withReportableErrors("invoices.approveByToken", async () => {
      const invoice = await ctx.db
        .query("invoices")
        .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
        .unique();
      if (!invoice) appError("QUOTE_NOT_FOUND", "Quote not found.");
      if (invoice.sourceEventRequestId) {
        appError(
          "QUOTE_USE_BOOKING_LINK",
          "Please review this quote from your booking request link.",
        );
      }
      if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
        appError("QUOTE_NOT_FOUND", "Quote not found.");
      }
      if (!isQuoteSent(invoice)) appError("QUOTE_NOT_FOUND", "Quote not found.");
      await approveInvoiceQuote(ctx, invoice, args);
      return { ok: true };
    });
  },
});

export const requestChangesByToken = mutation({
  args: {
    token: v.string(),
    note: v.string(),
    seenVersion: v.optional(v.union(v.number(), v.null())),
    seenTotalUsd: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `quoteToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    return await withReportableErrors("invoices.requestChangesByToken", async () => {
      const invoice = await ctx.db
        .query("invoices")
        .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
        .unique();
      if (!invoice) appError("QUOTE_NOT_FOUND", "Quote not found.");
      if (invoice.sourceEventRequestId) {
        appError(
          "QUOTE_USE_BOOKING_LINK",
          "Please review this quote from your booking request link.",
        );
      }
      if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
        appError("QUOTE_NOT_FOUND", "Quote not found.");
      }
      if (!isQuoteSent(invoice)) appError("QUOTE_NOT_FOUND", "Quote not found.");
      await requestInvoiceQuoteChanges(ctx, invoice, args.note, {
        seenVersion: args.seenVersion,
        seenTotalUsd: args.seenTotalUsd,
      });
      return { ok: true };
    });
  },
});

export const updatePaymentContactsByToken = mutation({
  args: {
    token: v.string(),
    clientIsPaymentSubmitter: v.optional(v.boolean()),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `quoteToken:${args.token}`, { limit: 30, windowMs: HOUR_MS });
    // The public token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice) appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (invoice.sourceEventRequestId) {
      appError(
        "QUOTE_USE_BOOKING_LINK",
        "Please review this quote from your booking request link.",
      );
    }
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
      appError("QUOTE_NOT_FOUND", "Quote not found.");
    }
    return await withReportableErrors("invoices.updatePaymentContactsByToken", async () => {
      const { token: _token, ...contactArgs } = args;
      await updateInvoicePaymentContacts(ctx, invoice, contactArgs);
      return { ok: true as const };
    });
  },
});

/** Client-facing event contacts: view any time, add/delete once the quote is approved. */
export const addEventContactByToken = mutation({
  args: {
    token: v.string(),
    eventId: v.id("events"),
    name: v.string(),
    position: v.optional(v.string()),
    email: v.optional(v.string()),
    phone: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `publicEventContacts:${args.token}`, { limit: 60, windowMs: HOUR_MS });
    // The public token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice || invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (invoice.sourceEventRequestId) {
      appError(
        "QUOTE_USE_BOOKING_LINK",
        "Please review this quote from your booking request link.",
      );
    }
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
      appError("QUOTE_NOT_FOUND", "Quote not found.");
    }
    return await withReportableErrors("invoices.addEventContactByToken", async () => {
      await requirePublicEditableEvent(ctx, invoice, args.eventId);
      await addPublicEventContact(ctx, args.eventId, {
        name: args.name,
        position: args.position,
        email: args.email,
        phone: args.phone,
      });
      return { ok: true as const };
    });
  },
});

export const deleteEventContactByToken = mutation({
  args: {
    token: v.string(),
    eventId: v.id("events"),
    contactId: v.id("eventContacts"),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await enforceRateLimit(ctx, `publicEventContacts:${args.token}`, { limit: 60, windowMs: HOUR_MS });
    // The public token is the caller's authorization: check it before the
    // reportable wrapper, so only the write itself is reported.
    const invoice = await ctx.db
      .query("invoices")
      .withIndex("by_publicApprovalToken", (q) => q.eq("publicApprovalToken", args.token))
      .unique();
    if (!invoice || invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
    if (invoice.sourceEventRequestId) {
      appError(
        "QUOTE_USE_BOOKING_LINK",
        "Please review this quote from your booking request link.",
      );
    }
    if (invoice.publicApprovalTokenExpiresAt && invoice.publicApprovalTokenExpiresAt < Date.now()) {
      appError("QUOTE_NOT_FOUND", "Quote not found.");
    }
    return await withReportableErrors("invoices.deleteEventContactByToken", async () => {
      await requirePublicEditableEvent(ctx, invoice, args.eventId);
      await deletePublicEventContact(ctx, args.eventId, args.contactId);
      return { ok: true as const };
    });
  },
});

export const updatePaymentSubmitter = mutation({
  args: {
    id: v.id("invoices"),
    clientIsPaymentSubmitter: v.boolean(),
    paymentSubmitterName: v.optional(v.string()),
    paymentSubmitterEmail: v.optional(v.string()),
  },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.updatePaymentSubmitter", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      await updateInvoicePaymentContacts(ctx, invoice, {
        clientIsPaymentSubmitter: args.clientIsPaymentSubmitter,
        paymentSubmitterName: args.paymentSubmitterName,
        paymentSubmitterEmail: args.paymentSubmitterEmail,
      });
      return { ok: true as const };
    });
  },
});

export const resendPayingPartyNotification = mutation({
  args: { id: v.id("invoices") },
  returns: v.object({ ok: v.literal(true) }),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.resendPayingPartyNotification", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if ((invoice.clientApprovalStatus ?? "pending") !== "approved") {
        appError(
          "PAYMENT_NOTIFY_REQUIRES_APPROVAL",
          "Quote must be approved before notifying the paying party.",
        );
      }
      if (invoice.clientIsPaymentSubmitter) {
        appError(
          "PAYMENT_SUBMITTER_IS_CLIENT",
          "The client is listed as the payment submitter.",
        );
      }
      const email = invoice.paymentSubmitterEmail?.trim().toLowerCase();
      if (!email) appError("PAYING_PARTY_EMAIL_MISSING", "No paying party email is set.");

      await schedulePayingPartyAddedEmail(ctx, {
        invoice,
        payingPartyEmail: email,
        payingPartyName: invoice.paymentSubmitterName,
        approvedByName: invoice.clientApprovalSignedName ?? invoice.clientContactName ?? "The client",
        idempotencySuffix: `resend:${Date.now()}`,
      });
      await markPayingPartyNotified(ctx, invoice._id, email);
      return { ok: true as const };
    });
  },
});

export const resetApprovalToPending = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.resetApprovalToPending", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (invoice.clientApprovalStatus === "changes_requested") {
        appError(
          "QUOTE_CHANGES_NEED_REPLY",
          "The client asked for changes. Send them the revised quote (or the same one, with why) instead.",
        );
      }
      await resetInvoiceApproval(ctx, invoice, Date.now());
      return { ok: true };
    });
  },
});

/**
 * Whether finalizing needs a new due date first (see `finalizeNeedsNewDueDate`).
 * `nowMs` comes from the client so the query doesn't read the clock.
 */
export const getFinalizeDueDateCheck = query({
  args: { id: v.id("invoices"), nowMs: v.number() },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) return null;
    return {
      needsNewDueDate: finalizeNeedsNewDueDate({
        invoice,
        firstFinalizedAt: await firstFinalizedAt(ctx, invoice._id),
        nowMs: args.nowMs,
      }),
    };
  },
});

/**
 * Settle an approved estimate into the final invoice (after the event, once
 * hours are final): snapshots a `final` version and opens payment. The first
 * payment reminder then tells the client it's ready.
 *
 * If the due date passed before payment ever opened, staff must give a new
 * `dueDate`: late fees count from the due date, and the client couldn't have
 * paid by the old one.
 */
export const finalizeBilling = mutation({
  args: { id: v.id("invoices"), dueDate: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.finalizeBilling", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (invoice.status === "void") appError("INVOICE_VOID", "This invoice is void.");
      if ((invoice.clientApprovalStatus ?? "pending") !== "approved") {
        appError("INVOICE_NOT_APPROVED", "The client has to approve the quote before it can be finalized.");
      }
      if (invoice.billingFinalizedAt) return { number: null };
      const now = Date.now();
      const newDueDate = args.dueDate?.trim();
      if (newDueDate) {
        const parsed = new Date(`${newDueDate}T00:00:00Z`);
        const isCalendarDate =
          /^\d{4}-\d{2}-\d{2}$/.test(newDueDate) &&
          !Number.isNaN(parsed.getTime()) &&
          parsed.toISOString().slice(0, 10) === newDueDate;
        const dueEnd = isCalendarDate ? invoiceDueEndMs({ dueDate: newDueDate }) : null;
        if (dueEnd == null || dueEnd <= now) {
          appError("INVOICE_DUE_DATE_INVALID", "Pick a due date of today or later.");
        }
      } else if (
        finalizeNeedsNewDueDate({
          invoice,
          firstFinalizedAt: await firstFinalizedAt(ctx, invoice._id),
          nowMs: now,
        })
      ) {
        const oldDueLabel = invoice.dueDate ? formatDateKeyRange(invoice.dueDate, invoice.dueDate) : "";
        appError(
          "INVOICE_DUE_DATE_PASSED",
          `The due date (${oldDueLabel}) passed before payment opened, so the client couldn't have paid on time. Set a new due date to finalize.`,
        );
      }
      await ensureApprovedRevision(ctx, invoice);
      const snapshot = await snapshotInvoice(ctx, invoice);
      const { number } = await recordInvoiceRevision(ctx, args.id, snapshot, {
        kind: "final",
        at: now,
        actorName: viewer.name,
        actorUserId: viewer._id ?? viewer.id,
      });
      await ctx.db.patch(args.id, {
        billingFinalizedAt: now,
        billingFinalizedByName: viewer.name,
        ...(newDueDate ? { dueDate: newDueDate } : {}),
        updatedAt: now,
      });
      return { number };
    });
  },
});

/**
 * Undo `finalizeBilling` to correct the invoice. Refused once it's paid, or
 * while the client's payment proof for the final amount is pending: changing
 * the amount under a submitted proof would leave the two disagreeing.
 */
export const reopenBilling = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.reopenBilling", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (invoice.paymentReceivedAt) {
        appError("INVOICE_PAID", "This invoice is paid, so it can't be reopened.");
      }
      if (await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id)) {
        appError(
          "INVOICE_PROOF_SUBMITTED",
          "The client already submitted payment proof for this invoice. Verify or invalidate it before reopening.",
        );
      }
      await ctx.db.patch(args.id, {
        billingFinalizedAt: undefined,
        billingFinalizedByName: undefined,
        updatedAt: Date.now(),
      });
      return null;
    });
  },
});

/** Let the client pay before the final invoice (a deposit or prepayment), or take that back. */
export const setPaymentOpenedEarly = mutation({
  args: { id: v.id("invoices"), open: v.boolean(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.setPaymentOpenedEarly", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      const now = Date.now();
      if (args.open) {
        const note = args.note?.trim();
        if (!note) appError("PAYMENT_EARLY_NOTE_REQUIRED", "Say why payment opens before the final invoice.");
        await ctx.db.patch(args.id, {
          paymentOpenedEarlyAt: now,
          paymentOpenedEarlyByName: viewer.name,
          paymentOpenedEarlyNote: note,
          updatedAt: now,
        });
      } else {
        // Same reasoning as reopenBilling: don't close payment under a pending proof.
        if (await getActivePaymentProofSubmissionForInvoice(ctx, invoice._id)) {
          appError(
            "INVOICE_PROOF_SUBMITTED",
            "The client already submitted payment proof. Verify or invalidate it before closing payment.",
          );
        }
        await ctx.db.patch(args.id, {
          paymentOpenedEarlyAt: undefined,
          paymentOpenedEarlyByName: undefined,
          paymentOpenedEarlyNote: undefined,
          updatedAt: now,
        });
      }
      return null;
    });
  },
});

export const recalculateTotals = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) throw new Error("Invoice not found.");
    const lineItems = await ctx.db.query("invoiceLineItems").withIndex("by_invoiceId", (q) => q.eq("invoiceId", args.id)).take(500);
    const totals = await computeTotals(
      ctx,
      lineItems.map(lineDocToInput),
      invoice.equipmentPricingMode,
      invoice.crewRateMode,
      invoice.discountType,
      invoice.discountValue,
      args.id,
    );
    assertApprovedQuoteUnchanged(invoice, lineItems, totals.normalized);
    await ctx.db.patch(args.id, {
      discountAmountUsd: totals.discountAmountUsd,
      discountWarning: totals.discountWarning,
      equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: totals.artistsSubtotalUsd,
      crewSubtotalUsd: totals.crewSubtotalUsd,
      feesSubtotalUsd: totals.feesSubtotalUsd,
      subtotalUsd: totals.subtotalUsd,
      totalUsd: totals.totalUsd,
      updatedAt: Date.now(),
    });
    return { warning: totals.discountWarning };
  },
});

/**
 * @deprecated Nothing in the app calls this any more. It stays so a tab that
 * was open across the deploy, whose status pill still offers "Finalized",
 * gets the old result instead of an error. Remove once those tabs are gone.
 */
export const finalize = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.finalize", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      await ctx.db.patch(args.id, { status: "finalized", updatedAt: Date.now() });
    });
  },
});

export const voidInvoice = mutation({
  args: { id: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.voidInvoice", async () => {
    const invoice = await ctx.db.get(args.id);
    if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
    if (invoice.status === "void") appError("INVOICE_ALREADY_VOID", "Invoice is already void.");
    const now = Date.now();
    await ctx.db.patch(args.id, { status: "void", statusBeforeVoid: invoice.status, updatedAt: now });
    const voided = await ctx.db.get(args.id);
    if (voided) {
      await syncBookingRequestStatusFromInvoice(ctx, voided, { at: now });
    }
    return null;
    });
  },
});

export const unvoidInvoice = mutation({
  args: { id: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.unvoidInvoice", async () => {
    const invoice = await ctx.db.get(args.id);
    if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
    if (invoice.status !== "void") appError("INVOICE_NOT_VOID", "Invoice is not void.");
    // Back to what it was. A quote voided before that was recorded goes to
    // finalized when the client has it or it is approved work, else to draft.
    const nextStatus =
      invoice.statusBeforeVoid ??
      (quoteSentAt(invoice) !== null ||
      invoice.approvedAt ||
      invoice.paymentReceivedAt ||
      invoice.clientApprovalStatus === "approved"
        ? "finalized"
        : "draft");
    const now = Date.now();
    await ctx.db.patch(args.id, { status: nextStatus, statusBeforeVoid: undefined, updatedAt: now });
    const restored = await ctx.db.get(args.id);
    if (restored) {
      await syncBookingRequestStatusFromInvoice(ctx, restored, { at: now });
    }
    return null;
    });
  },
});

export const recalculateSeriesEquipmentLines = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const series = await findSeriesByInvoiceId(ctx, args.id);
    if (!series) {
      throw new Error("No event series is linked to this invoice.");
    }
    const invoice = await ctx.db.get(args.id);
    if (!invoice) throw new Error("Invoice not found.");
    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", args.id))
      .take(500);
    const totals = await computeTotals(
      ctx,
      lineItems.map(lineDocToInput),
      invoice.equipmentPricingMode,
      invoice.crewRateMode,
      invoice.discountType,
      invoice.discountValue,
      args.id,
    );
    assertApprovedQuoteUnchanged(invoice, lineItems, totals.normalized);
    await ctx.db.patch(args.id, {
      discountAmountUsd: totals.discountAmountUsd,
      discountWarning: totals.discountWarning,
      equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: totals.artistsSubtotalUsd,
      crewSubtotalUsd: totals.crewSubtotalUsd,
      feesSubtotalUsd: totals.feesSubtotalUsd,
      subtotalUsd: totals.subtotalUsd,
      totalUsd: totals.totalUsd,
      updatedAt: Date.now(),
      billableOccurrenceCountAtSave: await resolveBillableCountAtSave(ctx, args.id),
    });
    await replaceLineItems(ctx, args.id, totals.normalized);
    return { warning: totals.discountWarning };
  },
});

/**
 * Reverse of eventPullLists.scaffoldFromInvoice: rewrites this invoice's
 * equipment lines to match the linked event's current non-manual pull-list
 * rows (manual/extra rows are staff additions and are left off the invoice).
 * Non-equipment lines (crew, artists, external rentals, fees) are untouched.
 */
export const resyncEquipmentFromPullList = mutation({
  args: { id: v.id("invoices"), eventId: v.id("events") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) throw new Error("Invoice not found.");
    const event = await ctx.db.get(args.eventId);
    if (!event) throw new Error("Event not found.");
    if (event.invoiceId !== args.id) throw new Error("Event is not linked to this invoice.");

    const series = event.seriesId ? await ctx.db.get(event.seriesId) : null;
    const useSeriesQty = Boolean(
      series && isRecurringGroup(series) && series.invoiceId === args.id,
    );
    const billableOccurrenceCount = useSeriesQty
      ? Math.max(1, await resolveBillableOccurrenceCount(ctx, args.id))
      : 1;

    const pullItems = await ctx.db
      .query("eventPullListItems")
      .withIndex("by_eventId", (q) => q.eq("eventId", args.eventId))
      .take(500);
    const nonManualItems = pullItems.filter((item) => (item.source ?? "manual") !== "manual");

    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId", (q) => q.eq("invoiceId", args.id))
      .take(500);
    const existingPackageLines = new Map(
      lineItems
        .filter((line) => line.section === "equipment_package" && line.packageId)
        .map((line) => [line.packageId as Id<"inventoryPackages">, line]),
    );
    const existingTypeLines = new Map(
      lineItems
        .filter((line) => line.section === "equipment_type" && line.typeId)
        .map((line) => [line.typeId as Id<"inventoryTypes">, line]),
    );

    function sameExclusions(a: Id<"inventoryTypes">[] | undefined, b: Id<"inventoryTypes">[] | undefined) {
      const setA = [...(a ?? [])].sort();
      const setB = [...(b ?? [])].sort();
      return setA.length === setB.length && setA.every((value, idx) => value === setB[idx]);
    }

    const equipmentLines: LineInput[] = [];
    let order = 0;
    for (const item of nonManualItems) {
      const lineKind: "type" | "package" = item.lineKind ?? (item.packageId ? "package" : "type");
      if (lineKind === "package" && item.packageId) {
        const existing = existingPackageLines.get(item.packageId);
        const basis: EquipmentQuantityBasis = existing?.equipmentQuantityBasis ?? "total";
        const quantity =
          basis === "per_occurrence" ? item.quantityRequired : item.quantityRequired * billableOccurrenceCount;
        const excludedTypeIds = item.excludedTypeIds?.length ? item.excludedTypeIds : undefined;
        equipmentLines.push({
          section: "equipment_package",
          order: order++,
          label: item.label,
          quantity,
          rateUsd: 0,
          packageId: item.packageId,
          equipmentQuantityBasis: basis,
          excludedTypeIds,
          packageExclusionDiscountUsd: sameExclusions(existing?.excludedTypeIds, excludedTypeIds)
            ? existing?.packageExclusionDiscountUsd
            : undefined,
        });
      } else if (item.typeId) {
        const existing = existingTypeLines.get(item.typeId);
        const basis: EquipmentQuantityBasis = existing?.equipmentQuantityBasis ?? "total";
        const quantity =
          basis === "per_occurrence" ? item.quantityRequired : item.quantityRequired * billableOccurrenceCount;
        equipmentLines.push({
          section: "equipment_type",
          order: order++,
          label: item.label,
          quantity,
          rateUsd: 0,
          typeId: item.typeId,
          equipmentQuantityBasis: basis,
        });
      }
    }

    const otherLines: LineInput[] = lineItems
      .filter((line) => line.section !== "equipment_package" && line.section !== "equipment_type")
      .map((line) => ({
        ...lineDocToInput(line),
        order: order++,
      }));

    const totals = await computeTotals(
      ctx,
      [...equipmentLines, ...otherLines],
      invoice.equipmentPricingMode,
      invoice.crewRateMode,
      invoice.discountType,
      invoice.discountValue,
      args.id,
    );
    assertApprovedQuoteUnchanged(invoice, lineItems, totals.normalized);
    await ctx.db.patch(args.id, {
      discountAmountUsd: totals.discountAmountUsd,
      discountWarning: totals.discountWarning,
      equipmentSubtotalUsd: totals.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: totals.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: totals.artistsSubtotalUsd,
      crewSubtotalUsd: totals.crewSubtotalUsd,
      feesSubtotalUsd: totals.feesSubtotalUsd,
      subtotalUsd: totals.subtotalUsd,
      totalUsd: totals.totalUsd,
      updatedAt: Date.now(),
      billableOccurrenceCountAtSave: await resolveBillableCountAtSave(ctx, args.id),
    });
    await replaceLineItems(ctx, args.id, totals.normalized);
    return { updatedLineCount: equipmentLines.length };
  },
});

export const duplicate = mutation({
  args: { id: v.id("invoices") },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const existing = await ctx.db.get(args.id);
    if (!existing) throw new Error("Invoice not found.");
    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.id))
      .take(500);
    const publicApprovalToken = existing.sourceEventRequestId
      ? undefined
      : await generateUniquePublicApprovalToken(ctx);
    const now = Date.now();
    const newId = await ctx.db.insert("invoices", {
      invoiceNumber: await allocateInvoiceNumber(ctx),
      status: "draft",
      issueDate: existing.issueDate,
      dueDate: existing.dueDate,
      managerUserId: existing.managerUserId,
      managerName: existing.managerName,
      managerEmail: existing.managerEmail,
      groupId: existing.groupId,
      contactId: existing.contactId,
      clientGroupName: existing.clientGroupName,
      clientGroupType: existing.clientGroupType,
      clientContactName: existing.clientContactName,
      clientEmail: existing.clientEmail,
      clientPhone: existing.clientPhone,
      clientAddressLine1: existing.clientAddressLine1,
      clientAddressLine2: existing.clientAddressLine2,
      clientCity: existing.clientCity,
      clientState: existing.clientState,
      clientPostalCode: existing.clientPostalCode,
      equipmentPricingMode: existing.equipmentPricingMode,
      crewRateMode: existing.crewRateMode,
      discountType: existing.discountType,
      discountValue: existing.discountValue,
      discountAmountUsd: existing.discountAmountUsd,
      discountWarning: existing.discountWarning,
      equipmentSubtotalUsd: existing.equipmentSubtotalUsd,
      externalRentalsSubtotalUsd: existing.externalRentalsSubtotalUsd,
      artistsSubtotalUsd: existing.artistsSubtotalUsd,
      crewSubtotalUsd: existing.crewSubtotalUsd,
      feesSubtotalUsd: existing.feesSubtotalUsd,
      subtotalUsd: existing.subtotalUsd,
      totalUsd: existing.totalUsd,
      notes: existing.notes,
      termsIds: existing.termsIds,
      termsId: undefined,
      additionalTermsMarkdown: existing.additionalTermsMarkdown,
      clientApprovalStatus: "pending",
      publicApprovalToken,
      publicApprovalTokenExpiresAt: publicApprovalToken ? publicApprovalTokenExpiry(now) : undefined,
      approvedAt: undefined,
      changesRequestedAt: undefined,
      clientApprovalNote: undefined,
      clientApprovalSignedName: undefined,
      clientReviewReadyAt: undefined,
      paymentFinanceContactEmail: undefined,
      clientIsPaymentSubmitter: undefined,
      paymentSubmitterName: undefined,
      paymentSubmitterEmail: undefined,
      payingPartyNotifiedEmail: undefined,
      payingPartyNotifiedAt: undefined,
      termsVersionAccepted: undefined,
      termsAcceptedAt: undefined,
      paymentReceivedAt: undefined,
      paymentReceivedByUserId: undefined,
      paymentReceiptStorageFileId: undefined,
      billableOccurrenceCountAtSave: undefined,
      createdAt: now,
      updatedAt: now,
    });
    for (const line of lineItems) {
      await ctx.db.insert("invoiceLineItems", {
        invoiceId: newId,
        section: line.section,
        order: line.order,
        provider: line.provider,
        label: line.label,
        notes: line.notes,
        quantity: line.quantity,
        rateUsd: line.rateUsd,
        amountUsd: line.amountUsd,
        packageId: line.packageId,
        typeId: line.typeId,
        excludedTypeIds: line.excludedTypeIds,
        packageOriginalRateUsd: line.packageOriginalRateUsd,
        packageExclusionDiscountUsd: line.packageExclusionDiscountUsd,
        feeDefinitionId: line.feeDefinitionId,
        equipmentQuantityBasis: line.equipmentQuantityBasis,
        organizationId: line.organizationId,
        memberCount: line.memberCount,
        performanceHours: line.performanceHours,
        crewSource: line.crewSource,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { id: newId, publicApprovalToken };
  },
});

/**
 * A new draft with no lines yet, as every "create the quote from here" button
 * starts it: the same pricing defaults whether it bills a series or an event.
 * The quote editor fills crew and lineup lines from what the draft is linked
 * to once it opens.
 */
async function insertBlankDraft(
  ctx: MutationCtx,
  args: {
    managerUserId: string;
    managerName: string;
    managerEmail?: string;
    dueDate?: string;
    client?: QuoteClientFields;
    now: number;
  },
) {
  const publicApprovalToken = await generateUniquePublicApprovalToken(ctx);
  const { now, client } = args;
  const id = await ctx.db.insert("invoices", {
    invoiceNumber: await allocateInvoiceNumber(ctx),
    status: "draft",
    issueDate: pacificDateKey(now),
    dueDate: args.dueDate,
    managerUserId: args.managerUserId,
    managerName: args.managerName.trim(),
    managerEmail: trimOptional(args.managerEmail),
    groupId: client?.groupId,
    contactId: client?.contactId,
    clientGroupName: client?.clientGroupName,
    clientGroupType: client?.clientGroupType,
    clientContactName: client?.clientContactName,
    clientEmail: trimOptional(client?.clientEmail),
    clientPhone: trimOptional(client?.clientPhone),
    equipmentPricingMode: client?.equipmentPricingMode ?? "nonSubsidized",
    crewRateMode: "normal",
    discountType: "amount",
    discountValue: 0,
    discountAmountUsd: 0,
    equipmentSubtotalUsd: 0,
    externalRentalsSubtotalUsd: 0,
    artistsSubtotalUsd: 0,
    crewSubtotalUsd: 0,
    feesSubtotalUsd: 0,
    subtotalUsd: 0,
    totalUsd: 0,
    termsIds: await defaultTermsIds(ctx),
    clientApprovalStatus: "pending",
    publicApprovalToken,
    publicApprovalTokenExpiresAt: publicApprovalTokenExpiry(now),
    createdAt: now,
    updatedAt: now,
  });
  if (client?.groupId) await ctx.db.patch(client.groupId, { lastUsedAt: now, updatedAt: now });
  if (client?.contactId) await ctx.db.patch(client.contactId, { lastUsedAt: now, updatedAt: now });
  return { id, publicApprovalToken };
}

export const createDraftForSeries = mutation({
  args: {
    seriesId: v.id("eventSeries"),
    managerUserId: v.string(),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.createDraftForSeries", async () => {
      const series = await ctx.db.get(args.seriesId);
      if (!series) appError("EVENT_SERIES_NOT_FOUND", "Event series not found.");
      await requireEventGroupEditAccess(ctx, series);
      if (isMultiDayGroup(series)) {
        appError(
          "SERIES_MULTI_DAY_USE_DAY_INVOICE",
          "A multi-day booking is billed through its days' invoice.",
        );
      }
      if (series.invoiceId) {
        appError("SERIES_INVOICE_ALREADY_LINKED", "This series already has a linked invoice.");
      }

      const now = Date.now();
      const { id, publicApprovalToken } = await insertBlankDraft(ctx, { ...args, now });

      await ctx.db.patch(args.seriesId, { invoiceId: id, updatedAt: now });
      const occurrences = await ctx.db
        .query("events")
        .withIndex("by_seriesId_and_occurrenceIndex", (q) => q.eq("seriesId", args.seriesId))
        .take(200);
      for (const occurrence of occurrences) {
        if (occurrence.seriesDetached || occurrence.status === "cancelled") continue;
        await ctx.db.patch(occurrence._id, { invoiceId: id, updatedAt: now });
        await syncEventStatusForLinkedInvoice(ctx, occurrence._id, id, occurrence.status);
      }

      const billableCount = await resolveBillableOccurrenceCount(ctx, id);
      await ctx.db.patch(id, {
        billableOccurrenceCountAtSave: billableCount > 0 ? billableCount : undefined,
      });
      // Occurrences emailed before the quote existed: one conversation now, on the quote.
      await mergeBookingThreads(ctx, { invoiceId: id });

      return { id, publicApprovalToken };
    });
  },
});

/** The invoice, unless it is missing or void: a void one bills nothing. */
async function liveInvoice(ctx: QueryCtx | MutationCtx, invoiceId: Id<"invoices"> | undefined) {
  const invoice = invoiceId ? await ctx.db.get(invoiceId) : null;
  return invoice && invoice.status !== "void" ? invoice : null;
}

/**
 * Create the quote for an event from the event itself: a draft that is already
 * its primary invoice, with the event's host, the host's billing contact and
 * a due date 30 days after the first day. It has no lines: crew and lineup
 * lines come from the link, exactly as on a series quote (the editor builds
 * them from the Run of Show and the lineup's booking prices), and pull lists
 * are not read or changed.
 *
 * On a multi-day booking the draft links every day that isn't cancelled and
 * has no live invoice. A void invoice is replaced. Refused for an occurrence of a recurring series
 * (the series shares one invoice), a cancelled event, a hash, and an event
 * from a booking request (the request creates its quote).
 */
export const createDraftForEvent = mutation({
  args: {
    eventId: v.id("events"),
    managerUserId: v.string(),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.createDraftForEvent", async () => {
      const event = await requireEventEditAccess(ctx, args.eventId);
      if (isHashEvent(event)) appError("HASH_NO_INVOICE", "A hash can't have an invoice.");
      // A void invoice bills nothing, so the new quote takes its place.
      if (await liveInvoice(ctx, event.invoiceId)) {
        appError("EVENT_INVOICE_ALREADY_LINKED", "This event already has an invoice.");
      }
      if (normalizeEventStatus(event.status) === "cancelled") {
        appError("EVENT_CANCELLED_NO_QUOTE", "This event is cancelled. Restore it to create its quote.");
      }
      const group = event.seriesId ? await ctx.db.get(event.seriesId) : null;
      if (group && isRecurringGroup(group)) {
        appError(
          "EVENT_QUOTE_USE_SERIES",
          "A recurring series shares one invoice. Create it from the series page.",
        );
      }

      // A booking whose invoice is gone or void bills its days again. A day
      // that left a booking still on its own invoice is a plain event. A
      // cancelled day isn't billed (as on a series quote), so it stays off the
      // quote: the group sync below turns it into a plain cancelled event.
      const booking = group && !(await liveInvoice(ctx, group.invoiceId)) ? group : null;
      const days = (
        booking
          ? (await listGroupDays(ctx, booking._id)).filter(
              (day) =>
                day._id === event._id ||
                (normalizeEventStatus(day.status) !== "cancelled" &&
                  (!day.invoiceId || day.invoiceId === booking.invoiceId)),
            )
          : [event]
      ).sort((a, b) => a.startAt - b.startAt || a._creationTime - b._creationTime);
      for (const day of days) {
        if (day._id !== event._id) await requireEventEditAccess(ctx, day._id);
        // A booking request tracks one quote; a second one made here would
        // leave the client's request page on the old one.
        if (day.sourceEventRequestId && (await ctx.db.get(day.sourceEventRequestId))) {
          appError(
            "EVENT_QUOTE_USE_REQUEST",
            "This event came from a booking request. Create its quote from the request, so the client tracks one quote.",
          );
        }
      }
      const firstDay = days[0] ?? event;
      const replacedInvoiceIds = days.map((day) => day.invoiceId);

      const now = Date.now();
      const client = await quoteClientFieldsFromEvent(
        ctx,
        days.find((day) => day.hostGroupId) ?? event,
      );
      const { id, publicApprovalToken } = await insertBlankDraft(ctx, {
        ...args,
        client,
        dueDate: invoiceDueDateFromFirstDay(firstDay.startAt),
        now,
      });

      if (booking) await ctx.db.patch(booking._id, { invoiceId: id, updatedAt: now });
      for (const day of days) {
        await ctx.db.patch(day._id, { invoiceId: id, updatedAt: now });
        await syncEventStatusForLinkedInvoice(ctx, day._id, id, day.status);
      }
      await syncMultiDayGroupsForInvoices(ctx, [...replacedInvoiceIds, id], now);
      // The quote's host is the host of every day it bills, including a day
      // that had none or another one.
      if (client.groupId) await syncLinkedEventsPrimaryHostFromInvoice(ctx, id);
      // Days emailed before the quote existed: one conversation now, on the quote.
      await mergeBookingThreads(ctx, { invoiceId: id });

      return { id, publicApprovalToken, linkedEventIds: days.map((day) => day._id) };
    });
  },
});

/** The events a quote is the primary invoice of, in calendar order. */
export const listPrimaryEvents = query({
  args: { id: v.id("invoices") },
  returns: v.array(
    v.object({
      _id: v.id("events"),
      title: v.string(),
      startAt: v.number(),
      status: v.string(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return (await listEventsByInvoiceId(ctx, args.id)).map((event) => ({
      _id: event._id,
      title: event.title,
      startAt: event.startAt,
      status: event.status,
    }));
  },
});

/** The real person who clicked Send, for the revision history. */
type QuoteSender = { name?: string; userId?: string };

/**
 * Put a booking-request quote on the request portal and email it: the first
 * send, a re-send after a withdraw, or a reply to a change request. Each send
 * is a version, with the message, so the client's history shows what they got.
 * `emailSenderName` is who the email comes from, which `sender` need not match.
 */
async function sendQuoteOnRequestPortal(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  clientMessage: string,
  sender: QuoteSender,
  emailSenderName: string | null,
  options: {
    /** The first send (or a re-send after a withdraw), which may fall back to the default terms. */
    firstSend?: boolean;
    /** The terms ticked in the editor, when the send comes from there. */
    editorTermsIds?: Id<"invoiceTerms">[];
  } = {},
) {
  if (!invoice.sourceEventRequestId) {
    appError(
      "QUOTE_NOT_BOOKING_REQUEST",
      "Only booking-request quotes can be sent on the request portal.",
    );
  }
  if (invoice.status === "void") {
    appError("INVOICE_VOID", "Cannot publish a void quote.");
  }
  const clientReadyMessage = clientMessage.trim();
  if (!clientReadyMessage) {
    appError(
      "QUOTE_MESSAGE_REQUIRED",
      "A message to the client is required before sending the quote.",
    );
  }
  // The terms ticked in the editor are the ones that go out: a quote with no
  // line to bill can't be saved, so they may not be stored yet. An approved
  // quote keeps its stored terms, which only an approval decision may change.
  // With nothing picked, a first send takes the default terms (a draft made
  // before drafts started with them has none); a revised send is refused, so
  // terms staff unticked are never put back silently.
  const storedTermsIds = resolveInvoiceTermsIds(invoice);
  const pickedTermsIds =
    invoice.clientApprovalStatus === "approved" ? undefined : normalizeTermsIds(options.editorTermsIds);
  const defaultTerms =
    !pickedTermsIds && storedTermsIds.length === 0 && options.firstSend ? await defaultTermsIds(ctx) : undefined;
  const termsIds = pickedTermsIds ?? (storedTermsIds.length > 0 ? storedTermsIds : defaultTerms);
  if (!termsIds) {
    appError(
      "QUOTE_TERMS_REQUIRED",
      "Select at least one terms template before sending the quote.",
    );
  }
  const termsChanged = JSON.stringify(termsIds) !== JSON.stringify(storedTermsIds);
  const now = Date.now();
  const fromApprovalStatus = invoice.clientApprovalStatus ?? "pending";
  const resetAfterChangesRequested = fromApprovalStatus === "changes_requested";
  if (resetAfterChangesRequested) await ensureChangeRequestRevision(ctx, invoice);
  await ctx.db.patch(invoice._id, {
    status: "finalized",
    clientReviewReadyAt: now,
    clientReadyMessage,
    ...(termsChanged ? { termsIds, termsId: undefined } : {}),
    ...(resetAfterChangesRequested
      ? {
          clientApprovalStatus: "pending" as const,
          changesRequestedAt: undefined,
          clientApprovalNote: undefined,
        }
      : {}),
    updatedAt: now,
  });
  if (resetAfterChangesRequested) {
    await recordInvoiceStatusTransition(ctx, invoice._id, fromApprovalStatus, "pending", { at: now });
    await syncLinkedEventStatusFromInvoice(ctx, invoice._id, "pending");
  }

  const updatedInvoice = await ctx.db.get(invoice._id);
  if (!updatedInvoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
  const { number } = await recordInvoiceRevision(ctx, invoice._id, await snapshotInvoice(ctx, updatedInvoice), {
    kind: "sent",
    at: now,
    note: clientReadyMessage,
    actorName: sender.name,
    actorUserId: sender.userId,
  });
  if (updatedInvoice.sourceEventRequestId) {
    await syncBookingRequestStatusFromInvoice(ctx, updatedInvoice, { at: now });
    const request = await ctx.db.get(updatedInvoice.sourceEventRequestId);
    if (request) {
      await scheduleBookingQuoteReadyEmail(ctx, {
        request,
        invoice: {
          _id: updatedInvoice._id,
          invoiceNumber: updatedInvoice.invoiceNumber,
          totalUsd: updatedInvoice.totalUsd,
          billingFinalizedAt: updatedInvoice.billingFinalizedAt,
          paymentOpenedEarlyAt: updatedInvoice.paymentOpenedEarlyAt,
          managerName: updatedInvoice.managerName,
          managerEmail: updatedInvoice.managerEmail,
          clientReviewReadyAt: now,
          clientReadyMessage,
        },
        senderName: emailSenderName,
      });
    }
  }
  return { number, usedDefaultTerms: Boolean(defaultTerms) };
}

/**
 * The first send of any quote. A booking-request quote goes on the request
 * portal; any other quote is emailed with its link. Both end in the same
 * sent state: `finalized`, `clientReviewReadyAt` set, and a `sent` version
 * the client is shown until the next send.
 */
export const markReadyForClientReview = mutation({
  args: {
    id: v.id("invoices"),
    clientMessage: v.string(),
    sendAs: sendAsValidator,
    asManagerUserId: asManagerUserIdValidator,
    /**
     * The terms ticked in the editor. Sending saves the form first, but a form
     * with no line to bill can't be saved even when the quote has lines
     * stored; these cover that case for a booking-request quote, which needs
     * terms to go out.
     */
    termsIds: v.optional(v.array(v.id("invoiceTerms"))),
    /**
     * The client email in the editor, for the same reason: a standalone quote
     * is emailed to it, so what the sheet shows as the recipient is the
     * address used.
     */
    clientEmail: v.optional(v.string()),
  },
  /** `usedDefaultTerms`: nothing was picked, so the default terms went out with it. */
  returns: v.object({ usedDefaultTerms: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.markReadyForClientReview", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      const sender = { name: viewer.name, userId: viewer._id ?? viewer.id };
      const emailSenderName = resolveSenderName(viewer, invoice, args.sendAs, args.asManagerUserId);
      if (invoice.status !== "void") {
        // One first send: a second click, or a second person, gets told it is out.
        if (isQuoteSent(invoice)) {
          appError("QUOTE_ALREADY_SENT", "The client already has this quote. Send a revised quote instead.");
        }
        const empty = await emptyQuoteBlocker(ctx, invoice, "send");
        if (empty) appError(empty.code, empty.message);
      }
      if (invoice.sourceEventRequestId) {
        const unreachable = invoice.status === "void" ? null : await clientReachBlocker(ctx, invoice);
        if (unreachable) appError(unreachable.code, unreachable.message);
        const { usedDefaultTerms } = await sendQuoteOnRequestPortal(
          ctx,
          invoice,
          args.clientMessage,
          sender,
          emailSenderName,
          { firstSend: true, editorTermsIds: args.termsIds },
        );
        return { usedDefaultTerms };
      }
      if (invoice.status === "void") appError("INVOICE_VOID", "This quote is void.");
      await adoptEditorClientEmail(ctx, invoice, args.clientEmail);
      const blocker = await clientReachBlocker(ctx, invoice);
      if (blocker) appError(blocker.code, blocker.message);
      const message = args.clientMessage.trim();
      if (!message) {
        appError(
          "QUOTE_MESSAGE_REQUIRED",
          "A message to the client is required before sending the quote.",
        );
      }
      await sendQuoteByEmail(ctx, invoice, message, sender, emailSenderName);
      return { usedDefaultTerms: false };
    });
  },
});

/**
 * Staff copied a never-sent quote's link to share it themselves (a text, a
 * chat). That is a send too, without an email: the link opens from here, and
 * shows this version until the next send. A no-op once the quote is sent.
 */
export const markSharedByLink = mutation({
  args: { id: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.markSharedByLink", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      const blocker = linkShareBlocker(invoice);
      if (blocker) appError(blocker.code, blocker.message);
      if (isQuoteSent(invoice)) return null;
      const empty = await emptyQuoteBlocker(ctx, invoice, "share");
      if (empty) appError(empty.code, empty.message);
      const now = Date.now();
      await ctx.db.patch(invoice._id, { status: "finalized", clientReviewReadyAt: now, updatedAt: now });
      await recordInvoiceRevision(ctx, invoice._id, await snapshotInvoice(ctx, invoice), {
        kind: "sent",
        at: now,
        actorName: viewer.name,
        actorUserId: viewer._id ?? viewer.id,
      });
      return null;
    });
  },
});

/**
 * A standalone quote is emailed to the address the send sheet shows, which is
 * the editor's. A form with no line to bill can't be saved first, so the
 * send brings that address along and it is stored here.
 */
async function adoptEditorClientEmail(ctx: MutationCtx, invoice: Doc<"invoices">, clientEmail: string | undefined) {
  const editorEmail = clientEmail?.trim();
  if (invoice.sourceEventRequestId || !editorEmail || editorEmail === invoice.clientEmail) return;
  await ctx.db.patch(invoice._id, { clientEmail: editorEmail });
  invoice.clientEmail = editorEmail;
}

/**
 * Why copying this quote's link can't share it, or null when it can (or the
 * client already has it). The editor asks before it saves or copies anything.
 */
function linkShareBlocker(invoice: Doc<"invoices">) {
  if (invoice.sourceEventRequestId) {
    return {
      code: "QUOTE_USE_REQUEST_PORTAL",
      message: "Booking-request quotes reach the client through the request portal. Send it from the header.",
    };
  }
  if (invoice.status === "void") return { code: "INVOICE_VOID", message: "This quote is void." };
  if (isQuoteSent(invoice)) return null;
  // A bare link can't answer them: their request is replied to with a message.
  if (invoice.clientApprovalStatus === "changes_requested") {
    return {
      code: "QUOTE_CHANGES_NEED_REPLY",
      message: "The client asked for changes. Use Send quote to client, so your reply reaches them with the quote.",
    };
  }
  if (!hasLiveQuoteLink(invoice)) {
    return { code: "QUOTE_LINK_EXPIRED", message: "The quote link has expired. Regenerate it, then share it." };
  }
  return null;
}

/**
 * A quote with no lines stored can't be sent, by email, on the request portal
 * or by its link: the client would be shown an empty quote, and keep it, since
 * what they see is the version sent. A quote created from an event starts this
 * way until the editor has saved the lines its link fills in. Lines that add
 * up to $0 (discounted or sponsored) are fine.
 */
async function emptyQuoteBlocker(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">, action: "send" | "share") {
  const firstLine = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoice._id))
    .first();
  if (firstLine) return null;
  return {
    code: "QUOTE_NO_LINES",
    message: `This quote has no lines yet. Open it to add them, then ${action} it.`,
  };
}

export const shareByLinkBlocker = query({
  args: {
    id: v.id("invoices"),
    /**
     * The quote editor asks before it saves, and its lines may only be typed
     * so far. It says so here and the stored lines aren't checked yet;
     * `markSharedByLink` checks them once the save is in.
     */
    savesLinesFirst: v.optional(v.boolean()),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) return "Invoice not found.";
    const checkLines = !args.savesLinesFirst && !isQuoteSent(invoice);
    const blocker = linkShareBlocker(invoice) ?? (checkLines ? await emptyQuoteBlocker(ctx, invoice, "share") : null);
    return blocker?.message ?? null;
  },
});

function hasLiveQuoteLink(invoice: Doc<"invoices">) {
  return (
    Boolean(invoice.publicApprovalToken) &&
    (invoice.publicApprovalTokenExpiresAt === undefined || invoice.publicApprovalTokenExpiresAt >= Date.now())
  );
}

/** Why an email can't reach this quote's client, or null when it can: they need an address and a live link. */
export async function clientReachBlocker(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
  if (invoice.sourceEventRequestId) {
    const request = await ctx.db.get(invoice.sourceEventRequestId);
    if (!request?.publicToken || isRequestPublicTokenExpired(request)) {
      return { code: "QUOTE_LINK_EXPIRED", message: "The client's request portal link has expired." };
    }
    return null;
  }
  if (!invoice.clientEmail?.trim()) {
    return { code: "QUOTE_CLIENT_EMAIL_REQUIRED", message: "Add the client's email so they get the quote." };
  }
  if (!hasLiveQuoteLink(invoice)) {
    return { code: "QUOTE_LINK_EXPIRED", message: "The quote link has expired. Regenerate it, then send." };
  }
  return null;
}

/**
 * Why staff can't send this quote again with `sendRevisedQuote`, or null when
 * they can: it must not be void or approved (approved quotes go through the
 * editor's re-approval), the client must already have it, it must have lines,
 * and they must be reachable by a live link. `savesLinesFirst`: the editor
 * will save lines before it sends, so the stored ones aren't checked yet.
 */
async function revisedQuoteBlocker(
  ctx: QueryCtx | MutationCtx,
  invoice: Doc<"invoices">,
  { savesLinesFirst = false } = {},
) {
  if (invoice.status === "void") return { code: "INVOICE_VOID", message: "This quote is void." };
  if (invoice.clientApprovalStatus === "approved") {
    return {
      code: "QUOTE_APPROVED_USE_REAPPROVAL",
      message: "The client approved this quote. Change it and save to send it for re-approval.",
    };
  }
  if (!isQuoteSent(invoice)) {
    return { code: "QUOTE_NOT_SENT", message: "Send the quote to the client first." };
  }
  const empty = savesLinesFirst ? null : await emptyQuoteBlocker(ctx, invoice, "send");
  if (empty) return empty;
  // A booking-request quote needs terms, and a revised send never fills them in.
  if (invoice.sourceEventRequestId && resolveInvoiceTermsIds(invoice).length === 0) {
    return { code: "QUOTE_TERMS_REQUIRED", message: "Pick at least one terms template, save, then send." };
  }
  return await clientReachBlocker(ctx, invoice);
}

/**
 * Email a standalone quote's link with a message, as a new version: the first
 * send, a reply to the client's open change request (which reopens approval),
 * or a revision compared against the latest version. Leaves the quote sent.
 * Callers check `clientReachBlocker`.
 */
async function sendQuoteByEmail(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  message: string,
  sender: QuoteSender,
  emailSenderName: string | null,
) {
  const now = Date.now();
  const request = await ensureChangeRequestRevision(ctx, invoice);
  const previous = request ?? (await latestInvoiceRevision(ctx, invoice._id));
  if (request) await resetInvoiceApproval(ctx, invoice, now);
  await ctx.db.patch(invoice._id, {
    status: "finalized",
    clientReviewReadyAt: now,
    clientReadyMessage: message,
    updatedAt: now,
  });
  const sent = await ctx.db.get(invoice._id);
  if (!sent) appError("INVOICE_NOT_FOUND", "Invoice not found.");
  const snapshot = await snapshotInvoice(ctx, sent);
  const { number } = await recordInvoiceRevision(ctx, invoice._id, snapshot, {
    kind: "sent",
    at: now,
    note: message,
    actorName: sender.name,
    actorUserId: sender.userId,
  });
  await scheduleQuoteUpdatedEmail(ctx, {
    invoice: sent,
    reason: request ? "changes_requested" : "revised",
    previousTotalUsd: previous?.totalUsd,
    newTotalUsd: snapshot.totalUsd,
    changeNote: message,
    requestNote: request?.note,
    revisionNumber: number,
    senderName: emailSenderName,
  });
  return number;
}

/**
 * Send the quote as it now stands to a client who already has it, with a
 * message, as a new version they decide on: a reply to their change request
 * (revised, or unchanged with an explanation), or a revision staff make on
 * their own. Request-portal quotes go back on the portal; others are emailed
 * with their quote link.
 */
export const sendRevisedQuote = mutation({
  args: {
    id: v.id("invoices"),
    message: v.string(),
    sendAs: sendAsValidator,
    asManagerUserId: asManagerUserIdValidator,
    /** The client email in the editor (see `markReadyForClientReview`). */
    clientEmail: v.optional(v.string()),
  },
  returns: v.object({ number: v.number() }),
  handler: async (ctx, args) => {
    const viewer = await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.sendRevisedQuote", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (invoice.status !== "void" && isQuoteSent(invoice)) {
        await adoptEditorClientEmail(ctx, invoice, args.clientEmail);
      }
      const blocker = await revisedQuoteBlocker(ctx, invoice);
      if (blocker) appError(blocker.code, blocker.message);
      const message = args.message.trim();
      if (!message) {
        appError("QUOTE_REPLY_REQUIRED", "Tell the client what changed, or why it didn't.");
      }
      const sender = { name: viewer.name, userId: viewer._id ?? viewer.id };
      const emailSenderName = resolveSenderName(viewer, invoice, args.sendAs, args.asManagerUserId);

      if (!invoice.sourceEventRequestId) {
        return { number: await sendQuoteByEmail(ctx, invoice, message, sender, emailSenderName) };
      }
      const { number } = await sendQuoteOnRequestPortal(ctx, invoice, message, sender, emailSenderName);
      return { number };
    });
  },
});

/**
 * What a revised quote would answer or follow, next to the quote as saved
 * now, so the send sheet can show what changed: the client's open change
 * request, else the latest version. `blocked` says why `sendRevisedQuote`
 * would refuse.
 */
export const revisedQuotePreview = query({
  args: {
    id: v.id("invoices"),
    /** The editor has unsaved lines it saves before sending (see `shareByLinkBlocker`). */
    savesLinesFirst: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    const invoice = await ctx.db.get(args.id);
    if (!invoice) return null;
    const blocker = await revisedQuoteBlocker(ctx, invoice, { savesLinesFirst: args.savesLinesFirst });
    if (blocker) return { blocked: blocker.message, basis: null, current: null, unsent: null };
    const latest = await latestInvoiceRevision(ctx, invoice._id);
    const current = await snapshotInvoice(ctx, invoice);
    const sentCopy = await loadClientQuoteCopy(ctx, invoice);
    const replying = invoice.clientApprovalStatus === "changes_requested";
    const request = replying && latest?.kind === "changes_requested" ? latest : null;
    // Compared with the version the client sees: the one they were last sent,
    // with the act names the lineup has given it since. A quote sent before
    // versions kept a full copy has only its latest version to go by (and a
    // request made before requests were versions, only its note).
    const sent = await loadSentQuoteCopy(ctx, invoice);
    const base = sent ?? (replying && !request ? null : latest);
    return {
      blocked: null,
      basis: {
        kind: replying ? ("changes_requested" as const) : ("revision" as const),
        note: replying ? (request?.note ?? invoice.clientApprovalNote) : undefined,
        number: (replying ? request?.number : undefined) ?? base?.number ?? null,
        totalUsd: base?.totalUsd ?? null,
        lines: base?.lines ?? null,
      },
      current: { totalUsd: current.totalUsd, lines: current.lines },
      /**
       * What differs from the version the client has, by part: the same
       * comparison as the editor's unsent-changes notice. Null for a quote
       * sent before versions kept a full copy, where only the lines compare.
       */
      unsent: sentCopy.sentNumber === null ? null : sentCopy.pendingParts,
    };
  },
});

/**
 * Take a sent quote back: the client's link (or request portal) stops showing
 * it until the next send. Their approval state and the version history stay.
 */
export const withdrawFromClientReview = mutation({
  args: { id: v.id("invoices") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireAuth(ctx);
    await requireArborInternalContext(ctx);
    return await withReportableErrors("invoices.withdrawFromClientReview", async () => {
      const invoice = await ctx.db.get(args.id);
      if (!invoice) appError("INVOICE_NOT_FOUND", "Invoice not found.");
      if (invoice.status === "void") appError("INVOICE_VOID", "This quote is void.");
      // Also covers an approval that lands while the confirm is open: it is never undone by a withdraw.
      if (invoice.clientApprovalStatus === "approved") {
        appError(
          "QUOTE_APPROVED_RESET_FIRST",
          "The client approved this quote. Reset the approval before you withdraw it.",
        );
      }
      const now = Date.now();
      await ctx.db.patch(args.id, {
        status: "draft",
        clientReviewReadyAt: undefined,
        // `quoteSentAt` reads an opened link as "shared" on standalone quotes
        // that predate recorded sends; start the count over so this one reads unsent.
        ...(invoice.sourceEventRequestId ? {} : { publicQuoteOpenCount: 0 }),
        updatedAt: now,
      });
      const withdrawn = await ctx.db.get(args.id);
      if (withdrawn?.sourceEventRequestId) {
        await syncBookingRequestStatusFromInvoice(ctx, withdrawn, { at: now });
      }
      return null;
    });
  },
});
