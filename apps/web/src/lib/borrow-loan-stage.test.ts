import { describe, expect, test } from "vitest";
import { borrowStage } from "./borrow-loan-stage";

const END = 1_000_000;
const approved = { status: "approved", endAt: END };

describe("borrowStage", () => {
  test("review statuses pass through", () => {
    for (const status of ["submitted", "rejected", "cancelled"]) {
      expect(borrowStage({ status, endAt: END, pickedUpAt: 1 }, END + 1)).toBe(status);
    }
  });

  test("an approved request nobody scanned stays approved, even past its return date", () => {
    expect(borrowStage(approved, END - 1)).toBe("approved");
    expect(borrowStage(approved, END + 1)).toBe("approved");
  });

  test("picked up until the return date passes, then overdue", () => {
    expect(borrowStage({ ...approved, pickedUpAt: 5 }, END - 1)).toBe("picked_up");
    expect(borrowStage({ ...approved, pickedUpAt: 5 }, END)).toBe("picked_up");
    expect(borrowStage({ ...approved, pickedUpAt: 5 }, END + 1)).toBe("overdue");
  });

  test("a return date staff moved on the rental wins over the one requested", () => {
    const pickedUp = { ...approved, pickedUpAt: 5 };
    expect(borrowStage({ ...pickedUp, returnDueAt: END + 100 }, END + 1)).toBe("picked_up");
    expect(borrowStage({ ...pickedUp, returnDueAt: END - 100 }, END - 50)).toBe("overdue");
  });

  test("returned wins over overdue", () => {
    expect(borrowStage({ ...approved, pickedUpAt: 5, returnedAt: END + 10 }, END + 20)).toBe("returned");
  });
});
