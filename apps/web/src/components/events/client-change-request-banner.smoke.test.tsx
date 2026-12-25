import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClientChangeRequestBanner } from "./client-change-request-banner";

describe("ClientChangeRequestBanner", () => {
  it("shows the client's note and a link that opens the revise sheet", () => {
    const html = renderToStaticMarkup(
      <ClientChangeRequestBanner
        changeRequest={{
          note: "Drop the second monitor",
          requestedAt: Date.UTC(2026, 11, 20, 18),
          requestedByName: "Jordan Client",
        }}
        invoiceId="inv123"
      />,
    );
    expect(html).toContain("Client asked: “Drop the second monitor”");
    expect(html).toContain("Jordan Client asked for changes");
    expect(html).toContain('href="/dashboard/ops-center/invoices/inv123?reply=1"');
    expect(html).toContain("Reply with revised quote");
  });

  it("leaves the note line out when the client left no note", () => {
    const html = renderToStaticMarkup(
      <ClientChangeRequestBanner changeRequest={{ note: "  ", requestedAt: 0 }} invoiceId="inv123" />,
    );
    expect(html).not.toContain("Client asked");
    expect(html).toContain("asked for changes");
  });

  it("omits the button when there is no quote to open", () => {
    const html = renderToStaticMarkup(
      <ClientChangeRequestBanner changeRequest={{ note: "Hi", requestedAt: 0 }} />,
    );
    expect(html).toContain("The client asked for changes");
    expect(html).not.toContain("Reply with revised quote");
  });
});
