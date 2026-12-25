import { describe, expect, it } from "vitest";
import {
  editedGroupFieldLabels,
  editedGroupFields,
  overridesSeriesTemplate,
} from "./eventGroupFields";

describe("editedGroupFields", () => {
  it("a series shares nothing from an edit of a day's own fields", () => {
    const ownFields = {
      notes: "Tonight only",
      additionalInvoiceIds: ["invoice-2"],
      openMicEnabled: true,
      openMicNotes: "Sign up at the door",
      actualTurnout: 80,
      crewCostUsd: 120,
    };
    expect(editedGroupFields("recurring", ownFields)).toEqual([]);
    expect(overridesSeriesTemplate(ownFields)).toBe(false);
    // The booking choice describes the save itself. It is not a field of the event.
    expect(editedGroupFields("recurring", { joinBooking: true })).toEqual([]);
    expect(editedGroupFields("multi_day", { joinBooking: true })).toEqual([]);
    expect(overridesSeriesTemplate({ joinBooking: true })).toBe(false);
  });

  it("a series' occurrences take their settings together without detaching", () => {
    const settings = {
      status: "ready",
      visibility: "internal",
      needsCart: false,
      otPremium: true,
      crewCostBufferPercent: 10,
    };
    expect(editedGroupFields("recurring", settings)).toEqual([
      "status",
      "visibility",
      "needsCart",
      "otPremium",
      "crewCostBufferPercent",
    ]);
    expect(overridesSeriesTemplate(settings)).toBe(false);
    expect(overridesSeriesTemplate({ ...settings, venueId: "venue-1" })).toBe(true);
    expect(editedGroupFields("multi_day", { otPremium: true, crewCostBufferPercent: 5 })).toEqual([]);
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
    expect(editedGroupFieldLabels("recurring", { needsCart: true })).toEqual(["Cart event"]);
  });
});
