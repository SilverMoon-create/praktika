import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const sql = await readFile(new URL('../supabase/fish-retention.sql', import.meta.url), 'utf8');

test('fish expires after seven elapsed days; timestamps cannot be extended by browser writes', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated;
      CREATE TABLE public.fish (id integer PRIMARY KEY, product text, date_of_reg date, amount numeric);
      CREATE TABLE public."food-storage" (id integer PRIMARY KEY);
      INSERT INTO public.fish VALUES (1, 'Existing fish', '2000-01-01', 1);
      INSERT INTO public."food-storage" VALUES (1);
    `);
    await db.exec(sql);
    assert.equal((await db.query('SELECT public.purge_expired_fish() AS count')).rows[0].count, 0);
    await db.exec(`GRANT SELECT, INSERT, UPDATE ON public.fish TO authenticated;
      SET ROLE authenticated;
      INSERT INTO public.fish VALUES (2, 'New fish', '2000-01-01', 1, '2000-01-01');
      RESET ROLE;`);
    assert.equal((await db.query("SELECT inserted_at > now() - interval '1 minute' AS recent FROM public.fish WHERE id = 2")).rows[0].recent, true);
    const initial = (await db.query('SELECT inserted_at::text AS time FROM public.fish WHERE id = 2')).rows[0].time;
    await db.exec("SET ROLE authenticated; UPDATE public.fish SET inserted_at = '2100-01-01', amount = 4 WHERE id = 2; RESET ROLE;");
    assert.equal((await db.query('SELECT inserted_at::text AS time FROM public.fish WHERE id = 2')).rows[0].time, initial);
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`SET ROLE ${role};`);
      await assert.rejects(db.query('SELECT public.purge_expired_fish()'), { code: '42501' });
      await db.exec('RESET ROLE;');
    }
    // Simulate age as the database owner; client writes cannot do this.
    await db.exec(`ALTER TABLE public.fish DISABLE TRIGGER fish_insertion_time;
      UPDATE public.fish SET inserted_at = statement_timestamp() - interval '168 hours 1 minute' WHERE id = 1;
      UPDATE public.fish SET inserted_at = statement_timestamp() - interval '167 hours 59 minutes' WHERE id = 2;
      ALTER TABLE public.fish ENABLE TRIGGER fish_insertion_time;`);
    assert.equal((await db.query('SELECT public.purge_expired_fish() AS count')).rows[0].count, 1);
    assert.deepEqual((await db.query('SELECT id FROM public.fish')).rows, [{ id: 2 }]);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM public."food-storage"')).rows[0].count, 1);
    assert.equal((await db.query('SELECT public.purge_expired_fish() AS count')).rows[0].count, 0);
  } finally { await db.close(); }
});
