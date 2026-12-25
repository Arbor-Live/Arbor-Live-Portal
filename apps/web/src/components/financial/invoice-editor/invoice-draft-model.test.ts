import { describe, expect, it } from "vitest";
import { ARTIST_TBD_VALUE } from "@/components/bands/artist-select";
import { applyCrewDayRates } from "@/lib/invoice-crew-from-event";
import {
  adoptServerArtistChanges,
  artistRowsFromLineup,
  buildInvoiceLineItems,
  crewLineRateUsd,
  emptyDraftLines,
  isInvoiceDraftDirty,
  layoutArtistBill,
  pullListNotOnQuote,
  type ArtistRow,
  type LineupAct,
  type ServerArtistLines,
} from "./invoice-draft-model";

function row(partial: Partial<ArtistRow>): ArtistRow {
  return { organizationId: ARTIST_TBD_VALUE, label: "TBD artist", hours: "1", people: "1", rateUsd: "0", ...partial };
}

const UNPRICED = { hours: "1", people: "1", rateUsd: "0" };
const tbd: ServerArtistLines = new Map([["n1", { label: "TBD artist", organizationId: ARTIST_TBD_VALUE, ...UNPRICED }]]);

describe("adoptServerArtistChanges", () => {
  it("follows an act booked on the lineup", () => {
    const after: ServerArtistLines = new Map([["n1", { label: "The Foos", organizationId: "org-a", ...UNPRICED }]]);
    const next = adoptServerArtistChanges([row({ needId: "n1", rateUsd: "50" })], tbd, after);
    expect(next).toEqual([row({ needId: "n1", rateUsd: "50", label: "The Foos", organizationId: "org-a" })]);
  });

  it("drops the link when the position was removed on the event", () => {
    expect(adoptServerArtistChanges([row({ needId: "n1" })], tbd, new Map())).toEqual([row({ needId: undefined })]);
  });

  it("keeps a row the user edited", () => {
    const after: ServerArtistLines = new Map([["n1", { label: "The Foos", organizationId: "org-a", ...UNPRICED }]]);
    const edited = row({ needId: "n1", label: "The Bars", organizationId: "org-b" });
    expect(adoptServerArtistChanges([edited], tbd, after)).toBeNull();
  });

  it("follows a price set on the lineup, unless the user changed the price here", () => {
    const priced = (fields: Partial<ArtistRow>) =>
      new Map([["n1", { label: "The Foos", organizationId: "org-a", hours: "1", people: "5", rateUsd: "90", ...fields }]]);
    const before = priced({});
    const after = priced({ hours: "1", people: "1", rateUsd: "600", fixedTotal: true });
    const clean = row({ needId: "n1", label: "The Foos", organizationId: "org-a", people: "5", rateUsd: "90" });
    expect(adoptServerArtistChanges([clean], before, after)).toEqual([
      { ...clean, people: "1", rateUsd: "600", fixedTotal: true },
    ]);
    expect(adoptServerArtistChanges([{ ...clean, rateUsd: "95" }], before, after)).toBeNull();
  });

  it("follows a booked act even when the price was edited here", () => {
    const before: ServerArtistLines = new Map([
      ["n1", { label: "TBD artist", organizationId: ARTIST_TBD_VALUE, hours: "1", people: "1", rateUsd: "0" }],
    ]);
    const after: ServerArtistLines = new Map([
      ["n1", { label: "The Foos", organizationId: "org-a", hours: "1", people: "1", rateUsd: "0" }],
    ]);
    expect(adoptServerArtistChanges([row({ needId: "n1", rateUsd: "70" })], before, after)).toEqual([
      row({ needId: "n1", rateUsd: "70", label: "The Foos", organizationId: "org-a" }),
    ]);
  });

  it("returns null when nothing changed", () => {
    expect(adoptServerArtistChanges([row({ needId: "n1" }), row({})], tbd, tbd)).toBeNull();
  });
});

describe("layoutArtistBill", () => {
  function position(needId: string, invoiceIds: string[] = []) {
    return {
      eventId: "e1",
      needId,
      label: needId,
      artistTypes: ["band" as const],
      status: "open" as const,
      genres: "",
      invoiceIds,
    };
  }

  it("lays lines and open positions out in bill order, then unplaced lines", () => {
    const items = layoutArtistBill(
      [{ needId: "support" }, {}],
      [position("headliner"), position("support", ["inv"])],
      "inv",
    );
    expect(items.map((item) => (item.kind === "line" ? `line:${item.idx}` : `open:${item.position.needId}`))).toEqual([
      "open:headliner",
      "line:0",
      "line:1",
    ]);
  });

  it("leaves out positions another invoice prices", () => {
    expect(layoutArtistBill([], [position("headliner", ["other"])], "inv")).toEqual([]);
  });

  it("shows a position this quote stopped pricing as open again", () => {
    expect(layoutArtistBill([], [position("headliner", ["inv"])], "inv")).toEqual([
      { kind: "open", position: expect.objectContaining({ needId: "headliner" }) },
    ]);
  });
});

