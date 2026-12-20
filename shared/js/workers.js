import { createAccount, deleteInventory, getInventory, getWorker, rolePaths, saveInventory, signOut } from './auth.js';

const workspace = document.querySelector('[data-role]');
const actions = document.querySelector('#worker-actions');
const expectedRole = workspace.dataset.role;
const status = document.querySelector('#worker-status');
const error = document.querySelector('#worker-error');
const pendingDeletes = new Set();

function confirmDeletion(product) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'delete-dialog';
    dialog.setAttribute('aria-labelledby', 'delete-dialog-title');
    const title = document.createElement('h2');
    title.id = 'delete-dialog-title';
    title.textContent = 'Удалить продукт?';
    const description = document.createElement('p');
    description.textContent = `Удалить продукт «${value(product)}» из базы данных? Это действие нельзя отменить.`;
    const buttons = document.createElement('form');
    buttons.method = 'dialog';
    buttons.className = 'form-buttons';
    for (const [label, result] of [['Отмена', 'cancel'], ['Удалить навсегда', 'delete']]) {
      const button = document.createElement('button');
      button.type = 'submit';
      button.className = 'text-link';
      button.textContent = label;
      button.value = result;
      if (result === 'cancel') button.autofocus = true;
      buttons.append(button);
    }
    dialog.append(title, description, buttons);
    dialog.addEventListener('close', () => {
      const confirmed = dialog.returnValue === 'delete';
      dialog.remove();
      resolve(confirmed);
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  });
}

function redirect(path) {
  window.location.replace(path);
}

function showError(message) {
  status.hidden = true;
  error.textContent = message;
  error.hidden = false;
}

function value(value) {
  return value === null || value === undefined || value === '' ? '—' : String(value);
}

