import { supabasePublishableKey, supabaseUrl } from '../shared/js/supabase.js';

// Authorization uses the caller's JWT and profile, never client-supplied metadata.
export async function createWorkerAccount(token, input, {
  secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
  request = fetch,
} = {}) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!token) fail(401, 'Требуется авторизация.');
  if (typeof secret !== 'string' || !secret.trim()) {
    fail(503, 'Создание аккаунтов не настроено: задайте SUPABASE_SECRET_KEY на сервере и перезапустите его.');
  }
  secret = secret.trim();
  async function api(path, method = 'GET', body, privileged = false) {
    // New sb_secret keys are API keys, not JWTs. Legacy service_role keys need
    // both apikey and Bearer authorization, particularly for PostgREST writes.
    const headers = privileged
      ? { apikey: secret, ...(secret.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${secret}` }) }
      : { apikey: supabasePublishableKey, Authorization: `Bearer ${token}` };
    const response = await request(new URL(path, supabaseUrl), {
      method,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }
  const user = await api('/auth/v1/user');
  if (!user.ok || typeof user.data?.id !== 'string') {
    if (user.status >= 500) fail(503, 'Сервис авторизации недоступен. Попробуйте позже.');
    fail(401, 'Требуется авторизация.');
  }
  const profile = await api(`/rest/v1/worker_profiles?user_id=eq.${encodeURIComponent(user.data.id)}&select=role`);
  if (!profile.ok || !Array.isArray(profile.data)) {
    fail(503, 'Не удалось проверить роль. Проверьте таблицу worker_profiles и её права доступа в Supabase.');
  }
  if (profile.data.length !== 1 || profile.data[0]?.role !== 'admin') {
    fail(403, 'Только администратор может создавать аккаунты.');
  }
  const email = typeof input?.email === 'string' ? input.email.trim() : input?.email;
  const { password, role } = input ?? {};
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || typeof password !== 'string' || password.length < 12 || password.length > 128
    || !['cook', 'manager', 'admin'].includes(role)) fail(400, 'Проверьте почту, роль и пароль (12–128 символов).');
  let created;
  try {
    created = await api('/auth/v1/admin/users', 'POST', { email, password, email_confirm: true }, true);
  } catch {
    fail(502, 'Ответ создания аккаунта не получен. Проверьте Authentication → Users в Supabase перед повтором.');
  }
  if (!created.ok) {
    const code = typeof created.data?.code === 'string' ? created.data.code : created.data?.error_code;
    if ([401, 403].includes(created.status)) {
      fail(503, 'Проверьте серверный ключ Supabase: нужен secret или service_role ключ этого проекта, не publishable/anon.');
    }
    if (['email_exists', 'user_already_exists'].includes(code)) {
      fail(409, 'Аккаунт с этой почтой уже существует. Проверьте его в Authentication → Users.');
    }
    if (code === 'weak_password') {
      fail(400, 'Пароль не соответствует политике безопасности Supabase. Укажите более сложный пароль.');
    }
    if (created.status >= 500) {
      fail(502, 'Supabase не подтвердил создание аккаунта. Проверьте Authentication → Users и журнал Auth перед повтором.');
    }
    fail(400, 'Не удалось создать аккаунт. Проверьте почту и требования к паролю в Supabase.');
  }
  if (typeof created.data?.id !== 'string' || !created.data.id) {
    fail(502, 'Supabase не вернул идентификатор аккаунта. Проверьте Authentication → Users перед повтором.');
  }
  let assigned;
  try {
    assigned = await api('/rest/v1/worker_profiles', 'POST', { user_id: created.data.id, role }, true);
  } catch {
    assigned = { ok: false };
  }
  if (!assigned.ok) {
    let rollback;
    try { rollback = await api(`/auth/v1/admin/users/${encodeURIComponent(created.data.id)}`, 'DELETE', undefined, true); } catch { /* Report incomplete cleanup below. */ }
    if (!rollback?.ok) fail(500, `Роль не назначена. Удалите незавершённый аккаунт ${created.data.id} в Supabase перед повтором.`);
    fail(503, 'Роль не назначена; созданный аккаунт удалён. Проверьте worker_profiles, права service_role и журнал Supabase.');
  }
  return { email: created.data.email ?? email, role };
}
