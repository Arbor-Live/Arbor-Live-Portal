import path from "node:path";
import { test, expect } from "@playwright/test";
import { runConvex } from "../helpers/convex";

/** Arbor's own blueprint is a valid full WING snapshot to upload. */
const DEFAULT_SNAP = path.join(__dirname, "../../../../packages/show-file/templates/Default.snap");

test.describe("show file starting file", () => {
  test("a venue's house file is used by the room's show; an event file wins; a bad file is refused", async ({
    page,
  }) => {
    const seeded = runConvex("e2eHelpers:seedShowFileNight", {
      eventTitle: `E2E Starting File ${Date.now()}`,
    }) as { eventPath: string; venueName: string };

    await page.goto(`${seeded.eventPath}/show-file`);
    const card = page.getByTestId("starting-file-card");
    await expect(card).toBeVisible({ timeout: 30_000 });
    const source = page.getByTestId("starting-file-source");
    await expect(source).toHaveText("Arbor’s default WING setup");

    // The show sits in "Main room"; a file set on its building reaches the room.
    let [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      card.getByRole("button", { name: `Upload the starting file for ${seeded.venueName}` }).click(),
    ]);
    await chooser.setFiles(DEFAULT_SNAP);
    await expect(source).toContainText("house file", { timeout: 20_000 });
    await expect(source).toContainText(seeded.venueName);
    await expect(source).toContainText("Default.snap");
    await expect(card.getByLabel("FX engines in the starting file")).toContainText("FX2 PLATE");

    // A file that isn't a snapshot is refused before upload.
    [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      card.getByRole("button", { name: "Upload the starting file for This event only" }).click(),
    ]);
    await chooser.setFiles({ name: "notes.snap", mimeType: "application/json", buffer: Buffer.from("not json") });
    await expect(page.getByText(/isn't a WING snapshot/)).toBeVisible();
    await expect(source).toContainText("house file");

    // The event's own file wins over the venue's.
    [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      card.getByRole("button", { name: "Upload the starting file for This event only" }).click(),
    ]);
    await chooser.setFiles(DEFAULT_SNAP);
    await expect(source).toContainText("This event’s own", { timeout: 20_000 });
  });
});
