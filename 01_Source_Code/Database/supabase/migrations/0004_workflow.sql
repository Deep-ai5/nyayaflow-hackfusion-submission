-- submission_key is a one-way digest scoped to the authenticated account.
CREATE UNIQUE INDEX IF NOT EXISTS nyayaflow_submission_key
  ON public.nyayaflow_records ((payload->>'submission_key'))
  WHERE record_type='grievance' AND payload->>'submission_key' IS NOT NULL;
