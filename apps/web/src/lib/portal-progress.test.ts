import { describe, expect, test } from "vitest";
import { derivePortalNextSteps } from "@/components/public/public-portal-next-steps";
import {
  deriveLifecycleSteps,
  derivePortalPhase,
  type PortalPhase,
  type PortalProgressInput,
} from "./portal-progress";

const base: PortalProgressInput = {
  declined: false,
  finalized: false,
  quoteReady: true,
  approvalStatus: "approved",
  payment: { canSubmit: false, submitted: false, received: false },
  eventEnded: false,
};

const STATES: Array<{ phase: PortalPhase; input: PortalProgressInput }> = [
  { phase: "declined", input: { ...base, declined: true } },
  { phase: "finalized", input: { ...base, finalized: true } },
  { phase: "quote_prep", input: { ...base, quoteReady: false, approvalStatus: "pending" } },
  { phase: "quote_review", input: { ...base, approvalStatus: "pending" } },
  { phase: "changes_requested", input: { ...base, approvalStatus: "changes_requested" } },
  { phase: "payment_pending", input: base },
  {
    phase: "payment_after_event",
    input: { ...base, payment: { ...base.payment, awaitingFinal: true } },
  },
  { phase: "payment_open", input: { ...base, payment: { ...base.payment, canSubmit: true } } },
  {
    phase: "payment_verifying",
    input: { ...base, payment: { ...base.payment, canSubmit: true, submitted: true } },
  },
  { phase: "paid", input: { ...base, payment: { ...base.payment, received: true } } },
];

function summary(input: PortalProgressInput) {
  return deriveLifecycleSteps(input).map(
    (step) => `${step.key}:${step.complete ? "done" : step.active ? "active" : "todo"}`,
  );
}

describe("derivePortalPhase", () => {
  test.each(STATES)("$phase", ({ phase, input }) => {
    expect(derivePortalPhase(input)).toBe(phase);
  });
});

describe("deriveLifecycleSteps", () => {
  test("a declined request ends on the declined step", () => {
    expect(summary(STATES[0]!.input)).toEqual(["declined:done"]);
  });

  test("a voided quote finalizes the request", () => {
    expect(summary(STATES[1]!.input)).toEqual(["submitted:done", "voided:done"]);
  });

  test("while the quote is prepared, preparing is the active step", () => {
    expect(summary(STATES[2]!.input)).toEqual([
      "submitted:done",
      "quote:active",
      "approved:todo",
      "event:todo",
      "payment:todo",
    ]);
  });

  test("a quote waiting on the client is the active step", () => {
    expect(summary(STATES[3]!.input)).toEqual([
      "submitted:done",
      "quote:active",
      "approved:todo",
      "event:todo",
      "payment:todo",
    ]);
    expect(deriveLifecycleSteps(STATES[3]!.input)[1]!.label).toBe("Quote ready for your review");
  });

  test("requested changes make revising the active step and leave approval undone", () => {
    const steps = deriveLifecycleSteps(STATES[4]!.input);
    expect(summary(STATES[4]!.input)).toEqual([
      "submitted:done",
      "quote:done",
      "changes:active",
      "approved:todo",
      "event:todo",
      "payment:todo",
    ]);
    expect(steps.find((step) => step.key === "changes")?.label).toBe(
      "Changes requested, we're revising",
    );
  });

  test("an approved quote moves on to the event, with payment waiting", () => {
    expect(summary(STATES[5]!.input)).toEqual([
      "submitted:done",
      "quote:done",
      "approved:done",
      "event:active",
      "payment:todo",
    ]);
  });

  test("an estimate keeps payment waiting until after the event", () => {
    const steps = deriveLifecycleSteps(STATES[6]!.input);
    expect(steps.at(-1)).toMatchObject({
      label: "Payment opens after the event",
      complete: false,
      active: false,
    });
  });

  test("open and verifying payment make payment active", () => {
    expect(summary(STATES[7]!.input).at(-1)).toBe("payment:active");
    expect(summary(STATES[8]!.input).at(-1)).toBe("payment:active");
    expect(deriveLifecycleSteps(STATES[8]!.input).at(-1)?.label).toBe(
      "Payment submitted, verifying",
    );
  });

  test("a paid quote after the event completes every step", () => {
    const input = { ...STATES[9]!.input, eventEnded: true };
    expect(summary(input)).toEqual([
      "submitted:done",
      "quote:done",
      "approved:done",
      "event:done",
      "payment:done",
    ]);
  });
});

