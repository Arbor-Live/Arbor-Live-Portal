import { quoteUpdatedFrame } from "@arbor/format";
import {
  ContactNote,
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
  EventDetailsSection,
  FrameCopy,
  FrameText,
  MessageCopy,
  MutedCopy,
} from "./_components/email-layout";
import { currency } from "./_components/format";
import type { QuoteUpdatedEmailProps } from "../src/types";
import { quoteUpdatedPreviewProps } from "./_preview-props";

/**
 * Sent to the client when staff change an approved quote and ask for approval
 * again, answer the changes the client asked for, or revise a quote the client
 * hasn't decided on yet.
 */
export function QuoteUpdatedEmail({
  recipientName,
  eventTitle,
  venueName,
  dateRangeLabel,
  invoiceNumber,
  previousTotalUsd,
  newTotalUsd,
  changeNote,
  reason = "approved",
  requestNote,
  portalUrl,
  managerName,
  managerEmail,
  senderName,
}: QuoteUpdatedEmailProps) {
  const frame = quoteUpdatedFrame({
    recipientName,
    senderName,
    eventTitle,
    reason,
    requestNote,
    previousTotalUsd,
  });
  const [intro, ...asides] = frame.above;
  const difference =
    previousTotalUsd === undefined ? null : Math.round((newTotalUsd - previousTotalUsd) * 100) / 100;
  const differenceLabel =
    difference === null || difference === 0
      ? "No change"
      : `${difference > 0 ? "+" : "−"}${currency(Math.abs(difference))}`;

  const firstSend = previousTotalUsd === undefined;

  return (
    <EmailLayout
      preview={firstSend ? `Your quote for ${eventTitle}` : `Your quote for ${eventTitle} was updated`}
      heading={firstSend ? "Your Quote" : "Quote Updated"}
    >
      <FrameCopy paragraphs={[frame.greeting, intro]} />
      {asides.map((text, index) => (
        <MutedCopy key={index}>
          <FrameText text={text} />
        </MutedCopy>
      ))}
      <MessageCopy text={changeNote} />
      <FrameCopy paragraphs={frame.below} />
      <EventDetailsSection
        eventTitle={eventTitle}
        venueName={venueName}
        dateRangeLabel={dateRangeLabel}
      />
      <DataCard title="Quote">
        <DetailRow label="Quote" value={invoiceNumber} />
        {previousTotalUsd === undefined ? null : (
          <DetailRow
            label={reason === "approved" ? "You approved" : "Previous total"}
            value={currency(previousTotalUsd)}
          />
        )}
        <DetailRow label={firstSend ? "Total" : "Updated total"} value={currency(newTotalUsd)} emphasis />
        {difference === null ? null : <DetailRow label="Difference" value={differenceLabel} />}
      </DataCard>
      <CtaButton href={portalUrl} label={firstSend ? "Review the quote" : "Review the updated quote"} />
      <ContactNote managerName={managerName} managerEmail={managerEmail} />
      <MutedCopy>
        This is still an estimate. Your final invoice comes after the event, once hours are final,
        so please don&apos;t send payment until then.
      </MutedCopy>
      <EmailSignOff senderName={senderName} />
    </EmailLayout>
  );
}

QuoteUpdatedEmail.PreviewProps = quoteUpdatedPreviewProps;

export default QuoteUpdatedEmail;
