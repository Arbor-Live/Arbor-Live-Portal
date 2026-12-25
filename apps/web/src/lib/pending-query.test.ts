import { describe, expect, it } from "vitest";
import { PendingQuery } from "./pending-query";

describe("PendingQuery", () => {
  it("keeps a newer pick when an older pane's action finishes before that pick commits", () => {
    const query = new PendingQuery("view=unmatched&email=a");
    // Staff pick B; the router hasn't rendered it yet.
    query.apply({ email: "b" });
    // A's filing finishes now: A is no longer the open one.
    expect(query.isOpen("email", "a")).toBe(false);
    expect(query.isOpen("email", "b")).toBe(true);
  });

  it("lets an action finish normally when nothing else was picked", () => {
    const query = new PendingQuery("view=unmatched&email=a");
    expect(query.isOpen("email", "a")).toBe(true);
    expect(query.apply({ view: null, email: null, thread: "t1" })).toBe("thread=t1");
  });

  it("builds on the latest asked-for query, then follows what the router commits", () => {
    const query = new PendingQuery("view=mine");
    expect(query.apply({ thread: "t1" })).toBe("view=mine&thread=t1");
    expect(query.apply({ thread: "t2" })).toBe("view=mine&thread=t2");
    query.commit("thread=t9");
    expect(query.isOpen("thread", "t9")).toBe(true);
  });
});
