const navigation = document.querySelector('#primary-navigation');
const navToggle = document.querySelector('.nav-toggle');
const dialog = document.querySelector('#reservation-dialog');
const form = document.querySelector('#reservation-form');
const result = document.querySelector('#reservation-result');
const resetPreview = document.querySelector('.preview-reset');
const guestForms = { one: 'гость', few: 'гостя', many: 'гостей', other: 'гостя' };
const guestPlural = new Intl.PluralRules('ru-RU');

function closeNavigation() {
  navigation.classList.remove('is-open');
  navToggle.setAttribute('aria-expanded', 'false');
}

navToggle.hidden = false;
navToggle.addEventListener('click', () => {
  const open = navigation.classList.toggle('is-open');
  navToggle.setAttribute('aria-expanded', String(open));
});
navigation.addEventListener('click', (event) => {
  if (event.target.closest('a')) closeNavigation();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !dialog.open && navigation.classList.contains('is-open')) {
    closeNavigation();
    navToggle.focus();
  }
});

const cards = [...document.querySelectorAll('.dish-card')];
const filters = [...document.querySelectorAll('[data-filter]')];
document.querySelectorAll('.menu-filters').forEach((toolbar) => { toolbar.hidden = false; });
filters.forEach((button) => {
  button.addEventListener('click', () => {
    filters.forEach((filter) => filter.setAttribute('aria-pressed', String(filter === button)));
    cards.forEach((card) => {
      card.hidden = button.dataset.filter !== 'all' && card.dataset.category !== button.dataset.filter;
    });
    document.querySelectorAll('[data-menu-category]').forEach((section) => {
      section.hidden = button.dataset.filter !== 'all' && section.dataset.menuCategory !== button.dataset.filter;
    });
    const count = cards.filter((card) => !card.hidden).length;
    document.querySelector('#menu-status').textContent = `Показано позиций: ${count}.`;
  });
});

function updateMinimumDate() {
  const today = new Date();
  today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  form.elements.date.min = today.toISOString().slice(0, 10);
}

function clearPreview() {
  form.reset();
  form.querySelectorAll('input, select').forEach((field) => field.setCustomValidity(''));
  form.hidden = false;
  result.hidden = true;
  result.textContent = '';
  resetPreview.hidden = true;
  updateMinimumDate();
}

let reservationOpener;
// shortcut: форма только демонстрирует бронирование, перед запуском подключите согласованный сервис.
document.querySelectorAll('[data-reserve]').forEach((button) => {
  button.hidden = false;
  button.addEventListener('click', () => {
    reservationOpener = button;
    clearPreview();
    dialog.showModal();
  });
});
document.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  clearPreview();
  // На мобильном кнопка открытия должна оставаться видимой до возврата фокуса.
  reservationOpener?.focus();
});
form.addEventListener('invalid', (event) => {
  const field = event.target;
  if (field.validity.customError) return;
  let message = 'Проверьте значение поля.';
  if (field.validity.valueMissing) message = 'Заполните это поле.';
  else if (field.validity.typeMismatch) message = 'Введите корректный адрес электронной почты.';
  else if (field.validity.rangeUnderflow) message = 'Выберите сегодняшнюю или будущую дату.';
  else if (field.validity.badInput) message = 'Введите корректную дату.';
  else if (field.validity.tooLong) message = `Используйте не более ${field.maxLength} символов.`;
  field.setCustomValidity(message);
}, true);
form.querySelectorAll('input, select').forEach((field) => {
  field.addEventListener('input', () => field.setCustomValidity(''));
  field.addEventListener('change', () => field.setCustomValidity(''));
});
form.addEventListener('submit', (event) => {
  event.preventDefault();
  updateMinimumDate();
  form.elements.name.setCustomValidity(form.elements.name.value.trim() ? '' : 'Введите имя.');
  if (!form.reportValidity()) return;
  const data = new FormData(form);
  const guests = Number(data.get('guests'));
  const date = data.get('date').split('-').reverse().join('.');
  result.textContent = `Только демонстрация — ${data.get('name').trim()}, ваш выбор для примера: ${guests} ${guestForms[guestPlural.select(guests)]}, ${date} в ${data.get('time')}. Бронирование не создано. Ваши данные не отправлены и не сохранены.`;
  result.hidden = false;
  form.hidden = true;
  resetPreview.hidden = false;
  resetPreview.focus();
});
resetPreview.addEventListener('click', () => {
  clearPreview();
  form.elements.name.focus();
});

document.querySelector('#year').textContent = new Date().getFullYear();
document.documentElement.classList.add('js');
