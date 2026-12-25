import { test, expect } from "@playwright/test";
import { adminAuthFile } from "../helpers/auth";
import { runConvex } from "../helpers/convex";

type SeededAsset = { assetId: string; typeName: string; publicPath: string };

test.describe("public lost and found", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("a tagged asset renders its public /e/{assetId} record", async ({ page }) => {
    const seeded = runConvex("e2eHelpers:seedLostFoundAsset", {}) as {
      assetId: string;
      typeName: string;
      publicPath: string;
    };

    await page.goto(seeded.publicPath);
    await expect(page.getByText("Asset Record").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(seeded.assetId).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(seeded.typeName).first()).toBeVisible({ timeout: 20_000 });
  });

  test("an unknown asset tag shows the not-found state", async ({ page }) => {
    await page.goto(`/e/E2E-DOES-NOT-EXIST-${Date.now()}`);
    await expect(page.getByText("Equipment not found").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText("Unknown asset").first()).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("staff action bar on the public tag page", () => {
  test.describe("signed in as Arbor staff", () => {
    test.use({ storageState: adminAuthFile });

    test("shows the unit's actions above the finder page", async ({ page }) => {
      const seeded = runConvex("e2eHelpers:seedLostFoundAsset", {}) as SeededAsset;

      await page.goto(seeded.publicPath);
      const bar = page.getByTestId("staff-equipment-bar");
      await expect(bar).toBeVisible({ timeout: 30_000 });
      await expect(bar.getByText(seeded.assetId)).toBeVisible();
      await expect(bar.getByRole("link", { name: "Open in inventory" })).toBeVisible();
      await expect(bar.getByRole("link", { name: "Report damage" })).toBeVisible();
      await expect(page.getByText("Asset Record").first()).toBeVisible();
    });
  });

  test.describe("anonymous", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("sees the finder page without the bar", async ({ page }) => {
      const seeded = runConvex("e2eHelpers:seedLostFoundAsset", {}) as SeededAsset;

      await page.goto(seeded.publicPath);
      await expect(page.getByText("Asset Record").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("staff-equipment-bar")).toHaveCount(0);
    });
  });
});
