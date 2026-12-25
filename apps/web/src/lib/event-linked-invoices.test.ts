import { describe, expect, it } from "vitest";
import { addLinkedInvoice } from "@/lib/event-linked-invoices";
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
