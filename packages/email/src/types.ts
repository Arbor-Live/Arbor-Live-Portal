export type EventEmailProps = {
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  eventUrl: string;
  recipientName?: string;
};

export type SchedulePublishedEmailProps = EventEmailProps & {
  blockSummaries: string[];
};

export type CrewScheduledEmailProps = EventEmailProps & {
  eventLeadName?: string;
  assignmentSummaries: string[];
  fullScheduleSummaries: string[];
  coversEntireEvent: boolean;
};

export type ScheduleIcsEventPayload = {
  uid: string;
  title: string;
  description?: string;
  location?: string;
  startAt: number;
  endAt: number;
  /** Increments per event so calendar clients treat re-sends as updates. */
  sequence?: number;
};

/** Every calendar-invite email carries exactly one event (see `lib/ics.ts`). */
export type CalendarInvitePayload = {
  icsEvent: ScheduleIcsEventPayload;
  timezone: string;
};

export type CrewScheduledEmailPayload = CrewScheduledEmailProps & CalendarInvitePayload;

export type CrewUnscheduledEmailProps = EventEmailProps & {
  eventLeadName?: string;
  previousAssignmentSummaries: string[];
  /** Set when the person keeps other blocks on this event; only these were removed. */
  remainingAssignmentSummaries?: string[];
  /** Cancels the pre-split merged invite; the per-run invites replace it. */
  replacedBySeparateInvites?: boolean;
};

export type CrewUnscheduledEmailPayload = CrewUnscheduledEmailProps & CalendarInvitePayload;

export type BandScheduledEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  /** "Soundcheck" or "Set". */
  slotLabel: string;
  timeRangeLabel: string;
  /** True when this re-sends an invite the member already received. */
  isUpdate: boolean;
  /** The act's other lineup window, e.g. "Set • 9:00 PM – 10:00 PM". */
  otherSlotSummary?: string;
  showUrl: string;
};

export type BandScheduledEmailPayload = BandScheduledEmailProps & CalendarInvitePayload;

export type BandUnscheduledEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  slotLabel: string;
  previousTimeRangeLabel: string;
  showUrl: string;
};

export type BandUnscheduledEmailPayload = BandUnscheduledEmailProps & CalendarInvitePayload;

export type ScheduleReminderEmailProps = EventEmailProps & {
  daysUntilEvent: number;
};

export type UserInviteEmailProps = {
  organizationName: string;
  inviterName: string;
  inviteUrl: string;
  recipientEmail: string;
  isExistingUser: boolean;
  expiresAtLabel: string;
};

export type PasswordResetEmailProps = {
  recipientName?: string;
  resetUrl: string;
};

export type EmailVerificationEmailProps = {
  recipientName?: string;
  verificationUrl: string;
};

export type ChangeEmailConfirmationEmailProps = {
  recipientName?: string;
  newEmail: string;
  confirmUrl: string;
};

export type BookingRequestReceivedEmailProps = {
  recipientName?: string;
  requestNumber: string;
  eventName: string;
  eventDateText: string;
  trackingUrl: string;
};

export type BookingRequestAdminEmailProps = {
  requesterName: string;
  requesterEmail: string;
  requestNumber: string;
  eventName: string;
  eventDateText: string;
  organization?: string;
  reviewUrl: string;
};

export type BookingRequestDeclinedEmailProps = {
  recipientName?: string;
  requestNumber: string;
  eventName?: string;
  eventDateText: string;
  /** What staff chose to tell the client. Plain text; blank lines split paragraphs. */
  clientMessage?: string;
  trackingUrl: string;
};

export type QuoteApprovedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  quoteTotalUsd: number;
  clientContactName?: string;
  clientGroupName?: string;
  invoiceUrl: string;
};

export type PaymentProofRejectedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  note: string;
  portalUrl: string;
};

export type DamageReportAdminEmailProps = {
  reporterName: string;
  itemLabel: string;
  severity: number;
  operabilityLabel: string;
  scopeLabel: string;
  eventTitle?: string;
  notes?: string;
  reportUrl: string;
};

export type CohoGiftCardLowBalanceEmailProps = {
  cardLabel?: string;
  balanceUsd: number;
  thresholdUsd: number;
  dashboardUrl: string;
};

export type GolfCartEventReadyEmailProps = EventEmailProps & {
  /** First setup start → last setup end, when the event has setup sections. */
  setupLabel?: string;
  /** First strike start → last strike end, when the event has strike sections. */
  strikeLabel?: string;
};

