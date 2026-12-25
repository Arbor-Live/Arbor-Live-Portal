import { expect, test } from "@playwright/test";
import { signInWithCredentials } from "../helpers/auth";
import { runConvex } from "../helpers/convex";

const PASSWORD = "E2eTestPassword1!";
const ARTIST_TYPES = [
  { type: "dj", label: "DJ" },
  { type: "singer_songwriter", label: "singer-songwriter" },
  { type: "other", label: "other act" },
] as const;

test.describe("artist home for every artist type", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  for (const { type, label } of ARTIST_TYPES) {
    test(`a ${label} lands on Your shows, not the Arbor internal page`, async ({ page }) => {
      const email = `e2e-home-${type}@arborlive.test`;
      runConvex("e2eHelpers:ensureBandPayeeUser", {
        email,
        password: PASSWORD,
        name: `E2E ${label}`,
        bandName: `E2E ${label} act`,
        orgSlug: `e2e-home-${type}`,
        organizationType: type,
      });

      await signInWithCredentials(page, email, PASSWORD);
      await page.goto("/dashboard");

      await expect(page.getByRole("heading", { name: "Your shows" })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.getByText("Arbor Internal Only")).toHaveCount(0);
    });
  }
});
