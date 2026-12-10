# Presentalia — Talk Companion Platform

A web companion for live talks about AI agents. Attendees join talks by email
invitation; presenters create and manage their own talks; admins manage all
talks and user roles. Users sign in with email magic links, attendees vote
once, and everyone with talk access can see live results. Anonymous results
are the default; voter emails appear only when a presenter or admin explicitly
chooses identifiable results before launching a poll or quiz. Polls show live
results as votes arrive; quizzes have one correct answer and keep the tally and
answer hidden from the room until the presenter closes them. An idea cloud
collects one word or short phrase per attendee and makes repeated ideas larger
on the presenter screen.

A talk can also be made public. Anonymous attendees scan its join QR code,
choose a username that is unique inside that talk, and take part without an
account. Their browser remembers them as that guest; the presenter can stop new
joins at any time without removing anyone already in the room, and can remove an
individual guest from the access page. Removing a guest deletes their votes and
answers.

## Requirements

- Node.js 24 (or newer supported by the installed Next.js release) and npm.
- Docker Desktop/Engine running (the local Supabase stack runs in containers).
- `curl` and `git` for the nvm installer.
- A Vercel project for deployment.

## Hosted Supabase setup (deployment)

1. Create a Supabase project, enable the Email provider/magic links under
   **Authentication → Providers**, and disable public sign-ups. Accounts are
   provisioned by an admin, when added to a talk roster, or for the one-time
   bootstrap email; public Auth sign-up must not be a second way around that
   allowlist. With no custom SMTP, Supabase's hosted built-in sender only sends
   to authorized project-team addresses and is currently limited to two emails
   per hour; it is for testing, not invitations to external attendees.
2. The database schema is applied automatically by the deploy workflow, which
   pushes pending migrations from
   [`supabase/migrations/`](supabase/migrations/) before each deploy. The
   initial migration creates the role and talk-owner fields, user-ID talk
   memberships, email-verification sync, last-admin safeguards, vote-count and
   user-sync triggers, and private slide bucket (PDF only, 20 MB max).
   App-table access is restricted to the server's database connection; do not
   grant direct Supabase API access to these tables. Keep the slide bucket
   private.
3. Under **Authentication → URL Configuration**, set the Site URL and add
   these redirect URLs (replace the production origin with the deployed app):
   - `http://localhost:3000/auth/confirm`
   - `https://YOUR-VERCEL-DOMAIN/auth/confirm`
