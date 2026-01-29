import sgMail from '@sendgrid/mail';
import { createClient } from '@supabase/supabase-js';

function getSupabaseClient() {
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing Supabase credentials (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)');
  }

  return createClient(supabaseUrl, supabaseKey);
}

// Helper function to render template with data
function renderTemplate(template, data) {
  let rendered = template;
  Object.keys(data).forEach(key => {
    const regex = new RegExp(`{${key}}`, 'g');
    rendered = rendered.replace(regex, data[key] || '');
  });
  return rendered;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { template_key, data, to_email, order_id, user_id } = req.body;

  if (!template_key || !data || !to_email) {
    return res.status(400).json({ 
      error: 'Missing required fields: template_key, data, to_email' 
    });
  }

  const emailEnabled = process.env.SENDGRID_ENABLED !== 'false';
  const fromEmail = process.env.SENDGRID_FROM_EMAIL || 'noreply@home2smart.com';
  const replyToEmail = process.env.SENDGRID_REPLY_TO_EMAIL || fromEmail;

  if (process.env.SENDGRID_API_KEY) {
    sgMail.setApiKey(process.env.SENDGRID_API_KEY);
  }

  let emailRecord = null;

  try {
    const supabase = getSupabaseClient();

    // Check if user has opted out of emails
    if (user_id) {
      const { data: userData } = await supabase
        .from('h2s_users')
        .select('email_unsubscribed')
        .eq('id', user_id)
        .single();

      if (userData?.email_unsubscribed) {
        console.log(`User ${user_id} has unsubscribed from emails`);
        return res.json({ 
          ok: true, 
          skipped: true, 
          reason: 'user_unsubscribed' 
        });
      }
    }

    // Fetch template from database
    const { data: template, error: templateError } = await supabase
      .from('h2s_email_templates')
      .select('*')
      .eq('template_key', template_key)
      .eq('is_active', true)
      .single();

    if (templateError || !template) {
      console.error('Template not found:', template_key);
      return res.status(404).json({ error: `Template ${template_key} not found` });
    }

    // Render template with data
    const subject = renderTemplate(template.subject, data);
    const htmlBody = renderTemplate(template.html_body, data);
    const textBody = renderTemplate(template.text_body, data);

    // Log email to database BEFORE sending
    const { data: insertedEmail, error: logError } = await supabase
      .from('email_messages')
      .insert({
        to_email,
        from_email: fromEmail,
        subject,
        html_body: htmlBody,
        text_body: textBody,
        message_type: template_key,
        order_id,
        user_id,
        status: emailEnabled ? 'pending' : 'disabled'
      })
      .select()
      .single();

    emailRecord = insertedEmail || null;

    if (logError) {
      console.error('Error logging email:', logError);
    }

    // Send email if enabled
    if (emailEnabled) {
      if (!process.env.SENDGRID_API_KEY) {
        return res.status(500).json({
          ok: false,
          error: 'SendGrid is not configured (missing SENDGRID_API_KEY)',
          missing_env: ['SENDGRID_API_KEY'],
          optional_env: ['SENDGRID_FROM_EMAIL', 'SENDGRID_ENABLED'],
          how_to_fix: [
            'Create a SendGrid API key in SendGrid: Settings → API Keys (Mail Send permission).',
            'Add it to your environment as SENDGRID_API_KEY (local: .env.local; prod: Vercel env vars).'
          ]
        });
      }

      const msg = {
        to: to_email,
        from: fromEmail,
        replyTo: replyToEmail,
        subject,
        text: textBody,
        html: htmlBody,
      };

      const sendResult = await sgMail.send(msg);
      const messageId = sendResult[0]?.headers?.['x-message-id'];

      // Update email record with SendGrid message ID and success status
      if (emailRecord?.id) {
        await supabase
          .from('email_messages')
          .update({
            message_id: messageId,
            status: 'sent',
            sent_at: new Date().toISOString()
          })
          .eq('id', emailRecord.id);
      }

      // Update order last_email_sent_at if order_id provided
      if (order_id) {
        await supabase
          .from('h2s_orders')
          .update({
            last_email_sent_at: new Date().toISOString(),
            last_email_type: template_key
          })
          .eq('id', order_id);
      }

      console.log(`✅ Email sent via ${template_key} to ${to_email}`);
      return res.json({ 
        ok: true, 
        message_id: messageId,
        template_key,
        to: to_email 
      });
    }

    console.log(`📧 Email queued (disabled): ${template_key} to ${to_email}`);
    return res.json({ 
      ok: true, 
      queued: true, 
      message: 'Email logged but not sent (SENDGRID_ENABLED=false)' 
    });

  } catch (error) {
    console.error('Error sending email:', error);

    // Log error to database
    try {
      if (emailRecord?.id) {
        const supabase = getSupabaseClient();
        await supabase
          .from('email_messages')
          .update({
            status: 'failed',
            error_message: error.message
          })
          .eq('id', emailRecord.id);
      }
    } catch (logErr) {
      console.error('Error logging email failure:', logErr);
    }

    return res.status(500).json({ 
      error: 'Failed to send email', 
      details: error.message 
    });
  }
}
