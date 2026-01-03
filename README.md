# h2s-campaign-intake

Minimal Vercel API for campaign lead intake (email/SMS + Supabase write + optional GHL push).

## Endpoints
- `POST /api/quote` - capture lead/quote request and notify management
- `POST /api/sms-consent` - store SMS marketing consent
- `POST /api/send-email` - send templated email via SendGrid (logs to DB)
- `POST /api/send-sms` - send SMS via Twilio (logs to DB)
- `POST /api/notify-management` - internal alerts (SMS + email)

## Environment
Copy `.env.example` locally for `vercel dev`, or set env vars in Vercel.

## Local dev
- `npm install`
- `npx vercel dev`
