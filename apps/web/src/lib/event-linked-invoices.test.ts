import { describe, expect, it } from "vitest";
import { addLinkedInvoice, makePrimaryInvoice, removeLinkedInvoice } from "@/lib/event-linked-invoices";
import { EMPTY_EVENT_DRAFT, buildEventUpdatePatch } from "@/components/events/workspace/event-draft";

const NO_INVOICES = { primaryInvoiceId: "", additionalInvoiceIds: [] };
const PATCH_OPTIONS = { isAdmin: true, hasOperationsAccess: true, effectivePrimaryHostGroupId: "" };

describe("linking an invoice that already bills another event", () => {
  it("as a day of one booking makes it the event's primary invoice", () => {
    expect(addLinkedInvoice(NO_INVOICES, "inv-1", "day")).toEqual({
      primaryInvoiceId: "inv-1",
      additionalInvoiceIds: [],
    });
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
