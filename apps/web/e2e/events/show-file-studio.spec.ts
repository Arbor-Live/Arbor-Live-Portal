import { test, expect } from "@playwright/test";
import { runConvex } from "../helpers/convex";

test.describe("show file studio", () => {
  test("builds the patch from the riders, takes edits and keeps them", async ({ page }) => {
    const seeded = runConvex("e2eHelpers:seedShowFileNight", {
      eventTitle: `E2E Show File ${Date.now()}`,
    }) as { eventPath: string };

    await page.goto(`${seeded.eventPath}/show-file`);
    const studio = page.getByTestId("show-file-studio");
    await expect(studio).toBeVisible({ timeout: 30_000 });
    // 14 rows across three bands; one box, keys run mono to fit.
    await expect(page.getByTestId("show-file-summary")).toContainText("14 channels");

    // Second snake from the night panel.
    await page.getByRole("radio", { name: "Two snakes" }).click();
    await expect(page.getByTestId("show-file-summary")).toContainText("/32 sockets");

    // Rename from the inspector.
    await studio.locator('[data-testid="faceplate-socket"][data-row-key="vox.lead#0"]').click();
    const inspector = page.getByTestId("channel-inspector");
    const name = inspector.getByLabel("Desk name");
    await name.fill("FOH vocal");
    await name.press("Enter");
    await expect(
      studio.locator('[data-testid="faceplate-socket"][data-row-key="vox.lead#0"]'),
    ).toContainText("FOH vocal");

    // A write-in on an empty socket.
    await page.keyboard.press("Escape");
    await studio.getByTestId("faceplate-socket-empty").first().click();
    const dialog = page.getByTestId("write-in-dialog");
    await dialog.getByRole("button", { name: "Host mic" }).click();
    await dialog.getByRole("button", { name: "Add input" }).click();
    await expect(studio.getByText("Host mic")).toBeVisible();
    await expect(page.getByTestId("show-file-summary")).toContainText("15 channels");

    // Undo takes the write-in back off; redo restores it.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByTestId("show-file-summary")).toContainText("14 channels");
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(page.getByTestId("show-file-summary")).toContainText("15 channels");

    // An edit can still be undone after it saved.
    const saveStatus = page.getByTestId("show-file-save-status");
    await expect(saveStatus).toHaveText("Saved", { timeout: 15_000 });
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByTestId("show-file-summary")).toContainText("14 channels");
    await expect(saveStatus).toHaveText("Saved", { timeout: 15_000 });
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(page.getByTestId("show-file-summary")).toContainText("15 channels");

    await expect(saveStatus).toHaveText("Saved", { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId("show-file-summary")).toContainText("15 channels", { timeout: 30_000 });
    await expect(
      page.locator('[data-testid="faceplate-socket"][data-row-key="vox.lead#0"]'),
    ).toContainText("FOH vocal");
  });

  test("applies a quick command from the assistant bar, with undo", async ({ page }) => {
    const seeded = runConvex("e2eHelpers:seedShowFileNight", {
      eventTitle: `E2E Assistant ${Date.now()}`,
    }) as { eventPath: string };
    await page.goto(`${seeded.eventPath}/show-file`);
    await expect(page.getByTestId("show-file-studio")).toBeVisible({ timeout: 30_000 });

    await page.keyboard.press("/");
    await expect(page.getByTestId("show-file-assistant")).toBeFocused();
    await page.keyboard.type("rename maya to Maya Vox");
    await page.keyboard.press("Enter");
    const vox = page.locator('[data-testid="faceplate-socket"][data-row-key="vox.lead#0"]');
    await expect(vox).toContainText("Maya Vox");
    await page.getByRole("button", { name: "Undo" }).last().click();
    await expect(vox).not.toContainText("Maya Vox");
  });

  test("adopts a name changed on the desk from a scene file", async ({ page }) => {
    const seeded = runConvex("e2eHelpers:seedShowFileNight", {
      eventTitle: `E2E Desk Import ${Date.now()}`,
    }) as { eventPath: string };
    await page.goto(`${seeded.eventPath}/show-file`);
    await expect(page.getByTestId("show-file-studio")).toBeVisible({ timeout: 30_000 });

    // Channel 10 is the first guitar on this bill; the desk renamed it.
    await page.getByTestId("desk-import-open").click();
    await page.locator("#desk-import-file").setInputFiles({
      name: "soundcheck.scn",
      mimeType: "text/plain",
      buffer: Buffer.from('#4.0# "Soundcheck"\n/ch/10/config "Strat" 1 RD 10\n'),
    });
    await expect(page.getByTestId("desk-import-changes")).toContainText("Guitar → Strat");
    await page.getByTestId("desk-import-apply").click();
    await expect(page.locator('[data-testid="faceplate-socket"][data-row-key="gtr#0"]')).toContainText("Strat");
  });
});
