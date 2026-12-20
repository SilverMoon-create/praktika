import { supabaseRequest } from './supabase.js';

const sessionKey = 'marea.worker.session';
const roles = new Set(['cook', 'manager', 'admin']);
const inventoryPaths = {
  'food-storage': { path: '/rest/v1/food-storage', fields: { product: 'product', date: 'date-reg', amount: 'ammount_kg' } },
  fish: { path: '/rest/v1/fish', fields: { product: 'product', date: 'date_of_reg', amount: 'ammount-kg' } }
};
const authFailureStatuses = new Set([400, 401, 403]);

export const rolePaths = Object.freeze({
  cook: '/pages/workers/cook/index.html',
  manager: '/pages/workers/manager/index.html',
  admin: '/pages/workers/admin/index.html'
});

function storage() {
  try {
    const value = globalThis.sessionStorage;
    return value && typeof value.getItem === 'function' ? value : null;
  } catch {
    return null;
  }
}

function isSession(value) {
  return value && typeof value === 'object'
    && typeof value.access_token === 'string' && value.access_token.length > 0
    && typeof value.refresh_token === 'string' && value.refresh_token.length > 0
    && typeof value.expires_at === 'number' && Number.isFinite(value.expires_at);
}

function clearSession() {
  try {
    storage()?.removeItem(sessionKey);
  } catch {
    // A blocked storage must not make a failed session usable.
  }
}

function readSession() {
  const value = storage();
  if (!value) return null;
  try {
    const session = JSON.parse(value.getItem(sessionKey));
    if (isSession(session)) return session;
  } catch {
    // Treat corrupted browser storage as no session.
  }
  clearSession();
  return null;
}

function sessionFrom(response) {
  const expiresAt = Number(response?.expires_at ?? (Date.now() / 1000) + Number(response?.expires_in));
  const session = {
    access_token: response?.access_token,
    refresh_token: response?.refresh_token,
    expires_at: expiresAt
  };
  return isSession(session) ? session : null;
}

function saveSession(session) {
  try {
    storage()?.setItem(sessionKey, JSON.stringify(session));
    return readSession() !== null;
  } catch {
    return false;
  }
}

function isAuthFailure(error) {
  return authFailureStatuses.has(error?.status);
}

async function refreshSession(session) {
  try {
    const refreshed = sessionFrom(await supabaseRequest('/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      body: { refresh_token: session.refresh_token }
    }));
    if (!refreshed || !saveSession(refreshed)) {
      clearSession();
      return null;
    }
    return refreshed;
  } catch (error) {
    if (isAuthFailure(error)) clearSession();
    return null;
  }
}

async function activeSession() {
  const session = readSession();
  if (!session) return null;
  return session.expires_at <= Date.now() / 1000 ? refreshSession(session) : session;
}

function isAuthUser(user) {
  return user && typeof user === 'object'
    && typeof user.id === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(user.id);
}

async function workerFor(session) {
  let user;
  try {
    user = await supabaseRequest('/auth/v1/user', { accessToken: session.access_token });
  } catch (error) {
    if (isAuthFailure(error)) clearSession();
    return null;
  }
  if (!isAuthUser(user)) {
    clearSession();
    return null;
  }

  let profiles;
  try {
    profiles = await supabaseRequest(`/rest/v1/worker_profiles?user_id=eq.${encodeURIComponent(user.id)}&select=role`, {
      accessToken: session.access_token
    });
  } catch (error) {
    if (isAuthFailure(error)) clearSession();
    return null;
  }
  const role = Array.isArray(profiles) && profiles.length === 1 ? profiles[0]?.role : null;
  if (!roles.has(role)) {
    clearSession();
    return null;
  }
  return { user, role };
}

export async function signIn(email, password) {
  if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
    throw new Error('Введите почту и пароль.');
  }

  let session;
  try {
    session = sessionFrom(await supabaseRequest('/auth/v1/token?grant_type=password', {
      method: 'POST',
      body: { email: email.trim(), password }
    }));
  } catch {
    throw new Error('Не удалось войти. Проверьте почту и пароль.');
  }
  if (!session || !saveSession(session)) {
    clearSession();
    throw new Error('Не удалось сохранить защищённый сеанс.');
  }

  const worker = await workerFor(session);
  if (!worker) {
    clearSession();
    throw new Error('Для этой учётной записи нет доступа к складу.');
  }
  return worker;
}

export async function getWorker() {
  const session = await activeSession();
  return session ? workerFor(session) : null;
}

export async function signOut() {
  const session = readSession();
  clearSession();
  if (!session) return;
  try {
    await supabaseRequest('/auth/v1/logout', {
      method: 'POST',
      accessToken: session.access_token
    });
  } catch {
    // Local sign-out is complete even if the network is unavailable.
  }
}

