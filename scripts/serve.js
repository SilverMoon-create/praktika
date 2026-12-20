import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createWorkerAccount } from './accounts.js';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT ?? 5173);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
};
const files = new Map([
  ['/', 'pages/public/index.html'],
  ['/index.html', 'pages/public/index.html'],
  ['/menu.html', 'pages/public/menu.html'],
  ['/story.html', 'pages/public/story.html'],
  ['/visit.html', 'pages/public/visit.html'],
  ['/pages/public/index.html', 'pages/public/index.html'],
  ['/pages/public/menu.html', 'pages/public/menu.html'],
  ['/pages/public/story.html', 'pages/public/story.html'],
  ['/pages/public/visit.html', 'pages/public/visit.html'],
  ['/pages/auth/login.html', 'pages/auth/login.html'],
  ['/pages/workers/cook/index.html', 'pages/workers/cook/index.html'],
  ['/pages/workers/manager/index.html', 'pages/workers/manager/index.html'],
  ['/pages/workers/admin/index.html', 'pages/workers/admin/index.html'],
  ['/shared/css/public.css', 'shared/css/public.css'],
  ['/shared/css/workers.css', 'shared/css/workers.css'],
  ['/shared/js/public.js', 'shared/js/public.js'],
  ['/shared/js/login.js', 'shared/js/login.js'],
  ['/shared/js/workers.js', 'shared/js/workers.js'],
  // Auth modules are independently owned but intentionally served to worker pages.
  ['/shared/js/auth.js', 'shared/js/auth.js'],
  ['/shared/js/supabase.js', 'shared/js/supabase.js'],
  ['/assets/favicon.svg', 'assets/favicon.svg'],
  ['/assets/coast.webp', 'assets/coast.webp'],
  ['/assets/drink.webp', 'assets/drink.webp'],
  ['/assets/fish.webp', 'assets/fish.webp'],
  ['/assets/salad.webp', 'assets/salad.webp'],
  ['/assets/salmon.webp', 'assets/salmon.webp'],
  ['/assets/shrimp.webp', 'assets/shrimp.webp'],
]);

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('PORT должен быть целым числом от 0 до 65535.');
  process.exit(1);
}

const server = createServer(async (request, response) => {
  if (request.url === '/api/accounts' && request.method === 'POST') {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.setHeader('Cache-Control', 'no-store');
    try {
      if (request.headers.origin && request.headers.origin !== (process.env.APP_ORIGIN ?? `http://${request.headers.host}`)) {
        throw Object.assign(new Error('Недопустимый источник запроса.'), { status: 403 });
      }
      if (!request.headers['content-type']?.startsWith('application/json')) {
        throw Object.assign(new Error('Требуется JSON.'), { status: 415 });
      }
      const token = request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      if (!token) throw Object.assign(new Error('Требуется авторизация.'), { status: 401 });
      let size = 0;
      const chunks = [];
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 4096) throw Object.assign(new Error('Слишком большой запрос.'), { status: 413 });
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { throw Object.assign(new Error('Некорректный JSON.'), { status: 400 }); }
      const account = await createWorkerAccount(token, input);
      response.writeHead(201);
      response.end(JSON.stringify(account));
    } catch (error) {
      response.writeHead(error.status ?? 502);
      response.end(JSON.stringify({ message: error.status ? error.message : 'Сервис аккаунтов недоступен. Проверьте аккаунт в Supabase перед повтором.' }));
    }
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, { Allow: 'GET, HEAD' });
    response.end();
    return;
  }

  let path;
  try {
    path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
  } catch {
    response.writeHead(400);
    response.end();
    return;
  }
  const file = files.get(path);
  if (!file) {
    response.writeHead(404);
    response.end();
    return;
  }

  try {
    const content = await readFile(new URL(file, root));
    const extension = file.slice(file.lastIndexOf('.'));
    response.writeHead(200, {
      'Content-Type': types[extension],
      'Content-Length': content.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  } catch (error) {
    response.writeHead(error.code === 'ENOENT' ? 404 : 500);
    response.end();
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Порт ${port} уже занят. Остановите другой сервер или задайте PORT.`
    : `Не удалось запустить сервер: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`Открыть: http://127.0.0.1:${server.address().port}`);
  if (!(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)?.trim()) {
    console.warn('Создание аккаунтов отключено: задайте SUPABASE_SECRET_KEY только на сервере и перезапустите npm start.');
  }
  console.log('Для остановки нажмите Ctrl+C.');
});
