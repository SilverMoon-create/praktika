import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';

class MemoryStorage {
  #values = new Map();

  getItem(key) {
    return this.#values.has(key) ? this.#values.get(key) : null;
  }

  setItem(key, value) {
    this.#values.set(key, String(value));
  }

  removeItem(key) {
    this.#values.delete(key);
  }

  entries() {
    return [...this.#values.entries()];
  }
}

const originalFetch = globalThis.fetch;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
let storage;
let requests;
let responder;

function setStorage(value) {
  storage = value;
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    writable: true,
    value
  });
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function session(accessToken = 'access-token', refreshToken = 'refresh-token', expiresAt = Date.now() / 1000 + 3600) {
  storage.setItem('marea.worker.session', JSON.stringify({
    access_token: accessToken,
    refresh_token: refreshToken,
    expires_at: expiresAt
  }));
}

const userId = '11111111-1111-4111-8111-111111111111';
const { getInventory, getWorker, rolePaths, signIn, signOut } = await import('../shared/js/auth.js');

beforeEach(() => {
  setStorage(new MemoryStorage());
  requests = [];
  responder = () => {
    throw new Error('Unexpected request');
  };
  globalThis.fetch = async (url, options) => {
    const request = { url: new URL(url), options };
    requests.push(request);
    return responder(request);
  };
});

after(() => {
  globalThis.fetch = originalFetch;
  if (originalStorage) Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
  else delete globalThis.sessionStorage;
});

test('signIn uses Auth, stores only a session, and trusts worker_profiles role', async () => {
  responder = ({ url, options }) => {
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'password');
      assert.deepEqual(JSON.parse(options.body), { email: 'cook@example.test', password: 'secret' });
      return response(200, { access_token: 'a', refresh_token: 'r', expires_at: 2_000_000_000 });
    }
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId, user_metadata: { role: 'admin' } });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'cook' }]);
    throw new Error(`Unexpected path ${url.pathname}`);
  };

  assert.deepEqual(await signIn(' cook@example.test ', 'secret'), {
    user: { id: userId, user_metadata: { role: 'admin' } },
    role: 'cook'
  });
  assert.equal(requests.length, 3);
  assert.equal(requests[1].options.headers.Authorization, 'Bearer a');
  assert.equal(requests[2].url.search, `?user_id=eq.${userId}&select=role`);
  assert.deepEqual(storage.entries(), [[
    'marea.worker.session',
    JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_at: 2_000_000_000 })
  ]]);
});

test('getWorker never falls back to user metadata or legacy accounts.job', async () => {
  session();
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') {
      return response(200, { id: userId, user_metadata: { role: 'admin' }, job: 3 });
    }
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'not-a-role' }]);
    throw new Error(`Unexpected path ${url.pathname}`);
  };

  assert.equal(await getWorker(), null);
  assert.deepEqual(storage.entries(), []);
  assert.deepEqual(requests.map(({ url }) => url.pathname), ['/auth/v1/user', '/rest/v1/worker_profiles']);
});

test('getWorker refreshes an expired session before validating identity and role', async () => {
  session('old-access', 'old-refresh', Date.now() / 1000 - 1);
  responder = ({ url, options }) => {
    if (url.pathname === '/auth/v1/token') {
      assert.equal(url.searchParams.get('grant_type'), 'refresh_token');
      assert.deepEqual(JSON.parse(options.body), { refresh_token: 'old-refresh' });
      return response(200, { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 });
    }
    if (url.pathname === '/auth/v1/user') {
      assert.equal(options.headers.Authorization, 'Bearer new-access');
      return response(200, { id: userId });
    }
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'manager' }]);
    throw new Error(`Unexpected path ${url.pathname}`);
  };

  assert.deepEqual(await getWorker(), { user: { id: userId }, role: 'manager' });
  assert.equal(JSON.parse(storage.entries()[0][1]).access_token, 'new-access');
});

test('authentication failures and network failures fail closed', async () => {
  session();
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(401, { message: 'expired' });
    throw new Error(`Unexpected path ${url.pathname}`);
  };
  assert.equal(await getWorker(), null);
  assert.deepEqual(storage.entries(), []);

  session();
  responder = () => {
    throw new TypeError('offline');
  };
  assert.equal(await getWorker(), null);
});

test('getInventory accepts only the two read-only inventory tables', async () => {
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'admin' }]);
    if (url.pathname === '/rest/v1/fish') return response(200, [{ id: 4, product: 'salmon' }]);
    throw new Error(`Unexpected path ${url.pathname}`);
  };
  session();

  assert.deepEqual(await getInventory('fish'), [{ id: 4, product: 'salmon' }]);
  for (const table of ['accounts', 'toString', 'constructor', '__proto__']) {
    const requestCount = requests.length;
    await assert.rejects(() => getInventory(table), /Неизвестный склад/);
    assert.equal(requests.length, requestCount);
  }
  assert.equal(requests.filter(({ url }) => url.pathname === '/rest/v1/accounts').length, 0);
});

test('signOut clears the local session even when logout cannot reach Supabase', async () => {
  session();
  responder = () => {
    throw new TypeError('offline');
  };

  await signOut();
  assert.deepEqual(storage.entries(), []);
});

test('role paths cover exactly the recognized roles', () => {
  assert.deepEqual(rolePaths, {
    cook: '/pages/workers/cook/index.html',
    manager: '/pages/workers/manager/index.html',
    admin: '/pages/workers/admin/index.html'
  });
});

const { saveInventory, deleteInventory } = await import('../shared/js/auth.js');

