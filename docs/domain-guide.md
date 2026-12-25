# Domain Guide

Human-readable overview of the business domains in Arbor Live Portal. The
agent-facing working notes (UI conventions, known high-risk code) live in
`.cursor/skills/arbor-live-portal-app-context/SKILL.md`; this document is the
canonical description of the domain itself.

## Organizations and roles

- Users belong to Better Auth organizations. `organizationProfiles` classifies
  each as `arbor_internal` (staff — the "Arbor Live" org) or `band`.
- **Host organizations** (clients / event hosts) are a separate domain:
  `invoiceGroups` + `invoiceContacts`, not Better Auth orgs. Contacts are
  per-org billing memberships; shared person identity lives in `invoicePeople`
  (keyed by email). Alternate names are stored in `invoiceGroupAliases`;
  admins and the Operations team can merge duplicate hosts in Ops Center → **Billing hosts**
  (`/dashboard/financial-hub/organizations`).
- The **Users** page (`/dashboard/users`) has three route-based tabs:
  **People** (`?user=<id>` opens a person's panel), **Invitations**
  (`/invitations`, `?invite=<id>`), and **Organizations** (`/organizations`,
  `?org=<id>`) for Arbor Live and the artist orgs. **Add person** in the header
  either sends an invite or creates the account with a temporary password.
  `/dashboard/users/access` redirects to People.
- Arbor Live crew invites (not advisors or band orgs) carry a manual **Notion**
  checklist ("Invite to Notion", "Add to Crew group") in the Invitations side
  panel, and on the crew application panel right after "Convert to member"
  (which stays open for it). Admins tick it by hand, there is no Notion integration, and the ticks
  live in `inviteNotionChecklists` so they survive the invite being accepted.
  People added with a temporary password have no invite, so no checklist.
- Staff roles inside Arbor Live: **admins** (everything); the **Operations
  team** (`Operations` vertical) runs events end to end and books acts. They
  edit every event (details, Run of Show, crew, lineup), create events and
  venues, and work the Ops Center: booking requests, invoices, artist payouts,
  billing hosts, artist applications and Insights. Admin-only: users, crew
  applications and rates, crew timecards, invoice/booking settings, inventory
  setup, deleting events. Everyone else edits only events they lead. Gates:
  `requireOperationsAccess` / `requireAdminOrOperations` (`lib/auth.ts`),
  `canEditEventForUser` (`lib/eventAccess.ts`); the sidebar marks items
  `opsOnly` or `adminOnly`.
- Crew who can't edit an event land on its Overview with a **Your shift** card
  first (`eventCrew.getMyShiftForEvent`, `lib/myEventShift.ts`): their
  sections and times (call time when earlier), the venue with a maps link, the
  day-of lead and event manager with the contact `eventContacts.getBoard`
  already shows every Arbor user, and the crew by section (names and roles
  only). The staff form moves under a collapsed "Event details". Editors, hash
  events and cancelled events are unchanged; trainees are never listed.
- People who can't edit an event don't receive its money or private notes:
  `events.get` and `eventSeries.get` send them only the fields listed in
  `lib/eventViewer.ts` (no pay rates, shift notes, costs, budgets, expense
  reports or invoice summaries). Add a field there when a crew screen needs it.
  A group (series or booking) is open in full to anyone who can edit one of its
  days; everyone else sees it read-only, without the Budget tab. `invoices.get`
  answers only for people who can edit an event the invoice bills, and
  `invoices.listManagers` sends pay rates only to admins and Operations, who are
  also the only ones who can save a quote from the editor. Shift notes are
  printed on the event brief, which any Arbor member can open. A crew
  member's availability note ("Note for the scheduler") reaches people who can't
  edit the event only once its writer is on a shift.
- Staff-only functionality is guarded by `requireArborInternalContext`; band
  portal surfaces (linked events, media albums, payout status) use
  `requireBandContext` plus `lib/eventBandAccess.ts`.
- The first admin is created at `/setup` while zero admins exist
  (visit that URL directly on a fresh deployment; other routes no longer
  auto-redirect there)
  (see [getting-started.md](getting-started.md)); everyone else is invited
  (`userInvites.ts`, accept-invite → `/onboarding` or `/onboarding/artist`).
- Crew onboarding progress lives in `userOnboarding`; band org setup in
  `organizationOnboarding`. Incomplete crew get a dashboard banner and weekly
  reminder email; assigned bands that have not finished onboarding get a weekly
  reminder that payouts are blocked until they complete it. When crew finish,
  admins and leadership get an email that includes the effective hourly rate
  (Normal, Lead, or Custom, resolved the same way as invoice crew pricing), the
  crew member's student type (their `stanfordPosition`, set in the profile step
  and seeded from the crew application), and their payroll type. Stanford-HR/FWS
  recipients (`ONBOARDING_FWS_EMAILS`) are only copied for Stanford-payroll
  hires; external (contractor) crew are not processed through HR.
  Admins see status under Users and can waive, and can switch a person's payroll
  method under User details → **Payment method**.
- Arbor Live crew invites (and convert-to-member) require a **compensation rate
  mode** (`normal` / `lead` / `custom`) and a **payroll method**
  (`stanford` / `external`). Normal/Lead resolve live from
  `invoiceSettings` (so global rate changes apply automatically); Custom keeps
  a fixed `userCompensationRates.hourlyRateUsd`. Legacy rows without
  `rateMode` behave as Custom. Missing `payrollMethod` defaults to Stanford.
- Crew onboarding branches on payroll method: Stanford keeps FWS → OSE hire
  details (student ID, start date, other campus employment + weekly hours) →
  HR I-9 acknowledgement → Sequoia hours; External skips those and uses a
  contractor pay step (email W9 + biweekly invoice to
  `arborlive@stanford.edu`).
- Public self-serve band applications: `/artists/apply` → `bandApplications`
  table → admin review at `/dashboard/users/artist-applications`. Approval creates
  the band org (no auto public listing), invites the contact/members, and
  pre-stamps identity/members/socials so they only finish rates + payout in
  `/onboarding/artist`. Approval never reuses an existing org: if the artist
  name matches an org's original name or any artist's current display name
  (including the Arbor Live staff org), the review panel says so and the admin
  approves under a different name. A name with no English letters or numbers is
  refused the same way, because org slugs are built from a-z and 0-9. Admin-invite onboarding for
  existing bands is unchanged.
- **Band contact precedence.** An artist org has one booking contact — the
  **Booking & contact** fields (`mainContactName/Email/Phone`) on its profile,
  staff-only (never shown on public artist pages). A rider also carries its own
  **Day-of contact** (`contactName/Email/Phone`). Whenever a band appears on an
  event, the profile booking contact **wins** and the rider's day-of contact is
  only a fallback for artists who never filled the profile. This rule lives in
  `lib/eventContacts.ts` (`buildBandContacts`) and is mirrored in the event
  Contacts card; it feeds the event brief, the public quote contacts, and the
  event Contacts inherited rows. Per-rider day-of contact is still printed on the
  rider itself and used where no event/band context exists.
- **Artist directory** (`/dashboard/artists/directory`, every Arbor staff member,
  not only admins): each active artist, listed publicly or not, with its
  booking contact (same precedence as above), portal members with their profile
  phone, the payee, names listed on the profile, and the next and last show
  (`users.listArtistDirectory`). Search matches people too, and phone numbers
  on digits alone, so staff can paste a number from a group chat
  (`lib/artist-directory.ts`).
- **Artist outreach** (`eventArtistOutreach`): staff track which acts they
  asked to play an event and what each said (Waiting · Available · Can't, plus
  a note). One list per **event**, not per position: an act free that night can
  fill any open slot, and can be tagged for one slot (`needId`) when it only
  fits that one. It is the staff-driven side; `eventArtistInquiries` is the
  artist asking us. Operations team and admins only (`lib/outreachAccess.ts`);
  crew get the artist directory but not outreach. Worked from Open Positions (the event's **Outreach** button,
  `?outreach=<eventId>`) or the Outreach card on the Lineup tab. **Book** fills
  an open slot the act's type fits (the tagged slot first): a portal act joins
  the bill and the slot's pending inquiries close as when accepting one; an
  outside act fills it by name. "Booked" is derived from the lineup, never
  stored. Acts that can't make it fold behind a "Show N who can't" toggle, and
  the Lineup card collapses to its summary once every slot is filled.
  Deleting a position untags its outreach.
- **Which rider a show uses.** An act can keep several riders and marks one
  default. From a show's panel on their home (`/dashboard?show=<eventId>`) the
  act can pick a different rider for that show
  (`eventBands.setShowRiderForActiveBand`, stored as
  `eventBandParticipations.riderId`). `lib/showRider.ts` (`pickShowRider`)
  resolves it everywhere (show file, night rider, brief, staff lineup): the pick
  wins while it still exists, else the default, else the latest published
  rider. The printed brief skips a picked draft. Staff see "Picked by the
  artist for this show" next to the rider.
- Public self-serve crew applications: `/crew/apply` → `crewApplications`
  table → admin queue at `/dashboard/users/crew-applications`. Statuses:
  `submitted` → `closed` (farewell email), `trainee` (no Better Auth user —
  shifts use `crewApplicationId`; ICS + trainee intro email go to the
  application email once every required field passes the send gate — a saved
  venue with an address, and one event lead or manager with a name, email and
  phone; an incomplete second contact is skipped. The panel checks
  `traineeEventReadiness` as soon as an event is picked and fixes gaps in a
  dialog: venue + address, event lead, a missing phone). Once the trainee's
  last training shift ends (on an event that wasn't cancelled) they show as
  **Decision needed** (`lib/crewTraineeTraining.ts`; derived, the status stays
  `trainee`) and count toward the sidebar badge until converted or closed), or
  `converted` (invite into Arbor Live via the normal member invite path →
  `/accept-invite` → crew onboarding). Crew applicants pick a vertical
  (`Operations` / `Crew` / `Trivia` / `Marketing`); Crew and Marketing also pick
  a specialty — Crew: `Sound` / `Lights` / `Photography` / `Videography`,
  Marketing: `Design` / `Photography` / `Videography` (each with unsure) — and
  Crew picks Fri/Sat standing availability (5pm–midnight PT) as a scheduling
  preference only — not auto-matched to shifts. It pre-fills the person's
  usual evenings the first time they're asked (see Crew availability).
  While `submitted`, an application tracks outreach: an owner
  (`assigneeUserId`) and `outreachStage` (unset = not contacted, then
  `contacted` = Calendly sent, `meeting_booked`, `met`). Whoever first marks
  outreach becomes the owner if nobody is. The queue groups rows by that
  progress, and the sidebar badge counts only applicants nobody has reached out
  to yet.
