-- NyayaFlow Multi-Worker & Multi-Replica Reliability Migration
-- Safe & idempotent: safe to run multiple times across PgBouncer, Railway Postgres, and Supabase.

-- 1. Fast incremental delta index for cross-replica state synchronization
create index if not exists nyayaflow_records_updated_idx
  on public.nyayaflow_records (updated_at asc, record_id);

-- 2. Distributed lease table for singleton cluster tasks across Railway/container replicas
-- (e.g. Telegram getUpdates poller lease, startup seeding mutex, SLA sweep)
create table if not exists public.nyayaflow_leases (
  lease_key text primary key,
  holder_id text not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists nyayaflow_leases_expires_idx
  on public.nyayaflow_leases (expires_at);

-- 3. Strict Row Level Security (RLS) matching migrations 0001 & 0002
alter table public.nyayaflow_leases enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_leases' and policyname = 'service_role_all_nyayaflow_leases'
  ) then
    execute 'create policy service_role_all_nyayaflow_leases on public.nyayaflow_leases for all to service_role using (true) with check (true)';
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_leases' and policyname = 'deny_client_nyayaflow_leases'
  ) then
    execute 'create policy deny_client_nyayaflow_leases on public.nyayaflow_leases for all to anon, authenticated using (false) with check (false)';
  end if;
end $$;
