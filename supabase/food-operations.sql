-- Run once after setup.sql. Existing inventory rows are preserved.
BEGIN;
ALTER TABLE public.fish ADD COLUMN inventory_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE public."food-storage" ADD COLUMN inventory_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE public.fish ADD CONSTRAINT fish_valid_entry CHECK (
  product IS NOT NULL AND length(btrim(product)) BETWEEN 1 AND 200
  AND "ammount-kg" IS NOT NULL AND "ammount-kg" >= 0 AND "ammount-kg" < 1000000000
  AND date_of_reg IS NOT NULL
) NOT VALID;
ALTER TABLE public."food-storage" ADD CONSTRAINT food_valid_entry CHECK (
  product IS NOT NULL AND length(btrim(product)) BETWEEN 1 AND 200
  AND ammount_kg IS NOT NULL AND ammount_kg >= 0 AND ammount_kg < 1000000000
  AND "date-reg" IS NOT NULL
) NOT VALID;
GRANT INSERT, UPDATE ON public.fish, public."food-storage" TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.worker_profiles TO service_role;
DO $$
DECLARE
  warehouse text;
  sequence_name text;
BEGIN
  FOR sequence_name IN
    SELECT pg_get_serial_sequence(format('%I.%I', table_schema, table_name), column_name)
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('fish', 'food-storage')
  LOOP
    IF sequence_name IS NOT NULL THEN
      EXECUTE format('GRANT USAGE ON SEQUENCE %s TO authenticated', sequence_name);
    END IF;
  END LOOP;
  FOREACH warehouse IN ARRAY ARRAY['fish', 'food-storage'] LOOP
    EXECUTE format('CREATE POLICY inventory_insert_food_workers ON public.%I FOR INSERT TO authenticated WITH CHECK (EXISTS (SELECT 1 FROM public.worker_profiles WHERE user_id = (SELECT auth.uid()) AND role IN (''cook'', ''manager'')))', warehouse);
    EXECUTE format('CREATE POLICY inventory_update_food_workers ON public.%I FOR UPDATE TO authenticated USING (EXISTS (SELECT 1 FROM public.worker_profiles WHERE user_id = (SELECT auth.uid()) AND role IN (''cook'', ''manager''))) WITH CHECK (EXISTS (SELECT 1 FROM public.worker_profiles WHERE user_id = (SELECT auth.uid()) AND role IN (''cook'', ''manager'')))', warehouse);
  END LOOP;
END $$;
COMMIT;
