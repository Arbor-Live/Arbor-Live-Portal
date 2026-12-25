import { describe, expect, it } from "vitest";
import {
  commitTyped,
  isValidEmail,
  matchesRecipient,
  parseRecipient,
  splitRecipients,
} from "./email-recipients";

const emails = (list: { email: string }[]) => list.map((recipient) => recipient.email);

describe("isValidEmail", () => {
  it("matches the server's plain-address rule", () => {
    expect(isValidEmail("maya@client.test")).toBe(true);
    expect(isValidEmail(" maya@client.test ")).toBe(true);
    expect(isValidEmail("maya@client")).toBe(false);
    expect(isValidEmail("maya@")).toBe(false);
    expect(isValidEmail("maya rivera@client.test")).toBe(false);
    expect(isValidEmail("<maya@client.test>")).toBe(false);
  });
});

describe("parseRecipient", () => {
  it("lowercases a valid address", () => {
    expect(parseRecipient("Maya@Client.TEST")).toEqual({
      raw: "Maya@Client.TEST",
      email: "maya@client.test",
      valid: true,
    });
  });

  it("reads a display name and strips quotes and mailto", () => {
    expect(parseRecipient('"Rivera, Maya" <mailto:Maya@client.test>')).toEqual({
      raw: '"Rivera, Maya" <mailto:Maya@client.test>',
      email: "maya@client.test",
      name: "Rivera, Maya",
      valid: true,
    });
  });

  it("keeps what was typed for an invalid address", () => {
    expect(parseRecipient("maya@")).toEqual({ raw: "maya@", email: "maya@", valid: false });
  });

  it("ignores blank text", () => {
    expect(parseRecipient("   ")).toBeNull();
  });
});

describe("splitRecipients", () => {
  it("keeps a comma inside a name with escaped quotes", () => {
    const parsed = splitRecipients('"Doe \\"Jane, Smith\\"" <jane@example.com>, sam@y.com');
    expect(parsed.map((r) => [r.email, r.name, r.valid])).toEqual([
      ["jane@example.com", 'Doe "Jane, Smith"', true],
      ["sam@y.com", undefined, true],
    ]);
  });

  it("splits on commas, semicolons, newlines and spaces", () => {
    expect(emails(splitRecipients("a@x.com, b@x.com;c@x.com\nd@x.com e@x.com"))).toEqual([
      "a@x.com",
      "b@x.com",
      "c@x.com",
      "d@x.com",
      "e@x.com",
    ]);
  });

  it("keeps a name with its address, even with a comma in quotes", () => {
    const parsed = splitRecipients('Maya Rivera <maya@x.com>, "Lee, Jordan" <jordan@y.com>');
    expect(parsed.map(({ email, name }) => ({ email, name }))).toEqual([
      { email: "maya@x.com", name: "Maya Rivera" },
      { email: "jordan@y.com", name: "Lee, Jordan" },
    ]);
  });

  it("keeps order, and never folds an address into the next one's name", () => {
    const parsed = splitRecipients("sam@y.com Maya Rivera <maya@x.com> jo@z.com");
    expect(parsed.map(({ email, name }) => ({ email, name }))).toEqual([
      { email: "sam@y.com", name: undefined },
      { email: "maya@x.com", name: "Maya Rivera" },
      { email: "jo@z.com", name: undefined },
    ]);
  });

  it("reads an address used as its own name as one person", () => {
    for (const text of ['"maya@x.com" <maya@x.com>', "maya@x.com <maya@x.com>"]) {
      const parsed = splitRecipients(text);
      expect(parsed.map(({ email, valid }) => ({ email, valid }))).toEqual([{ email: "maya@x.com", valid: true }]);
    }
  });

  it("marks the invalid ones without dropping them", () => {
    expect(splitRecipients("ok@x.com, nope").map((r) => r.valid)).toEqual([true, false]);
  });

  it("drops empty pieces", () => {
    expect(splitRecipients(" , ;; \n ")).toEqual([]);
  });
});

describe("commitTyped", () => {
  it("turns a valid address into a pill when a space follows it", () => {
    const result = commitTyped("maya@client.test ");
    expect(emails(result.committed)).toEqual(["maya@client.test"]);
    expect(result.draft).toBe("");
  });

  it("keeps typing through a space after a name, to search suggestions", () => {
    expect(commitTyped("Sam ")).toEqual({ committed: [], draft: "Sam " });
  });

  it("commits anything before a comma, invalid included", () => {
    const result = commitTyped("bob@, sa");
    expect(result.committed).toMatchObject([{ email: "bob@", valid: false }]);
    expect(result.draft).toBe("sa");
  });

  it("waits for an open bracket or quote to close", () => {
    expect(commitTyped("Maya Rivera <maya@x.com, ")).toEqual({
      committed: [],
      draft: "Maya Rivera <maya@x.com, ",
    });
    expect(commitTyped('"Lee, ')).toEqual({ committed: [], draft: '"Lee, ' });
  });

  it("commits a finished name and address on the space after it", () => {
    const result = commitTyped("Maya Rivera <maya@x.com> ");
    expect(result.committed).toMatchObject([{ email: "maya@x.com", name: "Maya Rivera" }]);
    expect(result.draft).toBe("");
  });

  it("leaves a plain word being typed alone", () => {
    expect(commitTyped("maya@cl")).toEqual({ committed: [], draft: "maya@cl" });
  });

  it("clears a draft that was only separators", () => {
    expect(commitTyped(", ")).toEqual({ committed: [], draft: "" });
  });
});

describe("matchesRecipient", () => {
  it("finds by name or address, ignoring case", () => {
    const sam = { email: "sam@venue.test", name: "Sam Venue" };
    expect(matchesRecipient(sam, "VEN")).toBe(true);
    expect(matchesRecipient(sam, "sam@")).toBe(true);
    expect(matchesRecipient(sam, "maya")).toBe(false);
    expect(matchesRecipient(sam, "")).toBe(true);
  });

  it("offers nothing but the same address once a whole address is typed", () => {
    const asam = { email: "asam@stanford.edu", name: "A. Sam" };
    expect(matchesRecipient(asam, "sam@stanford.edu")).toBe(false);
    expect(matchesRecipient(asam, "ASAM@stanford.edu")).toBe(true);
    expect(matchesRecipient(asam, "sam@stanford")).toBe(true);
  });
});
