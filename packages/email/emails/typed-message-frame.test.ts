import { describe, expect, it } from "vitest";
import {
  bandApplicationDeclinedFrame,
  bookingQuoteReadyFrame,
  bookingReplyFrame,
  bookingRequestDeclinedFrame,
  type EmailFrame,
  emailTextToString,
  equipmentBorrowRequestDecidedFrame,
  paymentProofRejectedFrame,
  quoteUpdatedFrame,
} from "@arbor/format";
import {
  renderArtistNeedInquiryEmail,
  renderBandApplicationDeclinedEmail,
  renderBookingQuoteReadyEmail,
  renderBookingReplyEmail,
  renderBookingRequestDeclinedEmail,
  renderDamageReportAdminEmail,
  renderEquipmentBorrowRequestDecidedEmail,
  renderPaymentProofRejectedEmail,
  renderQuoteChangesRequestedEmail,
  renderQuoteUpdatedEmail,
} from "../src/render";
import {
  bookingQuoteReadyPreviewProps,
  quoteChangesRequestedPreviewProps,
  quoteUpdatedPreviewProps,
} from "./_preview-props";

/** Two paragraphs, the first on two lines: what every template has to keep. */
const MESSAGE = "First line\nsecond line\n\nSecond paragraph";

type Block = { kind: "text" | "title" | "button"; text: string };

function textOf(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .trim();
}

