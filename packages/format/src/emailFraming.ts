/**
 * What an email puts around the text a person typed. The templates in
 * `packages/email` render these strings and the composers in the web app show
 * them beside the textarea, so the screen can't promise different words than
 * the email has.
 */

/** A paragraph; `strong` parts are bold in the email. */
export type EmailText = (string | { strong: string })[];

export type EmailFrame = {
  /** The opening line that greets the reader. Null for an email that has none. */
  greeting: EmailText | null;
  /** Paragraphs between the greeting and the typed text. */
  above: EmailText[];
  /** Title of the details card the typed text is a row of. Null when it stands as its own paragraphs. */
  card: string | null;
  /** Paragraphs directly under the typed text. */
  below: EmailText[];
  /** Cards and buttons between the typed text and the sign-off, by the title the reader sees. */
  parts: string[];
  /** The sign-off, a string per line. */
  signOff: string[];
};

export function emailTextToString(text: EmailText) {
  return text.map((part) => (typeof part === "string" ? part : part.strong)).join("");
}

export function emailGreeting(recipientName?: string) {
  return recipientName ? `Hi ${recipientName},` : "Hi!";
}

export function emailSignOff(senderName?: string) {
  return ["Best regards,", ...(senderName ? [senderName, "Arbor Live"] : ["The Arbor Live Team"])];
}

/** Typed text as paragraphs of lines: a blank line starts a paragraph, a single break stays a break. */
export function messageParagraphs(text: string): string[][] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n[^\S\n]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .map((paragraph) => paragraph.split("\n").map((line) => line.trim()));
}

export function bookingQuoteReadyFrame(props: { recipientName?: string; senderName?: string }): EmailFrame {
  return {
    greeting: [emailGreeting(props.recipientName)],
    above: [],
    card: null,
    below: [["A PDF copy of your quote is attached, and you can review and approve it on your request tracker."]],
    parts: ["Quote Summary", "Review and approve quote"],
    signOff: emailSignOff(props.senderName),
  };
}

export function quoteUpdatedFrame(props: {
  recipientName?: string;
  senderName?: string;
  eventTitle: string;
  reason?: "approved" | "changes_requested" | "revised";
  requestNote?: string;
  previousTotalUsd?: number;
}): EmailFrame {
  const reason = props.reason ?? "approved";
  const firstSend = props.previousTotalUsd === undefined;
  const shell = {
    greeting: [emailGreeting(props.recipientName)],
    card: null,
    parts: ["Event Summary", "Quote", firstSend ? "Review the quote" : "Review the updated quote"],
    signOff: emailSignOff(props.senderName),
  };
  if (reason === "revised" && firstSend) {
    return {
      ...shell,
      above: [],
      below: [
        [`Please review the quote for ${props.eventTitle} and approve it, or tell us what should change.`],
      ],
    };
  }
  if (reason === "changes_requested") {
    return {
      ...shell,
      above: [
        [
          `We looked at the changes you asked for on the quote for ${props.eventTitle}. Please review it and approve it, or tell us what else should change.`,
        ],
        ...(props.requestNote ? [[`You asked: “${props.requestNote}”`]] : []),
      ],
      below: [],
    };
  }
  return {
    ...shell,
    above: [
      [
        reason === "revised"
          ? `We revised the quote for ${props.eventTitle}. Please review it and approve it, or tell us what should change.`
          : `We updated the quote you approved for ${props.eventTitle}. Please review the changes and approve it again so we can keep planning.`,
      ],
    ],
    below: [],
  };
}

export function bookingReplyFrame(props: { senderName?: string }): EmailFrame {
  return {
    greeting: null,
    above: props.senderName ? [[`Message from ${props.senderName}`]] : [],
    card: null,
    below: [],
    parts: [],
    signOff: [...(props.senderName ? [props.senderName] : []), "Arbor Live"],
  };
}

