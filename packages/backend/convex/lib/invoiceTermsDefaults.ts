import type { Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

/**
 * The terms a new quote starts with: every active template marked default,
 * in label order. Undefined when none is, which is how a quote stores "no
 * terms picked".
 */
export async function defaultTermsIds(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"invoiceTerms">[] | undefined> {
  const active = await ctx.db
    .query("invoiceTerms")
    .withIndex("by_active", (q) => q.eq("active", true))
    .take(200);
  const ids = active
    .filter((terms) => terms.isDefault)
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((terms) => terms._id);
  return ids.length ? ids : undefined;
}
