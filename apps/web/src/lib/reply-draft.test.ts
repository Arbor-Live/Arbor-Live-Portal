import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  autosaveDraft,
  clearSentDraft,
  draftFits,
  type DraftToSave,
  loadDraft,
  saveDraft,
  type SavedDraft,
} from "./reply-draft";

const KEY = "arbor:email-reply-draft:requestId:r1";
const maya = { raw: "maya@x.com", email: "maya@x.com", valid: true };
const sam = { raw: "sam@y.com", email: "sam@y.com", valid: true };
const booking = { client: "maya@x.com", scope: "request:r1" };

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
    const sent: DraftToSave = { body: "Hi Maya", cc: [], typing: "", requestId: "attempt-1", booking };
    autosaveDraft(KEY, sent, first);
    // The second tab writes a different reply while the first is still sending.
    autosaveDraft(KEY, { body: "Also, parking?", cc: [], typing: "", requestId: "attempt-2", booking }, second);

    clearSentDraft(KEY, sent);
    autosaveDraft(KEY, { body: "", cc: [], typing: "", requestId: "attempt-3", booking }, first);
    expect(loadDraft(KEY)?.body).toBe("Also, parking?");
  });

  it("still clears a composer's own draft when it is emptied", () => {
    const owned = new Set<string>();
    autosaveDraft(KEY, { body: "Hi", cc: [], typing: "", requestId: "attempt-1", booking }, owned);
    autosaveDraft(KEY, { body: "", cc: [], typing: "", requestId: "attempt-2", booking }, owned);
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
  const draft: DraftToSave = {
    body: "Hi Maya",
    cc: [sam],
    typing: "",
    requestId: "attempt-1",
    booking: { client: "maya@x.com", scope: "request:r1" },
  };

  it("comes back after a lost response with its send id, so the retry is the same email", () => {
    // What the composer saves as it sends.
    autosaveDraft(KEY, draft, new Set());
    const saved = loadDraft(KEY)!;
    expect(draftFits(saved, { client: "maya@x.com", scope: "request:r1" })).toBe(true);
    expect(saved.requestId).toBe("attempt-1");
  });

  it("survives its own request being quoted (the quote counts as that request)", () => {
    // `getForRecord.draftScope` stays `request:r1` once r1 has a quote.
    expect(draftFits(draft, { client: "maya@x.com", scope: "request:r1" })).toBe(true);
  });

  it("doesn't follow an event to another request's quote, even for the same client", () => {
    expect(draftFits(draft, { client: "maya@x.com", scope: "request:r2" })).toBe(false);
    expect(draftFits(draft, { client: "maya@x.com", scope: "quote:q9" })).toBe(false);
    expect(draftFits(draft, { client: "sam@y.com", scope: "request:r1" })).toBe(false);
  });

  it("follows an event with no request onto a quote with none, for the same client only", () => {
    const eventDraft = { ...draft, booking: { client: "maya@x.com", scope: "event:e1" } };
    expect(draftFits(eventDraft, { client: "maya@x.com", scope: "quote:q1" })).toBe(true);
    expect(draftFits(eventDraft, { client: "maya@x.com", scope: "request:r1" })).toBe(false);
    expect(draftFits(eventDraft, { client: "sam@y.com", scope: "quote:q1" })).toBe(false);
  });

  it("never restores a draft that names no booking", () => {
    expect(draftFits({ ...draft, booking: undefined }, { client: "maya@x.com", scope: "request:r1" })).toBe(false);
  });
});
