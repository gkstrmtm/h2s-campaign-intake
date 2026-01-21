// Quote Request API - Captures custom installation quotes
// Endpoint: /api/quote

import { createClient } from '@supabase/supabase-js';
import sgMail from '@sendgrid/mail';
import { getBaseUrl, getClientIp } from './_lib/request.js';
import { ingestCrmEvent } from './_lib/campaign-engine.js';

if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

// Email configuration
const SENDGRID_CONFIG = {
  fromEmail: "contact@home2smart.com",
  fromName: "Home2Smart",
  replyTo: "contact@home2smart.com",
  quoteNotifications: "dispatch@home2smart.com"
};

function canonicalizeSource(input) {
  const raw = String(input || '').trim();
  const lower = raw.toLowerCase();
  const allowed = new Set(['website', 'bundles', 'admin_portal', 'resource_ops', 'api']);
  if (allowed.has(lower)) return lower;
  if (lower.includes('bundles') || lower.includes('portal') || lower.includes('checkout')) return 'bundles';
  if (lower.includes('admin')) return 'admin_portal';
  if (lower.includes('resource')) return 'resource_ops';
  if (lower.includes('api') || lower.includes('webhook')) return 'api';
  return 'website';
}

function splitName(full) {
  const s = String(full || '').trim();
  if (!s) return { first_name: null, last_name: null };
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { first_name: parts[0], last_name: null };
  return { first_name: parts[0], last_name: parts.slice(1).join(' ') };
}

export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    // Validate environment
    // Use Service Role Key to bypass RLS for backend operations
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY;
    
    if (!process.env.SUPABASE_URL || !supabaseKey) {
      throw new Error('Missing Supabase credentials');
    }

    // Parse request body
    const { name, email, phone, details, package_type, source } = req.body;

    // Validation
    if (!name || !email || !phone) {
      return res.status(400).json({ 
        ok: false, 
        error: 'Missing required fields: name, email, phone' 
      });
    }

    if (!email.includes('@')) {
      return res.status(400).json({ 
        ok: false, 
        error: 'Invalid email address' 
      });
    }

    const supabase = createClient(
      process.env.SUPABASE_URL,
      supabaseKey
    );

    // Insert quote request into database
    const { data: quote, error: insertError } = await supabase
      .from('h2s_quote_requests')
      .insert({
        customer_name: name,
        customer_email: email,
        customer_phone: phone,
        project_details: details || '',
        package_type: package_type || 'custom',
        source: source || '/shop',
        status: 'new',
        created_at: new Date().toISOString()
      })
      .select()
      .single();

    if (insertError) {
      console.error('[Quote API] Database error:', insertError);
      throw new Error(`Database error: ${insertError.message || JSON.stringify(insertError)}`);
    }

    console.log('[Quote API] Quote saved:', quote.quote_id);

    // Fire operational CRM triggers. Must not block quote capture.
    let crm_event = null;
    try {
      const ip = getClientIp(req);
      const baseUrl = getBaseUrl(req);
      const userAgent = req.headers['user-agent'] || null;

      const intake_form = String(req.body?.intake_form || req.body?.form_key || req.body?.form || '').trim() || 'quote-request-v1';
      const canonicalSource = canonicalizeSource(req.body?.source_system || req.body?.source_app || req.body?.source_frontend || source);

      const nm = splitName(name);

      crm_event = await ingestCrmEvent({
        event_type: 'quote_created',
        source: canonicalSource,
        occurred_at: quote.created_at || new Date().toISOString(),
        idempotency_key: quote.quote_id ? `quote:${quote.quote_id}` : null,
        base_url: baseUrl,
        ip,
        userAgent,
        contact: {
          first_name: nm.first_name,
          last_name: nm.last_name,
          email,
          phone,
          sources: canonicalSource ? [canonicalSource] : null,
          attributes: {
            quote_id: quote.quote_id,
            package_type: package_type || 'custom',
            source_path: source || null
          }
        },
        payload: {
          intake_table: 'h2s_quote_requests',
          intake_form,
          intake_kind: 'quotes',
          quote_id: quote.quote_id,
          package_type: package_type || 'custom',
          source_path: source || null
        },
        actor_type: 'system',
        actor_id: 'api.quote'
      });
    } catch (e) {
      crm_event = { ok: false, error: e?.message || 'CRM event error' };
    }

    // === NOTIFY MANAGEMENT OF QUOTE REQUEST ===
    // This handles both SMS and Email notifications via the central notification service
    try {
      const baseUrl = process.env.VERCEL_URL 
        ? `https://${process.env.VERCEL_URL}` 
        : 'https://h2s-backend.vercel.app';
        
      await fetch(`${baseUrl}/api/notify-management`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'quoteRequest',
          data: {
            customerName: name,
            email: email,
            phone: phone,
            service: package_type,
            details: details
          }
        })
      });
      console.log('[Quote API] Management notification sent');
    } catch (mgmtError) {
      console.error('[Quote API] Management notification failed (non-critical):', mgmtError);
    }

    // Send to GoHighLevel CRM
    if (process.env.GHL_WEBHOOK_URL) {
      try {
        const ghlResponse = await fetch(process.env.GHL_WEBHOOK_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firstName: name.split(' ')[0],
            lastName: name.split(' ').slice(1).join(' ') || name,
            email,
            phone,
            source: 'Website - Custom Quote',
            tags: ['quote-request', (package_type || 'custom').toLowerCase().replace(/\s+/g, '-')],
            customFields: {
              package_type,
              quote_id: quote.quote_id,
              project_details: details,
              quote_date: new Date().toISOString()
            },
            notes: `Custom Quote Request\n\nPackage: ${package_type}\n\nProject Details:\n${details || 'No details provided'}\n\nQuote ID: ${quote.quote_id}`
          })
        });
        
        if (ghlResponse.ok) {
          console.log('[Quote API] GHL contact created successfully');
        } else {
          const errorText = await ghlResponse.text();
          console.error('[Quote API] GHL webhook failed:', errorText);
        }
      } catch (webhookError) {
        console.error('[Quote API] GHL webhook failed:', webhookError.message);
      }
    }

    return res.status(200).json({
      ok: true,
      quote_id: quote.quote_id,
      message: 'Quote request received. We\'ll contact you within 1 hour.',
      crm_event
    });

  } catch (error) {
    console.error('[Quote API] Error:', error.message);
    return res.status(500).json({
      ok: false,
      error: error.message,
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined
    });
  }
}