test('inventory deletion targets exactly one UUID and uses the worker session', async () => {
  session();
  let role = 'cook';
  responder = ({ url, options }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role }]);
    assert.equal(options.method, 'DELETE');
    assert.equal(options.headers.Authorization, 'Bearer access-token');
    assert.equal(options.headers.Prefer, 'return=representation');
    assert.equal(url.searchParams.get('inventory_id'), `eq.${userId}`);
    assert.equal(url.searchParams.get('select'), 'inventory_id');
    assert.equal(options.body, undefined);
    return response(200, [{ inventory_id: userId }]);
  };
  await deleteInventory('fish', userId);
  role = 'manager';
  await deleteInventory('food-storage', userId);
  role = 'admin';
  await assert.rejects(deleteInventory('fish', userId), /только повар и менеджер/);
  assert.equal(requests.filter(r => r.options.method === 'DELETE').length, 2);
});

test('inventory deletion rejects invalid targets and missing authorization before DELETE', async () => {
  for (const id of [null, undefined, '', '1', '1&inventory_id=not.is.null']) {
    await assert.rejects(deleteInventory('fish', id), /идентификатор/);
  }
  for (const table of ['accounts', 'constructor', '__proto__']) {
    await assert.rejects(deleteInventory(table, userId), /Неизвестный склад/);
  }
  await assert.rejects(deleteInventory('fish', userId), /только повар и менеджер/);
  assert.equal(requests.length, 0);
});

test('inventory deletion does not claim success for RLS-hidden, absent or failed rows', async () => {
  session();
  let result = response(200, []);
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'manager' }]);
    return result;
  };
  for (const body of [[], null, [{ inventory_id: 'wrong-id' }], [{ inventory_id: userId }, { inventory_id: userId }]]) {
    result = response(200, body);
    await assert.rejects(deleteInventory('fish', userId), /не подтверждено/);
  }
  result = response(403, { code: '42501' });
  await assert.rejects(deleteInventory('fish', userId), { status: 403 });
});
test('inventory writes map fields, use stable IDs, and require a food worker role', async () => {
  session();
  let role = 'cook';
  responder = ({ url, options }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role }]);
    if (options.method === 'PATCH') assert.equal(options.headers.Prefer, 'return=representation');
    return response(200, [{ inventory_id: userId }]);
  };
  const item = { product: ' Тунец ', date: '2026-12-15', amount: 2.5 };
  await saveInventory('fish', item);
  assert.equal(requests.at(-1).options.method, 'POST');
  assert.equal(requests.at(-1).url.pathname, '/rest/v1/rpc/add_inventory');
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { warehouse: 'fish', product_name: 'Тунец', registration_date: item.date, quantity: 2.5 });
  await saveInventory('food-storage', item, userId);
  assert.equal(requests.at(-1).options.method, 'PATCH');
  assert.equal(requests.at(-1).url.searchParams.get('inventory_id'), `eq.${userId}`);
  assert.deepEqual(JSON.parse(requests.at(-1).options.body), { product: 'Тунец', 'date-reg': item.date, ammount_kg: 2.5 });
  role = 'admin';
  await assert.rejects(saveInventory('fish', item), /только повар и менеджер/);
});
test('inventory validation rejects invalid fields, missing rows, and injection IDs', async () => {
  const valid = { product: 'Тунец', date: '2026-12-15', amount: 0 };
  for (const change of [{ product: ' ' }, { amount: -1 }, { amount: Infinity }, { date: '2026-02-30' }]) {
    await assert.rejects(saveInventory('fish', { ...valid, ...change }));
  }
  await assert.rejects(saveInventory('fish', valid, '1&other=eq.x'));
  assert.equal(requests.length, 0);
  session();
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'manager' }]);
    return response(200, []);
  };
  await assert.rejects(saveInventory('fish', valid, userId), /не сохранена/);
});

test('inventory reads hide numeric and serialized zero stock for both warehouses', async () => {
  session();
  for (const [table, field] of [['fish', 'ammount-kg'], ['food-storage', 'ammount_kg']]) {
    responder = ({ url }) => {
      if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
      if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'admin' }]);
      return response(200, [
        { product: 'Ноль', [field]: 0 }, { product: 'Ноль строкой', [field]: '0.000' },
        { product: 'Остаток', [field]: 0.25 }, { product: 'Старые данные', [field]: null },
      ]);
    };
    assert.deepEqual((await getInventory(table)).map(row => row.product), ['Остаток', 'Старые данные']);
  }
});

test('inventory additions require the RPC migration and never fall back to unsafe inserts', async () => {
  session();
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'cook' }]);
    return response(404, { code: 'PGRST202' });
  };
  await assert.rejects(saveInventory('fish', { product: 'Тунец', date: '2026-12-18', amount: 1 }), /inventory-aggregation.sql/);
  assert.equal(requests.filter(request => request.options.method === 'POST').length, 1);
  assert.equal(requests.at(-1).url.pathname, '/rest/v1/rpc/add_inventory');
});

test('inventory edit collisions explain how to add stock instead of creating duplicate rows', async () => {
  session();
  responder = ({ url }) => {
    if (url.pathname === '/auth/v1/user') return response(200, { id: userId });
    if (url.pathname === '/rest/v1/worker_profiles') return response(200, [{ role: 'manager' }]);
    return response(409, { code: '23505' });
  };
  await assert.rejects(saveInventory('fish', { product: 'Тунец', date: '2026-12-18', amount: 1 }, userId), /уже есть такой продукт/);
});
