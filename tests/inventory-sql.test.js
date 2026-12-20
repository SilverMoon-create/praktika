import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test, { after, before } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

let db;
const cook = '11111111-1111-4111-8111-111111111111';
const manager = '22222222-2222-4222-8222-222222222222';
const admin = '33333333-3333-4333-8333-333333333333';
const migration = await readFile(new URL('../supabase/inventory-aggregation.sql', import.meta.url), 'utf8');

before(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE TABLE public.accounts (id bigint, password text);
    CREATE TABLE public.fish (id bigserial PRIMARY KEY, product text, date_of_reg date, "ammount-kg" numeric);
    CREATE TABLE public."food-storage" (id bigserial PRIMARY KEY, product text, "date-reg" date, ammount_kg numeric);
    INSERT INTO auth.users VALUES ('${cook}'), ('${manager}'), ('${admin}');
  `);
  for (const file of ['setup.sql', 'food-operations.sql', 'inventory-delete.sql']) {
    await db.exec(await readFile(new URL(`../supabase/${file}`, import.meta.url), 'utf8'));
  }
  await db.exec(`
    INSERT INTO public.worker_profiles VALUES ('${cook}', 'cook'), ('${manager}', 'manager'), ('${admin}', 'admin');
    INSERT INTO public.fish (product, date_of_reg, "ammount-kg") VALUES
      ('Тунец', '2026-12-15', 2.5), (' тунец ', '2026-12-15', 3.5),
      ('Тунец', '2026-12-16', 1), ('Нулевой остаток', '2026-12-15', 0);
    INSERT INTO public."food-storage" (product, "date-reg", ammount_kg) VALUES
      ('Лайм', '2026-12-15', 0.1), (' лайм ', '2026-12-15', 0.2);
  `);
  await db.exec(migration);
});

after(async () => { await db?.close(); });

async function asWorker(id, action) {
  await db.exec(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${id}', true);`);
  try { return await action(); }
  finally { await db.exec('ROLLBACK;'); }
}

function add(warehouse, product, date, amount) {
  return db.query('SELECT * FROM public.add_inventory($1, $2, $3, $4)', [warehouse, product, date, amount]);
}

test('inventory migration consolidates existing names by trimmed case-insensitive product and day', async () => {
  const fish = await db.query('SELECT product, date_of_reg::text AS date, "ammount-kg"::text AS amount FROM public.fish ORDER BY date_of_reg, product');
  assert.equal(fish.rows.length, 3);
  assert.equal(fish.rows.find(row => row.date === '2026-12-15' && row.amount !== '0').amount, '6.0');
  assert.equal(fish.rows.find(row => row.date === '2026-12-16').amount, '1');
  assert.equal(fish.rows.find(row => row.product === 'Нулевой остаток').amount, '0');
  const food = await db.query('SELECT ammount_kg::text AS amount FROM public."food-storage"');
  assert.deepEqual(food.rows, [{ amount: '0.3' }]);
});

test('cook and manager RPC additions accumulate decimals, share UUID, isolate day and warehouse', async () => {
  for (const role of [cook, manager]) {
    await asWorker(role, async () => {
      const first = await add('fish', 'Креветка', '2026-12-18', 0.1);
      const second = await add('fish', ' креветка ', '2026-12-18', 0.2);
      assert.equal(first.rows[0].inventory_id, second.rows[0].inventory_id);
      const otherDay = await add('fish', 'Креветка', '2026-12-19', 2);
      const otherWarehouse = await add('food-storage', 'Креветка', '2026-12-18', 4);
      assert.notEqual(first.rows[0].inventory_id, otherDay.rows[0].inventory_id);
      assert.notEqual(first.rows[0].inventory_id, otherWarehouse.rows[0].inventory_id);
      const result = await db.query('SELECT "ammount-kg"::text AS amount FROM public.fish WHERE inventory_id = $1', [first.rows[0].inventory_id]);
      assert.deepEqual(result.rows, [{ amount: '0.3' }]);
    });
  }
});

test('queued simultaneous additions use one atomic UPSERT and retain all quantities', async () => {
  await asWorker(cook, async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => add('fish', 'Устрицы', '2026-12-18', 0.25)));
    assert.equal(new Set(results.map(result => result.rows[0].inventory_id)).size, 1);
    const result = await db.query('SELECT "ammount-kg"::text AS amount FROM public.fish WHERE product = $1', ['Устрицы']);
    assert.deepEqual(result.rows, [{ amount: '3.00' }]);
  });
});