describe("crewLineRateUsd with day rates", () => {
  const settings = { crewNormalRateUsd: 20, crewLeadRateUsd: 22 };
  const row = (hoursTier: "regular" | "past_regular", rateUsd?: string) =>
    ({ label: "Setup → Strike — Crew (Open slot)", quantity: "2", rateUsd, source: "event", hoursTier }) as const;

  it("bills hours past 8 at 1.5× on a normal day", () => {
    const priced = applyCrewDayRates(row("past_regular", "20"), false);
    expect(priced.label).toBe("Setup → Strike — Crew (Open slot) · OT after 8 hrs");
    expect(crewLineRateUsd(priced, "normal", "", settings)).toBe(30);
    expect(crewLineRateUsd(applyCrewDayRates(row("regular", "20"), false), "normal", "", settings)).toBe(20);
  });

  it("bills 1.5× then double time on an OT day, from the mode default when unrated", () => {
    expect(crewLineRateUsd(applyCrewDayRates(row("regular"), true), "normal", "", settings)).toBe(30);
    const dt = applyCrewDayRates(row("past_regular", "22"), true);
    expect(dt.label).toContain("· DT after 8 hrs");
    expect(crewLineRateUsd(dt, "normal", "", settings)).toBe(44);
  });
});

describe("buildInvoiceLineItems", () => {
  it("saves where each crew line came from, so a later link keeps what was typed", () => {
    const lines = {
      ...emptyDraftLines(),
      crewRows: [
        { label: "Setup — Sound (Open slot)", quantity: "3", source: "event" as const },
        { label: "Late strike", quantity: "2", source: "manual" as const },
        { label: "Stage manager", quantity: "4" },
      ],
    };
    const saved = buildInvoiceLineItems(lines, {
      packageNameById: () => undefined,
      typeLabelById: () => undefined,
      crewRateMode: "normal",
      customCrewRateUsd: "",
      settings: { crewNormalRateUsd: 20 },
    });
    expect(saved.map((line) => line.crewSource)).toEqual(["event", "manual", "typed"]);
  });
});

describe("the first save after Create quote", () => {
  const act = (fields: Partial<LineupAct>): LineupAct => ({
    organizationId: "org-a",
    bandName: "The Foos",
    eventId: "friday",
    needId: "n1",
    price: { pricingMode: "fixed_total", totalUsd: 500 },
    hasPayout: true,
    ...fields,
  });
  const profiles = new Map([["org-a", { ratePerHourUsd: 90, memberCount: 5 }]]);
  const restated = (lineup: LineupAct[]) => artistRowsFromLineup(lineup, profiles, { restateOnly: true });

  it("restates an act that is booked, priced and has its payout", () => {
    expect(restated([act({})])).toMatchObject([
      { organizationId: "org-a", label: "The Foos", eventId: "friday", needId: "n1", rateUsd: "500", fixedTotal: true },
    ]);
  });

  it("leaves out an act with no position, which saving would seat", () => {
    expect(restated([act({ needId: null })])).toEqual([]);
  });

  it("leaves out a priced act with no payout, which saving would start", () => {
    expect(restated([act({ hasPayout: false })])).toEqual([]);
  });

  it("gives an unpriced act a $0 row, which leaves its booking unpriced", () => {
    expect(restated([act({ price: null, hasPayout: false })])).toMatchObject([
      { needId: "n1", hours: "1", people: "1", rateUsd: "0" },
    ]);
  });

  it("fills every act, at the profile rate when unpriced, once staff are the ones saving", () => {
    const rows = artistRowsFromLineup(
      [act({ needId: null }), act({ organizationId: "org-a", price: null, hasPayout: false })],
      profiles,
      { restateOnly: false },
    );
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ people: "5", rateUsd: "90" });
  });

  it("counts the first line typed into a quote stored with no lines as unsaved", () => {
    const state = { baselineReady: true, hydrated: true, savedSignature: "" };
    expect(isInvoiceDraftDirty({ ...state, signature: "" })).toBe(false);
    expect(isInvoiceDraftDirty({ ...state, signature: '{"lineItems":[1]}' })).toBe(true);
  });

  it("stays clean when the draft matches what is stored, or before the baseline is known", () => {
    const signature = '{"lineItems":[1]}';
    expect(isInvoiceDraftDirty({ baselineReady: true, hydrated: true, signature, savedSignature: signature })).toBe(false);
    expect(isInvoiceDraftDirty({ baselineReady: false, hydrated: true, signature, savedSignature: "" })).toBe(false);
  });
});

describe("pullListNotOnQuote", () => {
  it("shows while a billed day has gear and the quote bills no equipment, even when only one day has any", () => {
    expect(pullListNotOnQuote({ daysWithPullListGear: 1, equipmentLineCount: 0 })).toBe(true);
    expect(pullListNotOnQuote({ daysWithPullListGear: 2, equipmentLineCount: 0 })).toBe(true);
  });

  it("goes once staff add an equipment line, and never shows without gear", () => {
    expect(pullListNotOnQuote({ daysWithPullListGear: 1, equipmentLineCount: 1 })).toBe(false);
    expect(pullListNotOnQuote({ daysWithPullListGear: 0, equipmentLineCount: 0 })).toBe(false);
  });
});
