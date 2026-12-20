import { expect, test } from '@playwright/test';

const userId = '11111111-1111-4111-8111-111111111111';

function session() {
  return {
    access_token: 'test-access',
    refresh_token: 'test-refresh',
    expires_at: Date.now() / 1000 + 3600,
  };
}

async function signedIn(page, role, inventory = {}) {
  await page.goto('/pages/auth/login.html');
  await page.evaluate((stored) => {
    sessionStorage.setItem('marea.worker.session', JSON.stringify(stored));
  }, session());
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/auth/v1/user') {
      await route.fulfill({ json: { id: userId } });
    } else if (url.pathname === '/rest/v1/worker_profiles') {
      await route.fulfill({ json: [{ role }] });
    } else if (url.pathname === '/rest/v1/fish') {
      await route.fulfill({ json: inventory.fish ?? [] });
    } else if (url.pathname === '/rest/v1/food-storage') {
      await route.fulfill({ json: inventory.food ?? [] });
    } else if (url.pathname === '/auth/v1/logout') {
      await route.fulfill({ json: {} });
    } else {
      await route.fulfill({ status: 404, json: {} });
    }
  });
}

test('логин запрашивает Auth и переводит в доверенное рабочее пространство роли', async ({ page }) => {
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/auth/v1/token') {
      expect(url.searchParams.get('grant_type')).toBe('password');
      expect(JSON.parse(request.postData() ?? '{}')).toEqual({ email: 'cook@example.test', password: 'secret' });
      await route.fulfill({ json: { access_token: 'test-access', refresh_token: 'test-refresh', expires_at: 2_000_000_000 } });
    } else if (url.pathname === '/auth/v1/user') {
      await route.fulfill({ json: { id: userId } });
    } else if (url.pathname === '/rest/v1/worker_profiles') {
      await route.fulfill({ json: [{ role: 'cook' }] });
    } else if (url.pathname === '/rest/v1/fish' || url.pathname === '/rest/v1/food-storage') {
      await route.fulfill({ json: [] });
    } else {
      await route.fulfill({ status: 404, json: {} });
    }
  });

  await page.goto('/pages/auth/login.html');
  await page.getByLabel('Электронная почта').fill('cook@example.test');
  await page.getByLabel('Пароль').fill('secret');
  await page.getByRole('button', { name: /Войти/ }).click();
  await expect(page).toHaveURL(/\/pages\/workers\/cook\/index\.html$/);
  await expect(page.locator('[data-role="cook"]')).toBeVisible();
});

