import { test, expect } from "@playwright/test";
import { waitForSentEmail } from "../helpers/email";
import { createDraftInvoiceWithArtistLine } from "../helpers/invoice";

const CLIENT_EMAIL = "e2e-email-framing@example.com";

/** The message sits between the email's own words, and what goes out is what the sheet showed. */
test("the send sheet shows the email around the message, catches a doubled greeting, and previews it", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  await createDraftInvoiceWithArtistLine(page, { label: `E2E Framing ${stamp}`, quantity: "1", rate: "100" });
  await page.getByTestId("invoice-client-card").getByRole("button", { name: /Billing details/ }).click();
  const emailField = page.locator("#invoice-clientEmail");
  await emailField.fill(CLIENT_EMAIL);
  await emailField.blur();

  const beforeSend = Date.now() - 5_000;
  await page.getByTestId("invoice-send-quote-to-client").click();
  await expect(page.getByRole("heading", { name: "Send quote to client" })).toBeVisible({ timeout: 25_000 });
  const field = page.getByTestId("email-message-field");
  await expect(field.getByTestId("email-frame-above")).toHaveText("Hi!", { timeout: 25_000 });
  await expect(field.getByTestId("email-frame-below")).toContainText("Best regards,");

  const message = page.locator("#quote-ready-message");
  await message.fill(`Hey Jordan, first line ${stamp}\nsecond line`);
  await expect(field.getByTestId("doubled-greeting")).toContainText("“Hey Jordan,” repeats the email's opening, “Hi!”");
  await field.getByRole("button", { name: "Remove “Hey Jordan,”" }).click();
  await expect(message).toHaveValue(`First line ${stamp}\nsecond line`);
  await expect(field.getByTestId("doubled-greeting")).toHaveCount(0);
  await field.getByRole("button", { name: "Undo" }).click();
  await expect(message).toHaveValue(`Hey Jordan, first line ${stamp}\nsecond line`);
  await field.getByRole("button", { name: "Remove “Hey Jordan,”" }).click();

  await field.getByTestId("email-preview-open").click();
  const dialog = page.getByTestId("email-preview-dialog");
  await expect(dialog.getByTestId("email-preview-envelope")).toContainText(CLIENT_EMAIL, { timeout: 45_000 });
  const email = dialog.frameLocator("iframe");
  await expect(email.getByText(`First line ${stamp}`)).toBeVisible();
  await expect(email.getByText("Hi!", { exact: true })).toBeVisible();
  await expect(email.getByText("$100.00")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);

  await page.getByTestId("send-quote-submit").click();
  await waitForSentEmail({ to: CLIENT_EMAIL, template: "quote_updated", afterCreatedAt: beforeSend });
});
