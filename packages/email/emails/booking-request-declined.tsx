import { Fragment } from "react";
import {
  BodyCopy,
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
} from "./_components/email-layout";
import type { BookingRequestDeclinedEmailProps } from "../src/types";

export function BookingRequestDeclinedEmail({
  recipientName,
  requestNumber,
  eventName,
  eventDateText,
  clientMessage,
  trackingUrl,
}: BookingRequestDeclinedEmailProps) {
  const greeting = recipientName ? `Hi ${recipientName},` : "Hi!";
  const subject = eventName?.trim() || requestNumber;
  const messageParagraphs = (clientMessage ?? "")
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  return (
    <EmailLayout
      preview={`Update on your request: ${subject}`}
      heading="Update on your request"
    >
      <BodyCopy>{greeting}</BodyCopy>
      <BodyCopy>
        We&apos;re not able to take on <strong>{subject}</strong> as requested. You can see the
        details on your request page.
      </BodyCopy>
      {messageParagraphs.map((paragraph, index) => (
        <BodyCopy key={index}>
          {paragraph.split("\n").map((line, lineIndex) => (
            <Fragment key={lineIndex}>
              {lineIndex > 0 ? <br /> : null}
              {line}
            </Fragment>
          ))}
        </BodyCopy>
      ))}
      <DataCard title="Request Summary">
        <DetailRow label="Request" value={requestNumber} />
        {eventName ? <DetailRow label="Event" value={eventName} /> : null}
        <DetailRow label="Date" value={eventDateText} />
      </DataCard>
      <CtaButton href={trackingUrl} label="View request" />
      <EmailSignOff />
    </EmailLayout>
  );
}

BookingRequestDeclinedEmail.PreviewProps = {
  recipientName: "Jordan Lee",
  requestNumber: "ALREQ-4K8Z2NP",
  eventName: "Spring Concert 2026",
  eventDateText: "Saturday, Apr 12, 2026",
  clientMessage:
    "We're already fully booked that weekend.\nIf you can move to the following Saturday, reply to this email and we'll hold it.",
  trackingUrl: "http://localhost:3000/request/track/demo",
} satisfies BookingRequestDeclinedEmailProps;

export default BookingRequestDeclinedEmail;
