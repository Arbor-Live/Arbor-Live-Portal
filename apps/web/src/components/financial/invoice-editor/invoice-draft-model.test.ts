import { describe, expect, it } from "vitest";
import { ARTIST_TBD_VALUE } from "@/components/bands/artist-select";
import { applyCrewDayRates } from "@/lib/invoice-crew-from-event";
import type { Id } from "@/lib/convex-api";
import {
  adoptServerArtistChanges,
  artistRowsFromLineup,
  buildInvoiceLineItems,
  buildInvoicePayload,
  crewLineRateUsd,
  emptyDraftFields,
  emptyDraftLines,
  layoutArtistBill,
  linkFillPending,
  pullListNotOnQuote,
  savedBaselineSignature,
  withDefaultTerms,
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

  it("shows a void quote its own line, though the position no longer lists it", () => {
    expect(layoutArtistBill([{ needId: "headliner" }], [position("headliner")], "void-quote")).toEqual([
      { kind: "line", idx: 0 },
    ]);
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

describe("withDefaultTerms", () => {
  const id = (value: string) => value as Id<"invoiceTerms">;
  const catalog = [
    { _id: id("standard"), isDefault: true },
    { _id: id("discount") },
    { _id: id("cancellation"), isDefault: true },
  ];

  it("starts a blank quote with every default template", () => {
    expect(withDefaultTerms(emptyDraftFields("2026-11-03"), catalog).termsIds).toEqual([
      id("standard"),
      id("cancellation"),
    ]);
  });

  it("leaves terms someone already picked alone", () => {
    const picked = { ...emptyDraftFields("2026-11-03"), termsIds: [id("discount")] };
    expect(withDefaultTerms(picked, catalog)).toBe(picked);
  });

  it("changes nothing when no template is marked default", () => {
    const blank = emptyDraftFields("2026-11-03");
    expect(withDefaultTerms(blank, [{ _id: id("discount") }])).toBe(blank);
  });
});

describe("buildInvoiceLineItems", () => {
  it("saves each crew line with the source it has, and none when it has none", () => {
    const lines = {
      ...emptyDraftLines(),
      crewRows: [
        { label: "Setup — Sound (Open slot)", quantity: "3", source: "event" as const },
        { label: "Late strike", quantity: "2", source: "manual" as const },
        { label: "Stage manager", quantity: "4", source: "typed" as const },
        { label: "Older line", quantity: "1" },
      ],
    };
    const saved = buildInvoiceLineItems(lines, {
      packageNameById: () => undefined,
      typeLabelById: () => undefined,
      crewRateMode: "normal",
      customCrewRateUsd: "",
      settings: { crewNormalRateUsd: 20 },
    });
    expect(saved.map((line) => line.crewSource)).toEqual(["event", "manual", "typed", undefined]);
    expect("crewSource" in saved[3]!).toBe(false);
  });
});

describe("buildInvoicePayload client name", () => {
  const fields = { ...emptyDraftFields("2026-12-25"), managerUserId: "manager", managerName: "Sam Staff" };
  const lineItems = [{ section: "fee" as const, order: 0, label: "Load-in", quantity: 1, rateUsd: 50 }];
  const groups = [{ _id: "g1", name: "Chess Club", type: "vso" as const }];
  const individual = { clientGroupName: "Jane Doe", clientGroupType: "individual" as const };
  const client = (payload: ReturnType<typeof buildInvoicePayload>) => [
    payload?.groupId,
    payload?.clientGroupName,
    payload?.clientGroupType,
  ];

  it("keeps the client a booking request named when the quote has no host", () => {
    expect(client(buildInvoicePayload(fields, lineItems, groups, [], individual))).toEqual([
      undefined,
      "Jane Doe",
      "individual",
    ]);
  });

  it("takes the host staff pick over the stored name", () => {
    expect(client(buildInvoicePayload({ ...fields, groupId: "g1" }, lineItems, groups, [], individual))).toEqual([
      "g1",
      "Chess Club",
      "vso",
    ]);
  });

  it("sends no client when staff clear a stored host, or the quote never named one", () => {
    const hosted = { groupId: "g1", clientGroupName: "Chess Club", clientGroupType: "vso" as const };
    expect(client(buildInvoicePayload(fields, lineItems, groups, [], hosted))).toEqual([undefined, undefined, undefined]);
    expect(client(buildInvoicePayload(fields, lineItems, groups, []))).toEqual([undefined, undefined, undefined]);
  });
});

describe("savedBaselineSignature", () => {
  const payloadSignature = '{"lineItems":[1]}';
  const live = { isVoid: false };

  it("is empty for a quote stored with no lines, so what the link fills in is unsaved", () => {
    expect(savedBaselineSignature({ storedLineCount: 0, ...live, payloadSignature })).toBe("");
  });

  it("is empty and ready for a quote stored with no lines even when no payload can be built yet", () => {
    expect(savedBaselineSignature({ storedLineCount: 0, ...live, payloadSignature: null })).toBe("");
  });

  it("is what the editor rebuilt for a quote with stored lines, as before", () => {
    expect(savedBaselineSignature({ storedLineCount: 3, ...live, payloadSignature })).toBe(payloadSignature);
  });

  it("waits for a payload on a quote with stored lines, as before", () => {
    expect(savedBaselineSignature({ storedLineCount: 3, ...live, payloadSignature: null })).toBeNull();
  });

  it("is what the editor rebuilt for a void quote with no lines, so it never opens as unsaved", () => {
    expect(savedBaselineSignature({ storedLineCount: 0, isVoid: true, payloadSignature })).toBe(payloadSignature);
    expect(savedBaselineSignature({ storedLineCount: 0, isVoid: true, payloadSignature: null })).toBeNull();
  });
});

describe("linkFillPending", () => {
  const fromEvent = { saved: true, storedLineCount: 0, isVoid: false, baselineReady: false };

  it("holds a send while a quote stored with no lines is still loading what its link fills in", () => {
    expect(linkFillPending(fromEvent)).toBe(true);
  });

  it("lets it go once the editor has settled: the filled lines are unsaved, so the send saves them first", () => {
    expect(linkFillPending({ ...fromEvent, baselineReady: true })).toBe(false);
    expect(savedBaselineSignature({ storedLineCount: 0, isVoid: false, payloadSignature: '{"lineItems":[1]}' })).toBe("");
  });

  it("never holds a quote with stored lines, a void one, or one not saved yet", () => {
    expect(linkFillPending({ ...fromEvent, storedLineCount: 2 })).toBe(false);
    expect(linkFillPending({ ...fromEvent, isVoid: true })).toBe(false);
    expect(linkFillPending({ ...fromEvent, saved: false })).toBe(false);
    expect(linkFillPending({ ...fromEvent, storedLineCount: undefined })).toBe(false);
  });
});

describe("artistRowsFromLineup", () => {
  const act = (fields: Partial<LineupAct>): LineupAct => ({
    organizationId: "org-a",
    bandName: "The Foos",
    eventId: "friday",
    needId: "n1",
    price: { pricingMode: "fixed_total", totalUsd: 500 },
    payment: null,
    ...fields,
  });
  const position = (invoiceIds: string[]) => [{ needId: "n1", invoiceIds }];
  const fill = (lineup: LineupAct[], positions = position([])) => artistRowsFromLineup(lineup, positions, "this-quote");

  it("fills an act that holds a priced position nobody else bills, at the booking's price", () => {
    expect(fill([act({})])).toMatchObject([
      { organizationId: "org-a", label: "The Foos", eventId: "friday", needId: "n1", rateUsd: "500", fixedTotal: true },
    ]);
  });

  it("leaves out an act with no position, which saving would seat", () => {
    expect(fill([act({ needId: null })])).toEqual([]);
  });

  it("leaves out an act whose position has no price, so nobody's profile rate becomes the booking", () => {
    expect(fill([act({ price: null })])).toEqual([]);
  });

  it("leaves out an act another invoice already bills, and keeps one only this quote bills", () => {
    expect(fill([act({})], position(["other-quote"]))).toEqual([]);
    expect(fill([act({})], position(["this-quote", "other-quote"]))).toEqual([]);
    expect(fill([act({})], position(["this-quote"]))).toHaveLength(1);
  });

  it("leaves out an act whose unpaid payout is at another amount, which saving would change and unsign", () => {
    expect(fill([act({ payment: { totalUsd: 450, status: "confirmed" } })])).toEqual([]);
  });

  it("fills an act whose payout is at the agreed price, or already paid", () => {
    expect(fill([act({ payment: { totalUsd: 500, status: "confirmed" } })])).toHaveLength(1);
    expect(fill([act({ payment: { totalUsd: 450, status: "paid" } })])).toHaveLength(1);
  });

  it("leaves out an act whose position isn't among the ones read", () => {
    expect(fill([act({})], [])).toEqual([]);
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
