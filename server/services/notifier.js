// Канал доставки внешних уведомлений (email сейчас, MAX — следующим шагом).
// SMTP читается из окружения; если он не задан — отправка тихо пропускается
// (dev/test работают без почты, код возвращается в ответе вне production).
const logger = require('../logger');

let nodemailer = null;
try {
  // отложенный require, чтобы отсутствие пакета не валило процесс в окружениях без почты
  nodemailer = require('nodemailer');
} catch (_) {
  nodemailer = null;
}

let transporter = null;
let transporterInitialized = false;

function getTransporter() {
  if (transporterInitialized) return transporter;
  transporterInitialized = true;
  if (!emailConfigured()) {
    transporter = null;
    return null;
  }
  const port = Number(process.env.SMTP_PORT) || 465;
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 30000,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transporter;
}

function emailConfigured() {
  // Local previews use the test database and can explicitly opt into SMTP.
  const enabled = process.env.NODE_ENV !== 'test' || process.env.SMTP_ENABLE_IN_TEST === 'true';
  return enabled && !!(process.env.SMTP_HOST && nodemailer);
}

async function sendEmail(to, subject, text, html) {
  const t = getTransporter();
  if (!t) {
    logger.warn('notifier.email_skipped_no_smtp', { to });
    return { sent: false, reason: 'smtp_not_configured' };
  }
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  const result = await t.sendMail({ from, to, subject, text, html });
  if (!result.accepted || !result.accepted.length) return { sent: false, reason: 'recipient_not_accepted' };
  logger.info('notifier.email_sent', { to, subject });
  return { sent: true };
}

async function sendAccountCredentials(user, password, loginUrl) {
  const subject = 'Доступ к сообществу «Гравитация»';
  const passwordText = password ? `\nПароль: ${password}` : '\nИспользуйте пароль, который указали при подаче заявки.';
  const passwordHtml = password ? `<br>Пароль: <strong>${escapeHtml(password)}</strong>`
    : '<br>Используйте пароль, который указали при подаче заявки.';
  const text = `${user.name}, администратор создал для вас аккаунт в сообществе «Гравитация».\n\n` +
    `Вход: ${loginUrl}\nЛогин: ${user.email}${passwordText}\n\n` +
    'Сохраните данные для входа. Для смены пароля воспользуйтесь восстановлением пароля на странице входа.';
  const html = `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto">` +
    `<h2>Доступ к «Гравитации»</h2><p>${escapeHtml(user.name)}, ваш аккаунт создан администратором.</p>` +
    `<p><a href="${escapeHtml(loginUrl)}">Войти в сообщество</a></p>` +
    `<p>Логин: <strong>${escapeHtml(user.email)}</strong>${passwordHtml}</p>` +
    '<p>Сохраните данные для входа. Для смены пароля воспользуйтесь восстановлением пароля на странице входа.</p></div>';
  return sendEmail(user.email, subject, text, html);
}

function resetCodeEmail(code, minutes) {
  const subject = 'Код восстановления пароля — Гравитация';
  const text =
    `Ваш код для восстановления пароля: ${code}\n\n` +
    `Код действует ${minutes} минут. Если вы не запрашивали сброс пароля — просто проигнорируйте это письмо.`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto;">` +
    `<h2 style="color:#1a1a1a;">Восстановление пароля</h2>` +
    `<p>Ваш код для восстановления пароля:</p>` +
    `<p style="font-size:28px;font-weight:700;letter-spacing:6px;color:#a01b2c;">${code}</p>` +
    `<p style="color:#666;font-size:13px;">Код действует ${minutes} минут. ` +
    `Если вы не запрашивали сброс пароля — просто проигнорируйте это письмо.</p>` +
    `</div>`;
  return { subject, text, html };
}

async function sendRegistrationCode(email, code, minutes) {
  const subject = 'Код подтверждения регистрации — Гравитация';
  const text = `Код подтверждения почты для регистрации в «Гравитации»: ${code}\n\n` +
    `Код действует ${minutes} минут. Если вы не регистрировались, проигнорируйте письмо.`;
  return sendEmail(email, subject, text);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function registrationDecisionEmail(name, status) {
  const approved = status === 'approved';
  const safeName = escapeHtml(name);
  const subject = approved
    ? 'Регистрация подтверждена — Гравитация'
    : 'Решение по заявке — Гравитация';
  const text = approved
    ? `${name}, ваша регистрация в приложении «Гравитация» подтверждена. Теперь вы можете войти, используя свой email и пароль.`
    : `${name}, заявка на регистрацию в приложении «Гравитация» отклонена. Для уточнения причины обратитесь к администратору проекта.`;
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:520px;margin:0 auto;">` +
    `<h2 style="color:#1a1a1a;">${approved ? 'Регистрация подтверждена' : 'Заявка отклонена'}</h2>` +
    `<p>${safeName}, ${
      approved
        ? 'ваша регистрация в приложении «Гравитация» подтверждена.'
        : 'ваша заявка на регистрацию в приложении «Гравитация» отклонена.'
    }</p>` +
    `<p>${
      approved
        ? 'Теперь вы можете войти, используя свой email и пароль.'
        : 'Для уточнения причины обратитесь к администратору проекта.'
    }</p>` +
    `</div>`;
  return { subject, text, html };
}

async function sendRegistrationDecision(targets, status) {
  if (!targets || !targets.email) return { sent: false, reason: 'email_missing' };
  const tpl = registrationDecisionEmail(targets.name || 'Здравствуйте', status);
  try {
    return await sendEmail(targets.email, tpl.subject, tpl.text, tpl.html);
  } catch (err) {
    logger.warn('notifier.registration_decision_email_failed', {
      message: err.message,
      status,
    });
    return { sent: false, reason: 'send_failed' };
  }
}

// targets: { email, maxUserId } — каналы доставки кода. Возвращает true, если код
// доставлен хотя бы одним каналом.
async function sendPasswordResetCode(targets, code, minutes) {
  let delivered = false;
  if (targets && targets.email) {
    const tpl = resetCodeEmail(code, minutes);
    try {
      const res = await sendEmail(targets.email, tpl.subject, tpl.text, tpl.html);
      if (res.sent) delivered = true;
    } catch (err) {
      logger.warn('notifier.reset_code_email_failed', { message: err.message });
    }
  }
  if (targets && targets.maxUserId) {
    const { sendMaxMessage } = require('./maxService');
    try {
      const text = `Код восстановления пароля «Гравитация»: ${code}\nДействует ${minutes} минут.`;
      const res = await sendMaxMessage(targets.maxUserId, text);
      if (res.sent) delivered = true;
    } catch (err) {
      logger.warn('notifier.reset_code_max_failed', { message: err.message });
    }
  }
  return delivered;
}

module.exports = {
  sendRegistrationCode,
  sendAccountCredentials,
  sendEmail,
  sendPasswordResetCode,
  sendRegistrationDecision,
  emailConfigured,
};
