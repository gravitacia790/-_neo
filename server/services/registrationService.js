const crypto = require('crypto');
const { db } = require('../db');
const { hashPassword } = require('../auth');
const { reindexDirector } = require('./directorsService');
const { notifyAdminsAboutRegistration } = require('./authService');
const notifier = require('./notifier');
const logger = require('../logger');

const INVITATION_TOKEN_PATTERN = /^(?:[A-Za-z0-9_-]{16}|[a-f0-9]{64})$/;
const VERIFICATION_MINUTES = 10;
const MAX_VERIFICATION_ATTEMPTS = 5;
let lastMemorySubmission = Promise.resolve();

function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function serializeLink(row) {
  return {
    id: row.id, path: '/join/' + row.token, createdAt: row.created_at, revokedAt: row.revoked_at,
    maxRegistrations: row.max_registrations, registrationCount: Number(row.registration_count || 0),
    verifyEmail: row.verify_email,
  };
}

async function createLink(adminId, maxRegistrations, verifyEmail = false) {
  const result = await db.prepare(
    'INSERT INTO registration_links (token, created_by, max_registrations, verify_email) VALUES (?, ?, ?, ?) RETURNING id'
  ).run(crypto.randomBytes(12).toString('base64url'), adminId, maxRegistrations, verifyEmail);
  return serializeLink(await db.prepare('SELECT * FROM registration_links WHERE id = ?').get(result.lastInsertRowid));
}

async function listLinks() {
  const rows = await db.prepare(
    `SELECT l.*, counts.registration_count
     FROM registration_links l
     LEFT JOIN (
       SELECT link_id, COUNT(*) AS registration_count FROM registration_applications GROUP BY link_id
     ) counts ON counts.link_id = l.id
     ORDER BY l.created_at DESC, l.id DESC`
  ).all();
  return rows.map(serializeLink);
}

async function revokeLink(id) {
  const result = await db.prepare('UPDATE registration_links SET revoked_at = NOW() WHERE id = ? AND revoked_at IS NULL').run(id);
  if (!result.rowCount) fail(404, 'Активная ссылка не найдена.');
  return { ok: true };
}

async function getActiveLink(token, executor = db, lock = false) {
  if (!INVITATION_TOKEN_PATTERN.test(token || '')) fail(404, 'Ссылка недействительна или закрыта администратором.');
  const row = await executor.prepare(
    'SELECT * FROM registration_links WHERE token = ? AND revoked_at IS NULL' + (lock ? ' FOR UPDATE' : '')
  ).get(token);
  return ensureLinkAvailable(executor, row);
}

async function ensureLinkAvailable(executor, row) {
  if (!row) fail(404, 'Ссылка недействительна или закрыта администратором.');
  if (row.max_registrations !== null) {
    const count = await executor.prepare('SELECT COUNT(*) AS used FROM registration_applications WHERE link_id = ?').get(row.id);
    if (Number(count.used) >= row.max_registrations) fail(410, 'Лимит регистраций по этой ссылке исчерпан.');
  }
  return row;
}

async function runRegistration(transaction) {
  const submit = db.transaction(transaction);
  try {
    if (process.env.NODE_ENV !== 'test') return await submit();
    // The in-memory database does not enforce SELECT FOR UPDATE.
    const submission = lastMemorySubmission.then(submit);
    lastMemorySubmission = submission.catch(() => {});
    return await submission;
  } catch (error) {
    if (error.code === '23505') fail(409, 'Заявка с этой почтой уже существует.');
    throw error;
  }
}

async function ensureEmailAvailable(trx, email) {
  const user = await trx.prepare('SELECT id FROM users WHERE email = ?').get(email);
  const existing = await trx.prepare('SELECT id FROM registration_applications WHERE email = ?').get(email);
  if (user || existing) fail(409, 'Заявка или аккаунт с этой почтой уже существует. Обратитесь к администратору.');
}

function verificationHash(id, code) {
  return crypto.createHmac('sha256', process.env.JWT_SECRET)
    .update('registration-email:' + id + ':' + code)
    .digest('hex');
}

