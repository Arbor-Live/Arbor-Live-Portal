import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autosaveDraft, clearSentDraft, draftFits, loadDraft, saveDraft, type SavedDraft } from "./reply-draft";

const KEY = "arbor:email-reply-draft:requestId:r1";
const maya = { raw: "maya@x.com", email: "maya@x.com", valid: true };
const sam = { raw: "sam@y.com", email: "sam@y.com", valid: true };

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("clearSentDraft", () => {
  const sent: SavedDraft = { body: "Hi Maya", cc: [maya], typing: "", requestId: "attempt-1" };

  it("clears the draft that was sent", () => {
    saveDraft(KEY, sent);
    clearSentDraft(KEY, sent);
    expect(loadDraft(KEY)).toBeNull();
  });

  it("keeps a draft whose CCs changed after the send started, under the same send id", () => {
    saveDraft(KEY, { ...sent, cc: [maya, sam] });
    clearSentDraft(KEY, sent);
    expect(loadDraft(KEY)?.cc.map((r) => r.email)).toEqual(["maya@x.com", "sam@y.com"]);
  });

  it("keeps newer text, or a draft of another send", () => {
    saveDraft(KEY, { ...sent, body: "Hi Maya, one more thing" });
    clearSentDraft(KEY, sent);
    expect(loadDraft(KEY)?.body).toBe("Hi Maya, one more thing");

    saveDraft(KEY, { ...sent, requestId: "attempt-2" });
    clearSentDraft(KEY, sent);
    expect(loadDraft(KEY)?.requestId).toBe("attempt-2");
  });

  it("round-trips the send id", () => {
    saveDraft(KEY, sent);
    expect(loadDraft(KEY)).toEqual(sent);
  });
});

describe("two composers on one booking (two tabs)", () => {
  it("keeps the newer tab's draft when the older one finishes sending and empties", () => {
    const first = new Set<string>();
    const second = new Set<string>();
    const sent: SavedDraft = { body: "Hi Maya", cc: [], typing: "", requestId: "attempt-1" };
    autosaveDraft(KEY, sent, first);
    // The second tab writes a different reply while the first is still sending.
    autosaveDraft(KEY, { body: "Also, parking?", cc: [], typing: "", requestId: "attempt-2" }, second);

    clearSentDraft(KEY, sent);
    autosaveDraft(KEY, { body: "", cc: [], typing: "", requestId: "attempt-3" }, first);
    expect(loadDraft(KEY)?.body).toBe("Also, parking?");
  });

  it("still clears a composer's own draft when it is emptied", () => {
    const owned = new Set<string>();
    autosaveDraft(KEY, { body: "Hi", cc: [], typing: "", requestId: "attempt-1" }, owned);
    autosaveDraft(KEY, { body: "", cc: [], typing: "", requestId: "attempt-2" }, owned);
    expect(loadDraft(KEY)).toBeNull();
  });
});

describe("a pending send's options", () => {
  const pending: SavedDraft = {
    body: "Quote attached, sent for Alex",
    cc: [],
    typing: "",
    requestId: "attempt-1",
    sendAs: "manager",
    attachQuote: true,
  };

  it("comes back with its sender, attachment and send id, so a retry is the same email", () => {
    saveDraft(KEY, pending);
    expect(loadDraft(KEY)).toEqual(pending);
  });

  it("reads an older draft without them as sent by you with nothing attached", () => {
    saveDraft(KEY, { body: "Hi", cc: [], typing: "", requestId: "attempt-1" });
    expect(loadDraft(KEY)).toMatchObject({ sendAs: undefined, attachQuote: undefined });
  });

  it("keeps a draft whose sender or attachment changed after the send started", () => {
    saveDraft(KEY, { ...pending, attachQuote: undefined });
    clearSentDraft(KEY, pending);
    expect(loadDraft(KEY)?.body).toBe(pending.body);

    saveDraft(KEY, { ...pending, sendAs: undefined });
    clearSentDraft(KEY, pending);
    expect(loadDraft(KEY)?.body).toBe(pending.body);

    saveDraft(KEY, pending);
    clearSentDraft(KEY, pending);
    expect(loadDraft(KEY)).toBeNull();
  });
});

describe("a draft belongs to its booking", () => {
  const draft: SavedDraft = {
    body: "Hi Maya",
    cc: [sam],
    typing: "",
    requestId: "attempt-1",
    booking: { client: "maya@x.com", quoteId: "q1" },
  };

  it("comes back on the same booking, through a reload", () => {
    saveDraft(KEY, draft);
    const saved = loadDraft(KEY)!;
    expect(draftFits(saved, { client: "maya@x.com", quoteId: "q1" })).toBe(true);
  });

  it("isn't restored once the event moved to another quote or client", () => {
    saveDraft(KEY, draft);
    const saved = loadDraft(KEY)!;
    expect(draftFits(saved, { client: "maya@x.com", quoteId: "q2" })).toBe(false);
    expect(draftFits(saved, { client: "sam@y.com", quoteId: "q1" })).toBe(false);
  });

  it("follows a booking that gained its quote, and never restores a draft that names no booking", () => {
    expect(draftFits({ ...draft, booking: { client: "maya@x.com" } }, { client: "maya@x.com", quoteId: "q1" })).toBe(
      true,
    );
    expect(draftFits({ ...draft, booking: undefined }, { client: "maya@x.com", quoteId: "q1" })).toBe(false);
  });
});
