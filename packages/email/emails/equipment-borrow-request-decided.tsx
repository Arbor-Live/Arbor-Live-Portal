import { equipmentBorrowRequestDecidedFrame } from "@arbor/format";
import {
  CtaButton,
  DataCard,
  DetailRow,
  EmailLayout,
  EmailSignOff,
  FrameCopy,
  MessageLines,
} from "./_components/email-layout";
import type { EquipmentBorrowRequestDecidedEmailProps } from "../src/types";

export function EquipmentBorrowRequestDecidedEmail({
  recipientName,
  requestNumber,
  purpose,
  dateRangeLabel,
  approved,
  reviewNote,
  requestsUrl,
  viaLink,
}: EquipmentBorrowRequestDecidedEmailProps) {
  const heading = approved ? "Borrow request approved" : "Borrow request not approved";
  const frame = equipmentBorrowRequestDecidedFrame({ recipientName, approved, viaLink });
  return (
    <EmailLayout
      preview={`${heading}: ${purpose}`}
      heading={heading}
    >
      <FrameCopy paragraphs={[frame.greeting]} />
      <DataCard title="Request Summary">
        <DetailRow label="Request" value={requestNumber} />
        <DetailRow label="Purpose" value={purpose} />
        <DetailRow label="Window" value={dateRangeLabel} />
        {reviewNote ? <DetailRow label="Note" value={<MessageLines text={reviewNote} />} /> : null}
      </DataCard>
      <FrameCopy paragraphs={frame.below} />
      <CtaButton href={requestsUrl} label={viaLink ? "View request" : "View requests"} />
      <EmailSignOff />
    </EmailLayout>
  );
}

EquipmentBorrowRequestDecidedEmail.PreviewProps = {
  recipientName: "Jordan Lee",
  requestNumber: "ALBRW-4K8Z2NP",
  purpose: "Club mixer DJ setup",
  dateRangeLabel: "Friday, Apr 11, 2026 • 4:00 PM – 10:00 PM",
  approved: true,
  reviewNote: "Pick up from the storage room before 4 PM.",
  requestsUrl: "http://localhost:3000/dashboard/inventory/borrow-requests",
} satisfies EquipmentBorrowRequestDecidedEmailProps;

export default EquipmentBorrowRequestDecidedEmail;
