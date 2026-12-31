-- NyayaFlow | Reference for a fresh local database. Startup creates this schema automatically.
-- Canonical DDL: Backend/src/db/persistence.ts. No user data or installation step required.

CREATE TABLE IF NOT EXISTS nyayaflow_records (
  record_id TEXT PRIMARY KEY,
  record_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nyayaflow_records_type
  ON nyayaflow_records (record_type, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nyayaflow_submission_key
  ON nyayaflow_records (json_extract(payload,'$.submission_key')) WHERE record_type='grievance';
CREATE TABLE IF NOT EXISTS nyayaflow_sync_outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL UNIQUE,
  record_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  op TEXT NOT NULL DEFAULT 'UPSERT',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_nyayaflow_sync_outbox_retry
  ON nyayaflow_sync_outbox (next_retry_at, seq);
-- Pending pre-upgrade writes must also pass the original PostgreSQL CHECK.
UPDATE nyayaflow_sync_outbox SET record_type = 'runtime_config'
  WHERE record_type = 'forum_post' AND record_id GLOB 'FRM-*';
CREATE TABLE IF NOT EXISTS nyayaflow_jobs (
  job_id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_run_at TEXT NOT NULL,
  locked_until TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nyayaflow_jobs_due
  ON nyayaflow_jobs (status, next_run_at);
