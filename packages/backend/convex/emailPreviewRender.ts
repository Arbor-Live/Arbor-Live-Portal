"use node";

import { type Infer, v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./_generated/server";
import { quoteAttachmentFilename } from "./email/quoteAttachment";
import { renderEmailHtml } from "./email/templates";
import { emailSourceValue } from "./lib/emailSource";

const previewValue = v.union(
  v.object({ problem: v.string() }),
  v.object({
    problem: v.null(),
    html: v.string(),
    from: v.string(),
    to: v.string(),
    cc: v.array(v.string()),
    subject: v.string(),
    /** Others who get their own copy, greeted by their own name. */
    others: v.array(v.string()),
    attachment: v.union(v.string(), v.null()),
  }),
);

/**
 * The finished email for "Preview email": the same payload and template the
 * send uses. It queues, sends and stores nothing, and `emailPreviews.draft`
 * asks for the same access as the send.
 */
export const render = action({
  args: { source: emailSourceValue, message: v.string() },
  returns: previewValue,
  handler: async (ctx, args): Promise<Infer<typeof previewValue>> => {
    const draft = await ctx.runQuery(internal.emailPreviews.draft, args);
    if (draft.problem !== null) return { problem: draft.problem };
    const { template, payload, from, to, cc, subject, others } = draft;
    return {
      problem: null,
      html: await renderEmailHtml(template, payload),
      from,
      to,
      cc,
      subject,
      others,
      attachment: quoteAttachmentFilename({ template, payload }),
    };
  },
});
