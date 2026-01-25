import fs from 'node:fs/promises';

function sanitizeValue(rawValue) {
  let value = String(rawValue ?? '');
  const trimmed = value.trim();

  const hasDoubleQuotes = trimmed.startsWith('"') && trimmed.endsWith('"');
  const hasSingleQuotes = trimmed.startsWith("'") && trimmed.endsWith("'");

  if (hasDoubleQuotes || hasSingleQuotes) {
    value = trimmed.slice(1, -1);
  } else {
    value = trimmed;
  }

  // Vercel CLI can sometimes materialize embedded newlines as literal escape sequences.
  // These break tokens/URLs when left in place.
  value = value.replace(/\\r\\n/g, '');
  value = value.replace(/\\n/g, '');
  value = value.replace(/\\r/g, '');

  // Final trim after stripping escaped newlines.
  value = value.trim();

  // Re-wrap using double-quotes if it originally had quotes.
  if (hasDoubleQuotes || hasSingleQuotes) {
    return `"${value}"`;
  }
  return value;
}

async function main() {
  const filePath = '.env.local';
  const raw = await fs.readFile(filePath, 'utf8');
  // Normalize line endings and handle stray carriage returns.
  const normalized = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');

  let changed = 0;
  const out = lines.map((line) => {
    if (!line) return line;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return line;

    const eq = line.indexOf('=');
    if (eq <= 0) return line;

    const key = line.slice(0, eq).trim();
    const valueRaw = line.slice(eq + 1);

    const valueSanitized = sanitizeValue(valueRaw);
    const nextLine = `${key}=${valueSanitized}`;
    if (nextLine !== line) changed += 1;
    return nextLine;
  });

  if (changed === 0) {
    console.log('[env:sanitize] .env.local unchanged');
    return;
  }

  await fs.writeFile(filePath, out.join('\n'), 'utf8');
  console.log(`[env:sanitize] Updated .env.local (${changed} line(s) sanitized)`);
}

main().catch((e) => {
  console.error('[env:sanitize] Error:', e?.message || e);
  process.exitCode = 1;
});
