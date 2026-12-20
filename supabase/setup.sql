-- Review this one-time setup in the Supabase SQL Editor before running it.
-- It changes grants and RLS only; it does not delete application data or Auth users.
BEGIN;

-- Do not silently coexist with unknown policy rules or an earlier profile design.
DO $$
BEGIN
  IF to_regclass('public.accounts') IS NULL
    OR to_regclass('public."food-storage"') IS NULL
    OR to_regclass('public.fish') IS NULL THEN
    RAISE EXCEPTION 'Expected legacy inventory tables are missing';
  END IF;

  IF to_regclass('public.worker_profiles') IS NOT NULL THEN
    RAISE EXCEPTION 'public.worker_profiles already exists; review its schema and policies manually before migration';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('accounts', 'food-storage', 'fish', 'worker_profiles')
  ) THEN
    RAISE EXCEPTION 'Existing RLS policies found on an affected table; no changes were made'
      USING HINT = 'Audit the listed policies, then use a reviewed migration rather than layering this setup over them.';
  END IF;
END $$;

-- Legacy account credentials are never an application identity source.
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.accounts FORCE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.accounts FROM PUBLIC, anon, authenticated;
-- Table revocation does not remove old column grants, so revoke every current column too.
DO $$
DECLARE
  column_name text;
BEGIN
  FOR column_name IN
    SELECT columns.column_name
    FROM information_schema.columns AS columns
    WHERE columns.table_schema = 'public' AND columns.table_name = 'accounts'
  LOOP
    EXECUTE format(
      'REVOKE ALL PRIVILEGES (%I) ON TABLE public.accounts FROM PUBLIC, anon, authenticated',
      column_name
    );
  END LOOP;
END $$;

CREATE TABLE public.worker_profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('cook', 'manager', 'admin'))
);

ALTER TABLE public.worker_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_profiles FORCE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.worker_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.worker_profiles TO authenticated;
CREATE POLICY worker_profiles_select_self
  ON public.worker_profiles
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

-- The browser UI is intentionally read-only for every recognized worker role.
ALTER TABLE public."food-storage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."food-storage" FORCE ROW LEVEL SECURITY;
ALTER TABLE public.fish ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fish FORCE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public."food-storage", public.fish FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public."food-storage", public.fish TO authenticated;

CREATE POLICY food_storage_read_workers
  ON public."food-storage"
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.worker_profiles
      WHERE user_id = (SELECT auth.uid())
        AND role IN ('cook', 'manager', 'admin')
    )
  );

CREATE POLICY fish_read_workers
  ON public.fish
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.worker_profiles
      WHERE user_id = (SELECT auth.uid())
        AND role IN ('cook', 'manager', 'admin')
    )
  );

COMMIT;
