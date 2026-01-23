-- Ecosystem/legacy tables referenced by existing Vercel API endpoints.
-- Safe to run multiple times (uses IF NOT EXISTS and ADD COLUMN IF NOT EXISTS).

create extension if not exists pgcrypto;

-- Leads intake
create table if not exists public.leads (
  lead_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  first_name text,
  last_name text,
  email text,
  phone text,
  phone_e164 text,
  zip text,

  intent text,

  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,

  landing_path text,
  referrer text,

  funnel_state_json text,

  resume_token text,
  idempotency_key text,

  status text,
  last_seen_at timestamptz,

  sms_marketing_opt_in boolean,
  email_marketing_opt_in boolean,
  marketing_opt_in_at timestamptz,
  marketing_opt_in_source text,
  consent_version text
);

-- If this table already existed, ensure columns referenced by indexes/handlers exist.
alter table if exists public.leads add column if not exists created_at timestamptz default now();
alter table if exists public.leads add column if not exists updated_at timestamptz default now();
alter table if exists public.leads add column if not exists resume_token text;
alter table if exists public.leads add column if not exists idempotency_key text;
alter table if exists public.leads add column if not exists funnel_state_json text;
alter table if exists public.leads add column if not exists intent text;

create unique index if not exists leads_resume_token_uidx on public.leads (resume_token) where resume_token is not null;
create unique index if not exists leads_idempotency_key_uidx on public.leads (idempotency_key) where idempotency_key is not null;

-- PostgREST / supabase-js upsert uses `on_conflict=<columns>` inference.
-- In practice, partial unique indexes are not always inferred as conflict targets.
-- These non-partial unique indexes allow multiple NULLs and are safe.
create unique index if not exists leads_resume_token_uq on public.leads (resume_token);
create unique index if not exists leads_idempotency_key_uq on public.leads (idempotency_key);
create index if not exists leads_created_at_idx on public.leads (created_at desc);
create index if not exists leads_phone_idx on public.leads (phone);
create index if not exists leads_email_idx on public.leads (email);

-- Guide/resources (optional but used when DB-backed guides enabled)
create table if not exists public.resources (
  resource_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  title text not null,
  pillar text,
  priority int not null default 0,
  status text not null default 'active',
  content_json jsonb
);

alter table if exists public.resources add column if not exists created_at timestamptz default now();
alter table if exists public.resources add column if not exists updated_at timestamptz default now();
alter table if exists public.resources add column if not exists status text;
alter table if exists public.resources add column if not exists pillar text;

create index if not exists resources_status_idx on public.resources (status);
create index if not exists resources_pillar_idx on public.resources (pillar);

create table if not exists public.lead_resource_deliveries (
  delivery_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  lead_id uuid not null references public.leads(lead_id) on delete cascade,
  resource_id uuid not null references public.resources(resource_id) on delete cascade,

  channel text not null,
  intent text,
  delivered_at timestamptz not null default now(),

  unique (lead_id, resource_id, channel)
);

alter table if exists public.lead_resource_deliveries add column if not exists created_at timestamptz default now();
alter table if exists public.lead_resource_deliveries add column if not exists delivered_at timestamptz;

create index if not exists lead_resource_deliveries_lead_idx on public.lead_resource_deliveries (lead_id, delivered_at desc);

-- SMS consent tracking
create table if not exists public.sms_consents (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  phone text not null,
  phone_raw text,
  name text,
  email text,

  consent_type text not null,
  consented_at timestamptz not null default now(),
  source text,
  is_active boolean not null default true
);

alter table if exists public.sms_consents add column if not exists created_at timestamptz default now();
alter table if exists public.sms_consents add column if not exists updated_at timestamptz default now();

create index if not exists sms_consents_phone_idx on public.sms_consents (phone);

-- Legacy users + messaging logs used by send-sms/send-email
create table if not exists public.h2s_users (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  email text,
  phone text,

  first_name text,
  last_name text,

  sms_opt_out boolean not null default false,
  email_unsubscribed boolean not null default false
);

alter table if exists public.h2s_users add column if not exists created_at timestamptz default now();
alter table if exists public.h2s_users add column if not exists updated_at timestamptz default now();

create index if not exists h2s_users_phone_idx on public.h2s_users (phone);
create index if not exists h2s_users_email_idx on public.h2s_users (email);

create table if not exists public.h2s_sms_log (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  user_id uuid references public.h2s_users(id) on delete set null,
  phone text,

  message_body text,
  provider_message_id text,

  status text,
  error_message text,

  sent_at timestamptz
);

alter table if exists public.h2s_sms_log add column if not exists created_at timestamptz default now();
alter table if exists public.h2s_sms_log add column if not exists sent_at timestamptz;

create index if not exists h2s_sms_log_phone_idx on public.h2s_sms_log (phone, created_at desc);

create table if not exists public.h2s_email_templates (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  template_key text not null,
  name text,

  subject text,
  html_body text,
  text_body text,

  is_active boolean not null default true
);

alter table if exists public.h2s_email_templates add column if not exists created_at timestamptz default now();
alter table if exists public.h2s_email_templates add column if not exists updated_at timestamptz default now();

create unique index if not exists h2s_email_templates_template_key_uidx on public.h2s_email_templates (template_key);

create table if not exists public.email_messages (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  user_id uuid references public.h2s_users(id) on delete set null,
  order_id uuid,

  to_email text not null,
  from_email text,
  reply_to text,

  subject text,
  html_body text,
  text_body text,

  message_type text,

  status text not null default 'queued',
  provider_message_id text,
  error_message text,

  sent_at timestamptz
);

alter table if exists public.email_messages add column if not exists created_at timestamptz default now();
alter table if exists public.email_messages add column if not exists sent_at timestamptz;

create index if not exists email_messages_to_email_idx on public.email_messages (to_email, created_at desc);
create index if not exists email_messages_status_idx on public.email_messages (status);

create table if not exists public.h2s_orders (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  user_id uuid references public.h2s_users(id) on delete set null,

  last_email_sent_at timestamptz,
  last_email_type text
);

alter table if exists public.h2s_orders add column if not exists created_at timestamptz default now();
alter table if exists public.h2s_orders add column if not exists updated_at timestamptz default now();

create index if not exists h2s_orders_user_idx on public.h2s_orders (user_id, created_at desc);

-- Quote requests
create table if not exists public.h2s_quote_requests (
  quote_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  customer_name text,
  customer_email text,
  customer_phone text,

  package_type text,
  project_details text,

  source text,
  status text not null default 'new'
);

alter table if exists public.h2s_quote_requests add column if not exists created_at timestamptz default now();
alter table if exists public.h2s_quote_requests add column if not exists updated_at timestamptz default now();

create index if not exists h2s_quote_requests_created_at_idx on public.h2s_quote_requests (created_at desc);
create index if not exists h2s_quote_requests_status_idx on public.h2s_quote_requests (status);
