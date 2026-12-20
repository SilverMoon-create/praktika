-- Run ONCE after food-operations.sql (inventory-delete.sql is independent).
-- Back up inventory first: duplicates are consolidated into one existing UUID.
-- Zero-stock records are retained; the website hides them from every role.
BEGIN;
LOCK TABLE public.fish, public."food-storage" IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  warehouse text;
  date_column text;
  amount_column text;
  invalid_rows boolean;
BEGIN
  FOREACH warehouse IN ARRAY ARRAY['fish', 'food-storage'] LOOP
    date_column := CASE warehouse WHEN 'fish' THEN 'date_of_reg' ELSE 'date-reg' END;
    amount_column := CASE warehouse WHEN 'fish' THEN 'ammount-kg' ELSE 'ammount_kg' END;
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
      RAISE EXCEPTION 'RLS must be enabled on %; review setup.sql first', warehouse;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = warehouse
        AND column_name = date_column AND data_type = 'date'
    ) THEN
      RAISE EXCEPTION '%.% must be a date column; review legacy dates before migration', warehouse, date_column;
    END IF;
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE product IS NULL OR length(btrim(product)) NOT BETWEEN 1 AND 200 OR %I IS NULL OR %I IS NULL OR NOT (%I >= 0 AND %I < 1000000000))',
      warehouse, date_column, amount_column, amount_column, amount_column
    ) INTO invalid_rows;
    IF invalid_rows THEN
      RAISE EXCEPTION 'Invalid legacy rows in %; correct product/date/quantity before migration. No changes were made.', warehouse;
    END IF;

    -- Refuse overflow rather than discard stock or exceed existing constraints.
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I GROUP BY lower(btrim(product)), %I HAVING sum(%I::numeric) >= 1000000000)',
      warehouse, date_column, amount_column
    ) INTO invalid_rows;
    IF invalid_rows THEN
      RAISE EXCEPTION 'Consolidated quantity exceeds the inventory limit in %; review duplicates first', warehouse;
    END IF;

    -- Keep one deterministic UUID/name and its other metadata. No new IDs are made.
    EXECUTE format(
      'WITH totals AS (SELECT inventory_id, first_value(inventory_id) OVER stock AS keep_id, sum(%I::numeric) OVER stock AS total FROM public.%I WINDOW stock AS (PARTITION BY lower(btrim(product)), %I ORDER BY inventory_id ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)) UPDATE public.%I AS item SET %I = totals.total FROM totals WHERE item.inventory_id = totals.inventory_id AND totals.inventory_id = totals.keep_id',
      amount_column, warehouse, date_column, warehouse, amount_column
    );
    EXECUTE format(
      'WITH duplicates AS (SELECT inventory_id, row_number() OVER (PARTITION BY lower(btrim(product)), %I ORDER BY inventory_id) AS position FROM public.%I) DELETE FROM public.%I AS item USING duplicates WHERE item.inventory_id = duplicates.inventory_id AND duplicates.position > 1',
      date_column, warehouse, warehouse
    );
    EXECUTE format(
      'CREATE UNIQUE INDEX %I ON public.%I (lower(btrim(product)), %I)',
      CASE warehouse WHEN 'fish' THEN 'fish_product_date_unique' ELSE 'food_product_date_unique' END,
      warehouse, date_column
    );
  END LOOP;
END $$;

-- A single UPSERT adds stock atomically, including simultaneous requests.
-- SECURITY INVOKER deliberately keeps table grants AND worker RLS in force.
CREATE FUNCTION public.add_inventory(
  warehouse text, product_name text, registration_date date, quantity numeric
) RETURNS TABLE (inventory_id uuid)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  date_column text;
  amount_column text;
BEGIN
  IF warehouse IS NULL OR warehouse NOT IN ('fish', 'food-storage') THEN
    RAISE EXCEPTION 'Unknown inventory' USING ERRCODE = '22023';
  END IF;
  IF product_name IS NULL OR length(btrim(product_name)) NOT BETWEEN 1 AND 200
    OR registration_date IS NULL OR NOT isfinite(registration_date)
    OR quantity IS NULL OR NOT (quantity >= 0 AND quantity < 1000000000) THEN
    RAISE EXCEPTION 'Invalid inventory entry' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.worker_profiles
    WHERE user_id = (SELECT auth.uid()) AND role IN ('cook', 'manager')
  ) THEN
    RAISE EXCEPTION 'Only cooks and managers can add inventory' USING ERRCODE = '42501';
  END IF;
  date_column := CASE warehouse WHEN 'fish' THEN 'date_of_reg' ELSE 'date-reg' END;
  amount_column := CASE warehouse WHEN 'fish' THEN 'ammount-kg' ELSE 'ammount_kg' END;
  RETURN QUERY EXECUTE format(
    'INSERT INTO public.%I AS item (product, %I, %I) VALUES (btrim($1), $2, $3) ON CONFLICT (lower(btrim(product)), %I) DO UPDATE SET %I = item.%I + EXCLUDED.%I RETURNING item.inventory_id',
    warehouse, date_column, amount_column, date_column, amount_column, amount_column, amount_column
  ) USING product_name, registration_date, quantity;
END $$;
REVOKE ALL ON FUNCTION public.add_inventory(text, text, date, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_inventory(text, text, date, numeric) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
