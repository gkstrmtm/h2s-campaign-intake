# Communications (SMS/Email) Configuration

## Current Setup
There are two messaging implementations in this repo:

1) **Lead intake notifications** (lightweight)
- `api/_lib/messaging.js` provides `sendLeadSms` (Twilio) and `sendLeadEmail` (SendGrid).
- Used by `api/leads.js` after successful capture when `marketing_opt_in=true`.

2) **CRM outbox dispatch** (campaign system)
- `api/cron-dispatch.js` sends queued CRM email outbox messages via SendGrid.
- SMS dispatch for CRM outbox is intentionally disabled unless `SMS_ENABLED=true` AND provider adapter is implemented.

Separately, there are legacy operational endpoints:
- `api/send-email.js` uses `h2s_email_templates` and logs to `email_messages`.
- `api/send-sms.js` uses Twilio and logs to `h2s_sms_log` (with a SendGrid fallback).
- `api/notify-management.js` uses `api/config/notifications.js` templates + Twilio/SendGrid.

## File Locations
- Lead messaging helper: `api/_lib/messaging.js`
- CRM dispatch: `api/cron-dispatch.js`
- Message event ingestion: `api/message-events.js`
- Legacy ops:
  - `api/send-email.js`
  - `api/send-sms.js`
  - `api/notify-management.js`
  - Templates/config: `api/config/notifications.js`

## Code Patterns
### Email (SendGrid)
- Config:
  - Enabled unless `SENDGRID_ENABLED=false`.
  - From email: `SENDGRID_FROM_EMAIL` default `noreply@home2smart.com`.
- CRM dispatch inserts `crm_message_events` with `event_type: 'sent'`.

### SMS (Twilio)
- Lead intake SMS requires `USE_TWILIO=true` and Twilio env vars.
- Legacy `send-sms` route has:
  - opt-out check against `h2s_users.sms_opt_out`
  - Twilio send attempt with detailed logging
  - fallback email-to-SMS via SendGrid (limited reliability)

### Opt-in enforcement (CRM)
- `cron-dispatch.js` enforces `sms_marketing_opt_in` / `email_marketing_opt_in` and `sms_opt_out` / `email_unsubscribed`.

## Integration Points
- CRM campaign delivery:
  - Ensure your contact ingestion sets opt-in flags correctly.
  - Ensure provider webhooks call `/api/message-events` to update status and emit events.
- If you want CRM SMS sending:
  - Implement Twilio adapter in `api/cron-dispatch.js` (or a provider module) and gate behind `SMS_ENABLED=true`.

## Dependencies
- `@sendgrid/mail`
- `twilio`

## Credentials/Config Needed (formats only)
- Twilio:
  - `USE_TWILIO=true|false`
  - `TWILIO_ACCOUNT_SID=<sid>`
  - `TWILIO_AUTH_TOKEN=<secret>`
  - `TWILIO_PHONE_NUMBER=<+E164>` (or `TWILIO_FROM_NUMBER`)
  - `TWILIO_MESSAGING_SERVICE_SID=<sid>` (optional)
- SendGrid:
  - `SENDGRID_API_KEY=<secret>`
  - `SENDGRID_FROM_EMAIL=<email>` (optional)
  - `SENDGRID_ENABLED=true|false` (optional)
- CRM SMS dispatch toggle:
  - `SMS_ENABLED=true|false` (default false)
