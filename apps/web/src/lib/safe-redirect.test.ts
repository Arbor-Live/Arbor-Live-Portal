import { describe, expect, it } from "vitest";
import { safeRedirectOrDashboard, safeRedirectPath, signInUrlFor } from "./safe-redirect";

describe("safeRedirectPath", () => {
  it("keeps same-origin paths with their query and hash", () => {
    expect(safeRedirectPath("/dashboard/events?tab=crew&x=1#top")).toBe(
      "/dashboard/events?tab=crew&x=1#top",
    );
  });

  it.each([
    "https://evil.example/dashboard",
    "//evil.example",
    "/\\evil.example",
    "\\\\evil.example",
    "dashboard/events",
    "/dash\nboard",
    "",
    null,
    undefined,
  ])("rejects %j", (target) => {
    expect(safeRedirectPath(target)).toBeNull();
    expect(safeRedirectOrDashboard(target)).toBe("/dashboard");
  });
});

describe("signInUrlFor", () => {
  it("carries the full path and query through ?redirect=", () => {
    const url = signInUrlFor("/dashboard/ops-center/invoices/abc?tab=payments");
    expect(url).toBe("/sign-in?redirect=%2Fdashboard%2Fops-center%2Finvoices%2Fabc%3Ftab%3Dpayments");
    expect(new URL(url, "http://x").searchParams.get("redirect")).toBe(
      "/dashboard/ops-center/invoices/abc?tab=payments",
    );
  });

  it("falls back to bare sign-in for a missing or unsafe target", () => {
    expect(signInUrlFor(null)).toBe("/sign-in");
    expect(signInUrlFor("//evil.example")).toBe("/sign-in");
  });
});
