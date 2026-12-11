const express = require('express');
const { z } = require('zod');
const { db } = require('../db');
const authRequired = require('../middleware/authRequired');
const { safe } = require('../middleware/safe');

const router = express.Router();
const markReadSchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).max(200).optional().default([]),
});
const notificationIdSchema = z.coerce.number().int().positive();

async function unreadCount(userId) {
  const row = await db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0').get(userId);
  return Number(row.c);
}

router.get('/', authRequired, safe('notifications')(async (req, res) => {
  const page = Math.max(parseInt(req.query.page) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 50, 1), 100);
  const offset = (page - 1) * limit;

  const totalRow = await db
    .prepare('SELECT COUNT(*) AS c FROM notifications WHERE user_id = ?')
    .get(req.user.id);
  const total = Number(totalRow.c);

  const unreadRow = await db
    .prepare("SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND read = 0")
    .get(req.user.id);
  const unread = Number(unreadRow.c);
  const protectedReadRow = await db.prepare(
    `SELECT COUNT(*) AS c FROM notifications n
     JOIN phone_visibility_requests r ON n.entity_id = r.id
     WHERE n.user_id = ? AND n.read = 1 AND n.type = 'phone_visibility_request' AND r.status = 'pending'`
  ).get(req.user.id);

  const items = await db
    .prepare(
      `SELECT n.id, n.type, n.title, n.message, n.entity_id, n.read, n.created_at,
              e.id AS event_id, e.creator_id AS event_creator_id, e.status AS event_status, e.deleted_at AS event_deleted_at,
              r.status AS request_status
       FROM notifications n
       LEFT JOIN events e ON n.entity_id = e.id AND n.type IN ('event_created', 'event_registered', 'event_deleted')
       LEFT JOIN phone_visibility_requests r ON n.entity_id = r.id AND n.type = 'phone_visibility_request'
       WHERE n.user_id = ? ORDER BY n.created_at DESC, n.id DESC LIMIT ? OFFSET ?`
    )
    .all(req.user.id, limit, offset);

  res.json({
    items,
    unread,
    clearableRead: Math.max(0, total - unread - Number(protectedReadRow.c)),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
}));

router.put('/read', authRequired, safe('notifications')(async (req, res) => {
  const parsed = markReadSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные', details: parsed.error.issues });
  const ids = parsed.data.ids;
  if (Array.isArray(ids) && ids.length > 0) {
    const placeholders = ids.map(() => '?').join(',');
    await db.prepare(
      `UPDATE notifications SET read = 1 WHERE id IN (${placeholders}) AND user_id = ?`
    ).run(...ids, req.user.id);
  }
  res.json({ ok: true });
}));

router.put('/read-all', authRequired, safe('notifications')(async (req, res) => {
  await db.prepare("UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0").run(req.user.id);
  res.json({ ok: true });
}));

router.delete('/read', authRequired, safe('notifications')(async (req, res) => {
  const result = await db.prepare(
    `DELETE FROM notifications WHERE user_id = ? AND read = 1 AND id NOT IN (
       SELECT n.id FROM notifications n
       JOIN phone_visibility_requests r ON n.entity_id = r.id
       WHERE n.user_id = ? AND n.type = 'phone_visibility_request' AND r.status = 'pending'
     )`
  ).run(req.user.id, req.user.id);
  res.json({ ok: true, removed: result.rowCount, unread: await unreadCount(req.user.id) });
}));

router.delete('/:id', authRequired, safe('notifications')(async (req, res) => {
  const parsed = notificationIdSchema.safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: 'Некорректный ID уведомления' });
  const item = await db.prepare(
    `SELECT n.id, r.status AS request_status FROM notifications n
     LEFT JOIN phone_visibility_requests r ON n.entity_id = r.id AND n.type = 'phone_visibility_request'
     WHERE n.id = ? AND n.user_id = ?`
  ).get(parsed.data, req.user.id);
  if (!item) return res.status(404).json({ error: 'Уведомление не найдено' });
  if (item.request_status === 'pending') return res.status(409).json({ error: 'Сначала разрешите или отклоните запрос на номер телефона' });
  await db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(parsed.data, req.user.id);
  res.json({ ok: true, unread: await unreadCount(req.user.id) });
}));

module.exports = router;
