import type { Tone } from "@/components/page-header";

export type BorrowStatus = "submitted" | "approved" | "rejected" | "cancelled";

export const BORROW_STATUS_LABELS: Record<BorrowStatus, string> = {
  submitted: "Pending review",
  approved: "Approved",
  rejected: "Not approved",
  cancelled: "Cancelled",
};

export const BORROW_STATUS_TONES: Record<BorrowStatus, Tone> = {
  submitted: "amber",
  approved: "emerald",
  rejected: "rose",
  cancelled: "neutral",
};

export function borrowStatusLabel(status: string) {
  return BORROW_STATUS_LABELS[status as BorrowStatus] ?? status;
}

export function borrowStatusTone(status: string): Tone {
  return BORROW_STATUS_TONES[status as BorrowStatus] ?? "neutral";
}