export function bookingRequestDeclinedFrame(props: {
  recipientName?: string;
  requestNumber: string;
  eventName?: string;
}): EmailFrame {
  return {
    greeting: [emailGreeting(props.recipientName)],
    above: [
      [
        "We're not able to take on ",
        { strong: props.eventName?.trim() || props.requestNumber },
        " as requested. You can see the details on your request page.",
      ],
    ],
    card: null,
    below: [],
    parts: ["Request Summary", "View request"],
    signOff: emailSignOff(),
  };
}

export function paymentProofRejectedFrame(props: { recipientName?: string; invoiceNumber: string }): EmailFrame {
  return {
    greeting: [emailGreeting(props.recipientName)],
    above: [
      [
        "We couldn't accept the payment proof submitted for invoice ",
        { strong: props.invoiceNumber },
        ". Please review the note below and submit again from the portal.",
      ],
    ],
    card: "What we need",
    below: [],
    parts: ["Resubmit proof"],
    signOff: emailSignOff(),
  };
}

export function equipmentBorrowRequestDecidedFrame(props: {
  recipientName?: string;
  approved: boolean;
  viaLink?: boolean;
}): EmailFrame {
  const decision = props.approved
    ? "your equipment borrow request was approved."
    : "your equipment borrow request was not approved.";
  return {
    greeting: props.recipientName ? [{ strong: `${props.recipientName}, ` }, decision] : [decision],
    above: [],
    card: "Request Summary",
    below: props.approved
      ? [
          [
            props.viaLink
              ? "Open your request for the pickup and return times."
              : "Check the borrow requests page for checkout details.",
          ],
        ]
      : [],
    parts: [props.viaLink ? "View request" : "View requests"],
    signOff: emailSignOff(),
  };
}

export function bandApplicationDeclinedFrame(props: { recipientName?: string; bandName: string }): EmailFrame {
  return {
    greeting: [emailGreeting(props.recipientName)],
    above: [
      ["Thanks for applying — we're not able to move forward with ", { strong: props.bandName }, " right now."],
    ],
    card: null,
    below: [["You're welcome to reach out if you have questions."]],
    parts: [],
    signOff: emailSignOff(),
  };
}

/** The frame for each email a person types into, by template name. */
export const EMAIL_FRAMES = {
  booking_quote_ready: bookingQuoteReadyFrame,
  quote_updated: quoteUpdatedFrame,
  booking_reply: bookingReplyFrame,
  booking_request_declined: bookingRequestDeclinedFrame,
  payment_proof_rejected: paymentProofRejectedFrame,
  equipment_borrow_request_decided: equipmentBorrowRequestDecidedFrame,
  band_application_declined: bandApplicationDeclinedFrame,
} as const;

export type FramedEmailTemplate = keyof typeof EMAIL_FRAMES;

/** Part of the typed text that repeats something the email already says. */
export type DoubledFraming = {
  part: "greeting" | "sign-off";
  /** The repeated words, as typed. */
  text: string;
  /** The message without them. */
  without: string;
};

const NAME_WORD = "(?:(?:Dr|Prof|Mr|Mrs|Ms|Mx)\\.? +)?\\p{Lu}[\\p{L}'’-]*";
const NAME = `${NAME_WORD}(?: +${NAME_WORD}){0,2}`;
const GREETING_WORD =
  "(?:[Hh]i|[Hh]ey|[Hh]ello|[Hh]iya|[Hh]owdy|[Dd]ear|[Gg]reetings|[Gg]ood (?:morning|afternoon|evening)|HI|HEY|HELLO)";
