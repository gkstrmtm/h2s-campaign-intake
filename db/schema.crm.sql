-- CRM + Marketing Automation schema (Supabase / Postgres)
-- Run in Supabase SQL editor.
-- Uses new tables prefixed with crm_* to avoid colliding with existing lead-intake tables.

create extension if not exists pgcrypto;

-- 1) Core contact profile (CRM)
create table if not exists public.crm_contacts (
  contact_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  first_name text,
  last_name text,
  email text,
  phone_e164 text,

  lifecycle_stage text not null default 'lead', -- lead | customer | repeat_customer (extend as needed)
  sources jsonb not null default '[]'::jsonb,

  sms_marketing_opt_in boolean not null default false,
  sms_marketing_opt_in_at timestamptz,
  sms_marketing_opt_in_source text,
  sms_opt_out boolean not null default false,
  sms_opt_out_at timestamptz,

  email_marketing_opt_in boolean not null default false,
  email_marketing_opt_in_at timestamptz,
  email_marketing_opt_in_source text,
  email_unsubscribed boolean not null default false,
  email_unsubscribed_at timestamptz,

  attributes jsonb not null default '{}'::jsonb
);

create unique index if not exists crm_contacts_email_uq on public.crm_contacts (lower(email)) where email is not null;
create unique index if not exists crm_contacts_phone_uq on public.crm_contacts (phone_e164) where phone_e164 is not null;
create index if not exists crm_contacts_lifecycle_idx on public.crm_contacts (lifecycle_stage);

-- 2) Tags + categories
create table if not exists public.crm_tags (
  tag_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  unique_key text not null
);
create unique index if not exists crm_tags_unique_key_uq on public.crm_tags (unique_key);

create table if not exists public.crm_contact_tags (
  contact_id uuid not null references public.crm_contacts(contact_id) on delete cascade,
  tag_id uuid not null references public.crm_tags(tag_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (contact_id, tag_id)
);
create index if not exists crm_contact_tags_tag_idx on public.crm_contact_tags (tag_id);

create table if not exists public.crm_categories (
  category_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  unique_key text not null
);
create unique index if not exists crm_categories_unique_key_uq on public.crm_categories (unique_key);

create table if not exists public.crm_contact_categories (
  contact_id uuid not null references public.crm_contacts(contact_id) on delete cascade,
  category_id uuid not null references public.crm_categories(category_id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (contact_id, category_id)
);

-- 3) Behavior/events (single unified stream)
create table if not exists public.crm_events (
  event_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  occurred_at timestamptz not null default now(),

  contact_id uuid references public.crm_contacts(contact_id) on delete set null,
  event_type text not null, -- lead_created | tag_added | form_submission | purchase_completed | link_clicked | message_opened | inactivity
  source text,

  idempotency_key text,
  payload jsonb not null default '{}'::jsonb
);
create unique index if not exists crm_events_idem_uq on public.crm_events (idempotency_key) where idempotency_key is not null;
create index if not exists crm_events_contact_idx on public.crm_events (contact_id, occurred_at desc);
create index if not exists crm_events_type_time_idx on public.crm_events (event_type, occurred_at desc);

-- 4) Template management (centralized, versioned)
create table if not exists public.crm_template_sets (
  template_set_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  name text not null,
  kind text not null, -- 'campaign' | 'one_off'
  category text,
  description text,
  is_active boolean not null default true
);

create table if not exists public.crm_template_versions (
  template_version_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  template_set_id uuid not null references public.crm_template_sets(template_set_id) on delete cascade,
  version_number int not null,

  channel text not null, -- sms | email

  subject text, -- email only
  text_body text,
  html_body text,

  variables jsonb not null default '[]'::jsonb,
  is_active boolean not null default true
);
create unique index if not exists crm_template_versions_uq on public.crm_template_versions (template_set_id, version_number);
create index if not exists crm_template_versions_set_idx on public.crm_template_versions (template_set_id);

-- 5) Campaign system
create table if not exists public.crm_campaigns (
  campaign_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  name text not null,
  status text not null default 'draft', -- draft | active | paused | archived

  triggers jsonb not null default '[]'::jsonb, -- e.g. [{"event_type":"lead_created"}, ...]
  targeting jsonb not null default '{}'::jsonb, -- e.g. {"required_tags":[...],"lifecycle_stages":[...]}

  settings jsonb not null default '{}'::jsonb
);
create index if not exists crm_campaigns_status_idx on public.crm_campaigns (status);

