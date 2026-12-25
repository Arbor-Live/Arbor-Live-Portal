import { expect, type Locator, type Page } from "@playwright/test";

/** Pick a pickup/return window a few days out, on the picker's visible month. */
export async function fillBorrowWindow(page: Page, form: Locator) {
  await form.getByTestId("date-time-range-picker").click();
  const popover = page.locator("[data-slot='popover-content']").last();
  await expect(popover).toBeVisible({ timeout: 5_000 });
  const today = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", day: "numeric" }).format(
      new Date(),
    ),
  );
  let day = today + 2;
  if (day > 26) {
    await popover.getByRole("button", { name: /next/i }).click();
    day = 5;
  }
  await popover
    .locator("[data-slot='calendar'] button:not([data-outside])")
    .filter({ hasText: new RegExp(`^${day}$`) })
    .click();
  const times = popover.locator("input[type='time']");
  await times.nth(0).fill("10:00");
  await times.nth(1).fill("18:00");
  await page.keyboard.press("Escape");
}
