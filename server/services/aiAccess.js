const { db } = require('../db');

function enabled(purpose) {
  return process.env.EXTERNAL_AI_ENABLED === 'true' &&
    ['advice', 'search', 'index', 'plan'].includes(purpose) &&
    (process.env.EXTERNAL_AI_FEATURES || '').split(',').map(key => key.trim()).includes(purpose);
}

function denied() {
  return Object.assign(new Error('Для этой функции ИИ нет действующего разрешения. Запрос не отправлен.'), {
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
  const version = (process.env.AI_POLICY_VERSION || '').trim();
  if (!version) throw denied();
  return version;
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
module.exports = { enabled, assertExternalAiEnabled, policyVersion, requirePermission, revokePermission };
