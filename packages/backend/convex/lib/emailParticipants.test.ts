import { describe, expect, it } from "vitest";
import { bookingDirectory, threadPeople } from "./emailParticipants";

describe("threadPeople", () => {
  it("never offers our own addresses, even one saved as a client contact", () => {
    const messages = [
      {
        direction: "inbound" as const,
        fromEmail: "maya@client.test",
        fromName: "Maya Rivera",
        to: ["alreq-aaaaaaa@arbor.st"],
        cc: ["finance@arbor.st", "jordan@client.test"],
      },
    ];
    const directory = bookingDirectory({
      request: null,
      invoice: null,
      clientEmails: new Set(["maya@client.test", "finance@arbor.st"]),
      standingCc: [],
      messages,
    });
    // Still shown as the client on the message itself.
    expect(directory.describe("finance@arbor.st").role).toBe("client");
    expect(threadPeople(messages, directory, "maya@client.test")).toEqual([
      { email: "jordan@client.test", role: "other" },
    ]);
  });
});
