import { expect, test } from "@playwright/test";
import { signInWithCredentials } from "../helpers/auth";
import { runConvex } from "../helpers/convex";

const EMAIL = "e2e-org-switch@arborlive.test";
const PASSWORD = "E2eTestPassword1!";
const ACT_NAME = "E2E Switch Act";

test.describe("switching organization from the sidebar", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeAll(() => {
    runConvex("e2eHelpers:ensureBandPayeeUser", {
      email: EMAIL,
      password: PASSWORD,
      name: "E2E Org Switcher",
      bandName: ACT_NAME,
      orgSlug: "e2e-org-switch-act",
      organizationType: "dj",
    });
    runConvex("e2eHelpers:ensureCrewUser", {
      email: EMAIL,
      password: PASSWORD,
      name: "E2E Org Switcher",
    });
  });

  test("from a staff-only page to an artist org lands on that artist's home, not a refusal", async ({
    page,
  }) => {
    await signInWithCredentials(page, EMAIL, PASSWORD);

    await page.goto("/dashboard/ops-center/settings");
    await expect(page.getByText("Admin access required").first()).toBeVisible({ timeout: 30_000 });

    await page.locator('[data-slot="sidebar"]').getByRole("combobox").first().click();
    await page.getByRole("option", { name: new RegExp(ACT_NAME) }).click();

    await page.waitForURL((url) => url.pathname === "/dashboard", { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Your shows" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText("Admin access required")).toHaveCount(0);
  });
});
