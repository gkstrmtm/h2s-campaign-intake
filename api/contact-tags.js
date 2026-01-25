import { applyCors } from './_lib/cors.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getClientIp } from './_lib/request.js';
import { audit, nowIso } from './_lib/crm.js';
import { ingestCrmEventForContactId } from './_lib/campaign-engine.js';

async function getContactTags(supabase, contact_id) {
  const { data } = await supabase
    .from('crm_contact_tags')
    .select('crm_tags(tag_id,name,unique_key)')
    .eq('contact_id', contact_id);

  return (data || []).map((r) => r.crm_tags).filter(Boolean);
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = requireCrmDevAuth(req);
  if (!auth.ok) return res.status(auth.status).json({ ok: false, error: auth.error });

  const supabase = getSupabaseServiceClient();
  const ip = getClientIp(req);
  const userAgent = req.headers['user-agent'] || null;

  // POST /api/contact-tags { action: 'add'|'remove', contact_id, tag_id }
  if (req.method === 'POST') {
    const body = req.body || {};
    const action = String(body.action || '').trim().toLowerCase();
    const contact_id = String(body.contact_id || '').trim();
    const tag_id = String(body.tag_id || '').trim();

    if (!contact_id) return res.status(400).json({ ok: false, error: 'Missing contact_id' });
    if (!tag_id) return res.status(400).json({ ok: false, error: 'Missing tag_id' });
    if (action !== 'add' && action !== 'remove') return res.status(400).json({ ok: false, error: 'Invalid action' });

    // Verify tag exists (friendly errors).
    const { data: tagRow, error: tagErr } = await supabase
      .from('crm_tags')
      .select('tag_id,name,unique_key')
      .eq('tag_id', tag_id)
      .maybeSingle();

    if (tagErr) return res.status(500).json({ ok: false, error: tagErr.message || 'Tag lookup failed' });
    if (!tagRow) return res.status(404).json({ ok: false, error: 'Tag not found' });

    if (action === 'add') {
      const { error } = await supabase
        .from('crm_contact_tags')
        .upsert({ contact_id, tag_id, created_at: nowIso() }, { onConflict: 'contact_id,tag_id', ignoreDuplicates: true });

      if (error) {
        const msg = String(error.message || '');
        if (!msg.toLowerCase().includes('duplicate')) {
          return res.status(500).json({ ok: false, error: error.message || 'Failed to add tag' });
        }
      }

      await audit({
        action: 'contact.tag.add',
        entity_type: 'crm_contact_tags',
        entity_id: `${contact_id}:${tag_id}`,
        details: { contact_id, tag: tagRow },
        ip,
        userAgent
      });

      // Trigger tag-based campaigns.
      try {
        await ingestCrmEventForContactId({
          contact_id,
          event_type: 'tag_added',
          source: 'crm',
          payload: {
            tag_id: String(tagRow.tag_id),
            tag_key: tagRow.unique_key ? String(tagRow.unique_key) : null,
            tag_name: tagRow.name ? String(tagRow.name) : null
          },
          idempotency_key: `tag_added:${contact_id}:${String(tagRow.tag_id)}`,
          ip,
          userAgent,
          actor_type: auth.mode === 'internal' ? 'api_key' : 'system',
          actor_id: auth.mode || 'api'
        });
      } catch {
        // Non-fatal; tag add should still succeed even if enroll fails.
      }
    }

    if (action === 'remove') {
      const { error } = await supabase
        .from('crm_contact_tags')
        .delete()
        .eq('contact_id', contact_id)
        .eq('tag_id', tag_id);

      if (error) return res.status(500).json({ ok: false, error: error.message || 'Failed to remove tag' });

      await audit({
        action: 'contact.tag.remove',
        entity_type: 'crm_contact_tags',
        entity_id: `${contact_id}:${tag_id}`,
        details: { contact_id, tag: tagRow },
        ip,
        userAgent
      });
    }

    const tags = await getContactTags(supabase, contact_id);
    return res.status(200).json({ ok: true, tags });
  }

  return res.status(405).json({ ok: false, error: 'Method not allowed' });
}