- Local UI iteration: `?devPreview=1` (Dev menu) re-opens setup/onboarding
  wizards without redirect — development builds only; see
  [getting-started.md](getting-started.md#dev-preview-wizards).
- Staff capabilities/teams: verticals `Operations`, `Crew`, `Trivia`,
  `Marketing`. Specialties are scoped per vertical (`DISCIPLINES_BY_VERTICAL`):
  Crew — `Sound`, `Lights`, `Photography`, `Videography`; Marketing — `Design`,
  `Photography`, `Videography`; Operations and Trivia have none. Only **crew
  specialties** (`CREW_DISCIPLINES`: Sound/Lights/Photography/Videography) fill
  event availability and appear as eligible crew; Design (Marketing-only) and
  the specialty-less verticals are excluded (see `userVerticals.ts` and
  `userAdminProfiles`).
- **User status** (`userAdminProfiles.status`, three states; legacy
  `active: false` migrated to `alumni`):
  - `active` — full participation.
  - `inactive` — real account that can still sign in and reactivate itself from
    a dashboard banner (`users.reactivateMyAccount`). Skipped by availability
    targeting and the weekly digest, and hidden from the public `/crew` page,
    but still assignable to events (shown with an **Inactive** badge in user
    pickers), kept in the timecard overview, and mentionable in comments.
  - `alumni` — no dashboard access (Better Auth `banned`). Hidden from every
    picker, directory, and email; only visible in the Users admin list.
  Change status with the **Access** pill in the person's panel (Users → People), which
  confirms and writes `users.setUserStatusAdmin`; it never touches org
  memberships. Admins can close (alumni) but cannot close their own access.
- **Participation flags** on `userAdminProfiles` (missing ⇒ crew defaults):
  `requiresOnboarding`, `includeInTimecards`, `assignableAsCrew`,
  `weeklyDigest`, `damageReportEmails`, plus existing
  `showOnPublicCrewPage`. Advisors/supervisors use the **Advisor** invite
  preset (no compensation/payroll required): skips crew onboarding, hides from
  timecard overview and assignable-crew pickers, stays off the public
  `/crew` page, and is omitted from Operations damage-report emails. Flags
  remain editable per user in Users admin.
- **Weekly pending-activity digest** (`email/weeklyDigest.ts`, run by the
  Monday `weeklyJobs` cron): Arbor staff get pending availability, shifts that
  week, timecards, and post-event work for events whose show shift they worked
  (review + photos, and only after the event itself has ended). Portal admins also get
  open booking requests and artist payouts in progress. Unsubmitted reviews
  for other people are not listed — a review shows up only when the recipient
  still owes it. Artist-only members get the email only when one of their
  bands has a show that week or onboarding still open — not crew post-event
  work and not the admin queues. Band org admins are Better Auth
  `role: "admin"`; that is not a portal admin. Per-user opt-out is the
  `weeklyDigest` Participation flag; empty sections are omitted and users with
  nothing pending get no email.
- **Post-event work** (`postMortemFeedback.ts`, `lib/myEventActions.ts`): everyone
  who worked the event's `show` shift reviews each ended event — 5⭐ rating + what
  went well / what could improve + resolving their photos/videos. The day-of lead
  and event manager are asked only when they were on the show shift; setup/strike
  crew and assignees with no shift are not. It appears inline on the event **Overview** and as one combined
  **Events → My Post-event work** page (plus review and photos cards on crew Home); the email
  link points internal recipients at the event page. The emailed
  `/postmortem/[token]` form remains a fallback. One amber nav badge counts
  events still needing review or photos (subscribed only on home/event routes to
  avoid per-event fan-out on every dashboard page). Leads/admins see an
  attributed per-event average + all responses on the event Overview, and
  Insights rolls up per-event averages alongside every crew/lead review.

## Venues

- Venues are a hierarchical catalog (`venues` table) with optional `parentId`
  and a computed `path` (e.g. `Tresidder > Arbor Stage`). Both buildings and
  nested spaces are selectable as event locations.
- Kind/type allowlists: Building (`Dorm`, `Academic`, `Leisure Space`); Indoor
  (`Classroom`, `Theater`, `Conference Room`, `Common Space`, `Other`); Outdoor
  (`Backyard`, `Park`, `Fountain`, `Common Space`, `Other`). Nicknames support
  aliases (e.g. Llaga/Yaga).
- Admins and the Operations team manage venues under Events → Venues. Events, series, and booking
  requests store `venueId` plus a denormalized `venueName` (the venue path) for
  display/emails. - Venue records also hold capacity, address, Google Maps URL,
  circuits, contacts, Lexical notes, documentation links, and R2 file uploads.
  Nested spaces inherit address, maps URL, contact, documentation links, and
  files from the nearest ancestor that has them (child-specific values are
  additive for contact/links/files, and override for address/maps).

## Events

- `visibility` on each event: `public` (default, listed on the marketing site),
  `internal` (staff-only), or `informational` (staff-only reference entries that
  are not real producible events). Poster publishing requires `public`
  visibility plus a listable status.
- Hosts: optional primary `hostGroupId` / denormalized `host`, plus optional
  `additionalHostGroupIds` co-hosts on the **event only**. When an event links an
  invoice, primary host is taken from the invoice `groupId` / `clientGroupName`
  (edit on the invoice Client card). Add co-hosts on the event **Billing** tab.
  Public marketing pages, quote/event portals, and crew surfaces show primary +
  co-hosts joined (`Host A · Host B`).
- Invoices carry a single primary host (`groupId` / `clientGroupName` on the
  Client card). They do not store co-hosts.

Event page (`/dashboard/events/[id]`) is one workspace: a persistent header
(title, status, dates, venue, type, host, linked days, series) over six tabs —
**Overview** (details, people, contacts, files & notes, comments, post-event
review), **Run of Show** (timeline + crew), **Equipment** (pull list), **Lineup** (bill,
riders, Open Mic), **Billing** (invoices, hosts, costs, margin — admins and
Operations only), and **Promo** (visibility, marketing, media). One save bar
saves every edited event field (only the changed fields are sent) plus the
schedule and crew; the pull list (quantities autosave a moment after the last change, like adding and removing lines) and contacts keep their own saves. Old
`/expenses`, `/marketing`, `/media`, and `/artifacts` URLs redirect. Creating an
event (`/dashboard/events/new`) is a short essentials-only form.

Event types (drive which workspace tabs and quick-add blocks appear):

| Type | Meaning | Quick-add schedule intent |
|---|---|---|
| `Crewed Event` | Full production with crew | Setup + Show + Strike |
| `Rental with Crew` | Equipment rental plus crew | Setup + Strike |
| `Dry Rental` | Equipment only | Delivery + Return |
| `Services Only` | No Run of Show or Equipment tabs | — |

- **Teams of interest** (`teamsInterested`) are event *needs*, distinct from user
  verticals/specialties (`userVerticals.ts`): `Design` (poster designer +
  uploaded poster), `Photography` / `Videography` / `Sound` / `Lighting` (crew
  shifts), `Promotion` (flyering / outreach), `Trivia`, and `Operations`
  (coordination / artist sourcing). Availability matching (`lib/crewTeams.ts`)
  maps crew specialties onto these needs; events with no needs set are visible
  to all crew. The retired umbrella need `Marketing` was migrated to
  `Promotion`, and poster work now keys off `Design`.
- **Crew availability** is physical time on the person, answered per
  **night**, not per event (`crewAvailabilityNights`, `crewNights.ts`, pure
  rules in `lib/crewNights.ts`):
  - **Usual evenings** (`userAdminProfiles.usualEvenings` +
    `usualEveningsSetAt`): per weekday *Usually free* / *Sometimes* / *Rarely*.
    Everyone is asked once about Thursday, Friday and Saturday and may add
    other evenings. It's a crew onboarding step, a one-time prompt on My
    Availability (plus a dismissible dashboard banner while unset,
    `viewer.needsUsualEvenings` on the session shell), and editable in Account
    settings. The first ask is pre-filled from the crew application's Fri/Sat
    (`crewAvailabilityDays`). It's stored only; it doesn't count as an answer
    yet (staff ranking from it is a follow-up).
  - **Nights.** My Availability shows one card per night that has crewed
    events matching the person (teams/specialties, status, crewed types) in
    the 3-week window (`DEFAULT_AVAILABILITY_WEEKS`), with an **OT** tag on
    overtime events (`events.otPremium`); nights without events
    never appear. A night is the Pacific day of an event's start; anything
    starting before 6 AM belongs to the night before, so a show past midnight
    stays on the night it started. The night's span runs from the earliest
    crew call (any setup, including *Early setup*, or a daytime load-in) to the
    last section or event end. The card lists the events, shows the usual
    pattern as a chip, and answers with one tap: *I'm free* (*Confirm* when
    usually free), *Only part* (tick sections or give free-from/to times minus
    busy times), *Early setup only* (when an event that night has a setup
    section labelled "Early setup…"), *Backup*, *Not this one*. *Dates I'm
    away* writes `no` for every night in a range.
  - **Stored as time.** A row per person per night (`nightKey` Pacific
    `YYYY-MM-DD`): `status` `free` / `partial` / `backup` / `no`, and
    `windows` (for `free` the night span when answered; for `partial` the free
    parts; early setup only = its window). Every event that night reads the same
    row, so one answer covers overlapping events and events added later. A
    changed schedule doesn't make it stale; only time outside the saved windows
    is uncovered (an "I'm free" night that later starts earlier shows as
    needing a re-confirm). An event moved to another night reads that night's
    answer instead.
  - **Staff side (compatibility layer, `lib/crewNightAnswers.ts`).**
    `getSummaryForEvent`, `listPendingCrewForEvent`, `listForAdminOverview`,
    the conflict scan, backups (`loadBackupUserIds`), dashboard home, the nav
    badge, the weekly digest and Insights read nights by `by_nightKey` and
    derive the old per-event answer for team-matched people: every crew section
    covered → `yes`; some time → `partial` (fully covered sections by id, plus
    the free time as windows); none → `no`; `backup` → `only_if_necessary`; no
    night row → not answered. `scheduleChanged` is always false now.
  - **Old answers** (`eventCrewAvailabilityResponses`) were converted by
    `migrations.convertAvailabilityToNights` for every non-cancelled event, past
    nights included so Insights and backups keep their history (`yes` →
    free over the event's crew span, `partial` → its windows minus busy times,
    `only_if_necessary` → backup, `no` → no; on one night the most available
    wins and partial time is unioned). It's idempotent and never touches a
    night the person answered. The old table and rows are kept; nothing reads
    them. `eventCrewAvailability.submitResponse` still works and writes the
    event's night.
  - The inbox, nav badge (unanswered nights), weekly digest (nights to
    answer), home widget, and admin board all use the same 3-week window.
