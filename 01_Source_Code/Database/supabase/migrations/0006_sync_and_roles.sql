-- NyayaFlow Schema Check Constraint Upgrade for Background Sync & Junior Officer Role
-- Safe & idempotent: upgrades existing Supabase/PostgreSQL databases cleanly.

ALTER TABLE public.nyayaflow_records
  DROP CONSTRAINT IF EXISTS nyayaflow_records_record_type_check;

ALTER TABLE public.nyayaflow_records
  ADD CONSTRAINT nyayaflow_records_record_type_check CHECK (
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
  );

ALTER TABLE public.nyayaflow_users
  DROP CONSTRAINT IF EXISTS nyayaflow_users_role_check;

ALTER TABLE public.nyayaflow_users
  ADD CONSTRAINT nyayaflow_users_role_check CHECK (
    role in ('CITIZEN', 'JUNIOR_OFFICER', 'OFFICER', 'SUPERVISOR', 'ADMIN')
  );
