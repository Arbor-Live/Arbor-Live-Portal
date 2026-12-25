import type { Id } from "../_generated/dataModel";
import {
  bookingRefFromArgs,
  bookingScope,
  clientReplyAddress,
  findThreadForBooking,
  loadBookingParties,
  resolveBookingRefs,
} from "../lib/emailThreads";
import type { Test } from "./setup.helpers";

/**
 * `sendReply` args with what the composer would have shown for the booking
 * right now (`getForRecord.draftScope` and the client's address), as the web
 * app sends them.
 */
export async function withExpected<
  A extends { requestId?: Id<"eventRequests">; invoiceId?: Id<"invoices">; eventId?: Id<"events"> },
>(t: Test, args: A) {
  const expected = await t.run(async (ctx) => {
    const refs = await resolveBookingRefs(ctx, bookingRefFromArgs(args));
    const { request, invoice } = await loadBookingParties(ctx, refs, await findThreadForBooking(ctx, refs));
    return { expectedScope: bookingScope(request, invoice, refs), expectedTo: clientReplyAddress(request, invoice) ?? "" };
  });
  return { ...args, ...expected };
}
