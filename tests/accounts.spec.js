import { expect, test } from '@playwright/test';
import { supabaseUrl } from '../shared/js/supabase.js';

const userId = '11111111-1111-4111-8111-111111111111';
const account = { email: 'new@example.test', password: 'test-password-123', role: 'manager' };

async function administrator(page) {
  // All Supabase traffic is stubbed: these tests never create real users.
  await page.route(`${supabaseUrl}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/auth/v1/user') return route.fulfill({ json: { id: userId } });
    if (path === '/rest/v1/worker_profiles') return route.fulfill({ json: [{ role: 'admin' }] });
    if (path === '/rest/v1/fish' || path === '/rest/v1/food-storage') return route.fulfill({ json: [] });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.addInitScript(() => sessionStorage.setItem('marea.worker.session', JSON.stringify({
    access_token: 'test-admin-access', refresh_token: 'test-admin-refresh', expires_at: 2_000_000_000,
  })));
  await page.goto('/pages/workers/admin/index.html');
  const form = page.locator('#account-form');
  await expect(form).toBeVisible();
  await page.getByRole('link', { name: 'Добавить аккаунт' }).click();
  await expect(page).toHaveURL(/#accounts-title$/);
  await expect(form.getByRole('button', { name: 'Создать аккаунт' })).toBeVisible();
  await form.getByLabel('Электронная почта').fill(account.email);
  await form.getByLabel('Пароль', { exact: true }).fill(account.password);
  await form.getByLabel('Роль', { exact: true }).selectOption(account.role);
  return form;
}

test('account form blocks duplicate submissions, reports progress and preserves administrator session', async ({ page }) => {
  let pending;
  let submissions = 0;
  await page.route('**/api/accounts', route => {
    submissions += 1;
    expect(route.request().headers().authorization).toBe('Bearer test-admin-access');
    expect(route.request().postDataJSON()).toEqual(account);
    pending = route;
  });
  const form = await administrator(page);
  const before = await page.evaluate(() => sessionStorage.getItem('marea.worker.session'));
  await form.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(form.getByRole('status')).toHaveText('Создаём аккаунт…');
  await expect(form).toHaveAttribute('aria-busy', 'true');
  await expect(form.getByRole('button')).toBeDisabled();
  await form.dispatchEvent('submit');
  await expect.poll(() => submissions).toBe(1);
  await pending.fulfill({ status: 201, json: { email: account.email, role: account.role } });
  await expect(form.getByRole('status')).toContainText(`Аккаунт ${account.email} создан`);
  await expect(form.getByRole('button')).toBeEnabled();
  await expect(form).not.toHaveAttribute('aria-busy');
  await expect(form.getByLabel('Пароль', { exact: true })).toHaveValue('');
  expect(submissions).toBe(1);
  expect(await page.evaluate(() => sessionStorage.getItem('marea.worker.session'))).toBe(before);
});

test('missing account configuration is actionable and retains form input for retry', async ({ page }) => {
  await page.route('**/api/accounts', route => route.fulfill({ status: 503, json: { message: 'Задайте SUPABASE_SECRET_KEY на сервере и перезапустите его.' } }));
  const form = await administrator(page);
  await form.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(form.getByRole('status')).toContainText('SUPABASE_SECRET_KEY');
  await expect(form.getByLabel('Электронная почта')).toHaveValue(account.email);
  await expect(form.getByLabel('Пароль', { exact: true })).toHaveValue(account.password);
  await expect(form.getByLabel('Роль', { exact: true })).toHaveValue(account.role);
  await expect(form.getByRole('button')).toBeEnabled();
});

test('static HTML fallback is never displayed as account creation success', async ({ page }) => {
  await page.route('**/api/accounts', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Static host</p>' }));
  const form = await administrator(page);
  await form.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(form.getByRole('status')).toContainText('не подтвердил создание аккаунта');
  await expect(form.getByRole('status')).not.toContainText('Аккаунт undefined создан');
  await expect(form.getByLabel('Пароль', { exact: true })).toHaveValue(account.password);
  await expect(form.getByRole('button')).toBeEnabled();
});

test('unavailable account endpoint explains the Node server requirement', async ({ page }) => {
  await page.route('**/api/accounts', route => route.fulfill({ status: 404, body: '' }));
  const form = await administrator(page);
  await form.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(form.getByRole('status')).toContainText('npm start');
  await expect(form.getByRole('status')).toContainText('статический хостинг');
  await expect(form.getByRole('button')).toBeEnabled();
});
