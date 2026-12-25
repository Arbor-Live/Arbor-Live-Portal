import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

/**
 * Delete a starting file from storage. A file that is already gone is fine:
 * `storage.delete` throws on one, which would block deleting its event or venue.
 */
export async function deleteShowTemplateFile(ctx: MutationCtx, storageId: Id<"_storage">): Promise<void> {
  if (await ctx.db.system.get(storageId)) await ctx.storage.delete(storageId);
}
