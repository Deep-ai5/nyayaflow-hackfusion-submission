-- NyayaFlow durable persistence & pgvector semantic memory schema for Supabase (PostgreSQL).
-- Runtime writes use the server-only Supabase service-role key through PostgREST.
-- Browser clients never receive the service-role key; RLS stays enabled on all tables.

create extension if not exists vector;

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
      'user_account'
    )
  ),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists nyayaflow_records_type_idx
  on public.nyayaflow_records (record_type, updated_at desc);

create index if not exists nyayaflow_records_payload_gin_idx
  on public.nyayaflow_records using gin (payload);

-- Historical cases with pgvector dense embeddings (1536-dim Gemini embeddings) for vector RAG.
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

-- Vector similarity RPC for Supabase pgvector semantic retrieval (PostgREST /rpc/match_nyayaflow_case_history)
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

-- RLS is enabled for client safety. The server service-role key bypasses these policies;
-- browser clients must never receive the service-role key.
alter table public.nyayaflow_records enable row level security;
alter table public.nyayaflow_case_history enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_records' and policyname = 'service_role_all_nyayaflow_records'
  ) then
    create policy service_role_all_nyayaflow_records
      on public.nyayaflow_records for all to service_role using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_records' and policyname = 'deny_client_nyayaflow_records'
  ) then
    create policy deny_client_nyayaflow_records
      on public.nyayaflow_records for all to anon, authenticated using (false) with check (false);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_case_history' and policyname = 'service_role_all_nyayaflow_case_history'
  ) then
    create policy service_role_all_nyayaflow_case_history
      on public.nyayaflow_case_history for all to service_role using (true) with check (true);
  end if;

  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'nyayaflow_case_history' and policyname = 'deny_client_nyayaflow_case_history'
  ) then
    create policy deny_client_nyayaflow_case_history
      on public.nyayaflow_case_history for all to anon, authenticated using (false) with check (false);
  end if;
end $$;

comment on table public.nyayaflow_records is
  'NyayaFlow durable runtime records (grievances, incidents, approvals, audit logs, outbox, alerts, cached vectors).';
comment on table public.nyayaflow_case_history is
  'Synthetic HackFusion historical corpus + pgvector embeddings for semantic RAG retrieval.';
