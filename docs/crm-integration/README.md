# Home2Smart CRM Integration Docs (This Repo)

These docs summarize the current Home2Smart codebase architecture and the integration points for the CRM + Journey Builder + messaging/AI systems.

## Quick map

- **Static pages (marketing + internal tools)**: `public/`
  - `public/index.html`: Lead magnet landing page
  - `public/guide.html`: Guide page (uses `/api/guide`)
  - `public/resource-ops.html`: Internal Journey Builder / Resource Ops UI (publishes to CRM)

- **Vercel serverless API**: `api/*.js`
  - Lead intake: `/api/leads`, `/api/resume`, `/api/guide`, `/api/quote`, `/api/sms-consent`
  - CRM foundation (internal, server-to-server): `/api/contacts`, `/api/events`, `/api/campaigns`, `/api/templates`, `/api/cron-dispatch`, `/api/message-events`, `/api/ai-recommendations`
  - Journey Builder publish: `/api/publish-journey` (protected, Resource Ops UI)

- **Shared backend helpers**: `api/_lib/*.js`
  - Auth: `api/_lib/auth.js`
  - Supabase client: `api/_lib/supabase.js`
  - CORS: `api/_lib/cors.js`
  - CRM utilities: `api/_lib/crm.js`
  - OpenAI client: `api/_lib/openai.js`
  - Lead notifications: `api/_lib/messaging.js`

- **Database schema (Supabase/Postgres)**:
  - CRM + campaigns tables: `db/schema.crm.sql`
  - Lead intake schema is described in the repo root `README.md`

## Documents

1. [Architecture](01-architecture.md)
2. [Design System + UI](02-design-system-ui.md)
3. [Auth + Security](03-auth-security.md)
4. [Database + Data Models](04-database.md)
5. [CRM API Surface](05-crm-api.md)
6. [AI Integration](06-ai-integration.md)
7. [Communications (SMS/Email)](07-communications.md)
8. [Deployment + Environment](08-deployment-env.md)

## Important note: two "CRM" tracks exist

This repo contains:

- A **new CRM foundation** (prefixed `crm_*`) with a campaign/outbox/dispatch engine.
- A set of **legacy operational tables/endpoints** used by the bundles/portal ecosystem (e.g. `h2s_users`, `h2s_sms_log`, `h2s_email_templates`). Some endpoints use those tables directly.

The integration work should be explicit about which track an endpoint belongs to.
