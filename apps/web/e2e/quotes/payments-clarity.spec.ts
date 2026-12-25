import { test, expect } from "@playwright/test";
import { pollConvex, runConvex } from "../helpers/convex";

type Seeded = { name: string; invoiceId: string; invoiceNumber: string }[];

function seed(label: string) {
  const rows = runConvex("e2eHelpers:seedPaymentTrackingSet", { label }) as Seeded;
  return Object.fromEntries(rows.map((row) => [row.name, row])) as Record<string, Seeded[number]>;
}

test.describe("payment tracking clarity", () => {
  test("Payments tab files each invoice under the right group, including old debt and not-open estimates", async ({
    page,
  }) => {
    const rows = seed(`PT${Date.now()}`);
    await page.goto("/dashboard/ops-center/invoices/payments");
    const row = (name: string) => page.getByTestId(`payment-row-${rows[name].invoiceId}`);

    await expect(row("waiting")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("payment-group-pending").getByTestId(`payment-row-${rows["past-due-5"].invoiceId}`)).toContainText(
      "Past due · 5 days",
    );
    await expect(page.getByTestId("payment-group-pending").getByTestId(`payment-row-${rows["past-due-29"].invoiceId}`)).toContainText(
      "Past due · 29 days",
    );
    const overdue = page.getByTestId("payment-group-overdue");
    await expect(overdue.getByTestId(`payment-row-${rows["overdue-31"].invoiceId}`)).toContainText("Overdue · 31 days");
    // Unpaid and a year old, well outside the 90-day event window: still collectable, still listed.
    await expect(overdue.getByTestId(`payment-row-${rows["overdue-year-old"].invoiceId}`)).toBeVisible();

    // An estimate isn't collectable yet: never under Waiting on payment, never with "Mark received".
    await expect(page.getByTestId("payment-group-pending").getByTestId(`payment-row-${rows["not-open-estimate"].invoiceId}`)).toHaveCount(0);
    const notOpen = page.getByTestId("payment-group-not_open");
    await notOpen.getByRole("button", { name: "Show", exact: true }).click();
    const estimate = notOpen.getByTestId(`payment-row-${rows["not-open-estimate"].invoiceId}`);
    await expect(estimate).toBeVisible();
    await expect(estimate.getByRole("button", { name: "Mark received" })).toHaveCount(0);
  });

  test("mark received takes the date, amount and reference, and an admin can undo it", async ({ page }) => {
    const rows = seed(`MR${Date.now()}`);
    const target = rows["overdue-31"];
    await page.goto("/dashboard/ops-center/invoices/payments");
    const row = page.getByTestId(`payment-row-${target.invoiceId}`);
    await row.getByRole("button", { name: "Mark received", exact: true }).click();

    const dialog = page.getByTestId("mark-received-dialog");
    await expect(dialog.getByLabel("Received on")).not.toHaveValue("");
    // $500 plus one $25 late fee.
    await expect(dialog.getByLabel("Amount received (USD)")).toHaveValue("525");
    await dialog.getByLabel("Method or reference").fill("ASSU ePay 24278");
    await dialog.getByTestId("mark-received-confirm").click();

    const state = await pollConvex<{
      paymentReceivedAt: number | null;
      paymentReceivedAmountUsd: number | null;
      paymentReceivedReference: string | null;
    }>("e2eHelpers:getInvoiceEditorState", { invoiceId: target.invoiceId }, (value) => value?.paymentReceivedAt != null);
    expect(state.paymentReceivedAmountUsd).toBe(525);
    expect(state.paymentReceivedReference).toBe("ASSU ePay 24278");

    const received = page.getByTestId("payment-group-received");
    await received.getByRole("button", { name: "Show", exact: true }).click();
    const receivedRow = received.getByTestId(`payment-row-${target.invoiceId}`);
    await receivedRow.getByRole("button", { name: `More for ${target.invoiceNumber}` }).click();
    await page.getByRole("menuitem", { name: "Undo received" }).click();

    const undone = await pollConvex<{ paymentReceivedAt: number | null; paymentUndoneAt: number | null }>(
      "e2eHelpers:getInvoiceEditorState",
      { invoiceId: target.invoiceId },
      (value) => value?.paymentReceivedAt == null,
    );
    expect(undone.paymentUndoneAt).not.toBeNull();
    await expect(page.getByTestId("payment-group-overdue").getByTestId(`payment-row-${target.invoiceId}`)).toBeVisible();
  });

  test("an estimate can still be recorded as paid early, after a warning", async ({ page }) => {
    const rows = seed(`EA${Date.now()}`);
    const target = rows["not-open-estimate"];
    await page.goto(`/dashboard/ops-center/invoices/payments?invoice=${target.invoiceId}`);
    await page.getByRole("button", { name: "Record payment anyway" }).click();
    const dialog = page.getByTestId("mark-received-dialog");
    await expect(dialog.getByTestId("mark-received-not-open")).toBeVisible();
    await dialog.getByTestId("mark-received-confirm").click();
    await pollConvex("e2eHelpers:getInvoiceEditorState", { invoiceId: target.invoiceId }, (value) => (value as { paymentReceivedAt: number | null } | null)?.paymentReceivedAt != null);
  });

  test("Ops Center sections link to the list filtered to the same stage", async ({ page }) => {
    const rows = seed(`OC${Date.now()}`);
    await page.goto("/dashboard/ops-center");
    const panel = page.getByTestId("attention-invoices");
    await expect(panel).toContainText("Ready to finalize", { timeout: 30_000 });
    await panel.getByRole("link", { name: "View all" }).nth(2).click();
    await expect(page).toHaveURL(/stage=ready_to_finalize/);
    await expect(page.getByTestId(`invoice-list-row-${rows["ready-to-finalize"].invoiceId}`)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`invoice-list-row-${rows["waiting"].invoiceId}`)).toHaveCount(0);
  });

  test("the invoice list says Past due until late fees start, then Overdue", async ({ page }) => {
    const rows = seed(`IL${Date.now()}`);
    await page.goto("/dashboard/ops-center/invoices?stage=past_due");
    await expect(page.getByTestId(`invoice-list-row-${rows["past-due-29"].invoiceId}`)).toContainText("Past due · 29 days", {
      timeout: 30_000,
    });
    await expect(page.getByTestId(`invoice-list-row-${rows["overdue-31"].invoiceId}`)).toHaveCount(0);
    await page.goto("/dashboard/ops-center/invoices?stage=overdue");
    await expect(page.getByTestId(`invoice-list-row-${rows["overdue-31"].invoiceId}`)).toContainText("Overdue · 31 days", {
      timeout: 30_000,
    });
  });
});
