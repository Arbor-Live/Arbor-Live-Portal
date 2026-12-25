import { test, expect, type Page } from "@playwright/test";
import { pollConvex, runConvex } from "../helpers/convex";
import { fillSearchableSelectQuery } from "../helpers/select";

type PullListState = {
  lineCount: number;
  totalPieces: number;
  lines: Array<{ label: string; lineKind: string; quantityRequired: number }>;
};

async function openPullListEditor(page: Page) {
  await page.getByRole("button", { name: "Edit list" }).click();
  await expect(page.getByText("Edit pull list")).toBeVisible({ timeout: 20_000 });
}

test.describe("pull list editor", () => {
  test("a changed line quantity saves on its own and survives a reload", async ({ page }) => {
    test.setTimeout(120_000);

    const seeded = runConvex("e2eHelpers:seedDryHireWithPullList", {
      title: `E2E Pull List ${Date.now()}`,
    }) as { eventId: string; typeName: string; equipmentPath: string };

    await page.goto(seeded.equipmentPath);
    await expect(page.getByRole("heading", { name: "What to pull" })).toBeVisible({
      timeout: 30_000,
    });

    await expect(page.getByText(/1 line · 1 piece total/)).toBeVisible({ timeout: 25_000 });
    await openPullListEditor(page);

    const editorRow = page
      .locator("div.rounded-md.border.bg-background")
      .filter({ hasText: seeded.typeName })
      .first();
    await editorRow.locator("input").fill("4");

    // Quantities save themselves a moment after the last change.
    await expect(page.getByTestId("pull-list-save-state")).toHaveText("Saved", { timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Save pull list" })).toHaveCount(0);

    const saved = await pollConvex<PullListState>(
      "e2eHelpers:getPullListState",
      { eventId: seeded.eventId },
      (row) => row?.lines.some((line) => line.quantityRequired === 4) ?? false,
    );
    expect(saved.lineCount).toBe(1);
    expect(saved.totalPieces).toBe(4);

    await page.reload();
    await expect(page.getByRole("heading", { name: "What to pull" })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText(/1 line · 4 pieces/)).toBeVisible({ timeout: 25_000 });
  });

  test("admin can add an inventory type line to the pull list", async ({ page }) => {
    test.setTimeout(120_000);

    const seeded = runConvex("e2eHelpers:seedDryHireWithPullList", {
      title: `E2E Pull List Add ${Date.now()}`,
    }) as { eventId: string; typeName: string; equipmentPath: string };

    await page.goto(seeded.equipmentPath);
    await expect(page.getByRole("heading", { name: "What to pull" })).toBeVisible({
      timeout: 30_000,
    });

    await expect(page.getByText(/1 line · 1 piece total/)).toBeVisible({ timeout: 25_000 });
    await openPullListEditor(page);

    // Server-side search keeps the picker off the full inventory catalog.
    await page.getByTestId("searchable-select-trigger").first().click();
    const menu = page.getByTestId("searchable-select-menu");
    await expect(menu).toBeVisible({ timeout: 20_000 });
    await fillSearchableSelectQuery(menu, seeded.typeName);
    await menu.getByRole("option", { name: seeded.typeName }).first().click();

    await page
      .locator("div.space-y-1")
      .filter({ has: page.getByText("Qty", { exact: true }) })
      .locator("input")
      .fill("2");

    await page.getByRole("button", { name: "Add", exact: true }).click();

    const saved = await pollConvex<PullListState>(
      "e2eHelpers:getPullListState",
      { eventId: seeded.eventId },
      (row) => (row?.lineCount ?? 0) >= 2,
    );
    expect(saved.lineCount).toBe(2);
    expect(saved.totalPieces).toBe(3);
    expect(saved.lines.map((line) => line.label)).toContain(seeded.typeName);
  });
});