test('неудачный вход показывает общее сообщение без раскрытия причины', async ({ page }) => {
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/**', (route) => route.fulfill({ status: 400, json: { message: 'invalid credentials' } }));
  await page.goto('/pages/auth/login.html');
  await page.getByLabel('Электронная почта').fill('nobody@example.test');
  await page.getByLabel('Пароль').fill('wrong');
  await page.getByRole('button', { name: /Войти/ }).click();
  await expect(page.locator('#login-status')).toContainText('Не удалось войти');
  await expect(page.locator('#login-status')).not.toContainText('invalid credentials');
  await expect(page).toHaveURL(/\/pages\/auth\/login\.html$/);
});

test('неавторизованный сотрудник идёт на вход, а чужая роль — в своё пространство', async ({ page }) => {
  await page.goto('/pages/workers/admin/index.html');
  await expect(page).toHaveURL(/\/pages\/auth\/login\.html$/);

  await signedIn(page, 'cook');
  await page.goto('/pages/workers/manager/index.html');
  await expect(page).toHaveURL(/\/pages\/workers\/cook\/index\.html$/);
  await expect(page.locator('[data-role="cook"]')).toBeVisible();
});

test('склад рендерит данные текстом и выход очищает сеанс', async ({ page }) => {
  await signedIn(page, 'manager', {
    fish: [{ product: '<img src=x onerror=alert(1)>', date_of_reg: '2026-12-13', 'ammount-kg': 12 }],
    food: [{ product: 'Лайм', 'date-reg': '2026-12-12', ammount_kg: 4 }],
  });
  await page.goto('/pages/workers/manager/index.html');
  await expect(page.locator('[data-role="manager"]')).toBeVisible();
  await expect(page.locator('#fish-body')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('#fish-body img')).toHaveCount(0);
  await expect(page.locator('#food-storage-body')).toContainText('Лайм');
  await page.getByRole('button', { name: /Выйти/ }).click();
  await expect(page).toHaveURL(/\/pages\/auth\/login\.html$/);
  expect(await page.evaluate(() => sessionStorage.getItem('marea.worker.session'))).toBeNull();
});

test('ошибка загрузки склада оставляет кнопку выхода доступной', async ({ page }) => {
  await signedIn(page, 'admin');
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/fish?**', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto('/pages/workers/admin/index.html');
  await expect(page.locator('#worker-error')).toBeVisible();
  await expect(page.getByRole('button', { name: /Выйти/ })).toBeVisible();
});

for (const role of ['cook', 'manager']) {
  test(`${role} добавляет и изменяет рыбу и запасы`, async ({ page }) => {
    await signedIn(page, role);
    const writes = [];
    const rows = { fish: [], 'food-storage': [] };
    await page.route('**/rest/v1/rpc/add_inventory', async route => {
      const { warehouse, product_name, registration_date, quantity } = route.request().postDataJSON();
      const row = { inventory_id: userId, product: product_name,
        [warehouse === 'fish' ? 'date_of_reg' : 'date-reg']: registration_date,
        [warehouse === 'fish' ? 'ammount-kg' : 'ammount_kg']: quantity };
      rows[warehouse] = [row];
      writes.push({ method: 'POST', table: warehouse, row });
      await route.fulfill({ json: [{ inventory_id: userId }] });
    });
    await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/*?**', async (route) => {
      const request = route.request();
      const table = new URL(request.url()).pathname.split('/').at(-1);
      if (!Object.hasOwn(rows, table)) return route.fallback();
      if (request.method() !== 'GET') {
        const row = { inventory_id: userId, ...request.postDataJSON() };
        rows[table] = [row];
        writes.push({ method: request.method(), table, row });
        await route.fulfill({ json: [row] });
      } else await route.fulfill({ json: rows[table] });
    });
    await page.goto(`/pages/workers/${role}/index.html`);
    for (const table of ['fish', 'food-storage']) {
      const form = page.locator(`[data-inventory="${table}"]`);
      await form.getByLabel('Продукт', { exact: true }).fill('Тунец');
      await form.getByLabel('Дата регистрации').fill('2026-12-15');
      await form.getByLabel('Количество, кг').fill('3.5');
      await form.getByRole('button', { name: 'Добавить запись' }).click();
      await expect(form.getByRole('status')).toHaveText('Запись сохранена.');
      await page.locator(`#${table}-body`).getByRole('button', { name: 'Изменить' }).click();
      await form.getByLabel('Количество, кг').fill('1');
      await form.getByRole('button', { name: 'Сохранить изменения' }).click();
      await expect(form.getByRole('status')).toHaveText('Запись сохранена.');
    }
    expect(writes.map(w => [w.table, w.method])).toEqual([['fish', 'POST'], ['fish', 'PATCH'], ['food-storage', 'POST'], ['food-storage', 'PATCH']]);
  });
}

test('admin creates accounts without exposing the secret or changing their session', async ({ page }) => {
  await signedIn(page, 'admin');
  await page.route('**/api/accounts', async route => {
    expect(route.request().headers().authorization).toBe('Bearer test-access');
    expect(route.request().postDataJSON()).toEqual({ email: 'new@example.test', password: 'test-password-123', role: 'manager' });
    await route.fulfill({ status: 201, json: { email: 'new@example.test', role: 'manager' } });
  });
  await page.goto('/pages/workers/admin/index.html');
  await page.getByLabel('Электронная почта').fill('new@example.test');
  await page.getByLabel('Пароль', { exact: true }).fill('test-password-123');
  await page.getByLabel('Роль', { exact: true }).selectOption('manager');
  await page.getByRole('button', { name: 'Создать аккаунт' }).click();
  await expect(page.locator('#account-form').getByRole('status')).toContainText('new@example.test');
  await expect(page.getByLabel('Пароль', { exact: true })).toHaveValue('');
  await expect(page.locator('[data-inventory]')).toHaveCount(0);
});

