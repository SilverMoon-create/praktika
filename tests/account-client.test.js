import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { createAccount } from '../shared/js/auth.js';

const originalFetch = globalThis.fetch;
const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
const input = { email: 'worker@example.test', password: 'safe-test-password', role: 'cook' };
const userId = '11111111-1111-4111-8111-111111111111';
let values;
let calls;
let role;
let accountResponse;
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

beforeEach(() => {
  values = new Map([['marea.worker.session', JSON.stringify({
    access_token: 'admin-access', refresh_token: 'admin-refresh', expires_at: Date.now() / 1000 + 3600,
  })]]);
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) },
  });
  role = 'admin';
  calls = [];
  accountResponse = () => response(201, { email: input.email, role: input.role });
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url) === '/api/accounts') return accountResponse();
    const path = new URL(url).pathname;
    if (path === '/auth/v1/user') return response(200, { id: userId });
    if (path === '/rest/v1/worker_profiles') return response(200, [{ role }]);
    throw new Error(`Unexpected request ${path}`);
  };
});
after(() => {
  globalThis.fetch = originalFetch;
  if (originalStorage) Object.defineProperty(globalThis, 'sessionStorage', originalStorage);
  else delete globalThis.sessionStorage;
});

test('account client sends only caller JWT, preserves administrator session and requires confirmed creation', async () => {
  const before = [...values.entries()];
  accountResponse = () => response(201, { email: input.email, role: input.role, access_token: 'must-not-save' });
  assert.deepEqual(await createAccount(input), { email: input.email, role: input.role });
  const call = calls.at(-1);
  assert.equal(call.url, '/api/accounts');
  assert.equal(call.options.method, 'POST');
  assert.equal(call.options.headers.Authorization, 'Bearer admin-access');
  assert.deepEqual(JSON.parse(call.options.body), input);
  assert.ok(call.options.signal instanceof AbortSignal);
  assert.deepEqual([...values.entries()], before);
});
test('account client rejects non-administrators and absent sessions without reaching account API', async () => {
  for (role of ['cook', 'manager']) await assert.rejects(createAccount(input), /администратора/);
  values.clear();
  await assert.rejects(createAccount(input), /администратора/);
  assert.ok(calls.every(call => call.url !== '/api/accounts'));
});
test('static hosting and missing server configuration produce actionable messages', async () => {
  for (const status of [404, 405]) {
    accountResponse = () => response(status, null);
    await assert.rejects(createAccount(input), /npm start.*SUPABASE_SECRET_KEY/);
  }
  accountResponse = () => response(503, { message: 'Задайте SUPABASE_SECRET_KEY на сервере.' });
  await assert.rejects(createAccount(input), /SUPABASE_SECRET_KEY/);
});
test('malformed success responses never report created accounts', async () => {
  for (const [status, data] of [[200, null], [200, {}], [201, null], [201, {}], [201, { email: input.email, role: 'admin' }]]) {
    accountResponse = () => response(status, data);
    await assert.rejects(createAccount(input), /не подтвердил.*перед повтором/);
  }
  accountResponse = () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('HTML fallback'); } });
  await assert.rejects(createAccount(input), /не подтвердил/);
});
test('network ambiguity warns before retry; non-JSON errors cannot cause false success', async () => {
  accountResponse = () => { throw new TypeError('offline'); };
  await assert.rejects(createAccount(input), /аккаунт мог быть создан/);
  accountResponse = () => response(502, null);
  await assert.rejects(createAccount(input), /перед повтором/);
  accountResponse = () => response(500, { message: { internal: 'diagnostic' } });
  await assert.rejects(createAccount(input), /перед повтором/);
});
