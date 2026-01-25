import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const SRC_PATH = "/tmp/h2s-backend.env";
const DST_PATH = path.join(ROOT, ".env.local");

const WANT_KEYS = [
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_PHONE_NUMBER",
  "TWILIO_FROM_NUMBER",
  "TWILIO_MESSAGING_SERVICE_SID",
  "TWILIO_ENABLED",
  "USE_TWILIO",
];

function parseEnvFile(text) {
  /** @type {Map<string, string>} */
  const kv = new Map();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const idx = line.indexOf("=");
    if (idx === -1) continue;

    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();

    // Vercel env pull typically uses unquoted or double-quoted values.
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      value = value.slice(1, -1);
    }

    kv.set(key, value);
  }

  return kv;
}

function maskValue(key, value) {
  if (!value) return "";
  if (key.includes("TOKEN")) return "[REDACTED]";
  if (key.endsWith("_SID") && value.length >= 6) return `${value.slice(0, 2)}...${value.slice(-4)}`;
  if (key.includes("PHONE") || key.includes("FROM")) {
    const digits = value.replace(/\D/g, "");
    return digits ? `...${digits.slice(-4)}` : "...";
  }
  return value;
}

function upsertEnvLines(existingText, updates) {
  const lines = existingText.split(/\r?\n/);
  const out = [];
  const seen = new Set();

  for (const line of lines) {
    if (line.trim().startsWith("#") || !line.includes("=")) {
      out.push(line);
      continue;
    }

    const key = line.split("=", 1)[0].trim();
    if (updates.has(key)) {
      if (seen.has(key)) continue;
      const v = updates.get(key);
      out.push(`${key}="${v}"`);
      seen.add(key);
      continue;
    }

    out.push(line);
  }

  for (const [key, value] of updates.entries()) {
    if (!seen.has(key)) out.push(`${key}="${value}"`);
  }

  // Normalize trailing newline
  return out.join("\n").replace(/\n*$/, "\n");
}

if (!fs.existsSync(SRC_PATH)) {
  console.error(`Missing ${SRC_PATH}. Pull it first (already done in our flow).`);
  process.exit(1);
}

const srcText = fs.readFileSync(SRC_PATH, "utf8");
const src = parseEnvFile(srcText);

/** @type {Map<string, string>} */
const picked = new Map();
for (const key of WANT_KEYS) {
  const value = src.get(key);
  if (value) picked.set(key, value);
}

if (!picked.get("TWILIO_ACCOUNT_SID") || !picked.get("TWILIO_AUTH_TOKEN")) {
  console.error("h2s-backend env missing TWILIO credentials (ACCOUNT_SID/AUTH_TOKEN)");
  process.exit(1);
}

if (
  !picked.get("TWILIO_PHONE_NUMBER") &&
  !picked.get("TWILIO_FROM_NUMBER") &&
  !picked.get("TWILIO_MESSAGING_SERVICE_SID")
) {
  console.error("h2s-backend env missing Twilio sender info (phone/from/messaging service)");
  process.exit(1);
}

picked.set("USE_TWILIO", picked.get("USE_TWILIO") ?? "true");
picked.set("TWILIO_ENABLED", picked.get("TWILIO_ENABLED") ?? "true");

const dstExisting = fs.existsSync(DST_PATH) ? fs.readFileSync(DST_PATH, "utf8") : "";
const merged = upsertEnvLines(dstExisting, picked);
fs.writeFileSync(DST_PATH, merged, "utf8");

const masked = {};
for (const [k, v] of picked.entries()) masked[k] = maskValue(k, v);

console.log("twilio_env_merged_keys:", Array.from(picked.keys()).sort().join(","));
console.log("twilio_env_masked:", masked);