- **Crew staffing** (`CrewStaffingBoard`, used on the event Schedule tab and the
  invoice crew section): a section's **headcount is its slot count** (open slots
  bill on quotes), set with the − / + stepper. Each section offers the people
  who can work it (available → part → backup), flags anyone booked on an
  overlapping event (`eventCrew.listCrewConflictsForEvent`), and the person
  picker shows each person's availability for that section. *Fill open slots*
  only fills existing open slots with people available for that section and
  free elsewhere; it never adds slots or touches trainees. An event is **fully
  staffed** when every slot has someone and none of them answered *Backup
  only* (`lib/crewShiftKinds.ts`), and, on a cart event, the cart rule below is
  met. A slot held by a backup counts as filled ("3/3 · 1 on backup") but keeps
  the event on the needs-crew lists and the nav badge, so a better-placed
  person can still replace them.
  Within each availability level, people with the **fewest shift hours this
  Stanford quarter** come first (chips, person picker, *Fill open slots*, and
  the crew scheduling board's answers), so work spreads out. Hours are every
  shift starting in the quarter, worked or scheduled (`userCards.listShiftHours`).
  **Cart eligible** (`userAdminProfiles.cartEligible`, staff admins set it in
  the person sheet; missing ⇒ no) marks who may drive the golf cart with gear.
  The board tags them "Cart" in the picker and assigned rows, and availability
  pills (the "Can work this" chips, the crew scheduling board's answers and
  waiting-on lists) show a small cart icon labelled "Cart eligible"
  (`CartEligibleIcon`; carried on `invoices.listManagers` and on the board's
  responder and person summaries). The summary lists the cart-eligible
  assignees, or notes that no one on the crew is.
  **Cart events** (`events.needsCart`, *Cart event* switch in the event's
  Details card; copied by *Duplicate*, and by series/multi-day edits that
  aren't "this day only") move gear by cart, so **setup and strike each need
  someone cart eligible**. The setup group is every `setup` section (early
  setup included), the strike group every `strike` section; one cart-eligible
  person anywhere in a group covers it, a group with no sections asks for
  nothing, and trainees don't count (`evaluateCartRequirement` in
  `@arbor/format`, shared by web and Convex). On a cart event the board's
  summary reads "Cart: setup ✓ Maya · strike needs someone cart eligible", and
  each unmet setup/strike section header says "Needs cart person" (muted until
  someone is on that group, then amber). An unmet cart event isn't fully
  staffed: like a backup-held slot it stays on the needs-crew lists (crew
  scheduling board, which flags it, and its KPIs), the nav badge, dashboard
  home, event group days, and Insights' unconfirmed counts. Convex reads it via
  `lib/cartCrew.ts` (`computeEventShiftStats`): nothing extra for events that
  aren't cart events, else the blocks plus one indexed profile read per
  setup/strike assignee not already loaded.
  When a cart event moves to **Ready** (`events.setStatus`, or `events.update`
  for each day it touches) the `golf_cart_event_ready` email goes to the Ops
  Center → Settings → *Golf cart* list (`golfCartSettings`, `golfCart.ts`),
  with the setup and strike windows. The list starts empty and, unlike crew
  onboarding, portal admins are not added automatically; turning the switch
  on for an event that's already Ready sends nothing.
- **Person hover cards** (`UserHoverCard`, `userCards.getCard`): hovering a
  comment author or @mention, a staffing chip, or a name on the crew scheduling
  board shows the person's phone, email, title, pronouns and whether they're
  cart eligible; staffing surfaces
  add hours this week (Mon–Sun) and this quarter.
- **Crew phones**: the event brief's People table and the event Contacts card
  ("Event team") list the event manager and day-of lead (email · phone), then
  everyone on a shift with their profile phone (email if none) and trainees
  with their application phone (`buildEventTeamContacts` in
  `lib/eventContacts.ts`). Public contact views don't include them.
- **Unlinked shifts**: a staffing shift on no section shows in an amber
  banner on the crew board. "Delete empty slots"
  (`eventCrew.deleteUnassignedShifts`) removes only the ones with nobody on
  them; a shift with someone assigned is kept, and its row offers "Move to
  section", which links it and gives it that section's times.
- **Trainees** (shifts with `crewApplicationId` and no `userId`) shadow: they
  never fill a slot, never count toward staffing, crew cost, or invoice crew
  lines, and are never removed by "Delete empty slots". Editors that don't
  send `crewApplicationId` back keep it (`eventCrew.upsertShifts`). Staff
  admins can assign one from the event's Run of Show tab (Trainees → Assign
  trainee): same `assignTraineeToEvent` mutation and readiness check as Crew
  applications, saved right away. The event workspace pulls server trainee
  shifts into its schedule draft (`mergeServerTraineeShifts`) so a later
  schedule save doesn't delete them.
- **Timezone:** the whole portal uses Pacific Time (`America/Los_Angeles` /
  `PORTAL_TIMEZONE` in `@arbor/format`). Display, input hydration/save, day
  keys, and FullCalendar grids must go through that package (or
  `@/lib/format` / `@/lib/crew-availability` wrappers) — never browser local
  time. See `.cursor/rules/portal-timezone.mdc`. **Do not** put “Pacific” /
  “PT” / “PST” labels in the web UI — timezone is assumed app-wide; reserve
  zone names for engineer docs and external emails when needed.
- **Booking requests** can have an `assigneeUserId` (round-robin pool in
  `bookingRequestSettings`, or manual swap on the request detail). Inbox
  defaults to open requests (`submitted`/`action_required`/`pending_client`), oldest-first, with a
  days-since-submitted counter.
- **The bill** (event workspace **Lineup** tab) is listed in show order (by set
  time from the Run of Show; acts without a set follow in `sortOrder`), a list of
  *positions* (`eventArtistNeeds.sortOrder`), each with a freeform `label` and
  either filled by an act or still needed:
  - **Artist Needed** (`eventArtistNeeds`) — one open **slot** per row, so "two
    bands and a DJ" is three slots: a `label` (e.g. "Headliner"), `artistTypes`
    (any of `band` / `dj` / `singer_songwriter`, e.g. "band or DJ"; empty means no
    preference — read via `artistTypesOf`, which still understands the deprecated
    single `artistType`), freeform `genres`, and a staff-driven
    `status` (`open` / `inquiring`). A slot is **booked** when an
    `eventBandParticipations` row points at it (`needId`) — never by a stored
    flag, and a slot holds exactly one act (`lib/eventArtistNeeds.ts`).
  - **Run of show** — the event's **Run of Show** tab is one vertical timeline.
    *Sections* (`setup` / `show` / `strike` / `custom`) carry crew; *moments*
    (`doors` / `soundcheck` / `set` / `changeover`) sit inside a section and never
    take crew (crew availability requests list sections only). An act's
    soundcheck and set are schedule blocks linked by `participationId` / `needId`
    (`lib/runOfShow.ts`); the Run of Show edits them (`upsertBlocks` with
    `editsActBlocks`) and writes the times back to the lineup fields
    (`setStartsAt` … on `eventBandParticipations`, or on the slot for an outside
    act) that the band dashboard reads. Lineup shows times read-only. "Build run
    of show" lays out soundchecks (reverse play order by default, ending at
    doors), doors, sets, and changeovers; changeover rows show the night rider's
    cable swaps. Warnings cover soundchecks into doors, overlaps, moments outside
    or past their section, and tight changeovers. *Add → Early setup…* adds a
    setup section before the first setup (default 1 hr) for a small crew who
    stage gear so setup starts with a cart run ready: they either stay on (the
    section ends when setup starts) or leave when soundchecks start (the
    section overlaps setup), and the dialog opens that many slots
    (`planEarlySetup` in `lib/run-of-show.ts`). A platform act filling a slot
    inherits the slot's times. Copy day setup, duplicate event, and series
    templates skip act blocks. Artists see both windows on "Your shows".
  - **Outside acts** — a position can instead be filled by an act that is not on
    the platform: `eventArtistNeeds.externalArtistName`, with its own set and
    soundcheck windows on the slot. It counts as booked and stops appearing in
    the artist portal.
  - **Every act fills a position.** Acts added without one get a position at
    the bottom of the bill (`lib/actPositions.ts`, named from their role);
    removing an act keeps its position open and hands the act's Run of Show
    times back to it, so the timeline keeps a placeholder.
  - **Lineup UI** — one compact row per position (set time, payout, rider,
    status); details open in a side panel (position settings, fill with a
    platform act / invite / outside act, payout, inquiries, remove). "Add to
    bill" is one dialog for existing artist, invite, outside act, or an open
    position.
  - **Swap positions** — a row's menu has **Swap with…** for when two acts
    trade slots (`eventArtistNeeds.swapPositions`). Positions keep their label
    and Run of Show times; the acts trade places, so each takes the other's
    set and soundcheck. Payouts, prices and invoice artist lines (`needId`) go
    with the act. Swapping into an open position moves the act there.
  - **Booking price** — each position stores what its act costs
    (`eventArtistNeeds.price`: people × hours × rate per person per hour, or a
    fixed total; `lib/bookingPrice.ts`). It is the one price: the quote's
    artist line bills it and the act's payout pays it (billed = paid). Band
    profile rate and members are only defaults, copied when an act is booked
    into a position nothing prices yet (hours from the set length). The side
    panel's **Price** section edits it (`eventArtistNeeds.setPrice`), which
    rebills a draft quote's line; on an approved quote or a final invoice the
    edit is refused and staff change it from the quote editor (approval
    decision) or reopen billing.
  - **Payout** — from the position's side panel, via `EventBandPaymentForm`:
    payee and status only. Its amount is the booking price; every unpaid,
    uncancelled payout follows price changes (a signed one goes back to
    **Ready to send**, since the artist signed another amount). Paid payouts
    never change.
  - **Invoice link** — an artist line tied to a day opens the position it
    stands for (`invoiceLineItems.needId`). A line naming a platform act opens
    an unnamed position with the act booked on it; any other line gives the
    position its label. Older positions can be named after an act: that name
    goes when the act leaves (`dropActNameLabel`), and reads as unnamed while
    the act is elsewhere on the bill (`positionOwnLabel`). Filling a position
    fills its line: an internal act sets its `organizationId`, an outside act clears it
    and takes the line's label. Dropping the line leaves the position on the
    bill (the quote stops pricing it); moving a line to another day takes its
    position along. One way only — positions never create lines.
  - **Quote Artists section = the bill** — the editor lists each linked day's
    positions in bill order (`layoutArtistBill`): priced ones as lines, the rest
    as open rows to **Price it** or remove from the event. Positions another
    invoice prices are left out. **Add line → Artist** opens a new position
    (`opensPosition`). A line with no performer booked shows on the quote, PDF
    and public quote as an estimate (`ARTIST_ESTIMATE_NOTE`).
  - **Quote prices the booking** — saving a quote writes each artist line's
    price to its position (`syncArtistSlotsForInvoice`), and a price set on the
    Lineup comes back into an open editor (`adoptServerArtistChanges`), like
    the Crew section follows the Run of Show. When an act fills a priced
    position (or a staffed position is priced), it gets a payout at that price
    (`bandPayments.seedFromBookingInternal`) — only when it has no payout on
    the event yet, so a payout staff removed stays removed. Unfilled positions
    have no payout record (no `ALBPAY-`); their price is the plan. A line with no position first adopts one the day already has (its
    act's, one with its name, then the first empty one) and only opens a new
    one when none is free, so a quote fills the bill instead of duplicating it.
    Removing a line's position on the event sets `positionRemoved`, and later
    saves don't reopen it. An open quote editor picks up these lineup changes
    on rows the user hasn't edited (`adoptServerArtistChanges`).
  Artists browse still-open slots from `/dashboard/opportunities` and
  `submitInquiry` (`eventArtistInquiries`), which flags the slot `inquiring`
  and emails Operations admins (`email/artistNeedInquiryEmails.ts`). Staff clear
  the queue from the position side panel: **Accept** books the inquiring artist
  into that position, marks the inquiry `accepted`, and dismisses the position's
  other open inquiries (`acceptInquiry`); **Dismiss** marks one `dismissed`.
  Each opportunity shows the event's website-visible marketing design's caption
  and poster, and links to the public event page only when the event is public
  and publicly listable. Riders sit in their own card below the bill.
- **Operations lead** (`events.operationsLeadUserId`) — the person responsible
  for filling an event's lineup. Assigned inline on the **Open positions** board
  (`/dashboard/artists/positions`, Operations team and admins only), which lists upcoming events with unfilled
  slots soonest-first and can filter to **Assigned to me**. It is a
  coordination flag only and grants no extra event access.
- **Schedule blocks** (`eventScheduleBlocks`) are the planning unit: typed
  (`setup`/`show`/`strike`/`custom`), snapped to 15-minute increments, may
  overlap (the timeline renders overlaps on separate lanes) and may cross
  midnight. `dayIndex` is anchored to the event **start** calendar day —
  strike may run past midnight after an ~11pm show end without moving
  `events.endAt` (show end and strike end are independent). New blocks default
  to Day 1 of the event and a 1-hour window; the editor lists them by start
  time. Double-clicking the timetable adds a block at that time.
- **Crew shifts** (`eventCrewShifts`) attach to schedule blocks via optional
  `scheduleBlockId`. Legacy shifts without a block must be handled without
  crashing. Shift hours feed expense-report totals and the event's
  `crewCostUsd` (`lib/crewCost.ts`). Trainee applicants can be assigned without
  a portal user via optional `crewApplicationId` (ICS goes to the application
  email).
- Event costs are direct fields on `events` (`crewCostUsd`, `bandsCostUsd`,
  `externalRentalsCostUsd`) — there is no generated expense-report workflow.
  `bandsCostUsd` is derived and read-only (`syncEventBandsCost`): every
  uncancelled payout, plus the booking price of each priced position whose act
  has no payout yet (open and outside-act positions included).
  Artists and external rentals are pass-through expenses. Invoice lines may bill
  the host for transparency, but Insights *earned revenue* and net profit exclude
  them from Arbor margin (equipment / crew / fees). Matching `bandsCostUsd` /
  `externalRentalsCostUsd` are not double-counted; overruns still reduce profit.
- Insights splits a shared invoice (multi-day booking, series, extra links)
  evenly across the distinct live events it covers (`lib/analyticsBookings.ts`),
  so per-event margin and booked-ahead totals never count one invoice twice.
  Cancelled value splits across every event on the invoice, cancelled ones
  included, so a cancelled day never claims a live day's share. Margin uses
  booked (finalized + approved) invoices only.
- Insights receivables (`collectOpenReceivableRows`) are every approved,
  unpaid invoice however old its event. The Payments tab (`collectPaymentRows`)
  builds on the same rows, so the two cover the same unpaid invoices; it adds
  invoices paid in the last 90 days. Their totals differ on purpose: Insights
  sums invoice totals, while the Payments tab's "still owed" adds late fees
  and leaves out "Not open yet" estimates (a $500 invoice with a $25 late fee
  is $500 in Insights and $525 there).
- **Event groups** (`eventSeries` table, `eventSeries.ts`): dated events that
  share setup and billing. `kind` is `recurring` (a series generated from a
  rule) or `multi_day` (a booking whose days share
  one primary invoice). Days point at their group with `events.seriesId` +
  `occurrenceIndex` (calendar order); `seriesDetached` marks a day overridden
  from the templates. A multi-day group mirrors its invoice's days
  (`lib/eventGroups.ts` `syncMultiDayGroupForInvoice`, called wherever a day
  joins or leaves an invoice): two or more primary days form it, templates
  derive from Day 1, and one remaining day releases the others.
  Recurring series keep their own budgeting and pull lists and are the only
  groups the invoice treats as a "series invoice" (billable counts, equipment
  quantity per occurrence). A single event spanning days (`spansMultipleDays`)
  is not a group.
- **One apply engine** (`lib/eventGroupDays.ts`, `lib/eventGroupTemplates.ts`):
  templates are relative to each day's start — Run of Show sections
  (`blockTemplates`), crew slots per section (`shiftTemplates`) and **positions**
  (`positionTemplates`, applied as `eventArtistNeeds` rows tagged with a
  `templateKey`). Every apply uses one scope: all upcoming days · this day and
  later · this day only; detached and cancelled days are skipped, and "all"
  leaves out days that are over (`selectDaysForSetupApply`; a day picked by
  hand is still applied). Applying never touches acts' soundcheck/set blocks
  or a position that is filled, named as an outside act, not open, has a
  submitted inquiry, or stands for an invoice artist line; it only adds, moves
  or removes open template positions and unfilled crew slots, and re-applying
  is idempotent. Replacing a day's sections never drops crew: each shift moves
  to the section that stands for its old one and takes its times (its call time
  moves by as much), unless the shift's own times were customized. Sections
  pair within one block type, strongest signal first: same name and times, same
  name, same times, then two guesses: same place among sections of that type,
  then the next unclaimed one (`matchSections` in `@arbor/format`
  `crewTemplateSections.ts`). A guess can land crew on the nearest section of
  the same type after an ambiguous rename, or when one section is removed and
  another of its type is added in the same edit. A shift with no counterpart
  stays on the day, unlinked. An apply that moves
  someone's times emails nobody, so staff see it first: `eventCrewTimes.ts`
  lists the assigned shifts (trainees too) whose times would change, from the
  same plan the apply carries out (`planSectionReplacement`), and the apply is
  sent that list as `crewTimesShown`. If it would change any other times, it
  writes nothing and answers with the current list
  (`requireCrewTimesShown`), and the page asks again. Crew template slots name their section by its
  place in offset order, so saving or importing a Run of Show template moves
  them with their sections (`remapCrewSlots`, same guesses); a slot whose
  section was removed with no stand-in is taken off the crew template, and the
  save says how many. Templates saved before that can carry stale section
  numbers: a slot is put back on the one section whose times it has exactly
  (`repairCrewSlotSections`), on every save and apply, and a slot that points
  at no section is kept as it is. The crew template editor keeps an unsaved
  draft through any change to the sections and carries its slots along, and a
  crew save names the sections it was made against so the server can do the
  same. When the crew template is applied, a staffed shift fills a slot of its
  role: on the slot's section at its times, then at its times, then on its
  section. Importing crew from a day takes a slot only when its section pairs
  with a template section by name or times, and says how many it skipped. A
  position
  with the same name as a template position (hand-added, or keyed to a replaced
  template) is adopted rather than duplicated; importing from a day keys that
  day's positions and takes a booked act's times. Templates are validated
  server-side (max 50; a length needs a start). "Apply this day's setup" (`eventSeries.applyDaySetup`) makes
  one day's setup the template and applies it to the other days (the pull list
  copies straight across).
