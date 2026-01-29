# Inbound SMS (Twilio)

Twilio inbound SMS must be configured in the Twilio Console. Code alone cannot fix Twilio’s default auto-reply.

## Symptom: Twilio default auto-reply
If texting the H2S number returns:

> “Thanks for the message. Configure your number's SMS URL to change this message…”

…then Twilio is **not** routing inbound SMS to our webhook.

## Required webhook
Set Twilio to send inbound SMS to:

- `POST https://h2s-campaign-intake.vercel.app/api/twilio-webhook`

This endpoint returns an empty TwiML `<Response/>` and only logs inbound + handles STOP/START opt-out keywords.

## Where to configure (Twilio Console)
Pick the path that matches your setup:

### Option A: Phone Number webhook
1) Twilio Console → **Phone Numbers** → **Manage** → **Active numbers**
2) Click the H2S number
3) **Messaging** section
4) Under **A message comes in**:
   - Configure **Webhook**
   - Method: **POST**
   - URL: `https://h2s-campaign-intake.vercel.app/api/twilio-webhook`
5) Save

### Option B: Messaging Service webhook
1) Twilio Console → **Messaging** → **Services**
2) Click the service that the number is attached to
3) **Integration** → **Incoming Messages**
4) Configure **Incoming Messages** to:
   - **Webhook**
   - Method: **POST**
   - URL: `https://h2s-campaign-intake.vercel.app/api/twilio-webhook`
5) Save

## Quick verification
- Browser check: open `https://h2s-campaign-intake.vercel.app/api/twilio-webhook` (GET) and confirm it returns `{ ok: true }`.
- End-to-end check: send an SMS to the H2S number and confirm:
  - No Twilio default auto-reply
  - The inbound message appears in the CRM contact thread

## Optional: signature validation
If you want Twilio signature verification, set:

- `TWILIO_WEBHOOK_VALIDATE=true`

This will require correct `TWILIO_AUTH_TOKEN` and for Twilio to hit the exact deployed URL.
