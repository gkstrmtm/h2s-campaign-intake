# h2s-campaign-intake

Minimal Vercel API for campaign lead intake (email/SMS + Supabase write + optional GHL push).

Production CRM UI: `https://h2s-campaign-intake.vercel.app/crm`

## Campaign microsite (Lead Magnet)
This repo now also serves a lightweight, fast landing experience hosted directly on Vercel.

### Pages
- `GET /` - lead magnet landing + opt-in capture
- `GET /guide` - instant on-page “value” content (requires a resume token)
- `GET /resume?token=...` - restores state into `localStorage` and redirects to `/guide` (or a custom `redirect_url` stored in `funnel_state_json`)

### Lead intake API
- `POST /api/leads` - create/update lead (validation, honeypot, basic rate limit, idempotency, Supabase persistence, optional SMS+email)
- `GET /api/leads?token=...` - server reconciliation for an existing resume token

## Endpoints
- `POST /api/quote` - capture lead/quote request and notify management
- `POST /api/sms-consent` - store SMS marketing consent
- `POST /api/send-email` - send templated email via SendGrid (logs to DB)
- `POST /api/send-sms` - send SMS via Twilio (logs to DB)
- `POST /api/notify-management` - internal alerts (SMS + email)

## CRM + Marketing Automation (foundation)
This repo now includes backend scaffolding for a CRM/contact profile + event ingestion + campaign enrollment + message outbox.

### CRM UI
- `GET /crm` - internal CRM (Journeys builder + Contacts/Threads)

### Journey Builder publish (Resource Ops UI)
The Journey Builder UI in `public/resource-ops.html` can publish a journey into the CRM backend as a campaign + templates:

- `POST /api/publish-journey` - creates/updates a `crm_campaigns` record keyed by `experience.id::journey.id`, and writes `crm_campaign_steps` + `crm_template_*`.

This endpoint is protected by `RESOURCE_OPS_TOKEN` (send as `Authorization: Bearer ...`).

### New APIs (internal / server-to-server)
Most CRM endpoints accept either `INTERNAL_API_KEY` or `RESOURCE_OPS_TOKEN` (dev helper). Provide as `Authorization: Bearer ...`.

- `POST /api/contacts` - upsert a unified contact profile (by email/phone)
- `GET /api/contacts?contact_id=...` - fetch contact + tags/categories + recent message history
- `PATCH /api/contacts` - update lifecycle + opt-outs (basic)
- `POST /api/events` - ingest an event (lead_created, form_submission, purchase_completed, etc.) and enroll matching active campaigns
- `POST /api/cron-dispatch` - dispatch due outbox messages (intended for Vercel Cron)
- `POST /api/ai-recommendations` - generate explainable AI recommendations for a contact
- `GET /api/templates` - list templates (template sets)
- `POST /api/templates` - create template set or create a new immutable version
- `PATCH /api/templates` - update template set metadata or version content
- `GET /api/campaigns` - list campaigns or fetch campaign + steps
- `POST /api/campaigns` - create campaign / add step / duplicate campaign
- `PATCH /api/campaigns` - update campaign or step
- `POST /api/message-events` - provider-agnostic message event ingestion (sent/delivered/opened/clicked/failed)
- `GET /api/reporting` - basic metrics by campaign/channel/status (date range)

## Environment
Copy `.env.example` to `.env.local` (or pull from Vercel) and fill in values.

If you want a no-dashboard workflow, you can also pull env vars from Vercel via CLI:
- `npm run env:pull`

Validate that your env vars are wired up (does not print secrets):
- `npm run env:check`

Note: avoid committing Supabase service role keys to GitHub. If a service key is ever exposed, rotate it in Supabase.

### Required env vars (Lead Intake)
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SERVICE_KEY`)

### SMS (Twilio)
- `USE_TWILIO=true`
- `TWILIO_ACCOUNT_SID`
- `TWILIO_AUTH_TOKEN`
- `TWILIO_PHONE_NUMBER` (or `TWILIO_FROM_NUMBER`) OR `TWILIO_MESSAGING_SERVICE_SID`

#### Inbound SMS webhook (required for inbound threads)
To receive and display inbound SMS in the CRM thread view, Twilio must be configured to send incoming messages to:

- `POST https://h2s-campaign-intake.vercel.app/api/twilio-webhook`

If Twilio is not configured, it will auto-reply with:
“Thanks for the message. Configure your number's SMS URL…”

Configure in Twilio Console (one of these, depending on how the number is set up):
- Phone number: **Active Numbers → (your number) → Messaging → A message comes in**
- Messaging Service: **Messaging → Services → (service) → Integration → Incoming Messages**

Set the handler to **Webhook**, method **POST**, URL as above.

Note: CRM SMS dispatch is controlled by `SMS_ENABLED=true` and requires Twilio (`USE_TWILIO=true` + credentials). If disabled, SMS outbox items will be marked `skipped`.

