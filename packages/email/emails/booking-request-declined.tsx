import { bookingRequestDeclinedFrame } from "@arbor/format";
import {
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
  FrameCopy,
  MessageCopy,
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
  const frame = bookingRequestDeclinedFrame({ recipientName, requestNumber, eventName });
  const subject = eventName?.trim() || requestNumber;

  return (
    <EmailLayout
      preview={`Update on your request: ${subject}`}
      heading="Update on your request"
    >
      <FrameCopy paragraphs={[frame.greeting, ...frame.above]} />
      <MessageCopy text={clientMessage} />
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
