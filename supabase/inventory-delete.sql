-- Run once in Supabase SQL Editor AFTER food-operations.sql.
-- Enables deletion of individual inventory rows by cooks and managers only.
BEGIN;
DO $$
DECLARE warehouse text;
BEGIN
  FOREACH warehouse IN ARRAY ARRAY['fish', 'food-storage'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = warehouse AND column_name = 'inventory_id'
    ) THEN
      RAISE EXCEPTION 'Run food-operations.sql first: %.inventory_id is missing', warehouse;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = warehouse AND c.relrowsecurity
    ) THEN
      RAISE EXCEPTION 'RLS must be enabled on % before enabling deletion', warehouse;
    END IF;
    EXECUTE format(
      'CREATE POLICY inventory_delete_food_workers ON public.%I FOR DELETE TO authenticated USING (EXISTS (SELECT 1 FROM public.worker_profiles WHERE user_id = (SELECT auth.uid()) AND role IN (''cook'', ''manager'')))',
      warehouse
    );
  END LOOP;
END $$;
GRANT DELETE ON public.fish, public."food-storage" TO authenticated;
COMMIT;
