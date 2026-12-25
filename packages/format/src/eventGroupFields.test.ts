import { describe, expect, it } from "vitest";
import { editedGroupFieldLabels, editedGroupFields } from "./eventGroupFields";

describe("editedGroupFields", () => {
  it("a series shares nothing from an edit of a day's own fields", () => {
    const ownFields = {
      notes: "Tonight only",
      status: "ready",
      visibility: "internal",
      additionalInvoiceIds: ["invoice-2"],
      needsCart: true,
      otPremium: true,
      crewCostBufferPercent: 10,
      openMicEnabled: true,
      openMicNotes: "Sign up at the door",
      actualTurnout: 80,
      crewCostUsd: 120,
    };
    expect(editedGroupFields("recurring", ownFields)).toEqual([]);
  });

  it("a series shares its template fields, times and invoice", () => {
    expect(
      editedGroupFields("recurring", {
        title: "Weekly jam",
        startAt: 1,
        endAt: 2,
        otherCostUsd: 40,
        invoiceId: null,
        notes: "Tonight only",
      }),
    ).toEqual(["title", "otherCostUsd", "startAt", "endAt", "hostGroupId", "host", "invoiceId"]);
  });

  it("a booking's days keep their own title, times and costs but move together on status", () => {
    expect(
      editedGroupFields("multi_day", {
        title: "Day 2",
        startAt: 1,
        externalRentalsCostUsd: 40,
        notes: "Tonight only",
      }),
    ).toEqual([]);
    expect(editedGroupFields("multi_day", { status: "ready", needsCart: false })).toEqual([
      "status",
      "needsCart",
    ]);
  });

  it("names that follow a link, and fulfillment that follows the type, count as edited too", () => {
    expect(editedGroupFields("recurring", { venueId: null, hostGroupId: "group-1" })).toEqual([
      "venueId",
      "venueName",
      "hostGroupId",
      "host",
    ]);
    expect(editedGroupFields("multi_day", { eventType: "Dry Rental" })).toEqual([
      "eventType",
      "rentalFulfillmentMode",
    ]);
    expect(editedGroupFields("multi_day", { invoiceId: "invoice-2" })).toEqual([
      "hostGroupId",
      "host",
      "invoiceId",
    ]);
  });

  it("ignores untouched fields", () => {
    expect(editedGroupFields("recurring", { venueId: undefined, title: undefined })).toEqual([]);
  });
});

describe("editedGroupFieldLabels", () => {
  it("lists each edited field once, in plain words", () => {
    expect(
      editedGroupFieldLabels("recurring", {
        startAt: 1,
        endAt: 2,
        venueId: "venue-1",
        eventManagerUserId: "",
        notes: "Tonight only",
      }),
    ).toEqual(["Date and time", "Venue", "Event manager"]);
  });
});