export async function getInventory(table) {
  if (!Object.hasOwn(inventoryPaths, table)) throw new Error('Неизвестный склад.');
  const path = `${inventoryPaths[table].path}?select=*`;

  const session = await activeSession();
  if (!session || !await workerFor(session)) throw new Error('Требуется авторизация.');
  try {
    const rows = await supabaseRequest(path, { accessToken: session.access_token });
    if (!Array.isArray(rows)) throw new Error('Сервер вернул неверные данные.');
    const amountField = inventoryPaths[table].fields.amount;
    // Keep historical zero-stock records in the database, but never display them.
    return rows.filter(row => row[amountField] === null || row[amountField] === undefined
      || row[amountField] === '' || Number(row[amountField]) !== 0);
  } catch (error) {
    if (isAuthFailure(error)) clearSession();
    throw new Error('Не удалось получить данные склада.');
  }
}

export async function saveInventory(table, { product, date, amount }, id = null) {
  if (!Object.hasOwn(inventoryPaths, table)) throw new Error('Неизвестный склад.');
  if (typeof product !== 'string' || !product.trim() || product.trim().length > 200
    || typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount >= 1e9
    || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date
    || (id !== null && (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)))) {
    throw new Error('Проверьте название, дату и количество (от 0 до 999999999 кг).');
  }
  const session = await activeSession();
  const worker = session && await workerFor(session);
  if (!worker || !['cook', 'manager'].includes(worker.role)) throw new Error('Изменять склад могут только повар и менеджер.');
  const { path, fields } = inventoryPaths[table];
  let rows;
  try {
    rows = id === null
      ? await supabaseRequest('/rest/v1/rpc/add_inventory', {
        method: 'POST', accessToken: session.access_token,
        body: { warehouse: table, product_name: product.trim(), registration_date: date, quantity: amount },
      })
      : await supabaseRequest(`${path}?select=inventory_id&inventory_id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', accessToken: session.access_token,
        body: { [fields.product]: product.trim(), [fields.date]: date, [fields.amount]: amount },
        prefer: 'return=representation',
      });
  } catch (error) {
    if (error.data?.code === '23505') {
      throw new Error('На эту дату уже есть такой продукт. Добавьте количество через новую запись или измените существующую строку.');
    }
    if (error.data?.code === 'PGRST202' || error.data?.code === '42883') {
      throw new Error('Сначала выполните миграцию supabase/inventory-aggregation.sql в Supabase SQL Editor.');
    }
    throw error;
  }
  if (!Array.isArray(rows) || rows.length !== 1 || typeof rows[0]?.inventory_id !== 'string') {
    throw new Error('Запись не сохранена. Обновите страницу и проверьте права доступа.');
  }
}

export async function deleteInventory(table, id) {
  if (!Object.hasOwn(inventoryPaths, table)) throw new Error('Неизвестный склад.');
  if (typeof id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) {
    throw new Error('Для удаления нужен корректный идентификатор записи. Проверьте миграцию food-operations.sql.');
  }
  const session = await activeSession();
  const worker = session && await workerFor(session);
  if (!worker || !['cook', 'manager'].includes(worker.role)) {
    throw new Error('Удалять продукты могут только повар и менеджер.');
  }
  const rows = await supabaseRequest(`${inventoryPaths[table].path}?inventory_id=eq.${encodeURIComponent(id)}&select=inventory_id`, {
    method: 'DELETE', accessToken: session.access_token, prefer: 'return=representation',
  });
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.inventory_id !== id) {
    throw new Error('Удаление не подтверждено. Обновите склад и проверьте права доступа.');
  }
}

export async function createAccount({ email, password, role }) {
  const session = await activeSession();
  const worker = session && await workerFor(session);
  if (worker?.role !== 'admin') throw new Error('Требуется роль администратора.');
  let response;
  try {
    response = await fetch('/api/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ email, password, role }),
      signal: AbortSignal.timeout(90000),
    });
  } catch {
    throw new Error('Ответ сервера не получен. Проверьте Authentication → Users в Supabase перед повтором: аккаунт мог быть создан.');
  }
  if ([404, 405].includes(response.status)) {
    throw new Error('Сервис создания аккаунтов недоступен. Запустите сайт через npm start с серверным SUPABASE_SECRET_KEY; статический хостинг не поддерживает эту операцию.');
  }
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof result?.message === 'string' ? result.message : 'Сервис аккаунтов вернул ошибку. Проверьте аккаунт в Supabase перед повтором.');
  }
  if (response.status !== 201 || typeof result?.email !== 'string' || !result.email || result.role !== role) {
    throw new Error('Сервер не подтвердил создание аккаунта. Проверьте Authentication → Users в Supabase перед повтором.');
  }
  return { email: result.email, role: result.role };
}
