import { getWorker, rolePaths, signIn } from './auth.js';

const form = document.querySelector('#login-form');
const status = document.querySelector('#login-status');
const submit = form.querySelector('button[type="submit"]');

function redirect(role) {
  const path = rolePaths[role];
  if (path) window.location.replace(path);
}

function showError(message) {
  status.textContent = message;
  status.hidden = false;
}

function setPending(pending) {
  form.setAttribute('aria-busy', String(pending));
  submit.disabled = pending;
  submit.textContent = pending ? 'Выполняем вход…' : 'Войти ↗';
}

try {
  const worker = await getWorker();
  if (worker) redirect(worker.role);
} catch {
  // A failed check must not reveal which account data might be valid.
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  status.hidden = true;
  if (!form.reportValidity()) return;
  setPending(true);
  const data = new FormData(form);
  try {
    const { role } = await signIn(data.get('email'), data.get('password'));
    if (!rolePaths[role]) throw new Error('unknown role');
    redirect(role);
  } catch {
    showError('Не удалось войти. Проверьте адрес электронной почты и пароль или обратитесь к администратору.');
  } finally {
    setPending(false);
  }
});
submit.disabled = false;
