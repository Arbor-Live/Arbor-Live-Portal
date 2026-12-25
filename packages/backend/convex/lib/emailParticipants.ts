import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { BOOKING_CC_EMAIL } from "../email/constants";
import { bookingsAddress } from "./bookingEmail";
import { inboundEmailDomain, normalizePlainAddress, parseBookingAddress } from "./emailAddresses";

/**
 * Who an address on a booking thread is, so the portal can show a To/CC line
 * people can read: a booking's own routing address, the client, Arbor Live's
 * standing copies (shared inbox and the quote's manager), or anyone else.
 */
export type RecipientRole = "booking" | "client" | "team" | "other";

export const recipientValue = v.object({
  email: v.string(),
  name: v.optional(v.string()),
  role: v.union(v.literal("booking"), v.literal("client"), v.literal("team"), v.literal("other")),
});

export type Recipient = typeof recipientValue.type;

/** Suggestions offered in the reply's CC; a thread with more is a mailing list, not a booking. */
export const MAX_THREAD_PEOPLE = 12;

type ThreadMessage = Pick<Doc<"emailMessages">, "direction" | "fromEmail" | "fromName" | "to" | "cc">;

/**
 * Names and roles for every address the booking's thread mentions. Names come
 * from what the booking knows: senders' display names, the request contact,
 * the invoice contact and manager, and the shared inbox.
 */
export function bookingDirectory(input: {
  request: Doc<"eventRequests"> | null;
  invoice: Doc<"invoices"> | null;
  clientEmails: ReadonlySet<string>;
  /** Addresses every booking email copies (lowercased). */
  standingCc: readonly string[];
  /** Newest first, so the latest display name wins. */
  messages: readonly ThreadMessage[];
}) {
  const names = new Map<string, string>();
  const remember = (email: string | undefined | null, name: string | undefined | null) => {
    const address = email ? normalizePlainAddress(email) : null;
    const clean = name?.trim();
    if (address && clean && !names.has(address)) names.set(address, clean);
  };
  for (const message of input.messages) {
    if (message.direction === "inbound") remember(message.fromEmail, message.fromName);
  }
  const { request, invoice } = input;
  if (request) remember(request.email, `${request.firstName} ${request.lastName}`);
  if (invoice) {
    remember(invoice.clientEmail, invoice.clientContactName);
    remember(invoice.managerEmail, invoice.managerName);
  }
  remember(BOOKING_CC_EMAIL, "Arbor Live");
  const standing = new Set(input.standingCc.map((address) => address.toLowerCase()));
  // The other standing copy is the manager, possibly at their account address rather than the quote's.
  for (const address of standing) remember(address, invoice?.managerName);
  const sender = bookingsAddress();
  const ourDomain = `@${inboundEmailDomain()}`;

  function roleOf(email: string): RecipientRole {
    if (email === sender || parseBookingAddress(email)) return "booking";
    if (input.clientEmails.has(email)) return "client";
    // Any other address on our inbound domain (hello@, info@) is ours: mail a client
    // sent there can land on the booking by sender, but the address isn't a person.
    if (standing.has(email) || email.endsWith(ourDomain)) return "team";
    return "other";
  }

  function describe(raw: string): Recipient {
    const email = raw.trim().toLowerCase();
    const name = names.get(email);
    return { email, ...(name ? { name } : {}), role: roleOf(email) };
  }

  /** Arbor Live's own: a booking address or anything else on the inbound domain. */
  function isOurs(email: string) {
    return email === sender || Boolean(parseBookingAddress(email)) || email.endsWith(ourDomain);
  }

  return { describe, standing, isOurs };
}

/**
 * Everyone who has been on the thread and could be copied on a reply, most
 * recently seen first. Leaves out the booking's own addresses, the reply's
 * recipient (`to`), the standing copies, which every reply already has, and
 * Arbor Live's other addresses.
 */
export function threadPeople(
  messages: readonly ThreadMessage[],
  directory: ReturnType<typeof bookingDirectory>,
  to: string | null,
): Recipient[] {
  const seen = new Set<string>();
  const people: Recipient[] = [];
  for (const message of messages) {
    const addresses = [
      ...(message.direction === "inbound" ? [message.fromEmail] : []),
      ...message.to,
      ...message.cc,
    ];
    for (const raw of addresses) {
      const email = normalizePlainAddress(raw);
      if (!email || seen.has(email)) continue;
      seen.add(email);
      // Our own addresses never come up as people, even one saved as a client contact.
      if (email === to || directory.standing.has(email) || directory.isOurs(email)) continue;
      const person = directory.describe(email);
      if (person.role === "booking" || person.role === "team") continue;
      people.push(person);
      if (people.length === MAX_THREAD_PEOPLE) return people;
    }
  }
  return people;
}
