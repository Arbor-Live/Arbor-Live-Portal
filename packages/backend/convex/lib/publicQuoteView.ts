import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { syncBookingRequestStatusFromInvoice } from "./bookingRequestStatus";
import { appError } from "./errors";
import { syncLinkedEventStatusFromInvoice } from "./eventStatus";
import { listEventsLinkedToInvoice } from "./invoiceEvents";
import { getEventArtists } from "./eventArtists";
import { sectionSubtotalsUsd } from "./invoiceDocumentBuild";
import { loadPaymentProofState, normalizeFinanceContactEmail } from "./paymentProof";
import { recordInvoiceStatusTransition } from "./statusTransitions";
import {
  markPayingPartyNotified,
  schedulePayingPartyAddedEmail,
  shouldNotifyPayingParty,
} from "../email/payingPartyEmails";
import { scheduleQuoteChangesRequestedEmail } from "../email/quoteChangesRequestedEmails";
import {
  latestClientFacingSnapshot,
  listInvoiceRevisions,
  recordInvoiceRevision,
  resolveInvoiceTermsIds,
  snapshotInvoice,
} from "./invoiceRevisions";
import { loadClientQuoteCopy } from "./quoteClientCopy";
import { scheduleQuoteApprovedEmail } from "../email/quoteApprovedEmails";
import { loadEventHostDisplay } from "./hostOrgs";
import { findAuthUsersByIds } from "./auth";
import { resolveUserContact } from "./userContact";
import { loadEventRiders } from "../bandRiders";
import {
  buildBandContacts,
  listManualEventContacts,
  resolveInvoiceContact,
  resolveVenueContact,
} from "./eventContacts";

/**
 * The "Discount Terms" template (any version): ticking it on an invoice means
 * the host got a discount and must credit Arbor Live in their marketing
 * ("Sponsored by Arbor Live"). The portal links them to `/brand`.
 */
export function isDiscountTermsLabel(label: string) {
  return /\bdiscount\s+terms\b/i.test(label);
}

function combineTermsMarkdown(terms: Doc<"invoiceTerms">[]) {
  if (!terms.length) return "";
  if (terms.length === 1) return terms[0].markdown;
  return terms.map((term) => `## ${term.label} (${term.version})\n\n${term.markdown}`).join("\n\n---\n\n");
}

export async function loadInvoiceTerms(
  ctx: QueryCtx | MutationCtx,
  invoice: Pick<Doc<"invoices">, "termsIds" | "termsId">,
) {
  const fallbackSettings = await ctx.db
    .query("invoiceSettings")
    .withIndex("by_key", (q) => q.eq("key", "default"))
    .unique();
  const termsIds = resolveInvoiceTermsIds(invoice);
  if (!termsIds.length) {
    return {
      markdown: fallbackSettings?.termsAndConditionsMarkdown ?? "",
      version: fallbackSettings?.termsVersion ?? "v1",
      requiresSponsorCredit: false,
    };
  }

  const selectedTerms = (
    await Promise.all(termsIds.map((termsId) => ctx.db.get(termsId)))
  ).filter((term): term is Doc<"invoiceTerms"> => term !== null);

  if (!selectedTerms.length) {
    return {
      markdown: fallbackSettings?.termsAndConditionsMarkdown ?? "",
      version: fallbackSettings?.termsVersion ?? "v1",
      requiresSponsorCredit: false,
    };
  }

  return {
    markdown: combineTermsMarkdown(selectedTerms),
    version: selectedTerms.map((term) => term.version).join(", "),
    requiresSponsorCredit: selectedTerms.some((term) => isDiscountTermsLabel(term.label)),
  };
}

