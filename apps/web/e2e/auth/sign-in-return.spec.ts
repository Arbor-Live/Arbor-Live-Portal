import { expect, test } from "@playwright/test";
import { e2eEnv } from "../helpers/env";

test.describe("signed-out dashboard visits", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("sign-in brings you back to the exact dashboard URL, query included", async ({ page }) => {
    await page.goto("/dashboard/events?e2e-return=1", { waitUntil: "domcontentloaded" });

    await page.waitForURL(/\/sign-in\?redirect=/);
    expect(new URL(page.url()).searchParams.get("redirect")).toBe(
      "/dashboard/events?e2e-return=1",
    );

    await page.getByText("Welcome back").waitFor({ state: "visible" });
    await expect(page.getByRole("button", { name: "Sign in to dashboard" })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole("textbox").first().fill(e2eEnv.adminEmail);
    await page.locator('input[type="password"]').fill(e2eEnv.adminPassword);
    await page.getByRole("button", { name: "Sign in to dashboard" }).click();

    await page.waitForURL(/\/dashboard\/events\?e2e-return=1$/, { timeout: 30_000 });
  });

  test("the page's #hash survives sign-in", async ({ page }) => {
    await page.goto("/dashboard/artists/payments#payee", { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/sign-in\?redirect=/);
    expect(new URL(page.url()).searchParams.get("redirect")).toBe("/dashboard/artists/payments");
    expect(new URL(page.url()).hash).toBe("#payee");

    await page.getByText("Welcome back").waitFor({ state: "visible" });
    await expect(page.getByRole("button", { name: "Sign in to dashboard" })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole("textbox").first().fill(e2eEnv.adminEmail);
    await page.locator('input[type="password"]').fill(e2eEnv.adminPassword);
    await page.getByRole("button", { name: "Sign in to dashboard" }).click();

    await page.waitForURL(/\/dashboard\/artists\/payments#payee$/, { timeout: 30_000 });
  });

  test("a signed-out onboarding link keeps its path and org through sign-in", async ({ page }) => {
    await page.goto("/onboarding/artist?org=e2e-org", { waitUntil: "domcontentloaded" });
    await page.waitForURL(/\/sign-in\?redirect=/);
    expect(new URL(page.url()).searchParams.get("redirect")).toBe(
      "/onboarding/artist?org=e2e-org",
    );
  });

  test("an off-site redirect target is ignored", async ({ page }) => {
    await page.goto("/sign-in?redirect=/%5Cevil.example", { waitUntil: "domcontentloaded" });
    await page.getByText("Welcome back").waitFor({ state: "visible" });
    await expect(page.getByRole("button", { name: "Sign in to dashboard" })).toBeEnabled({
      timeout: 30_000,
    });
    await page.getByRole("textbox").first().fill(e2eEnv.adminEmail);
    await page.locator('input[type="password"]').fill(e2eEnv.adminPassword);
    await page.getByRole("button", { name: "Sign in to dashboard" }).click();

    await page.waitForURL((url) => url.pathname.startsWith("/dashboard"), { timeout: 30_000 });
    expect(new URL(page.url()).hostname).not.toBe("evil.example");
    expect(page.url()).not.toContain("evil.example");
  });
});
