import { getSupabaseServiceClient } from './_lib/supabase.js';

function jsonForInlineScript(value) {
  // Prevent breaking out of <script> via </script> or HTML parsing oddities.
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function parseState(stateRaw) {
  if (!stateRaw) return null;
  try {
    return typeof stateRaw === 'string' ? JSON.parse(stateRaw) : stateRaw;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).send('Method not allowed');
  }

  const token = String(req.query?.token || '').trim();
  if (!token) {
    return res.status(400).send('Missing token');
  }

  try {
    const supabase = getSupabaseServiceClient();

    const { data, error } = await supabase
      .from('leads')
      .select(
        'lead_id, first_name, phone, email, intent, funnel_state_json, resume_token, landing_path, referrer, utm_source, utm_medium, utm_campaign, utm_content, utm_term'
      )
      .eq('resume_token', token)
      .single();

    if (error || !data) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.end('<!doctype html><html><body><h1>Invalid link</h1><p>This resume link is invalid or expired.</p></body></html>');
    }

    const state = parseState(data.funnel_state_json);
    const defaultTarget = '/view';
    const redirectUrl =
      (state && (state.redirect_url || state.next_url || state.return_to)) ||
      defaultTarget;

    const payload = {
      lead_id: data.lead_id,
      resume_token: data.resume_token,
      first_name: data.first_name,
      phone: data.phone,
      email: data.email,
      intent: data.intent,
      utm_source: data.utm_source,
      utm_medium: data.utm_medium,
      utm_campaign: data.utm_campaign,
      utm_content: data.utm_content,
      utm_term: data.utm_term,
      landing_path: data.landing_path,
      referrer: data.referrer,
      funnel_state_json: data.funnel_state_json
    };

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Resuming…</title>
  <meta name="robots" content="noindex,nofollow" />
</head>
<body>
  <p>Resuming…</p>
  <script>
    (function(){
      try {
        var data = ${jsonForInlineScript(payload)};
        localStorage.setItem('h2s_lead', JSON.stringify({
          lead_id: data.lead_id,
          resume_token: data.resume_token,
          first_name: data.first_name,
          phone: data.phone,
          email: data.email,
          intent: data.intent,
          saved_at: new Date().toISOString()
        }));
        if (data.funnel_state_json) {
          localStorage.setItem('h2s_funnel_state_json', String(data.funnel_state_json));
        }
        localStorage.setItem('h2s_utms', JSON.stringify({
          utm_source: data.utm_source,
          utm_medium: data.utm_medium,
          utm_campaign: data.utm_campaign,
          utm_content: data.utm_content,
          utm_term: data.utm_term,
          landing_path: data.landing_path,
          referrer: data.referrer
        }));
      } catch (e) {}

      var basePath = '';
      try {
        var p = String(window.location.pathname || '');
        if (p === '/guide' || p.startsWith('/guide/')) basePath = '/guide';
      } catch (e) {}

      function withBasePath(target) {
        if (!basePath) return target;
        if (typeof target !== 'string') return target;
        if (/^https?:\\/\\//i.test(target)) return target;
        if (target.startsWith(basePath + '/')) return target;
        if (target.startsWith('/')) return basePath + target;
        return basePath + '/' + target;
      }

      var target = withBasePath(${JSON.stringify(redirectUrl)});
      // Preserve token for pages that want it (like /guide)
      try {
        var u = new URL(target, window.location.origin);
        if (!u.searchParams.get('token')) u.searchParams.set('token', ${JSON.stringify(token)});
        window.location.replace(u.toString());
      } catch (e) {
        var fallbackTarget = withBasePath(${JSON.stringify(defaultTarget)}) + '?token=' + encodeURIComponent(${JSON.stringify(token)});
        window.location.replace(fallbackTarget);
      }
    })();
  </script>
</body>
</html>`);
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end('<!doctype html><html><body><h1>Error</h1><p>Failed to resume.</p></body></html>');
  }
}
