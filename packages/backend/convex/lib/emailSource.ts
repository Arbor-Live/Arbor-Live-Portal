import { type Infer, v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { asManagerUserIdValidator, sendAsValidator } from "./bookingEmail";
import { bookingRecordArgs } from "./emailThreads";

/**
 * The quote as the editor has it. Sending saves the form first, so an unsaved
 * edit is part of the email and has to be part of its preview.
 */
export const editorQuoteValue = v.object({
  clientEmail: v.optional(v.string()),
  clientContactName: v.optional(v.string()),
  clientGroupName: v.optional(v.string()),
  managerUserId: v.string(),
  managerName: v.string(),
  managerEmail: v.optional(v.string()),
  totalUsd: v.number(),
});

/** The email a composer is writing, by the action that will send it. */
export const emailSourceValue = v.union(
  v.object({
    kind: v.literal("quote"),
    invoiceId: v.id("invoices"),
    editor: v.optional(editorQuoteValue),
    sendAs: sendAsValidator,
    asManagerUserId: asManagerUserIdValidator,
  }),
  v.object({
    kind: v.literal("approved_quote_change"),
    invoiceId: v.id("invoices"),
    editor: editorQuoteValue,
  }),
  v.object({ kind: v.literal("request_decline"), requestId: v.id("eventRequests") }),
  v.object({ kind: v.literal("payment_proof_rejection"), submissionId: v.id("eventPaymentProofSubmissions") }),
  v.object({
    kind: v.literal("borrow_decision"),
    requestId: v.id("equipmentBorrowRequests"),
    approved: v.boolean(),
  }),
  v.object({ kind: v.literal("artist_decline"), applicationId: v.id("bandApplications") }),
  v.object({
    kind: v.literal("booking_reply"),
    ...bookingRecordArgs,
    attachQuote: v.boolean(),
    cc: v.optional(v.array(v.string())),
    sendAs: sendAsValidator,
    asManagerUserId: asManagerUserIdValidator,
  }),
);

export type EmailSource = Infer<typeof emailSourceValue>;
export type EditorQuote = Infer<typeof editorQuoteValue>;

/** The invoice as saving the editor's form (`invoices.updateDraft`) would leave it. A field cleared there is cleared here. */
export function withEditor(invoice: Doc<"invoices">, editor: EditorQuote | undefined): Doc<"invoices"> {
  if (!editor) return invoice;
  return {
    ...invoice,
    clientEmail: editor.clientEmail,
    clientContactName: editor.clientContactName,
    clientGroupName: editor.clientGroupName,
    managerUserId: editor.managerUserId,
    managerName: editor.managerName,
    managerEmail: editor.managerEmail,
    totalUsd: editor.totalUsd,
    // Saving mints a missing quote link, and a request's quote has none. The address itself doesn't matter here.
    publicApprovalToken: invoice.sourceEventRequestId ? undefined : invoice.publicApprovalToken || "new-link",
  };
}
