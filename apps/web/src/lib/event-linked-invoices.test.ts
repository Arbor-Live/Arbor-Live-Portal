import { describe, expect, it } from "vitest";
import {
  addLinkedInvoice,
  bookingChoice,
  bookingQuoteStart,
  linkedInvoicesBilling,
  makePrimaryInvoice,
  removeLinkedInvoice,
} from "@/lib/event-linked-invoices";
import { EMPTY_EVENT_DRAFT, buildEventUpdatePatch } from "@/components/events/workspace/event-draft";

const NO_INVOICES = { primaryInvoiceId: "", additionalInvoiceIds: [] };
const PATCH_OPTIONS = {
  isAdmin: true,
  hasOperationsAccess: true,
  effectivePrimaryHostGroupId: "",
  savedAdditionalHostGroupIds: [],
};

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

describe("the booking choice sent with the save", () => {
  it("is sent when the user was asked and chose to bill the events as days", () => {
    expect(bookingChoice({ as: "day", asked: true }, "inv-1")).toBe("inv-1");
  });

  it("is not sent when the invoice billed nobody, so nobody was asked", () => {
    // If another tab links the same invoice first, the server then refuses
    // this save and asks, instead of forming a booking unasked.
    expect(bookingChoice({ as: "day", asked: false }, "inv-1")).toBeUndefined();
  });

  it("is not sent for a separate event", () => {
    expect(bookingChoice({ as: "extra", asked: true }, "inv-1")).toBeUndefined();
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

  it("has staff link a new invoice once a booking request's own quote is void", () => {
    expect(bookingQuoteStart([day({ invoiceId: "void-1", sourceEventRequestId: "req-1" })], "void-1")).toEqual({
      kind: "link",
    });
  });

  it("offers nothing for a cancelled event", () => {
    expect(bookingQuoteStart([day({ status: "cancelled" })], undefined)).toBeNull();
  });

  it("counts a day still on the void invoice as unbilled, and offers nothing when every day is billed elsewhere", () => {
    expect(bookingQuoteStart([day({ invoiceId: "void-1" })], "void-1")).toEqual({ kind: "create", eventId: "day-1" });
    expect(bookingQuoteStart([day({ invoiceId: "other" })], "void-1")).toBeNull();
  });
});

describe("what an event's invoices bill together", () => {
  const quote = { status: "finalized", totalUsd: 1000, artistsSubtotalUsd: 300, externalRentalsSubtotalUsd: 50 };

  it("adds up every invoice, with the part that passes through to artists and rentals", () => {
    expect(linkedInvoicesBilling([quote, { ...quote, status: "draft", totalUsd: 200 }])).toEqual({
      totalUsd: 1200,
      passThroughUsd: 700,
    });
  });

  it("leaves out a void invoice, primary or extra", () => {
    expect(linkedInvoicesBilling([{ ...quote, status: "void" }])).toEqual({ totalUsd: 0, passThroughUsd: 0 });
    expect(linkedInvoicesBilling([{ ...quote, status: "void" }, quote])).toEqual({
      totalUsd: 1000,
      passThroughUsd: 350,
    });
  });
});
