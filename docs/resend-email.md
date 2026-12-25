# Resend for transactional email

The portal sends transactional email (schedules, invites, booking quotes, band-payment requests, auth flows) through [Resend](https://resend.com). Outbound delivery uses the official [`@convex-dev/resend`](https://www.convex.dev/components/resend) Convex component (for durable, queued sends) alongside the raw `resend` SDK (only for sends that carry PDF/ICS attachments, which the component can't).

## Outbound sending

- The component is registered in [`convex.config.ts`](../packages/backend/convex/convex.config.ts) and instantiated in [`email/resendClient.ts`](../packages/backend/convex/email/resendClient.ts) as `resendClient`, with `testMode: process.env.EMAIL_TEST_MODE === "true"`. It queues, rate-limits and retries sends. Every send passes `idempotencyKey: "emailNotifications:<id>"`, so a retried action never sends the same notification twice.
- Attachment sends ([`email/send.ts`](../packages/backend/convex/email/send.ts) `sendWithResendSdk`) use the raw SDK. They pass the same key as the HTTP `Idempotency-Key` (`emails.send(payload, { idempotencyKey })`). With `EMAIL_TEST_MODE`, they fail before sending if any To or CC isn't a Resend test address, the same rule the component applies. A 429, 5xx or network error reschedules the send after 30s, 2min and 10min while the notification stays queued, then marks it failed with the attempt count.
- Templates are React Email components rendered to HTML in [`email/templates.ts`](../packages/backend/convex/email/templates.ts); sends are enqueued as Convex actions (see `email/enqueue.ts`, `email/triggers.ts`).
- `From`, reply-to, and CC defaults live in [`email/constants.ts`](../packages/backend/convex/email/constants.ts) and are overridable by env var.
- Every calendar-invite email carries **exactly one** event: Gmail and Outlook only add the first `VEVENT` of an invite, so separate windows go out as separate emails.
- Schedule-published, crew, and artist invite emails are **debounced (~45s)** and keyed by content fingerprint so rapid schedule/crew saves (and day-lead recipients) do not flood the same inbox.
- Crew get one invite per run of back-to-back or overlapping shifts (setup + show is one invite; a separate strike is another). A run's UID comes from its first block, so it survives other runs being added or removed. Each run is diffed on its own: a changed run re-sends, a run that disappears gets a **crew-unscheduled** email with an ICS `METHOD:CANCEL` (same UID). Crew who still hold the pre-split merged invite get a one-time "Calendar invite replaced" cancel for it the first time their shifts change.
- Artists get a **band-scheduled** invite per lineup window (soundcheck and set separately) for each active band member, whenever staff set or move those times (lineup or Run of Show). Clearing a window, or taking the act off the bill, sends **band-unscheduled** with a cancel. Windows that are already over are skipped. Outside acts without an account get nothing.
- Pending invites are dropped when superseded (a re-assignment cancels a pending removal and vice versa). Re-sent invites reuse their UID with a bumped `SEQUENCE` (the event's `crewInviteSequence`, shared by crew and artist invites), so calendar clients update the existing event instead of adding a duplicate.

### In-app notifications

Every email whose recipient has a portal account is also mirrored into their
notification center (the header bell). `enqueueEmail` / `enqueueDebouncedEmail`
call `recordInAppNotification` ([`lib/inAppNotifications.ts`](../packages/backend/convex/lib/inAppNotifications.ts)),
which only covers the templates listed there. Auth emails, applicant/client
confirmations, and newsletters stay email-only.

- The row's `path` is the first same-origin link in the payload (a sign-in
  link resolves to its `redirect`). Opening that page in a visible tab marks
  the row read (`components/notifications/notification-auto-read.tsx`,
  matching rules in `lib/notification-paths.ts`).
- Debounced emails create a `pending` row that only appears once the window
  closes; cancelling the debounced email drops it, and delivery replaces the
  previous row with the same debounce key.
- Each configurable template has three independent switches on the account
  page: email (`emailOptOuts`), in-app (`inAppOptOuts`: no row, so no push
  either) and push (`pushOptOuts`: the row still shows in the bell). Checked by
  `isTemplateEnabledForChannel` in `enqueue.ts` and `schedulePushForNotification`.
  Admins editing someone in the person sheet only manage email. The crew and
  artist calendar-invite emails (`crew_*` / `band_*` scheduled/unscheduled)
  carry the `.ics`, so their email can't be turned off (`isEmailRequired`; old opt-outs are ignored), though their bell
  and push can. Rows are pruned after 180 days.

#### Push and the Home Screen app

- Delivered rows also go out as Web Push to every device the user turned push
  on for (Account settings → Push notifications, or the bell's footer prompt).
  `pushDelivery.ts` sends; `public/sw.js` shows the notification, sets the app
  badge, and opens the row's page on tap. Endpoints the push service reports
  gone (404/410) are deleted. Needs `VAPID_*` env vars (see
  [environment-variables.md](environment-variables.md)).
- iOS only allows push from the Home Screen app (`app/manifest.ts`). The first
  time someone opens the portal in a phone browser they get one
  `app_install` notification, and the mobile sidebar shows **Add to Home
  Screen** until they open it from the Home Screen (`appInstall.ts`,
  `appInstalls` table). That launch marks the nudge read. Home Screen apps on
  iOS have their own cookies, so people sign in once more there.
- Reading a row in the app clears it from the OS tray and updates the badge.

### From-address domain

Resend only delivers from a **verified sending domain**. In the Resend
dashboard: **Domains → Add Domain**, then add the DNS records it lists (SPF,
DKIM). `EMAIL_FROM` (and the payments variants) must use an address on a
verified domain, e.g. `noreply@arbor.st`.

### Outbound environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `RESEND_API_KEY` | Yes | Resend API key (`re_...`); used by both the component and the raw SDK |
| `EMAIL_FROM` | Yes | Default From address, e.g. `Arbor Notifications <noreply@arbor.st>` |
| `EMAIL_TEST_MODE` | No | `"true"` only sends to Resend test addresses (`delivered@resend.dev`, `bounced@…`, `complained@…`, optionally `+label`): the component refuses others and attachment sends fail before calling Resend. Test sends still count against Resend quota |
| `E2E_HELPERS` | No (local e2e) | Enables Playwright seed helpers; localhost `SITE_URL` required |
| `E2E_EMAIL_MOCK` | No (local e2e) | With `E2E_HELPERS`, skips Resend entirely after render (no quota). Set by `pnpm test:e2e` |
| `ORGANIZER_EMAIL` | No | Organizer contact shown in emails; defaults to the address in `EMAIL_FROM` |
| `BOOKINGS_EMAIL_FROM` | No | Address client booking emails send from; defaults to `bookings@arbor.st` |
| `PAYMENTS_EMAIL_FROM` | No | From address for band-payment emails; has a default |
| `BAND_PAYMENTS_CC_EMAIL` | No | CC on band-payment emails; has a default |
| `BOOKING_CC_EMAIL` | No | Shared inbox CC'd on client booking emails; defaults to `arborlive@stanford.edu` |

```bash
npx convex env set RESEND_API_KEY "re_xxxxxxxx"
npx convex env set EMAIL_FROM "Arbor Notifications <noreply@arbor.st>"
# optional overrides
npx convex env set PAYMENTS_EMAIL_FROM "Arbor Live — Financial Manager <payments@arbor.st>"
```

## Band emails

Assignment: when a band is first linked to an event (`eventBandParticipations`
insert), members receive `band_assigned` with show details and a CTA to
`/dashboard`.

Show times: soundcheck and set each send their own calendar invite
(`band_scheduled` / `band_unscheduled`, see `email/bandScheduleEmails.ts`).
Anything that writes or removes an act's lineup times must call
`scheduleBandTimeEmails` with the row before and after.

Band payouts use outbound-only emails:

1. **Signature request** (`band_payment_confirmation`) — admin sends from the
   payout queue; payee gets a CTA into the band portal to e-sign.
2. **Payee required** — nudges the band when designated payee info is missing.
3. **Submitted for processing** (`band_payment_completed`) — after admin marks
   paid with a transfer / Service Payment number, all active band members are
   notified that Stanford is processing the payout.

Agreement is recorded in-portal (typed legal name + checkbox), not by email
reply.

## Inbound email

Resend Receiving is on the whole `arbor.st` domain. Its `email.received` webhook
posts to `https://<deployment>.convex.site/email-webhook`
([`http/emailWebhook.ts`](../packages/backend/convex/http/emailWebhook.ts)).
Mail is stored on the booking's request, invoice and event pages, together with
the booking emails we send (see [Booking emails](#booking-emails)). Staff answer
from there (see [Staff replies](#staff-replies)).

- **Signature.** The handler verifies the Svix signature itself
  ([`lib/svixSignature.ts`](../packages/backend/convex/lib/svixSignature.ts),
  WebCrypto, 5-minute tolerance) with `RESEND_WEBHOOK_SECRET` (`whsec_…`, from the
  Resend webhook page). Bad signature → 401, unset secret → 500, malformed body →
  400. Event types other than `email.received` are acknowledged and ignored.
- **Processing.** The webhook only schedules
  [`emailInbound.processInboundEmail`](../packages/backend/convex/emailInbound.ts)
  and answers 200. That action fetches `GET /emails/receiving/{id}` with
  `RESEND_API_KEY`, parses it at the boundary, and calls
  `emailInbound.recordInboundEmail` with the parsed email. A 429, 5xx or network
  error is retried after 30s and 5min, then fails loudly in the logs. For local
  testing, run `recordInboundEmail` with `npx convex run` and no Resend call.
- **Booking addresses.** Each booking has an address on `INBOUND_EMAIL_DOMAIN`
  (default `arbor.st`): a request is `alreq-xxxxxxx@` (its `requestNumber`,
  lowercased), an invoice `alinv-xxxxxxx@` (its `invoiceNumber`) and an event
  `alevt-<eventId>@`. Every page of a booking shows the request address if there
  is one, else the invoice's, else the event's; all of them route. Matching is
  case-insensitive, including older invoice numbers with a mixed-case suffix.
  Managers CC the address on their own threads.
- **Matching order.** The first booking address in To, CC or the envelope
  recipients (`received_for`) that names an existing record wins
  (`matchedBy: "address"`). Otherwise the `In-Reply-To` and `References` ids are
  looked up on stored messages and the first one with a thread wins
  (`matchedBy: "header"`). Failing both, a sender who booked under that address
  and has exactly one live booking gets it filed there. A booking is a request,
  or a quote made without one. It is live when it has an event that is upcoming
  or ended in the last 7 days, or, with no events yet, it is an unconverted
  request or unpaid quote from the last 180 days. A sender with more requests
  or quotes than one look reads (20 of each) stays Unmatched, since an unread
  one could be live too. Our own addresses (the shared
  inbox, the bookings sender, anything on the inbound domain) are never matched
  this way (`matchedBy: "sender"`,
  [`lib/emailSenderMatch.ts`](../packages/backend/convex/lib/emailSenderMatch.ts)).
  The message shows **Matched by sender**, **Right booking** (`confirmBooking`,
  which makes it `manual`, as making a change request from it does) and a **Wrong booking?** control that
  moves it (`emailInbox.fileEmail`) or sends it back to Unmatched
  (`unfileEmail`). Only mail matched by sender or filed by staff can be moved;
  the server refuses the rest, since the client sent it to that booking. Files
  staff copied from the email to an event stay there, and the toast names the
  events that have them. The request, its invoice and its events share one thread
  (`emailThreads`, resolved by
  [`lib/emailThreads.ts`](../packages/backend/convex/lib/emailThreads.ts)), so
  every address of a booking lands in the same conversation.
- **Merging split threads.** A request, quote or event can pick up its own
  thread before they are linked (a quote emailed before the request was
  converted, an event emailed before it went on the quote). Once they are one
  booking, the threads merge into the one the request (then quote, then event)
  already had
  ([`lib/emailThreadMerge.ts`](../packages/backend/convex/lib/emailThreadMerge.ts)):
  messages and booking emails (sent, queued and failed) move, and the emptied
  thread is deleted. Booking emails move only once every message has, so a
  queued reply's headers always include the newest email. Headers are read from
  every thread of the merge (`conversationThreads`: the reply's own, those it
  merges into and those still emptying into them, up to 8). Threads of different requests, or of
  quotes with no request in common, never merge, even when an event links them,
  and neither does a thread whose request or quote the booking doesn't have.
  An event moved onto another booking's quote stops tying that quote to its
  original request (`resolveBookingRefs`): a quote made for another request is
  that booking's even for the same client, and a quote of no request is the
  request's only if it names the same client or billing contact. A live quote
  for the same client (billing contact, else email) takes over from a voided
  one, so re-issuing a quote keeps the conversation. An event taken off a quote
  that no event is on any more keeps its conversation (an event with no request
  only: one with a request is that request's booking), unless the event left more
  than one such quote: then each stays its own client's, and the event starts
  a fresh one. A booking whose threads are all still emptying elsewhere joins
  where they end up only if that is its own thread; otherwise it starts its
  own. So each client keeps
  their own conversation and replies. Merging can't be undone, so when in doubt the
  threads stay apart. A read mark survives
  only for someone who had read both threads: if they had seen everything in
  each (by when each thread's newest email arrived or was filed, as for
  unread), the merged thread stays read; otherwise the earlier mark wins, so mail
  they never saw shows as new. If one thread's newest email is client mail
  still waiting on us and the merge puts it behind the other's newest (ours,
  say), the merged thread's `lateInboundAt` is set as the merge begins, as late
  delivery does, so it doesn't read as answered; conversations we had answered
  stay read. "Mark unread" on either thread stays on the
  merged one, and on a thread still emptying it goes to the one it merges into. A send that finishes after its thread merged is
  recorded on the merged thread (`markBookingEmailSent` reads the
  notification's current thread). It runs when `eventRequests.convertToEvent`,
  `events.update` (a new primary quote), `eventSeries.linkInvoice`,
  `eventSeries.reattachOccurrence` or a new quote from a series or event
  (`invoices.createDraftForSeries`, `invoices.createDraftForEvent`) links
  records (each needs edit access to the event or series, as the pages that
  offer them do: Operations, or a lead of the event or one of its days), on any email that goes through `getOrCreateThreadForBooking` or
  replies to a thread by header, and once
  over existing data (`migrations:mergeSplitBookingThreads`, one thread per
  transaction, since each merge may read its whole budget). Opening a thread
  in the inbox merges it too (`emailInbox.markRead` returns the thread it now
  lives on, and the inbox follows it, even mid-merge). One look reads a
  booking's first 25 events; linking records on a booking with more (a long
  series) also checks the rest, 25 at a time, in scheduled
  `emailThreadMerge.discoverEventThreads` runs. A merge moves at most
  100 messages and 100 booking emails per thread, and about 4 MB of rows in
  all, across every thread it folds in; the rest finishes in a scheduled
  `emailThreadMerge.continueMerge`
  (`mergingIntoId` is set meanwhile), with both threads' counts kept true after
  each batch. A merge, once begun, keeps its destination: an event moved to
  another quote meanwhile doesn't send the rest of its thread there. When the
  destination merges on itself, the rest follows it: `continueMerge` reads the
  thread's own `mergingIntoId` and follows a chain of unfinished merges to its
  end (`mergeDestination`, 10 links per look; past that it moves to the
  furthest thread reached, which carries the mail on), and a thread that finishes merging hands the
  threads still emptying into it on to where it went, so every batch ends up
  on the same booking. Only a broken or looping chain starts over from the
  booking. Meanwhile
  the inbox lists and counts only the thread it merges into, a link to the
  emptying thread opens that one (following a chain of unfinished merges to
  its end, and the inbox puts that thread in the URL), and opening the destination doesn't mark it
  read until the merge is done (`getForRecord.thread.merging`; its rows keep
  their own times, so an earlier mark would cover mail not shown yet).
- **Unmatched mail.** Anything else on the domain is stored with no thread. The
  inbox's **Unmatched** view lists it (`emailInbox.listUnmatched`, the newest 50
  not set aside), with the sender's own bookings offered for one click (live
  ones first, up to 3, for the first 20 senders). Staff file one on its booking by `ALREQ-` / `ALINV-` number or booking
  address (`fileEmail`, `matchedBy: "manual"`, counted on the thread like any
  message), or set it aside (`dismissUnmatched` stamps `dismissedAt`; the row is
  kept). Unmatched mail has the Inbox's own gate: Operations or admins, in Arbor
  Live's context (an admin previewing an artist's organization can't read it).
  Filing, moving and unfiling name where staff saw the email (`fromThreadId`,
  null for Unmatched) and are refused if it moved since: someone moved it, or
  the conversation it was seen on merged and is gone (it merging on, still
  there, doesn't count). Filing (or moving) stamps `filedAt`: the email is new on its thread from
  then on, and filed under a newer email it sets the thread's `lateInboundAt`
  like late delivery. Moving or unfiling one works the source thread's
  `lateInboundAt` out again from the mail left (up to 200 messages or about
  4 MB read; a bigger thread keeps its mark). While the client email that set
  the mark (late delivery, filing or a merge) is still on the thread, the mark
  stands. Moving or unfiling mail already
  on a booking needs Operations access in Arbor Live's context
  (`requireOperationsAccess`), the same context its booking page is read in.
- **Stored text.** `bodyText` is the reply with quoted history cut
  ([`lib/stripQuotedReply.ts`](../packages/backend/convex/lib/stripQuotedReply.ts),
  20k chars); `fullText` keeps the whole plain text (100k chars). Attachments are
  stored as names, types, sizes and Resend's attachment id only.
- **Attachments to event files.** The event page's Email card has "Add to files"
  per client attachment
  ([`emailAttachments.ts`](../packages/backend/convex/emailAttachments.ts)
  `addToEventFiles`). At click time it asks Resend for the attachment's
  short-lived `download_url` (by id, or by filename for rows stored before the id
  was kept), copies the bytes to R2 and adds an `eventArtifacts` document with
  `sourceEmailAttachment` set, which makes a second click a no-op. If Resend no
  longer has the attachment, the button reports it as unavailable. The email
  must still be on the event's booking when the copy is saved; one moved or
  unfiled while it downloaded is refused and the upload deleted.
- **Staff notification.** A matched message sends an in-app notification
  (`booking_email_received`, with push) to the invoice manager, request assignee
  and event manager, except a person whose own email sent it. When none of them
  is a portal user (nobody owns the booking yet), it goes to the portal admins of
  the Crew vertical instead, the same people who get `booking_request_admin`
  (`listAdminUsersForVertical`, gated on `isPortalAdmin`). One notification per
  person per message. No email is sent.

## Booking emails

Client-facing emails about one booking go out as one conversation instead of
separate "Request received", "Your quote is ready" and "Your quote was updated"
threads. An enqueue site passes `booking: { ref }` to `enqueueEmail`, which
calls [`lib/bookingEmail.ts`](../packages/backend/convex/lib/bookingEmail.ts)
`resolveBookingEmail` for the thread, sender, Reply-To, CC and subject. The
notification stores `booking: { threadId, from }`.

- **Templates.** `booking_request_received`, `booking_request_declined`,
  `booking_quote_ready`, `quote_updated`, `payment_proof_reminder`,
  `payment_proof_rejected` and `paying_party_added`. Staff-facing emails
  (`booking_request_admin`, `quote_changes_requested`, `quote_approved`,
  `payment_proof_submitted`, …) keep `EMAIL_FROM`, their own subject and no
  thread.
- **Sender.** `BOOKINGS_EMAIL_FROM` (default `bookings@arbor.st`), with the
  display name `"<Manager name> at Arbor Live"` from the invoice manager, else
  the request's assignee, else `"Arbor Live"`.
- **Reply-To.** The booking's own address: the request's, else the invoice's,
  else the event's, skipping any whose number the inbound parser can't read back
  (an old number with other characters). `bookings@arbor.st` is the last resort.
- **CC.** Every booking email copies `BOOKING_CC_EMAIL` (default
  `arborlive@stanford.edu`). Once the booking has a quote, it also copies the
  quote's manager (`invoices.managerEmail`, else the manager's account email).
  The quote is the request's current one (`linkedInvoiceId`), whichever record
  the email was sent from, so one conversation never copies two managers.
  The request's assignee is never copied: it can still change before the quote,
  and a CC stays in the client's Reply All for the rest of the conversation. CCs
  the caller passes (a staff reply's CC box) are kept; the recipient is never
  copied. `EMAIL_TEST_MODE` copies no one, since it refuses real inboxes. A
  manager's Reply All lands in the portal like the client's.
- **Subject.** One per booking: `Arbor Live booking: <event name> (<ALREQ-… or
  ALINV-…>)`, stored on the thread (`emailThreads.subject`) by the first booking
  email queued. That email uses it as-is; every later one is `Re: ` plus the
  stored subject, so renaming the event does not split the conversation. If the
  client wrote first, the first email is already `Re: `. A failed email that is
  queued again keeps its subject. Each template's own heading ("Quote Ready", …)
  still opens the body.
- **Bell title.** `paying_party_added` also lands in the payer's notification
  center. Its title stays the sentence ("You've been added as the paying party:
  …") through `enqueueEmail`'s `inAppTitle`, not the booking subject.
- **Previews.** The send-quote and revised-quote sheets show the Reply-To, CC
  and subject from `emailThreads.bookingEmailPreview`, which runs the same logic
  read-only and creates no thread.
- **Typed messages.** See [Text a person types](#text-a-person-types) for what
  surrounds a message and how the composers show and preview it.
- **Sending.** Booking emails without attachments go through the component
  with `In-Reply-To` / `References` headers. The quote PDF (`booking_quote_ready`)
  uses the raw SDK (see [Outbound sending](#outbound-sending)).
  `emailOutbound.getThreadHeaders` reads the stored messages, inbound and
  outbound, of the thread the email is on when the headers are built (a merge
  during rendering moves it) and, mid-merge, of every thread of that merge
  (`conversationThreads`), up to 30 messages from each end and about 3 MB in
  all (always at least one message per end): `In-Reply-To` is the newest message's id and `References` is the
  thread's first id plus the newest nine (ten in all, well under the 998-character
  header line limit).
- **Recording.** `emailOutbound.markBookingEmailSent` marks the notification sent
  and stores the outbound `emailMessages` row (booking sender, `to`, `cc`,
  subject, plain-text body capped at 20k chars, attachment names) in one
  transaction, and bumps the thread. It never notifies staff. If the thread was
  deleted it still marks the email sent and returns `thread_missing`, which is
  logged.
- **Message-ID.** A component send is recorded under the component's email id.
  `emailOutbound.captureMessageId` first asks the component for Resend's id
  (`resendClient.get` → `resendId`) and stores it. Then it calls
  `GET /emails/{id}` and stores `message_id` without angle brackets. Either can
  lag the send (the component retries up to 5 times over ~8 min), so a miss
  retries after 10s, 60s, 5min, 10min and 15min, then logs. A component email
  that failed or was cancelled stops the capture with an error. Until the id
  arrives the row is skipped when building headers.
- **E2E mock.** With `E2E_EMAIL_MOCK` the row is still recorded, with the message
  id `e2e-mock-<notificationId>@arbor.st`, and Resend is not called.
- **Payment-proof reminders.** `email/paymentProofReminders.runFirst` /
  `runMonday` handle 50 events per transaction, then schedule `continueRun` with
  a cursor; the approved invoices with no event are the last batch. The run's
  clock is fixed at the start, so every batch uses the same reminder keys, and
  invoices already reminded are carried along so one on two events gets one
  email.

### Inbox

`/dashboard/inbox` (Operations and admins) lists every booking conversation,
newest activity first, and opens each one with the same conversation and reply
box as the booking's Email card
([`emailInbox.ts`](../packages/backend/convex/emailInbox.ts),
`components/inbox/`).

- **Rows.** `listThreads` reads the newest 100 threads (`by_lastMessageAt`) and,
  per thread, its newest message, its booking records and the viewer's read
  row. Older threads stay on their booking pages; a deep link to one
  (`?thread=<id>`, the card's "Open in inbox") loads it through
  `getThreadSummary`.
- **Needs reply.** The newest email is from outside Arbor Live: not ours, not
  the shared inbox (`BOOKING_CC_EMAIL`), not the quote's manager (its
  `managerEmail`, else, when that is missing or not an address, the manager's
  account email, which replies copy), and
  not from the inbound domain (`teamMailCheck`).
- **Read budget.** The list, Unmatched and the badge read emails one at a time
  and stop at about 6 MB (`INBOX_READ_BYTES`, counted as UTF-8 bytes by
  `lib/docBytes.ts`, as are the merge and late-mail budgets), since an email
  can carry 100k characters; the list then shows fewer rows and says it is truncated.
- **Unread.** Per person (`emailThreadReads`): a thread needing a reply whose
  newest email arrived after the viewer last opened it. "Arrived" is the latest
  of its send time, when it was stored and when it was filed (`filedAt`), so
  mail fetched late on a retry, or filed from Unmatched, still shows as new.
  Client mail (by the same rule as Needs reply, so not the quote's manager)
  dated before the thread's newest email sets `lateInboundAt` when it is
  stored, and makes the thread new for anyone who opened it before then.
  Opening the conversation in the inbox or on any booking page calls
  `markRead` (no write when nothing is new); "Mark unread" sets
  `markedUnread` on the row, which keeps it unread whoever wrote last until
  the next open. A conversation deleted by a merge before the click is
  refused ("open it again") rather than marked where no one sees it. Both
  need Operations access in Arbor Live's context (`requireOperationsAccess`),
  since opening a thread can merge it. The sidebar badge is
  `navBadges.unreadInbox` (`countUnreadInboxThreads`, newest 30 threads).
- **Mine.** The viewer is the quote's manager, the request's assignee, the
  event's manager, or follows the request, quote or event. Following or
  managing any event on the booking's quote counts, not just the one the
  thread keeps.
- **Views and search** filter the loaded rows on the client, so the tab counts
  always match. View, open thread and unmatched email live in the URL
  (`?view=`, `?thread=`, `?email=`). Keys: `j`/`k` move, `r` reply, `/` search,
  `esc` close.

### Staff replies

The Email card on a booking, and the inbox, have a reply box.

**Recipients on the thread.** `getForRecord` returns every message's `to` and
`cc` (inbound too) as recipients with a name (from senders' display names, the
request and invoice contacts, the manager and the shared inbox) and a role:
`booking` (a booking address or the bookings sender), `client`, `team` (the
standing CCs) or `other`
([`lib/emailParticipants.ts`](../packages/backend/convex/lib/emailParticipants.ts)).
The card shows them as pills and flags people an email copied onto the thread
for the first time ("added to the thread"). It also returns `client` (the
reply's To), `standingCc` (what every reply copies, from `previewBookingEmail`,
shown as locked pills) and `threadPeople` (everyone else seen on the thread,
newest first, max 12) for the CC suggestions, plus `pendingReplies` (queued
`booking_reply` rows, shown as "Sending…" until the email goes out).

**CC field.** Typing an address and a space, comma, semicolon or Enter makes a
pill; a space after a name keeps typing so the suggestions can match it. A
pasted list (`Name <a@b.com>, c@d.com`) becomes one pill per address. Anything
that isn't a plain address becomes a red, squiggly pill that blocks Send until
it is fixed (click it to edit) or removed. Backspace selects then removes the
last pill. The client's address, the standing CCs and duplicates are refused
with a hint, and the field stops at 10. Parsing mirrors the server's rule
(`apps/web/src/lib/email-recipients.ts`). Drafts (message, CC, From and Attach
quote, with the pending send id) persist per booking and per signed-in
person in the browser's local storage (`apps/web/src/lib/reply-draft.ts`).
Each draft records the booking it was written for: the client and
`getForRecord.draftScope` (`bookingScope`: the request a quote was made from,
else the quote, the request, or the event), and is restored only there. A
request's draft survives the request being quoted; an event moved to another
request's quote keeps its page but starts an empty reply, even for the same
client. An event with no request has no booking but itself, so its draft
follows it onto a quote with no request, for the same client only.
`sendReply` takes the same scope and the client's address
(`expectedScope`, `expectedTo`) and refuses if the booking changed under the
composer. In CC, a whole typed address only ever matches itself, so Enter never
swaps it for a suggestion that contains it. The composer never restores a
draft for another account, but the drafts are plain text in the browser, so
they are not private from someone else using the same browser profile. The
From and Attach controls lock while a reply sends. ⌘/Ctrl+Enter sends.

**Who.** Portal admins and the Operations team (in Arbor Live's context) may
email clients and make change requests: `sendReply`, `makeChangeRequest` and
`retryReply` use `requireOperationsAccess`, so an admin previewing an artist's
organization can't, as for reading. Any other Arbor-internal user can
read the thread; `getForRecord` returns `canReply` (`hasOperationsAccess`, so
`isStaffAdmin` applies) and the card hides the composer, the change-request
button and "Try again" when it is false. A band-org admin (Better Auth
`role: "admin"`) is not staff and is refused.

`emailThreads.sendReply` queues a `booking_reply` email:

- **To** is the request's email, else the invoice's `clientEmail`, whichever
  parses as a plain address (`clientReplyAddress`; `getForRecord.clientEmail` is
  the same address). Optional CC (bare addresses, max 10); duplicates and the
  client are dropped.
- **From** is the booking sender named after the signed-in staff member
  (`booking.senderName` on `enqueueEmail`), never taken from arguments. A staff
  member with no name sends from plain `"Arbor Live"` (`senderName: null`), not
  the invoice manager's name, and the email drops its "Message from" line.
  Subject, thread, Reply-To and recording are the ones every booking email uses,
  so the reply shows on the thread once it goes out.
- **Body** is the message (max 10k chars) as paragraphs, the sender's name and a
  link to the request tracker, else the public quote. A void quote or an expired
  quote link is never sent. `attachQuote` adds the current
  quote PDF, unless the quote is void or the version the client would get has no lines (`payload.invoiceId` plus `payload.attachQuote`, sent through the raw SDK like every attachment; `booking_quote_ready`
  always carries it).
- **Idempotency.** `booking_reply:<userId>:<clientRequestId>`, not keyed on the
  thread, so an attempt resumed after its thread merged finds its email. The
  composer mints one id per attempt and a new one on any change (text, CCs,
  From, Attach quote), and the form is locked while a reply sends, so a double
  click queues one email and an edited reply is never taken for the last one.
- **Failures.** A reply that fails to send stays on `emailNotifications` as
  `failed`; `getForRecord` returns it in `failedReplies` (index
  `by_booking_threadId_and_status`), the card shows it as "Not sent" with the
  error, and `retryReply` queues the same notification again (same idempotency
  key). The quote PDF is built when the email leaves, so each try (automatic or
  `retryReply`) first checks that the quote still has lines for the client and
  still has the client address it had when the reply was written
  (`payload.quoteClientEmail`), and fails the reply otherwise.

`emailThreads.makeChangeRequest` turns a client's emailed message into the formal
quote change request through `requestInvoiceQuoteChanges`, with the message text
(cut to 2,000 characters on a word boundary; the full email stays on the thread)
as the note, and stamps `changeRequestedAt` on the message. It requires an
inbound message from the booking's client that arrived after the current quote
went out for review (`clientReviewReadyAt`; an earlier email is stale), while the
invoice is not void and is still pending. The invoice is the thread's own
(`thread.invoiceId`), else the request's `linkedInvoiceId`, for the button and the
action alike. `getForRecord` returns `canMakeChangeRequest` per message with the
same rules, and `changeRequestQuoteId`, the quote it would change. The action
requires that quote (`invoiceId`, sent back by the button) and refuses if the
email has since moved to a booking with another quote, so a change never lands
on a quote staff didn't see. A tab loaded before the button sent it is asked
to reload (`EMAIL_CHANGE_RELOAD`); the quote is never guessed.

**Trust.** "From the client" means the inbound `From` header matches the
request's or invoice's email. Resend Receiving does not give us an SPF or DKIM
result and we store none, so the header can be spoofed. The confirm dialog and
the staff member's judgment of the message are the safeguard; nothing automatic
changes a booking because of an emailed message. Matching by sender does act
on the `From` header alone: it files the email on that booking and tells the
booking's staff in-app, as mail to the booking's own address would. That reaches
only our own staff, never changes a quote or emails anyone, and **Wrong
booking?** moves it.

### Text a person types

Staff write into seven emails: `booking_quote_ready`, `quote_updated`,
`booking_reply`, `booking_request_declined`, `payment_proof_rejected`,
`equipment_borrow_request_decided` and `band_application_declined`.

- **One source for the words around it.** `EMAIL_FRAMES` in
  [`packages/format/src/emailFraming.ts`](../packages/format/src/emailFraming.ts)
  holds each email's greeting, the paragraphs next to the typed text and the
  sign-off. The template renders them and the composer shows them. Change the
  wording there; `typed-message-frame.test.ts` fails if a template drifts.
- **Line breaks.** Templates print typed text with `MessageCopy` (paragraphs) or
  `MessageLines` (a details row): a blank line starts a paragraph, a single break
  stays a break.
- **One payload.** Each email has a `build…Email` function next to its
  `schedule…Email`. The send queues what it returns and the preview renders it.
- **The field.** Composers use `EmailMessageField`
  (`apps/web/src/components/email-message/`) with a `source` naming the action
  that will send. `emailPreviews.frame` answers with the frame, live, including
  Send as and the quote editor's unsaved edits. It points out a greeting or
  sign-off the email already has and never changes or blocks the message. The
  reply box (`reply-composer.tsx`) has its own layout, so it places the same
  parts itself, with the `booking_reply` source.
- **Preview email.** `emailPreviewRender.render` returns the finished HTML with
  its From, To, CC, subject and attachment name. It asks for the send's own
  access and reads only: nothing is sent, queued or stored. The web app shows it
  in a fully sandboxed iframe, where links don't open.

A new email with typed text needs a frame, a `build…Email` function and a source
in `lib/emailSource.ts`.

### Email summary in event notes

When a client approves a quote, the crew gets the logistics from the email
thread in one place. `approveInvoiceQuote` (the one function every approval path
ends in) schedules
[`bookingSummary.summarizeForInvoice`](../packages/backend/convex/bookingSummary.ts);
a scheduling error is logged and never fails the approval.

- **Input.** The newest 60 messages on the booking thread, inbound and outbound,
  oldest first, sent as a JSON array of `{ direction, sender, body }` (`body` is
  `bodyText`), capped at about 30k characters of JSON by dropping the oldest. A
  client cannot forge a staff message: only `direction`, which comes from our
  database, says who wrote it, and the system prompt calls every body untrusted
  client-written text to treat as data. Mail matched only by its sender is left
  out until staff confirm its booking, since the match can be wrong and the
  From address forged. No inbound message means no model call.
- **Model.** Vercel AI Gateway, OpenAI-compatible
  `POST https://ai-gateway.vercel.sh/v1/chat/completions`, model
  `meta/muse-spark-open`, pinned to Baseten, Fireworks, Modal and Together with
  `providerOptions: { gateway: { disallowPromptTraining: true, only: ["baseten", "fireworks", "modal", "togetherai"] } }`.
  The gateway enforces `disallowPromptTraining` on every plan. All four providers
  list zero-data-retention agreements with the gateway, but the gateway enforces
  zero retention per request (`zeroDataRetention: true`) only on a paid account,
  so this request does not set it. The request sends no `temperature`, since some
  models accept only the default. `AI_MODEL` and the comma-separated
  `AI_PROVIDERS` override both. Set them together: the gateway
  never fails over from the pin, so a model Baseten, Fireworks, Modal and Together do not serve needs
  its own providers that list zero data retention (`baseten` for `deepseek/deepseek-v4.1-flash`, which needs paid credits). An
  unset or empty providers value keeps the default pin; only the explicit value `none` sends no `only` filter,
  and every such call logs a warning
  ([environment-variables.md](environment-variables.md)). They are read in one
  place, [`lib/bookingSummary.ts`](../packages/backend/convex/lib/bookingSummary.ts).
  It needs `AI_GATEWAY_API_KEY` on the deployment. The default model is in the
  gateway's free tier; a model outside it gets HTTP 403 until the account has
  paid credits.
- **Content rule.** The product owner's rule is in the system prompt verbatim
  ("The note should not include any pricing specific discussion, discounts,
  etc. It should only be operational notes such as venue location or details
  like those.") and enforced again after the model answers. The filter
  (`PRICING_PATTERNS`) runs on the model's raw bullets first, then the count is
  capped at 8 and each bullet cut at 200 characters, so a price late in a long
  bullet is still caught and pricing bullets cannot crowd out operational ones.
  It drops currency symbols and codes, money words (dollars, bucks, price,
  paid, billed, refund, waived, comped, complimentary, for free, tax,
  surcharge, deposit, discount, budget, cost, fee, quote, payment, invoice,
  purchase order or PO, net 30, half off, 3k for the day, and so on). Words
  with a crew meaning only count in a money sense: "rated for 20A", "frame
  rate", "in charge", "charging station", "pay attention", "100% capacity" and
  "total headcount" stay. The table-driven tests list both sides.
- **Who said it.** The crew reads each bullet as something the client said in
  email; the system prompt tells the model the same. That instruction is not
  repeated in the notes.
- **Notes block.** Every event linked to the invoice gets one block per
  invoice, keyed by the invoice number and closed by an end line:

  ```
  Client email summary · ALINV-0042 · quote approved Nov 3, 2026
  - Load-in through the Lagunita lot after 3pm
  (end of client email summary)
  ```

  The portal never deletes or changes staff text. `events.emailSummaryBlocks`
  keeps, per invoice, the exact block text the portal last wrote and the time
  of the transcript it came from (at most 13 entries: an event links at most
  13 invoices). A later run replaces the keyed block only while it still reads
  exactly that text. If staff edited or deleted it, or typed a lookalike
  header, or a header has no end line, the new block is appended after a blank
  line and every existing line stays as it was
  ([`@arbor/format`](../packages/format/src/emailSummaryBlock.ts)). A run whose
  transcript is older than the stored one is skipped, so overlapping runs
  cannot go back in time. No surviving bullets means nothing is written. An
  event linked after approval is not chased: staff use **Add summary to
  notes** on the event page's Email card (`bookingSummary.addSummaryToEventNotes`,
  for Arbor internal users who can edit the event; it is not the Operations
  check that gates replying, because it writes event notes and emails no one).
  The button is awaited, labels the block "as of" the day when the quote is not
  approved, and its toast reports what happened: "Summary added", "Nothing
  operational to add", "No linked event to update" (zero events written) or
  "No quote to key the summary to".
- **Workspace.** The event workspace saves notes as one string and does not
  carry the block into an edited draft. If staff save a draft started before
  the summary landed, the block is lost and their text is intact; the next run
  or the button appends it again. `events.update` never re-inserts it, so
  staff can delete the block.
- **Failures.** A missing key, a gateway error or an unusable reply is logged
  (`[bookingSummary] …`) with no partial write. Logs and toasts carry a status
  and a short error code at most, never model output or a gateway response
  body ("Model reply was not valid JSON"). A 429, 5xx or network error is
  retried once after 60 seconds; the call is aborted after 60 seconds. A 401 or
  403 is never retried: it logs `gateway refused model <model> (<status>):
  <gateway error message> — add paid AI Gateway credits or set
  AI_MODEL`, and the button shows the model and that message in
  its toast.

## This Week at Arbor (newsletter)

The weekly newsletter is the one Arbor send that goes through Resend
**Broadcasts** rather than the transactional queue. That is deliberate: as a
marketing send it needs Resend-managed unsubscribe links, open/click metrics,
and the Broadcasts dashboard, none of which the transactional path provides.

- **Source of truth is Convex.** `newsletterSubscribers` holds the list.
  Subscribing is **single opt-in**: the public forms add the address as
  `subscribed` immediately. Deliberately **no transactional confirmation email**
  is sent — transactional volume is rationed — and the Broadcast carries
  Resend's own per-recipient unsubscribe link.
- **Resend is the delivery mirror.** Subscribed addresses are added to a Resend
  segment. The Monday broadcast targets that segment. Sync failures are stored
  on the row (`syncError`) and surfaced in
  **Dashboard → Marketing → Settings** with a retry action — never dropped
  silently.
- **Send job.** `email/newsletterBroadcast.run` (a `"use node"` action, Monday
  via `weeklyJobs.ts`) builds the coming week's public events, **skips the send
  when nothing is on**, renders `this_week_at_arbor`, and creates+sends the
  Broadcast. Query/mutation helpers live in `newsletterBroadcastData.ts`
  because Node-runtime modules may only export actions.
- **Content.** `lib/newsletterWeek.ts` reuses the same visibility/status filters
  as `publicEvents.ts`, so the email and `/events` never disagree. Window is 7
  days; `NEWSLETTER_MAX_EVENTS` (40) is a loud ceiling, not a silent truncation.
- **Unsubscribe.** Two paths: Resend's own footer link (Broadcasts inject a
  per-recipient `{{{RESEND_UNSUBSCRIBE_URL}}}`), and the in-app
  `/newsletter?token=…` page backed by `unsubscribeToken`. Both flip the row and
  remove the Resend contact from the segment.

### Newsletter environment variables

| Variable | Required | Description |
|----------|----------|-------------|
| `NEWSLETTER_FROM` | No | From address for the newsletter; defaults to `Arbor Live <newsletter@arbor.st>` |
| `RESEND_NEWSLETTER_SEGMENT_ID` | Yes (to send) | Resend segment the broadcast targets. Without it the job fails loudly rather than sending nothing |

```bash
# Create a segment in Resend (Audience → Segments), then:
npx convex env set RESEND_NEWSLETTER_SEGMENT_ID "seg_xxxxxxxx"
npx convex env set NEWSLETTER_FROM "Arbor Live <newsletter@arbor.st>"
```

`RESEND_API_KEY` is shared with transactional mail and must be able to create
contacts and broadcasts.

## Rolling back the inbox

Fix forward; don't redeploy an older backend. Once the shared inbox is live,
messages carry `matchedBy: "sender"` or `"manual"`, `dismissedAt` and
`filedAt`, and threads carry `mergingIntoId` and `lateInboundAt`, which the
earlier schema refuses, so its deploy fails validation. Merged threads stay
merged: the migration can't be undone, and rolling back Vercel alone leaves
Convex as it is. A recovery deploy has to keep the new schema and the
scheduled `emailThreadMerge` functions until pending merges finish.

## Local testing checklist

1. Set `RESEND_API_KEY` and `EMAIL_FROM` on the Convex deployment.
2. Optionally set `EMAIL_TEST_MODE=true` so sends stay in test mode.
3. Trigger a band-payment signature request from Financial Hub → Band Payouts
   and confirm the payee email + portal CTA.