/** Punctuation that ends a greeting, or the end of its line. A hyphen needs spaces around it, so "Hi-fi" isn't one. */
const GREETING_END = "(?: *[,!.:]+| *[–—]| +-(?=\\s)| *(?=\\n))";
/** A word of the names in a greeting: "Alex", "A.J.", "van", "the", "team". */
const NAME_PARTICLES = "van|von|der|den|de|da|di|del|la|le|al|bin";
const GREETED_WORD = new RegExp(
  `^(?:\\p{Lu}[\\p{L}'’.-]*|and|&|the|all|there|everyone|everybody|team|crew|folks|friends|${NAME_PARTICLES})$`,
  "u",
);
/** A name standing where a greeting's name would: "Good morning, | Priya Patel, …", "Good morning, | team". */
const STARTS_WITH_A_NAME = new RegExp(
  `^ +(?:${NAME}|all|there|everyone|everybody|team|folks)(?: *[,.!]| +(?:and|&) | *\\n)`,
  "u",
);
/** "Dear Mr.", "Hi J.": the name goes on after the dot. */
const ENDS_MID_NAME = /(?: (?:Dr|Prof|Mr|Mrs|Ms|Mx)| \p{Lu})\.$/u;
/** No greeting is longer; the cap also keeps a pasted wall of text cheap to check on every keystroke. */
const MAX_GREETING_CHARS = 200;

const VALEDICTION =
  "(?:(?:(?:kind|best|warm|warmest) +)?regards|all the best|best wishes|best|cheers|sincerely(?: yours)?|yours (?:truly|sincerely)|warmly|respectfully|take care)";
const THANKS = "(?:many thanks|thanks so much|thanks again|thanks|thank you so much|thank you again|thank you)";
const CLOSING = `(?:${VALEDICTION}|${THANKS})`;
const CLOSING_LINE = new RegExp(`^${CLOSING}[ ,.!–—-]*$`, "i");
const CLOSING_LINE_WITH_COMMA = new RegExp(`^${CLOSING} *,$`, "i");
/** "Best," with nothing after it. A last line of "Thanks!" is just thanks, so that one needs the comma. */
const OPEN_CLOSING_LINE = new RegExp(`^(?:${VALEDICTION} *[,.!]?|${THANKS} *,)$`, "i");
/** "Thanks, Sam" or "- Sam", as a line of its own or after the end of a sentence. */
const INLINE_SIGNATURE = new RegExp(
  `(?:^|(?<=[.!?]) +)(?:${CLOSING}[ ,.!–—-]*|[-–—] *)([^ ,.!?–—-][^.!?]*)[.!]?$`,
  "i",
);
const INLINE_CLOSING_WITH_COMMA = new RegExp(`^${CLOSING} *, *([^ .!?,][^.!?,]*)[.!]?$`, "i");
const LIST_ITEM = /^(?:[-–—*•]|\d+[.)]) /;
const ONLY_A_NAME = new RegExp(`^${NAME}$`, "u");
const EVERYONE = /^(?:all|everyone|everybody|team|folks)$/i;
/** A role or team under a name: "Production Manager". */
const TITLE_LINE = /^\p{Lu}[\p{L}'’&-]*(?: +(?:of|and|&|\p{Lu}[\p{L}'’&-]*)){0,4}$/u;
const TEAM = /^(?:the +)?arbor +live(?: +team)?$/i;
/** A closing, a name, a role and "Arbor Live". */
const MAX_SIGNATURE_LINES = 3;

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A person's full name and first name, lowercased. */
function nameForms(name: string | null | undefined) {
  const full = name?.trim().replace(/\s+/g, " ").toLowerCase() ?? "";
  return new Set([full, full.split(" ")[0]!].filter((form) => form.length > 1));
}

/** Whether the first line is nothing but a greeting: "Dear Mr. and Mrs. Smith,", "Hi Alex, Jordan,". */
function isGreetingLine(line: string) {
  const word = new RegExp(`^${GREETING_WORD}(?=[ ,])`, "u").exec(line);
  if (!word || !line.endsWith(",")) return false;
  const names = line.slice(word[0].length).split(/[ ,]+/).filter(Boolean);
  return names.every((name) => GREETED_WORD.test(name));
}

/**
 * How much of the message is its greeting. Zero when it has none, and when
 * only part of one can be told apart: cutting half would leave broken text.
 */