- Editing a day with a scope (`events.update` `editScope`): a scoped save
  spreads only the group fields that the save changed. `editedGroupFields`
  (`packages/format/src/eventGroupFields.ts`) names them for both the save path
  and the scope prompt, which lists them.
  - On a series, the template fields reach the template and each occurrence in
    scope: title, times, venue, type, fulfillment, teams, host, co-hosts,
    people, budget, external-rentals and other costs, and the invoice. Status,
    visibility, cart event, OT premium and crew buffer reach the occurrences
    only, because the template has no place for them.
  - On a multi-day booking they are the shared details (venue, type, host,
    people), status, visibility, cart event and the invoice. The days keep
    their own title, times and costs.
  - Every other field belongs to its day: notes, extra invoices, Open Mic,
    actual turnout, crew cost. Such a field never spreads, and a save that
    changes only such fields skips the scope prompt.
  - Spreading and detaching are separate. On a series, "this occurrence only"
    detaches the occurrence only when the save sets a template field. Status,
    visibility, cart event, OT premium and crew buffer never detach.
  - The host follows the invoice to the days in scope. When the edited day
    leaves its booking's invoice (a split or a move), the edit reaches the days
    in scope but not the booking they leave. Each day keeps its own co-hosts,
    minus one that became its primary host.
  - A moved start moves the weekly rule so that the edited occurrence keeps its
    new window, and the occurrences in scope follow the rule. A moved end alone
    leaves every start where it is, and the save is refused when the new end
    does not fit an occurrence in scope (before its start, or about a day
    after it). Run of Show blocks, crew shifts and positions of the moved
    occurrences keep their old clock times.
- Band participation in events is tracked in `eventBandParticipations`
  (headliner/support/other). That row is the canonical **assignment**: staff
  manage it from the event workspace **Lineup** tab (not Promo).
  Assigning an artist emails members (`band_assigned`), unlocks event media album
  access, and surfaces the show on the artist home dashboard. Optional
  `eventBandPayments` attach payout details to the same assignment. Setting or
  moving the act's soundcheck/set times emails each member one calendar invite
  per window (`band_scheduled`).

## Hashing

Crew spend an hour on a set weekday cleaning the gear closet, and every crew
member owes one hash per academic quarter. Hashes are paid, and each one is a
real internal event, built as an event add-on like Open Mic.

**The event.** `events.hashingEnabled` marks a hash, and `lib/hashEvent.ts`
`isHashEvent` is the one test every surface uses. A hash event is internal, has
no invoice and one section. `hashDates` is the sidecar for what an event has no
field for: quarter, origin, status, capacity, areas, the section's block id, the
pinned checklist and the final counts. Only an `off` date may have no event,
which the schema enforces, so an off week costs nothing until it's switched on.
Hashing is the one writer of a hash's times and status: the event mutations
refuse them, along with visibility, invoices and Open Mic. Deleting a hash event
takes its sidecar, answers, checks and claims with it.

`origin` says whose event it is. `regular` and `added` are events Hashing made,
Services Only with `Cleaning` as their section and a location that is just a name
from Setup. Setup changes that name on every one that hasn't started, and they
refuse a venue. `addon` is someone else's event that carries a hash.

Hashing's section is `hashDates.sectionBlockId`, never its label, so ops can
rename it. A block's type, times and number are locked, and a change of length
re-times every booking.

Closing depends on the origin. On a date Hashing made, turning it off cancels the
event and switching it on revives the same one, and a lapse cancels it. Removing
an added date deletes the event outright, so no cancelled husk reaches Insights,
search or pickers. Its queued `crew_unscheduled` notices and their bell rows drop
their `eventId` first, because the delete cascade wipes the event's emails and
leaves the bell pointing at nothing. An add-on's event is
never cancelled. Off, Remove, the switch and a lapse all end its bookings and set
`hashingEnabled` false, and it carries on as a plain event. Off and Remove delete
the date too. A lapse keeps every date for History, with `eventId` still set.
`getEventAddon` ignores a lapsed add-on, because its event is no longer a hash. A
lapsed date Hashing made is still a hash on a cancelled event, so `getEventAddon`
returns it and the card shows Never ran with a link to History.

**A booking is a shift.** There is no booking table. A person's shift with the
`Hash` role is their booking. `needsConfirmation` on the shift means the hash
moved and they haven't answered. Hashing writes shifts through `changeHashCrew`,
which runs the crew assignment flow: crew cost, invite sequence, emails.

A crew edit on the event page is a booking too, and every hash keeps its Run of
Show tab for it, even a Services Only one. `requireHashCrewEdit` holds anyone
new to the booking rules (active crew, room on the date, one spot per quarter),
refuses open slots and trainees, and saves every shift with the `Hash` role on the
hash's section. The staffing board's hash mode adds and removes people only: it
locks the person and role on a row, Add person opens the picker, and it hides the
open-slot stepper, custom times, availability and trainees. The Run of Show's hash
mode keeps names editable and hides Quick Add, Build, Add, delete and times. A
running hash takes a walk-in the same way, so finish can tick them, past capacity
because they are already there, but any change to a running hash's crew, a removal
too, takes ops. The event page merges a hash's server blocks and shifts into its
draft (`mergeServerHashSchedule`), people by person, because a schedule save
deletes any shift the draft lacks and refuses a block whose times differ, and a
page left open must not undo what Hashing did meanwhile. Only a label or notes
edited on the page stay, and rows not saved yet follow the section. Hashing
switching on or off rewrites the schedule in one write, so the page reloads its
schedule then, and unsaved schedule edits go with it. On a
hash that's over or a date that's off, a save with the same crew writes nothing at
all and any change is refused, so saving a label there still works. Pay and credit
change only through the finish list and `correctAttendance`.

**The add-on.** The Hashing card sits beside Open Mic on an internal event's
Lineup tab, and on the Overview of a hash. Turning it on makes an `addon` date
from an event that is internal, unbilled, not in a series, ahead of now, inside a
quarter through finals, and bare: no shift of any kind (`HASH_EVENT_HAS_CREW`),
and no block but one custom section, which it takes over and re-times
(`HASH_EVENT_HAS_SCHEDULE`). That is what lets the crew and block guards hold.
Turning it off is refused once started and for a date Hashing made, removes the
bookings, and leaves the event.

**Where a hash shows.** Timecards, crew hours, crew cost, Upcoming shifts, the
on-shift card, the weekly digest, staffing conflicts and the internal calendar
and list all carry it. Public listings, calendar feeds and newsletters stop at
internal visibility. Nights, the crew board, open positions, trainees, the
booking calendar, the CoHo card, post-event work, marketing and Insights event
counts all skip it. Insights keeps its crew cost and hours: the cost is in event
expenses, and its own line under the margins, since a hash is never billed and so
isn't an unbooked event.

