import { describe, expect, it } from "vitest";
import {
  addLinkedInvoice,
  bookingQuoteStart,
  makePrimaryInvoice,
  removeLinkedInvoice,
} from "@/lib/event-linked-invoices";
import { EMPTY_EVENT_DRAFT, buildEventUpdatePatch } from "@/components/events/workspace/event-draft";

const NO_INVOICES = { primaryInvoiceId: "", additionalInvoiceIds: [] };
const PATCH_OPTIONS = { isAdmin: true, hasOperationsAccess: true, effectivePrimaryHostGroupId: "" };

describe("linking an invoice that already bills another event", () => {
  it("as a day of one booking makes it the event's primary invoice, and the save carries the choice", () => {
    const links = addLinkedInvoice(NO_INVOICES, "inv-1", "day");
    expect(links).toEqual({ primaryInvoiceId: "inv-1", additionalInvoiceIds: [] });

    const draft = { ...EMPTY_EVENT_DRAFT, invoiceId: "inv-1" };
    expect(buildEventUpdatePatch({ ...draft, bookingInvoiceId: "inv-1" }, ["invoiceId"], PATCH_OPTIONS)).toMatchObject({
      invoiceId: "inv-1",
      joinBooking: true,
    });
    // A choice made for another invoice doesn't carry over to this one.
    expect(
      buildEventUpdatePatch({ ...draft, bookingInvoiceId: "inv-9" }, ["invoiceId"], PATCH_OPTIONS).joinBooking,
    ).toBeUndefined();
  });

  it("as a separate event adds it as an extra invoice and leaves no primary", () => {
    const links = addLinkedInvoice(NO_INVOICES, "inv-1", "extra");
    expect(links).toEqual({ primaryInvoiceId: "", additionalInvoiceIds: ["inv-1"] });

    // Saved as an explicit "no primary", so the server doesn't promote the extra.
    const patch = buildEventUpdatePatch(
      { ...EMPTY_EVENT_DRAFT, invoiceId: links.primaryInvoiceId, additionalInvoiceIds: links.additionalInvoiceIds },
      ["additionalInvoiceIds"],
      PATCH_OPTIONS,
    );
    expect(patch.invoiceId).toBeNull();
    expect(patch.additionalInvoiceIds).toEqual(["inv-1"]);
  });

  it("goes after the primary when the event already has one", () => {
    expect(addLinkedInvoice({ primaryInvoiceId: "inv-1", additionalInvoiceIds: ["inv-2"] }, "inv-3")).toEqual({
      primaryInvoiceId: "inv-1",
      additionalInvoiceIds: ["inv-2", "inv-3"],
    });
  });
});

describe("an extra invoice taking over as primary", () => {
  const links = { primaryInvoiceId: "inv-1", additionalInvoiceIds: ["inv-2", "inv-3"] };

  it("is promoted when the primary is removed and it bills no other event", () => {
    expect(removeLinkedInvoice(links, "inv-1", true)).toEqual({
      primaryInvoiceId: "inv-2",
      additionalInvoiceIds: ["inv-3"],
    });
  });

  it("stays an extra when promoting it would form a booking with another event", () => {
    expect(removeLinkedInvoice(links, "inv-1", false)).toEqual({
      primaryInvoiceId: "",
      additionalInvoiceIds: ["inv-2", "inv-3"],
    });
  });

  it("removes an extra without touching the primary", () => {
    expect(removeLinkedInvoice(links, "inv-3", true)).toEqual({
      primaryInvoiceId: "inv-1",
      additionalInvoiceIds: ["inv-2"],
    });
  });

  it("swaps places with the primary on Make primary, including from no primary", () => {
    expect(makePrimaryInvoice(links, "inv-3")).toEqual({
      primaryInvoiceId: "inv-3",
      additionalInvoiceIds: ["inv-1", "inv-2"],
    });
    expect(makePrimaryInvoice({ primaryInvoiceId: "", additionalInvoiceIds: ["inv-2"] }, "inv-2")).toEqual({
      primaryInvoiceId: "inv-2",
      additionalInvoiceIds: [],
    });
  });
});

describe("how a booking with no live invoice gets its quote", () => {
  const day = (fields: Partial<{ _id: string; status: string; invoiceId: string; sourceEventRequestId: string }>) => ({
    _id: "day-1",
    status: "tentative",
    ...fields,
  });

  it("starts from the first day that isn't cancelled", () => {
    expect(bookingQuoteStart([day({ status: "cancelled" }), day({ _id: "day-2" })], undefined)).toEqual({
      kind: "create",
      eventId: "day-2",
    });
  });

  it("sends staff to the booking request when the days came from one", () => {
    expect(bookingQuoteStart([day({}), day({ _id: "day-2", sourceEventRequestId: "req-1" })], undefined)).toEqual({
      kind: "request",
      requestId: "req-1",
    });
  });

  it("counts a day still on the void invoice as unbilled, and offers nothing when every day is billed elsewhere", () => {
    expect(bookingQuoteStart([day({ invoiceId: "void-1" })], "void-1")).toEqual({ kind: "create", eventId: "day-1" });
    expect(bookingQuoteStart([day({ invoiceId: "other" })], "void-1")).toBeNull();
  });
});
