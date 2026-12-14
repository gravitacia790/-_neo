const { db } = require('../db');
const { createHash } = require('node:crypto');
const purposes = ['advice', 'search', 'index', 'plan'];

function topicsOnly() {
  return process.env.AI_ACCESS_MODE === 'topics';
}

function central() {
  return topicsOnly() || process.env.AI_ACCESS_MODE === 'central';
}

function config() {
  const version = topicsOnly() ? 'topics-v1' : (process.env.AI_POLICY_VERSION || '').trim();
  const basis = topicsOnly() ? '' : (process.env.AI_BASIS_REF || '').trim();
  const configured = Boolean(central() && version && (topicsOnly() || basis) && process.env.YANDEX_API_KEY?.trim() &&
    process.env.YANDEX_FOLDER_ID?.trim() && process.env.EXTERNAL_AI_ENABLED === 'true');
  const allowed = configured ? purposes.filter(enabled) : [];
  const binding = createHash('sha256').update(JSON.stringify([version, basis, process.env.YANDEX_FOLDER_ID, allowed])).digest('hex');
  return { version, basis, configured, allowed, binding };
}

async function control(conn = db, lock = false) {
  const row = await conn.prepare('SELECT * FROM ai_control WHERE id = 1' + (lock ? ' FOR UPDATE' : '')).get();
  const cfg = config();
  // Only an explicitly configured fixed-topic deployment can start before the first admin change.
  const features = topicsOnly() && row.revision === 0 ? cfg.allowed :
    row.binding === cfg.binding ? cfg.allowed.filter(key => row.features.split(',').includes(key)) : [];
  return { ...cfg, revision: row.revision, features };
}

async function status() {
  const { configured, allowed, features, version, revision } = await control();
  return { central: central(), topicsOnly: topicsOnly(), configured, allowed, features, version, revision };
}

async function setControl(actorId, revision, features) {
  await db.transaction(async trx => {
    const state = await control(trx, true);
    if (state.revision !== revision) throw Object.assign(new Error('Настройки уже изменились. Обновите страницу.'), { status: 409 });
    if (features.some(key => !state.allowed.includes(key)) ||
        (!topicsOnly() && features.includes('search') && !features.includes('index'))) {
      throw Object.assign(new Error('Проверьте доступные функции. Для поиска нужна индексация.'), { status: 400 });
    }
    const selected = purposes.filter(key => features.includes(key)).join(',');
    await trx.prepare('UPDATE ai_control SET features = ?, binding = ?, revision = revision + 1 WHERE id = 1')
      .run(selected, state.binding);
    await trx.prepare('INSERT INTO ai_control_log (revision, actor_id, policy_version, basis_ref, features) VALUES (?,?,?,?,?)')
      .run(revision + 1, actorId, state.version, state.basis, selected);
  })();
  return status();
}

function enabled(purpose) {
  return process.env.EXTERNAL_AI_ENABLED === 'true' &&
    ['individual', 'central', 'topics'].includes(process.env.AI_ACCESS_MODE || 'individual') &&
    !(topicsOnly() && purpose === 'index') &&
    purposes.includes(purpose) &&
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
  if (central()) {
    const conn = transaction || db;
    const state = await control(conn, Boolean(transaction));
    if (!state.features.includes(purpose)) {
      throw Object.assign(new Error('Эта функция ИИ отключена администратором.'), { status: 403, code: 'EXTERNAL_AI_DISABLED' });
    }
    const user = await conn.prepare('SELECT role, approval_status FROM users WHERE id = ?' + (transaction ? ' FOR UPDATE' : '')).get(userId);
    if (!user || user.approval_status !== 'approved' || !['admin', 'director'].includes(user.role)) throw denied();
    if (await conn.prepare('SELECT user_id FROM ai_exclusions WHERE user_id = ? AND purpose = ?').get(userId, purpose)) throw denied();
    return state.binding;
  }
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
    await trx.prepare('SELECT id FROM users WHERE id = ? FOR UPDATE').get(userId);
    await trx.prepare('INSERT INTO ai_exclusions (user_id,purpose) VALUES (?,?) ON CONFLICT (user_id,purpose) DO NOTHING').run(userId, purpose);
    await trx.prepare('UPDATE ai_permissions SET revoked_at = NOW() WHERE user_id = ? AND purpose = ? AND revoked_at IS NULL')
      .run(userId, purpose);
    if (purpose === 'index') await trx.prepare('DELETE FROM director_ai_profiles WHERE user_id = ?').run(userId);
  })();
}
module.exports = { enabled, assertExternalAiEnabled, policyVersion, requirePermission, revokePermission, central, status, setControl, topicsOnly };
