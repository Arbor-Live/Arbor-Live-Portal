---
name: arbor-live-portal-app-context
description: Core implementation context for Arbor Live Portal (Next.js + Convex), including event scheduling, staffing, invoice/quote lifecycle, and UI conventions. Use when making feature changes, bug fixes, or refactors in this repository.
---

# Arbor Live Portal Context

## Purpose
Use this skill to quickly align with how this app is built and avoid regressions in the event/invoice domains.

Human-readable docs live in `docs/` (`getting-started.md`, `architecture.md`, `domain-guide.md`, `environment-variables.md`, `deployment.md`, `r2-storage.md`, `convex-efficiency.md`). Keep `docs/domain-guide.md` in sync when domain behavior described here changes.

## Stack and Structure
- Monorepo with `pnpm` workspaces.
- Frontend: Next.js app in `apps/web`.
- Backend: Convex in `packages/backend/convex`.
- Generated Convex bindings are consumed by web via `@/lib/convex-api`.

## Core Commands
- Install deps (repo root): `pnpm install`
- Convex type/code generation: `pnpm --filter backend codegen`
- Web lint: `pnpm --filter web exec eslint "<path>"`
- Web build check: `pnpm --filter web build`
- Convex backend modes (per-worktree, `scripts/worktree-convex.mjs`): feature
  work uses `pnpm dev:backend:local` (isolated per-worktree backend); the
  shared trunk is `pnpm dev:backend`. `pnpm worktree-convex status` shows the
  mode. See `docs/getting-started.md` “Worktrunk vs. local Convex”.

## Convex Rules for this Repo
- Always keep argument validators on queries/mutations/actions.
- After schema or backend API changes, run `pnpm --filter backend codegen`.
- Keep queries bounded (`take(...)`), avoid unbounded collection patterns.
- Use indexes for query access paths.
- Follow `docs/convex-efficiency.md`: dashboard uses `getSessionShell` + `SessionShellProvider` / `useSessionViewer` (not stacked `getViewer` + org queries); large catalogs use search-on-demand pickers; sidebar badges use `navBadges.getNavBadges`.

## Event Domain (Current Behavior)

### Venues
- Hierarchical `venues` table (optional parent, computed path). Admin-only CRUD at `/dashboard/events/venues`.
- Events/series/requests use `venueId` + denormalized `venueName` (path). Pick via `VenuePicker` (fuzzy search + nicknames; admins can create inline).
- Nested spaces inherit address, maps URL, contact, links, and files from ancestors (own contact/links/files are additive; own address/maps override).

### Host organizations (billing / event hosts)
- Tables: `invoiceGroups`, `invoiceContacts`, `invoicePeople` (email identity), `invoiceGroupAliases`.
- Admin: **Billing hosts** at `/dashboard/financial-hub/organizations` — create, aliases, merge duplicates, contacts. (Portal orgs — Arbor Live, artists — are Users → Organizations; keep the two names distinct.)
- Create refuses exact/alias name collisions; staff host modals offer “Did you mean…?”.
- Booking: `searchHostOrganizationsPublic` + free-text create via `provisionBillingProfileFromRequest` (alias-aware).
- Helpers: `lib/hostOrgIdentity.ts`, `lib/invoicePeople.ts`, `lib/hostOrgs.ts` (`resolveHostLink`).
- Backfills: `@convex-dev/migrations` in `convex/migrations.ts` (`runAll` on deploy). Host-org jobs: `backfillHostOrgNormalizedNames`, `backfillInvoicePeople`.

### Event Basics
- Event types:
  - `Crewed Event`
  - `Rental with Crew`
  - `Dry Rental`
  - `Services Only`
- Teams of interest (event needs):
  - `Design`, `Photography`, `Videography`, `Sound`, `Lighting`, `Promotion`, `Trivia`, `Operations`
- Event timezone is fixed to `America/Los_Angeles` (**entire portal**, not only events). See **Timezone (Pacific)** below.

