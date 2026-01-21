# Triggers (Operational Standard)

## Core principle

Triggers must map to real systems doing real work.

Canonical trigger identity:

```
source (which frontend/app)
  → intake_table (which DB table)
    → intake_form (which form/flow)
```

This is the foundation for predictable automation and debugging.

---

## Canonical sources (use everywhere)

Keep this list short.

- `website` — public website forms
- `bundles` — bundles/checkout/portal flows
- `admin_portal` — internal ops/admin workflows
- `resource_ops` — journey builder / publishing tools
- `api` — direct API/webhook/integration calls

---

## Canonical intake_form keys

Use descriptive, versioned keys:

- Website
  - `lead-intake-v1`
  - `guide-request-v1`
  - `resume-upload-v1`
- Bundles
  - `quote-request-v1`
  - `job-booking-v1`
  - `payment-complete-v1`
- Admin
  - `job-completion-v1`
  - `manual-trigger-v1`
- Resource Ops
  - `experience-publish-v1`
  - `campaign-test-v1`

---

## Event emission contract

All systems that write “real tables” should emit a CRM event after the write succeeds.

### API entrypoints

- `POST /api/leads` — emits `lead_captured` automatically
- `POST /api/quote` — emits `quote_created` automatically
- `POST /api/events` — generic ingestion (manual/integration)

### Payload shape

```json
{
  "source": "website",
  "event_type": "lead_captured",
  "contact": {
    "first_name": "Jane",
    "last_name": "Doe",
    "email": "jane@example.com",
    "phone": "+15555550100"
  },
  "payload": {
    "intake_table": "leads",
    "intake_form": "lead-intake-v1"
  }
}
```

Notes:
- `payload.intake_table` should be the actual table name when possible.
- `payload.intake_form` should be a stable form/flow key.

---

## Trigger storage shape (in crm_campaigns.triggers)

Canonical form (preferred):

```json
{
  "source": "website",
  "event_type": "lead_captured",
  "conditions": {
    "intake_table": "leads",
    "intake_form": "lead-intake-v1"
  },
  "start_step_index": 1
}
```

Backward compatibility:
- Older triggers may use `match` instead of `conditions`.
- The backend matcher accepts both.
- The CRM UI saves as `conditions`.

---

## Verification checklist (end-to-end)

For any workflow:
1) Submit the real form / run the real workflow
2) Confirm event exists in `crm_events`
3) Confirm enrollment exists in `crm_campaign_enrollments`
4) Confirm message queued in `crm_message_outbox`
5) Run dispatch (`/api/cron-dispatch`) and confirm status becomes sent/failed

If something doesn’t fire:
- Check `source`, `intake_table`, `intake_form` first.
- Then check campaign `status=active` and trigger `event_type`.
