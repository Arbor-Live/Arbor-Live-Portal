import { describe, expect, it } from "vitest";
import { paymentDueBuckets } from "./payment-due-bucket";

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 24, 18, 0, 0);
const open = { paymentOpen: true, isOverdue: false, daysPastDue: 0, dueAt: now + 40 * DAY };

describe("paymentDueBuckets", () => {
  it("matches no Due option for a paid row, however late or soon it was due", () => {
    expect(paymentDueBuckets({ ...open, paymentReceivedAt: now - DAY, dueAt: now + 3 * DAY }, now)).toEqual([]);
    expect(paymentDueBuckets({ ...open, paymentReceivedAt: now - DAY, dueAt: now + 40 * DAY }, now)).toEqual([]);
    expect(
      paymentDueBuckets({ ...open, paymentReceivedAt: now - DAY, isOverdue: true, daysPastDue: 45, dueAt: now - 45 * DAY }, now),
    ).toEqual([]);
  });

  it("buckets unpaid rows by how late they are", () => {
    expect(paymentDueBuckets({ ...open, isOverdue: true, daysPastDue: 31, dueAt: now - 31 * DAY }, now)).toEqual(["overdue"]);
    expect(paymentDueBuckets({ ...open, daysPastDue: 5, dueAt: now - 5 * DAY }, now)).toEqual(["past_due"]);
    expect(paymentDueBuckets({ ...open, dueAt: now + 10 * DAY }, now)).toEqual(["soon"]);
    expect(paymentDueBuckets(open, now)).toEqual(["later"]);
  });

  it("calls an estimate that isn't collectable yet later", () => {
    expect(paymentDueBuckets({ ...open, paymentOpen: false, isOverdue: true, daysPastDue: 40, dueAt: now - 40 * DAY }, now)).toEqual(["later"]);
  });
});