export async function loadPublicQuoteView(ctx: QueryCtx, invoice: Doc<"invoices">) {
  const { copy, updatePending, sentNumber } = await loadClientQuoteCopy(ctx, invoice);
  const {
    markdown: globalTermsMarkdown,
    version: globalTermsVersion,
    requiresSponsorCredit,
  } = await loadInvoiceTerms(ctx, { termsIds: copy.terms.ids });
  const combinedTermsMarkdown = copy.terms.additionalMarkdown
    ? `${globalTermsMarkdown}\n\n---\n\n## Additional Terms\n\n${copy.terms.additionalMarkdown}`
    : globalTermsMarkdown;
  const linkedEvents = await listEventsLinkedToInvoice(ctx, invoice._id);
  const linkedEvent = linkedEvents[0] ?? null;
  const paymentProof = await loadPaymentProofState(ctx, invoice, linkedEvent);
  const displayTotals = {
    ...sectionSubtotalsUsd(copy.lines),
    subtotalUsd: copy.subtotalUsd,
    discountAmountUsd: copy.discountAmountUsd,
    totalUsd: copy.totalUsd,
  };
  // An explicit projection. A package line's detail note carries internal
  // pricing (its original rate, the exclusion discount) that must not reach a
  // forwardable quote link, so only the artist estimate note is passed on.
  const displayLineItems = copy.lines.map((line, index) => ({
    _id: `line-${index}`,
    section: line.section,
    rateUsd: line.rateUsd,
    notes: line.notes,
    memberCount: line.memberCount,
    performanceHours: line.performanceHours,
    crewSource: line.crewSource,
    detailNote: line.section === "artist" ? line.detailNote : undefined,
    label: line.label,
    quantity: line.quantity,
    quantityDetail: line.quantityDetail,
    amountUsd: line.amountUsd,
  }));
  const eventIds = linkedEvents.map((event) => event._id);
  const eventScheduleBlocks = linkedEvent
    ? (
        await Promise.all(
          eventIds.map((eventId) =>
            ctx.db
              .query("eventScheduleBlocks")
              .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
              .take(500),
          ),
        )
      ).flat()
    : [];
  const eventShifts = linkedEvent
    ? (
        await Promise.all(
          eventIds.map((eventId) =>
            ctx.db
              .query("eventCrewShifts")
              .withIndex("by_eventId_and_startsAt", (q) => q.eq("eventId", eventId))
              .take(500),
          ),
        )
      ).flat()
    : [];
  const hostDisplays = await Promise.all(
    linkedEvents.map((event) => loadEventHostDisplay(ctx, event)),
  );
  const shiftUserByKey = await findAuthUsersByIds(
    ctx,
    eventShifts
      .map((shift) => shift.userId)
      .filter((value): value is string => Boolean(value?.trim())),
  );

  const events = await Promise.all(
    linkedEvents.map(async (event, index) => {
      const hostDisplay = hostDisplays[index];
      const scheduleBlocks = eventScheduleBlocks.filter((row) => row.eventId === event._id);
      const shifts = eventShifts.filter((row) => row.eventId === event._id);
      const managerContact = event.eventManagerUserId
        ? await resolveUserContact(ctx, event.eventManagerUserId)
        : null;
      const dayOfLeadContact = event.dayOfLeadUserId
        ? await resolveUserContact(ctx, event.dayOfLeadUserId)
        : null;

      const crewRoster: Array<{ name: string; role?: string; email?: string }> = [];
      const seenCrew = new Set<string>();
      for (const shift of shifts) {
        const user = shift.userId ? shiftUserByKey.get(shift.userId) : undefined;
        const name = shift.personName?.trim() || user?.name?.trim();
        if (!name) continue;
        const key = shift.userId?.trim() || name.toLowerCase();
        if (seenCrew.has(key)) continue;
        seenCrew.add(key);
        crewRoster.push({
          name,
          role: shift.role || undefined,
          email: user?.email?.trim().toLowerCase() || undefined,
        });
      }

      const venue = event.venueId ? await ctx.db.get(event.venueId) : null;
      const bandRows = await loadEventRiders(ctx, event._id);
      return {
        id: event._id,
        title: event.title,
        status: event.status,
        venueName: event.venueName,
        eventType: event.eventType,
        host: hostDisplay?.hostLabel,
        additionalHosts: hostDisplay?.additionalHosts ?? [],
        startAt: event.startAt,
        endAt: event.endAt,
        scheduleBlocks,
        contacts: {
          manager: {
            name: managerContact?.name ?? invoice.managerName,
            email: managerContact?.email ?? invoice.managerEmail ?? undefined,
            phone: managerContact?.phone ?? undefined,
          },
          dayOfLead: dayOfLeadContact
            ? {
                name: dayOfLeadContact.name ?? "Assigned",
                email: dayOfLeadContact.email,
                phone: dayOfLeadContact.phone,
              }
            : null,
          /** Venue / host billing / band contacts the client can view but not edit. */
          venue: (await resolveVenueContact(ctx, venue)) ?? null,
          invoice: (await resolveInvoiceContact(ctx, event.hostGroupId)) ?? null,
          bands: buildBandContacts(bandRows),
          /** Additional contacts the client (or staff) can add and remove. */
          manual: await listManualEventContacts(ctx, event._id),
        },
        // Public payload is a projection only. Raw `eventCrewShifts` rows carry
        // internal pay rates and notes, and `eventArtifacts` carry internal
        // files; neither belongs behind a forwardable quote token.
        crewRoster,
        artists: await getEventArtists(ctx, event._id),
      };
    }),
  );

  return {
    invoice: {
      _id: invoice._id,
      invoiceNumber: invoice.invoiceNumber,
      issueDate: invoice.issueDate,
      dueDate: invoice.dueDate,
      managerName: invoice.managerName,
      managerEmail: invoice.managerEmail,
      clientGroupName: invoice.clientGroupName,
      clientContactName: invoice.clientContactName,
      clientEmail: invoice.clientEmail,
      clientPhone: invoice.clientPhone,
      clientAddressLine1: invoice.clientAddressLine1,
      clientAddressLine2: invoice.clientAddressLine2,
      clientCity: invoice.clientCity,
      clientState: invoice.clientState,
      clientPostalCode: invoice.clientPostalCode,
      notes: copy.quoteNotes,
      ...displayTotals,
      clientApprovalStatus: invoice.clientApprovalStatus ?? "pending",
      approvedAt: invoice.approvedAt,
      changesRequestedAt: invoice.changesRequestedAt,
      clientApprovalSignedName: invoice.clientApprovalSignedName,
      clientIsPaymentSubmitter: invoice.clientIsPaymentSubmitter,
      paymentSubmitterName: invoice.paymentSubmitterName,
      paymentSubmitterEmail: invoice.paymentSubmitterEmail,
      termsVersionAccepted: invoice.termsVersionAccepted,
      termsAcceptedAt: invoice.termsAcceptedAt,
      termsIds: copy.terms.ids,
      /** "Discount Terms" is ticked: the host must credit Arbor Live (see /brand). */
      requiresSponsorCredit,
      additionalTermsMarkdown: copy.terms.additionalMarkdown,
      approvedTotalUsd: invoice.approvedTotalUsd,
      /** Set once staff settle the estimate into the final invoice (after the event). */
      billingFinalizedAt: invoice.billingFinalizedAt,
    },
    /** Every version sent, asked about, or approved, newest first. Amounts only; no staff names or ids. */
    revisions: (await listInvoiceRevisions(ctx, invoice._id)).map((revision) => ({
      number: revision.number,
      kind: revision.kind,
      totalUsd: revision.totalUsd,
      lines: revision.lines.map((line) => ({
        section: line.section,
        label: line.label,
        quantity: line.quantity,
        quantityDetail: line.quantityDetail,
        rateUsd: line.rateUsd,
        amountUsd: line.amountUsd,
      })),
      note: revision.note,
      actorName:
        revision.kind === "approved" || revision.kind === "changes_requested" ? revision.actorName : undefined,
      recordedLate: revision.recordedLate,
      createdAt: revision.createdAt,
    })),
    /** Staff have saved changes the client hasn't been sent: approving waits for the new version. */
    updatePending,
    /**
     * The version this page shows, sent back with a decision so the client
     * can't approve one they haven't seen. Null for a quote sent before
     * versions kept a full copy; the total stands in for it then.
     */
    shownVersion: sentNumber,
    lineItems: displayLineItems,
    termsAndConditionsMarkdown: combinedTermsMarkdown,
    termsVersion: globalTermsVersion,
    /** Total artist invoice lines without an assigned band — see each event's per-day count. */
    event: events[0] ?? null,
    events,
    paymentProof,
  };
}

