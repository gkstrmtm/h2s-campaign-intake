import { createClient } from '@supabase/supabase-js';
import twilio from 'twilio';
import { SMS_TEMPLATES, TWILIO_CONFIG } from './config/notifications.js';
import { isTwilioEnabled } from './_lib/flags.js';

const SMS_COMPLIANCE = {
  maxPerDay: 3,
  allowedHours: { start: 7, end: 21 }
};

function pickDefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v === undefined) continue;
    out[k] = v;
  }
  return out;
}

async function insertSmsLogBestEffort(supabase, props) {
  // Different environments have drifted schemas for h2s_sms_log.
  // We try a few shapes and fall back to the minimal columns.
  const phone = props?.phone || null;
  const message = props?.message || null;
  const status = props?.status || null;
  const provider_message_id = props?.provider_message_id || null;
  const error_message = props?.error_message || null;
  const sent_at = props?.sent_at || null;
  const template_name = props?.template_name || null;
  const job_id = props?.job_id || null;

  const candidates = [
    pickDefined({
      phone,
      message_body: message,
      status,
      provider_message_id,
      error_message,
      sent_at,
      template_name,
      job_id
    }),
    pickDefined({
      phone,
      message: message,
      status,
      provider_message_id,
      error_message,
      sent_at,
      template_name,
      job_id
    }),
    pickDefined({ phone, message_body: message, status, provider_message_id, error_message, sent_at }),
    pickDefined({ phone, message: message, status, error_message, sent_at }),
    pickDefined({ phone, status, error_message })
  ].filter((c) => Object.keys(c).length > 0);

  for (const row of candidates) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const { error } = await supabase.from('h2s_sms_log').insert(row);
      if (!error) return { ok: true };
    } catch {
      // keep trying fallbacks
    }
  }

  return { ok: false };
}

