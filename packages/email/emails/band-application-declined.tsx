import { bandApplicationDeclinedFrame } from "@arbor/format";
import { EmailLayout, EmailSignOff, FrameCopy, MessageCopy } from "./_components/email-layout";
import type { BandApplicationDecisionEmailProps } from "../src/types";

export function BandApplicationDeclinedEmail({
  recipientName,
  bandName,
  declineReason,
}: BandApplicationDecisionEmailProps) {
  const frame = bandApplicationDeclinedFrame({ recipientName, bandName });
  return (
    <EmailLayout preview={`Update on ${bandName}`} heading="Application update">
      <FrameCopy paragraphs={[frame.greeting, ...frame.above]} />
      <MessageCopy text={declineReason} />
      <FrameCopy paragraphs={frame.below} />
      <EmailSignOff />
    </EmailLayout>
  );
}

BandApplicationDeclinedEmail.PreviewProps = {
  recipientName: "Alex",
  bandName: "The Redwoods",
  declineReason: "We're at capacity for new artists this quarter.",
} satisfies BandApplicationDecisionEmailProps;

export default BandApplicationDeclinedEmail;
