const { db } = require('../db');
const { createHash, randomUUID } = require('node:crypto');

const scopes = {
  advice: ['Советы', 'Вопрос, контекст разговора и сведения из профиля для ответа.'],
  search: ['Поиск коллег', 'Ваш запрос для подбора коллег по профессиональному опыту.'],
  index: ['Участие в подборе', 'Опыт, практики школы, навыки и интересы для поиска вашего профиля другими директорами. Индекс обновляется при изменении профиля.'],
  plan: ['План развития', 'Запрос, сведения об опыте и материалы треков для составления плана.'],
};

function policy() {
  const version = (process.env.AI_POLICY_VERSION || '').trim();
  const terms = (process.env.AI_POLICY_TEXT || '').trim();
  const hash = createHash('sha256').update(JSON.stringify([version, terms, scopes])).digest('hex');
  return { version, terms, revision: terms && version ? version + ':' + hash : '' };
}

function available(purpose) {
  return enabled(purpose) && (purpose !== 'search' || enabled('index')) &&
    Boolean(process.env.YANDEX_API_KEY?.trim() && process.env.YANDEX_FOLDER_ID?.trim());
}

async function permissions(userId) {
  const { version, terms, revision } = policy();
  const rows = await db.prepare('SELECT purpose, policy_version FROM ai_permissions WHERE user_id = ? AND revoked_at IS NULL').all(userId);
  return {
    version, terms, revision,
    items: Object.entries(scopes).map(([purpose, [title, description]]) => ({
      purpose, title, description,
      active: Boolean(version) && rows.some(r => r.purpose === purpose && r.policy_version === (revision || version)),
      stored: rows.some(r => r.purpose === purpose),
      available: available(purpose),
    })),
  };
}

async function grantPermission(userId, purpose, revision) {
  if (!Object.hasOwn(scopes, purpose) || !available(purpose)) throw denied();
  if (!revision || revision !== policy().revision) {
    throw Object.assign(new Error('Условия недоступны или изменились. Откройте настройки заново.'), { status: 409 });
  }
  await db.transaction(async trx => {
    const user = await trx.prepare('SELECT role, approval_status FROM users WHERE id = ? FOR UPDATE').get(userId);
    if (!user || (user.role !== 'admin' && user.approval_status !== 'approved')) throw denied();
    const existing = await trx.prepare('SELECT id FROM ai_permissions WHERE user_id = ? AND purpose = ? AND policy_version = ? AND revoked_at IS NULL')
      .get(userId, purpose, revision);
    if (existing) return;
    await trx.prepare('UPDATE ai_permissions SET revoked_at = NOW() WHERE user_id = ? AND purpose = ? AND revoked_at IS NULL').run(userId, purpose);
    await trx.prepare('INSERT INTO ai_permissions (user_id,purpose,policy_version,evidence_ref) VALUES (?,?,?,?)')
      .run(userId, purpose, revision, 'self:' + randomUUID());
  })();
}

function enabled(purpose) {
  return process.env.EXTERNAL_AI_ENABLED === 'true' &&
    ['advice', 'search', 'index', 'plan'].includes(purpose) &&
    (process.env.EXTERNAL_AI_FEATURES || '').split(',').map(key => key.trim()).includes(purpose);
}

function denied() {
  return Object.assign(new Error('Запрос не отправлен. Откройте «Профиль» → «Настройки Яндекса» и проверьте доступ к этой функции.'), {
    status: 403, code: 'AI_PERMISSION_REQUIRED',
  });
}

function assertExternalAiEnabled(purpose) {
  if (!enabled(purpose)) {
    throw Object.assign(new Error('Внешний ИИ отключён. Поиск по словам доступен в каталоге.'), {
      status: 403, code: 'EXTERNAL_AI_DISABLED',
    });
  }
}

function policyVersion() {
  const { version, revision } = policy();
  if (!version) throw denied();
  return revision || version;
}

async function requirePermission(userId, purpose, transaction) {
  assertExternalAiEnabled(purpose);
  const row = await (transaction || db).prepare(
    `SELECT p.id FROM ai_permissions p JOIN users u ON u.id = p.user_id
     WHERE p.user_id = ? AND p.purpose = ? AND p.policy_version = ? AND p.revoked_at IS NULL
     AND p.granted_at <= NOW() AND (u.role = 'admin' OR u.approval_status = 'approved')
     ${transaction ? 'FOR UPDATE' : ''}`
  ).get(userId, purpose, policyVersion());
  if (!row) throw denied();
}

async function revokePermission(userId, purpose) {
  return db.transaction(async trx => {
    await trx.prepare('UPDATE ai_permissions SET revoked_at = NOW() WHERE user_id = ? AND purpose = ? AND revoked_at IS NULL')
      .run(userId, purpose);
    if (purpose === 'index') await trx.prepare('DELETE FROM director_ai_profiles WHERE user_id = ?').run(userId);
  })();
}
module.exports = { enabled, assertExternalAiEnabled, policyVersion, requirePermission, revokePermission, permissions, grantPermission };