for (const role of ['cook', 'manager']) {
  test(`${role}: новая запись получает дату и кнопка отменяет редактирование`, async ({ page }) => {
    await signedIn(page, role, {
      fish: [{ inventory_id: userId, product: 'Лосось', date_of_reg: '2026-01-01', 'ammount-kg': 2 }],
      food: [{ inventory_id: userId, product: 'Лайм', 'date-reg': '2026-01-01', ammount_kg: 3 }],
    });
    await page.goto(`/pages/workers/${role}/index.html`);
    await expect(page.locator('[data-role]')).toBeVisible();
    const today = await page.evaluate(() => {
      const now = new Date();
      return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    });
    const form = page.locator('[data-inventory]').first();
    await expect(form.getByLabel('Дата регистрации')).toHaveValue(today);
    await form.locator('..').getByRole('button', { name: 'Изменить' }).click();
    await expect(form.getByLabel('Продукт', { exact: true })).not.toHaveValue('');
    await page.getByRole('link', { name: 'Добавить продукт', exact: true }).click();
    await expect(form.getByLabel('Продукт', { exact: true })).toBeFocused();
    await expect(form.getByLabel('Продукт', { exact: true })).toHaveValue('');
    await expect(form.getByLabel('Дата регистрации')).toHaveValue(today);
    await expect(form).not.toHaveAttribute('data-id');
    await expect(form.getByRole('button', { name: 'Добавить запись' })).toBeVisible();
  });
}

test('при ошибке списка можно добавить продукт и повторить загрузку', async ({ page }) => {
  await signedIn(page, 'manager');
  let failed = true;
  const rows = [];
  await page.route('**/rest/v1/rpc/add_inventory', async route => {
    const { product_name, registration_date, quantity } = route.request().postDataJSON();
    rows.push({ inventory_id: userId, product: product_name, 'date-reg': registration_date, ammount_kg: quantity });
    await route.fulfill({ json: [{ inventory_id: userId }] });
  });
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/food-storage?**', async route => {
    if (failed) await route.fulfill({ status: 500, json: {} });
    else await route.fulfill({ json: rows });
  });
  await page.goto('/pages/workers/manager/index.html');
  await expect(page.locator('#worker-error')).toBeVisible();
  const form = page.locator('[data-inventory="food-storage"]');
  await expect(form).toBeVisible();
  await form.getByLabel('Продукт', { exact: true }).fill('Авокадо');
  await form.getByLabel('Количество, кг').fill('2.5');
  await form.getByRole('button', { name: 'Добавить запись' }).click();
  await expect(form.getByRole('status')).toContainText('Запись сохранена, но список не обновился');
  expect(rows).toHaveLength(1);
  failed = false;
  await page.getByRole('button', { name: 'Обновить склад' }).click();
  await expect(page.locator('#worker-error')).toBeHidden();
  await expect(page.locator('#food-storage-body')).toContainText('Авокадо');
  expect(rows).toHaveLength(1);
});

test('обновление склада сохраняет незавершённый ввод продукта', async ({ page }) => {
  await signedIn(page, 'manager');
  await page.goto('/pages/workers/manager/index.html');
  const form = page.locator('[data-inventory="food-storage"]');
  await expect(form).toBeVisible();
  await form.getByLabel('Продукт', { exact: true }).fill('Лайм');
  await form.getByLabel('Количество, кг').fill('1.25');
  await page.getByRole('button', { name: 'Обновить склад' }).click();
  await expect(page.getByRole('button', { name: 'Обновить склад' })).toBeEnabled();
  await expect(form.getByLabel('Продукт', { exact: true })).toHaveValue('Лайм');
  await expect(form.getByLabel('Количество, кг')).toHaveValue('1.25');
});