describe("a quote staff are changing after it was sent", () => {
  const updating: PortalProgressInput = { ...base, approvalStatus: "pending", updatePending: true };

  test("is its own phase, and only while the client still has to decide", () => {
    expect(derivePortalPhase(updating)).toBe("quote_updating");
    expect(derivePortalPhase({ ...updating, approvalStatus: "approved" })).toBe("payment_pending");
    expect(derivePortalPhase({ ...updating, approvalStatus: "changes_requested" })).toBe("changes_requested");
    expect(derivePortalPhase({ ...updating, quoteReady: false })).toBe("quote_prep");
  });

  test("keeps the quote step active without asking for a review", () => {
    expect(summary(updating)).toEqual([
      "submitted:done",
      "quote:active",
      "approved:todo",
      "event:todo",
      "payment:todo",
    ]);
    expect(deriveLifecycleSteps(updating)[1]!.label).toBe("Quote being updated");
  });

  test("tells the client an update is on its way, with nothing to approve", () => {
    const [step] = derivePortalNextSteps({ ...updating, feedbackSubmitted: false });
    expect(step).toMatchObject({ key: "quote-updating", tone: "waiting" });
    expect(step?.ctaLabel).toBeUndefined();
  });
});

describe("event and payment steps after the event", () => {
  test("the event step waits for every day of a multi-day booking", () => {
    const input = { ...STATES[5]!.input, eventEnded: true, eventsComplete: false };
    const event = deriveLifecycleSteps(input).find((step) => step.key === "event");
    expect(event).toMatchObject({ label: "Your event", complete: false, active: true });
  });

  test("between days of a multi-day booking the event stays active and payment waits", () => {
    const input = {
      ...STATES[6]!.input,
      eventEnded: true,
      eventsComplete: false,
    };
    const steps = deriveLifecycleSteps(input);
    expect(steps.find((step) => step.key === "event")).toMatchObject({ active: true, complete: false });
    expect(steps.at(-1)).toMatchObject({
      label: "Payment opens after the event",
      active: false,
    });
  });

  test("an unapproved quote never marks the event complete", () => {
    const input = { ...STATES[3]!.input, eventEnded: true, eventsComplete: true };
    const event = deriveLifecycleSteps(input).find((step) => step.key === "event");
    expect(event).toMatchObject({ label: "Your event", complete: false, active: false });
  });

  test("an estimate whose event is over says the final invoice is being prepared", () => {
    const input = {
      ...STATES[6]!.input,
      eventEnded: true,
    };
    const payment = deriveLifecycleSteps(input).at(-1);
    expect(payment).toMatchObject({ label: "Final invoice being prepared", complete: false, active: true });
  });
});

describe("one source for the lifecycle card and the notifications", () => {
  test.each(STATES)("$phase agrees on whether the client is waiting on us", ({ input }) => {
    const waitingOnUs = derivePortalNextSteps({ ...input, feedbackSubmitted: false }).some(
      (step) => step.key === "quote-changes" || step.key === "quote-prep",
    );
    const lifecycleSaysRevising = deriveLifecycleSteps(input).some(
      (step) => (step.key === "changes" || step.key === "quote") && step.active && !step.label.includes("review"),
    );
    expect(lifecycleSaysRevising).toBe(waitingOnUs);
  });
});