test('RLS allows zero replacement, rejects duplicate edits and retains manual deletion', async () => {
  await asWorker(manager, async () => {
    const first = await add('food-storage', 'Авокадо', '2026-12-18', 3);
    const id = first.rows[0].inventory_id;
    await db.query('UPDATE public."food-storage" SET ammount_kg = 0 WHERE inventory_id = $1', [id]);
    assert.equal((await db.query('SELECT * FROM public."food-storage" WHERE inventory_id = $1 AND ammount_kg > 0', [id])).rows.length, 0);
    const replenished = await add('food-storage', 'Авокадо', '2026-12-18', 2);
    assert.equal(replenished.rows[0].inventory_id, id);
    const deleted = await db.query('DELETE FROM public."food-storage" WHERE inventory_id = $1 RETURNING inventory_id', [id]);
    assert.deepEqual(deleted.rows, [{ inventory_id: id }]);
  });
  await asWorker(cook, async () => {
    await add('fish', 'Краб', '2026-12-18', 1);
    await add('fish', 'Лобстер', '2026-12-18', 1);
    await assert.rejects(db.exec("UPDATE public.fish SET product = 'краб' WHERE product = 'Лобстер'"), { code: '23505' });
  });
});

test('RPC and direct writes remain unavailable to admin, unknown profiles and anonymous visitors', async () => {
  for (const id of [admin, '44444444-4444-4444-8444-444444444444']) {
    await asWorker(id, async () => {
      await assert.rejects(add('fish', 'Краб', '2026-12-18', 1), { code: '42501' });
    });
    await asWorker(id, async () => {
      await assert.rejects(db.exec("INSERT INTO public.fish (product, date_of_reg, \"ammount-kg\") VALUES ('Краб', '2026-12-18', 1)"), { code: '42501' });
    });
    await asWorker(id, async () => {
      const updated = await db.query('UPDATE public.fish SET "ammount-kg" = 9 RETURNING inventory_id');
      const deleted = await db.query('DELETE FROM public.fish RETURNING inventory_id');
      assert.equal(updated.rows.length, 0);
      assert.equal(deleted.rows.length, 0);
    });
  }
  await db.exec('BEGIN; SET LOCAL ROLE anon;');
  try { await assert.rejects(add('fish', 'Краб', '2026-12-18', 1), { code: '42501' }); }
  finally { await db.exec('ROLLBACK;'); }
  const functionSettings = await db.query("SELECT prosecdef, proconfig FROM pg_proc WHERE oid = 'public.add_inventory(text,text,date,numeric)'::regprocedure");
  assert.equal(functionSettings.rows[0].prosecdef, false);
  assert.deepEqual(functionSettings.rows[0].proconfig, ['search_path=pg_catalog']);
});

test('migration rolls back earlier consolidation when later legacy data is invalid', async () => {
  const legacy = new PGlite();
  try {
    await legacy.exec(`
      CREATE TABLE public.fish (inventory_id uuid DEFAULT gen_random_uuid(), product text, date_of_reg date, "ammount-kg" numeric);
      CREATE TABLE public."food-storage" (inventory_id uuid DEFAULT gen_random_uuid(), product text, "date-reg" date, ammount_kg numeric);
      ALTER TABLE public.fish ENABLE ROW LEVEL SECURITY;
      ALTER TABLE public."food-storage" ENABLE ROW LEVEL SECURITY;
      INSERT INTO public.fish (product, date_of_reg, "ammount-kg") VALUES ('Тунец', '2026-12-18', 1), ('тунец', '2026-12-18', 2);
      INSERT INTO public."food-storage" (product, "date-reg", ammount_kg) VALUES (' ', '2026-12-18', 1);
    `);
    const before = (await legacy.query('SELECT * FROM public.fish ORDER BY inventory_id')).rows;
    await assert.rejects(legacy.exec(migration), /Invalid legacy rows/);
    await legacy.exec('ROLLBACK;');
    assert.deepEqual((await legacy.query('SELECT * FROM public.fish ORDER BY inventory_id')).rows, before);
    assert.equal((await legacy.query("SELECT to_regclass('public.fish_product_date_unique') AS index")).rows[0].index, null);
    await legacy.exec('ALTER TABLE public.fish DROP COLUMN inventory_id;');
    await assert.rejects(legacy.exec(migration), /Run food-operations.sql first/);
    await legacy.exec('ROLLBACK;');
    await legacy.exec('ALTER TABLE public.fish ADD COLUMN inventory_id uuid DEFAULT gen_random_uuid(); ALTER TABLE public.fish ALTER COLUMN date_of_reg TYPE text;');
    await assert.rejects(legacy.exec(migration), /must be a date column/);
    await legacy.exec('ROLLBACK;');
  } finally { await legacy.close(); }
});

test('RPC rejects invalid input and overflow without corrupting quantities', async () => {
  for (const input of [
    ['accounts', 'Краб', '2026-12-18', 1], ['fish', ' ', '2026-12-18', 1],
    ['fish', 'Краб', '2026-12-18', -1], ['fish', 'Краб', '2026-12-18', 'NaN'],
    ['fish', 'Краб', 'infinity', 1], ['fish', 'Краб', '2026-12-18', 1e9],
  ]) {
    await asWorker(cook, async () => { await assert.rejects(add(...input), { code: '22023' }); });
  }
  await asWorker(cook, async () => {
    await add('fish', 'Краб', '2026-12-18', 999999999);
    await assert.rejects(add('fish', 'Краб', '2026-12-18', 1), { code: '23514' });
  });
});
