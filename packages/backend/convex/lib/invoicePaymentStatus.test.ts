import { describe, expect, it } from "vitest";
import {
  computeDueStanding,
  computeLateFeeSummary,
  finalizeNeedsNewDueDate,
  getPaymentDueAt,
  invoiceDueEndMs,
  isPaymentOpen,
} from "./invoicePaymentStatus";

describe("invoiceDueEndMs", () => {
  it("returns null when no due date is set", () => {
    expect(invoiceDueEndMs({})).toBeNull();
    expect(invoiceDueEndMs({ dueDate: undefined })).toBeNull();
  });

  it("lands on the midnight after the due day in Pacific", () => {
    // 2026-08-01 is PDT (UTC-7): 9am = 16:00Z, +15h = 2026-08-02T07:00Z.
    expect(invoiceDueEndMs({ dueDate: "2026-08-01" }, "America/Los_Angeles")).toBe(
      Date.UTC(2026, 7, 2, 7, 0, 0),
    );
    // 2026-01-15 is PST (UTC-8): 9am = 17:00Z, +15h = 2026-01-16T08:00Z.
    expect(invoiceDueEndMs({ dueDate: "2026-01-15" }, "America/Los_Angeles")).toBe(
      Date.UTC(2026, 0, 16, 8, 0, 0),
    );
  });
});
describe("getPaymentDueAt", () => {
  const LA = { timezone: "America/Los_Angeles" };
  // 2026-10-31 9am PDT = 16:00Z.
  const oct31 = Date.UTC(2026, 9, 31, 16, 0, 0);

  it("uses the invoice due date even when billing was finalized after it", () => {
    const invoice = {
      dueDate: "2026-10-31",
      clientApprovalStatus: "approved" as const,
      billingFinalizedAt: Date.UTC(2026, 11, 3, 3, 34, 0),
    };
    expect(getPaymentDueAt(invoice, LA)).toBe(oct31);
  });

  it("uses the invoice due date when it is after payment opened", () => {
    const invoice = {
      dueDate: "2026-10-31",
      clientApprovalStatus: "approved" as const,
      billingFinalizedAt: Date.UTC(2026, 9, 1, 0, 0, 0),
    };
    expect(getPaymentDueAt(invoice, LA)).toBe(oct31);
  });

  it("falls back to when payment opened without a due date", () => {
    const finalizedAt = Date.UTC(2026, 11, 3, 3, 34, 0);
    const invoice = { clientApprovalStatus: "approved" as const, billingFinalizedAt: finalizedAt };
    expect(getPaymentDueAt(invoice, LA)).toBe(finalizedAt);
  });
});

describe("computeLateFeeSummary from the invoice due date", () => {
  const dueAt = Date.UTC(2026, 9, 31, 16, 0, 0);
  const DAY = 24 * 60 * 60 * 1000;

  it("charges the first $25 30 days after the due date, then $25 every 30 days", () => {
    expect(computeLateFeeSummary(dueAt, dueAt + 29 * DAY)).toMatchObject({ lateFeeUsd: 0, isOverdue: false });
    expect(computeLateFeeSummary(dueAt, dueAt + 30 * DAY)).toMatchObject({ lateFeeUsd: 25, isOverdue: true });
    expect(computeLateFeeSummary(dueAt, dueAt + 60 * DAY).lateFeeUsd).toBe(50);
  });

  it("counts down to the first fee", () => {
    expect(computeLateFeeSummary(dueAt, dueAt + 16 * DAY).weeksUntilLateFee).toBe(2);
    expect(computeLateFeeSummary(dueAt, dueAt + 30 * DAY).weeksUntilLateFee).toBe(0);
  });
});

describe("finalizeNeedsNewDueDate", () => {
  const LA = "America/Los_Angeles";
  // Oct 31, 2026 ends at midnight PDT = Nov 1 07:00Z.
  const oct31End = Date.UTC(2026, 10, 1, 7, 0, 0);
  const dec3 = Date.UTC(2026, 11, 4, 0, 50, 0);

  it("asks for a new due date when it passed before payment ever opened", () => {
    expect(
      finalizeNeedsNewDueDate({ invoice: { dueDate: "2026-10-31" }, firstFinalizedAt: null, nowMs: dec3, timezone: LA }),
    ).toBe(true);
  });

  it("keeps the due date when payment was open before it (re-finalizing after a discount)", () => {
    expect(
      finalizeNeedsNewDueDate({
        invoice: { dueDate: "2026-10-31" },
        firstFinalizedAt: Date.UTC(2026, 9, 3, 0, 49, 0),
        nowMs: dec3,
        timezone: LA,
      }),
    ).toBe(false);
    expect(
      finalizeNeedsNewDueDate({
        invoice: { dueDate: "2026-10-31", paymentOpenedEarlyAt: oct31End - 1 },
        firstFinalizedAt: null,
        nowMs: dec3,
        timezone: LA,
      }),
    ).toBe(false);
  });

  it("is fine while the due date is still ahead, or when there is none", () => {
    expect(
      finalizeNeedsNewDueDate({ invoice: { dueDate: "2026-10-31" }, firstFinalizedAt: null, nowMs: oct31End - 1, timezone: LA }),
    ).toBe(false);
    expect(finalizeNeedsNewDueDate({ invoice: {}, firstFinalizedAt: null, nowMs: dec3, timezone: LA })).toBe(false);
  });
});