export async function incrementPublicQuoteView(ctx: MutationCtx, invoice: Doc<"invoices">) {
  const now = Date.now();
  await ctx.db.patch(invoice._id, {
    publicQuoteLastOpenedAt: now,
    publicQuoteOpenCount: (invoice.publicQuoteOpenCount ?? 0) + 1,
    updatedAt: now,
  });
}

function normalizeSignedName(raw: string) {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (trimmed.length < 2) appError("QUOTE_SIGN_NAME_REQUIRED", "Type your full name to electronically sign.");
  return trimmed;
}

/**
 * What the client's page showed when they decided. `seenVersion` is null when
 * the page showed a quote with no version. An older tab sends neither field,
 * and is taken at its word.
 */
export type QuoteSeen = { seenVersion?: number | null; seenTotalUsd?: number };

/**
 * Refuse a decision made on a page that showed something else: staff sent a
 * new version, or the total changed, while the client had the quote open.
 */
function assertClientSawThisVersion(
  seen: QuoteSeen,
  shown: { sentNumber: number | null; totalUsd: number },
  thenWhat: string,
) {
  const versionChanged = seen.seenVersion !== undefined && seen.seenVersion !== shown.sentNumber;
  const totalChanged = seen.seenTotalUsd !== undefined && Math.abs(seen.seenTotalUsd - shown.totalUsd) >= 0.005;
  if (versionChanged || totalChanged) {
    appError("QUOTE_VERSION_CHANGED", `We updated this quote while you had it open. Check the new version, then ${thenWhat}.`);
  }
}

