import { describe, expect, it } from "vitest";
import {
  baselineAfterSave,
  buildEventUpdatePatch,
  changedDraftKeys,
  EMPTY_EVENT_DRAFT,
  type EventDraft,
} from "@/components/events/workspace/event-draft";
import { localDateTimeInputToMs } from "./crew-availability";
import { groupSpreadLabels } from "./event-series";

const SAVED: EventDraft = {
  ...EMPTY_EVENT_DRAFT,
  title: "Weekly jam",
  startAt: "2027-01-08T18:00",
  endAt: "2027-01-08T21:00",
  invoiceId: "invoice-1",
};
const OPTIONS = {
  isAdmin: true,
  hasOperationsAccess: true,
  effectivePrimaryHostGroupId: "",
  savedAdditionalHostGroupIds: [],
};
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
        openMicEnabled: true,
        openMicNotes: "Sign up at the door",
        additionalInvoiceIds: ["invoice-2"],
      }),
    ).toEqual([]);
  });

  it("lists the settings a series' occurrences can take together", () => {
    expect(
      promptFields(SERIES, {
        status: "ready",
        visibility: "internal",
        needsCart: true,
        otPremium: true,
        crewCostBufferPercent: "10",
      }),
    ).toEqual(["Status", "Visibility", "Cart event", "OT premium", "Crew buffer"]);
    expect(promptFields(SERIES, { needsCart: true })).toEqual(["Cart event"]);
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

  it("picking a co-host as the primary host does not send the co-host list", () => {
    const saved: EventDraft = {
      ...SAVED,
      invoiceId: "",
      hostGroupId: "host-a",
      additionalHostGroupIds: ["host-x", "host-y"],
    };
    const options = {
      ...OPTIONS,
      effectivePrimaryHostGroupId: "host-x",
      savedAdditionalHostGroupIds: saved.additionalHostGroupIds,
    };
    // The host picker also drops the new primary from the draft's co-hosts.
    const promoted: EventDraft = { ...saved, hostGroupId: "host-x", additionalHostGroupIds: ["host-y"] };
    expect(buildEventUpdatePatch(promoted, changedDraftKeys(promoted, saved), options)).toEqual({
      hostGroupId: "host-x",
    });

    const alsoAdded: EventDraft = { ...promoted, additionalHostGroupIds: ["host-y", "host-z"] };
    expect(buildEventUpdatePatch(alsoAdded, changedDraftKeys(alsoAdded, saved), options)).toEqual({
      hostGroupId: "host-x",
      additionalHostGroupIds: ["host-y", "host-z"],
    });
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

describe("buildEventUpdatePatch times", () => {
  it("sends only the time that changed", () => {
    const endMoved: EventDraft = { ...SAVED, endAt: "2027-01-08T22:00" };
    expect(buildEventUpdatePatch(endMoved, changedDraftKeys(endMoved, SAVED), OPTIONS)).toEqual({
      endAt: localDateTimeInputToMs("2027-01-08T22:00"),
    });
    const startMoved: EventDraft = { ...SAVED, startAt: "2027-01-08T17:00" };
    expect(buildEventUpdatePatch(startMoved, changedDraftKeys(startMoved, SAVED), OPTIONS)).toEqual({
      startAt: localDateTimeInputToMs("2027-01-08T17:00"),
    });
  });
});

describe("baselineAfterSave", () => {
  it("moves only the saved keys, so a colleague's newer save is not this user's edit", () => {
    // While the scope prompt was open, a colleague's notes landed in the baseline and the draft.
    const rebasedBaseline: EventDraft = { ...SAVED, notes: "Colleague's note" };
    const savedSnapshot: EventDraft = { ...SAVED, venueId: "venue-1" };
    const draft: EventDraft = { ...savedSnapshot, notes: "Colleague's note" };

    const baseline = baselineAfterSave(rebasedBaseline, savedSnapshot, ["venueId"]);

    expect(baseline).toEqual({ ...SAVED, venueId: "venue-1", notes: "Colleague's note" });
    expect(changedDraftKeys(draft, baseline)).toEqual([]);
  });
});
