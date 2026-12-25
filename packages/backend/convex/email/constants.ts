import {
  formatDateTime,
  formatDateTimeRange,
  pacificDateKey,
  PORTAL_TIMEZONE,
} from "@arbor/format";

export const EMAIL_FROM =
  process.env.EMAIL_FROM ?? "Arbor Notifications <noreply@arbor.st>";

/**
 * Address client booking emails come from and are replied to. The display name
 * is added per booking (`lib/bookingEmail.ts`). Replies reach the portal because
 * the booking's own address sits on the receiving domain.
 */
export const BOOKINGS_EMAIL_FROM = process.env.BOOKINGS_EMAIL_FROM ?? "bookings@arbor.st";

export const PAYMENTS_EMAIL_FROM =
  process.env.PAYMENTS_EMAIL_FROM ?? "Arbor Live — Financial Manager <payments@arbor.st>";

export const BAND_PAYMENTS_CC_EMAIL =
  process.env.BAND_PAYMENTS_CC_EMAIL ?? "arborlive@stanford.edu";

/** Arbor Live's shared inbox, the public contact address. */
export const ARBOR_CONTACT_EMAIL = "arborlive@stanford.edu";

/** Copied on every client booking email; empty copies no shared inbox. */
export const BOOKING_CC_EMAIL = process.env.BOOKING_CC_EMAIL ?? ARBOR_CONTACT_EMAIL;

function parseEmailAddress(from: string) {
  const match = from.match(/<([^>]+)>/);
  if (match) return match[1]!.trim().toLowerCase();
  return from.trim().toLowerCase();
}

export const ORGANIZER_EMAIL =
  process.env.ORGANIZER_EMAIL ?? parseEmailAddress(EMAIL_FROM);

export const SITE_URL = process.env.SITE_URL ?? "http://localhost:3000";

export const EVENT_TIMEZONE = PORTAL_TIMEZONE;

export type EmailTemplate =
  | "event_cancelled"
  | "schedule_published"
  | "crew_scheduled"
  | "crew_unscheduled"
  | "schedule_reminder"
  | "user_invite"
  | "password_reset"
  | "email_verification"
  | "change_email_confirmation"
  | "booking_request_received"
  | "booking_request_admin"
  | "booking_quote_ready"
  | "booking_reply"
  | "payment_proof_reminder"
  | "payment_proof_submitted"
  | "paying_party_added"
  | "quote_changes_requested"
  | "quote_updated"
  | "band_assigned"
  | "band_scheduled"
  | "band_unscheduled"
  | "band_event_onboarding_invite"
  | "band_onboarding_reminder"
  | "band_payment_confirmation"
  | "band_payment_completed"
  | "band_payment_payee_required"
  | "onboarding_completed"
  | "onboarding_reminder"
  | "band_application_received"
  | "band_application_approved"
  | "band_application_declined"
  | "band_application_confirmation"
  | "crew_application_received"
  | "crew_application_closed"
  | "crew_application_confirmation"
  | "crew_trainee_intro"
  | "rental_outbound_packed"
  | "rental_return_processed"
  | "post_event_album"
  | "event_comment_mention"
  | "comment_mention"
  | "equipment_borrow_request_admin"
  | "equipment_borrow_request_decided"
  | "booking_request_declined"
  | "quote_approved"
  | "payment_proof_rejected"
  | "damage_report_admin"
  | "coho_gift_card_low_balance"
  | "golf_cart_event_ready"
  | "artist_need_inquiry"
  | "weekly_digest"
  | "this_week_at_arbor";

export function eventDashboardUrl(eventId: string) {
  return `${SITE_URL}/dashboard/events/${eventId}`;
}

/** Deep link to the event editor's Artists tab. */
export function eventArtistsUrl(eventId: string) {
  return `${SITE_URL}/dashboard/events/${eventId}/artists`;
}

export function invoiceDashboardUrl(invoiceId: string) {
  return `${SITE_URL}/dashboard/ops-center/invoices/${invoiceId}`;
}

/** Deep link that opens the damage queue with the report's detail sheet open. */
export function damageReportUrl(reportId: string) {
  return `${SITE_URL}/dashboard/inventory/damage?report=${encodeURIComponent(reportId)}`;
}

export function formatEventDateRange(
  startAt: number,
  endAt: number,
  timezone: string = EVENT_TIMEZONE,
) {
  return formatDateTimeRange(startAt, endAt, timezone);
}

export function inviteAcceptUrl(token: string) {
  return `${SITE_URL}/accept-invite?token=${encodeURIComponent(token)}`;
}

export function signInUrl(email?: string, callbackPath?: string) {
  const params = new URLSearchParams();
  if (email) params.set("email", email);
  if (callbackPath) params.set("redirect", callbackPath);
  const qs = params.toString();
  return qs ? `${SITE_URL}/sign-in?${qs}` : `${SITE_URL}/sign-in`;
}

export function onboardingUrl(
  path: "/onboarding" | "/onboarding/artist" = "/onboarding",
  organizationId?: string,
) {
  const query = organizationId ? `?org=${encodeURIComponent(organizationId)}` : "";
  return `${SITE_URL}${path}${query}`;
}

export function bandApplicationsAdminUrl() {
  return `${SITE_URL}/dashboard/users/artist-applications`;
}

export function crewApplicationsAdminUrl() {
  return `${SITE_URL}/dashboard/users/crew-applications`;
}

