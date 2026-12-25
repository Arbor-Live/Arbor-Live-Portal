import { test, expect } from "@playwright/test";
import { adminAuthFile } from "../helpers/auth";
import { fillBorrowWindow } from "../helpers/borrow";
import { pollConvex, runConvex } from "../helpers/convex";
import { pickSearchableOption } from "../helpers/select";

test.describe("one-time borrow links", () => {
  test.use({ storageState: adminAuthFile });

  test("someone without an account submits once through a link", async ({ page, browser }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    const typeName = `E2E Link Speaker ${stamp}`;
    const purpose = `E2E link borrow ${stamp}`;
    const label = `Riley ${stamp}`;
    runConvex("e2eHelpers:seedBorrowableInventoryType", { name: typeName });

    await page.goto("/dashboard/inventory/borrow-requests");
    await page.getByRole("button", { name: "Borrow links" }).click({ timeout: 25_000 });
    const links = page.getByTestId("borrow-links-dialog");
    await links.getByLabel("Who is it for? (optional)").fill(label);
    await links.getByRole("button", { name: "Create one-time link" }).click();
    const url = await links.getByLabel("New borrow link").inputValue({ timeout: 20_000 });
    const row = links.locator('[data-testid^="borrow-link-row-"]').filter({ hasText: label });
    await expect(row).toContainText("Open");

    // A separate context with no session: the borrower is signed out.
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    const guest = await context.newPage();
    await guest.goto(url);
    const form = guest.getByTestId("borrow-link-form");
    await expect(form).toBeVisible({ timeout: 25_000 });

    await form.getByRole("button", { name: "Continue to agreement" }).click();
    await expect(form.getByText("Enter your name.")).toBeVisible();
    await form.getByLabel("Your name").fill("Riley Borrower");
    await form.getByLabel("Your email").fill("riley-borrower@example.com");
    await form.getByLabel("Purpose").fill(purpose);
    await fillBorrowWindow(guest, form);
    await form.getByRole("radio", { name: "No, on campus" }).click();
    await pickSearchableOption(
      guest,
      form.getByTestId("searchable-select-trigger").last(),
      typeName,
      new RegExp(`^${typeName}`),
    );
    await form.getByRole("button", { name: "Continue to agreement" }).click();

    await expect(form.getByText("Step 2 of 2")).toBeVisible();
    for (const checkbox of await form.getByRole("checkbox").all()) await checkbox.click();
    await form.getByLabel("Full legal name (e-signature)").fill("Riley Borrower");
    await form.getByRole("button", { name: "Sign and submit" }).click();

    const submitted = guest.getByTestId("borrow-link-request");
    await expect(submitted).toContainText("Pending review", { timeout: 20_000 });
    await expect(submitted).toContainText(purpose);
    await pollConvex<{ status: string }>(
      "e2eHelpers:getLatestBorrowRequestByPurpose",
      { purpose },
      (request) => request?.status === "submitted",
    );

    // Used up: opening it again shows the request, not a second form.
    await guest.reload();
    await expect(submitted).toBeVisible({ timeout: 25_000 });
    await expect(form).toBeHidden();
    await expect(row).toContainText("Used");
    await context.close();
  });
});
