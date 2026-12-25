import type { EmailFrame, EmailText } from "@arbor/format";
import { cn } from "@/lib/utils";

const BAND = "space-y-1 bg-muted/50 px-3 py-2 text-xs/relaxed wrap-anywhere text-muted-foreground";

function FrameText({ text }: { text: EmailText }) {
  return text.map((part, index) =>
    typeof part === "string" ? part : <strong key={index} className="font-semibold">{part.strong}</strong>,
  );
}

function Paragraph({ text }: { text: EmailText }) {
  return (
    <p className="whitespace-pre-line">
      <FrameText text={text} />
    </p>
  );
}

/** A card or button of the email, by the title the reader sees. */
function Part({ children }: { children: string }) {
  return <span className="border border-border/80 bg-background/60 px-1.5 py-px">{children}</span>;
}

/** The email's words above the typed text, down to the card the text is a row of. */
export function EmailFrameAbove({ id, frame }: { id?: string; frame: EmailFrame }) {
  const paragraphs = frame.greeting ? [frame.greeting, ...frame.above] : frame.above;
  if (paragraphs.length === 0 && !frame.card) return null;
  return (
    <div id={id} data-testid="email-frame-above" className={cn(BAND, "border-b border-dashed")}>
      {paragraphs.map((text, index) => (
        <Paragraph key={index} text={text} />
      ))}
      {frame.card ? (
        <p className="pt-0.5">
          <Part>{frame.card}</Part> Note
        </p>
      ) : null}
    </div>
  );
}

/** The email's words below the typed text: what follows it, the cards and buttons by name, the sign-off. */
export function EmailFrameBelow({
  id,
  frame,
  others = [],
}: {
  id?: string;
  frame: EmailFrame;
  others?: { to: string; greeting: EmailText | null }[];
}) {
  return (
    <div id={id} data-testid="email-frame-below" className={cn(BAND, "border-t border-dashed")}>
      {frame.below.map((text, index) => (
        <Paragraph key={index} text={text} />
      ))}
      {frame.parts.length > 0 ? (
        <p className="flex flex-wrap gap-1 py-0.5">
          {frame.parts.map((part) => (
            <Part key={part}>{part}</Part>
          ))}
        </p>
      ) : null}
      <p className="whitespace-pre-line">{frame.signOff.join("\n")}</p>
      {others.map((other) => (
        <p key={other.to} className="border-t border-dashed pt-1">
          Also to {other.to}
          {other.greeting ? (
            <>
              : <FrameText text={other.greeting} />
            </>
          ) : null}
        </p>
      ))}
    </div>
  );
}