### Scheduling
- Schedule blocks are stored in `eventScheduleBlocks`.
- Timeline supports:
  - drag/resize
  - snapping (15-minute increments)
  - overlap lane stacking (overlapping blocks render on separate rows)
  - cross-midnight rendering across day rows
  - double-click empty timetable to add a 1-hour block at that time
- New blocks default to the event **Day 1** date (not today) and a 1-hour window.
  Picking start fills end (+1h, or keeps a custom duration); picking end with no
  start fills start (−1h). The block list is ordered by start time.
- `dayIndex` is anchored to the event **start** day. Strike may run past midnight
  after an ~11pm show end without moving `events.endAt` / `spansMultipleDays`.
- Quick Add intent by event type:
  - `Dry Rental`: Delivery + Return slots
  - `Rental with Crew`: Setup + Strike
  - `Services Only`: Run of Show and Equipment tabs hidden
  - `Crewed Event`: Setup + Show + Strike
- If required dates are missing, quick-add controls should be visually disabled/blurred (not error-spammy).

### Crew and Personnel
- Crew shifts are part of schedule planning:
  - `eventCrewShifts` has optional `scheduleBlockId` linking each shift to a schedule block.
  - Personnel are managed per block in Schedule UI.
- Treat legacy unassigned shifts safely (do not crash if no `scheduleBlockId`).
- A section's headcount is its slot count. Staffing UI is the shared
  `components/events/crew-staffing/crew-staffing-board.tsx` (Schedule tab and
  invoice crew section); availability is per section (see `docs/domain-guide.md`).
- Trainee shifts (`crewApplicationId`, no `userId`) are never slots: use
  `lib/crew-shift-kinds.ts` (web) / `convex/lib/crewShiftKinds.ts` (backend) for
  open-slot, staffing, cost, and invoice logic.

### Event Costs (No Generated Expense Reports)
- Event costs are direct fields on `events`:
  - `crewCostUsd`
  - `bandsCostUsd` (artist cost — derived, read-only: payouts plus unpaid
    booking prices; `lib/bookingPriceSync.ts`)
  - `externalRentalsCostUsd` (pass-through expense — not revenue)
- Each act's price lives once on its lineup position (`eventArtistNeeds.price`,
  `lib/bookingPrice.ts`): the quote's artist line bills it and the payout pays
  it. Never add a second editable price for artists.
- Invoice artist and external-rental lines may bill the host for transparency.
  Insights earned revenue and net profit treat them as pass-through
  (`invoicePassThroughUsd` / `arborEarnedRevenueUsd` / `netProfitFromInvoiceUsd`).
  Matching event pass-through costs are not double-counted; overruns still hit
  profit. Arbor margin is effectively equipment / crew / fees.
- In UI, costs are edited as part of event record, not via report creation workflows.

## Invoice and Public Quote Context
- Invoice numbers use `ALINV-` with a 7-character nanoid suffix (e.g. `ALINV-4K8Z2NP`).
- Booking request numbers use `ALREQ-` with the same suffix format.
- Band payment IDs use `ALBPAY-` with the same suffix format.
- Public quote link token workflow exists on invoices (`publicApprovalToken`).
- Quote approval status is unified for table display.
- Default invoice due date is the **first** linked event’s start calendar day + 30
  days (not the last day of a multi-day event or the last series occurrence).
