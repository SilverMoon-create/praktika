import { test, expect } from '@playwright/test';

async function openReservation(page) {
  await page.locator('.hero [data-reserve]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
}

async function fillPreview(page) {
  const future = new Date();
  future.setDate(future.getDate() + 7);
  await page.getByLabel('Ваше имя').fill('Гость для примера');
  await page.getByLabel('Электронная почта').fill('sample@example.com');
  await page.getByLabel('Дата', { exact: true }).fill(future.toISOString().slice(0, 10));
  await page.getByLabel('Время', { exact: true }).selectOption('18:00');
  await page.getByLabel('Гости', { exact: true }).selectOption('2');
}

const sitePages = [
  ['index.html', 'Свежесть'],
  ['menu.html', 'Навстречу вкусу'],
  ['story.html', 'Больше, чем еда'],
  ['visit.html', 'Где-то у моря'],
];

for (const [file, heading] of sitePages) {
  test(`${file} загружает локальные изображения без переполнения и ошибок`, async ({ page }, testInfo) => {
    const errors = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => requests.push(request.url()));
    page.on('response', (response) => { if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`); });
    await page.goto(`/${file}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(heading);
    await expect(page.locator('#primary-navigation [aria-current="page"]')).toHaveAttribute('href', file);
    if (testInfo.project.name === 'mobile') {
      await expect(page.locator('.nav-toggle')).toBeVisible();
      await expect(page.locator('#primary-navigation')).toBeHidden();
    } else {
      await expect(page.locator('.nav-toggle')).toBeHidden();
      await expect(page.locator('#primary-navigation')).toBeVisible();
    }
    for (const image of await page.locator('img').all()) {
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((element) => element.complete && element.naturalWidth > 0)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
    expect(requests.every((url) => url.startsWith('http://127.0.0.1:5173/'))).toBe(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath('page.png'), fullPage: true, animations: 'disabled' });
  });
}

test('кнопка входа сотрудников доступна на каждой публичной странице', async ({ page }, testInfo) => {
  for (const [file] of sitePages) {
    await page.goto(`/${file}`);
    if (testInfo.project.name === 'mobile') await page.locator('.nav-toggle').click();
    const login = page.locator('#primary-navigation').getByRole('link', { name: 'Вход для сотрудников' });
    await expect(login).toBeVisible();
    await login.click();
    await expect(page).toHaveURL(/\/pages\/auth\/login\.html$/);
    await expect(page.getByRole('heading', { name: 'Вход в рабочее пространство' })).toBeVisible();
  }
});

test('фильтры показывают нужные блюда и объявляют количество', async ({ page }) => {
  await page.goto('/menu.html');
  const cases = [['starters', 4], ['seafood', 6], ['garden', 3], ['sweets', 3], ['drinks', 4], ['all', 20]];
  for (const [category, count] of cases) {
    await page.locator(`[data-filter="${category}"]`).click();
    await expect(page.locator('.dish-card:visible')).toHaveCount(count);
    await expect(page.locator('[data-filter][aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#menu-status')).toHaveText(`Показано позиций: ${count}.`);
    if (category !== 'all') {
      await expect(page.locator(`.dish-card:visible:not([data-category="${category}"])`)).toHaveCount(0);
      await expect(page.locator('[data-menu-category]:visible')).toHaveCount(1);
      await expect(page.locator(`[data-menu-category="${category}"]`)).toBeVisible();
    } else {
      await expect(page.locator('[data-menu-category]:visible')).toHaveCount(5);
    }
  }
});

test('форма проверяет данные, показывает пример без отправки, очищается и возвращает фокус', async ({ page }) => {
  await page.goto('/');
  await openReservation(page);
  await page.getByRole('button', { name: 'Посмотреть пример брони' }).click();
  await expect(page.locator('#reservation-result')).toBeHidden();
  await fillPreview(page);
  await page.getByLabel('Дата', { exact: true }).fill('2020-01-01');
  await page.getByRole('button', { name: 'Посмотреть пример брони' }).click();
  await expect(page.locator('#reservation-result')).toBeHidden();
  await fillPreview(page);
  await page.getByLabel('Ваше имя').fill('   ');
  await page.getByRole('button', { name: 'Посмотреть пример брони' }).click();
  await expect(page.locator('#reservation-result')).toBeHidden();
  await page.getByLabel('Ваше имя').fill('<img src=x onerror=alert(1)>');
  const requests = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.getByRole('button', { name: 'Посмотреть пример брони' }).click();
  await expect(page.locator('#reservation-result')).toContainText('Бронирование не создано');
  await expect(page.locator('#reservation-result')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('#reservation-result img')).toHaveCount(0);
  expect(requests).toEqual([]);
  expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);
  await page.getByRole('button', { name: 'Попробовать ещё раз' }).click();
  await expect(page.getByLabel('Ваше имя')).toHaveValue('');
  await expect(page.getByLabel('Ваше имя')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('button', { name: 'Закрыть демоформу бронирования' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Ваше имя')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.locator('.hero [data-reserve]')).toBeFocused();
  await openReservation(page);
  await expect(page.getByLabel('Ваше имя')).toHaveValue('');
  await page.getByRole('button', { name: 'Закрыть демоформу бронирования' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
});

test('навигация переключает страницы и отмечает текущую', async ({ page }, testInfo) => {
  await page.goto('/');
  const toggle = page.locator('.nav-toggle');
  for (const [file] of [...sitePages.slice(1), sitePages[0]]) {
    if (testInfo.project.name === 'mobile') {
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(toggle).toBeFocused();
      await toggle.click();
    }
    await page.locator(`#primary-navigation a[href="${file}"]`).click();
    await expect(page).toHaveURL(new RegExp(`/${file}$`));
    await expect(page.locator('#primary-navigation [aria-current="page"]')).toHaveAttribute('href', file);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
  await page.getByRole('link', { name: 'Открыть меню' }).click();
  await expect(page).toHaveURL(/\/menu.html$/);
  await page.getByRole('link', { name: 'Спланировать визит' }).click();
  await expect(page).toHaveURL(/\/visit.html$/);
  await page.getByRole('navigation', { name: 'Навигация в подвале' }).getByRole('link', { name: 'О нас' }).click();
  await expect(page).toHaveURL(/\/story.html$/);
});

test('демоформа бронирования работает на каждой странице', async ({ page }) => {
  for (const [file] of sitePages) {
    await page.goto(`/${file}`);
    if (await page.locator('.nav-toggle').isVisible()) await page.locator('.nav-toggle').click();
    const opener = page.locator('#primary-navigation [data-reserve]');
    await opener.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await fillPreview(page);
    await page.getByRole('button', { name: 'Посмотреть пример брони' }).click();
    await expect(page.locator('#reservation-result')).toContainText('Бронирование не создано');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(opener).toBeFocused();
  }
});

test('ответы на вопросы раскрываются нативными элементами', async ({ page }) => {
  await page.goto('/visit.html');
  const question = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Можно ли здесь забронировать столик?' }) });
  await expect(question.locator('p')).toBeHidden();
  await question.locator('summary').click();
  await expect(question.locator('p')).toBeVisible();
  await expect(question.locator('p')).toContainText('не связывается с рестораном');
  await question.locator('summary').click();
  await expect(question.locator('p')).toBeHidden();
});

test('русские ошибки, даты и формы слова «гость» работают даже в англоязычном браузере', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ locale: 'en-US' });
  const page = await context.newPage();
  try {
    await page.goto(`${baseURL}/index.html`);
    await openReservation(page);
    const submit = page.getByRole('button', { name: 'Посмотреть пример брони' });
    const name = page.getByLabel('Ваше имя');
    const email = page.getByLabel('Электронная почта');
    const date = page.getByLabel('Дата', { exact: true });
    await submit.click();
    expect(await name.evaluate((field) => field.validationMessage)).toBe('Заполните это поле.');
    await fillPreview(page);
    await email.fill('неправильный-адрес');
    await submit.click();
    expect(await email.evaluate((field) => field.validationMessage)).toBe('Введите корректный адрес электронной почты.');
    await email.fill('sample@example.com');
    await date.fill('2020-01-01');
    await submit.click();
    expect(await date.evaluate((field) => field.validationMessage)).toBe('Выберите сегодняшнюю или будущую дату.');
    await fillPreview(page);
    await name.fill('   ');
    await submit.click();
    expect(await name.evaluate((field) => field.validationMessage)).toBe('Введите имя.');
    for (const [guests, label] of [['1', '1 гость'], ['2', '2 гостя'], ['3', '3 гостя'], ['4', '4 гостя'], ['5', '5 гостей'], ['6', '6 гостей']]) {
      await fillPreview(page);
      const selectedDate = await date.inputValue();
      await page.getByLabel('Гости', { exact: true }).selectOption(guests);
      await submit.click();
      await expect(page.locator('#reservation-result')).toContainText(`${label}, ${selectedDate.split('-').reverse().join('.')} в 18:00`);
      await expect(page.locator('#reservation-result')).toContainText('Ваши данные не отправлены и не сохранены.');
      await page.getByRole('button', { name: 'Попробовать ещё раз' }).click();
    }
    await submit.click();
    await page.getByRole('button', { name: 'Закрыть демоформу бронирования' }).click();
    await openReservation(page);
    await fillPreview(page);
    await submit.click();
    await expect(page.locator('#reservation-result')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('все страницы доступны без JavaScript на узком экране', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
  const page = await context.newPage();
  try {
    for (const [file, heading] of sitePages) {
      await page.goto(`${baseURL}/${file}`);
      await expect(page.getByRole('heading', { level: 1 })).toContainText(heading);
      await expect(page.locator('#primary-navigation')).toBeVisible();
      await expect(page.locator('#primary-navigation a')).toHaveCount(5);
      await expect(page.locator('[data-reserve]:visible')).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (file === 'menu.html') {
        await expect(page.locator('.dish-card:visible')).toHaveCount(20);
        await expect(page.locator('.menu-filters')).toBeHidden();
      }
    }
    await page.locator('#primary-navigation a[href="menu.html"]').click();
    await expect(page).toHaveURL(/\/menu.html$/);
  } finally {
    await context.close();
  }
});
