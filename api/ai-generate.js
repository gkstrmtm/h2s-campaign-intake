import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getOpenAiClient, getOpenAiModel } from './_lib/openai.js';

function safeText(x, max = 8000) {
  const s = String(x == null ? '' : x);
  if (s.length <= max) return s;
  return s.slice(0, max);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  try {
    requireCrmDevAuth(req);

    const {
      channel = 'email',
      purpose = '',
      tone = 'friendly',
      include = {},
      additional_context = '',
      current_subject = '',
      current_body = ''
    } = req.body || {};

    const normalizedChannel = String(channel || 'email').toLowerCase();
    if (!['email', 'sms'].includes(normalizedChannel)) {
      return res.status(400).json({ ok: false, error: 'Invalid channel' });
    }

    const client = getOpenAiClient();
    const model = getOpenAiModel();

    const system =
      'You are an expert marketing copywriter for a home services CRM. ' +
      'Write clear, compliant, non-spammy messages. ' +
      'No emojis. No excessive punctuation. No made-up discounts, dates, or policies. ' +
      'Return ONLY valid JSON.';

    const user = {
      task: 'Generate message copy for a campaign step',
      channel: normalizedChannel,
      purpose: safeText(purpose, 500),
      tone: safeText(tone, 100),
      include: include && typeof include === 'object' ? include : {},
      additional_context: safeText(additional_context, 2000),
      current: {
        subject: safeText(current_subject, 300),
        body: safeText(current_body, 4000)
      },
      output_schema: {
        subject: 'string (email only; empty for sms)',
        text_body: 'string',
        html_body: 'string (optional; may be null)'
      }
    };

    const resp = await client.chat.completions.create({
      model,
      temperature: 0.4,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(user) }
      ]
    });

    const raw = resp.choices?.[0]?.message?.content || '{}';
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }

    const subject = safeText(parsed.subject || '', 300);
    const text_body = safeText(parsed.text_body || parsed.body || '', 6000);
    const html_body = parsed.html_body == null ? null : safeText(parsed.html_body, 8000);

    if (!text_body.trim()) {
      return res.status(502).json({ ok: false, error: 'AI returned empty body' });
    }

    return res.status(200).json({
      ok: true,
      model,
      channel: normalizedChannel,
      subject: normalizedChannel === 'email' ? subject : '',
      text_body,
      html_body
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String(err?.message || err) });
  }
}