export type BookingQuoteReadyEmailProps = {
  recipientName?: string;
  requestNumber: string;
  eventName?: string;
  invoiceNumber: string;
  quoteTotalUsd: number;
  /** Payment is already open (final invoice, or opened early): drop the "don't pay yet" notice. */
  paymentOpen?: boolean;
  trackingUrl: string;
  managerName: string;
  managerEmail?: string;
  managerMessage: string;
  /** Who sent it, when a person did: the sign-off names them. Absent signs as the team. */
  senderName?: string;
};

export type BookingReplyEmailProps = {
  /** The staff member's message, plain text. */
  body: string;
  /** Absent when the sender has no name; the email then signs as Arbor Live alone. */
  senderName?: string;
  /** Request tracker or public quote link, when the booking has one. */
  portalUrl?: string;
  portalLabel?: string;
};

export type QuoteUpdatedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  /** Missing when the client was never sent a version to compare against. */
  previousTotalUsd?: number;
  newTotalUsd: number;
  changeNote?: string;
  /**
   * Why it's back with the client: staff changed the quote they approved,
   * answered the changes they asked for, or revised it on their own. Older
   * queued emails omit it.
   */
  reason?: "approved" | "changes_requested" | "revised";
  /** The client's change request this answers. */
  requestNote?: string;
  portalUrl: string;
  managerName: string;
  managerEmail?: string;
  /** Who sent it, when a person did: the sign-off names them. Absent signs as the team. */
  senderName?: string;
};

export type PaymentProofReminderEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  quoteTotalUsd: number;
  portalUrl: string;
  reminderKind: "first" | "weekly";
  lateFeeUsd: number;
  isOverdue: boolean;
  weeksUntilLateFee: number;
};

export type PaymentProofSubmittedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  quoteTotalUsd: number;
  paymentMethodLabel: string;
  paymentReference: string;
  financeContactEmail?: string;
  portalUrl: string;
  ctaLabel?: string;
  managerName: string;
  managerEmail?: string;
};

export type PayingPartyAddedEmailProps = {
  recipientName?: string;
  approvedByName: string;
  clientGroupName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  quoteTotalUsd: number;
  managerName: string;
  managerEmail?: string;
};

export type QuoteChangesRequestedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  invoiceNumber: string;
  clientContactName?: string;
  clientGroupName?: string;
  changeNote: string;
  invoiceUrl: string;
};

export type BandAssignedEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  roleLabel: string;
  dashboardUrl: string;
};

export type BandEventOnboardingInviteEmailProps = {
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  roleLabel: string;
  portalUrl: string;
};

export type BandOnboardingReminderEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  onboardingUrl: string;
};

export type BandPaymentConfirmationEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  eventDateLabel: string;
  performanceHoursLabel: string;
  pricingMode: "per_member_hourly" | "fixed_total";
  ratePerMemberPerHourUsd?: number;
  totalUsd: number;
  designatedPayeeName: string;
  photoAlbumUrl?: string;
  confirmationToken: string;
  signUrl: string;
};

export type BandPaymentCompletedEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  totalUsd: number;
  servicePaymentNumber: string;
  designatedPayeeName: string;
};

export type BandPaymentPayeeRequiredEmailProps = {
  recipientName?: string;
  bandName: string;
  eventTitle: string;
  venueName?: string;
  eventDateLabel: string;
  payeeSettingsUrl: string;
};

export type OnboardingCompletedEmailProps = {
  crewName: string;
  crewEmail: string;
  studentTypeLabel: string;
  payrollTypeLabel: string;
  hasFederalWorkStudy: boolean;
  hasValidDriversLicense: boolean;
  signatureLegalName: string;
  studentId?: string;
  employmentStartDateLabel?: string;
  otherCampusEmploymentLabel?: string;
  i9ScheduledByFirstDay?: boolean;
  hourlyRateLabel: string;
  dashboardUsersUrl: string;
};

export type OnboardingReminderEmailProps = {
  recipientName?: string;
  onboardingUrl: string;
  incompleteStepCount: number;
};

export type BandApplicationReceivedEmailProps = {
  bandName: string;
  contactName: string;
  contactEmail: string;
  reviewUrl: string;
};

export type BandApplicationDecisionEmailProps = {
  recipientName?: string;
  bandName: string;
  acceptInviteUrl?: string;
  declineReason?: string;
};

export type BandApplicationConfirmationEmailProps = {
  recipientName?: string;
  bandName: string;
};

export type CrewApplicationReceivedEmailProps = {
  applicantName: string;
  applicantEmail: string;
  vertical: string;
  reviewUrl: string;
};

export type CrewApplicationClosedEmailProps = {
  recipientName?: string;
};

