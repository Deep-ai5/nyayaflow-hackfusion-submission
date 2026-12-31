-- PostgreSQL 13+. Record the top-level transaction, including for writes in
-- savepoints. A reader can then ask which commits its previous snapshot missed.
-- Existing rows load at startup. Only changes after that need a transaction ID.
ALTER TABLE public.nyayaflow_records ADD COLUMN IF NOT EXISTS sync_xid xid8;

CREATE OR REPLACE FUNCTION public.nyayaflow_mark_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.sync_xid := pg_current_xact_id();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS nyayaflow_mark_change ON public.nyayaflow_records;
CREATE TRIGGER nyayaflow_mark_change BEFORE INSERT OR UPDATE ON public.nyayaflow_records
  FOR EACH ROW EXECUTE FUNCTION public.nyayaflow_mark_change();

CREATE INDEX IF NOT EXISTS nyayaflow_sync_xid ON public.nyayaflow_records (sync_xid);