export function bookingRequestsAdminUrl(requestId?: string) {
  if (requestId) return `${SITE_URL}/dashboard/ops-center/requests/${requestId}`;
  return `${SITE_URL}/dashboard/ops-center/requests`;
}

export function requestTrackingUrl(token: string) {
  return `${SITE_URL}/request/track/${encodeURIComponent(token)}`;
}

export function equipmentBorrowRequestsUrl() {
  return `${SITE_URL}/dashboard/inventory/borrow-requests`;
}

/** The public page behind a one-time borrow link: the form, then that request's status. */
export function borrowLinkUrl(token: string) {
  return `${SITE_URL}/borrow/${encodeURIComponent(token)}`;
}

export function publicQuoteUrl(token: string) {
  return `${SITE_URL}/event/${encodeURIComponent(token)}`;
}

export function formatInviteExpiry(expiresAt: number, timezone: string = EVENT_TIMEZONE) {
  return formatDateTime(expiresAt, "long", timezone);
}

export function bandDashboardUrl() {
  return `${SITE_URL}/dashboard`;
}

/** Opens the show sheet on the artist home dashboard. */
export function bandShowUrl(eventId: string) {
  return `${SITE_URL}/dashboard?show=${encodeURIComponent(eventId)}`;
}

export function bandPaymentHistoryUrl() {
  return `${SITE_URL}/dashboard/artists/payments`;
}

export function bandPayeeSettingsUrl() {
  return `${SITE_URL}/dashboard/artists/payments#payee`;
}

export function subjectForTemplate(template: EmailTemplate, context: string) {
  switch (template) {
    case "event_cancelled":
      return `Cancelled: ${context}`;
    case "schedule_published":
      return `Schedule published: ${context}`;
    case "crew_scheduled":
      return `You're scheduled: ${context}`;
    case "crew_unscheduled":
      return `Schedule removed: ${context}`;
    case "schedule_reminder":
      return `Schedule needed: ${context}`;
    case "user_invite":
      return `You're invited to ${context}`;
    case "password_reset":
      return "Reset your Arbor Live password";
    case "email_verification":
      return "Verify your Arbor Live email";
    case "change_email_confirmation":
      return "Approve your Arbor Live email change";
    case "booking_request_received":
      return `Request received: ${context}`;
    case "booking_request_admin":
      return `New booking request: ${context}`;
    case "booking_quote_ready":
      return `Your quote is ready: ${context}`;
    case "booking_reply":
      return context;
    case "payment_proof_reminder":
      return `Payment proof needed: ${context}`;
    case "payment_proof_submitted":
      return `Payment proof received: ${context}`;
    case "paying_party_added":
      return `You've been added as the paying party: ${context}`;
    case "quote_changes_requested":
      return `Quote changes requested: ${context}`;
    case "quote_updated":
      return `Your quote was updated: ${context}`;
    case "band_assigned":
      return `You're on the bill: ${context}`;
    case "band_scheduled":
      return `Show time: ${context}`;
    case "band_unscheduled":
      return `Show time removed: ${context}`;
    case "band_event_onboarding_invite":
      return `Finish onboarding for: ${context}`;
    case "band_onboarding_reminder":
      return `Finish onboarding to get paid: ${context}`;
    case "band_payment_confirmation":
      return `Payment ready for your signature: ${context}`;
    case "band_payment_completed":
      return `Artist payment submitted for processing: ${context}`;
    case "band_payment_payee_required":
      return `Payment payee info needed: ${context}`;
    case "onboarding_completed":
      return `Crew onboarding complete: ${context}`;
    case "onboarding_reminder":
      return "Finish your Arbor Live onboarding";
    case "band_application_received":
      return `New artist application: ${context}`;
    case "band_application_approved":
      return `You're approved: ${context}`;
    case "band_application_declined":
      return `Update on your Arbor Live application: ${context}`;
    case "band_application_confirmation":
      return `We got your application: ${context}`;
    case "crew_application_received":
      return `New crew application: ${context}`;
    case "crew_application_closed":
      return `Update on your Arbor Live crew application`;
    case "crew_application_confirmation":
      return `We got your crew application`;
    case "crew_trainee_intro":
      return `You're training with us: ${context}`;
    case "rental_outbound_packed":
      return `Equipment packed: ${context}`;
    case "rental_return_processed":
      return `Return processed: ${context}`;
    case "post_event_album":
      return `Thanks for choosing Arbor Live: ${context}`;
    case "event_comment_mention":
    case "comment_mention":
      return `You were mentioned: ${context}`;
    case "equipment_borrow_request_admin":
      return `New borrow request: ${context}`;
    case "equipment_borrow_request_decided":
      return `Borrow request update: ${context}`;
    case "booking_request_declined":
      return `Update on your request: ${context}`;
    case "quote_approved":
      return `Quote approved: ${context}`;
    case "payment_proof_rejected":
      return `Payment proof needs attention: ${context}`;
    case "damage_report_admin":
      return `New damage report: ${context}`;
    case "coho_gift_card_low_balance":
      return `CoHo gift card is low: ${context}`;
    case "golf_cart_event_ready":
      return `Golf cart needed: ${context}`;
    case "artist_need_inquiry":
      return `Artist requested to perform: ${context}`;
    case "weekly_digest":
      return `Your Arbor Live week: ${context}`;
    case "this_week_at_arbor":
      return context ? `This week at Arbor: ${context}` : "This week at Arbor";
  }
}

export function reminderDayKey(nowMs: number, timezone: string = EVENT_TIMEZONE) {
  return pacificDateKey(nowMs, timezone);
}