4. Under **Authentication → Email Templates**, set the **Invite user** link to
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite`
   (this lets the server verify the invite token and establish the session)
   and replace the **Magic link** template with the copy from
   `supabase/templates/magic-link.html` so returning users get a branded
   sign-in email. Also set **Email OTP Expiration** to 24 hours: invites and
   sign-in links share this expiry, and the local config uses 24 hours so
   invitees can read their email before the link expires.
5. Under **Project Settings → API**, copy the project URL, anon/public key,
   and service-role key. Under **Project Settings → Database → Connection
   string**, copy the **Transaction pooler** URL for the app's `POSTGRES_URL`
   and the **Session pooler** URL for the `SUPABASE_DB_URL` deployment secret.
   The database password is URL-encoded if it contains reserved characters.

Only provisioned app users and the one-time bootstrap email can request a
sign-in link; an attendee does not need talk membership to sign in. Adding an
attendee to a talk provisions an account if necessary, and admins can also add
attendees without assigning a talk. Provisioning sends an invite; unverified
users can request the invite again, while verified users receive a sign-in link.
Invites and sign-in links share the Email OTP Expiration setting (24 hours in
the local config); the invite email points recipients to the login page for a
fresh link if theirs has expired.
Unprovisioned addresses get the same generic confirmation message but no email
or account. New accounts remain unverified until the person completes the
invite, and `app_users` mirrors Auth's verification timestamp.
Syntactically valid requests have a two-second minimum response time to reduce
account probing. Regular OTP requests do not create accounts; unverified
provisioned users receive an Auth invite link. The first verified sign-in for
`ADMIN_EMAIL` bootstraps the first database-backed admin and assigns legacy
talks to that user; after that, `ADMIN_EMAIL` is no longer an authorization
source. `app_users` is synchronized from `auth.users`, stores each user's app
role, and mirrors their email-verification timestamp.

## Local development

```bash
./scripts/install-local-deps.sh
./scripts/run-local.sh
```

The installer adds nvm (if needed), Node.js 24, project npm dependencies, and
the Supabase CLI. Docker must be installed and running. `run-local.sh` starts
the local Supabase stack, applies the SQL, writes the local Supabase
credentials to `.env.local`, and starts Next.js. It preserves an existing
`ADMIN_EMAIL`; otherwise the local bootstrap email is `admin@example.com`. Set
`ADMIN_EMAIL` before running the script to choose the first admin. That account
becomes a database admin after its first verified magic-link sign-in.

Open [http://localhost:3000](http://localhost:3000). Magic-link emails are
captured by the local mail inbox at [http://127.0.0.1:54324](http://127.0.0.1:54324).
The first admin signs in with `ADMIN_EMAIL`, creates talks, adds attendees or
presenters from **Manage users**, filters and removes accounts there, and
assigns attendees to talks through each talk's roster. Attendees can exist and
sign in before being assigned to a talk.
Presenters sign in with their email and manage talks they create. Supabase
Studio is at
[http://127.0.0.1:54323](http://127.0.0.1:54323).

The local stack keeps its database in Docker volumes between runs. Stop it
with `npx supabase stop`; to reset local data and reapply migrations, run
`npx supabase db reset` (this deletes local Supabase data). To pass Next.js
options, use `npm run local -- --port 3001`. Schema changes are append-only
migrations in `supabase/migrations/`: create each one with
`npx supabase migration new <name>` and apply pending ones locally with
`npx supabase migration up`; never edit a migration that has already been
applied.

For a hosted Supabase project, configure these environment variables in
`.env.local` for local app testing or in Vercel for deployment:

| Variable                        | Value                                                        | Exposure                                     |
| ------------------------------- | ------------------------------------------------------------ | -------------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Supabase project URL                                         | Browser and server                           |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/public key                                     | Browser and server                           |
| `POSTGRES_URL`                  | Supabase transaction-pooler URL, including `sslmode=require` | **Server only**                              |
| `POSTGRES_URL_NON_POOLING`      | Non-pooled URL; Vercel's Supabase integration provides it    | **Server only**                              |
| `SUPABASE_DB_URL`               | Explicit session-capable URL used when non-pooling is absent | **Server only**                              |
| `SUPABASE_SERVICE_ROLE_KEY`     | Supabase service-role key                                    | **Server only; never expose to the browser** |
| `ADMIN_EMAIL`                   | One-time email for bootstrapping the first database admin    | **Server only**                              |
| `NEXT_PUBLIC_SITE_URL`          | Optional app origin                                          | Browser and server                           |

## Deploy to Vercel

Deployments are manual and production-only. Pushing to `main` deploys nothing:
`vercel.json` disables Vercel's automatic Git deployments, and there are no
preview deployments. Deployments run from the **Deploy to Production** workflow
(`.github/workflows/deploy.yml`): it lints, tests, applies pending database
migrations, then deploys the latest `main` as a source deployment that Vercel
builds itself. Start one from the repository's **Actions** tab with **Run
workflow**; it prints the deployment URL when it finishes.

One-time setup:

1. Import the repository into Vercel (**Add New → Project**) and select the
   default Next.js settings. The deployment Vercel creates while importing can
   be ignored or deleted; later deploys come only from the workflow.
2. In the Vercel project, set **Node.js Version** to 24 under Settings →
   General, then add the environment variables above for **Production**
   (`NEXT_PUBLIC_SITE_URL` is the production origin once the domain is known).
   Vercel builds each deployment with direct access to its environment
   variables, so Secret-type values work as-is. For live events, the listener
   uses `POSTGRES_URL_NON_POOLING` when the Supabase integration provides it;
   otherwise set `SUPABASE_DB_URL` to the session-pooler URL.
3. Run `npx vercel login` and `npx vercel link` locally, read `orgId` and
   `projectId` from `.vercel/project.json`, and create a token under Account
   Settings → Tokens.
4. Add these repository secrets (GitHub → Settings → Secrets and variables →
   Actions): `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, and
   `SUPABASE_DB_URL` — the hosted project's **session pooler** connection
   string (port 5432; percent-encode the password), used to apply migrations.
