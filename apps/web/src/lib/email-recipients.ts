/**
 * Parsing for the email recipient field (the CC pills). Pure, so the field's
 * behaviour is unit-tested here rather than through the DOM.
 *
 * The rule the server applies (`normalizePlainAddress` in
 * `packages/backend/convex/lib/emailAddresses.ts`) is mirrored exactly, so a
 * pill that looks valid here is never refused on send.
 */

const PLAIN_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** Mirrors `MAX_REPLY_CC` in `packages/backend/convex/emailThreads.ts`. */
export const MAX_REPLY_CC = 10;

export type ParsedRecipient = {
  /** What the person typed, for editing a pill back into text. */
  raw: string;
  /** Lowercased address when valid, else the trimmed text. */
  email: string;
  name?: string;
  valid: boolean;
};

export function isValidEmail(value: string) {
  return PLAIN_ADDRESS.test(value.trim());
}

/** `Name <a@b.com>`, `"Name" <a@b.com>`, `<a@b.com>`, `mailto:a@b.com` or `a@b.com`. */
export function parseRecipient(text: string): ParsedRecipient | null {
  const raw = text.trim();
  if (!raw) return null;
  const bracketed = raw.match(/^([\s\S]*?)<([^<>]*)>$/);
  const name = bracketed?.[1]!
    .trim()
    .replace(/^"([\s\S]*)"$/, (_, quoted: string) => quoted.replace(/\\(.)/g, "$1"))
    .trim();
  const address = (bracketed ? bracketed[2]! : raw).trim().replace(/^mailto:/i, "");
  const valid = isValidEmail(address);
  return {
    raw,
    email: valid ? address.toLowerCase() : raw,
    ...(name ? { name } : {}),
    valid,
  };
}

function inOpenBracket(text: string) {
  return text.lastIndexOf("<") > text.lastIndexOf(">");
}

/** An odd number of quotes so far, not counting escaped ones (`\"`). */
function inOpenQuote(text: string) {
  let open = false;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\\") index += 1;
    else if (text[index] === '"') open = !open;
  }
  return open;
}

function isSeparator(char: string) {
  return char === "," || char === ";" || char === "\n" || char === "\r";
}

/** Split on commas, semicolons and newlines, never inside a quoted name or `<…>`. */
function segments(text: string) {
  const parts: string[] = [];
  let current = "";
  for (const char of text) {
    if (isSeparator(char) && !inOpenQuote(current) && !inOpenBracket(current)) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

/** Words split on whitespace, never inside a quoted name or `<…>`. */
function words(segment: string) {
  const out: string[] = [];
  let current = "";
  for (const char of segment) {
    if (/\s/.test(char) && !inOpenQuote(current) && !inOpenBracket(current)) {
      if (current) out.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current) out.push(current);
  return out;
}

/**
 * Every recipient in a pasted or typed run, in order: `Maya Rivera
 * <maya@x.com>, sam@y.com jo@z.com` is three, and so is `sam@y.com Maya Rivera
 * <maya@x.com> jo@z.com`. The words just before a `<address>` are its name;
 * a bare address is never taken for part of a name (a quoted one is, as Gmail
 * and Outlook write people with no name), and any other word is a recipient of
 * its own.
 */
export function splitRecipients(text: string): ParsedRecipient[] {
  return segments(text).flatMap((segment) => {
    const parts: string[] = [];
    let name: string[] = [];
    const flushName = () => {
      parts.push(...name);
      name = [];
    };
    for (const word of words(segment)) {
      if (word.includes("<")) {
        // `a@x.com <a@x.com>`: the same address as its own name, once.
        if (name.length === 0 && parts.at(-1)?.toLowerCase() === word.slice(1, -1).toLowerCase()) parts.pop();
        parts.push([...name, word].join(" "));
        name = [];
      } else if (/^[^"@]+@/.test(word)) {
        flushName();
        parts.push(word);
      } else {
        name.push(word);
      }
    }
    flushName();
    return parts.flatMap((part) => parseRecipient(part) ?? []);
  });
}

/**
 * What typing `next` into the field commits, and the text left being typed.
 *
 * - A comma, semicolon or newline commits everything before it, valid or not.
 * - A space commits only when everything before it is a valid address, so a
 *   name typed to search the suggestions ("Sam V") or a `Name <address>` in
 *   progress keeps going.
 * - Nothing commits inside a quoted name or an open `<…`.
 */
export function commitTyped(next: string): { committed: ParsedRecipient[]; draft: string } {
  const none = { committed: [], draft: next };
  if (inOpenQuote(next) || inOpenBracket(next)) return none;

  const parts = segments(next);
  if (parts.length > 1) {
    const draft = parts.pop()!;
    const committed = splitRecipients(parts.join(","));
    // The leftover may itself end in a committing space.
    const rest = commitTyped(draft.replace(/^\s+/, ""));
    return { committed: [...committed, ...rest.committed], draft: rest.draft };
  }

  if (!/\s$/.test(next)) return none;
  const typed = splitRecipients(next);
  if (typed.length === 0) return { committed: [], draft: "" };
  return typed.every((recipient) => recipient.valid) ? { committed: typed, draft: "" } : none;
}

/** The name if known, else the address, for a pill's label. */
export function recipientLabel(recipient: { email: string; name?: string }) {
  return recipient.name?.trim() || recipient.email;
}

/**
 * Case-insensitive match on name or address, for the suggestions list. A
 * complete address matches only itself: typed `sam@x.com` must never be
 * swapped by Enter for a suggested `asam@x.com`.
 */
export function matchesRecipient(recipient: { email: string; name?: string }, query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  if (isValidEmail(needle)) return recipient.email.toLowerCase() === needle;
  return (
    recipient.email.toLowerCase().includes(needle) ||
    (recipient.name?.toLowerCase().includes(needle) ?? false)
  );
}
