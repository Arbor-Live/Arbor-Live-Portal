import { describe, expect, it } from "vitest";
import {
  clampReturnPath,
  safeRedirectOrDashboard,
  safeRedirectPath,
  signInUrlFor,
  withHash,
} from "./safe-redirect";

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

describe("clampReturnPath", () => {
  it("keeps a path that fits", () => {
    expect(clampReturnPath("/dashboard/events?tab=crew")).toBe("/dashboard/events?tab=crew");
  });

  it("drops the query when the encoded path is over about 2,000 characters", () => {
    const long = `/dashboard/events?q=${"a".repeat(2500)}`;
    expect(clampReturnPath(long)).toBe("/dashboard/events");
    expect(signInUrlFor(long)).toBe("/sign-in?redirect=%2Fdashboard%2Fevents");
  });

  it("gives up when even the path is too long", () => {
    expect(clampReturnPath(`/${"a".repeat(2500)}`)).toBeNull();
    expect(signInUrlFor(`/${"a".repeat(2500)}`)).toBe("/sign-in");
  });
});

describe("signInUrlFor fallback", () => {
  it("uses the fallback when the header is missing or unsafe", () => {
    expect(signInUrlFor(null, "/onboarding")).toBe("/sign-in?redirect=%2Fonboarding");
    expect(signInUrlFor("//evil.example", "/onboarding")).toBe("/sign-in?redirect=%2Fonboarding");
    expect(signInUrlFor("/onboarding/artist?org=abc", "/onboarding")).toBe(
      "/sign-in?redirect=%2Fonboarding%2Fartist%3Forg%3Dabc",
    );
  });
});

describe("withHash", () => {
  it("adds the page's hash to the target", () => {
    expect(withHash("/dashboard/artists/payments", "#payee")).toBe("/dashboard/artists/payments#payee");
    expect(withHash("/dashboard/artists/payments?x=1", "#payee")).toBe(
      "/dashboard/artists/payments?x=1#payee",
    );
  });

  it("keeps a hash the target already has, and ignores an empty or unsafe one", () => {
    expect(withHash("/a#own", "#payee")).toBe("/a#own");
    expect(withHash("/a", "")).toBe("/a");
    expect(withHash("/a", "#")).toBe("/a");
    expect(withHash("/a", "#x\\y")).toBe("/a");
  });
});
