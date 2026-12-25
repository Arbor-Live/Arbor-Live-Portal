import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { syncBookingRequestStatusFromInvoice } from "./bookingRequestStatus";
import { appError } from "./errors";
import { syncLinkedEventStatusFromInvoice } from "./eventStatus";
import { listEventsLinkedToInvoice } from "./invoiceEvents";
import { getEventArtists } from "./eventArtists";
import {
  ARTIST_ESTIMATE_NOTE,
  listPendingArtistLineIds,
  recomputeInvoiceTotalsFromDocumentLines,
  toDocumentLineItem,
} from "./invoiceDocumentBuild";
import { resolveBillableOccurrenceCount } from "./invoiceSeries";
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
  snapshotInvoice,
} from "./invoiceRevisions";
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

function resolveInvoiceTermsIds(invoice: Doc<"invoices">): Id<"invoiceTerms">[] {
  if (invoice.termsIds && invoice.termsIds.length > 0) return invoice.termsIds;
  if (invoice.termsId) return [invoice.termsId];
  return [];
}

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

export async function loadInvoiceTerms(ctx: QueryCtx | MutationCtx, invoice: Doc<"invoices">) {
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
  const lineItems = await ctx.db
    .query("invoiceLineItems")
    .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", invoice._id))
    .take(500);
  const {
    markdown: globalTermsMarkdown,
    version: globalTermsVersion,
    requiresSponsorCredit,
  } = await loadInvoiceTerms(ctx, invoice);
  const combinedTermsMarkdown = invoice.additionalTermsMarkdown
    ? `${globalTermsMarkdown}\n\n---\n\n## Additional Terms\n\n${invoice.additionalTermsMarkdown}`
    : globalTermsMarkdown;
  const linkedEvents = await listEventsLinkedToInvoice(ctx, invoice._id);
  const linkedEvent = linkedEvents[0] ?? null;
  const paymentProof = await loadPaymentProofState(ctx, invoice, linkedEvent);
  const billableOccurrenceCount = await resolveBillableOccurrenceCount(ctx, invoice._id);
  const documentLineItems = lineItems.map((row) => {
    const doc = toDocumentLineItem(row, billableOccurrenceCount);
    return doc;
  });
  const displayTotals = recomputeInvoiceTotalsFromDocumentLines(documentLineItems, {
    discountType: invoice.discountType,
    discountValue: invoice.discountValue,
  });
  const pendingArtistLineIds = await listPendingArtistLineIds(ctx, lineItems);
  // An explicit projection: raw line items carry internal pricing
  // (`packageOriginalRateUsd`, `packageExclusionDiscountUsd`) that must not
  // reach a forwardable quote link.
  const displayLineItems = lineItems.map((row, index) => {
    const doc = documentLineItems[index]!;
    return {
      _id: row._id,
      section: row.section,
      rateUsd: row.rateUsd,
      notes: row.notes,
      memberCount: row.memberCount,
      performanceHours: row.performanceHours,
      crewSource: row.crewSource === "manual" ? ("manual" as const) : undefined,
      detailNote: pendingArtistLineIds.has(row._id) ? ARTIST_ESTIMATE_NOTE : undefined,
      label: doc.label,
      quantity: doc.quantity,
      quantityDetail: doc.quantityDetail,
      amountUsd: doc.amountUsd,
    };
  });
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
      notes: invoice.notes,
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
      termsIds: resolveInvoiceTermsIds(invoice),
      /** "Discount Terms" is ticked: the host must credit Arbor Live (see /brand). */
      requiresSponsorCredit,
      additionalTermsMarkdown: invoice.additionalTermsMarkdown,
      approvedTotalUsd: invoice.approvedTotalUsd,
      /** Set once staff settle the estimate into the final invoice (after the event). */
      billingFinalizedAt: invoice.billingFinalizedAt,
    },
    /** Every version sent, asked about, or approved, newest first. Amounts only; no staff names or ids. */
    revisions: (await listInvoiceRevisions(ctx, invoice._id)).map((revision) => ({
      number: revision.number,
      kind: revision.kind,
      totalUsd: revision.totalUsd,
      lines: revision.lines,
      note: revision.note,
      actorName:
        revision.kind === "approved" || revision.kind === "changes_requested" ? revision.actorName : undefined,
      recordedLate: revision.recordedLate,
      createdAt: revision.createdAt,
    })),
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

export type QuoteApprovalDetails = {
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
) {
  const trimmed = note.trim();
  if (!trimmed) appError("QUOTE_CHANGE_NOTE_REQUIRED", "Please include a note.");
  if (invoice.status === "void") appError("QUOTE_NOT_FOUND", "Quote not found.");
  if ((invoice.clientApprovalStatus ?? "pending") !== "pending") {
    appError("QUOTE_DECISION_ALREADY_SUBMITTED", "Quote decision already submitted.");
  }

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