5. Press **Run workflow** (Actions → Deploy to Production).
6. Add `https://YOUR-VERCEL-DOMAIN/auth/confirm` to Supabase's Auth redirect
   allow-list (with Site URL set to the production origin), set
   `NEXT_PUBLIC_SITE_URL`, deploy again, and complete a verified magic-link
   sign-in with the `ADMIN_EMAIL` account to bootstrap its database role and
   assign legacy talks.

Slide PDFs upload directly from a talk owner/admin's browser to the private
Supabase bucket using a server-issued, time-limited upload token; they do not
pass through a Vercel function. The bucket enforces the 20 MB and PDF MIME
limits. Downloads use a server-issued signed URL after talk-access
authorization.

Keep `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `SUPABASE_DB_URL`, and
`SUPABASE_SERVICE_ROLE_KEY` server-only. Never prefix them with
`NEXT_PUBLIC_` or expose them in client components.

## Architecture map

- `src/app/` — Next.js App Router pages and route handlers.
- `src/actions/` — server actions for login links, account provisioning, user
  roles, talks, rosters, slides, polls, quizzes, and voting. Privileged actions
  check the database-backed role and talk ownership before using the owner
  connection. `src/actions/activities.ts` owns the shared launch/close
  lifecycle for every activity type.
- `src/db/schema.ts` — Drizzle schema and inferred row types; talk roster
  membership references app-user IDs, with email verification mirrored from
  Auth.
- `src/db/index.ts` — server-only Drizzle connection using `POSTGRES_URL`.
- `src/lib/auth/` — identity and global authorization: session loading
  (`auth.ts`), proxy-verified session headers, roles, the bootstrap admin email,
  the login allowlist, account provisioning, admin/presenter guards, and the
  admin user list filter and cached admin user list (`admin-users.ts`).
- `src/lib/talks/` — a talk and the people around it: `membership.ts` is the
  shared server-side talk authorization for admins, presenters, rostered
  attendees, and talk-scoped anonymous guests; `nav.ts` maps pathnames to talk
  tabs; `roster.ts`/`talk-roster.ts` and `guest-session.ts`/`talk-guests*.ts`
  back rostered and anonymous access; `qr.ts` renders the join-screen code.
- `src/lib/activities/` — the shared `activities.ts` lifecycle (`ready`
  (editable) → `active` (live) → `closed`) and choice-result helpers, plus one
  typed module per activity: poll and quiz validation/result payloads with
  their privacy rules, free-text validation, answer storage, and AI ranking,
  and the idea cloud's phrase normalization, frequency grouping, and
  presenter-only live visibility.
  `results-access.ts` resolves a session user, guest, or already loaded talk
  access into the shared results shape. `activity-workspace.ts` is the page
  read model: it loads an activity only for its authorized talk and returns the
  poll/quiz/text/cloud editor and vote-page data, including whether the current
  attendee already voted.
- `src/lib/deck/` — the projected deck: `deck-plan.ts` holds where activities
  sit in a talk's deck and the whole-plan save behind the Slides tab's deck plan
  editor; `plan-order.ts` orders the activities placed in one gap, left to
  right, as the deck runs them; `deck-activity.ts` builds the projected
  activity payload, served for a ready activity as well as a live one;
  `slide-state.ts` advances the deck, and
  `slides.ts`/`slides-upload.ts`/`slide-access.ts`/`pdf.ts` cover PDF upload
  validation, signed uploads, slide authorization, and browser PDF loading.
- `src/lib/platform/` — runtime plumbing with no product model: Postgres error
  mapping, server-only logging, the site origin, the visibility-aware refresh
  timer, and the Supabase browser/server/service clients. `live-event-bus.ts`
  owns the per-instance Postgres `LISTEN` bus and best-effort publisher;
  `live-event-stream.ts` and `live-events.ts` provide the Hobby-safe
  SSE stream and its visibility-aware browser controller.
- `src/components/LiveResults.tsx`, `src/components/QuizLiveResults.tsx`,
  `src/components/TextLiveResults.tsx`, and
  `src/components/CloudLiveResults.tsx` — shared
  attendee/presenter/admin/projector results displays. `useLiveResults`
  subscribes to the activity's SSE stream and fetches the existing authorized
  results JSON on change, with a five-second fallback while reconnecting.
- Live overview updates use `GET /api/talks/[talkId]/events`; live result
  changes use `GET /api/activities/[activityId]/events`. While visible, the
  page holds an SSE connection; activity actions invalidate caches and publish
  a `pg_notify` signal after the change commits. A per-instance Postgres
  listener fans the signal out as a generic `changed` event, and the browser
  refreshes through the normal authorized page or results endpoint. No activity
  content is sent over the stream. The server closes each stream at 270
  seconds, before Vercel Hobby's 300-second Function limit; the client
  reconnects and uses a fallback refresh while the stream is unavailable.
  Result-change signals are scoped to their activity, so a vote does not make
  every overview viewer refresh.
- `supabase/migrations/` — Postgres schema, private storage bucket, and trigger
  setup.

Pages and components never import `@/db`; the ESLint config rejects it. All
database access goes through `src/lib` loaders, which own the talk/activity
authorization check, cache tags, and payload shape. Server actions validate
their input and then use the same domain modules.

To add a future activity module, reuse talk membership and the shared
`activities` lifecycle, add an explicit new `type` and sibling typed tables for
that module's input/result data, then add its own actions and routes. Polls and
quizzes are intentionally implemented as typed modules; there is no generic
activity builder or configurable form engine.

## Localization

The app ships in English and Spanish. No i18n runtime dependency is used; the
two dictionaries are plain TypeScript modules and dates go through the built-in
`Intl` API.

- `src/lib/i18n/config.ts` — supported locales, the `presentalia_locale`
  cookie, cookie precedence, and the `Accept-Language` negotiator.
- `src/lib/i18n/dictionaries/en.ts` — source of truth. Its keys define
  `MessageKey`, so a missing Spanish key fails type-check. `es.ts` is typed as
  `Record<MessageKey, string>`.
- `src/lib/i18n/translate.ts` — `createTranslator(locale)`, `{name}`
  interpolation, and `formatDate`.
- `src/lib/i18n/server.ts` — `getLocale()` reads the cookie first and falls
  back to `Accept-Language`. Call it inside the Suspense content that already
  reads request data; the root layout stays static so every route keeps its
  partial static shell.
- `src/components/I18nProvider.tsx` and `LocaleSwitcher.tsx` — the client
  context and the ES/EN toggle in the app bar, login, and join pages.
- `src/actions/locale.ts` — persists the switch in a cookie; the client then
  refreshes the route.

The root layout sends `lang="en"` in the static shell and a small pre-paint
script reads the same cookie (or `navigator.languages`) to set the real
`html lang` before the first paint. `/login` renders per request because its
card has no existing request-time boundary.

To add a string, add the key to `en.ts` and `es.ts`. To add a language, extend
`LOCALES`, add a dictionary module, and teach the root inline script the new
primary subtag. User-authored content (talk titles, questions, options,
answers, usernames, emails, PDFs) is never translated. AI ranking output
follows the language selected when the ranking runs. Supabase email templates,
native browser validation messages, and the root metadata description remain
outside the app dictionaries.

## Checks and formatting

```bash
npm test            # Vitest unit and PGlite database tests
npm run build       # Next.js production build and TypeScript checks
npm run lint        # ESLint
npm run format      # Format application, tests, migrations, and root config
npm run format:check # Verify formatting without changing files
```

The PGlite suite applies the migration files against a local Postgres-WASM
database with minimal Supabase `auth` and `storage` stand-ins. It checks
database constraints, role defaults and bootstrap, last-admin safeguards,
poll and quiz vote-count triggers, user-sync triggers, and private bucket
configuration. Pure tests cover role/session loading, login allowlisting,
roster parsing, poll and quiz rules, free-text and idea-cloud validation,
frequency grouping, result privacy/visibility, upload validation, and Postgres
error mapping.

There is no hosted Supabase project in the automated test environment. Before
launch, verify magic-link delivery/redirects, the signed PDF upload and
authorized download, and Vercel environment configuration against the actual
project.