function greetingLength(message: string, recipientName: string | undefined) {
  const text = message.slice(0, MAX_GREETING_CHARS);
  const firstLine = /^([^\n]*[^\s]) *\n/.exec(text)?.[1];
  if (firstLine && isGreetingLine(firstLine)) return firstLine.length;

  // The reader's own name may not look like one ("Alex van Dijk", or "alex" typed in a hurry).
  const reader = [...nameForms(recipientName)].map(escapeRegExp).join("|");
  const anyCase = reader && new RegExp(`(?:${reader})(?![\\p{L}'’-])`, "iu").exec(text)?.[0];
  // Only when it can't be read as a name: two ways to match each name would multiply down a long list.
  const isOddName = anyCase && !new RegExp(`^${NAME}$`, "u").test(anyCase);
  const name = isOddName ? `(?:${escapeRegExp(anyCase)}|${NAME})` : NAME;
  const names = `${name}(?:(?: *, *${name}){0,5} *,? +(?:and|&) +(?:${name}|\\p{Ll}+))?`;
  const apart = anyCase ? `(?:(?: +there)? *, *(?=${escapeRegExp(anyCase)})| +)` : " +";
  const match = new RegExp(
    `^${GREETING_WORD}(?:${apart}(?:${names}|\\p{Ll}[\\p{L}'’-]*))?${GREETING_END}`,
    "u",
  ).exec(text)?.[0];
  if (match) {
    const rest = text.slice(match.length);
    const isPartial =
      (new RegExp(`^${GREETING_WORD}(?: +\\p{Ll}+)?[^\\p{L}]*$`, "u").test(match) && STARTS_WITH_A_NAME.test(rest)) ||
      // "Hi Alex, Setup and teardown: 2 hours." and "Hi Alex, Priya and Sam: …" look the same.
      new RegExp(`^${GREETING_WORD} +\\p{L}[^,]*, *[^,]+ (?:and|&) [^,]*,?$`, "u").test(match) ||
      // "Hi Alex, Jordan, here…" may greet two people.
      (match.endsWith(",") && new RegExp(`^ +${NAME},`, "u").test(rest)) ||
      (match.endsWith(".") && /^\S/.test(rest)) ||
      ENDS_MID_NAME.test(match);
    return isPartial ? 0 : match.length;
  }
  // No punctuation to go by ("Hi Jordan thanks for…"), but it names the reader and no one else.
  if (!anyCase) return 0;
  const bare = new RegExp(`^${GREETING_WORD} +${escapeRegExp(anyCase)}(?= +(?!(?:and|&|${NAME_PARTICLES}) )\\p{Ll})`, "u");
  return bare.exec(text)?.[0].length ?? 0;
}

