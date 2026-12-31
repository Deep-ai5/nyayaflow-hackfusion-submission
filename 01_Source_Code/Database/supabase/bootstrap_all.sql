-- NyayaFlow Complete All-in-One Supabase Bootstrap Script
-- Safe & idempotent: paste once in Supabase Dashboard -> SQL Editor -> Run,
-- or let the NyayaFlow Docker container run it automatically when DATABASE_URL is set.

create extension if not exists vector;

-- 1. Core durable records table (PostgREST + SQLite mirror schema)
create table if not exists public.nyayaflow_records (
  record_id text primary key,
  record_type text not null check (
    record_type in (
      'grievance',
      'incident',
      'approval',
      'audit_log',
      'outbox',
      'alert',
      'embedding_cache',
      'category_master',
      'runtime_config',
      'evidence_photo',
      'user_account',
      'citizen_feedback',
      'assistant_conversation'
    )
  ),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists nyayaflow_records_type_idx
  on public.nyayaflow_records (record_type, updated_at desc);

create index if not exists nyayaflow_records_payload_gin_idx
  on public.nyayaflow_records using gin (payload);

-- 2. Historical cases + 1536-dim Gemini pgvector embeddings for semantic RAG
create table if not exists public.nyayaflow_case_history (
  grievance_id text primary key,
  complaint_text text not null,
  category_id text not null,
  category text not null,
  subcategory text not null,
  department_id text not null,
  broad_location_taluka text not null,
  broad_location_locality text not null,
  submission_date date not null,
  resolution_date date,
  status text not null,
  resolution_text text not null,
  citizen_feedback text not null,
  priority text not null,
  sla_days integer not null,
  sensitive boolean not null default false,
  identity_hiding boolean not null default false,
  resolution_actor text not null,
  ai_auto_closed boolean not null default false,
  data_origin text not null,
  resolution_hours numeric,
  embedding vector(1536),
  created_at timestamptz not null default now()
);

create index if not exists nyayaflow_case_history_category_idx
  on public.nyayaflow_case_history (category_id);

create index if not exists nyayaflow_case_history_embedding_idx
  on public.nyayaflow_case_history using hnsw (embedding vector_cosine_ops);

create or replace function public.match_nyayaflow_case_history(
  query_embedding vector(1536),
  match_count int default 5
)
returns table (
  grievance_id text,
  complaint_text text,
  category_id text,
  category text,
  subcategory text,
  department_id text,
  broad_location_taluka text,
  broad_location_locality text,
  status text,
  resolution_text text,
  citizen_feedback text,
  resolution_actor text,
  data_origin text,
  similarity float
)
language sql
stable
as $$
  select
    h.grievance_id,
    h.complaint_text,
    h.category_id,
    h.category,
    h.subcategory,
    h.department_id,
    h.broad_location_taluka,
    h.broad_location_locality,
    h.status,
    h.resolution_text,
    h.citizen_feedback,
    h.resolution_actor,
    h.data_origin,
    1 - (h.embedding <=> query_embedding) as similarity
  from public.nyayaflow_case_history h
  where h.embedding is not null
  order by h.embedding <=> query_embedding
  limit greatest(1, least(match_count, 25));
$$;

-- 3. Monthly RANGE-partitioned grievances ledger
create table if not exists public.nyayaflow_grievances (
  ticket_id text not null,
  trace_id text not null,
  citizen_session_id text not null,
  taluka_id text not null,
  locality text not null,
  category_id text,
  department_id text not null,
  status text not null,
  priority_band text not null,
  priority_score numeric not null default 0,
  sensitive boolean not null default false,
  identity_hiding boolean not null default false,
  policy_decision text not null,
  policy_rule_id text not null,
  normalized_english_query text not null,
  payload jsonb not null,
  embedding vector(1536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (ticket_id, created_at)
) partition by range (created_at);

create table if not exists public.nyayaflow_grievances_2026_12
  partition of public.nyayaflow_grievances
  for values from ('2026-12-01T00:00:00Z') to ('2027-01-01T00:00:00Z');

create table if not exists public.nyayaflow_grievances_2027_01
  partition of public.nyayaflow_grievances
  for values from ('2027-01-01T00:00:00Z') to ('2027-02-01T00:00:00Z');

create table if not exists public.nyayaflow_grievances_2027_02
  partition of public.nyayaflow_grievances
  for values from ('2027-02-01T00:00:00Z') to ('2027-03-01T00:00:00Z');

create table if not exists public.nyayaflow_grievances_default
  partition of public.nyayaflow_grievances default;

create index if not exists nyayaflow_grievances_taluka_status_idx
  on public.nyayaflow_grievances (taluka_id, status, created_at desc);

create index if not exists nyayaflow_grievances_citizen_idx
  on public.nyayaflow_grievances (citizen_session_id, created_at desc);

create index if not exists nyayaflow_grievances_trace_idx
  on public.nyayaflow_grievances (trace_id);

create index if not exists nyayaflow_grievances_embedding_hnsw_idx
  on public.nyayaflow_grievances
  using hnsw (embedding vector_cosine_ops)
  with (m = 16, ef_construction = 64);

create or replace function public.match_recent_taluka_grievances(
  query_embedding vector(1536),
  target_taluka text,
  match_threshold float default 0.78,
  match_count int default 10
)
returns table (
  ticket_id text,
  taluka_id text,
  locality text,
  category_id text,
  normalized_english_query text,
  created_at timestamptz,
  similarity float
)
language sql
stable
as $$
  select
    g.ticket_id,
    g.taluka_id,
    g.locality,
    g.category_id,
    g.normalized_english_query,
    g.created_at,
    1 - (g.embedding <=> query_embedding) as similarity
  from public.nyayaflow_grievances g
  where g.created_at > now() - interval '14 days'
    and lower(g.taluka_id) = lower(target_taluka)
    and g.embedding is not null
    and (1 - (g.embedding <=> query_embedding)) >= match_threshold
  order by g.embedding <=> query_embedding
  limit greatest(1, least(match_count, 50));
$$;

-- 4. Versioned Hot-Reload Policy Store
create table if not exists public.nyayaflow_policy_meta (
  id integer primary key default 1 check (id = 1),
  config_version integer not null default 1,
  categories_json jsonb not null default '[]'::jsonb,
  updated_by text not null default 'SYSTEM',
  updated_at timestamptz not null default now()
);

insert into public.nyayaflow_policy_meta (id, config_version, categories_json)
values (1, 1, '[]'::jsonb)
on conflict (id) do nothing;

-- 5. Atomic Single-Use Officer Approval Gate
create table if not exists public.nyayaflow_approval_requests (
  approval_id text primary key,
  grievance_id text not null,
  proposed_action text not null,
  payload_hash text not null,
  case_version integer not null,
  policy_version integer not null,
  status text not null default 'PENDING' check (status in ('PENDING', 'CONSUMED', 'REJECTED', 'EXPIRED')),
  approver_id text,
  approver_role text,
  consumed_at timestamptz,
  expires_at timestamptz not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists nyayaflow_approval_requests_grv_idx
  on public.nyayaflow_approval_requests (grievance_id, status);

-- 6. Cross-Worker User Accounts & Role Store
create table if not exists public.nyayaflow_users (
  user_id text primary key,
  email text unique not null,
  full_name text not null,
  role text not null check (role in ('CITIZEN', 'JUNIOR_OFFICER', 'OFFICER', 'SUPERVISOR', 'ADMIN')),
  taluka_id text,
  auth_provider text not null default 'local',
  password_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists nyayaflow_users_role_idx
  on public.nyayaflow_users (role);

create index if not exists nyayaflow_records_updated_idx
  on public.nyayaflow_records (updated_at asc, record_id);

create table if not exists public.nyayaflow_leases (
  lease_key text primary key,
  holder_id text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists nyayaflow_leases_expires_idx
  on public.nyayaflow_leases (expires_at);

-- 7. Strict Row Level Security (RLS): server uses service_role; direct client anon/authenticated access is denied
alter table public.nyayaflow_records enable row level security;
alter table public.nyayaflow_case_history enable row level security;
alter table public.nyayaflow_grievances enable row level security;
alter table public.nyayaflow_policy_meta enable row level security;
alter table public.nyayaflow_approval_requests enable row level security;
alter table public.nyayaflow_users enable row level security;
alter table public.nyayaflow_leases enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'nyayaflow_records',
    'nyayaflow_case_history',
    'nyayaflow_grievances',
    'nyayaflow_policy_meta',
    'nyayaflow_approval_requests',
    'nyayaflow_users',
    'nyayaflow_leases'
  ] loop
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = tbl and policyname = 'service_role_all_' || tbl
    ) then
      execute format(
        'create policy %I on public.%I for all to service_role using (true) with check (true)',
        'service_role_all_' || tbl,
        tbl
      );
    end if;

    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = tbl and policyname = 'deny_client_' || tbl
    ) then
      execute format(
        'create policy %I on public.%I for all to anon, authenticated using (false) with check (false)',
        'deny_client_' || tbl,
        tbl
      );
    end if;
  end loop;
end $$;
