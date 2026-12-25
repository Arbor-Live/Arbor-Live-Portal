import { v } from "convex/values";
import { internalQuery } from "../_generated/server";
import { requireReplyQuote } from "../lib/emailThreads";
import { buildInvoiceDocumentData, sectionSubtotalsUsd } from "../lib/invoiceDocumentBuild";
import { loadClientQuoteCopy } from "../lib/quoteClientCopy";

const invoiceDocumentValidator = v.object({
  invoice: v.object({
    invoiceNumber: v.string(),
    issueDate: v.string(),
    dueDate: v.optional(v.string()),
    managerName: v.string(),
    managerEmail: v.optional(v.string()),
    clientGroupName: v.optional(v.string()),
    clientContactName: v.optional(v.string()),
    clientEmail: v.optional(v.string()),
    clientPhone: v.optional(v.string()),
    clientApprovalStatus: v.optional(v.string()),
    digitalQuoteUrl: v.optional(v.string()),
    isFinal: v.optional(v.boolean()),
    paymentOpenEarly: v.optional(v.boolean()),
    equipmentSubtotalUsd: v.number(),
    externalRentalsSubtotalUsd: v.number(),
    artistsSubtotalUsd: v.number(),
    crewSubtotalUsd: v.number(),
    feesSubtotalUsd: v.number(),
    subtotalUsd: v.number(),
    discountAmountUsd: v.number(),
    totalUsd: v.number(),
    notes: v.optional(v.string()),
  }),
  lineItems: v.array(
    v.object({
      id: v.string(),
      section: v.string(),
      provider: v.optional(v.string()),
      label: v.string(),
      detailNote: v.optional(v.string()),
      quantity: v.number(),
      quantityDetail: v.optional(v.string()),
      rateUsd: v.number(),
      amountUsd: v.number(),
      memberCount: v.optional(v.number()),
      performanceHours: v.optional(v.number()),
      crewSource: v.optional(v.literal("manual")),
    }),
  ),
});

export const getInvoiceDocument = internalQuery({
  args: {
    invoiceId: v.id("invoices"),
    /**
     * For a PDF that goes to the client (their download, an email attachment):
     * the version they were last sent, not edits staff haven't sent yet. A
     * quote they were never sent has no such version and is built as it stands.
     */
    asClientSees: v.optional(v.boolean()),
    /** Set for a quote attached to a staff reply: throws when it can't go out with it any more. */
    reply: v.optional(v.object({ quoteClientEmail: v.optional(v.string()) })),
  },
  returns: v.union(invoiceDocumentValidator, v.null()),
  handler: async (ctx, args) => {
    if (args.reply) await requireReplyQuote(ctx, { invoiceId: args.invoiceId, ...args.reply });
    const invoice = await ctx.db.get(args.invoiceId);
    if (!invoice || invoice.status === "void") return null;
    const lineItems = await ctx.db
      .query("invoiceLineItems")
      .withIndex("by_invoiceId_and_order", (q) => q.eq("invoiceId", args.invoiceId))
      .take(500);
    const document = await buildInvoiceDocumentData(ctx, invoice, lineItems);
    if (!args.asClientSees) return document;
    const { copy } = await loadClientQuoteCopy(ctx, invoice);
    return {
      invoice: {
        ...document.invoice,
        ...sectionSubtotalsUsd(copy.lines),
        subtotalUsd: copy.subtotalUsd,
        discountAmountUsd: copy.discountAmountUsd,
        totalUsd: copy.totalUsd,
        notes: copy.quoteNotes,
      },
      lineItems: copy.lines.map((line, index) => ({
        id: `line-${index}`,
        section: line.section,
        provider: line.provider,
        label: line.label,
        detailNote: line.detailNote,
        quantity: line.quantity,
        quantityDetail: line.quantityDetail,
        rateUsd: line.rateUsd,
        amountUsd: line.amountUsd,
        memberCount: line.memberCount,
        performanceHours: line.performanceHours,
        crewSource: line.crewSource,
      })),
    };
  },
});
