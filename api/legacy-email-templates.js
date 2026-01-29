import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

function safeText(v, max = 200) {
  const s = v == null ? '' : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function textToBasicHtml(text) {
  const s = String(text || '');
  const esc = s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const body = esc
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p>${line}</p>`)
    .join('\n');
  return `<!DOCTYPE html><html><body>${body || '<p></p>'}</body></html>`;
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'GET,POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth?.ok) return res.status(auth?.status || 401).json({ ok: false, error: auth?.error || 'Unauthorized' });

  try {
    const supabase = getSupabaseServiceClient();

    if (req.method === 'POST') {
      const debug = String(req.query?.debug || '') === '1';
      const body = req.body || {};
      const template_key = safeText(body.template_key || '', 120).trim();
      const name = safeText(body.name || '', 200).trim() || null;
      const subject = safeText(body.subject || '', 500).trim() || null;
      const category = safeText(body.category || '', 80).trim() || 'journey_builder';

      const text_body = body.text_body == null ? null : safeText(body.text_body, 200_000);
      const html_body = body.html_body == null
        ? (text_body != null ? textToBasicHtml(text_body) : '')
        : safeText(body.html_body, 200_000);

      const is_active = body.is_active === false ? false : true;

      if (!template_key) {
        return res.status(400).json({ ok: false, error: 'Missing template_key' });
      }

      if (!subject) {
        return res.status(400).json({ ok: false, error: 'Missing subject' });
      }

      const now = new Date().toISOString();

      const rowsToTry = [
        {
          template_key,
          category,
          subject,
          html_body,
          text_body,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          category,
          subject,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          category,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          category,
          is_active
        },
        {
          template_key,
          category,
          name,
          subject,
          html_body,
          text_body,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          name,
          subject,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          subject,
          html_body,
          text_body,
          is_active,
          updated_at: now,
          created_at: now
        },
        {
          template_key,
          subject,
          is_active,
          updated_at: now,
          created_at: now
        }
      ];

      // For POST, always select '*' to avoid schema-cache errors when some columns
      // (e.g. `name`) don't exist in a given legacy table.
      const selects = ['*'];

      let saved = null;
      let lastErr = null;
      const attemptErrors = [];

      for (const row of rowsToTry) {
        for (const sel of selects) {
          // eslint-disable-next-line no-await-in-loop
          const resp = await supabase
            .from('h2s_email_templates')
            .upsert(row, { onConflict: 'template_key' })
            .select(sel)
            .limit(1);

          if (!resp.error) {
            saved = Array.isArray(resp.data) ? resp.data[0] : resp.data;
            break;
          }
          lastErr = resp.error;
          if (debug) {
            attemptErrors.push({
              keys: Object.keys(row).sort(),
              message: safeText(resp.error?.message || resp.error, 500)
            });
          }
        }
        if (saved) break;
      }

      if (!saved) {
        return res.status(500).json({
          ok: false,
          error: safeText(lastErr?.message || lastErr || 'Failed to save template', 500),
          ...(debug ? { attempts: attemptErrors.slice(0, 12) } : {})
        });
      }

      return res.status(200).json({
        ok: true,
        template: {
          id: saved.id ?? null,
          template_key: saved.template_key ?? template_key,
          name: saved.name ?? name,
          subject: saved.subject ?? subject,
          html_body: saved.html_body ?? html_body,
          text_body: saved.text_body ?? text_body,
          updated_at: saved.updated_at ?? null,
          created_at: saved.created_at ?? null
        }
      });
    }

    const q = String(req.query?.q || '').trim();
    const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 100)));

    // Keep selection explicit; some legacy schemas differ.
    const selects = [
      'id,template_key,name,subject,html_body,text_body,is_active,updated_at,created_at',
      '*'
    ];

    let data = null;
    for (const sel of selects) {
      // eslint-disable-next-line no-await-in-loop
      let query = supabase
        .from('h2s_email_templates')
        .select(sel)
        .eq('is_active', true)
        .order('updated_at', { ascending: false })
        .limit(limit);

      if (q) {
        // PostgREST ilike works on text columns; try template_key first.
        query = query.ilike('template_key', `%${q}%`);
      }

      // eslint-disable-next-line no-await-in-loop
      const resp = await query;
      if (!resp.error) {
        data = resp.data;
        break;
      }
    }

    const templates = Array.isArray(data) ? data : [];

    return res.status(200).json({
      ok: true,
      templates: templates.map((t) => ({
        id: t.id ?? null,
        template_key: t.template_key ?? null,
        name: t.name ?? null,
        subject: t.subject ?? null,
        html_body: t.html_body ?? null,
        text_body: t.text_body ?? null,
        updated_at: t.updated_at ?? null,
        created_at: t.created_at ?? null
      }))
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: safeText(err?.message || err, 500) });
  }
}
