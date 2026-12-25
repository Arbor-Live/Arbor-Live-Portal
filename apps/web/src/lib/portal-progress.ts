export type PortalApprovalStatus = "pending" | "approved" | "changes_requested";

export type PortalProgressInput = {
  declined: boolean;
  finalized: boolean;
  quoteReady: boolean;
  approvalStatus: PortalApprovalStatus;
  /** Staff are changing a quote the client has: approving waits for the version they send next. */
  updatePending?: boolean;
  payment: {
    canSubmit: boolean;
    submitted: boolean;
    received: boolean;
    /** Approved estimate: payment waits for the final invoice after the event. */
    awaitingFinal?: boolean;
    /** Staff settled the final invoice. */
    final?: boolean;
  };
  eventEnded: boolean;
  /** Every day of the event is over. Defaults to `eventEnded`. */
  eventsComplete?: boolean;
};

/** Where a client's request stands. The notifications and the lifecycle card both read this. */
export type PortalPhase =
  | "declined"
  | "finalized"
  | "quote_prep"
  | "quote_review"
  | "quote_updating"
  | "changes_requested"
  | "payment_pending"
  | "payment_after_event"
  | "payment_open"
  | "payment_verifying"
  | "paid";

export function derivePortalPhase(input: PortalProgressInput): PortalPhase {
  if (input.declined) return "declined";
  if (input.finalized) return "finalized";
  if (!input.quoteReady) return "quote_prep";
  if (input.approvalStatus === "pending") return input.updatePending ? "quote_updating" : "quote_review";
  if (input.approvalStatus === "changes_requested") return "changes_requested";
  if (input.payment.received) return "paid";
  if (input.payment.submitted) return "payment_verifying";
  if (input.payment.awaitingFinal) return "payment_after_event";
  if (input.payment.canSubmit) return "payment_open";
  return "payment_pending";
}

export type LifecycleStep = {
  key: string;
  label: string;
  complete: boolean;
  active: boolean;
};

const PAYMENT_LABEL: Partial<Record<PortalPhase, string>> = {
  payment_pending: "Payment pending",
  payment_after_event: "Payment opens after the event",
  payment_open: "Payment open",
  payment_verifying: "Payment submitted, verifying",
  paid: "Payment received",
};

const APPROVED_PHASES: ReadonlySet<PortalPhase> = new Set([
  "payment_pending",
  "payment_after_event",
  "payment_open",
  "payment_verifying",
  "paid",
]);

/** The lifecycle card's steps, derived from the same phase as the notifications. */
export function deriveLifecycleSteps(input: PortalProgressInput): LifecycleStep[] {
  const phase = derivePortalPhase(input);
  if (phase === "declined") {
    return [{ key: "declined", label: "Request declined", complete: true, active: true }];
  }
  if (phase === "finalized") {
    return [
      { key: "submitted", label: "Request received", complete: true, active: false },
      { key: "voided", label: "Quote voided — request finalized", complete: true, active: true },
    ];
  }

  const approved = APPROVED_PHASES.has(phase);
  const eventDone = approved && (input.eventsComplete ?? input.eventEnded);
  const awaitingFinalInvoice = phase === "payment_after_event" && eventDone;
  const withClient = phase === "quote_prep" || phase === "quote_review" || phase === "quote_updating";
  const steps: LifecycleStep[] = [
    { key: "submitted", label: "Request received", complete: true, active: false },
    {
      key: "quote",
      label:
        phase === "quote_prep"
          ? "Quote being prepared"
          : phase === "quote_updating"
            ? "Quote being updated"
            : "Quote ready for your review",
      complete: !withClient,
      active: withClient,
    },
  ];
  if (phase === "changes_requested") {
    steps.push({
      key: "changes",
      label: "Changes requested, we're revising",
      complete: false,
      active: true,
    });
  }
  steps.push(
    {
      key: "approved",
      label: "Quote approved — logistics planning",
      complete: approved,
      active: false,
    },
    {
      key: "event",
      label: eventDone ? "Event complete" : "Your event",
      complete: eventDone,
      active: approved && !eventDone,
    },
    {
      key: "payment",
      label: awaitingFinalInvoice ? "Final invoice being prepared" : (PAYMENT_LABEL[phase] ?? "Payment"),
      complete: phase === "paid",
      active: phase === "payment_open" || phase === "payment_verifying" || awaitingFinalInvoice,
    },
  );
  return steps;
}
