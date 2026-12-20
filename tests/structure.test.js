import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const publicRoot = new URL('../pages/public/', import.meta.url);
const files = (await readdir(publicRoot)).filter((file) => file.endsWith('.html')).sort();
const pages = new Map(await Promise.all(files.map(async (file) => [file, await readFile(new URL(file, publicRoot), 'utf8')])));

function localFile(reference) {
  return reference.startsWith('/')
    ? new URL(reference.slice(1), root)
    : new URL(reference, publicRoot);
}

for (const [file, html] of pages) {
  test(`${file}: локальные ресурсы, ссылки и якоря доступны; идентификаторы уникальны`, async () => {
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(ids.length, new Set(ids).size);
    for (const [, reference] of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
      assert.ok(!/^https?:/.test(reference), `Внешний запрос при работе: ${reference}`);
      const [path, fragment] = reference.split('#');
      if (path) await access(localFile(path));
      if (fragment) {
        const target = path ? pages.get(path) : html;
        assert.ok(target?.includes(`id="${fragment}"`), `Отсутствует цель ссылки: ${reference}`);
      }
    }
    for (const [image] of html.matchAll(/<img\b[^>]+>/g)) assert.match(image, /alt="[^"]+"/);
    assert.equal([...html.matchAll(/<h1\b/g)].length, 1);
    assert.match(html, /данные не отправляются и не сохраняются, столик не бронируется/);
  });
}

test('публичные страницы находятся отдельно, сохраняют корневую навигацию и отдельный вход сотрудников', () => {
  assert.deepEqual(files, ['index.html', 'menu.html', 'story.html', 'visit.html']);
  const homeDialog = pages.get('index.html').match(/<dialog\b[\s\S]*?<\/dialog>/)[0];
  const titles = [];
  for (const [file, html] of pages) {
    const navigation = html.match(/<nav id="primary-navigation"[\s\S]*?<\/nav>/)[0];
    for (const target of files) assert.ok(navigation.includes(`href="${target}"`));
    assert.match(navigation, new RegExp(`href="${file.replace('.', '\\.')}" aria-current="page"`));
    assert.equal([...navigation.matchAll(/aria-current="page"/g)].length, 1);
    assert.match(navigation, /<a class="button button-small" href="\/pages\/auth\/login\.html">Вход для сотрудников/);
    assert.match(html, /<a class="staff-entry" href="\/pages\/auth\/login\.html">Вход для сотрудников<\/a>/);
    assert.equal(html.match(/<dialog\b[\s\S]*?<\/dialog>/)[0], homeDialog);
    titles.push(html.match(/<title>([^<]+)<\/title>/)[1]);
  }
  assert.equal(new Set(titles).size, 4);
});

test('все страницы полностью русифицированы, включая метаданные и доступные подписи', () => {
  for (const [file, html] of pages) {
    assert.match(html, /<html lang="ru">/);
    assert.match(html, /<title>[^<]*[А-Яа-яЁё]/);
    assert.match(html, /<meta name="description" content="[^"]*[А-Яа-яЁё]/);
    for (const [, text] of html.matchAll(/>([^<>]+)</g)) {
      assert.doesNotMatch(text.replace(/marea|JavaScript/gi, ''), /[A-Za-z]/, `${file}: ${text.trim()}`);
    }
    for (const [, text] of html.matchAll(/(?:alt|aria-label)="([^"]+)"/g)) {
      assert.match(text, /[А-Яа-яЁё]/, `${file}: ${text}`);
    }
    assert.match(html, /placeholder="Имя для примера"/);
  }
});

test('меню содержит 20 уникальных позиций с ценами в пяти категориях', () => {
  const html = pages.get('menu.html');
  const filters = [...html.matchAll(/data-filter="([^"]+)"/g)].map((match) => match[1]);
  const categories = [...html.matchAll(/data-category="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(categories.length, 20);
  assert.deepEqual([...new Set(categories)], ['starters', 'seafood', 'garden', 'sweets', 'drinks']);
  for (const category of categories) assert.ok(filters.includes(category));
  const names = [...html.matchAll(/<h3>([^<]+)<\/h3>/g)].map((match) => match[1]);
  assert.equal(new Set(names).size, 20);
  assert.equal([...html.matchAll(/class="dish-price">\$\d+/g)].length, 20);
  for (const [, name, price] of pages.get('index.html').matchAll(/<h3>([^<]+)<\/h3><span class="dish-price">([^<]+)<\/span>/g)) {
    assert.ok(html.includes(`<h3>${name}</h3><span class="dish-price">${price}</span>`), `Избранная позиция отличается: ${name}`);
  }
});

test('страницы работников скрывают пространство до проверки доступа и не содержат секретов', async () => {
  for (const role of ['cook', 'manager', 'admin']) {
    const html = await readFile(new URL(`../pages/workers/${role}/index.html`, import.meta.url), 'utf8');
    assert.match(html, new RegExp(`<main class="worker-shell wrap" data-role="${role}" hidden>`));
    assert.match(html, /src="\/shared\/js\/workers\.js"/);
    assert.doesNotMatch(html, /(?:anon|service_role|eyJ[a-zA-Z0-9_-]+)/i);
  }
  const login = await readFile(new URL('../pages/auth/login.html', import.meta.url), 'utf8');
  assert.match(login, /<form id="login-form" method="post">/);
  assert.match(login, /<button class="button" type="submit" disabled>/);
  assert.match(login, /<noscript>/);
});
