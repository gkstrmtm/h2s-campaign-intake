import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getOpenAiClient, getOpenAiModel } from './_lib/openai.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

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

    // Company context (env-overridable)
    const company = {
      name: String(process.env.COMPANY_NAME || 'Home2Smart').trim(),
      website: String(process.env.COMPANY_WEBSITE || 'https://home2smart.com').trim(),
      support_email: String(process.env.COMPANY_SUPPORT_EMAIL || process.env.SENDGRID_FROM_EMAIL || 'contact@home2smart.com').trim(),
      support_phone: String(process.env.COMPANY_SUPPORT_PHONE || '').trim() || null,
      tagline: String(process.env.COMPANY_TAGLINE || 'Smart home services and support').trim()
    };

    // Brand resources (optional): pull a few active resources so AI can include real links/logo.
    let brand_resources = [];
    try {
      const supabase = getSupabaseServiceClient();
      const { data } = await supabase
        .from('crm_brand_resources')
        .select('kind,name,value,updated_at')
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .limit(50);
      brand_resources = Array.isArray(data) ? data : [];
    } catch {
      brand_resources = [];
    }

    const system =
      'You are an expert marketing copywriter and email designer for a home services CRM. ' +
      'Write clear, compliant, non-spammy messages. No emojis. No excessive punctuation. ' +
      'Do not invent discounts, dates, pricing, guarantees, or policies. ' +
      'For email HTML: produce email-client-safe HTML (no JavaScript). Prefer tables for layout, inline CSS styles, and simple responsive patterns. ' +
      'Return ONLY valid JSON.';

    const user = {
      task: 'Generate message copy for a campaign step',
      channel: normalizedChannel,
      company,
      brand_resources,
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
