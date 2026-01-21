# Auth & Security Configuration

## Current Setup
There are two primary auth mechanisms used in this repo:

1) **Internal server-to-server API key** for CRM endpoints
- Enforced by `requireInternalApiKey(req)`.
- Expected in one of:
  - `X-Internal-Api-Key: <key>`
  - `X-Api-Key: <key>`
  - `Authorization: Bearer <key>`

2) **Resource Ops publish token** for Journey Builder publishing
- Enforced by `requireResourceOpsToken(req)`.
- Expected in one of:
  - `X-Resource-Ops-Token: <token>`
  - `X-Api-Key: <token>`
  - `Authorization: Bearer <token>`

The key comparison is done with a timing-safe equality check.

## File Locations
- Auth helpers: `api/_lib/auth.js`
- CORS helper: `api/_lib/cors.js`
- Request IP/base URL: `api/_lib/request.js`
- Rate limiter: `api/_lib/rateLimit.js`
- Journey publish endpoint: `api/publish-journey.js`
- CRM endpoints: `api/contacts.js`, `api/events.js`, `api/campaigns.js`, `api/templates.js`, `api/cron-dispatch.js`, `api/message-events.js`, `api/ai-recommendations.js`

## Code Patterns
### CORS
- Many CRM endpoints use `applyCors(req, res, { methods: ... })`.
- `vercel.json` also sets permissive CORS headers for `/api/(.*)`.

### Rate limiting
- Lead intake uses a best-effort **in-memory** limiter: `checkRateLimit({ key, limit, windowMs })`.
- This is per-serverless-instance; DB-level idempotency/unique indexes are used to prevent duplicates reliably.

### Audit logging
- CRM endpoints call `audit(...)` from `api/_lib/crm.js`.
- Audit writes to `crm_audit_log` are best-effort and non-blocking.

## Integration Points
- Any new CRM admin endpoints should:
  - Require `INTERNAL_API_KEY`.
  - Use `applyCors` and standardized JSON errors.
  - Write audit entries for mutating actions.
- Any UI-exposed publish endpoints should:
  - Require `RESOURCE_OPS_TOKEN`.
  - Avoid exposing secrets to browser beyond the intended token.

## Dependencies
- Node `crypto`.

## Credentials/Config Needed (formats only)
- `INTERNAL_API_KEY=<long-random-string>`
- `RESOURCE_OPS_TOKEN=<long-random-string>`