/** Where the sign-off at the end of `text` starts, or null when it has none. `text` has no trailing whitespace. */
function signOffStart(text: string, signers: ReadonlySet<string>, reader: ReadonlySet<string>) {
  const lines: { text: string; start: number; afterBlank: boolean }[] = [];
  let offset = 0;
  let afterBlank = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed) lines.push({ text: trimmed, start: offset + line.indexOf(trimmed), afterBlank });
    afterBlank = !trimmed;
    offset += line.length + 1;
  }
  const isSigner = (value: string) =>
    value
      .replace(/^[-–—] */, "")
      .replace(/[.!]$/, "")
      .split(",")
      .every((part) => TEAM.test(part.trim()) || signers.has(part.trim().replace(/ +/g, " ").toLowerCase()));
  /** Reads like a name, and not the reader's: "Thanks, Jordan" to Jordan is thanks. */
  const mayBeSigner = (value: string) =>
    ONLY_A_NAME.test(value) && !EVERYONE.test(value) && ![...nameForms(value)].some((form) => reader.has(form));

  /** Whether the text above line `index` is over, so the line isn't its last words, its answer or its next list item. */
  const followsFinishedText = (index: number) => {
    const above = lines[index - 1]?.text;
    if (above === undefined) return false;
    const isItem = LIST_ITEM.test(lines[index]!.text);
    if (isItem && LIST_ITEM.test(above)) return false;
    return /[.!)]$/.test(above) || (above.endsWith("?") && lines[index]!.afterBlank && !isItem);
  };

  let first = lines.length;
  while (first > 0 && lines.length - first < MAX_SIGNATURE_LINES && isSigner(lines[first - 1]!.text)) first -= 1;
  const signed = first < lines.length;
  const before = lines[first - 1];
  // "Make the check payable to:" and then our name is the message, not a signature.
  if (before?.text.endsWith(":")) return null;
  if (before && !lines[first - 2]?.text.endsWith(":")) {
    if (signed && CLOSING_LINE.test(before.text)) return before.start;
    const inline = INLINE_SIGNATURE.exec(before.text);
    if (inline && isSigner(inline[1]!)) return before.start + inline.index;
    if (!signed && OPEN_CLOSING_LINE.test(before.text) && (before.afterBlank || followsFinishedText(first - 1))) {
      return before.start;
    }
    // A signature with a name we don't know, like a nickname: only after a closing with a comma.
    const nickname = INLINE_CLOSING_WITH_COMMA.exec(before.text)?.[1]?.trim();
    if (nickname && mayBeSigner(nickname)) return before.start;
  }
  for (let index = lines.length - 2; index >= 0 && lines.length - 1 - index <= MAX_SIGNATURE_LINES; index -= 1) {
    if (!CLOSING_LINE_WITH_COMMA.test(lines[index]!.text)) continue;
    if (lines[index - 1]?.text.endsWith(":")) return null;
    const [name, ...rest] = lines.slice(index + 1).map((line) => line.text);
    const isSignature = (isSigner(name!) || mayBeSigner(name!)) && rest.every((line) => isSigner(line) || TITLE_LINE.test(line));
    return isSignature ? lines[index]!.start : null;
  }
  // A name with no closing over it is a signature only under text that is finished.
  const isList = lines.slice(first).filter((line) => LIST_ITEM.test(line.text)).length > 1;
  return signed && !isList && followsFinishedText(first) ? lines[first]!.start : null;
}

/**
 * Greetings and sign-offs in the typed text that the email already has.
 * Only clear cases, since the reader of a false hint stops trusting it:
 * "Hi Alex, quick note" has a greeting, "Thanks for waiting" is no sign-off.
 */
export function findDoubledFraming(
  message: string,
  frame: Pick<EmailFrame, "greeting" | "signOff">,
  people: { recipientName?: string; signerNames: (string | null | undefined)[] },
): DoubledFraming[] {
  const found: DoubledFraming[] = [];
  const lead = message.length - message.trimStart().length;
  const body = message.slice(lead);
  const greeting = frame.greeting ? greetingLength(body, people.recipientName) : 0;
  if (greeting > 0) {
    const rest = body.slice(greeting).trimStart();
    // The sentence that followed "Hi Alex," now opens the paragraph.
    const without = /^\p{Ll}(?!\p{Lu})/u.test(rest) ? rest[0]!.toUpperCase() + rest.slice(1) : rest;
    found.push({ part: "greeting", text: body.slice(0, greeting).trim(), without });
  }
  const text = message.trimEnd();
  if (frame.signOff.length > 0 && text) {
    // Whoever the email signs as, plus people who may sign out of habit while sending as someone else.
    const signedBy = frame.signOff.filter((line) => !line.endsWith(",") && !TEAM.test(line));
    const signers = new Set([...signedBy, ...people.signerNames].flatMap((name) => [...nameForms(name)]));
    const start = signOffStart(text, signers, nameForms(people.recipientName));
    if (start !== null) {
      found.push({ part: "sign-off", text: text.slice(start).trim(), without: text.slice(0, start).trimEnd() });
    }
  }
  return found;
}