### AI (OpenAI)
- `OPENAI_API_KEY`
- `OPENAI_MODEL` (optional; default `gpt-4o-mini`)
- `AI_PII_MODE` (optional; `redact` default, set `allow` only if permitted)

### SMS dispatch toggle (optional)
- `SMS_ENABLED` (default false; set `true` only once SMS provider is implemented)

### Email (SendGrid)
- `SENDGRID_API_KEY`
- `SENDGRID_FROM_EMAIL` (optional; default `noreply@home2smart.com`)
- `SENDGRID_ENABLED` (optional; set `false` to disable)

To get `SENDGRID_API_KEY`: in SendGrid go to **Settings → API Keys**, create a key with **Mail Send** permission, then set it in `.env.local` (local) and/or Vercel Environment Variables (prod).

### Internal auth (required for CRM endpoints)
- `INTERNAL_API_KEY` (long random string)

### Resource Ops UI auth (required for /api/publish-journey)
- `RESOURCE_OPS_TOKEN` (long random string; set this into the browser's `localStorage.auth_token` for the Journey Builder UI)

### Dispatch tuning (optional)
- `DISPATCH_MAX_ATTEMPTS` (default `5`)

### Base URL (optional)
Used for generating resume links when `Host` headers aren’t available.
- `PUBLIC_BASE_URL`

## Supabase schema (required)
Create a `leads` table with (at minimum) these columns. A unique constraint on `idempotency_key` is required for reliable dedupe.

```sql
create table if not exists public.leads (
	lead_id uuid primary key,
	created_at timestamptz not null default now(),
	last_seen_at timestamptz,
	status text,

	first_name text not null,
	phone text not null,
	email text not null,
	zip text,
	intent text,

	utm_source text,
	utm_medium text,
	utm_campaign text,
	utm_content text,
	utm_term text,
	landing_path text,
	referrer text,

	funnel_state_json text,
	resume_token text not null,

	idempotency_key text not null,

	consent_version text,
	sms_marketing_opt_in boolean default false,
	email_marketing_opt_in boolean default false,
	marketing_opt_in_at timestamptz,
	marketing_opt_in_source text
);

create unique index if not exists leads_idempotency_key_uq on public.leads (idempotency_key);
create unique index if not exists leads_resume_token_uq on public.leads (resume_token);
```

## Supabase schema (CRM + campaigns)
Run [db/schema.crm.sql](db/schema.crm.sql) in the Supabase SQL editor to create:
- `crm_contacts` (unified CRM profile)
- `crm_events` (behavior stream)
- `crm_campaigns` + `crm_campaign_steps` + `crm_campaign_enrollments`
- `crm_template_sets` + `crm_template_versions`
- `crm_message_outbox` + `crm_message_events`
- `crm_brand_resources`
- `crm_audit_log`

## Local dev (recommended)
1) Install deps: `npm install`
2) Get env vars: `npm run env:pull` (creates `.env.local`)
3) Start dev server: `npm run dev`
4) Open: `http://127.0.0.1:3000/crm` (or the port printed)

Notes:
- `/api/*` endpoints are protected; the CRM UI has a “Set token” button.
- For local dev, set `INTERNAL_API_KEY` and/or `RESOURCE_OPS_TOKEN` in `.env.local`.

### Troubleshooting: `npm install` hangs / TLS issuer errors
If `npm install` appears to hang or you see errors like `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`, it’s usually a TLS certificate trust issue (common on networks that intercept HTTPS).

On macOS, using the system/OpenSSL CA bundle typically fixes it:

```bash
NODE_OPTIONS=--use-openssl-ca SSL_CERT_FILE=/etc/ssl/cert.pem npm install
```

If this persists on a corporate network, you may need to install your organization’s root CA and/or set `NODE_EXTRA_CA_CERTS` to a PEM file provided by IT.

### Troubleshooting: an agent “buffers forever” on `exec zsh -l`
`exec zsh -l` replaces the current process with an interactive login shell and does not exit, so automation/agents that wait for command completion will hang.

Use a non-interactive login shell instead:

```bash
zsh -lc 'pwd && echo ok'
```

Or use the built-in wrapper scripts (recommended for agents):
- `npm run agent:ci`
- `npm run agent:install`

## Local dev (vercel dev)
If you prefer Vercel’s runtime, you can try: `npm run vercel:dev`.

## Test checklist (end-to-end)
- Lead capture works on `GET /` and returns `resume_url`
- UTMs/referrer are captured and persisted
- Opt-in checkbox gates SMS/email (unchecked => no sends)
- Dedupe works: repeat submit (same `client_id` or same email/phone/day) does not create a second lead
- Rate limit blocks spammy repeats (HTTP 429)
- `GET /resume?token=...` restores `localStorage` and lands on `/guide`
- Mobile UX is fast and clean


## Working together
- Commit to `main` via PRs/branches (recommended), or coordinate commits if you’re moving fast.
- Never commit `.env*` files or service role keys.
