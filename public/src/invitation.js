const token = window.location.pathname.split('/')[2] || '';
const form = document.getElementById('invitationForm');
const status = document.getElementById('invitationStatus');
const errorBox = document.getElementById('invitationError');
const button = document.getElementById('invitationSubmit');
const title = document.getElementById('invitationTitle');
const hint = document.getElementById('invitationHint');
const confirmForm = document.getElementById('invitationConfirmForm');
const confirmButton = document.getElementById('invitationConfirm');
const confirmError = document.getElementById('invitationConfirmError');
const back = document.getElementById('invitationBack');
let verificationId;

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
  .then(({ verifyEmail }) => {
    hint.textContent = verifyEmail
      ? 'Подтвердите почту кодом из письма, чтобы сразу получить доступ.'
      : 'После одобрения заявки вы сможете войти с указанной почтой и выбранным паролем.';
    hint.hidden = false;
    if (verifyEmail) button.textContent = 'Получить код';
    status.textContent = '';
    form.hidden = false;
  })
  .catch((error) => { status.textContent = error.message || 'Не удалось проверить приглашение. Обновите страницу.'; });

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorBox.hidden = true;
  button.disabled = true;
  const buttonLabel = button.textContent;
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
    const email = form.elements.email.value.trim();
    const data = await request('/api/auth/register', {
      inviteToken: token,
      name,
      email,
      password,
      passwordConfirmation,
    });
    form.hidden = true;
    hint.hidden = true;
    if (data.verificationRequired) {
      verificationId = data.verificationId;
      form.elements.password.value = '';
      form.elements.passwordConfirmation.value = '';
      title.textContent = 'Подтвердите почту';
      status.textContent = `Отправили код на ${email}. Он действует ${data.expiresInMinutes} минут.`;
      confirmForm.hidden = false;
      confirmForm.elements.code.focus();
      return;
    }
    form.reset();
    status.textContent = data.message;
    title.textContent = 'Заявка отправлена';
  } catch (error) {
    errorBox.textContent = error.message || 'Нет соединения с сервером. Попробуйте ещё раз.';
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = buttonLabel;
  }
});

confirmForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  confirmError.hidden = true;
  confirmButton.disabled = true;
  back.disabled = true;
  try {
    const data = await request('/api/auth/register/confirm', { verificationId, code: confirmForm.elements.code.value });
    verificationId = undefined;
    confirmForm.reset();
    form.reset();
    confirmForm.hidden = true;
    title.textContent = 'Регистрация завершена';
    status.textContent = data.message;
    document.getElementById('invitationLogin').textContent = 'Перейти ко входу';
  } catch (error) {
    confirmError.textContent = error.message;
    confirmError.hidden = false;
  } finally {
    confirmButton.disabled = false;
    back.disabled = false;
  }
});

back.addEventListener('click', () => {
  verificationId = undefined;
  confirmForm.reset();
  confirmError.hidden = true;
  confirmForm.hidden = true;
  title.textContent = 'Присоединиться к сообществу';
  status.textContent = '';
  hint.hidden = false;
  form.hidden = false;
  form.elements.email.focus();
});