**Who owes one.** Active people on the Crew vertical whose profile has
`includeInTimecards`. Trivia, Marketing and Operations don't owe one unless
they're on Crew too, and a Marketing photographer isn't crew. Everyone else stays
off Hashing's lists and can't be booked. Summer has no requirement. Booking,
setup and the checklist use `requireAdminOrOperations`. Crew answer availability
but never book themselves.

**Quarters and dates.** `hashingQuarterFor` picks the quarter in session, else
the next working one. Saving Setup builds `hashDates` from today through finals,
one regular date per week, and weeks `quarterWeek` doesn't number (Thanksgiving,
finals) are created `off`. A regular date owns its week even after it moves, so
saving again never rebuilds it. Changing the weekday or time shifts only regular,
unmoved, unstarted dates; moved and added dates stay, and so does a date whose
week has no slot left, with its bookings. Dates run through finals. A moved
date's shifts need confirmation, its availability is cleared, and those people
are notified. A date that passes without being started stops counting as a
booking (`isLapsed`), and the nightly `closeLapsedHashes` removes its shifts,
closes the hash by its origin and marks it `lapsed`, so a hash nobody started pays
nobody. A flag that ops resolved or that reached Damage & repair can't be removed. A flag sent to Damage & repair follows
its report: closing the report or retiring the item resolves the flag, and
reopening the report opens it again.

**A person's quarter** is derived, never stored, in `deriveQuarterState`: done
(confirmed on a finished hash), exempt, booked, no_dates_work, needs_hash.
`hashQuarterStanding` holds "None of these work" and exemptions per quarter, so
they reset on their own. People can write `no_dates_work` only; exemptions come
from staff. Answering "Can do" clears `no_dates_work`.

**Filling.** `fillFromAvailability` places the people with the fewest "can"
answers first, each on their earliest open date, one spot per person, and never
touches existing bookings.

**Checklist.** `hashChecklistVersions` are immutable. A kit used by more than
one area is shared: its items stay in step, and each area adds its own extra
items. The seed in `lib/hashingChecklistSeed.ts` becomes version 1 lazily, the
first time ops saves Setup or a hash starts. Publishing applies to the next hash
started; a started hash keeps its pinned `checklistVersionId`.

**Live hash.** One `hashChecks` row per tick, keyed `areaId:kitId:itemId`, so a
shared kit's item ticks separately per area and people ticking side by side never
contend. A flagged item counts as checked, because someone looked at it. Booked
people or ops can tick; crew can start on the day, ops any time. Working a hash
confirms a pending booking. Finish lists everyone booked and asks who was there.
Crew finish on their phones, so a non-manager's list can't be empty and has to
include them. Ops have neither rule, because a hash started by mistake or with
nobody there has to close without false credit. Only the people listed keep their
shift, get credit and get paid, even with items unchecked. Everyone else loses the shift and needs a hash again. A
person who never confirmed starts unchecked. Finish sets the event to `completed`,
the legacy status that reads as Ready, and flags stay open in History until
resolved. A damaged flag can file a real damage report through `fileDamageReport`.

A hash started and never finished keeps its shifts until someone finishes it.
Nothing finishes it automatically. Once its end is more than a day past, it shows
at the top of the Schedule tab with a link to the runner, and in the tab's badge.

**Corrections.** `correctAttendance` is ops-only and runs from History, as Correct
on a finished hash and Mark as done on a lapsed one. It goes through
`changeHashCrew`, so people added get a shift, credit and pay, and people removed
lose them with the normal notice. It records who was there, so no booking rule
applies: someone who has since left crew, holds another hash this quarter, or
takes the date past capacity can still be credited and paid. A new person only
needs a real profile, which refuses a junk id.
`listCrewTimecardOverview` lists only active and inactive staff with
`includeInTimecards`, so the dialog marks anyone else: their shift and pay are
real, but the overview has no row for them.
The lapse keeps who was booked in `hashDates.bookedWhenLapsed`, which starts them
ticked in Mark as done even if they have since left crew. It's read only while the
date is lapsed. Marking a lapsed hash as
done revives its event and clears that list. A lapsed add-on's event becomes a
hash again only if it is still bare and hasn't moved.

**Notifications.** Hashes use the crew assignment flow. Booking sends
`crew_scheduled` with its calendar invite and removing sends `crew_unscheduled`.
A move re-sends the same invite with a higher sequence, under a subject asking
if they can still make it, and the bell mirrors it. Links go to My hashes. A
batch from Fill is one change per date and one email per person. `crew_scheduled`
is required mail, so only its bell can be muted.

## Stanford academic calendar and closures

`packages/format/src/academicCalendar.ts` (`@arbor/format`) holds Stanford's
quarters for 2023-24 through 2033-34, from the Registrar's table. It also
holds the no-class days: breaks, finals, MLK Day, Presidents' Day, Memorial
Day, Independence Day, Democracy Day, and the day before spring finals.
Update `YEARS` there when the Registrar publishes new dates.

- **Arbor closures:** winter break, spring break, and all of summer (end of
  spring finals through the day before autumn classes). Arbor is open at
  Thanksgiving and on one-day holidays.
- **Booking requests:** still accepted on closed days. The calendar strikes
  those days through, and the form warns that we may not be able to crew the
  event.
- **Recurring series:** `eventSeries.academicSkipMode` (`breaks` or
  `breaks_and_finals`) drops matching weeks when the series is created and in
  `addOccurrences`. Skipped weeks don't count toward the occurrence count. They
  leave gaps in `occurrenceIndex`, because the index stays the week slot that
  `groupDayStartAt` relies on. The UI numbers days by their position in the
  list (`groupDayLabel`, `occurrencePosition`), never by `occurrenceIndex`. The Days tab flags any occurrence that lands on
  a closure or no-class day.
- **Dashboard date ranges:** `apps/web/src/lib/academic-periods.ts` turns the
  calendar into periods: this, last and next quarter, and this and last
  academic year. A quarter runs from its first day of classes to the day
  before the next quarter, so the break after it counts toward it. "Last" and
  "next" quarter skip summer, because Arbor is closed then.
  - **Insights** defaults to this quarter.
  - **Crew scheduling** offers this and next quarter (the range is in
    `?from=&to=`), and the Immich photo browser offers quick picks. Both use
    `AcademicPeriodPicks` (`components/academic-period-picks.tsx`).
  - **Filters and range toggles:** the events list ("When"), invoices
    ("Issued"), open positions, and paid artist payouts.
- **Weeks of the quarter:** `quarterWeek(dateKey)` labels the week ("Wk 1" to
  "Wk 10", "Finals", a break name) on the events calendar and board. Week 1 is
  the week of the first day of classes. A week that is all break
  (Thanksgiving) isn't numbered, and a week whose Monday falls in finals is
  "Finals".

## Booking requests → events → quotes

1. Anyone with a valid email submits the public booking wizard
   (`/public/request`, `eventRequests.submitPublic`). Non-Stanford addresses
   can only request as `Individual (non-Stanford)`, with no group or
   organization, which `submitPublic` enforces. Requests get an
   `ALREQ-`-numbered record and a public tracking token (`req_` + double
   UUID). Billing records (`invoiceGroups`, `invoiceContacts`) are provisioned
   server-side by email — anonymous callers can never pick contact records.
   Initial status is `submitted`.
2. Staff review requests in the dashboard (`eventRequests.list/get`). Marking
   work in progress (or creating a draft quote + tentative event via
   `convertToEvent`) moves the request to `action_required`.
