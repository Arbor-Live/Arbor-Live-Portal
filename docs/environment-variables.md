# Environment Variables

Single reference for every variable the code reads via `process.env`.

Where variables live:

- **Local files** — shared `.env` files are symlinked from `.git/arbor-env/` by
  `pnpm setup:worktree-env` (see the root [README](../README.md)).
  `packages/backend/.env.local` is deployment-specific and owned by
  `scripts/worktree-convex.mjs`: symlinked to the shared **worktrunk** by
  default, or a real per-worktree file in isolated **local** mode
  (see [getting-started.md](getting-started.md#worktrunk-vs-local-convex)).
- **Convex dashboard** — per-deployment env vars; this is where backend
  runtime values must be set for dev *and* prod deployments (a local `.env`
  only affects the CLI, not deployed functions).
- **Vercel** — build-time values for the web app.

## Backend (read by Convex functions)

| Variable | Required | Purpose / read by |
|---|---|---|
| `BETTER_AUTH_SECRET` | yes | Better Auth signing secret (`convex/betterAuth/`) |
| `SITE_URL` | yes | Canonical app origin; trusted-origin checks (`lib/trustedOrigins.ts`) and links in emails |
| `ARBOR_ENV` | prod only | Set to `production` **only** on the prod Convex deployment; gates production behavior (`lib/trustedOrigins.ts`) |
| `RESEND_API_KEY` | yes | Outbound email via Resend (`email/send.ts`) — see [resend-email.md](resend-email.md) |
| `AI_GATEWAY_API_KEY` | no | Vercel AI Gateway key for the approval email summary (`bookingSummary.ts`); without it the summary is skipped with a log line — see [resend-email.md](resend-email.md) |
| `AI_MODEL` | no | Gateway model for the approval email summary; default `meta/muse-spark-open`, which the gateway's free tier allows. A model outside the free tier is refused (HTTP 403) until the account has paid AI Gateway credits (`bookingSummary.ts`, `lib/bookingSummary.ts`) |
| `AI_PROVIDERS` | no | Comma-separated gateway providers the summary call is pinned to (`providerOptions.gateway.only`). Unset or empty means the default `baseten,fireworks,modal,togetherai`; all four list zero-data-retention agreements with the gateway, which enforces that per request only on a paid account. Every call also sets `disallowPromptTraining`. The default pin only fits the default model: set this together with `AI_MODEL` to that model's providers that list zero data retention (for `deepseek/deepseek-v4.1-flash`, which needs paid credits, `baseten`). Only the explicit value `none` sends no filter; every such call logs a warning, so check where that model runs before using real client email |
| `SHOW_FILE_AI_MODEL` | no | Gateway model for the Show File Studio assistant (`showFileAssistant.ts`); unset uses `AI_MODEL` and its provider pin. A model that follows a strict JSON schema well gives the best edits |
| `SHOW_FILE_AI_PROVIDERS` | no | Comma-separated gateway providers for `SHOW_FILE_AI_MODEL`; unset sends no provider filter for the override. Ignored when `SHOW_FILE_AI_MODEL` is unset |
| `EMAIL_FROM` | yes | Default From address (`email/constants.ts`) |
| `EMAIL_TEST_MODE` | no | `"true"` only sends to Resend test addresses (`delivered@resend.dev`, …): the component refuses others, and attachment sends fail loudly before calling Resend (`email/resendClient.ts`, `email/send.ts`) |
| `RESEND_WEBHOOK_SECRET` | yes (inbound) | `whsec_…` signing secret of the Resend `email.received` webhook; without it `/email-webhook` answers 500 — see [resend-email.md](resend-email.md#inbound-email) |
| `BOOKINGS_EMAIL_FROM` | no | Address client booking emails send from; defaults to `bookings@arbor.st`. The display name (`<Manager> at Arbor Live`) is added per booking (`email/constants.ts`) |
| `INBOUND_EMAIL_DOMAIN` | no | Domain of the per-booking addresses; defaults to `arbor.st` |
| `ORGANIZER_EMAIL` | no | Organizer contact in emails; defaults to `EMAIL_FROM`'s address (`email/constants.ts`) |
| `PAYMENTS_EMAIL_FROM` | no | From address for band-payment emails; has a default (`email/constants.ts`) |
| `BAND_PAYMENTS_CC_EMAIL` | no | CC address on band-payment emails; has a default (`email/constants.ts`) |
| `BOOKING_CC_EMAIL` | no | Shared inbox copied on every client booking email; defaults to `arborlive@stanford.edu`. Set it empty to copy only the quote's manager (`email/constants.ts`) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | yes (push) | Web Push signing keys (`pushSubscriptions.ts`, `pushDelivery.ts`). Generate once per deployment with `npx web-push generate-vapid-keys`; rotating them invalidates every device's subscription. Without them the push card says push isn't set up and nothing is sent |
| `VAPID_SUBJECT` | no | Contact for push services, `mailto:` or `https:`; defaults to `mailto:arborlive@stanford.edu` |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT`, `R2_BUCKET` | yes (uploads) | Cloudflare R2 via `@convex-dev/r2` (`inventoryR2.ts`) — see [r2-storage.md](r2-storage.md) |
| `R2_PUBLIC_BASE_URL` | yes (uploads) | Public read domain for stored assets, no trailing slash (`inventoryR2.ts`) |
| `IMMICH_URL`, `IMMICH_API_KEY` | yes (media) | Self-hosted Immich API (`lib/immichClient.ts`) — see [immich.md](immich.md) |
| `POSTPEER_ACCESS_KEY` or `POSTPEER_SECRET` | yes (IG publish) | PostPeer API key (`marketingInstagramActions.ts`) — header `x-access-key` |
| `POSTPEER_INSTAGRAM_ACCOUNT_ID` | yes (IG publish) | PostPeer Instagram account id for `platforms[].accountId` |
| `REVALIDATE_SECRET` | yes (public site) | Bearer token for Next.js `/api/revalidate` (`lib/siteRevalidation.ts`) |
| `SHORT_LINK_WORKER_SECRET` | yes (arbor.st) | Bearer token for Worker → Convex `/short-link` lookup (`http/shortLinkRedirect.ts`) |
| `SHORT_LINK_FALLBACK_BASE_URL` | no | Pass-through base when a slug is missing; default `https://arborlive.stanford.edu` |
| `CONVEX_CLOUD_URL`, `CONVEX_SITE_URL` | auto | Provided by Convex; also read as fallbacks by the web build script |

## Web (read by Next.js)

| Variable | Required | Purpose / read by |
|---|---|---|
| `NEXT_PUBLIC_CONVEX_URL` | yes | Convex client URL (`lib/convex-env.ts`); in prod it is materialized at build time from `CONVEX_URL` (see [deployment.md](deployment.md)) |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | yes | Convex HTTP-actions origin (auth routes) |
| `NEXT_PUBLIC_SITE_URL` | no | Public origin used for absolute links; defaults to localhost in dev |
| `NEXT_PUBLIC_SHORT_LINK_BASE_URL` | no | Dashboard copy-link base; default `https://arbor.st` |
| `NEXT_PUBLIC_IMMICH_URL` | no | Allows Immich-hosted images through `next/image` (`next.config.ts`) |
| `NEXT_PUBLIC_SENTRY_DSN` | no (errors) | Public Sentry DSN for browser init (`instrumentation-client.ts`) |
| `SENTRY_DSN` | no (errors) | Server/edge Sentry DSN (`sentry.server.config.ts`, `sentry.edge.config.ts`); falls back to `NEXT_PUBLIC_SENTRY_DSN` |
| `SENTRY_AUTH_TOKEN` | build | Source map upload token (gitignored `apps/web/.env.sentry-build-plugin` locally; set in Vercel/CI for prod builds) |
| `SENTRY_ORG` | build | Optional override; defaults to `arbor-live-5h` in `next.config.ts` |
| `SENTRY_PROJECT` | build | Optional override; defaults to `arbor-live-portal` in `next.config.ts` |
| `CONVEX_URL` | build | Exported by `convex deploy --cmd`; consumed by `scripts/materialize-convex-public-env.mjs` and `next.config.ts` |

## Vercel project

| Variable | Purpose |
|---|---|
| `CONVEX_DEPLOY_KEY` | Production and Preview need **different** keys (same var name, different Vercel env scopes). Prod key: `deployment:deploy` + `runInternalMutations`. Preview key: from project settings. See [deployment.md](deployment.md) |
| `NEXT_PUBLIC_SENTRY_DSN` / `SENTRY_DSN` | Same DSN as local; required for production error reporting |
| `SENTRY_AUTH_TOKEN` | Required for readable production stack traces (source map upload on `next build`) |

## Keeping this file honest

When adding a new `process.env.*` read, add the variable here and to the
relevant `.env.example` (`apps/web/.env.example` or
`packages/backend/.env.example`). To find drift:

```bash
rg -o "process\.env\.[A-Z_0-9]+" apps/web packages -g '!node_modules' -g '!_generated' --no-filename | sort -u
```