- An event may link multiple invoices. `events.invoiceId` is the primary
  (status, pull list, host, payment reminders). Further links are
  `eventInvoiceLinks` (max 12). Event margin and pipeline booked revenue sum
  them. Extra invoices are per occurrence; a series still shares one primary.
  An event may carry extras with no primary (a separate event on someone
  else's quote). Quotes are created and linked from the event's Billing tab
  ("Create quote", `invoices.createDraftForEvent`), which asks before two
  events become one booking; see `docs/domain-guide.md`.
- Send state: `quoteSentAt` (`convex/lib/quoteSendState.ts`), not the status
  field. One first send for every quote (`markReadyForClientReview`, or
  `markSharedByLink` when staff copy the link). Before approval the client
  pages show the last version sent (`loadClientQuoteCopy`), so saved edits
  stay private until **Send revised quote**. Staff labels: Not sent / Sent /
  Void; "Finalize" is the billing step only.
- Quote back-and-forth lives in `invoiceRevisions` (`sent`, `changes_requested`,
  `approved`, …). Never clear a client change request without recording it:
  answer it via `sendRevisedQuote`, which also sends a staff-initiated
  revision of a pending quote (see `docs/domain-guide.md`).

## Event groups (series + multi-day bookings)
- `eventSeries` rows are **event groups**: `kind: "recurring"` (series) or `"multi_day"` (days sharing one primary invoice). Days
  point at the group via `events.seriesId` + `occurrenceIndex`.
- Any path that adds/removes a day from an invoice must call
  `syncMultiDayGroupForInvoice` (`lib/eventGroups.ts`); membership and day order
  follow the invoice.
- Template applies go through `lib/eventGroupTemplates.ts` with one scope rule
  (`lib/eventGroupDays.ts` `selectDaysInScope`: all · this and later · this one).
  Never hand-roll a scope loop. An apply that rewrites a day's setup (templates,
  "apply this day's setup", pull-list template) uses `selectDaysForSetupApply`,
  where "all" leaves out days that are over.
- Replacing a day's sections keeps its crew: shifts move to the matching new
  section (`matchSections`, `@arbor/format`) and follow its times; one with no
  match stays, unlinked. "Delete empty slots" never deletes a shift with someone on it.
- Crew template slots name their section by number (`blockTemplateIndex`, in
  offset order). Anything that writes `blockTemplates` must move the slots with
  `remapCrewSlots`; anything that reads the numbers repairs them first
  (`repairCrewSlotSections`).