export type QuoteApprovalDetails = QuoteSeen & {
  signedName: string;
  clientIsPaymentSubmitter: boolean;
  paymentSubmitterName?: string;
  paymentSubmitterEmail?: string;
};

export async function approveInvoiceQuote(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  details: QuoteApprovalDetails,
) {
  if (invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
  if ((invoice.clientApprovalStatus ?? "pending") !== "pending") {
    appError("QUOTE_DECISION_ALREADY_SUBMITTED", "Quote decision already submitted.");
  }
  // They can only agree to what they were sent and saw, never to edits still in progress.
  const shown = await loadClientQuoteCopy(ctx, invoice);
  assertClientSawThisVersion(details, { sentNumber: shown.sentNumber, totalUsd: shown.copy.totalUsd }, "approve it");
  if (shown.updatePending) {
    appError(
      "QUOTE_UPDATE_PENDING",
      "We're updating this quote. We'll email you the new version to approve.",
    );
  }

  const signedName = normalizeSignedName(details.signedName);
  const clientIsPaymentSubmitter = details.clientIsPaymentSubmitter;
  let paymentSubmitterName: string | undefined;
  let paymentSubmitterEmail: string | undefined;

  if (clientIsPaymentSubmitter) {
    paymentSubmitterName = signedName;
    paymentSubmitterEmail = normalizeFinanceContactEmail(invoice.clientEmail);
  } else {
    paymentSubmitterName = details.paymentSubmitterName?.trim();
    if (!paymentSubmitterName) {
      appError("PAYING_PARTY_NAME_REQUIRED", "Enter the Financial Officer or Paying party name.");
    }
    paymentSubmitterEmail = normalizeFinanceContactEmail(details.paymentSubmitterEmail);
    if (!paymentSubmitterEmail) {
      appError("PAYING_PARTY_EMAIL_REQUIRED", "Enter the Financial Officer or Paying party email.");
    }
  }

  const now = Date.now();
  const fromStatus = invoice.clientApprovalStatus ?? "pending";
  const { version: termsVersion } = await loadInvoiceTerms(ctx, invoice);
  await ctx.db.patch(invoice._id, {
    // A client can approve a standalone quote straight from its public link while
    // it is still `draft` (unlike request-portal quotes, which are finalized when
    // sent). Finalize on approval so it is not left as a draft in the list,
    // payment queue, and revenue analytics.
    status: "finalized",
    clientApprovalStatus: "approved",
    approvedAt: now,
    clientApprovalSignedName: signedName,
    clientIsPaymentSubmitter,
    paymentSubmitterName,
    paymentSubmitterEmail,
    paymentFinanceContactEmail: undefined,
    termsAcceptedAt: now,
    termsVersionAccepted: termsVersion,
    updatedAt: now,
  });
  await recordInvoiceStatusTransition(ctx, invoice._id, fromStatus, "approved", { at: now });
  // Pin exactly what they approved, so later changes are shown against it.
  const approvedSnapshot = await snapshotInvoice(ctx, invoice);
  const { revisionId } = await recordInvoiceRevision(ctx, invoice._id, approvedSnapshot, {
    kind: "approved",
    at: now,
    actorName: signedName,
  });
  await ctx.db.patch(invoice._id, {
    approvedRevisionId: revisionId,
    approvedTotalUsd: approvedSnapshot.totalUsd,
  });
  await syncLinkedEventStatusFromInvoice(ctx, invoice._id, "approved");
  const updatedInvoice = await ctx.db.get(invoice._id);
  if (updatedInvoice) {
    await syncBookingRequestStatusFromInvoice(ctx, updatedInvoice, { at: now });
  }

  if (!clientIsPaymentSubmitter && paymentSubmitterEmail) {
    await schedulePayingPartyAddedEmail(ctx, {
      invoice,
      payingPartyEmail: paymentSubmitterEmail,
      payingPartyName: paymentSubmitterName,
      approvedByName: signedName,
      idempotencySuffix: String(now),
    });
    await markPayingPartyNotified(ctx, invoice._id, paymentSubmitterEmail);
  }

  await scheduleQuoteApprovedEmail(ctx, { invoice: updatedInvoice ?? invoice, approvedAt: now });

  // Every approval path ends here. The summary is a courtesy to the event team,
  // so a scheduling problem must not undo the client's approval.
  try {
    await ctx.scheduler.runAfter(0, internal.bookingSummary.summarizeForInvoice, {
      invoiceId: invoice._id,
    });
  } catch (error) {
    console.error(`[bookingSummary] could not schedule for invoice ${invoice._id}: ${String(error)}`);
  }
}

export async function updateInvoicePaymentContacts(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  args: {
    clientIsPaymentSubmitter?: boolean;
    paymentSubmitterName?: string;
    paymentSubmitterEmail?: string;
  },
) {
  if (invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
  if ((invoice.clientApprovalStatus ?? "pending") !== "approved") {
    appError(
      "PAYMENT_SUBMITTER_REQUIRES_APPROVAL",
      "Payment submitter can be updated after the quote is approved.",
    );
  }

  const patch: Partial<Doc<"invoices">> = {
    updatedAt: Date.now(),
    paymentFinanceContactEmail: undefined,
  };
  const previousPayingPartyEmail = invoice.clientIsPaymentSubmitter
    ? undefined
    : invoice.paymentSubmitterEmail?.trim().toLowerCase();

  if (args.clientIsPaymentSubmitter !== undefined) {
    patch.clientIsPaymentSubmitter = args.clientIsPaymentSubmitter;
    if (args.clientIsPaymentSubmitter) {
      patch.paymentSubmitterName = invoice.clientApprovalSignedName ?? invoice.clientContactName;
      patch.paymentSubmitterEmail = normalizeFinanceContactEmail(invoice.clientEmail);
    } else {
      const name = args.paymentSubmitterName?.trim();
      if (!name) appError("PAYING_PARTY_NAME_REQUIRED", "Enter the Financial Officer or Paying party name.");
      patch.paymentSubmitterName = name;
      patch.paymentSubmitterEmail = normalizeFinanceContactEmail(args.paymentSubmitterEmail);
      if (!patch.paymentSubmitterEmail) {
        appError("PAYING_PARTY_EMAIL_REQUIRED", "Enter the Financial Officer or Paying party email.");
      }
    }
  } else if (args.paymentSubmitterName !== undefined || args.paymentSubmitterEmail !== undefined) {
    if (invoice.clientIsPaymentSubmitter) {
      appError(
        "PAYMENT_SUBMITTER_SELF_EDIT",
        'Check "I will be submitting the payment" to update your own contact details.',
      );
    }
    if (args.paymentSubmitterName !== undefined) {
      const name = args.paymentSubmitterName.trim();
      if (!name) appError("PAYING_PARTY_NAME_REQUIRED", "Enter the Financial Officer or Paying party name.");
      patch.paymentSubmitterName = name;
    }
    if (args.paymentSubmitterEmail !== undefined) {
      patch.paymentSubmitterEmail = normalizeFinanceContactEmail(args.paymentSubmitterEmail);
      if (!patch.paymentSubmitterEmail) {
        appError("PAYING_PARTY_EMAIL_REQUIRED", "Enter the Financial Officer or Paying party email.");
      }
    }
  }

  await ctx.db.patch(invoice._id, patch);

  const nextClientIsPaymentSubmitter = patch.clientIsPaymentSubmitter ?? invoice.clientIsPaymentSubmitter;
  const nextPayingPartyEmail = patch.paymentSubmitterEmail ?? invoice.paymentSubmitterEmail;
  const nextPayingPartyName = patch.paymentSubmitterName ?? invoice.paymentSubmitterName;
  const normalizedNextEmail = nextPayingPartyEmail?.trim().toLowerCase();

  if (
    shouldNotifyPayingParty({
      nextClientIsPaymentSubmitter,
      nextPayingPartyEmail: normalizedNextEmail,
      previousPayingPartyEmail: previousPayingPartyEmail,
      notifiedEmail: invoice.payingPartyNotifiedEmail,
    })
  ) {
    await schedulePayingPartyAddedEmail(ctx, {
      invoice,
      payingPartyEmail: normalizedNextEmail!,
      payingPartyName: nextPayingPartyName,
      approvedByName: invoice.clientApprovalSignedName ?? invoice.clientContactName ?? "The client",
      idempotencySuffix: String(patch.updatedAt),
    });
    await markPayingPartyNotified(ctx, invoice._id, normalizedNextEmail!);
  }
}

export async function requestInvoiceQuoteChanges(
  ctx: MutationCtx,
  invoice: Doc<"invoices">,
  note: string,
  seen: QuoteSeen = {},
) {
  const trimmed = note.trim();
  if (!trimmed) appError("QUOTE_CHANGE_NOTE_REQUIRED", "Please include a note.");
  if (invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
  if ((invoice.clientApprovalStatus ?? "pending") !== "pending") {
    appError("QUOTE_DECISION_ALREADY_SUBMITTED", "Quote decision already submitted.");
  }
  // A request is recorded against the version sent, so it must be about that one.
  const shown = await loadClientQuoteCopy(ctx, invoice);
  assertClientSawThisVersion(seen, { sentNumber: shown.sentNumber, totalUsd: shown.copy.totalUsd }, "send your request");

  const now = Date.now();
  const fromStatus = invoice.clientApprovalStatus ?? "pending";
  await ctx.db.patch(invoice._id, {
    clientApprovalStatus: "changes_requested",
    changesRequestedAt: now,
    clientApprovalNote: trimmed,
    updatedAt: now,
  });
  // Keep the request with the version it was about, so replying never erases it.
  const requestedSnapshot =
    (await latestClientFacingSnapshot(ctx, invoice._id)) ?? (await snapshotInvoice(ctx, invoice));
  await recordInvoiceRevision(ctx, invoice._id, requestedSnapshot, {
    kind: "changes_requested",
    at: now,
    note: trimmed,
    actorName: invoice.clientContactName,
  });
  await recordInvoiceStatusTransition(ctx, invoice._id, fromStatus, "changes_requested", { at: now });
  await syncLinkedEventStatusFromInvoice(ctx, invoice._id, "changes_requested");
  const updated = await ctx.db.get(invoice._id);
  if (updated) {
    await syncBookingRequestStatusFromInvoice(ctx, updated, { at: now });
  }
  await scheduleQuoteChangesRequestedEmail(ctx, {
    invoice,
    changeNote: trimmed,
    requestedAt: now,
  });
}