describe("computeDueStanding", () => {
  const LA = { timezone: "America/Los_Angeles" };
  const invoice = {
    dueDate: "2026-10-31",
    clientApprovalStatus: "approved" as const,
    billingFinalizedAt: Date.UTC(2026, 9, 1),
  };
  // Due day 2026-10-31 (PDT) ends 11-01 07:00Z; late fees start 30 days after 9am on the due date.
  const dueEnd = Date.UTC(2026, 10, 1, 7, 0, 0);
  const feesStart = Date.UTC(2026, 9, 31, 16, 0, 0) + 30 * 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;

  it("is not due through the end of the due date", () => {
    expect(computeDueStanding(invoice, LA, dueEnd)).toEqual({ state: "not_due", daysPastDue: 0 });
  });

  it("is past due from the day after the due date: day 1", () => {
    expect(computeDueStanding(invoice, LA, dueEnd + HOUR)).toEqual({ state: "past_due", daysPastDue: 1 });
  });

  it("is still past due, not overdue, on day 29", () => {
    expect(computeDueStanding(invoice, LA, dueEnd + 28 * DAY + HOUR)).toEqual({
      state: "past_due",
      daysPastDue: 29,
    });
  });

  it("turns overdue the moment the first late fee starts: day 30", () => {
    expect(computeDueStanding(invoice, LA, feesStart - 1)).toMatchObject({ state: "past_due" });
    expect(computeLateFeeSummary(Date.UTC(2026, 9, 31, 16, 0, 0), feesStart - 1).lateFeeUsd).toBe(0);
    expect(computeDueStanding(invoice, LA, feesStart)).toEqual({ state: "overdue", daysPastDue: 30 });
    expect(computeLateFeeSummary(Date.UTC(2026, 9, 31, 16, 0, 0), feesStart).lateFeeUsd).toBe(25);
  });

  it("counts calendar days across the fall-back DST day, which has 25 hours", () => {
    // Due 2026-10-31; 2026-11-01 is 25 hours long in Pacific (PDT to PST at 2am).
    const dst = { ...invoice, dueDate: "2026-10-31" };
    // Nov 1 23:30 PST is still day 1: 24.5 hours after the Nov 1 00:00 PDT start.
    expect(computeDueStanding(dst, LA, Date.UTC(2026, 10, 2, 7, 30, 0))).toEqual({ state: "past_due", daysPastDue: 1 });
    // Nov 2 00:30 PST is day 2.
    expect(computeDueStanding(dst, LA, Date.UTC(2026, 10, 2, 8, 30, 0))).toEqual({ state: "past_due", daysPastDue: 2 });
  });

  it("counts calendar days across the spring-forward DST day, which has 23 hours", () => {
    // Due 2026-03-07; 2026-03-08 is 23 hours long in Pacific (PST to PDT at 2am).
    const dst = { ...invoice, dueDate: "2026-03-07", billingFinalizedAt: Date.UTC(2026, 1, 1) };
    // Mar 8 23:30 PDT is day 1; Mar 9 00:30 PDT is day 2.
    expect(computeDueStanding(dst, LA, Date.UTC(2026, 2, 9, 6, 30, 0))).toEqual({ state: "past_due", daysPastDue: 1 });
    expect(computeDueStanding(dst, LA, Date.UTC(2026, 2, 9, 7, 30, 0))).toEqual({ state: "past_due", daysPastDue: 2 });
  });

  it("counts an invoice with no due date from the day payment opened, like one due that day", () => {
    const opened = Date.UTC(2026, 7, 1, 16, 0, 0);
    const noDue = { clientApprovalStatus: "approved" as const, billingFinalizedAt: opened };
    const withDue = { ...noDue, dueDate: "2026-08-01" };
    const atFees = opened + 30 * DAY;
    expect(computeDueStanding(noDue, LA, atFees)).toEqual({ state: "overdue", daysPastDue: 30 });
    expect(computeDueStanding(withDue, LA, atFees)).toEqual({ state: "overdue", daysPastDue: 30 });
    expect(computeDueStanding(noDue, LA, opened + 40 * DAY).daysPastDue).toBe(40);
  });

  it("agrees with the late fee summary everywhere: overdue exactly when a fee is owed", () => {
    const dueAt = Date.UTC(2026, 9, 31, 16, 0, 0);
    for (let hours = 0; hours < 70 * 24; hours += 7) {
      const nowMs = dueAt + hours * HOUR;
      expect(computeDueStanding(invoice, LA, nowMs).state === "overdue").toBe(
        computeLateFeeSummary(dueAt, nowMs).isOverdue,
      );
    }
  });
});

describe("isPaymentOpen", () => {
  it("is closed for an approved estimate and open once finalized, opened early, or proof was submitted", () => {
    const base = { clientApprovalStatus: "approved" as const };
    expect(isPaymentOpen(base, null)).toBe(false);
    expect(isPaymentOpen({ ...base, billingFinalizedAt: 1 }, null)).toBe(true);
    expect(isPaymentOpen({ ...base, paymentOpenedEarlyAt: 1 }, null)).toBe(true);
    expect(isPaymentOpen(base, { status: "active" })).toBe(true);
    expect(isPaymentOpen(base, { status: "invalidated" })).toBe(false);
  });
});
