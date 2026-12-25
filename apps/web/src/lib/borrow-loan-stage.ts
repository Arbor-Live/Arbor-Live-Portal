export type BorrowRequestStatus = "submitted" | "approved" | "rejected" | "cancelled";

/** What a request shows: its review status, refined once the gear is out. */
export type BorrowStage = BorrowRequestStatus | "picked_up" | "returned" | "overdue";

type StageInput = {
  status: string;
  endAt: number;
  /** The linked rental's own end, which staff may have moved since the request. */
  returnDueAt?: number;
  /** When the linked rental's pickup was completed. */
  pickedUpAt?: number;
  /** When its return was completed. */
  returnedAt?: number;
};

/**
 * An approved request follows the Dry Rental it booked: Picked up once the
 * pickup is processed, Returned once the return is, Overdue when it's picked
 * up and still out after the return date. Without scans it stays Approved.
 */
export function borrowStage(request: StageInput, nowMs: number): BorrowStage {
  if (request.status !== "approved") return request.status as BorrowRequestStatus;
  if (request.returnedAt !== undefined) return "returned";
  if (request.pickedUpAt === undefined) return "approved";
  return (request.returnDueAt ?? request.endAt) < nowMs ? "overdue" : "picked_up";
}
