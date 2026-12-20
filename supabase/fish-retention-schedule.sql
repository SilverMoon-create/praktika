-- Enable the Supabase Cron (pg_cron) extension in Dashboard first.
-- Run as the trusted database owner AFTER fish-retention.sql.
-- This schedules permanent deletion, but does not call cleanup immediately.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'Enable Supabase Cron (pg_cron) in Dashboard before scheduling cleanup';
  END IF;
  IF to_regprocedure('public.purge_expired_fish()') IS NULL THEN
    RAISE EXCEPTION 'Run fish-retention.sql first';
  END IF;
END $$;
-- Named scheduling updates an existing job owned by this database user.
SELECT cron.schedule('marea-fish-seven-days', '* * * * *', 'SELECT public.purge_expired_fish();');
COMMIT;