export default async function handler(req, res) {
  // CORS headers
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    const { to, template, template_key, data, job_id = null } = req.body;
    let { message } = req.body;

    // Resolve message from template if not provided
    const key = template_key || template;
    if (!message && key && SMS_TEMPLATES[key] && data) {
      let text = SMS_TEMPLATES[key].message;
      Object.keys(data).forEach(k => {
        text = text.replace(new RegExp(`{${k}}`, 'g'), data[k] || '');
      });
      message = text;
    }

    if (!to || !message) {
      return res.status(400).json({ ok: false, error: 'Missing required fields: to, message (or valid template)' });
    }

    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
      return res.status(500).json({ ok: false, error: 'Missing Supabase credentials' });
    }

    // Initialize Supabase
    const supabase = createClient(supabaseUrl, supabaseKey);

    // Check if user has opted out
    const { data: user } = await supabase
      .from('h2s_users')
      .select('sms_opt_out')
      .eq('phone', to)
      .single();

    if (user?.sms_opt_out) {
      console.log('[Send SMS] User opted out:', to);
      
      // Log as skipped
      await insertSmsLogBestEffort(supabase, {
        phone: to,
        message,
        status: 'skipped',
        template_name: template_key || template || null,
        job_id,
        error_message: 'User opted out'
      });

      return res.status(200).json({ 
        ok: true, 
        skipped: true, 
        reason: 'User opted out from SMS' 
      });
    }

    const enforceTimeWindow = (process.env.SMS_ENFORCE_TIME_WINDOW || '').toLowerCase() === 'true';
    const enforceRateLimit = (process.env.SMS_ENFORCE_RATE_LIMIT || '').toLowerCase() === 'true';

    if (enforceTimeWindow) {
      const estHour = new Date().toLocaleString('en-US', {
        timeZone: 'America/New_York',
        hour: 'numeric',
        hour12: false
      });

      const hour = Number.parseInt(String(estHour), 10);
      if (Number.isFinite(hour)) {
        const start = Number(SMS_COMPLIANCE.allowedHours?.start ?? 7);
        const end = Number(SMS_COMPLIANCE.allowedHours?.end ?? 21);
        if (hour < start || hour >= end) {
          await insertSmsLogBestEffort(supabase, {
            phone: to,
            message,
            status: 'skipped',
            template_name: template_key || template || null,
            job_id,
            error_message: `Outside send window (${start}:00-${end}:00 America/New_York)`
          });

          return res.status(200).json({
            ok: true,
            skipped: true,
            reason: 'outside_send_window',
            window: { start, end, timeZone: 'America/New_York' }
          });
        }
      }
    }

    if (enforceRateLimit) {
      const now = new Date();
      const yyyy = now.toLocaleString('en-CA', { timeZone: 'America/New_York', year: 'numeric' });
      const mm = now.toLocaleString('en-CA', { timeZone: 'America/New_York', month: '2-digit' });
      const dd = now.toLocaleString('en-CA', { timeZone: 'America/New_York', day: '2-digit' });
      const todayStartEstIso = new Date(`${yyyy}-${mm}-${dd}T00:00:00-05:00`).toISOString();

      const maxPerDay = Number(SMS_COMPLIANCE.maxPerDay ?? 3);
      const { data: recent } = await supabase
        .from('h2s_sms_log')
        .select('id')
        .eq('phone', to)
        .eq('status', 'sent')
        .gte('created_at', todayStartEstIso);

      if (Array.isArray(recent) && recent.length >= maxPerDay) {
        await insertSmsLogBestEffort(supabase, {
          phone: to,
          message,
          status: 'skipped',
          template_name: template_key || template || null,
          job_id,
          error_message: `Rate limit: ${maxPerDay} SMS per day exceeded`
        });

        return res.status(200).json({
          ok: true,
          skipped: true,
          reason: 'rate_limit',
          max_per_day: maxPerDay
        });
      }
    }

    // Initialize Twilio client
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const fromPhone = process.env.TWILIO_PHONE_NUMBER || process.env.TWILIO_FROM_NUMBER;
    const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID;
    const useTwilio = isTwilioEnabled(process.env);

    const baseUrl =
      process.env.PUBLIC_BASE_URL ||
      (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : null);
    const statusCallback = baseUrl ? `${String(baseUrl).replace(/\/$/, '')}/api/twilio-status` : null;

    const allowEmailToSmsFallback =
      (process.env.SMS_SENDGRID_FALLBACK || '').toLowerCase() === 'true' ||
      TWILIO_CONFIG?.fallbackToEmail === true;

    // Send via Twilio if enabled and configured
    console.log('[Send SMS] Twilio check:', {
      useTwilio,
      hasAccountSid: !!accountSid,
      hasAuthToken: !!authToken,
      hasFromPhone: !!fromPhone,
      fromPhone
    });

    // Match the legacy h2s backend behavior: when Twilio is not enabled,
    // still succeed (log-only) so upstream flows don't error.
    if (!useTwilio) {
      await insertSmsLogBestEffort(supabase, {
        phone: to,
        message,
        status: 'log_only',
        template_name: template_key || template || null,
        job_id,
        error_message: 'TWILIO_DISABLED'
      });

      return res.status(200).json({
        ok: true,
        method: 'log_only',
        logged: true,
        message: 'SMS logged but Twilio not enabled'
      });
    }

    if (useTwilio && accountSid && authToken && (fromPhone || messagingServiceSid)) {
      try {
        console.log('[Send SMS] Attempting Twilio send...');
        const client = twilio(accountSid, authToken);
        const smsResult = await client.messages.create({
          body: message,
          to: to,
          ...(messagingServiceSid ? { messagingServiceSid } : { from: fromPhone }),
          ...(statusCallback ? { statusCallback } : {})
        });

        console.log('[Send SMS] Twilio SUCCESS:', {
          to,
          template,
          sid: smsResult.sid,
          status: smsResult.status,
          errorCode: smsResult.errorCode,
          errorMessage: smsResult.errorMessage
        });

        // Log success
        await insertSmsLogBestEffort(supabase, {
          phone: to,
          message,
          status: 'sent',
          provider_message_id: smsResult.sid,
          sent_at: new Date().toISOString(),
          template_name: template_key || template || null,
          job_id
        });

        return res.status(200).json({
          ok: true,
          method: 'twilio',
          message_sid: smsResult.sid,
          status: smsResult.status
        });
      } catch (twilioError) {
        console.error('[Send SMS] Twilio ERROR:', {
          message: twilioError.message,
          code: twilioError.code,
          status: twilioError.status,
          moreInfo: twilioError.moreInfo,
          details: twilioError.details
        });
        
        // Log failure with full details
        await insertSmsLogBestEffort(supabase, {
          phone: to,
          message,
          status: 'failed',
          template_name: template_key || template || null,
          job_id,
          error_message: `${twilioError.code || 'twilio_error'}: ${twilioError.message}`
        });

        if (!allowEmailToSmsFallback) {
          return res.status(502).json({
            ok: false,
            error: 'Twilio send failed',
            provider: 'twilio',
            details: twilioError.message,
            note: 'Email-to-SMS fallback is disabled (set SMS_SENDGRID_FALLBACK=true to enable, not recommended)'
          });
        }

        // DO NOT RETURN HERE - optional SendGrid fallback below
        console.log('[Send SMS] Falling back to SendGrid email-to-SMS...');
      }
    }

    if (!useTwilio || !accountSid || !authToken || (!fromPhone && !messagingServiceSid)) {
      if (!allowEmailToSmsFallback) {
        await insertSmsLogBestEffort(supabase, {
          phone: to,
          message,
          status: 'failed',
          template_name: template_key || template || null,
          job_id,
          error_message: 'Twilio not configured'
        });

        return res.status(500).json({
          ok: false,
          error: 'Twilio is not configured for SMS',
          missing_env: [
            ...(useTwilio ? [] : ['USE_TWILIO=true']),
            ...(accountSid ? [] : ['TWILIO_ACCOUNT_SID']),
            ...(authToken ? [] : ['TWILIO_AUTH_TOKEN']),
            ...((fromPhone || messagingServiceSid) ? [] : ['TWILIO_PHONE_NUMBER (or TWILIO_MESSAGING_SERVICE_SID)'])
          ],
          note: 'Set these env vars to enable SMS sending. Email-to-SMS fallback is disabled by default.'
        });
      }
    }

    // Fallback: SendGrid email-to-SMS (disabled by default; unreliable)
    if (!allowEmailToSmsFallback) {
      return res.status(500).json({ ok: false, error: 'No SMS provider configured' });
    }

    const sendgridKey = process.env.SENDGRID_API_KEY;
    if (!sendgridKey) {
      return res.status(500).json({ ok: false, error: 'No SMS provider configured' });
    }

    const gatewayDomain = (process.env.SMS_FALLBACK_GATEWAY_DOMAIN || 'tmomail.net').trim();

    const emailBody = `SMS to ${to}:\n\n${message}`;
    const sendGridResponse = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${sendgridKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        personalizations: [{
          to: [{ email: `${to.replace(/\D/g, '')}@${gatewayDomain}` }]
        }],
        from: { email: 'noreply@home2smart.com', name: 'Home2Smart' },
        subject: 'Message from Home2Smart',
        content: [{ type: 'text/plain', value: emailBody }]
      })
    });

    if (sendGridResponse.ok) {
      console.log('[Send SMS] SendGrid fallback sent:', to);
      
      await insertSmsLogBestEffort(supabase, {
        phone: to,
        message,
        status: 'sent',
        sent_at: new Date().toISOString(),
        template_name: template_key || template || null,
        job_id
      });

      return res.status(200).json({
        ok: true,
        method: 'sendgrid_fallback',
        note: 'Sent via email-to-SMS (limited reliability)'
      });
    }

    const errorText = await sendGridResponse.text();
    console.error('[Send SMS] All methods failed:', errorText);
    
    await insertSmsLogBestEffort(supabase, {
      phone: to,
      message,
      status: 'failed',
      template_name: template_key || template || null,
      job_id,
      error_message: `SendGrid failed: ${errorText}`
    });

    return res.status(500).json({
      ok: false,
      error: 'All SMS methods failed'
    });

  } catch (error) {
    console.error('[Send SMS] Error:', error);
    return res.status(500).json({
      ok: false,
      error: error.message || 'Failed to send SMS'
    });
  }
}