/** The email's paragraphs, card titles and buttons, in reading order, without the page footer. */
function blocksOf(html: string): Block[] {
  const blocks = [...html.matchAll(/<(p|h2|a)\b[^>]*>([\s\S]*?)<\/\1>/g)].map(([, tag, inner]): Block => {
    // Only a button is a link with its own label; Outlook spacing around it is markup in comments and entities.
    const text = textOf(inner!).replace(/[\u200a\u200b\u00a0]|&#\d+;|&#x[0-9a-f]+;/gi, "").trim();
    return { kind: tag === "p" ? "text" : tag === "h2" ? "title" : "button", text };
  });
  const footer = blocks.findIndex((block) => block.text.startsWith("Stanford's student-run"));
  expect(footer).toBeGreaterThan(0);
  return blocks.slice(0, footer);
}

const texts = (blocks: Block[]) => blocks.filter((block) => block.kind === "text").map((block) => block.text);
const parts = (blocks: Block[]) => blocks.filter((block) => block.kind !== "text").map((block) => block.text);

function expectFrame(html: string, frame: EmailFrame) {
  const blocks = blocksOf(html);
  const above = [...(frame.greeting ? [frame.greeting] : []), ...frame.above].map(emailTextToString);
  const below = frame.below.map(emailTextToString);
  const signOff = frame.signOff.join("\n");

  if (frame.card) {
    // A note in a details row: one text block after its "Note" label, in the named card.
    const at = blocks.findIndex((block) => block.text === MESSAGE);
    expect(at).toBeGreaterThan(0);
    expect(blocks[at - 1]).toEqual({ kind: "text", text: "Note" });
    expect(parts(blocks.slice(0, at)).at(-1)).toBe(frame.card);
    expect(texts(blocks).slice(0, above.length)).toEqual(above);
    expect(texts(blocks.slice(at + 1)).slice(0, below.length)).toEqual(below);
    expect(parts(blocks.slice(at + 1))).toEqual(frame.parts);
  } else {
    const at = blocks.findIndex((block) => block.text === "First line\nsecond line");
    expect(blocks.slice(0, at)).toEqual(above.map((text) => ({ kind: "text", text })));
    expect(blocks[at + 1]).toEqual({ kind: "text", text: "Second paragraph" });
    const after = blocks.slice(at + 2);
    expect(texts(after.slice(0, below.length))).toEqual(below);
    const signedAt = after.map((block) => block.text).lastIndexOf(signOff);
    expect(parts(after.slice(0, signedAt))).toEqual(frame.parts);
  }
  expect(texts(blocks).at(-1)).toBe(signOff);
}

describe("each email says around the typed text exactly what its composer shows", () => {
  it.each([
    ["signed by a person", { recipientName: "Alex", senderName: "Sam Staff" }],
    ["signed by the team, no name on file", { recipientName: undefined, senderName: undefined }],
  ])("booking quote ready, %s", async (_name, people) => {
    const props = { ...bookingQuoteReadyPreviewProps, ...people, managerEmail: undefined, managerMessage: MESSAGE };
    expectFrame(await renderBookingQuoteReadyEmail(props), bookingQuoteReadyFrame(props));
  });

  it.each([
    ["first send", { reason: "revised" as const, previousTotalUsd: undefined }],
    ["revision", { reason: "revised" as const, previousTotalUsd: 100 }],
    [
      "reply to a change request",
      { reason: "changes_requested" as const, previousTotalUsd: 100, requestNote: "Fewer crew,\nplease & thanks" },
    ],
    ["re-approval", { reason: "approved" as const, previousTotalUsd: 100 }],
    ["queued before reasons existed", { reason: undefined, previousTotalUsd: 100 }],
  ])("quote updated, %s", async (_name, extra) => {
    const props = {
      ...quoteUpdatedPreviewProps,
      ...extra,
      senderName: "Sam Staff",
      managerEmail: undefined,
      changeNote: MESSAGE,
    };
    expectFrame(await renderQuoteUpdatedEmail(props), quoteUpdatedFrame(props));
  });

  it.each([["Sam Staff"], [undefined]])("reply from %s", async (senderName) => {
    const props = { body: MESSAGE, senderName };
    expectFrame(await renderBookingReplyEmail(props), bookingReplyFrame(props));
  });

  it("request declined", async () => {
    const props = {
      recipientName: "Alex",
      requestNumber: "ALREQ-4K8Z2NP",
      eventName: "Rock & Roll Night",
      eventDateText: "Saturday, Apr 12, 2026",
      clientMessage: MESSAGE,
      trackingUrl: "http://localhost:3000/request/track/demo",
    };
    expectFrame(await renderBookingRequestDeclinedEmail(props), bookingRequestDeclinedFrame(props));
  });

  it("payment proof rejected", async () => {
    const props = {
      recipientName: "Alex Rivera",
      eventTitle: "Spring Concert",
      dateRangeLabel: "Saturday",
      invoiceNumber: "ALINV-4K8Z2NP",
      note: MESSAGE,
      portalUrl: "http://localhost:3000/event/demo",
    };
    expectFrame(await renderPaymentProofRejectedEmail(props), paymentProofRejectedFrame(props));
  });

  it.each([
    [true, false],
    [true, true],
    [false, true],
  ])("borrow request decided, approved %s, through a link %s", async (approved, viaLink) => {
    const props = {
      recipientName: "Alex Rivera",
      requestNumber: "ALBRW-4K8Z2NP",
      purpose: "Club mixer",
      dateRangeLabel: "Friday",
      approved,
      reviewNote: MESSAGE,
      requestsUrl: "http://localhost:3000/borrow/demo",
      viaLink,
    };
    expectFrame(await renderEquipmentBorrowRequestDecidedEmail(props), equipmentBorrowRequestDecidedFrame(props));
  });

  it("artist application declined", async () => {
    const props = { recipientName: "Alex", bandName: "The Redwoods", declineReason: MESSAGE };
    expectFrame(await renderBandApplicationDeclinedEmail(props), bandApplicationDeclinedFrame(props));
  });
});

it("keeps line breaks in what a client, artist or crew member wrote to staff", async () => {
  const emails = await Promise.all([
    renderQuoteChangesRequestedEmail({ ...quoteChangesRequestedPreviewProps, changeNote: MESSAGE }),
    renderDamageReportAdminEmail({
      reporterName: "Alex",
      itemLabel: "SM58",
      severity: 4,
      operabilityLabel: "Needs repair",
      scopeLabel: "This asset only",
      notes: MESSAGE,
      reportUrl: "http://localhost:3000/dashboard/inventory/damage?report=demo",
    }),
  ]);
  for (const html of emails) expect(texts(blocksOf(html))).toContain(MESSAGE);
  const inquiry = await renderArtistNeedInquiryEmail({
    artistName: "The Redwoods",
    eventTitle: "Jazz Night",
    dateRangeLabel: "Friday",
    artistTypeLabel: "Live band",
    message: MESSAGE,
    reviewUrl: "http://localhost:3000/dashboard/events/abc/artists",
  });
  expect(texts(blocksOf(inquiry))).toContain(`“${MESSAGE}”`);
});

it("does not put quotation marks around what staff wrote", async () => {
  const html = await renderQuoteUpdatedEmail({ ...quoteUpdatedPreviewProps, changeNote: "Added two crew." });
  expect(texts(blocksOf(html))).toContain("Added two crew.");
});

it("says once that the quote PDF is attached", async () => {
  const html = await renderBookingQuoteReadyEmail(bookingQuoteReadyPreviewProps);
  expect(texts(blocksOf(html)).filter((text) => /PDF/.test(text))).toHaveLength(1);
});
