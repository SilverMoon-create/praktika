export const supabaseUrl = 'https://mipubrjrsuioofhopfki.supabase.co';
export const supabasePublishableKey = 'sb_publishable_66dpqc8sbCB0rRTcvTV5iA_dy-ONdC7';

export async function supabaseRequest(path, { method = 'GET', accessToken, body, prefer } = {}) {
  const headers = { apikey: supabasePublishableKey };
  if (prefer) headers.Prefer = prefer;
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(new URL(path, supabaseUrl), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    const error = new Error('Не удалось связаться с сервером.');
    error.network = true;
    throw error;
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error('Запрос отклонён сервером.');
    error.status = response.status;
    error.data = data;
    throw error;
  }
  return data;
}