create table if not exists public.crm_campaign_steps (
  campaign_step_id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.crm_campaigns(campaign_id) on delete cascade,

  step_index int not null,
  name text,

  channel text not null, -- sms | email

  template_version_id uuid references public.crm_template_versions(template_version_id) on delete set null,

  -- Scheduling
  schedule_mode text not null default 'relative', -- instant | at_datetime | relative
  send_at timestamptz, -- for at_datetime
  delay_seconds int, -- for relative

  -- Conditional logic placeholder (for IF/THEN branching)
  condition jsonb not null default '{}'::jsonb,

  is_active boolean not null default true
);
create unique index if not exists crm_campaign_steps_order_uq on public.crm_campaign_steps (campaign_id, step_index);

create table if not exists public.crm_campaign_enrollments (
  enrollment_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  campaign_id uuid not null references public.crm_campaigns(campaign_id) on delete cascade,
  contact_id uuid not null references public.crm_contacts(contact_id) on delete cascade,

  status text not null default 'active', -- active | paused | completed | exited
  enrolled_at timestamptz not null default now(),
  last_event_id uuid references public.crm_events(event_id) on delete set null,
  current_step_index int not null default 0
);
create unique index if not exists crm_campaign_enrollments_uq on public.crm_campaign_enrollments (campaign_id, contact_id);
create index if not exists crm_campaign_enrollments_contact_idx on public.crm_campaign_enrollments (contact_id, updated_at desc);

-- 6) Messaging outbox + history
create table if not exists public.crm_message_outbox (
  outbox_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  contact_id uuid not null references public.crm_contacts(contact_id) on delete cascade,
  campaign_id uuid references public.crm_campaigns(campaign_id) on delete set null,
  campaign_step_id uuid references public.crm_campaign_steps(campaign_step_id) on delete set null,
  enrollment_id uuid references public.crm_campaign_enrollments(enrollment_id) on delete set null,

  channel text not null, -- sms | email

  to_phone_e164 text,
  to_email text,

  -- Rendered payload (immutable for audit/repro)
  subject text,
  text_body text,
  html_body text,

  scheduled_at timestamptz not null,
  status text not null default 'queued', -- queued | sending | sent | delivered | opened | clicked | failed | skipped
  attempts int not null default 0,
  last_error text,

  provider text,
  provider_message_id text,

  idempotency_key text
);
create unique index if not exists crm_outbox_idem_uq on public.crm_message_outbox (idempotency_key) where idempotency_key is not null;
create index if not exists crm_outbox_due_idx on public.crm_message_outbox (status, scheduled_at);
create index if not exists crm_outbox_contact_idx on public.crm_message_outbox (contact_id, created_at desc);
create index if not exists crm_outbox_provider_msg_idx on public.crm_message_outbox (provider_message_id) where provider_message_id is not null;

create table if not exists public.crm_message_events (
  message_event_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  outbox_id uuid references public.crm_message_outbox(outbox_id) on delete cascade,
  contact_id uuid references public.crm_contacts(contact_id) on delete set null,

  event_type text not null, -- sent | delivered | opened | clicked | failed
  provider text,
  provider_payload jsonb not null default '{}'::jsonb
);
create index if not exists crm_message_events_outbox_idx on public.crm_message_events (outbox_id, created_at desc);

-- 7) Resource / Brand Library
create table if not exists public.crm_brand_resources (
  resource_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  kind text not null, -- logo | color | font | link | cta | legal_footer
  name text not null,
  value jsonb not null default '{}'::jsonb,
  is_active boolean not null default true
);

-- 8) Audit log
create table if not exists public.crm_audit_log (
  audit_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  actor_type text, -- api_key | user | system
  actor_id text,

  action text not null,
  entity_type text,
  entity_id text,

  ip text,
  user_agent text,
  details jsonb not null default '{}'::jsonb
);

-- 9) AI recommendations (explainable)
create table if not exists public.crm_ai_recommendations (
  recommendation_id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),

  contact_id uuid not null references public.crm_contacts(contact_id) on delete cascade,

  model text,
  pii_mode text not null default 'redact',

  recommendations jsonb not null default '[]'::jsonb,
  source_context jsonb not null default '{}'::jsonb
);

create index if not exists crm_ai_recommendations_contact_idx on public.crm_ai_recommendations (contact_id, created_at desc);
