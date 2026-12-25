import { test, expect } from "@playwright/test";
import { runConvex } from "../helpers/convex";

test.describe("show file faders, FX and signal flow", () => {
  test.beforeEach(async ({ page }) => {
    const seeded = runConvex("e2eHelpers:seedShowFileNight", {
      eventTitle: `E2E Show Views ${Date.now()}`,
    }) as { eventPath: string };
    await page.goto(`${seeded.eventPath}/show-file`);
    await expect(page.getByTestId("show-file-studio")).toBeVisible({ timeout: 30_000 });
  });

  test("arranges a fader by hand and keeps it", async ({ page }) => {
    await page.getByRole("radio", { name: "Faders" }).click();
    const setup = page.getByTestId("fader-setup");
    await setup.getByRole("radio", { name: "Custom" }).click();

    await setup.locator('[data-testid="fader-cell"][data-fader="1"]').click();
    await page.getByRole("button", { name: /^Kick/ }).click();
    const first = setup.locator('[data-testid="fader-cell"][data-fader="1"]');
    await expect(first).toContainText("Kick");
    // Choosing closes the picker.
    await expect(page.getByText("Fader 1 rides")).toBeHidden();
    // Fader 12 is always the walk-in music.
    await expect(setup.locator('[data-testid="fader-cell"][data-fader="12"]')).toContainText("USB 1/2");

    await expect(page.getByTestId("show-file-save-status")).toHaveText("Saved", { timeout: 15_000 });
    await page.reload();
    await page.getByRole("radio", { name: "Faders" }).click({ timeout: 30_000 });
    await expect(first).toContainText("Kick");
  });

  test("switches a vocal's pitch correction off and the rack follows", async ({ page }) => {
    await page.getByRole("radio", { name: "FX", exact: true }).click();
    const rack = page.getByTestId("fx-rack");
    await expect(rack.getByText("Vocal reverb (hall)")).toBeVisible({ timeout: 30_000 });
    await expect(rack.getByTestId("fx-slot-12")).toContainText("Pitch correction");

    for (const toggle of await rack.getByRole("switch", { name: "Pitch correction" }).all()) {
      await toggle.click();
    }
    await expect(rack.getByText("PCORR")).toHaveCount(0, { timeout: 30_000 });
  });

  test("follows a channel through the rig, and learn mode explains the words", async ({ page }) => {
    await page.locator('[data-testid="faceplate-socket"][data-row-key="vox.lead#0"]').click();
    await page.getByRole("radio", { name: "Signal flow" }).click();
    const flow = page.getByTestId("signal-flow");
    await flow.locator('[data-stage="stagebox"]').click();
    await expect(page.getByTestId("signal-flow-explain")).toContainText("Snake A");
    // The explanation opens right under the step (or its row), and leaves the steps their width.
    const step = (await flow.locator('[data-stage="stagebox"]').boundingBox())!;
    const explain = (await page.getByTestId("signal-flow-explain").boundingBox())!;
    expect(step.width).toBeGreaterThan(80);
    expect(explain.y).toBeGreaterThanOrEqual(step.y + step.height);
    expect(explain.y - (step.y + step.height)).toBeLessThan(60);

    await page.getByTestId("learn-mode-toggle").click();
    await page.getByTestId("signal-flow-explain").locator('[data-term="socket"]').click();
    await expect(page.getByText("One numbered XLR input on the stage box.")).toBeVisible();
  });
});
