import { bookingQuoteReadyFrame } from "@arbor/format";
import {
  BodyCopy,
  ContactNote,
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
  FrameCopy,
  MessageCopy,
} from "./_components/email-layout";
import { currency } from "./_components/format";
import type { BookingQuoteReadyEmailProps } from "../src/types";
import { bookingQuoteReadyPreviewProps } from "./_preview-props";

export function BookingQuoteReadyEmail({
  recipientName,
  requestNumber,
  eventName,
  invoiceNumber,
  quoteTotalUsd,
  paymentOpen,
  trackingUrl,
  managerName,
  managerEmail,
  managerMessage,
  senderName,
}: BookingQuoteReadyEmailProps) {
  const frame = bookingQuoteReadyFrame({ recipientName, senderName });

  return (
    <EmailLayout preview={`Your quote for ${eventName ?? requestNumber} is ready`} heading="Quote Ready">
      <FrameCopy paragraphs={[frame.greeting]} />
      <MessageCopy text={managerMessage} />
      <FrameCopy paragraphs={frame.below} />
      <DataCard title="Quote Summary">
        <DetailRow label="Request" value={requestNumber} />
        {eventName ? <DetailRow label="Event" value={eventName} /> : null}
        <DetailRow label="Quote" value={invoiceNumber} />
        <DetailRow label="Total" value={currency(quoteTotalUsd)} emphasis />
        <DetailRow
          label="Manager"
          value={
            managerEmail ? `${managerName} (${managerEmail})` : managerName
          }
        />
      </DataCard>
      <CtaButton href={trackingUrl} label="Review and approve quote" />
      {paymentOpen ? null : (
        <BodyCopy>
          This quote is an estimate. Your final invoice comes after the event, once crew hours and anything added
          on the day are settled, so please don&apos;t send payment until we send it.
        </BodyCopy>
      )}
      <ContactNote managerName={managerName} managerEmail={managerEmail} />
      <EmailSignOff senderName={senderName} />
    </EmailLayout>
  );
}

BookingQuoteReadyEmail.PreviewProps = bookingQuoteReadyPreviewProps;

export default BookingQuoteReadyEmail;
