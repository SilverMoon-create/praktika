import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';

let fixture;
let entry;
let server;
let baseURL;

before(async () => {
  fixture = await mkdtemp(join(tmpdir(), 'marea проверка '));
  for (const path of ['scripts', 'pages', 'shared', 'assets', 'README.md', 'package.json']) {
    await cp(new URL(`../${path}`, import.meta.url), join(fixture, path), { recursive: true });
  }
  entry = join(fixture, 'scripts', 'serve.js');
  server = spawn(process.execPath, [entry], {
    cwd: tmpdir(),
    env: { ...process.env, PORT: '0', SUPABASE_SECRET_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  baseURL = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => {
      server.kill();
      reject(new Error('Сервер не запустился за 10 секунд.'));
    }, 10_000);
    server.once('error', (error) => { clearTimeout(timer); reject(error); });
    server.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Сервер завершился с кодом ${code}: ${output}`));
    });
    server.stderr.on('data', (data) => { output += data; });
    server.stdout.on('data', (data) => {
      output += data;
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (url) { clearTimeout(timer); resolve(url); }
    });
  });
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  if (fixture) await rm(fixture, { recursive: true, force: true });
});

const publicPages = ['index.html', 'menu.html', 'story.html', 'visit.html'];

test('сервер сохраняет корневые URL и раздаёт канонические страницы из новой папки', async () => {
  for (const page of publicPages) {
    const expected = await readFile(new URL(`../pages/public/${page}`, import.meta.url));
    for (const path of [`/${page}`, `/pages/public/${page}`]) {
      const response = await fetch(`${baseURL}${path}`);
      assert.equal(response.status, 200, path);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected, path);
    }
  }
  const home = await fetch(`${baseURL}/`);
  assert.deepEqual(Buffer.from(await home.arrayBuffer()), await readFile(new URL('../pages/public/index.html', import.meta.url)));
});

test('сервер возвращает MIME-типы, UTF-8, HEAD и ссылки с параметрами', async () => {
  for (const [path, type] of [
    ['pages/public/index.html', 'text/html; charset=utf-8'],
    ['pages/auth/login.html', 'text/html; charset=utf-8'],
    ['shared/css/public.css', 'text/css; charset=utf-8'],
    ['shared/css/workers.css', 'text/css; charset=utf-8'],
    ['shared/js/public.js', 'text/javascript; charset=utf-8'],
    ['shared/js/workers.js', 'text/javascript; charset=utf-8'],
    ['assets/favicon.svg', 'image/svg+xml'],
    ['assets/coast.webp', 'image/webp'],
  ]) {
    const get = await fetch(`${baseURL}/${path}?v=1`);
    assert.equal(get.status, 200, path);
    assert.equal(get.headers.get('content-type'), type);
    assert.equal(get.headers.get('x-content-type-options'), 'nosniff');
    const head = await fetch(`${baseURL}/${path}`, { method: 'HEAD' });
    assert.equal(head.status, 200, path);
    assert.equal(head.headers.get('content-length'), get.headers.get('content-length'));
    assert.equal(await head.text(), '');
  }
  const home = await fetch(`${baseURL}/`);
  assert.match(await home.text(), /Свежесть/);
});

test('сервер не раскрывает приватные файлы, каталоги и пути вне явного списка', async () => {
  for (const path of [
    '/README.md', '/package.json', '/Practice2026_2.pdf', '/.git/config',
    '/docs/REQUIREMENTS.md', '/assets/README.md', '/scripts/serve.js',
    '/node_modules/playwright/package.json', '/missing.html', '/assets/missing.webp',
    '/assets/', '/shared/js/unknown.js', '/pages/public/unknown.html',
    '/%2e%2e/package.json', '/assets/%2e%2e/package.json',
    '/assets%2f..%2fpackage.json', '/assets%5c..%5cpackage.json',
  ]) {
    const response = await fetch(`${baseURL}${path}`);
    assert.equal(response.status, 404, path);
  }
  const invalid = await fetch(`${baseURL}/%ZZ`);
  assert.equal(invalid.status, 400);
  const post = await fetch(`${baseURL}/`, { method: 'POST' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
});

test('некорректный или занятый порт даёт понятную ошибку', () => {
  for (const port of ['abc', '-1', '65536', '1.5', new URL(baseURL).port]) {
    const result = spawnSync(process.execPath, [entry], {
      env: { ...process.env, PORT: port },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /PORT должен быть|уже занят/);
  }
});

test('account endpoint rejects foreign origins, missing auth, malformed JSON and oversized bodies', async () => {
  const send = (body, headers = {}) => fetch(`${baseURL}/api/accounts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
  });
  assert.equal((await send('{}', { Origin: 'https://other.example' })).status, 403);
  assert.equal((await send('{}')).status, 401);
  assert.equal((await send('{', { Authorization: 'Bearer test' })).status, 400);
  assert.equal((await send(JSON.stringify({ value: 'x'.repeat(5000) }), { Authorization: 'Bearer test' })).status, 413);
  assert.equal((await send('{}', { 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await fetch(`${baseURL}/scripts/accounts.js`)).status, 404);
  const unconfigured = await send('{}', { Authorization: 'Bearer test' });
  assert.equal(unconfigured.status, 503);
  assert.equal(unconfigured.headers.get('cache-control'), 'no-store');
  assert.match((await unconfigured.json()).message, /SUPABASE_SECRET_KEY.*перезапустите/);
});
