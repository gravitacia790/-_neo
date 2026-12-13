const express = require('express');
const { z } = require('zod');
const { db } = require('../db');
const authRequired = require('../middleware/authRequired');
const { awardOnce, cancelParticipation } = require('../rating');
const { safe } = require('../middleware/safe');
const { broadcastAndInsert } = require('../ws');
const { sendPushToMany } = require('../push');

const router = express.Router();

const CATALOG = require('../programCatalog');

const regSchema = z.object({
  employeeName: z.string().min(1).max(200),
  position: z.string().min(1).max(200),
  schoolName: z.string().min(1).max(300),
  phone: z.string().max(40).optional().default(''),
  city: z.string().max(200).optional().default(''),
});

function serializeExtraRegistration(row, viewer) {
  const canSeePrivate = viewer && (viewer.role === 'admin' || row.registered_by === viewer.id);
  return {
    id: row.id,
    employeeName: row.employee_name,
    position: row.position,
    schoolName: row.school_name,
    phone: canSeePrivate ? row.phone || '' : '',
    city: canSeePrivate ? row.city || '' : '',
    registeredBy: canSeePrivate ? row.registered_by : null,
    registeredAt: row.registered_at,
    canViewContacts: !!canSeePrivate,
    canCancel: !!(viewer && (viewer.role === 'admin' || row.registered_by === viewer.id)),
  };
}

router.get(
  '/:category',
  authRequired,
  safe('extras')(async (req, res) => {
    const cat = req.params.category;
    if (!Object.hasOwn(CATALOG, cat)) return res.status(404).json({ error: 'Категория не найдена' });
    const items = await Promise.all(CATALOG[cat].map(async (item) => {
      const regs = await db
        .prepare(
          'SELECT id, employee_name, position, school_name, phone, city, registered_by, registered_at FROM extra_registrations WHERE category = ? AND event_id = ? ORDER BY registered_at'
        )
        .all(cat, item.id);
      return {
        ...item,
        alreadyRegistered: regs.some(r => String(r.registered_by) === String(req.user.id)),
        registrations: regs.map((r) => serializeExtraRegistration(r, req.user)),
      };
    }));
    res.json({ items });
  })
);

router.post(
  '/:category/:eventId/register',
  authRequired,
  safe('extras')(async (req, res) => {
    const cat = req.params.category;
    if (!Object.hasOwn(CATALOG, cat)) return res.status(404).json({ error: 'Категория не найдена' });
    const item = CATALOG[cat].find((e) => e.id === req.params.eventId);
    if (!item) return res.status(404).json({ error: 'Событие не найдено' });
    if (item.registrationClosed) return res.status(409).json({ error: 'Запись на программу завершена' });
    const parsed = regSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные' });
    const { employeeName, position, schoolName, phone, city } = parsed.data;
    const inserted = await db.transaction(async trx => {
      // Static programs have no database row to lock. Serialize bookings by account.
      await trx.prepare('SELECT id FROM users WHERE id = ? FOR UPDATE').get(req.user.id);
      const existing = await trx.prepare(
        'SELECT id FROM extra_registrations WHERE registered_by = ? AND category = ? AND event_id = ?'
      ).get(req.user.id, cat, item.id);
      if (existing) return false;
      const row = await trx.prepare(
        `INSERT INTO extra_registrations (category, event_id, employee_name, position, school_name, phone, city, registered_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      ).get(cat, item.id, employeeName, position, schoolName, phone || '', city || '', req.user.id);
      await awardOnce(trx, req.user.id, 'extra-registration:' + row.id, 'participation', `Запись на «${item.title}»`, 2);
      return true;
    })();
    if (!inserted) return res.status(409).json({ error: 'Вы уже записаны на эту программу' });
    const typeMap = {
      gl: 'gl_registered',
      internship: 'internship_registered',
      calendar: 'calendar_registered',
    };
    const titleMap = {
      gl: 'Новая регистрация в ГЛ',
      internship: 'Новая регистрация в стажировке',
      calendar: 'Новая регистрация в календарном событии',
    };
    const eventType = typeMap[cat] || 'extras_registered';
    const notifTitle = titleMap[cat] || 'Новая регистрация';
    const notifMessage = `${employeeName} зарегистрирован(а) на "${item.title}"`;
    await broadcastAndInsert(eventType, notifTitle, notifMessage, req.user.id);
    const recipients = await db
      .prepare(
        "SELECT id FROM users WHERE id != ? AND (role = 'admin' OR approval_status = 'approved')"
      )
      .all(req.user.id);
    await sendPushToMany(
      recipients.map((r) => r.id),
      {
        type: eventType,
        title: notifTitle,
        body: notifMessage,
        url: '/',
        tag: `${eventType}:${cat}:${item.id}`,
      }
    );
    res.json({ ok: true });
  })
);

router.delete(
  '/:category/:eventId/registrations/:registrationId',
  authRequired,
  safe('extras')(async (req, res) => {
    const cat = req.params.category;
    if (!Object.hasOwn(CATALOG, cat)) return res.status(404).json({ error: 'Категория не найдена' });
    const item = CATALOG[cat].find((e) => e.id === req.params.eventId);
    const registrationId = Number(req.params.registrationId);
    if (!Number.isInteger(registrationId) || registrationId <= 0) return res.status(400).json({ error: 'Некорректный ID регистрации' });
    const row = await db
      .prepare('SELECT id, employee_name, registered_by FROM extra_registrations WHERE id = ? AND category = ? AND event_id = ?')
      .get(registrationId, cat, req.params.eventId);
    if (!row) return res.status(404).json({ error: 'Регистрация не найдена' });
    if (req.user.role !== 'admin' && row.registered_by !== req.user.id) {
      return res.status(403).json({ error: 'Недостаточно прав для отмены регистрации' });
    }
    const cancelled = await db.transaction(async trx => {
      const removed = await trx.prepare('DELETE FROM extra_registrations WHERE id = ? RETURNING id').get(row.id);
      if (!removed) return false;
      await cancelParticipation(trx, row.registered_by, 'extra-registration:' + row.id, `Отмена записи на «${item?.title || "архивную программу"}»`);
      return true;
    })();
    if (!cancelled) return res.status(404).json({ error: 'Регистрация не найдена' });
    res.json({ ok: true });
  })
);

module.exports = router;
