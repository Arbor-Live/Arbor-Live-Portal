/**
 * The reply composer's saved draft, kept in this browser only: a convenience,
 * never relied on. Pure apart from `localStorage`, so it is unit-tested here.
 */
import type { ParsedRecipient } from "./email-recipients";

/**
 * `requestId` is the send attempt this draft belongs to. It is kept with the
 * draft so a send still in flight when the composer closes is retried under the
 * same id, and the backend queues it once. The sender (`sendAs`) and
 * `attachQuote` are kept too, so that retry is the same email in every field.
 */
export type SavedDraft = {
  body: string;
  cc: ParsedRecipient[];
  typing: string;
  requestId?: string;
  sendAs?: "self" | "manager";
  attachQuote?: boolean;
  /** The booking it was written for. Every draft the composer saves has one. */
  booking?: DraftBooking;
};

/** A draft as the composer saves it: always naming its booking, so it can be checked on restore. */
export type DraftToSave = SavedDraft & { booking: DraftBooking };

/** The client's address, and `getForRecord.draftScope` (`request:…`, `quote:…`, `event:…`). */
export type DraftBooking = { client: string; scope: string };

/**
 * A saved draft is restored only on the booking it was written for: the same
 * client and the same scope. A request's draft survives the request being
 * quoted (the quote counts as its request); a draft doesn't follow an event to
 * another request's quote, even for the same client. An event with no request
 * has no booking but itself, so its draft follows it onto a quote with no
 * request (made for it, or moved onto), for the same client only. A pending
 * send keeps its id only where it is restored.
 */
export function draftFits(saved: SavedDraft, booking: DraftBooking) {
  if (!saved.booking || saved.booking.client !== booking.client) return false;
  if (saved.booking.scope === booking.scope) return true;
  return saved.booking.scope.startsWith("event:") && booking.scope.startsWith("quote:");
}

function isBooking(value: unknown): value is DraftBooking {
  if (!value || typeof value !== "object") return false;
  const booking = value as Record<string, unknown>;
  return typeof booking.client === "string" && typeof booking.scope === "string";
}

function isRecipient(value: unknown): value is ParsedRecipient {
  if (!value || typeof value !== "object") return false;
  const recipient = value as Record<string, unknown>;
  return (
    typeof recipient.email === "string" &&
    typeof recipient.raw === "string" &&
    typeof recipient.valid === "boolean" &&
    (recipient.name === undefined || typeof recipient.name === "string")
  );
}

export function loadDraft(key: string): SavedDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDraft>;
    return {
      body: typeof parsed.body === "string" ? parsed.body : "",
      cc: Array.isArray(parsed.cc) ? parsed.cc.filter(isRecipient) : [],
      typing: typeof parsed.typing === "string" ? parsed.typing : "",
      requestId: typeof parsed.requestId === "string" && parsed.requestId ? parsed.requestId : undefined,
      sendAs: parsed.sendAs === "manager" ? "manager" : undefined,
      attachQuote: parsed.attachQuote === true ? true : undefined,
      booking: isBooking(parsed.booking) ? parsed.booking : undefined,
    };
  } catch {
    return null;
  }
}

function isEmpty(draft: SavedDraft) {
  return !draft.body.trim() && draft.cc.length === 0 && !draft.typing.trim();
}

export function saveDraft(key: string, draft: SavedDraft) {
  try {
    if (isEmpty(draft)) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify(draft));
    }
  } catch {
    // Private windows and blocked storage just don't keep drafts.
  }
}

/**
 * A composer's autosave. `owned` holds the send ids this composer has saved
 * under: an empty composer (just sent, or cleared) removes the stored draft only
 * if it is one of its own, never a newer one another tab or composer saved.
 */
export function autosaveDraft(key: string, draft: DraftToSave, owned: Set<string>) {
  if (isEmpty(draft)) {
    const stored = loadDraft(key);
    if (stored?.requestId && !owned.has(stored.requestId)) return;
  } else if (draft.requestId) {
    owned.add(draft.requestId);
  }
  saveDraft(key, draft);
}

function sameContent(a: SavedDraft, b: SavedDraft) {
  return (
    a.body === b.body &&
    a.typing === b.typing &&
    (a.sendAs ?? "self") === (b.sendAs ?? "self") &&
    Boolean(a.attachQuote) === Boolean(b.attachQuote) &&
    JSON.stringify(a.cc.map((r) => r.raw)) === JSON.stringify(b.cc.map((r) => r.raw))
  );
}

/**
 * Clear the saved draft once `sent` went out, unless it has changed since in
 * any field: another composer on the same booking may have saved newer text,
 * CCs or options under the same key and the same pending send id.
 */
export function clearSentDraft(key: string, sent: SavedDraft) {
  const stored = loadDraft(key);
  if (!stored) return;
  if (stored.requestId !== sent.requestId || !sameContent(stored, sent)) return;
  saveDraft(key, { body: "", cc: [], typing: "" });
}
