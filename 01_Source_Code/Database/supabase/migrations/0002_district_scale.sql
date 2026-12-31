-- NyayaFlow District-Scale Partitioned PostgreSQL 16 + pgvector Schema
-- Compatible with Railway PostgreSQL 16 + PgBouncer and Supabase Postgres.
-- Safe to run multiple times (fully idempotent).

create extension if not exists vector;

-- 1. Monthly RANGE-partitioned grievances ledger (keeps 14-day duplicate HNSW scans fast across 1M+ rows)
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

-- 2. Scoped 14-day Taluka HNSW duplicate search RPC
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

-- 3. Versioned Hot-Reload Policy Store (Zero-Reboot Admin Edits across 36 workers)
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

-- 4. Atomic Single-Use Officer Approval Gate (Prevents multi-worker replay / race conditions)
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

-- 5. Cross-Worker User Accounts & Role Store
create table if not exists public.nyayaflow_users (
  user_id text primary key,
  email text unique not null,
  full_name text not null,
  role text not null check (role in ('CITIZEN', 'OFFICER', 'SUPERVISOR', 'ADMIN')),
  taluka_id text,
  auth_provider text not null default 'local',
  password_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists nyayaflow_users_role_idx
  on public.nyayaflow_users (role);

alter table public.nyayaflow_grievances enable row level security;
alter table public.nyayaflow_policy_meta enable row level security;
alter table public.nyayaflow_approval_requests enable row level security;
alter table public.nyayaflow_users enable row level security;

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'nyayaflow_grievances',
    'nyayaflow_policy_meta',
    'nyayaflow_approval_requests',
    'nyayaflow_users'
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
