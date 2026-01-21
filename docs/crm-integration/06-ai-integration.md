# AI Integration Configuration

## Current Setup
AI is implemented via **OpenAI** (not Anthropic) using the `openai` npm package.

- Primary CRM AI feature: `/api/ai-recommendations` → `generateRecommendations`.
- It reads CRM contact/event/outbox context and returns explainable recommendations.
- PII handling is controlled by env var `AI_PII_MODE`.

## File Locations
- Endpoint: `api/ai-recommendations.js`
- Implementation: `api/_lib/ai.js`
- OpenAI client/model helpers: `api/_lib/openai.js`

## Code Patterns
- Uses `client.chat.completions.create` with:
  - `temperature: 0.2`
  - `response_format: { type: 'json_object' }`
- Builds a structured JSON request with `output_schema` guidance.
- Default model: `gpt-4o-mini` (override with `OPENAI_MODEL`).

### PII mode
- Default: `AI_PII_MODE=redact`
  - Removes direct identifiers and keeps non-sensitive context.
- `AI_PII_MODE=allow`
  - Passes full contact record.

### Persistence
Recommendations are stored in:
- `crm_ai_recommendations` with `source_context` for audit/debug.

## Integration Points
- If you add a “Generate Email” or “Config Agent” feature in the UI:
  - Do not call OpenAI directly from the browser.
  - Add a server route (e.g. `api/ai-email.js`) that:
    - requires `INTERNAL_API_KEY` (or a UI token if it’s a browser tool)
    - uses `getOpenAiClient()`
    - enforces PII mode
    - optionally rate limits

## Dependencies
- `openai` npm package

## Credentials/Config Needed (formats only)
- `OPENAI_API_KEY=<secret>`
- `OPENAI_MODEL=<model>` (optional)
- `AI_PII_MODE=redact|allow` (optional)
