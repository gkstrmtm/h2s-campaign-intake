import Busboy from 'busboy';
import crypto from 'crypto';
import { applyCors } from './_lib/cors.js';
import { requireCrmDevAuth } from './_lib/auth.js';
import { getSupabaseServiceClient } from './_lib/supabase.js';

export const config = {
  api: {
    bodyParser: false
  }
};

function safeText(v, max = 500) {
  const s = v == null ? '' : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

function safeFilename(name) {
  const base = String(name || 'file')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return base || 'file';
}

function guessKind({ kind, filename, contentType }) {
  const k = String(kind || '').trim().toLowerCase();
  if (k === 'image' || k === 'file' || k === 'pdf') return k;
  const ct = String(contentType || '').toLowerCase();
  if (ct.startsWith('image/')) return 'image';
  const fn = String(filename || '').toLowerCase();
  if (fn.endsWith('.pdf')) return 'pdf';
  return 'file';
}

function encodePath(p) {
  return String(p || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

async function parseMultipart(req) {
  return await new Promise((resolve, reject) => {
    const bb = Busboy({
      headers: req.headers,
      limits: {
        fields: 40,
        fieldSize: 128 * 1024,
        files: 1,
        fileSize: 20 * 1024 * 1024
      }
    });

    const fields = {};
    let fileInfo = null;

    bb.on('field', (name, val) => {
      fields[String(name)] = val;
    });

    bb.on('file', (_name, stream, info) => {
      const filename = info?.filename || 'upload.bin';
      const mimeType = info?.mimeType || info?.mimetype || 'application/octet-stream';

      const chunks = [];
      let size = 0;

      stream.on('data', (buf) => {
        size += buf.length;
        chunks.push(buf);
      });

      stream.on('limit', () => {
        reject(new Error('File too large'));
      });

      stream.on('end', () => {
        fileInfo = {
          filename,
          mimeType,
          sizeBytes: size,
          buffer: Buffer.concat(chunks)
        };
      });
    });

    bb.on('error', reject);
    bb.on('finish', () => resolve({ fields, fileInfo }));

    req.pipe(bb);
  });
}

export default async function handler(req, res) {
  applyCors(req, res, { methods: 'POST,OPTIONS' });
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const auth = requireCrmDevAuth(req);
  if (!auth?.ok) return res.status(auth?.status || 401).json({ ok: false, error: auth?.error || 'Unauthorized' });

  try {
    const ct = String(req.headers['content-type'] || '').toLowerCase();
    if (!ct.includes('multipart/form-data')) {
      return res.status(400).json({ ok: false, error: 'Expected multipart/form-data' });
    }

    const { fields, fileInfo } = await parseMultipart(req);
    if (!fileInfo || !fileInfo.buffer || !fileInfo.buffer.length) {
      return res.status(400).json({ ok: false, error: 'Missing file' });
    }

    const bucket = String(process.env.SUPABASE_LIBRARY_BUCKET || 'crm-library').trim() || 'crm-library';

    const name = safeText(fields?.name || '', 200).trim() || safeText(fileInfo.filename, 200).trim();
    const notes = safeText(fields?.notes || '', 500).trim() || null;

    const kind = guessKind({
      kind: fields?.kind,
      filename: fileInfo.filename,
      contentType: fileInfo.mimeType
    });

    const rand = crypto.randomBytes(6).toString('hex');
    const ts = Date.now();
    const filename = safeFilename(fileInfo.filename);
    const path = `library/${kind}/${ts}_${rand}_${filename}`;

    const supabase = getSupabaseServiceClient();

    const { error: upErr } = await supabase.storage
      .from(bucket)
      .upload(path, fileInfo.buffer, {
        contentType: fileInfo.mimeType || 'application/octet-stream',
        upsert: false
      });

    if (upErr) {
      return res.status(500).json({
        ok: false,
        error:
          String(upErr?.message || upErr) +
          ` (Supabase Storage bucket: ${bucket}; ensure it exists and allows uploads)`
      });
    }

    const supabaseUrl = String(process.env.SUPABASE_URL || '').trim();
    const publicUrl = supabaseUrl
      ? `${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/${encodeURIComponent(bucket)}/${encodePath(path)}`
      : null;

    if (!publicUrl) {
      return res.status(500).json({ ok: false, error: 'Missing SUPABASE_URL' });
    }

    const now = new Date().toISOString();
    const value = {
      url: publicUrl,
      content_type: fileInfo.mimeType || null,
      notes,
      bucket,
      path,
      size_bytes: fileInfo.sizeBytes
    };

    const { data, error: dbErr } = await supabase
      .from('crm_brand_resources')
      .insert({ kind, name, value, is_active: true, created_at: now, updated_at: now })
      .select('resource_id, kind, name, value, is_active, created_at, updated_at')
      .single();

    if (dbErr) throw dbErr;

    return res.status(200).json({ ok: true, resource: data });
  } catch (err) {
    const msg = String(err?.message || err);
    const status = msg.toLowerCase().includes('too large') ? 413 : 500;
    return res.status(status).json({ ok: false, error: msg });
  }
}