- Invoice "series" logic (`findSeriesByInvoiceId`, billable counts, series pull
  list, the event Billing tab's series costs) is **recurring-only**; multi-day
  days bill as ordinary linked days.
- Group page: `/dashboard/events/series/<id>` with route tabs (Days, Run of
  Show template, Crew template, Positions template, Budget).

## Timezone (Pacific)

**Everything is Pacific Time** (`America/Los_Angeles`). Never rely on the browser/OS timezone.

| Concern | Use |
|---|---|
| Constant | `PORTAL_TIMEZONE` in `packages/format` (`@arbor/format`), re-exported as `@/lib/format` |
| Display | `formatDate`, `formatDateTime`, `formatDateTimeRange` |
| ms → input string | `toPacificDateTimeInput` / `toLocalDateTimeInput` (`@/lib/crew-availability`) |
| input string → ms | `pacificDateTimeInputToMs` / `localDateTimeInputToMs` / `requireLocalDateTimeInputMs` |
| Calendar day key | `pacificDateKey` |
| Date + `HH:mm` | `pacificDateAndTimeToMs` |
| FullCalendar grids | `timeZone={PORTAL_TIMEZONE}` (dashboard events calendar) |

**UI copy:** Do not label times as Pacific/PT/PST in the web app — the portal timezone is assumed. Keep zone names in code, engineer docs, and external emails when needed.

**Avoid:** bare `toLocaleString` / `toLocaleDateString`; `new Date(datetimeLocalString).getTime()` for saves; extracting wall clock from instants with `getHours()` / `getFullYear()`.

`DateTimePicker` stores naive `YYYY-MM-DDTHH:mm` digits; those digits are Pacific wall clock and must cross the ms boundary only via the helpers above.

Cursor rule: `.cursor/rules/portal-timezone.mdc` (always applied).

## Dashboard UI
- The event page is the reference design. For any new or redesigned dashboard
  page (headers, tabs, lists + side panels, save flows, confirms), follow the
  **dashboard-design** skill (`.agents/skills/dashboard-design/SKILL.md`).

## Date/Time UX Conventions
- Avoid native `datetime-local` picker popovers for core event UX.
- Use themed app picker component: `apps/web/src/components/ui/date-time-picker.tsx`.
- When the date is implied (an act's set on the event's day), ask for times only
  (`Input type="time"`) and derive the date; see the dashboard-design skill.
- Enforce 15-minute increments in picker configuration.
- Prevent input layout shift from focus/popup styling.

## Select/Dropdown UI Conventions
- **Searchable lists must use `SearchableSelect`**
  (`apps/web/src/components/inventory/searchable-select.tsx`). Do not use native
  `<select>` for searchable / long option lists (events, venues, users, blocks,
  packages, invoices, etc.).
- Prefer domain wrappers that already wrap `SearchableSelect`:
  - Events: `apps/web/src/components/events/event-select.tsx` (`EventSelect`)
  - Users: `apps/web/src/components/users/user-select.tsx` (`UserSelect`)
  - Venues: `apps/web/src/components/venues/venue-picker.tsx` (`VenuePicker`)
- Schedule-block + start/end windows (crew availability partial responses and
  trainee assign): reuse
  `apps/web/src/components/events/schedule-block-window-fields.tsx`
  (`ScheduleBlockWindowFields`) — it already uses `SearchableSelect` +
  `DateTimePicker`.
- Global form consistency: dropdown/select controls should match text input visual system.
- User avatars: use `@/components/account/user-avatar` (`UserAvatar` / `BoringUserAvatar`).
  Do not import `boring-avatars` directly. Seed is stable — account email, else user id,
  else display name (see module docs in that file).

## Dialogs and confirms
- **Never** use `window.confirm`, `window.alert`, or `window.prompt` in `apps/web`.
- Use `useAppDialog()` from `apps/web/src/components/ui/app-dialog.tsx`
  (`confirm({ title, description?, destructive?, confirmLabel? })` /
  `alert({ description })`).
- Admin cascade deletes: `AdminCascadeDeleteDialog` (preview + confirm), not a
  bare confirm.
- E2E: accept/dismiss via helpers in `apps/web/e2e/helpers/auth.ts` (in-app
  dialog), not Playwright's native `page.on("dialog")` unless a native dialog
  still exists by mistake.

## Awaited status / toasts
- Await mutations (and any follow-up the message claims finished) before
  success/error toasts or save-bar status.
- `onClick={() => void handler()}` is fine only when `handler` itself awaits and
  catches. Never toast success then run more work that can still fail — split
  statuses instead of one false success.

## Recent High-Risk Areas
- Event workspace state hydration can overwrite in-progress edits if not guarded.
  - One-time hydration per loaded event id; later server changes are adopted only
    for fields the user hasn't edited (see `event-workspace-provider.tsx`).
  - Saves send only changed fields (`buildEventUpdatePatch`) — never the whole form.
- Run of show: crew attach to *sections* only (`isSectionBlockType`); moments
  (doors/soundcheck/set/changeover) never take crew. Act soundcheck/set blocks
  are edited only by the Run of Show (`upsertBlocks` `editsActBlocks: true`),
  which writes times back to the lineup fields (`writeBackActTimes`). Anything
  that deletes or clones blocks must skip act blocks (`isActBlock`). The workspace
  merges server act-block changes three-way (`mergeServerActBlocks`) — gate it on
  hydrated *state* (not a ref) and pause it while a save is in flight, or it
  clobbers or duplicates the draft.
- Start/end date coupling:
  - End should auto-fill from Start by default, but stop auto-overwriting after user explicitly edits End.
- Ensure schedule save and personnel save order does not lose `scheduleBlockId` references.

## Files to Inspect First for Event Work
- `apps/web/src/components/events/workspace/` (provider, header, nav, `tabs/*`, create form)
- `apps/web/src/components/events/event-timeline-scheduler.tsx`
- `packages/backend/convex/schema.ts`
- `packages/backend/convex/events.ts`
- `packages/backend/convex/eventSchedule.ts`
- `packages/backend/convex/eventCrew.ts`

## Agent Workflow for Changes
1. Read relevant frontend + Convex files first.
2. Apply minimal schema/API/UI changes needed.
3. Run `pnpm --filter backend codegen` after backend/schema edits.
4. Lint touched web files.
5. Run `pnpm --filter web build` for confidence on cross-file typing.
6. Report changed files, behavior changes, and any known follow-ups.