3. Staff use **Send quote to client** (`markReadyForClientReview`) with a
   required personal message, shown between the email's own words with a preview
   (see `docs/resend-email.md`, "Text a person types"). That marks the quote sent, emails
   `booking_quote_ready` (PDF attached; Reply-To = the booking address, CC =
   `arborlive@stanford.edu` + the quote's manager), sets `clientReviewReadyAt`, and moves the
   request to `pending_client`. The draft starts with the default terms (see
   "Sending a quote"), so this first send doesn't wait on terms.
4. The requester tracks status and approves/requests changes on the quote via
   their token URL — no account needed. Client approval sets the request to
   `converted` (event going ahead). Change requests or withdrawing the quote
   return it to `action_required`. Voiding the linked quote (or a normal staff
   decline) sets `declined`. The decline reason and note are team-only: the
   client's decline email and request page never include them. The decline
   dialog has a separate optional **Message to the client** (max 1000
   characters, stored as `declineClientMessage`). It is the only decline text
   the client sees: in the declined email, on the request page's declined card
   (`getPublicRequestByToken` returns this field and nothing else about the
   decline), and, for staff, as "Message sent to the client" in the request's
   Notes. It is never prefilled from the reason or note, and reopening the
   request (`syncBookingRequestStatusFromInvoice`) clears it with the rest of
   the decline fields. A decline caused by voiding the quote sends no message.
5. When the client asked for changes, `eventRequests.get` and `list` return
   `clientApprovalStatus` and `changeRequest` (their note, when and who, read
   from the `changes_requested` revision). The request page shows a "Client
   asked: …" banner whose button opens the quote editor at
   `?reply=1` (the **Reply with revised quote** sheet), and the inbox marks the
   row "Changes requested" and sorts those rows first under "Needs you".
   Replying (`sendRevisedQuote`) clears it.
6. The client's request portal derives its lifecycle card and its "What's next"
   notifications from one phase (`apps/web/src/lib/portal-progress.ts`):
   request received, quote, "Changes requested, we're revising" (only while a
   change request is open), approval, event, payment. While staff have saved
   changes to a sent quote that the client hasn't been sent, the phase is
   `quote_updating`: "Quote being updated", with nothing to approve yet. A voided standalone quote
   link says the quote was cancelled and names the manager
   (`getVoidedQuoteNoticeByToken`).

## Invoices and quotes

- One table (`invoices`) serves both quotes and invoices; numbering is
  `ALINV-` + 7-char nanoid (requests use `ALREQ-`).
- Lifecycle: `draft` → `finalized` (→ `void`, reversible via unvoid), with a parallel
  `clientApprovalStatus`: `pending` → `approved` / `changes_requested`.
  Staff see these as **Not sent / Sent / Void**; "Finalize" is only the billing
  step after the event (see "Estimate → final invoice").
  Voided invoices are hidden from the default Active list filter. Staff can void
  from the invoice list or editor (e.g. cancelled events). A void quote
  remembers what it was (`statusBeforeVoid`) and unvoid puts it back there.
- **Sending a quote.** Every quote has one first send, and one sent state.
  - **Send quote to client** (`markReadyForClientReview`) works for both kinds.
    A booking-request quote goes on the request portal; any other quote is
    emailed with its link (`quote_updated`, "Your quote" subject). Both end
    `finalized` with `clientReviewReadyAt` set and a `sent` version.
  - **Copy quote link** on a never-sent standalone quote is a send too
    (`markSharedByLink`): staff share links over text. It asks once, then marks
    the quote sent with a `sent` version and no email. The editor, the invoice
    list and the side panel share one flow (`useCopyClientLink`), on the link
    the server offers (`clientPortalPathForInvoice`): the request portal for a
    quote that came from a request (just copied, since the portal shows no
    quote until one is sent), else the quote page. An unsent quote's page link
    is offered to staff for this, but opens nothing until the copy has marked
    the quote sent, and emails never carry it. It is refused, and not offered,
    while a client change request is open, since a bare link can't answer it.
  - **An empty quote is never sent.** A quote with no lines stored
    (`QUOTE_NO_LINES`) is refused by Send, Send revised quote and Copy quote
    link, since the client would keep the empty version. A quote just created
    from an event has none until the editor saves them. The editor saves its
    typed lines first, then sends or shares, so those count: until there is
    one, its checklist says "Add at least one line" and Send is off, and the
    revised-quote sheet says why it can't go out. A quote whose lines add up
    to $0 (discounted or sponsored) sends as usual. Attaching the quote to an
    email reply isn't a send and has no such check.
  - Read the state with `quoteSentAt` (`lib/quoteSendState.ts`), never the
    status field alone. Standalone quotes shared before sends were recorded
    have no `clientReviewReadyAt`; they count as sent when `finalized`,
    approved, or once their link was opened. The invoice list and the Ops
    Center panel use it for "Not sent", "Awaiting approval" and "Changes
    requested".
  - **The client sees what was sent.** An unsent quote's link doesn't open,
    and emails and the staff PDF don't carry it (`resolvePortalTokenForInvoice`).
    Before approval, edits staff save to the lines, totals, terms or notes stay
    private until **Send revised quote** (`loadClientQuoteCopy`,
    `lib/quoteClientCopy.ts`). While such edits wait, the client pages and
    their PDF show the newest version sent, the client sees "we're updating
    this quote" and can't approve (`QUOTE_UPDATE_PENDING`), and the editor says
    which version they still see. With nothing waiting, the saved quote is
    served as it stands. Booking an act renames its artist line from the
    lineup (`syncInvoiceLineForSlot`); the client's copy takes the new name
    too (`recordLineupNameOnSentCopy`), and moving acts between positions
    exchanges the positions there as well (`swapPositionsOnSentCopy`); a line
    that only gets its position after the send (the event was linked later)
    has it recorded too (`recordPositionOnSentCopy`). All of these
    are kept beside the version in `lineupChanges`, by the line's place, so
    the recorded lines never change. Lineup changes show right away and never
    block approval, while a staff edit to the same line still waits for a send. The
    comparison ignores line order and the quantity wording, and a package
    line is compared by what its note is made of (`detailKey`), so moving a
    line, adding a series day that only rewords a quantity, or renaming an
    inventory type changes nothing. A decision carries the version (or, with
    none, the total) the client's page showed, and is refused when that is no
    longer what they would be deciding on (`QUOTE_VERSION_CHANGED`). Once approved
    the quote is served live, since every change then needs an approval
    decision. Versions recorded before this hold amounts only, so
    those quotes are served live until their next send.
  - **A quote created from an event** is an unsent draft like any other: the
    editor autosaves the lines its link fills in, the client's link stays
    closed, and none of that counts as a send. Send, Copy quote link and Send
    revised quote wait until the link has filled the lines in
    (`linkFillPending`), then save anything unsaved first.
  - **Withdraw** (`withdrawFromClientReview`, either kind, or picking "Not
    sent" in the status pill) asks first: the client loses access until the
    next send. Editing and sending a revised quote is the normal way to change
    a sent quote. An approved quote resets its approval first. A first send
    happens once: a second one is refused (`QUOTE_ALREADY_SENT`).
  - **Default terms.** Terms templates have an `isDefault` flag (Ops Center →
    Settings, "Default on new quotes"). New quotes start with the active
    defaults: booking-request drafts, and series and from-event drafts
    (`insertBlankDraft`), on the server
    (`defaultTermsIds`), blank quotes in the editor. A booking-request quote
    needs terms to be sent. The terms ticked in the editor go out with it (a
    quote with no line to bill can't be saved first), else the stored ones.
    A first send with none picked goes out with the defaults and says so; a
    revised send with none is refused, so unticked terms are never put back. The editor lists
    the missing terms next to Send, with a one-click "Use default terms".
  Default due date is first linked event start (Day 1) + 30 days; staff can
  override, then resync.
- An event can link more than one invoice. `events.invoiceId` is the primary:
  it drives status, the pull list, the host, and payment reminders. Other
  invoices are rows in `eventInvoiceLinks` (max 12 per event). The event margin
  and pipeline booked revenue add those invoices in, leaving out void ones: a
  void invoice bills nothing. An invoice with no primary
  events still links back to events that list it as additional, and does not
  own their pull list. Extra invoices stay on the occurrence you edit; a series
  still shares one primary invoice. An event can carry extra invoices with no
  primary: it bills on them without being a day of their booking.
- **Create quote from an event.** The event Billing tab (no primary invoice,
  or a void one) and a multi-day booking's Budget tab create the quote in one
  click (`invoices.createDraftForEvent`): a draft that is already the primary
  invoice of the event, or of every day of the booking that isn't cancelled
  and has none, with the event's host (an archived host counts as none), the
  host's billing contact when it has exactly one, and a due date of Day 1 +
  30 days. A cancelled day stays off the quote and becomes a plain cancelled
  event; a booking left with one billed day is no longer a booking. Pull
  lists are never read into a quote: while a billed day has gear and the
  quote has no equipment lines, the editor's Events card says to add the gear
  under Equipment. Not offered on a cancelled event, an occurrence of a
  recurring series (the series page creates its quote), or an event from a
  booking request (the request creates its quote, so the client tracks one;
  once that quote is void, staff create an invoice in Ops Center and link it).
- **A quote stored with no lines has nothing saved.** The editor fills crew
  lines from the Run of Show and artist lines from the lineup. On a quote
  with no stored line items those lines are unsaved: an unsent draft
  autosaves them, and any other quote shows unsaved changes. So a quote just
  created from an event lists and sends with what the editor shows. A quote
  with stored lines, or a void one, opens clean, as before. A booking
  request's quote can name a client with no host group; saving keeps that
  name until staff pick a host.
- **Which acts the editor fills in.** For a quote with no artist line yet, an
  act on the lineup gets a line at its booking price when it holds a
  position, the position has a price, no other invoice has a line for that
  position (void invoices don't count, so the quote replacing a void one gets
  the act), and its payout (unless paid) is at that price. Every other act
  stays an open position on the bill, which staff price with a click. So a
  line nobody chose never sets a price, seats an act, clears a payout
  signature or bills an act twice.
- **Asking before a booking forms.** Making an invoice the primary of an event
  when it already bills another event groups the two into a multi-day
  booking. The event Billing tab asks first, on adding an invoice and on
  "Make primary": bill the events as days of one booking, or keep the event
  separate and add the invoice as an extra. `events.update` refuses the first
  without that choice (`joinBooking`), which the tab sends only when it asked.
  Removing a primary promotes the next invoice only when that forms no
  booking. The quote editor's Events card lists a quote's days and separately
  linked events; linking and unlinking happen on the event.
- **Where a crew line came from** (`invoiceLineItems.crewSource`): `event`
  lines are rebuilt from the Run of Show or series template each time the
  editor loads; `manual` lines are hand-added hours on a linked quote; `typed`
  lines were typed (or edited) on a quote with no event. Manual and typed
  lines are kept when a quote is linked. A line with no source was saved
  before sources were recorded: it keeps none, and on a linked quote it reads
  as a schedule line, as it always did.
- Line items live in a child table, sectioned as equipment package/type,
  external rental, artist, crew, fee. Totals are recomputed server-side
  (`recalculateTotals`); equipment pricing is `subsidized`/`nonSubsidized`
  per host organization (`invoiceGroups`). Host orgs support aliases and admin
  merge so duplicate names resolve to one canonical record; booking can search
  existing hosts or create from free text.
- Artist lines pick an artist/DJ (or **Artist TBD**); an unpriced row pulls
  `performerHourlyRateUsd` and member count (`bandMembers.length`) from the org
  profile when an artist is selected. Linked events auto-fill artist rows from
  the lineup's booking prices when the invoice has no artist lines yet.
  An artist line tagged to a day (`eventId`) applies to that day; an unscoped
  line applies to every occurrence of a recurring series and to Day 1 otherwise
  (`lib/invoiceArtistDays.ts`, from the owning group's kind).
  On multi-day bookings each artist line is tagged to its day/event (`eventId`),
  so the client portal shows **Artist TBD** only on days still missing an artist
  and the invoice↔event import matches lines to the right day.
  Artist and external-rental amounts are pass-through (excluded from Insights
  earned revenue and from net-profit margin).
- **Crew hours and OT days.** Crew bill per person per day (one event = one
  day), shared by the quote and event crew cost
  (`@arbor/invoice-document/crew-hours`). Open slots assume the same people
  stay on: per role, the first open slot of every section is one person, the
  second another (2 setup / 2 show / 3 strike is two people all day plus one on
  strike). Assigned crew are matched by who they are; only scheduled hours
  count (no pay through gaps). Each person's first 8 hrs bill at 1×, the rest at
  1.5× (`· OT after 8 hrs`). A day's OT flag is the event's own `otPremium`,
  shown on the event Billing tab and the invoice Details sidebar (one checkbox
  per day on multi-day bookings); an OT day bills 1.5× (`· OT`), then double
  time after 8 hrs (`· DT after 8 hrs`). The client quote and PDF read those
  tags back (`parseCrewLine`). Hand-added extra crew hours and recurring-series
  template lines keep their typed rate.
- **Overlapping shifts count once.** When one person is on two shifts at the
  same time (two events, or two sections of one event), the shared time counts
  once: 7–8pm at A plus 7:45–9pm at B is 2 hrs, not 2¼. The shift that **starts
  first** keeps the shared time; the later one counts `hours − time already
  covered` (never below 0). Ties go to the earlier-created shift; a cancelled
  event's shift never covers anything. One helper does it
  (`crewCountableHours` in `@arbor/invoice-document/crew-hours`; backend reads
  in `lib/crewShiftOverlap.ts`), used by event crew cost (which re-prices the
  other event when they share time), quote crew lines (other events' shifts
  come from `events.getByInvoiceId` / `listCrewConflictsForEvent`), timecards
  (the overlap comes off the later shift's event row, so the day total counts
  it once), hours this week/quarter, the OT forecast and Insights crew
  utilization. Open slots have no person, so they are never deduplicated.
- **Changing an approved quote** (#405). The client's approval pins a version
  (`invoiceRevisions`, kind `approved`; `invoices.approvedRevisionId` /
  `approvedTotalUsd`). Snapshots use the portal's pricing (`snapshotInvoice`),
  so the amounts are what the client saw.
  - `updateDraft` refuses a save that changes lines, pricing modes, discount or
    terms on an approved quote unless it carries `approvedChange`:
    - `request_reapproval`: saves a `reapproval_requested` version, resets
      approval to pending, and emails the client `quote_updated` (old → new
      total).
    - `keep_approval`: needs a note; saves a `change_kept_approval` version.
    - `match_approval`: keeps the new lines and sets one amount discount
      so the total stays what the client approved; saves a `matched_approval`
      version. The amount comes from `matchDiscountToApproval`
      (`lib/approvalDiscount.ts`): when the total went up (e.g. crew repriced
      at the lead rate) it's new subtotal − approved total; when the total went
      down and the quote already has a discount (final crew came in cheaper),
      the discount is lowered to that amount, never below zero and never above
      the existing discount. Not offered when the total went down with no
      discount. The dialog suggests the lowering ("Discount $40 → $20 keeps the
      total at the approved $960") with Lower / Keep buttons; it's never
      applied without that choice.
  - Manager, contact, due date and notes save freely.
  - `recalculateTotals`, `recalculateSeriesEquipmentLines` and
    `resyncEquipmentFromPullList` refuse to change an approved quote, and point
    to the editor.
  - The editor autosaves only unsent drafts. Once a quote is sent or approved,
    saves are explicit. On a sent quote a save is private until the next send
    (see "Sending a quote"); on an approved one, a save that needs a decision
    opens the approved-change dialog (`previewApprovedChange` shows the diff).
    Cancel saves nothing.
  - Quotes approved before versions existed get an approved version snapshotted
    at their first later change (`recordedLate`).
  - Versions show in the editor (Versions card) and in the client portal (Quote
    history, plus a "we updated your quote" banner while re-approval is
    pending).
- **Change requests are versions too.** The version history covers the whole
  back-and-forth with the client, not just what happens after an approval:
  - Each send to the client (`markReadyForClientReview`, `sendRevisedQuote`)
    saves a `sent` version with the staff message.
  - A client change request (`requestInvoiceQuoteChanges`) saves a
    `changes_requested` version with their note. `invoices.changesRequestedAt`
    / `clientApprovalNote` hold only the *open* request and are cleared once
    it's answered; the version keeps it.
  - Staff answer with **Reply with revised quote** (`sendRevisedQuote`, a
    required message, `revisedQuotePreview` shows the diff since the request).
    It saves a `sent` version and reopens approval. Request-portal quotes go back
    on the portal (`booking_quote_ready`); others get `quote_updated` with
    `reason: "changes_requested"`. Resending unchanged is allowed, with a reply.
  - Staff can also **Send revised quote** with no request open: the same
    mutation on a pending quote the client already has (`quoteSentAt`; a
    never-sent quote goes through its first send instead). It saves a `sent`
    version; standalone quotes get `quote_updated` with `reason: "revised"`,
    compared against the latest version of any kind. Sends need a live link to
    the client (and, standalone, a client email); `revisedQuotePreview`
    returns why as `blocked`.
    Approved quotes are refused and go through the editor's re-approval.
  - `resetApprovalToPending` refuses an open change request, so a request is
    never cleared silently. Requests made before this were backfilled
    (`backfillOpenChangeRequestRevisions`, `recordedLate`) only while still
    open; earlier answered ones only survive in `emailNotifications`.
  - The client portal shows a "we answered your change request" banner (their
    request, the reply, the diff) while the reply awaits their decision.
- Every invoice carries a `publicApprovalToken` for the client-facing quote
  page (`/public/quote/[token]`): view, approve, request changes, set payment
  contacts, download PDF — all token-gated, no login.
- PDFs are rendered from `@arbor/invoice-document` (`./pdf` export).
- **Estimate → final invoice** (#406). An approved quote is an *estimate*
  until staff settle it after the event, once hours are final:
  - `finalizeBilling` sets `billingFinalizedAt`, snapshots a `final` version,
    and opens payment. `reopenBilling` undoes it; it's refused once paid.
  - Staff can open payment before that for a deposit
    (`setPaymentOpenedEarly`, a reason is required).
  - `getPaymentProofOpensAt` is the single gate: payment is open from the
    earlier of `billingFinalizedAt` and `paymentOpenedEarlyAt`, never at
    approval. So reminders, late fees and the payment queue all wait for it.
  - The invoice list shows `estimate` (event upcoming) and `ready_to_finalize`
    (event over; under "Needs you").
  - The portal and the PDF say "Estimate" and ask clients not to pay until
    then.
  - This is not `status: "finalized"`, which means sent to the client.
  - Quotes approved before this change keep payment open (migration
    `keepPaymentOpenForApprovedQuotes`).
- **Payment proof**: once payment opens (above), payers submit payment evidence
  (`paymentProof*.ts`). A quote linked as an additional invoice on an event
  (not only the primary `events.invoiceId`) opens payment the same way, and
  proof is stored per invoice. Staff verify, and cron-driven reminder emails nag
  outstanding payers only once fewer than 30 days remain until the invoice due
  date (first reminder the day payment opens + Monday follow-ups via
  `weeklyJobs`).
- **Payment states** (one meaning everywhere, `computeDueStanding`):
  - **Past due** runs from the day after the due date (day 1) until the first
    late fee starts. The invoice list shows "Past due · N days"; the Payments
    tab keeps these under Waiting on payment with the day count.
  - **Overdue** starts when the first $25 late fee does, 30 days after the due
    date (`computeLateFeeSummary`). The invoice list, the Ops Center, the
    Payments tab's Overdue group and reminders all use that same moment.
    Without a due date, both count from when payment opened.
  - **Not open yet**: an approved quote still an estimate (`isPaymentOpen`
    false) isn't collectable. The Payments tab files it under a collapsed "Not
    open yet" group with no "Mark received" button; it isn't owed or overdue.
  - The Payments tab reads every approved, unpaid invoice however old
    (`collectOpenReceivableRows`, the rows Insights counts as receivables)
    plus invoices paid in the last 90 days. Receivables are indexed by
    `by_clientApprovalStatus_and_paymentReceivedAt`. Both reads are bounded
    (500 open rows, oldest first; 200 paid, newest first); `listPaymentsBoard`
    returns `openTruncated` / `paidTruncated` and the tab says which rows are
    missing (the newest open ones, or the oldest paid ones).
- **Mark received** (`markPaymentReceived`) is a small dialog: the received
  day (defaults to today, never in the future), the amount (prefilled with the
  total plus any late fee as of today) and a method or reference, all optional
  but the date. An amount a cent or more under the invoice total shows a
  warning (the invoice is still marked fully paid and reminders stop) and the
  Received row reads "$200 of $500"; there is no partial-payment status. They're stored on the invoice (`paymentReceivedAt`,
  `paymentReceivedAmountUsd`, `paymentReceivedReference`, plus
  `paymentRecordedAt`). When payment isn't open yet it refuses unless
  `recordAnyway` is passed: the dialog warns and offers "Record anyway",
  because students sometimes pay early. Admins can **Undo received**
  (`undoPaymentReceived`): it clears those fields and keeps who undid it and
  when (`paymentUndoneAt`, `paymentUndoneByUserId`). Receipts stay attached.
- The Ops Center's invoice sections (Overdue, Past due, Ready to finalize,
  Awaiting approval, Changes requested) use the invoice list's stages, and
  each "View all" links to the list with `?stage=<stage>`.

## Band payments

- Payouts to performing bands (`eventBandPayments` in `bandPayments.ts`) are
  optional children of `eventBandParticipations`. Staff assign the band first
  (or create a payout which also upserts participation); the payout pays the
  booking price set on the act's position.
- Each band org has a designated payee (name/email/mailing address + linked
  user id on `organizationProfiles`). Only an artist admin (`org_admin`
  membership) or Arbor staff can change the payee or rate. Members see them
  read-only and skip that onboarding step. Staff change a membership's role
  from the person panel in **Users**. Add person defaults to Org Admin when
  the artist has no admin yet.
- **Artist payouts** (`/dashboard/financial-hub/artist-payouts`) is a pipeline
  grouped by who acts next (`lib/band-payout-stages.ts`): **Upcoming** (`draft`)
  → **Waiting on artist** (`pending_onboarding`, `pending_payee`) → **Ready to
  send** (`pending_email`) → **Waiting on signature** (`awaiting_confirmation`)
  → **Ready to pay** (`confirmed`) → **Paid**, split into two blocks
  (`PAYOUT_GROUPS`): **Action needed** (Ready to send, Ready to pay — Arbor's
  moves) above **No action needed** (Upcoming, Waiting on artist, Waiting on
  signature, Paid). Each status has one primary
  action (send reminder, send signature request with a preview, resend, mark
  paid) or none; the rest sit in the row's `⋯` menu and the side panel
  (`?payout=<id>` deep link, activity timeline, link to the act in the Lineup
  via `?position=` / `?act=<organizationId>`). Ready-to-send and ready-to-pay
  rows can be selected for batch send (`sendConfirmationEmailBatch`) or batch
  mark paid (`markPaidBatch`, one transfer number for all or one per row; all
  or nothing). "Age in stage" reads `statusChangedAt` / `promotedAt`, stamped on
  every status change (`bandPaymentStatusStamp`), falling back to milestones
  for older payouts. **Remove payout** cancels with the Lineup's confirm.
- After an event ends, payments enter the payout queue. Until then they stay
  **Upcoming** (internal status `draft`). If the artist has not finished (or waived) org onboarding,
  the payment lands in **Pending onboarding**; once onboarded it moves to
  needs-payee or needs-signature request based on payee completeness.
  Completing/waiving artist onboarding refreshes stuck payments immediately.
  **Users → Organizations** shows an **Onboarding** flag on incomplete artist
  orgs; the org's panel lists missing steps (and whether the band never started
  or where it stopped) with send reminder / recheck payouts. Rates & payee counts
  as done once the profile has a complete payee, wherever it was saved (wizard,
  payout settings, or staff). Members counts as done once another member has
  joined or the band sends an invite from the Team page. `/onboarding/artist` switches the active org to
  the user's band first (`?org=` from reminder emails picks which one), so
  people also on the crew don't land on a broken wizard. Admins
  can **View as artist** to temporarily activate that org (no membership) and
  see the artist portal; switch back via the sidebar. The payout side panel for
  pending-onboarding lists the missing steps and links to that org's panel.
- When assigning artists, empty events with invoice artist lines get an
  import prompt (plus **Import from invoice** anytime); their price comes from
  the quote.
- Assigned artists with incomplete onboarding get a weekly reminder email
  (same Monday `weeklyJobs` cron as crew / payment-proof follow-ups, ~6-day
  cooldown) until onboarding is done — staff can also resend from the payout
  queue.
- Confirmation loop: admin sends a signature-request email from the payout
  queue; the designated payee e-signs under **Artists → Payments**
  or from the artist home show card (typed legal name + amount checkbox). The
  signature email includes the event’s Immich share album URL when one exists
  (same album as crew/artist media, booking-request/quote feedback, and the
  post-event album reminder). Outbound emails that include that URL (signature
  request + post-event album reminder) and the public feedback portal ensure
  the event album first when Immich is configured (best-effort; Immich failures
  do not block the email or portal). Admin then marks paid with a GrantEd transfer /
  Service Payment number; all artist members are notified that Stanford is
  processing the payout. The Payments subtab shows a pending chip when the
  payee needs to sign or payee setup is incomplete.
- Artist home (`/dashboard`) lists upcoming and recent assigned shows with payout
  status chips (including upcoming/pre-event payments and participation-only
  bookings). Full payment history and payee settings remain under Payments.
- Once signed, admins and artist members can download an agreement PDF
  (`bandPaymentPdfDownload.ts` via `@arbor/invoice-document`) showing the
  Arbor sender and the payee signature.
- A daily cron promotes payments for ended events into the payable queue.
- Insights upcoming horizons include `upcomingArtistPayoutsUsd` (sum of each
  event’s `bandsCostUsd`, which already includes scheduled artist payouts).

## Inventory

- `inventoryTypes` (catalog: model, pricing, capabilities, manuals) →
  `inventoryItems` (physical units with `assetId` and storage location) →
  `inventoryPackages` (bundles with per-mode pricing).
- Packages are composed of unnamed **content units** on
  `inventoryPackageOptionGroups` + `inventoryPackageOptions`, with BOM lines on
  `inventoryPackageItems` (`optionId` + `role` primary/accessory). One option =
  always included; two or more = exclusive pick (catalog display until booking
  selection — GitHub #116). Quotes / pull lists / fulfillment use
  `listFulfillmentPackageBom` (single-option units + legacy flat rows). Card
  estimates and suggested package prices include exclusive units via the
  highest-cost alternative (`estimatePackageRentalValueFromContents`).
- Public equipment pages are opt-in via `publicListing` / `publicProfile` /
  `publicSlug` flags; `/e/[assetId]` is the QR lost-and-found page
  (`publicInventory.equipmentByAssetId` + `lostFoundSettings`).
- Images/files upload to Cloudflare R2 (`inventoryR2.ts`,
  [r2-storage.md](r2-storage.md)).
- Rental fulfillment (dry hire / rental with crew): event pull lists remain the
  planning qty source. Crew run **Process delivery** / **Process return** from
  the event Equipment tab (`eventRentalFulfillment.ts`) with camera or typed
  asset scans (`https://arbor.st/e/{assetId}`, schemeless `arbor.st/e/…`, or bare
  tags like `ALE-0041`). Scanning a packout/container
  always auto-checks the asset and every nested contained item. Scanning is
  never required: before completing, every unchecked unit gets a disposition,
  and "Sent without scanning" (`resolveRemainingOutbound`) settles the whole
  rest in one tap. Outbound dispositions are `replace` (a different unit went;
  scanning its tag is optional, `replaceOutboundUnit`), `no_tag` (sent without
  a scan or tag) and `removed` (not going out). On return, "All came back"
  (`resolveRemainingReturn`) marks every unscanned unit back (`manual` if it has
  a tag, `no_tag` if not); the per-unit choices are `scanned` / `no_tag` /
  `missing` / `damaged` / `manual`, and Damaged can be set on an already
  scanned row. A scan that isn't on the pull list is added as an extra and
  the client warns with Undo. The delivery workspace shows each pending line's
  usual shelf and candidate tags (`getOutboundPickHints`) and groups pending
  lines by shelf. A forgotten item can be added to a completed delivery
  (`addToCompletedOutbound`) until the return completes; only items added this way (`addedAfterCompletion`) can be undone, and only
  while the return hasn't touched them (no return status, no damage report). After a return
  completes with `missing` units, they show a "Missing from <event>" chip
  (`getReturnWorkspace.missingUnits`, `getMissingForItem`); a late scan
  (`lateCheckInReturnAsset`) or Found (`markMissingFound`) clears it, and
  retiring the item as lost (Operations) turns it into "Lost". Client emails go
  to the linked invoice `clientEmail` only
  (`rental_outbound_packed`, `rental_return_processed`); series-linked invoices
  count. Completing without a client email still succeeds but surfaces a warning
  and a resend action once an invoice email exists.
- **Where is it, and is there enough?** Scanning stays optional, so these read
  what's recorded and warn rather than block.
  - A unit is **out on a rental** once a Dry Rental / Rental with Crew delivery
    that scanned it is completed and its return isn't processed
    (`lib/rentalOut.ts`; the delivery that completed last decides). A
    unit follows its own rental rows only (packing a case already creates a row
    for each unit inside it); a unit with no open rental of its own whose case
    is out keeps its shelf, and its panel says "inside CASE-1, which is out on
    <event>". Retired units are never out. One staff-only query lists every unit
    out, with a read budget written in `lib/rentalOut.ts`; past its cap the
    page says some gear that's out may still show as in. The item
    panel says "Out on <event> since <date>" instead of its shelf location, the
    items list has an **Out** filter, and Crewed Events never mark gear out.
  - `inventoryAvailability.check` compares what lines ask for with owned
    **active** units (not retired, not in repair) minus the most other events'
    pull lists hold at once over the dates (any event type except cancelled;
    shows that run back to back share the same units; a
    borrow request is claimed through the Dry Rental event approval books).
    Touching ends don't overlap. The pull list and the borrow-request review
    panel show "8 needed · 6 free on these dates" with the conflicting
    events; nothing is blocked.
  - Arbor staff who open a tag's QR page (`/e/<assetId>`) get an action bar
    (open in inventory, report damage, home location, the rental it's out on).
    Anonymous and artist viewers get the unchanged finder page.
- **Item lifecycle** (`inventoryLifecycle.ts`, `lib/inventoryLifecycle.ts`):
  `inventoryItems.lifecycle` is `active` (absent on the row means active),
  `in_repair` (owned but can't go out) or `retired` (left service, details on
  `retirement`). The old free-text `status` is deprecated; the free-text field
  is now `condition` ("Condition" in the editor). Retirement reasons: `lost`,
  `stolen`, `rma` (may come back), `decommissioned`, `beyond_repair`, `sold`,
  `donated`, `parted_out`, `disposed`, `duplicate` (needs the real item),
  `other` (needs a note). Retiring a case can take its contents with it (they
  stay nested so reinstating the case brings them back) or leave them in
  service. Any retirement can be reinstated. Retiring resolves the unit's open
  damage reports. Outbound rental scans refuse retired and in-repair units
  (and leave them out of a scanned case). Every change
  lands in `inventoryItemHistory`.
- **Bulk moves** (`inventoryBulk.ts`): the items list moves selected units to a
  storage location or into a container, and `inventoryLifecycle.setManyInRepair`
  marks them in repair (Operations/admins). Each call takes at most 100 units;
  retired units are skipped with a reason, and every result carries where each
  unit was so the UI can undo. A unit moved out of a case leaves the case unless
  the case moves in the same batch. **Move mode** (`moveScanned`) files each
  scanned tag in a chosen location with a running, undoable list.
- **Pull list** (`eventPullLists.ts`): lines are added (`addItem`), removed
  (`removeItem`) and re-quantified (`setQuantities`) one at a time, so a stale
  tab can't overwrite the list. "Load from invoice" rebuilds only the
  invoice-sourced lines; hand-added lines stay, and `getScaffoldPreview` gives
  the counts the confirm shows (quantities changed from the invoice reset to it).
- **Retagging** (`inventoryLifecycle.retag`) gives a unit a new `assetId` and
  keeps the old one in `inventoryAssetIdAliases`: scans and `/e/{oldTag}` still
  resolve to the unit, and nobody else can take the old tag.
- **Lists and search**: the items list hides retired units by default (a Status
  chip of "is not Retired"; the header counts units in service) and has a
  Damage chip driven by `openDamageCount`. `searchText` (tags current and old,
  zero-padded `0041` of short numeric tags, serial, type words; see
  `buildItemSearchText`) backs
  the item search index, so ⌘K finds items by any tag, serial or type, with
  retired units listed last.
- Damage reports (`damageReports.ts`): any arbor_internal crew can create
  reports (scope for containers, operability, severity, photo, optional event).
  Each open or in-progress report counts in the item's `openDamageCount`, and a
  `needs_repair` report puts the unit `in_repair`. Operations/admin triage at
  `/dashboard/inventory/damage`: rows default to a Status chip of Open + In
  progress (`damageReports.list` `statuses`, newest 500 per status merged), and
  `?report=<id>` opens the report's side panel, which links back to the item.
  **Retire (beyond repair)** (`damageReports.decommission`) retires the unit as
  `beyond_repair` linked to the report and resolves its open reports.
- **Borrow requests** (`equipmentBorrowRequests.ts`): crew submit an
  `ALBRW-`-numbered request for equipment by type or package + quantity, with a
  purpose and pickup/return window (`/dashboard/inventory/borrow-requests`).
  Crew only for now (Arbor Live org context). Step 2 is a loan agreement: one checkbox per
  term (no support, full borrower liability, damage/loss costs, inspection,
  deadlines, usage) plus a typed-name e-signature. Terms live in
  `@arbor/format` `borrowAgreement.ts`; the server requires every term and the
  current version, and freezes the signed text on the request (bump
  `BORROW_AGREEMENT_VERSION` when wording changes). Crew-vertical admins are emailed and see a nav badge. Approval creates an
  internal (`visibility: internal`) `Dry Rental` event and scaffolds its pull
  list from the request lines, so the normal scan-based checkout/return flow
  handles the actual tags. Rejection/cancellation are terminal; requester is
  emailed on the decision. No invoice or billing profile.
  An approved request then follows the linked rental: **Picked up** once the
  pickup is processed, **Returned** once the return is, **Overdue** when it's
  picked up and still out past the return date (`lib/borrow-loan-stage.ts`);
  without scans it stays **Approved**. Only Arbor staff see "View event".
- **Borrow links** (`borrowRequestLinks.ts`): the Operations team and admins
  create one-time links (**Borrow links** on the borrow requests page) so someone
  without an account can submit a borrow request at `/borrow/<token>`. A link
  takes one submission, expires after 14 days, and can be revoked. The borrower
  gives a name and email (unverified) and signs the same loan agreement; the
  request has no `requesterUserId` and records the link and who created it.
  Once used, the link shows only that request's status, and the decision email
  points back to it. Gear search on the page returns names only, never prices
  or stock. Both paths store requests through `lib/borrowRequests.ts`.

## Media (Immich)

- A self-hosted Immich instance stores event/band photo albums. Convex
  creates albums and upload share links (`immichEnsure.ts`,
  `lib/immichClient.ts`); access is scoped by event/band participation
  (`lib/immichAccess.ts`), and a photo is recorded in an album only when it was
  uploaded there or the person adding it can already see it. Marketing can
  browse/import from a library (`marketingImmich*.ts`). Event album share URLs surface for crew/artist
  media UIs, public booking-request / quote feedback, and artist payout
  signature-request emails (`resolveEventAlbumShareUrl`). The post-event album
  reminder points internal recipients (lead/crew, who have dashboard accounts)
  at the event **Media** tab so uploads go through the portal, and only sends
  the raw Immich share URL to external clients.
- **Who owes media is the show shift only** (`lib/showShift.ts`): the crew
  reminder and the admin **Crew media uploads** board both target crew whose
  shift is linked to the event's `show` section block. Setup/strike-only crew
  are not asked and are not listed. Events with no `show` block ask no crew. Emails that attach the share
  URL, and the public booking-request / quote feedback portal, ensure the event
  album when Immich is configured (`ensureEventAlbumBestEffort` /
  `ensureAlbumShareUrlByToken`). On multi-day bookings the public **After the
  event** tab uses the same Day 1 / Day 2 switcher as the Event tab: each linked
  day has its own album and feedback form, and the tab appears once any linked
  day has ended.
- Media uploaded to an event is also mirrored into the album of each artist on
  the event lineup (`immichActions.mirrorEventAssetToArtistAlbums`), so an
  artist's album is the single home for all of their photos. `immichAssetRecords`
  is per-album (the same asset may have a row for the event and each artist
  album); uploads to a band album are not copied back to events.
- The public booking-request / quote portals let clients add photos in the
  **After the event** tab for ended events (`publicMedia.ts`,
  `PublicPostEventSection`). Clients upload straight to Immich through the album
  share key, but registration flows through `recordMediaUploadByToken`, so those
  uploads mirror to artist albums too. Token access is scoped to the token's
  linked invoice events and rate-limited. The client post-event email's album
  CTA points at the portal (`albumPortalUrl`) so uploads register, falling back
  to the raw Immich link when no portal token exists.

## Marketing site

- `marketingDesigns.ts` — event poster assignments and publishing. Upcoming
  poster work covers public/internal events in the next four weeks that have
  **Design** selected under Teams Interested (booking conversions add Design
  when the client chose the Collaboration production area). Operations
  or Marketing can assign a poster designer from the event editor or design board;
  assignments appear immediately on the board (including internal events). The
  design board is a list (soonest first) filtered by designer (defaults to "Me",
  also Unassigned or a person) and poster status; `?event=<id>` opens an event's
  side panel, which leads with the poster brief (`getPosterBrief`: when, doors
  and show window from the Run of Show, venue and address, host, and the bill
  with set times) above the poster fields. Design statuses:
  `draft` (staff WIP, not on site), `ready` (on the public event page; Instagram
  not yet approved), `published` (website + Instagram).   Clients can upload from
  the booking-request or invoice tracking link once an event exists
  (`publicEventPoster.ts`); that sets `ready` so the image and optional
  public description (`caption` / About) go live on the public page
  immediately while Marketing still publishes to Instagram. Staff manage the
  same fields on the event workspace **Promo** tab.
- `marketingPosts.ts` — case studies and blog posts, Lexical rich text,
  published/featured flags, rendered publicly via `publicMarketing.ts`
  (`/work`). The admin page is a list; a post opens in a wide side panel
  (`?post=<id>` or `?post=new`) where Publish / Unpublish and Feature on
  homepage are header actions that save the whole form. Public crew and artist directories come from
  `publicDirectory.ts` with per-profile opt-in flags.
- `shortLinks.ts` — custom `arbor.st` redirect overrides managed at
  `/dashboard/marketing/links`. The Cloudflare Worker calls a Convex HTTP
  lookup; unknown slugs pass through to `arborlive.stanford.edu/{slug}`.
  Links can expire manually or 30 days after a linked event; click counts
  are tracked on redirect.
