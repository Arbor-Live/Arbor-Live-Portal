const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;

export type DueBucket = "overdue" | "past_due" | "soon" | "later";

/**
 * Which "Due is" options a Payments row matches. A paid row has nothing left
 * to be due, so it matches none; an estimate that isn't collectable yet is
 * "later".
 */
export function paymentDueBuckets(
  row: { paymentReceivedAt?: number; paymentOpen: boolean; isOverdue: boolean; daysPastDue: number; dueAt: number },
  nowMs: number,
): DueBucket[] {
  if (row.paymentReceivedAt) return [];
  if (!row.paymentOpen) return ["later"];
  if (row.isOverdue) return ["overdue"];
  if (row.daysPastDue > 0) return ["past_due"];
  return [row.dueAt - nowMs <= TWO_WEEKS_MS ? "soon" : "later"];
}
