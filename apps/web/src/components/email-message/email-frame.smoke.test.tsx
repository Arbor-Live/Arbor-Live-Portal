import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
  bookingRequestDeclinedFrame,
  type EmailFrame,
  emailTextToString,
  paymentProofRejectedFrame,
  quoteUpdatedFrame,
} from "@arbor/format";
import { EmailFrameAbove, EmailFrameBelow } from "./email-frame";

function textOf(html: string) {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&");
}

const frames: [string, EmailFrame][] = [
  [
    "a quote reply",
    quoteUpdatedFrame({
      recipientName: "Alex",
      senderName: "Sam Staff",
      eventTitle: "Rock & Roll Night",
      reason: "changes_requested",
      requestNote: "Fewer crew",
      previousTotalUsd: 100,
    }),
  ],
  ["a decline", bookingRequestDeclinedFrame({ recipientName: "Alex", requestNumber: "ALREQ-1" })],
  ["a payment note", paymentProofRejectedFrame({ recipientName: "Alex", invoiceNumber: "ALINV-1" })],
];

it.each(frames)("shows every word of the frame around %s", (_name, frame) => {
  const above = textOf(renderToStaticMarkup(<EmailFrameAbove frame={frame} />));
  const below = textOf(renderToStaticMarkup(<EmailFrameBelow frame={frame} />));
  for (const text of [frame.greeting!, ...frame.above]) expect(above).toContain(emailTextToString(text));
  if (frame.card) expect(above).toContain(frame.card);
  for (const text of frame.below) expect(below).toContain(emailTextToString(text));
  for (const part of frame.parts) expect(below).toContain(part);
  expect(below).toContain(frame.signOff.join("\n"));
});
