# CRM API Surface Configuration

## Current Setup
CRM endpoints are in `api/*.js` and protected by `INTERNAL_API_KEY` (except `publish-journey`, which uses `RESOURCE_OPS_TOKEN`).

## File Locations
- Auth: `api/_lib/auth.js`
- CRM helpers: `api/_lib/crm.js`
- Endpoints:
  - `api/contacts.js`
  - `api/events.js`
  - `api/campaigns.js`
  - `api/templates.js`
  - `api/cron-dispatch.js`
  - `api/message-events.js`
  - `api/ai-recommendations.js`
  - `api/publish-journey.js`

## Code Patterns
- Request body parsing: uses `req.body` (Vercel automatically parses JSON).
- Responses: JSON, typically `{ ok: true, ... }` or `{ ok: false, error: ... }`.
- CORS: `applyCors`.
- Audit for mutations.

## Endpoint Contracts (summary)
### `POST /api/contacts` (internal)
Upsert by email/phone.
- Auth: `INTERNAL_API_KEY`
- Body: `{ contact: { first_name?, last_name?, email?, phone?, lifecycle_stage?, sms_marketing_opt_in?, email_marketing_opt_in?, sources?, attributes? } }`
- Response: `{ ok: true, contact }`

### `GET /api/contacts?contact_id=...` (internal)
Fetch contact + tags + categories + recent outbox.

### `PATCH /api/contacts` (internal)
Basic lifecycle + opt-outs.
- Body: `{ contact_id, lifecycle_stage?, sms_opt_out?, email_unsubscribed? }`

### `POST /api/events` (internal)
Ingest event; upserts contact; matches campaigns; enrolls; schedules step 1.
- Body: `{ event_type, occurred_at?, idempotency_key?, source?, contact: {...}, payload? }`
- Returns: `{ ok: true, contact_id, event_id, enrollments: [...] }`

### `GET /api/campaigns` (internal)
- Optional: `campaign_id` to fetch one + steps
- Optional: `status` to filter

### `POST /api/campaigns` (internal)
Actions:
- `create_campaign`: `{ campaign: { name, status?, triggers?, targeting?, settings? } }`
- `add_step`: `{ campaign_id, step: { channel, template_version_id?, schedule_mode?, send_at?, delay_seconds?, condition?, is_active? } }`
- `duplicate_campaign`: `{ campaign_id }`

### `PATCH /api/campaigns` (internal)
Patch campaign or step.

### `GET /api/templates` (internal)
- Optional: `template_set_id` to fetch set + versions
- Optional: `kind`, `category` filters

### `POST /api/templates` (internal)
Actions:
- `create_set`: `{ template_set: { name, kind, category?, description?, is_active? } }`
- `create_version`: `{ template_set_id, version: { channel, subject?, text_body?, html_body?, variables?, is_active? } }`

### `PATCH /api/templates` (internal)
Patch set or version.

### `POST /api/cron-dispatch` (internal)
Dispatch due outbox items.
- Sends email via SendGrid (SMS intentionally disabled by default)
- Body: `{ limit? }`

### `POST /api/message-events` (internal)
Ingest provider events and update outbox status.
- Body: `{ outbox_id? | provider_message_id?, provider?, event_type, provider_payload? }`

### `POST /api/ai-recommendations` (internal)
Generate recommendations for a contact.
- Body: `{ contact_id }`

### `POST /api/publish-journey` (resource-ops)
Publish a journey to CRM campaigns/templates.
- Auth: `RESOURCE_OPS_TOKEN` (Bearer)
- Body: `{ experience: {id, slug?, status?}, journey: { id, name, status?, metadata?, steps: [...] } }`

## Integration Points
- UI builders should publish declaratively to `publish-journey`.
- Operational systems should emit events to `/api/events` to trigger automations.
- Provider webhooks should map into `/api/message-events`.

## Dependencies
- Supabase
- SendGrid (dispatch)

## Credentials/Config Needed (formats only)
- `INTERNAL_API_KEY=<long-random-string>`
- `RESOURCE_OPS_TOKEN=<long-random-string>`
