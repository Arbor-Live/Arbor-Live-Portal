import { type Infer, v } from "convex/values";
import { asManagerUserIdValidator, sendAsValidator } from "./bookingEmail";

/**
 * The quote as the editor has it. Sending saves the form first, so an unsaved
 * edit is part of the email and has to be part of its preview.
 */
const editorQuoteValue = v.object({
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
);

export type EmailSource = Infer<typeof emailSourceValue>;
export type EditorQuote = Infer<typeof editorQuoteValue>;
