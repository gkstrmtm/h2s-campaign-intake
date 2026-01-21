# Deployment & Environment Configuration

## Current Setup
- Hosting: **Vercel**.
- Dev command: `vercel dev` (see `package.json`).
- Pages are served from `public/` with rewrites configured in `vercel.json`.

## File Locations
- Vercel config: `vercel.json`
- Scripts/deps: `package.json`
- Example env file: `.env.example`
- Local env (present in repo but should not be committed): `.env.local`

## Code Patterns
### Rewrites
From `vercel.json`:
- `/` → `/index.html`
- `/guide` → `/guide.html`
- `/resume` → `/api/resume`

### CORS
`vercel.json` sets permissive CORS headers for `/api/*`.
Individual endpoints may also set CORS.

### Local development
Typical flow:
- Install dependencies: `npm install`
- Start dev server: `npx vercel dev`
- Pull env vars (optional): `npm run env:pull`

## Integration Points
- If adding new UI pages:
  - Put static HTML in `public/` and add a rewrite in `vercel.json` if you want a clean route.
- If adding new serverless endpoints:
  - Place in `api/<name>.js` and follow the existing patterns (`applyCors`, auth, supabase client).

## Dependencies
- Node >= 18
- Vercel CLI

## Credentials/Config Needed (formats only)
### Supabase
- `SUPABASE_URL=<https://...>`
- `SUPABASE_SERVICE_ROLE_KEY=<secret>` (preferred)

### CRM internal auth
- `INTERNAL_API_KEY=<long-random-string>`

### Resource Ops publish auth
- `RESOURCE_OPS_TOKEN=<long-random-string>`

### Email (SendGrid)
- `SENDGRID_API_KEY=<secret>`
- `SENDGRID_FROM_EMAIL=<email>` (optional)
- `SENDGRID_ENABLED=true|false` (optional)

### SMS (Twilio)
- `USE_TWILIO=true|false`
- `TWILIO_ACCOUNT_SID=<sid>`
- `TWILIO_AUTH_TOKEN=<secret>`
- `TWILIO_PHONE_NUMBER=<+E164>` or `TWILIO_FROM_NUMBER=<+E164>`
- `TWILIO_MESSAGING_SERVICE_SID=<sid>` (optional)

### AI (OpenAI)
- `OPENAI_API_KEY=<secret>`
- `OPENAI_MODEL=<model>` (optional)
- `AI_PII_MODE=redact|allow` (optional)

### Other (present in code)
- `PUBLIC_BASE_URL=<https://...>` (optional, fallback base URL)
- `VERCEL_URL=<auto>` (used for base URL in some endpoints)
- `GHL_WEBHOOK_URL=<https://...>` (optional; used by `api/quote.js`)
- `DISPATCH_MAX_ATTEMPTS=<int>` (optional; default 5)
