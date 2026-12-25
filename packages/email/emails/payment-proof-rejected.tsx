import { paymentProofRejectedFrame } from "@arbor/format";
import {
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
  EventDetailsSection,
  FrameCopy,
  MessageLines,
} from "./_components/email-layout";
import type { PaymentProofRejectedEmailProps } from "../src/types";

export function PaymentProofRejectedEmail({
  recipientName,
  eventTitle,
  venueName,
  dateRangeLabel,
  invoiceNumber,
  note,
  portalUrl,
}: PaymentProofRejectedEmailProps) {
  const frame = paymentProofRejectedFrame({ recipientName, invoiceNumber });

  return (
    <EmailLayout
      preview={`Payment proof needs attention: ${eventTitle}`}
      heading="Payment proof needs attention"
    >
      <FrameCopy paragraphs={[frame.greeting, ...frame.above]} />
      <EventDetailsSection
        eventTitle={eventTitle}
        venueName={venueName}
        dateRangeLabel={dateRangeLabel}
      />
      <DataCard title="What we need">
        <DetailRow label="Note" value={<MessageLines text={note} />} />
      </DataCard>
      <CtaButton href={portalUrl} label="Resubmit proof" />
      <EmailSignOff />
    </EmailLayout>
  );
}

PaymentProofRejectedEmail.PreviewProps = {
  recipientName: "Jordan Lee",
  eventTitle: "Spring Concert 2026",
  venueName: "Memorial Auditorium",
  dateRangeLabel: "Saturday, Apr 12, 2026 • 6:00 PM – 11:00 PM",
  invoiceNumber: "ALINV-4K8Z2NP",
  note: "The receipt is missing the payment amount. Please upload a full receipt.",
  portalUrl: "http://localhost:3000/quote/demo",
} satisfies PaymentProofRejectedEmailProps;

export default PaymentProofRejectedEmail;
