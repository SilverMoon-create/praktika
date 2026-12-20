import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkerAccount } from '../scripts/accounts.js';
import { supabasePublishableKey } from '../shared/js/supabase.js';

const input = { email: 'worker@example.test', password: 'safe-test-password', role: 'cook' };
function mock(role = 'admin', profileStatus = 201, rollbackStatus = 200) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ path: url.pathname, options });
    let status = 200;
    let data;
    if (url.pathname === '/auth/v1/user') data = { id: 'caller', user_metadata: { role: 'admin' } };
    else if (url.pathname === '/rest/v1/worker_profiles' && options.method === 'GET') data = [{ role }];
    else if (url.pathname === '/auth/v1/admin/users') { status = 201; data = { id: 'new-user', email: input.email }; }
    else if (options.method === 'DELETE') { status = rollbackStatus; data = {}; }
    else { status = profileStatus; data = {}; }
    return { ok: status < 400, status, json: async () => data };
  };
  return { calls, request, secret: 'sb_secret_test_only' };
}
function replace(setup, match, replacement) {
  const request = setup.request;
  setup.request = async (url, options) => match(url, options)
    ? replacement(url, options)
    : request(url, options);
  return setup;
}
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

test('account creation rejects missing auth, missing configuration and non-admin roles', async () => {
  await assert.rejects(createWorkerAccount(null, input, mock()), { status: 401 });
  for (const secret of ['', '   ']) {
    const setup = mock();
    await assert.rejects(createWorkerAccount('jwt', input, { ...setup, secret }), { status: 503, message: /SUPABASE_SECRET_KEY/ });
    assert.equal(setup.calls.length, 0);
  }
  for (const role of ['cook', 'manager', null]) {
    const setup = mock(role);
    await assert.rejects(createWorkerAccount('jwt', input, setup), { status: 403 });
    assert.equal(setup.calls.length, 2);
  }
});
test('admin creates an account and trusted profile using a modern server-only secret', async () => {
  const setup = mock();
  assert.deepEqual(await createWorkerAccount('caller-jwt', input, setup), { email: input.email, role: 'cook' });
  for (const call of setup.calls.slice(0, 2)) {
    assert.equal(call.options.headers.Authorization, 'Bearer caller-jwt');
    assert.equal(call.options.headers.apikey, supabasePublishableKey);
  }
  for (const call of setup.calls.slice(2)) {
    assert.equal(call.options.headers.apikey, setup.secret);
    assert.equal(call.options.headers.Authorization, undefined);
  }
  assert.deepEqual(JSON.parse(setup.calls[2].options.body), { email: input.email, password: input.password, email_confirm: true });
  assert.deepEqual(JSON.parse(setup.calls[3].options.body), { user_id: 'new-user', role: 'cook' });
});
test('legacy service_role JWT authorizes both account creation and profile writes', async () => {
  const setup = { ...mock(), secret: 'eyJ.test-service-role.signature' };
  await createWorkerAccount('caller-jwt', input, setup);
  for (const call of setup.calls.slice(2)) {
    assert.equal(call.options.headers.apikey, setup.secret);
    assert.equal(call.options.headers.Authorization, `Bearer ${setup.secret}`);
  }
});
test('invalid account input never reaches admin creation and email whitespace is normalized', async () => {
  for (const change of [{ email: 'bad' }, { password: 'short' }, { password: 'x'.repeat(129) }, { role: 'owner' }]) {
    const setup = mock();
    await assert.rejects(createWorkerAccount('jwt', { ...input, ...change }, setup), { status: 400 });
    assert.equal(setup.calls.length, 2);
  }
  const setup = mock();
  await createWorkerAccount('jwt', { ...input, email: ` ${input.email} ` }, setup);
  assert.equal(JSON.parse(setup.calls[2].options.body).email, input.email);
});
test('failed profile creation deletes only the new orphan account and reports failed cleanup', async () => {
  for (const secret of ['sb_secret_test_only', 'eyJ.test-service-role.signature']) {
    const setup = { ...mock('admin', 403), secret };
    await assert.rejects(createWorkerAccount('jwt', input, setup), { status: 503 });
    assert.equal(setup.calls.at(-1).path, '/auth/v1/admin/users/new-user');
    assert.equal(setup.calls.at(-1).options.method, 'DELETE');
    assert.equal(setup.calls.at(-1).options.headers.Authorization, secret.startsWith('sb_secret_') ? undefined : `Bearer ${secret}`);
  }
  await assert.rejects(createWorkerAccount('jwt', input, mock('admin', 403, 500)), { status: 500, message: /new-user/ });
});
test('transport failure assigning a profile still attempts cleanup; cleanup failure is explicit', async () => {
  for (const cleanupThrows of [false, true]) {
    const setup = replace(mock(), (url, options) => (url.pathname === '/rest/v1/worker_profiles' && options.method === 'POST')
      || (cleanupThrows && options.method === 'DELETE'), async () => { throw new TypeError('offline'); });
    await assert.rejects(createWorkerAccount('jwt', input, setup), {
      status: cleanupThrows ? 500 : 503,
      message: cleanupThrows ? /new-user/ : /созданный аккаунт удалён/,
    });
  }
});
test('invalid callers and profile misconfiguration fail closed before privileged writes', async () => {
  for (const [path, status, data, expected] of [
    ['/auth/v1/user', 401, {}, 401],
    ['/auth/v1/user', 503, {}, 503],
    ['/rest/v1/worker_profiles', 404, {}, 503],
    ['/rest/v1/worker_profiles', 200, {}, 503],
    ['/rest/v1/worker_profiles', 200, [], 403],
    ['/rest/v1/worker_profiles', 200, [null], 403],
    ['/rest/v1/worker_profiles', 200, [{ role: 'admin' }, { role: 'admin' }], 403],
  ]) {
    const setup = replace(mock(), url => url.pathname === path, () => response(status, data));
    await assert.rejects(createWorkerAccount('jwt', input, setup), { status: expected });
    assert.ok(setup.calls.every(call => call.options.method === 'GET'));
  }
});
test('Supabase account errors distinguish configuration, duplicate email and password policy without raw messages', async () => {
  for (const [status, code, expected, message] of [
    [401, 'bad_jwt', 503, /серверный ключ/],
    [403, 'not_admin', 503, /серверный ключ/],
    [422, 'email_exists', 409, /уже существует/],
    [422, 'user_already_exists', 409, /уже существует/],
    [422, 'weak_password', 400, /политике безопасности/],
    [500, 'unexpected_failure', 502, /перед повтором/],
  ]) {
    const setup = replace(mock(), url => url.pathname === '/auth/v1/admin/users', () => response(status, { code: status, error_code: code, message: 'private upstream diagnostic' }));
    await assert.rejects(createWorkerAccount('jwt', input, setup), error => {
      assert.equal(error.status, expected);
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /private upstream diagnostic/);
      return true;
    });
    assert.equal(setup.calls.length, 2);
  }
});
test('uncertain Auth creation never reports success or deletes a user without a returned ID', async () => {
  for (const replacement of [
    async () => { throw new TypeError('offline'); },
    () => response(201, null),
    () => response(201, {}),
  ]) {
    const setup = replace(mock(), url => url.pathname === '/auth/v1/admin/users', replacement);
    await assert.rejects(createWorkerAccount('jwt', input, setup), { status: 502, message: /перед повтором/ });
    assert.ok(setup.calls.every(call => call.options.method === 'GET'));
  }
});