async function submitApplication(data) {
  const registration = await runRegistration(async (trx) => {
    // Lock the link before counting so concurrent registrations share the same limit.
    const link = await getActiveLink(data.inviteToken, trx, true);
    await ensureEmailAvailable(trx, data.email);
    if (link.verify_email) {
      if (!notifier.emailConfigured()) return { error: 'Отправка кодов временно недоступна. Попробуйте позже.' };
      const verificationId = crypto.randomBytes(32).toString('hex');
      const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      const expiresAt = new Date(Date.now() + VERIFICATION_MINUTES * 60000).toISOString();
      await trx.prepare(
        `INSERT INTO registration_verifications (id, link_id, name, email, password_hash, code_hash, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(verificationId, link.id, data.name, data.email, hashPassword(data.password), verificationHash(verificationId, code), expiresAt);
      return { verificationId, code };
    }
    const result = await trx.prepare(
      `INSERT INTO registration_applications (link_id, name, email, password_hash, uses_chosen_password)
       VALUES (?, ?, ?, ?, TRUE) RETURNING id`
    ).run(link.id, data.name, data.email, hashPassword(data.password));
    return { applicationId: result.lastInsertRowid };
  });
  if (registration.error) return registration;
  if (registration.verificationId) {
    const { verificationId, code } = registration;
    await db.prepare('DELETE FROM registration_verifications WHERE expires_at <= NOW()').run();
    let sent = false;
    try {
      sent = (await notifier.sendRegistrationCode(data.email, code, VERIFICATION_MINUTES)).sent;
    } catch (_) {
      logger.warn('registration.verification_email_failed');
    }
    if (!sent) {
      await db.prepare('DELETE FROM registration_verifications WHERE id = ?').run(verificationId);
      return { error: 'Не удалось отправить код. Проверьте адрес почты и попробуйте ещё раз.' };
    }
    return { ok: true, verificationRequired: true, verificationId, expiresInMinutes: VERIFICATION_MINUTES };
  }
  await notifyAdminsAboutRegistration({ id: registration.applicationId, name: data.name, email: data.email });
  return { ok: true, pendingApproval: true, message: 'После одобрения заявки войдите с указанной почтой и выбранным паролем.' };
}

async function confirmEmail({ verificationId, code }) {
  const result = await runRegistration(async (trx) => {
    const pending = await trx.prepare(
      'SELECT * FROM registration_verifications WHERE id = ? FOR UPDATE'
    ).get(verificationId);
    if (!pending || new Date(pending.expires_at).getTime() <= Date.now()) {
      return { status: 400, message: 'Код недействителен или истёк. Запросите новый код.' };
    }
    if (pending.attempts >= MAX_VERIFICATION_ATTEMPTS) {
      return { status: 429, message: 'Превышено число попыток. Запросите новый код.' };
    }
    const expected = Buffer.from(pending.code_hash, 'hex');
    const received = Buffer.from(verificationHash(verificationId, code), 'hex');
    if (!crypto.timingSafeEqual(expected, received)) {
      await trx.prepare('UPDATE registration_verifications SET attempts = attempts + 1 WHERE id = ?').run(verificationId);
      return { status: 400, message: 'Неверный код.' };
    }
    const link = await ensureLinkAvailable(trx, await trx.prepare(
      'SELECT * FROM registration_links WHERE id = ? AND revoked_at IS NULL FOR UPDATE'
    ).get(pending.link_id));
    await ensureEmailAvailable(trx, pending.email);
    const userId = await createDirectorAccount(trx, pending.name, pending.email, pending.password_hash, null);
    await ensureRating(trx, userId);
    await trx.prepare(
      `INSERT INTO registration_applications
       (link_id, name, email, status, user_id, uses_chosen_password, reviewed_at, email_verified_at)
       VALUES (?, ?, ?, 'approved', ?, TRUE, NOW(), NOW())`
    ).run(link.id, pending.name, pending.email, userId);
    await trx.prepare('DELETE FROM registration_verifications WHERE id = ?').run(verificationId);
    return { userId };
  });
  if (result.status) fail(result.status, result.message);
  await indexDirector(result.userId);
  return { ok: true, message: 'Почта подтверждена. Войдите с указанным email и выбранным паролем.' };
}

async function listApplications() {
  const emailConfigured = notifier.emailConfigured();
  const rows = await db.prepare(
    `SELECT a.id, a.name, a.email, a.status, a.created_at, a.reviewed_at, a.user_id, a.link_id,
            a.delivery_status, a.credentials_sent_at, a.delivery_started_at, a.uses_chosen_password, a.email_verified_at,
            l.token AS link_token
     FROM registration_applications a
     LEFT JOIN registration_links l ON l.id = a.link_id
     ORDER BY a.created_at DESC, a.id DESC`
  ).all();
  return rows.map((row) => ({
    id: row.id, name: row.name, email: row.email, status: row.status,
    createdAt: row.created_at, reviewedAt: row.reviewed_at, userId: row.user_id,
    linkId: row.link_id, linkPath: row.link_token ? '/join/' + row.link_token : null,
    deliveryStatus: row.delivery_status, credentialsSentAt: row.credentials_sent_at,
    usesChosenPassword: row.uses_chosen_password, emailVerifiedAt: row.email_verified_at,
    canRetryDelivery: emailConfigured && !row.email_verified_at && row.status === 'approved' && row.delivery_status !== 'sent' &&
      (row.delivery_status !== 'sending' || !row.delivery_started_at || Date.now() - new Date(row.delivery_started_at).getTime() >= 10 * 60 * 1000),
  }));
}

async function createDirectorAccount(trx, name, email, passwordHash, adminId) {
  const result = await trx.prepare(
    `INSERT INTO users (name, email, password_hash, role, approval_status, approved_at, approved_by)
     VALUES (?, ?, ?, 'director', 'approved', NOW(), ?) RETURNING id`
  ).run(name, email, passwordHash, adminId);
  return result.lastInsertRowid;
}

async function ensureRating(trx, userId) {
  await trx.prepare('INSERT INTO ratings (user_id, total_score, is_public) VALUES (?, 0, 0) ON CONFLICT (user_id) DO NOTHING').run(userId);
}

async function indexDirector(userId) {
  try { await reindexDirector(userId); } catch (_) { logger.warn('registration.search_index_failed', { userId }); }
}

function getLoginUrl() {
  const configured = process.env.APP_URL;
  if (!configured && process.env.NODE_ENV === 'production') fail(503, 'Укажите APP_URL сайта для отправки данных входа.');
  return new URL('/', configured || 'http://localhost:' + (process.env.PORT || 3000)).href;
}

async function issueCredentials(adminId, applicationId, retry = false) {
  const emailConfigured = notifier.emailConfigured();
  let provisioned;
  try {
    provisioned = await db.transaction(async (trx) => {
      const application = await trx.prepare('SELECT * FROM registration_applications WHERE id = ? FOR UPDATE').get(applicationId);
      if (!application) fail(404, 'Заявка не найдена.');
      if (retry) {
        if (application.status !== 'approved' || !application.user_id || application.email_verified_at || application.delivery_status === 'sent') {
          fail(409, 'Повторная отправка доступна только для аккаунта с недоставленным письмом.');
        }
        if (application.delivery_status === 'sending' && application.delivery_started_at &&
            Date.now() - new Date(application.delivery_started_at).getTime() < 10 * 60 * 1000) {
          fail(409, 'Письмо уже отправляется. Дождитесь результата.');
        }
      } else if (application.status === 'approved') {
        fail(409, 'Аккаунт по этой заявке уже создан.');
      }
      const chosen = application.uses_chosen_password;
      if (!emailConfigured && (retry || !chosen)) {
        fail(503, 'Почта не настроена. Подключите SMTP для отправки письма.');
      }
      const loginUrl = emailConfigured ? getLoginUrl() : null;
      const password = chosen ? null : crypto.randomBytes(18).toString('base64url');
      const passwordHash = chosen ? application.password_hash : hashPassword(password);
      let userId = application.user_id;
      if (userId) {
        const user = await trx.prepare('SELECT id, role FROM users WHERE id = ?').get(userId);
        if (!user || user.role !== 'director') fail(409, 'Связанный аккаунт недоступен для создания доступа.');
        if (!retry || !chosen) {
          await trx.prepare(
            `UPDATE users SET name = ?, password_hash = ?, approval_status = 'approved', approved_at = NOW(),
             approved_by = ?, failed_login_attempts = 0, locked_until = NULL WHERE id = ?`
          ).run(application.name, passwordHash, adminId, userId);
        }
      } else {
        const existing = await trx.prepare('SELECT id FROM users WHERE email = ?').get(application.email);
        if (existing) fail(409, 'Аккаунт с этой почтой уже существует.');
        userId = await createDirectorAccount(trx, application.name, application.email, passwordHash, adminId);
      }
      await ensureRating(trx, userId);
      await trx.prepare(
        `UPDATE registration_applications SET status = 'approved', user_id = ?, reviewed_by = ?, reviewed_at = NOW(),
         password_hash = NULL, delivery_status = ?, delivery_started_at = ? WHERE id = ?`
      ).run(userId, adminId, emailConfigured ? 'sending' : 'not_sent',
        emailConfigured ? new Date().toISOString() : null, application.id);
      return { account: { id: userId, name: application.name, email: application.email }, password, loginUrl };
    })();
  } catch (error) {
    if (error.code === '23505') fail(409, 'Аккаунт с этой почтой уже существует.');
    throw error;
  }

  const { account, password, loginUrl } = provisioned;
  let deliveryStatus = 'not_sent';
  let message = 'Аккаунт создан. Директор может войти с выбранным паролем.';
  if (loginUrl) {
    let sent = false;
    try {
      const result = await notifier.sendAccountCredentials(account, password, loginUrl);
      sent = !!(result && result.sent);
    } catch (_) {
      // SMTP diagnostics can contain credentials; expose only the delivery state.
      logger.warn('registration.credentials_delivery_failed', { applicationId });
    }
    deliveryStatus = sent ? 'sent' : 'failed';
    await db.prepare(
      'UPDATE registration_applications SET delivery_status = ?, credentials_sent_at = ? WHERE id = ?'
    ).run(deliveryStatus, sent ? new Date().toISOString() : null, applicationId);
    if (sent) {
      message = password ? 'Аккаунт создан. Логин и пароль отправлены на почту директора.'
        : 'Аккаунт создан. Подтверждение отправлено на почту директора.';
    } else {
      message = 'Аккаунт создан, но письмо не отправлено. Повторите отправку в заявке.';
    }
  }
  await indexDirector(account.id);
  return { ok: true, status: 'approved', deliveryStatus, message };
}

async function rejectApplication(adminId, id) {
  await db.transaction(async (trx) => {
    const application = await trx.prepare('SELECT * FROM registration_applications WHERE id = ? FOR UPDATE').get(id);
    if (!application || application.status === 'approved') fail(409, 'Заявка уже обработана или не найдена.');
    await trx.prepare(
      "UPDATE registration_applications SET status = 'rejected', reviewed_by = ?, reviewed_at = NOW() WHERE id = ?"
    ).run(adminId, id);
    if (application.user_id) {
      await trx.prepare(
        "UPDATE users SET approval_status = 'rejected' WHERE id = ? AND role = 'director' AND approval_status <> 'approved'"
      ).run(application.user_id);
    }
  })();
  return { ok: true, status: 'rejected', message: 'Заявка отклонена. Доступ не выдан.' };
}

module.exports = { INVITATION_TOKEN_PATTERN, createLink, listLinks, revokeLink, getActiveLink, submitApplication, confirmEmail, listApplications, issueCredentials, rejectApplication };
