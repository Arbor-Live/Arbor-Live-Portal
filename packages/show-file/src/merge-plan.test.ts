import { describe, expect, it } from "vitest";
import { DEFAULT_PATCH_PLAN, mergePatchPlans, patchPlanKey, type PatchPlan } from "./index";

const plan = (edits: PatchPlan["edits"], rest: Partial<PatchPlan> = {}): PatchPlan => ({
  ...DEFAULT_PATCH_PLAN,
  ...rest,
  ...(edits ? { edits } : {}),
});

describe("merging two people's patch edits", () => {
  it("keeps both sides' changes, even on the same row", () => {
    const base = plan({ rows: [{ key: "kick#0", name: "Kick" }] });
    const mine = plan({ rows: [{ key: "kick#0", name: "Kick In" }] });
    const theirs = plan(
      { rows: [{ key: "kick#0", name: "Kick", color: 3 }], custom: [{ id: "host", name: "Host mic" }] },
      { secondSnake: true },
    );
    expect(mergePatchPlans(base, mine, theirs)).toEqual(
      plan(
        { rows: [{ key: "kick#0", name: "Kick In", color: 3 }], custom: [{ id: "host", name: "Host mic" }] },
        { secondSnake: true },
      ),
    );
  });

  it("undoes my rename without deleting the mic a teammate added", () => {
    // Saved: my rename. Theirs: my rename plus their mic. The undo step: neither.
    const saved = plan({ rows: [{ key: "kick#0", name: "Kick In" }] });
    const theirs = plan({ rows: [{ key: "kick#0", name: "Kick In" }], custom: [{ id: "host", name: "Host mic" }] });
    expect(mergePatchPlans(saved, DEFAULT_PATCH_PLAN, theirs)).toEqual(
      plan({ custom: [{ id: "host", name: "Host mic" }] }),
    );
  });

  it("undoes my rename without losing the colour a teammate gave the same channel", () => {
    const saved = plan({ rows: [{ key: "kick#0", name: "Kick In" }] });
    const theirs = plan({ rows: [{ key: "kick#0", name: "Kick In", color: 3 }] });
    expect(mergePatchPlans(saved, DEFAULT_PATCH_PLAN, theirs)).toEqual(plan({ rows: [{ key: "kick#0", color: 3 }] }));
  });

  it("prefers mine when both changed the same setting, and a delete over a change", () => {
    const base = plan({ rows: [{ key: "a", name: "A" }], custom: [{ id: "x", name: "X" }] });
    const mine = plan({ rows: [{ key: "a", name: "Mine" }] });
    const theirs = plan({ rows: [{ key: "a", name: "Theirs" }], custom: [{ id: "x", name: "X2" }] });
    expect(mergePatchPlans(base, mine, theirs)).toEqual(plan({ rows: [{ key: "a", name: "Mine" }] }));
  });

  it("compares plans whatever order their fields are in", () => {
    expect(patchPlanKey({ scopeScenes: true, secondSnake: false })).toBe(
      patchPlanKey({ secondSnake: false, scopeScenes: true }),
    );
    expect(patchPlanKey(null)).toBe(patchPlanKey(DEFAULT_PATCH_PLAN));
  });
});
