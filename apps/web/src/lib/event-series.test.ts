import { describe, expect, it } from "vitest";
import {
  buildEventUpdatePatch,
  changedDraftKeys,
  EMPTY_EVENT_DRAFT,
  type EventDraft,
} from "@/components/events/workspace/event-draft";
import { groupSpreadLabels } from "./event-series";

const SAVED: EventDraft = {
  ...EMPTY_EVENT_DRAFT,
  title: "Weekly jam",
  startAt: "2027-01-08T18:00",
  endAt: "2027-01-08T21:00",
  invoiceId: "invoice-1",
};
const OPTIONS = { isAdmin: true, hasOperationsAccess: true, effectivePrimaryHostGroupId: "" };
const SERIES = { kind: "recurring" as const, seriesDetached: false };
const BOOKING = { kind: "multi_day" as const, seriesDetached: false };

/** The fields the scope prompt would list for a save of `edits`. Empty skips the prompt. */
function promptFields(group: Parameters<typeof groupSpreadLabels>[0], edits: Partial<EventDraft>) {
  const draft = { ...SAVED, ...edits };
  return groupSpreadLabels(
    group,
    buildEventUpdatePatch(draft, changedDraftKeys(draft, SAVED), OPTIONS),
  );
}

describe("groupSpreadLabels", () => {
  it("skips the scope prompt when a series save only changes the day's own fields", () => {
    expect(
      promptFields(SERIES, {
        notes: "Tonight only",
        status: "ready",
        visibility: "internal",
        needsCart: true,
        otPremium: true,
        crewCostBufferPercent: "10",
        openMicEnabled: true,
        openMicNotes: "Sign up at the door",
        additionalInvoiceIds: ["invoice-2"],
      }),
    ).toEqual([]);
  });

  it("lists what a series save would spread, leaving out the day's own fields", () => {
    expect(
      promptFields(SERIES, {
        venueId: "venue-1",
        managerUserId: "user-1",
        endAt: "2027-01-08T22:00",
        notes: "Tonight only",
      }),
    ).toEqual(["Date and time", "Venue", "Event manager"]);
    expect(promptFields(SERIES, { invoiceId: "invoice-3" })).toEqual(["Invoice"]);
    expect(promptFields(SERIES, { eventType: "Services Only" })).toEqual(["Event type"]);
  });

  it("a fulfillment change does not send or list the event type", () => {
    const saved: EventDraft = { ...SAVED, eventType: "Dry Hire" };
    const draft: EventDraft = { ...saved, rentalFulfillmentMode: "will_call" };
    const patch = buildEventUpdatePatch(draft, changedDraftKeys(draft, saved), OPTIONS);
    expect(patch).toEqual({ rentalFulfillmentMode: "will_call" });
    expect(groupSpreadLabels(SERIES, patch)).toEqual(["Fulfillment"]);
  });

  it("asks on a booking only for what its days share", () => {
    expect(promptFields(BOOKING, { title: "Day 2", notes: "Tonight only" })).toEqual([]);
    expect(promptFields(BOOKING, { status: "ready", venueId: "venue-1" })).toEqual([
      "Venue",
      "Status",
    ]);
  });

  it("never asks on a standalone event or a detached occurrence", () => {
    expect(promptFields(null, { venueId: "venue-1" })).toEqual([]);
    expect(promptFields({ ...SERIES, seriesDetached: true }, { venueId: "venue-1" })).toEqual([]);
  });
});
