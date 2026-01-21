# Architecture Configuration

## Current Setup
This repository is a **Vercel serverless API + static HTML microsite**.

- Static pages are served from `public/` via Vercel rewrites.
- Backend logic lives in `api/*.js` (Vercel Serverless Functions).
- Data persistence is via **Supabase Postgres**.
- There are two parallel “tracks” of data/endpoints:
  1) **Lead magnet / legacy operational** tables (e.g., `leads`, `h2s_users`, `h2s_sms_log`, `h2s_email_templates`, etc.).
  2) **CRM foundation** prefixed `crm_*` (contacts, campaigns, templates, outbox, events, audit log, AI recs).

## File Locations
- Static pages: `public/index.html`, `public/guide.html`, `public/resource-ops.html`
- Vercel config: `vercel.json`
- API routes: `api/*.js`
- Shared libs: `api/_lib/*.js`
- CRM schema: `db/schema.crm.sql`
- Lead schema notes: repo root `README.md`

## Code Patterns
- API routes are generally single-file handlers exporting `default async function handler(req, res)`.
- CORS:
  - CRM routes commonly call `applyCors(req, res, { methods: ... })` from `api/_lib/cors.js`.
  - Some older endpoints set CORS headers inline.
- Supabase client:
  - Newer endpoints use `getSupabaseServiceClient()` from `api/_lib/supabase.js`.
  - Some older endpoints instantiate Supabase client directly.

## Integration Points
- Journey Builder publishes to CRM:
  - `public/resource-ops.html` → `POST /api/publish-journey` (creates/updates `crm_campaigns` + steps + templates).
- CRM lifecycle automation:
  - `POST /api/events` ingests events, enrolls matching campaigns, schedules outbox messages.
  - `POST /api/cron-dispatch` sends queued email messages (SendGrid), records message events.
  - `POST /api/message-events` ingests provider delivery/open/click events and emits behavioral events.

## Dependencies
- Runtime: Node 18+ (see `package.json` engines).
- Hosting: Vercel (`vercel dev`, `vercel --prod`).
- SDKs: `@supabase/supabase-js`, `@sendgrid/mail`, `twilio`, `openai`.

## Credentials/Config Needed (formats only)
- Supabase:
  - `SUPABASE_URL=<https://...>`
  - `SUPABASE_SERVICE_ROLE_KEY=<secret>` (preferred)
- CRM internal auth:
  - `INTERNAL_API_KEY=<long-random-string>`
- Resource Ops UI auth:
  - `RESOURCE_OPS_TOKEN=<long-random-string>`
- Email:
  - `SENDGRID_API_KEY=<secret>`
  - `SENDGRID_FROM_EMAIL=<email>` (optional)
  - `SENDGRID_ENABLED=true|false` (optional)
- SMS (lead intake / notifications):
  - `USE_TWILIO=true|false`
  - `TWILIO_ACCOUNT_SID=<sid>`
  - `TWILIO_AUTH_TOKEN=<secret>`
  - `TWILIO_PHONE_NUMBER=<+E164>` (or `TWILIO_FROM_NUMBER`)
  - `TWILIO_MESSAGING_SERVICE_SID=<sid>` (optional)
- AI:
  - `OPENAI_API_KEY=<secret>`
  - `OPENAI_MODEL=<model>` (optional)
  - `AI_PII_MODE=redact|allow` (optional)
