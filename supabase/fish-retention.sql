-- Run as the trusted database owner after food-operations.sql.
-- Existing fish receive a full seven-day grace period from migration time.
BEGIN;
ALTER TABLE public.fish ADD COLUMN inserted_at timestamptz NOT NULL DEFAULT statement_timestamp();
CREATE INDEX fish_inserted_at_idx ON public.fish (inserted_at);

-- The server clock, not browser-supplied input or editable registration date,
-- defines the age. Updates and additive UPSERTs never extend shelf life.
CREATE FUNCTION public.enforce_fish_insertion_time() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.inserted_at := statement_timestamp();
  ELSE
    NEW.inserted_at := OLD.inserted_at;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.enforce_fish_insertion_time() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER fish_insertion_time BEFORE INSERT OR UPDATE ON public.fish
FOR EACH ROW EXECUTE FUNCTION public.enforce_fish_insertion_time();

-- Only the trusted scheduler/database owner may run the cleanup.
CREATE FUNCTION public.purge_expired_fish() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE deleted_count bigint;
BEGIN
  DELETE FROM public.fish
  WHERE inserted_at <= statement_timestamp() - interval '168 hours';
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END $$;
REVOKE ALL ON FUNCTION public.purge_expired_fish() FROM PUBLIC, anon, authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