for (const role of ['cook', 'manager']) {
  test(`${role}: удаление требует подтверждения и очищает выбранную запись`, async ({ page }, testInfo) => {
    await signedIn(page, role);
    const rows = {
      fish: [{ inventory_id: userId, product: 'Тунец', date_of_reg: '2026-12-18', 'ammount-kg': 2 }],
      'food-storage': [{ inventory_id: userId, product: 'Лайм', 'date-reg': '2026-12-18', ammount_kg: 1 }],
    };
    const deletes = [];
    await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/*?**', async route => {
      const request = route.request();
      const url = new URL(request.url());
      const table = url.pathname.split('/').at(-1);
      if (!Object.hasOwn(rows, table)) return route.fallback();
      if (request.method() === 'DELETE') {
        expect(url.searchParams.get('inventory_id')).toBe(`eq.${userId}`);
        deletes.push(table);
        rows[table] = [];
        return route.fulfill({ json: [{ inventory_id: userId }] });
      }
      return route.fulfill({ json: rows[table] });
    });
    await page.goto(`/pages/workers/${role}/index.html`);
    await expect(page.locator('[data-role]')).toBeVisible();
    if (role === 'manager' && testInfo.project.name === 'desktop') {
      await page.screenshot({ path: 'test-results/inventory-delete-desktop.png', fullPage: true });
    }
    for (const table of ['fish', 'food-storage']) {
      const body = page.locator(`#${table}-body`);
      const form = page.locator(`[data-inventory="${table}"]`);
      await body.getByRole('button', { name: /Удалить продукт/ }).click();
      const dialog = page.getByRole('dialog', { name: 'Удалить продукт?' });
      await expect(dialog).toContainText('нельзя отменить');
      await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
      await expect(body.getByRole('button', { name: /Удалить продукт/ })).toBeEnabled();
      expect(deletes).not.toContain(table);
      await body.getByRole('button', { name: /Удалить продукт/ }).click();
      await page.getByRole('dialog').press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(deletes).not.toContain(table);
      await body.getByRole('button', { name: 'Изменить' }).click();
      await body.getByRole('button', { name: /Удалить продукт/ }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Удалить навсегда' }).click();
      await expect(form.getByRole('status')).toHaveText('Продукт удалён.');
      await expect(body).toContainText('Записей пока нет.');
      await expect(form).not.toHaveAttribute('data-id');
      await expect(form.getByLabel('Продукт', { exact: true })).toHaveValue('');
    }
    expect(deletes).toEqual(['fish', 'food-storage']);
  });
}

for (const code of [200, 403]) {
  test(`неподтверждённое удаление (${code}) сохраняет строку и позволяет повторить`, async ({ page }) => {
    await signedIn(page, 'manager', { fish: [{ inventory_id: userId, product: 'Тунец' }] });
    await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/fish?**', route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      return route.fulfill({ status: code, json: code === 200 ? [] : {} });
    });
    await page.goto('/pages/workers/manager/index.html');
    const button = page.locator('#fish-body').getByRole('button', { name: /Удалить продукт/ });
    await button.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Удалить навсегда' }).click();
    await expect(page.locator('[data-inventory="fish"]').getByRole('status')).toContainText('Не удалось удалить');
    await expect(button).toBeEnabled();
    await expect(page.locator('#fish-body')).toContainText('Тунец');
  });
}

test('администратор не видит удаление', async ({ page }) => {
  await signedIn(page, 'admin', { fish: [{ product: 'Тунец' }] });
  await page.goto('/pages/workers/admin/index.html');
  await expect(page.locator('[data-role]')).toBeVisible();
  await expect(page.getByRole('button', { name: /Удалить продукт/ })).toHaveCount(0);
});

test('записи без UUID нельзя удалить', async ({ page }) => {
  await signedIn(page, 'cook', { fish: [{ product: 'Тунец' }] });
  await page.goto('/pages/workers/cook/index.html');
  await expect(page.getByRole('button', { name: /Удалить продукт/ })).toBeDisabled();
});

test('удаление с ошибкой обновления не предлагает повторно удалять запись', async ({ page }) => {
  await signedIn(page, 'manager', { fish: [{ inventory_id: userId, product: 'Тунец' }] });
  let deleted = false;
  await page.route('https://mipubrjrsuioofhopfki.supabase.co/rest/v1/fish?**', route => {
    if (route.request().method() === 'DELETE') {
      deleted = true;
      return route.fulfill({ json: [{ inventory_id: userId }] });
    }
    if (deleted) return route.fulfill({ status: 500, json: {} });
    return route.fallback();
  });
  await page.goto('/pages/workers/manager/index.html');
  await page.getByRole('button', { name: /Удалить продукт/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Удалить навсегда' }).click();
  await expect(page.locator('[data-inventory="fish"]').getByRole('status')).toContainText('Продукт удалён, но список не обновился');
  await expect(page.locator('#fish-body')).not.toContainText('Тунец');
});

test('нулевой остаток скрыт на обоих складах для каждой роли', async ({ page }) => {
  for (const role of ['cook', 'manager', 'admin']) {
    await signedIn(page, role, {
      fish: [{ product: 'Нулевая рыба', 'ammount-kg': '0.000' }, { product: 'Свежая рыба', 'ammount-kg': 2 }],
      food: [{ product: 'Нулевой лайм', ammount_kg: 0 }],
    });
    await page.goto(`/pages/workers/${role}/index.html`);
    await expect(page.locator('#fish-body')).toContainText('Свежая рыба');
    await expect(page.locator('#fish-body')).not.toContainText('Нулевая рыба');
    await expect(page.locator('#food-storage-body')).toHaveText('Записей пока нет.');
    await page.unrouteAll({ behavior: 'wait' });
  }
});

for (const table of ['fish', 'food-storage']) {
  test(`${table}: повторное добавление суммируется, нулевой остаток исчезает`, async ({ page }) => {
    await signedIn(page, 'cook');
    const amountField = table === 'fish' ? 'ammount-kg' : 'ammount_kg';
    const dateField = table === 'fish' ? 'date_of_reg' : 'date-reg';
    const rows = [];
    await page.route(`**/rest/v1/${table}?**`, async route => {
      if (route.request().method() === 'PATCH') Object.assign(rows[0], route.request().postDataJSON());
      await route.fulfill({ json: rows });
    });
    await page.route('**/rest/v1/rpc/add_inventory', async route => {
      const { warehouse, product_name, registration_date, quantity } = route.request().postDataJSON();
      expect(warehouse).toBe(table);
      if (rows.length) rows[0][amountField] += quantity;
      else rows.push({ inventory_id: userId, product: product_name, [dateField]: registration_date, [amountField]: quantity });
      await route.fulfill({ json: [{ inventory_id: userId }] });
    });
    await page.goto('/pages/workers/cook/index.html');
    const form = page.locator(`[data-inventory="${table}"]`);
    const body = page.locator(`#${table}-body`);
    for (const amount of ['2.5', '1.5']) {
      await form.getByLabel('Продукт', { exact: true }).fill('Тунец');
      await form.getByLabel('Дата регистрации').fill('2026-12-18');
      await form.getByLabel('Количество, кг').fill(amount);
      await form.getByRole('button', { name: 'Добавить запись' }).click();
      await expect(form.getByRole('status')).toHaveText('Запись сохранена.');
    }
    await expect(body.locator('tr')).toHaveCount(1);
    await expect(body.locator('td').nth(2)).toHaveText('4');
    await body.getByRole('button', { name: 'Изменить' }).click();
    await form.getByLabel('Количество, кг').fill('0');
    await form.getByRole('button', { name: 'Сохранить изменения' }).click();
    await expect(form.getByRole('status')).toContainText('Нулевые остатки скрыты');
    await expect(body).toHaveText('Записей пока нет.');
    expect(rows[0][amountField]).toBe(0);
  });
}

test('failed inventory save retains entered values for retry', async ({ page }) => {
  await signedIn(page, 'cook');
  await page.route('**/rest/v1/rpc/add_inventory', route => route.fulfill({ status: 403, json: {} }));
  await page.goto('/pages/workers/cook/index.html');
  const form = page.locator('[data-inventory="fish"]');
  await form.getByLabel('Продукт', { exact: true }).fill('Тунец');
  await form.getByLabel('Дата регистрации').fill('2026-12-15');
  await form.getByLabel('Количество, кг').fill('1');
  await form.getByRole('button', { name: 'Добавить запись' }).click();
  await expect(form.getByRole('status')).toContainText('Не удалось сохранить');
  await expect(form.getByLabel('Продукт', { exact: true })).toHaveValue('Тунец');
  await expect(form.getByRole('button', { name: 'Добавить запись' })).toBeEnabled();
});
