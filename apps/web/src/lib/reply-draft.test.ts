import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { autosaveDraft, clearSentDraft, loadDraft, saveDraft, type SavedDraft } from "./reply-draft";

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
