# Database & Data Models Configuration

## Current Setup
Database is **Supabase Postgres**.

There are two domains:

1) Lead magnet / legacy operational domain
- Lead intake writes to `public.leads` (schema described in repo root `README.md`).
- Guide delivery optionally reads `resources` and logs deliveries in `lead_resource_deliveries`.
- Some messaging endpoints use legacy tables (e.g., `h2s_users`, `h2s_email_templates`, `email_messages`, `h2s_sms_log`).

2) CRM domain (new)
- All tables prefixed `crm_*` to avoid collisions.
- Designed for contacts + event ingestion + campaign enrollment + outbox dispatch + auditing.

## File Locations
- CRM schema: `db/schema.crm.sql`
- Supabase client: `api/_lib/supabase.js`
- Lead intake endpoint: `api/leads.js`
- Guide endpoint: `api/guide.js`
- CRM utilities: `api/_lib/crm.js`

## Code Patterns
### Supabase connection
- Newer CRM routes use `getSupabaseServiceClient()` which selects key from:
  - `SUPABASE_SERVICE_ROLE_KEY` OR `SUPABASE_SERVICE_KEY` OR `SUPABASE_ANON_KEY`.

### Idempotency
- `crm_events.idempotency_key` has a unique index (optional, when present).
- `crm_message_outbox.idempotency_key` has a unique index (optional, when present).
- Lead intake uses `leads.idempotency_key` unique index and upsert on conflict.

## Models (CRM)
### Core
- `crm_contacts`: unified profile (email, phone_e164, lifecycle_stage, opt-in/out flags, attributes JSON)
- `crm_events`: event stream (event_type, occurred_at, payload JSON)

### Segmentation
- `crm_tags`, `crm_contact_tags`
- `crm_categories`, `crm_contact_categories`

### Templates
- `crm_template_sets` (mutable metadata)
- `crm_template_versions` (immutable versions, channel sms/email, subject/text/html)

### Campaigns
- `crm_campaigns` (status, triggers JSON, targeting JSON)
- `crm_campaign_steps` (ordered steps, schedule_mode, delay_seconds/send_at, condition JSON)
- `crm_campaign_enrollments` (contact enrolled, current_step_index)

### Messaging
- `crm_message_outbox` (rendered subject/text/html, scheduled_at, status, provider ids)
- `crm_message_events` (sent/delivered/opened/clicked/failed)

### Audit + AI
- `crm_audit_log`
- `crm_ai_recommendations`
- `crm_brand_resources` (brand library)

## Integration Points
- Publishing a journey creates:
  - `crm_campaigns` + `crm_campaign_steps` + `crm_template_sets` + `crm_template_versions`
- Ingesting an event creates:
  - `crm_events` + (maybe) `crm_campaign_enrollments` + `crm_message_outbox`
- Dispatch creates:
  - send via provider + update `crm_message_outbox` + insert `crm_message_events`

## Dependencies
- Supabase PostgREST + Postgres extensions (`pgcrypto`).

## Credentials/Config Needed (formats only)
- `SUPABASE_URL=<https://...>`
- `SUPABASE_SERVICE_ROLE_KEY=<secret>` (preferred)