export type CrewApplicationConfirmationEmailProps = {
  recipientName?: string;
  vertical?: string;
};

export type CrewTraineeIntroContact = {
  role: "event_manager" | "day_of_lead";
  name: string;
  email: string;
  phone: string;
};

export type CrewTraineeIntroEmailProps = {
  recipientName?: string;
  eventTitle: string;
  dateRangeLabel: string;
  venueName: string;
  venueAddress: string;
  venueGoogleMapsUrl?: string;
  storageClosetLabel: string;
  storageClosetMapsUrl: string;
  callTimeLabel: string;
  contacts: CrewTraineeIntroContact[];
  contactsCollapsed: boolean;
  arborContactEmail: string;
};

export type RentalOutboundPackedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  fulfillmentMode: "delivery" | "will_call";
  itemSummaries: string[];
  eventUrl: string;
};

export type RentalReturnProcessedEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  exceptionItems: Array<{
    label: string;
    assetId?: string;
    status: "missing" | "damaged";
  }>;
  eventUrl: string;
};

export type PostEventAlbumEmailProps = {
  recipientName?: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  /** Immich shared-album link. Omitted when no album could be resolved yet. */
  albumShareUrl?: string;
  /**
   * Client portal link where photos can be viewed and uploaded. Preferred over
   * `albumShareUrl` for clients so uploads register with the portal.
   */
  albumPortalUrl?: string;
  /** In-app event page where internal recipients complete post-event work. */
  eventUrl?: string;
  /** Link to the feedback form on the client's booking request or event portal. */
  feedbackFormUrl?: string;
  /** Link to the internal post-mortem form (day-of leads and event managers). */
  postMortemUrl?: string;
  /** Who the email is for: external client vs day-of lead vs other crew. */
  audience?: "client" | "lead" | "crew";
};

export type EventCommentMentionEmailProps = {
  recipientName?: string;
  authorName: string;
  eventTitle: string;
  venueName?: string;
  dateRangeLabel: string;
  commentSnippet: string;
  eventUrl: string;
};

/** Mention notification for non-event comment threads (damage, booking requests). */
export type CommentMentionEmailProps = {
  recipientName?: string;
  authorName: string;
  /** Human label for the thread's subject, e.g. "Damage report". */
  subjectKindLabel: string;
  subjectTitle: string;
  contextRows: { label: string; value: string }[];
  commentSnippet: string;
  url: string;
  ctaLabel: string;
};

export type EquipmentBorrowRequestAdminEmailProps = {
  requesterName: string;
  requesterEmail: string;
  /** Set when an artist (band / DJ) asked on behalf of their act. */
  requesterOrganizationName?: string;
  /** Missing on requests made before the form asked. */
  usedOffCampus?: boolean;
  requestNumber: string;
  purpose: string;
  dateRangeLabel: string;
  itemSummary: string;
  reviewUrl: string;
};

export type EquipmentBorrowRequestDecidedEmailProps = {
  recipientName?: string;
  requestNumber: string;
  purpose: string;
  dateRangeLabel: string;
  approved: boolean;
  reviewNote?: string;
  requestsUrl: string;
  /** Submitted through a one-time link: `requestsUrl` opens that one request, not the dashboard. */
  viaLink?: boolean;
};

/** One pending-activity group in the weekly digest; rows render as "label • detail". */
export type WeeklyDigestSection = {
  title: string;
  /** Full actionable count; `items` may be truncated for display. */
  totalCount: number;
  items: string[];
};

export type WeeklyDigestEmailProps = {
  recipientName?: string;
  sections: WeeklyDigestSection[];
  dashboardUrl: string;
};

/** One upcoming event in the "This Week at Arbor" newsletter. */
export type ThisWeekEvent = {
  title: string;
  /** e.g. "Fri, May 9 · 7:00 PM" */
  whenLabel: string;
  venueName?: string;
  hostLabel?: string;
  posterImageUrl?: string;
  caption?: string;
  eventUrl: string;
  /** Present when Open Mic is accepting performers for this event. */
  openMicSignupUrl?: string;
};

export type ThisWeekAtArborEmailProps = {
  recipientName?: string;
  /** e.g. "May 5 – May 11" */
  weekLabel: string;
  events: ThisWeekEvent[];
  /** Public events page for the "see everything" CTA. */
  allEventsUrl: string;
  unsubscribeUrl: string;
};

export type ArtistNeedInquiryEmailProps = {
  artistName: string;
  eventTitle: string;
  dateRangeLabel: string;
  venueName?: string;
  artistTypeLabel: string;
  genres?: string;
  message?: string;
  reviewUrl: string;
};
