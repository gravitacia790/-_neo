const { db } = require('./db');

async function ensureRatingRow(userId, trx = db) {
  await trx
    .prepare(
      'INSERT INTO ratings (user_id, total_score, is_public) VALUES (?, 0, 0) ON CONFLICT (user_id) DO NOTHING'
    )
    .run(userId);
}

async function recordActivity(trx, userId, type, description, points) {
  await ensureRatingRow(userId, trx);
  await trx.prepare('UPDATE ratings SET total_score = total_score + ? WHERE user_id = ?').run(points, userId);
  await trx.prepare('INSERT INTO rating_activities (user_id, type, description, points) VALUES (?, ?, ?, ?)')
    .run(userId, type, description, points);
  await trx.prepare(
    `DELETE FROM rating_activities WHERE user_id = ? AND id NOT IN (
      SELECT id FROM rating_activities WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20
    )`
  ).run(userId, userId);
}

async function awardOnce(trx, userId, key, type, description, points) {
  if (await trx.prepare('SELECT user_id FROM rating_awards WHERE user_id = ? AND award_key = ?').get(userId, key)) return false;
  const inserted = await trx.prepare(
    'INSERT INTO rating_awards (user_id, award_key, points) VALUES (?, ?, ?) ON CONFLICT (user_id, award_key) DO NOTHING RETURNING user_id'
  ).get(userId, key, points);
  if (!inserted) return false;
  await recordActivity(trx, userId, type, description, points);
  return true;
}

async function cancelParticipation(trx, ownerId, key, description) {
  const award = await trx.prepare('DELETE FROM rating_awards WHERE user_id = ? AND award_key = ? RETURNING points')
    .get(ownerId, key);
  await recordActivity(trx, ownerId, 'cancel_participation', description, award ? -award.points : 0);
}

async function getRatingByUserId(userId) {
  await ensureRatingRow(userId);
  const row = await db.prepare('SELECT total_score, is_public FROM ratings WHERE user_id = ?').get(userId);
  const activities = await db
    .prepare(
      'SELECT type, description, points, created_at FROM rating_activities WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 20'
    )
    .all(userId);
  return {
    totalScore: row ? row.total_score : 0,
    public: row ? !!row.is_public : false,
    activities: activities.map((a) => ({
      type: a.type,
      description: a.description,
      points: a.points,
      date: a.created_at,
    })),
  };
}

async function setVisibility(userId, isPublic) {
  await ensureRatingRow(userId);
  await db.prepare('UPDATE ratings SET is_public = ? WHERE user_id = ?').run(isPublic ? 1 : 0, userId);
}

module.exports = { awardOnce, cancelParticipation, recordActivity, getRatingByUserId, setVisibility, ensureRatingRow };
