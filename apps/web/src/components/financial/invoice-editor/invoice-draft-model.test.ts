import { describe, expect, it } from "vitest";
import { ARTIST_TBD_VALUE } from "@/components/bands/artist-select";
import { applyCrewDayRates } from "@/lib/invoice-crew-from-event";
import type { Id } from "@/lib/convex-api";
import {
  adoptServerArtistChanges,
  artistRowsForLinkedDays,
  buildInvoiceLineItems,
  crewLineRateUsd,
  emptyDraftLines,
  layoutArtistBill,
  mergeLineupIntoArtistRows,
  pinArtistRowsToDay,
  type ArtistRow,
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
  const context = {
    packageNameById: () => undefined,
    typeLabelById: () => undefined,
    crewRateMode: "normal" as const,
    customCrewRateUsd: "",
    settings: { crewNormalRateUsd: 20 },
  };

  it("saves where each crew line came from, so a reload can tell them apart", () => {
    const lines = {
      ...emptyDraftLines(),
      crewRows: [
        { label: "Setup — Sound (Open slot)", quantity: "3", source: "event" as const },
        { label: "Late strike", quantity: "2", source: "manual" as const },
        { label: "Stage manager", quantity: "4" },
      ],
    };
    expect(buildInvoiceLineItems(lines, context).map((line) => line.crewSource)).toEqual([
      "event",
      "manual",
      "typed",
    ]);
  });

  it("saves an artist line as a plain line once its day left the quote", () => {
    const friday = "event-friday" as Id<"events">;
    const lines = {
      ...emptyDraftLines(),
      artists: [
        row({ label: "The Foos", organizationId: "org-a", rateUsd: "100", eventId: friday, needId: "n1" }),
        row({ label: "The Bars", organizationId: "org-b", rateUsd: "100", eventId: "event-saturday", needId: "n2" }),
      ],
    };
    const saved = buildInvoiceLineItems(lines, { ...context, linkedDayIds: new Set([friday]) });
    expect(saved.map((line) => [line.label, line.eventId, line.needId])).toEqual([
      ["The Foos", friday, "n1"],
      ["The Bars", undefined, undefined],
    ]);
  });
});

describe("artist rows when an event joins or leaves the quote", () => {
  const lineupAct = (fields: Partial<ArtistRow>) =>
    row({ label: "The Foos", organizationId: "org-a", eventId: "friday", needId: "n1", rateUsd: "500", ...fields });

  it("gives a typed act the position it is already booked on, keeping the typed price", () => {
    const typed = row({ label: "The Foos", organizationId: "org-a", rateUsd: "350", opensPosition: true });
    expect(mergeLineupIntoArtistRows([typed], [lineupAct({})])).toEqual([
      { ...typed, needId: "n1", eventId: "friday", opensPosition: undefined },
    ]);
  });

  it("keeps a typed act the lineup doesn't know and adds the acts the quote doesn't bill", () => {
    const guest = row({ label: "Guest DJ", organizationId: "org-guest", rateUsd: "100" });
    expect(mergeLineupIntoArtistRows([guest], [lineupAct({})])).toEqual([guest, lineupAct({})]);
  });

  it("adds nothing for an act whose position already has a line", () => {
    const billed = [lineupAct({ rateUsd: "450" })];
    expect(mergeLineupIntoArtistRows(billed, [lineupAct({})])).toBe(billed);
  });

  it("adds the same act again for a second day it plays", () => {
    const friday = lineupAct({});
    const saturday = lineupAct({ eventId: "saturday", needId: "n2" });
    expect(mergeLineupIntoArtistRows([friday], [friday, saturday])).toEqual([friday, saturday]);
  });

  it("pins rows with no day to the quote's only day before a second day joins", () => {
    const unpinned = row({ label: "The Foos", organizationId: "org-a", needId: "n1" });
    const pinned = row({ label: "The Bars", organizationId: "org-b", eventId: "friday" });
    expect(pinArtistRowsToDay([unpinned, pinned], "friday")).toEqual([{ ...unpinned, eventId: "friday" }, pinned]);
  });

  it("drops a row whose day left while other days remain, and never moves it to one of them", () => {
    const friday = lineupAct({});
    const saturday = lineupAct({ eventId: "saturday", needId: "n2" });
    expect(artistRowsForLinkedDays([friday, saturday], new Set(["friday"]))).toEqual([friday]);
  });

  it("keeps a row as a plain line when the quote's last day left", () => {
    expect(artistRowsForLinkedDays([lineupAct({})], new Set())).toEqual([
      lineupAct({ eventId: undefined, needId: undefined, opensPosition: undefined }),
    ]);
  });

  it("leaves rows alone while every row's day is on the quote", () => {
    const rows = [lineupAct({}), row({ label: "Guest DJ", organizationId: "org-guest" })];
    expect(artistRowsForLinkedDays(rows, new Set(["friday"]))).toBe(rows);
  });
});
