import { describe, expect, it } from "vitest";
import { chunk, chunkKeepingCasesTogether } from "./bulk-chunks";

describe("chunkKeepingCasesTogether", () => {
  it("keeps a selected case with its selected contents in one call, however the selection is ordered", () => {
    const singles = Array.from({ length: 98 }, (_, index) => `s${index}`);
    const parents: Record<string, string> = { m1: "case", m2: "case", m3: "case" };
    const ids = [...singles, "m1", "case", "m2", "m3"];

    const calls = chunkKeepingCasesTogether(ids, (id) => parents[id], 100);

    expect(calls.every((call) => call.length <= 100)).toBe(true);
    expect(calls.flat().sort()).toEqual([...ids].sort());
    const callOf = (id: string) => calls.findIndex((call) => call.includes(id));
    expect(new Set(["case", "m1", "m2", "m3"].map(callOf)).size).toBe(1);
  });

  it("keeps nested cases together down the chain", () => {
    const parents: Record<string, string> = { inner: "outer", mic: "inner" };
    const filler = Array.from({ length: 99 }, (_, index) => `f${index}`);

    const calls = chunkKeepingCasesTogether([...filler, "mic", "inner", "outer"], (id) => parents[id], 100);

    const callOf = (id: string) => calls.findIndex((call) => call.includes(id));
    expect(new Set(["outer", "inner", "mic"].map(callOf)).size).toBe(1);
  });

  it("does not tie a unit to a container that isn't selected", () => {
    const calls = chunkKeepingCasesTogether(["a", "b"], () => "unselected-case", 1);

    expect(calls).toEqual([["a"], ["b"]]);
  });

  it("splits a single group larger than a call", () => {
    const parents: Record<string, string> = {};
    const members = Array.from({ length: 5 }, (_, index) => `m${index}`);
    for (const member of members) parents[member] = "case";

    const calls = chunkKeepingCasesTogether(["case", ...members], (id) => parents[id], 4);

    expect(calls.map((call) => call.length)).toEqual([4, 2]);
  });
});

describe("chunk", () => {
  it("cuts rows into runs of the call size", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