function renderRows(id, rows, fields, table) {
  const body = document.querySelector(`#${id}`);
  body.replaceChildren();
  if (!rows.length) {
    const row = document.createElement('tr');
    const cell = document.createElement('td');
    cell.colSpan = fields.length + (expectedRole === 'admin' ? 0 : 1);
    cell.className = 'empty-row';
    cell.textContent = 'Записей пока нет.';
    row.append(cell);
    body.append(row);
    return;
  }
  for (const item of rows) {
    const row = document.createElement('tr');
    for (const field of fields) {
      const cell = document.createElement('td');
      cell.textContent = value(item[field]);
      row.append(cell);
    }
    if (expectedRole !== 'admin') {
      const cell = document.createElement('td');
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'text-link';
      edit.textContent = 'Изменить';
      edit.disabled = !item.inventory_id;
      if (edit.disabled) edit.title = 'Сначала выполните миграцию food-operations.sql.';
      edit.addEventListener('click', () => {
        const form = document.querySelector(`[data-inventory="${table}"]`);
        form.dataset.id = item.inventory_id;
        form.elements.product.value = item[fields[0]] ?? '';
        form.elements.date.value = String(item[fields[1]] ?? '').slice(0, 10);
        form.elements.amount.value = item[fields[2]] ?? '';
        form.querySelector('[type="submit"]').textContent = 'Сохранить изменения';
        form.elements.product.focus();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-link delete-product';
      remove.textContent = 'Удалить';
      remove.setAttribute('aria-label', `Удалить продукт «${value(item.product)}»`);
      const deleteKey = `${table}:${item.inventory_id}`;
      remove.disabled = !item.inventory_id || pendingDeletes.has(deleteKey);
      if (!item.inventory_id) remove.title = 'Сначала выполните миграцию food-operations.sql.';
      remove.addEventListener('click', async () => {
        const form = document.querySelector(`[data-inventory="${table}"]`);
        if (pendingDeletes.has(deleteKey) || form.querySelector('[type="submit"]').disabled) return;
        if (document.querySelector('.delete-dialog[open]')) return;
        if (!await confirmDeletion(item.product)) return;
        if (pendingDeletes.has(deleteKey) || form.querySelector('[type="submit"]').disabled) return;
        const message = form.querySelector('[role="status"]');
        pendingDeletes.add(deleteKey);
        remove.disabled = true;
        edit.disabled = true;
        message.textContent = 'Удаляем продукт…';
        let deleted = false;
        try {
          await deleteInventory(table, item.inventory_id);
          deleted = true;
          row.remove();
          if (form.dataset.id === item.inventory_id) form.reset();
          await loadInventory();
          error.hidden = true;
          message.textContent = 'Продукт удалён.';
        } catch (failure) {
          message.textContent = deleted
            ? 'Продукт удалён, но список не обновился. Нажмите «Обновить склад».'
            : `Не удалось удалить продукт. ${failure.status ? 'Проверьте права и миграцию inventory-delete.sql.' : failure.message}`;
        } finally {
          pendingDeletes.delete(deleteKey);
          remove.disabled = false;
          edit.disabled = false;
          // A concurrent refresh may have replaced this row while the request was pending.
          for (const button of document.querySelectorAll('[data-delete-key]')) {
            if (button.dataset.deleteKey === deleteKey) button.disabled = false;
          }
        }
      });
      remove.dataset.deleteKey = deleteKey;
      cell.className = 'inventory-row-actions';
      cell.append(edit, remove);
      row.append(cell);
    }
    body.append(row);
  }
}

async function loadInventory() {
  const [food, fish] = await Promise.all([
    getInventory('food-storage'),
    getInventory('fish'),
  ]);
  renderRows('food-storage-body', food, ['product', 'date-reg', 'ammount_kg'], 'food-storage');
  renderRows('fish-body', fish, ['product', 'date_of_reg', 'ammount-kg'], 'fish');
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function prepareNewEntry(form) {
  delete form.dataset.id;
  form.elements.date.defaultValue = today();
  form.querySelector('[type="submit"]').textContent = 'Добавить запись';
}

document.querySelector('[data-add-product]')?.addEventListener('click', (event) => {
  const form = document.querySelector('[data-inventory]');
  if (form.querySelector('[type="submit"]').disabled) {
    event.preventDefault();
    return;
  }
  form.reset();
  form.elements.product.focus();
});

for (const form of document.querySelectorAll('[data-inventory]')) {
  prepareNewEntry(form);
  form.addEventListener('reset', () => {
    prepareNewEntry(form);
    form.querySelector('[role="status"]').textContent = '';
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const message = form.querySelector('[role="status"]');
    if (pendingDeletes.size) {
      message.textContent = 'Дождитесь завершения удаления продукта.';
      return;
    }
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    message.textContent = 'Сохраняем запись…';
    let saved = false;
    try {
      const data = new FormData(form);
      const amount = Number(data.get('amount'));
      await saveInventory(form.dataset.inventory, {
        product: data.get('product'), date: data.get('date'), amount,
      }, form.dataset.id ?? null);
      saved = true;
      form.reset();
      await loadInventory();
      error.hidden = true;
      message.textContent = amount === 0 ? 'Запись сохранена. Нулевые остатки скрыты из списка.' : 'Запись сохранена.';
    } catch (error) {
      message.textContent = saved ? 'Запись сохранена, но список не обновился. Перезагрузите страницу.' : `Не удалось сохранить запись. ${error.status ? 'Проверьте права и миграцию базы данных.' : error.message}`;
    } finally {
      button.disabled = false;
    }
  });
}

const accountForm = document.querySelector('#account-form');
accountForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = accountForm.querySelector('[type="submit"]');
  const message = accountForm.querySelector('[role="status"]');
  if (button.disabled) return;
  button.disabled = true;
  accountForm.setAttribute('aria-busy', 'true');
  message.textContent = 'Создаём аккаунт…';
  try {
    const data = new FormData(accountForm);
    const account = await createAccount({ email: data.get('email'), password: data.get('password'), role: data.get('role') });
    accountForm.reset();
    message.textContent = `Аккаунт ${account.email} создан. Передайте сотруднику заданный пароль безопасным способом.`;
  } catch (error) {
    message.textContent = error.message;
  } finally {
    accountForm.removeAttribute('aria-busy');
    button.disabled = false;
  }
});

document.querySelector('[data-sign-out]').addEventListener('click', async () => {
  try {
    await signOut();
    redirect('/pages/auth/login.html');
  } catch {
    showError('Не удалось завершить сеанс. Попробуйте ещё раз.');
  }
});

const refresh = document.createElement('button');
refresh.type = 'button';
refresh.className = 'text-link';
refresh.textContent = 'Обновить склад';
actions.prepend(refresh);

async function refreshInventory() {
  refresh.disabled = true;
  try {
    await loadInventory();
    error.hidden = true;
  } catch {
    showError('Не удалось загрузить список продуктов. Проверьте подключение и нажмите «Обновить склад». Для записи нужны права доступа и миграция food-operations.sql.');
    for (const body of document.querySelectorAll('tbody')) {
      if (body.childElementCount) continue;
      const row = body.insertRow();
      const cell = row.insertCell();
      cell.colSpan = body.closest('table').querySelectorAll('th').length;
      cell.textContent = 'Список продуктов не загружен.';
    }
  } finally {
    status.hidden = true;
    refresh.disabled = false;
  }
}

refresh.addEventListener('click', refreshInventory);

try {
  const worker = await getWorker();
  if (!worker) {
    redirect('/pages/auth/login.html');
  } else if (worker.role !== expectedRole) {
    redirect(rolePaths[worker.role] ?? '/pages/auth/login.html');
  } else {
    actions.hidden = false;
    workspace.hidden = false;
    await refreshInventory();
  }
} catch {
  showError('Не удалось загрузить рабочее пространство. Проверьте подключение и попробуйте ещё раз.');
}
