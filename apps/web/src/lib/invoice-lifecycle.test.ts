import { describe, expect, it } from "vitest";
import { INVOICE_GROUPS, invoiceLifecycle, lifecycleLabel, lifecycleStatusText } from "./invoice-lifecycle";

const SENT_AT = 1_700_000_000_000;

describe("invoiceLifecycle", () => {
  it("is not sent until the client has the quote", () => {
    expect(invoiceLifecycle({ status: "draft", sentAt: null, clientApprovalStatus: "pending" })).toBe("draft");
    expect(lifecycleLabel("draft")).toBe("Not sent");
  });

  it("awaits approval once sent, whatever the status field says", () => {
    expect(invoiceLifecycle({ status: "finalized", sentAt: SENT_AT, clientApprovalStatus: "pending" })).toBe(
      "awaiting_approval",
    );
    // Shared before sends were recorded: still `draft` in the database.
    expect(invoiceLifecycle({ status: "draft", sentAt: SENT_AT, clientApprovalStatus: "pending" })).toBe(
      "awaiting_approval",
    );
  });

  it("shows a change request on a quote whose status is still draft", () => {
    expect(invoiceLifecycle({ status: "draft", sentAt: SENT_AT, clientApprovalStatus: "changes_requested" })).toBe(
      "changes_requested",
    );
    // Withdrawn with their request still open: the editor's pill says Not sent, and so does the list.
    expect(invoiceLifecycle({ status: "draft", sentAt: null, clientApprovalStatus: "changes_requested" })).toBe(
      "draft",
    );
  });

  it("falls back to the status field when the server doesn't say whether it was sent", () => {
    expect(invoiceLifecycle({ status: "draft", clientApprovalStatus: "pending" })).toBe("draft");
    expect(invoiceLifecycle({ status: "finalized", clientApprovalStatus: "pending" })).toBe("awaiting_approval");
  });

  it("follows the payment stage once approved, and void wins over everything", () => {
    expect(
      invoiceLifecycle({ status: "finalized", sentAt: SENT_AT, clientApprovalStatus: "approved", paymentStatus: "estimate" }),
    ).toBe("estimate");
    expect(
      invoiceLifecycle({ status: "void", sentAt: SENT_AT, clientApprovalStatus: "approved", paymentStatus: "paid" }),
    ).toBe("void");
  });

  it("shows the payment stage of a sent, approved quote, past due and overdue included", () => {
    const approved = { status: "finalized", sentAt: SENT_AT, clientApprovalStatus: "approved" };
    // The current stage is read before the one kept for the previous page.
    expect(invoiceLifecycle({ ...approved, paymentStage: "past_due", paymentStatus: "overdue" })).toBe("past_due");
    expect(invoiceLifecycle({ ...approved, paymentStage: "overdue" })).toBe("overdue");
    expect(lifecycleStatusText("past_due", 12)).toBe("Past due · 12 days");
    expect(lifecycleStatusText("overdue", 31)).toBe("Overdue · 31 days");
    // Shared before sends were recorded, still `draft` in the database: the payment stage still shows.
    expect(invoiceLifecycle({ ...approved, status: "draft", paymentStage: "payment_pending" })).toBe("payment_pending");
  });

  it("puts unsent quotes and change requests under Needs you, sent ones under Waiting", () => {
    const groupOf = (stage: string) => INVOICE_GROUPS.find((group) => (group.stages as string[]).includes(stage))?.id;
    expect(groupOf("draft")).toBe("needs_you");
    expect(groupOf("changes_requested")).toBe("needs_you");
    expect(groupOf("awaiting_approval")).toBe("waiting");
    expect(groupOf("past_due")).toBe("needs_you");
    expect(groupOf("overdue")).toBe("needs_you");
  });
});
