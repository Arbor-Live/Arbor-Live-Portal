import { test, expect } from "@playwright/test";
import { adminAuthFile } from "../helpers/auth";
import { pollConvex } from "../helpers/convex";

type ApplicationState = {
  status: string;
  bandDisplayName: string;
  organizationId: string | null;
};

/**
 * An application whose artist name matches an existing org (here the staff
 * org, "Arbor Live") must not overwrite that org. The panel says so and
 * approves only once the admin picks another name.
 */
test.describe("artist application name collision", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("approval waits for a name no existing artist uses", async ({ browser }) => {
    const stamp = Date.now();
    const email = `e2e.band.taken.${stamp}@stanford.edu`;
    const newName = `E2E Renamed Act ${stamp}`;

    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    await publicPage.goto("/artists/apply");
    await expect(publicPage.getByLabel("Full name")).toBeVisible({ timeout: 20_000 });
    await publicPage.getByLabel("Full name").fill(`E2E Taken Contact ${stamp}`);
    await publicPage.getByLabel("Stanford email").fill(email);
    await publicPage.getByLabel("Artist name").fill("Arbor Live");
    await publicPage
      .getByRole("button", { name: /I'm performing solo — no other members to list/i })
      .click();
    await publicPage.getByRole("button", { name: "Join the community" }).click();
    await expect(publicPage.getByText("You're in the mix").first()).toBeVisible({
      timeout: 25_000,
    });
    await publicContext.close();

    const submitted = await pollConvex<ApplicationState & { applicationId: string }>(
      "e2eHelpers:getLatestBandApplicationByEmail",
      { email },
      (row) => row?.status === "submitted",
    );

    const adminContext = await browser.newContext({ storageState: adminAuthFile });
    const page = await adminContext.newPage();
    await page.goto(`/dashboard/users/artist-applications?application=${submitted.applicationId}`);
    const sheet = page.getByTestId("artist-application-sheet");
    await expect(sheet).toBeVisible({ timeout: 25_000 });

    const approve = sheet.getByRole("button", { name: "Approve", exact: true });
    await expect(sheet.getByTestId("artist-application-name-problem")).toContainText(
      "An artist named Arbor Live already exists",
      { timeout: 20_000 },
    );
    await expect(approve).toBeDisabled();

    await sheet.getByLabel("Artist name").fill(newName);
    await expect(sheet.getByTestId("artist-application-name-problem")).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(approve).toBeEnabled();
    await approve.click();

    const approved = await pollConvex<ApplicationState>(
      "e2eHelpers:getLatestBandApplicationByEmail",
      { email },
      (row) => row?.status === "approved" && Boolean(row.organizationId),
    );
    expect(approved.bandDisplayName).toBe(newName);
    await adminContext.close();
  });
});
