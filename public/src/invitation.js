const token = window.location.pathname.split('/')[2] || '';
const form = document.getElementById('invitationForm');
const status = document.getElementById('invitationStatus');
const errorBox = document.getElementById('invitationError');
const button = document.getElementById('invitationSubmit');

async function request(url, body) {
  const headers = {};
  if (body) {
    headers['Content-Type'] = 'application/json';
    const cookie = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('csrf='));
    if (cookie) headers['X-CSRF-Token'] = decodeURIComponent(cookie.slice(5));
  }
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers,
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error('Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'); });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Не удалось отправить данные. Попробуйте ещё раз.');
  return data;
}

request('/api/auth/invitations/' + encodeURIComponent(token))
  .then(() => { status.textContent = ''; form.hidden = false; })
  .catch((error) => { status.textContent = error.message || 'Не удалось проверить приглашение. Обновите страницу.'; });

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  button.disabled = true;
  button.textContent = 'Отправляем…';
  try {
    const familyName = form.elements.familyName.value.trim();
    const givenName = form.elements.givenName.value.trim();
    const patronymic = form.elements.patronymic.value.trim();
    if (!familyName || !givenName) throw new Error('Укажите фамилию и имя.');
    const name = [familyName, givenName, patronymic].filter(Boolean).join(' ');
    if (name.length > 120) throw new Error('ФИО должно содержать не более 120 символов.');
    const password = form.elements.password.value;
    const passwordConfirmation = form.elements.passwordConfirmation.value;
    if (password !== passwordConfirmation) throw new Error('Пароли не совпадают.');
    const data = await request('/api/auth/register', {
      inviteToken: token,
      name,
      email: form.elements.email.value.trim(),
      password,
      passwordConfirmation,
    });
    form.reset();
    form.hidden = true;
    status.textContent = data.message;
    document.getElementById('invitationTitle').textContent = 'Заявка отправлена';
  } catch (error) {
    errorBox.textContent = error.message || 'Нет соединения с сервером. Попробуйте ещё раз.';
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Отправить данные';
  }
});
