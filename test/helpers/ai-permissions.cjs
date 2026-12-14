const process = require('node:process');
// Synthetic pg-mem users only. Production has no implicit grants.
async function permitFixtures(db, id) {
  if (process.env.NODE_ENV !== 'test' || db !== require('../../server/db').db) throw Error('Test database required');
  process.env.EXTERNAL_AI_FEATURES = 'advice,search,index,plan';
  process.env.AI_POLICY_VERSION = 'test-version';
  for (const purpose of ['advice', 'search', 'index', 'plan']) {
    await db.prepare(`INSERT INTO ai_permissions (user_id, purpose, policy_version, evidence_ref)
      SELECT id, ?, 'test-version', 'synthetic' FROM users ${id ? 'WHERE id = ?' : ''}`)
      .run(purpose, ...(id ? [id] : []));
  }
}
module.exports = { permitFixtures };
