import { bookingReplyFrame, messageParagraphs } from "@arbor/format";
import { BodyCopy, CtaButton, EmailLayout, FrameCopy, FrameText, MessageCopy } from "./_components/email-layout";
import type { BookingReplyEmailProps } from "../src/types";
import { bookingReplyPreviewProps } from "./_preview-props";

export function BookingReplyEmail({ body, senderName, portalUrl, portalLabel }: BookingReplyEmailProps) {
  const frame = bookingReplyFrame({ senderName });

  return (
    <EmailLayout
      heading={null}
      preview={messageParagraphs(body)[0]?.[0] ?? `A message from ${senderName ?? "Arbor Live"}`}
    >
      <FrameCopy paragraphs={frame.above} />
      <MessageCopy text={body} />
      <BodyCopy>
        <FrameText text={[frame.signOff.join("\n")]} />
      </BodyCopy>
      {portalUrl ? <CtaButton href={portalUrl} label={portalLabel ?? "Open your request"} variant="secondary" /> : null}
    </EmailLayout>
  );
}

BookingReplyEmail.PreviewProps = bookingReplyPreviewProps;

export default BookingReplyEmail;
