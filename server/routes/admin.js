const express = require('express');
const { z } = require('zod');
const { db } = require('../db');
const authRequired = require('../middleware/authRequired');
const adminRequired = require('../middleware/adminRequired');
const { safe } = require('../middleware/safe');
const { sendPushToMany } = require('../push');
const { notifyUser } = require('../ws');
const registration = require('../services/registrationService');

const { keySchema, destination } = require('../services/publications');
const { engagementReport } = require('../services/engagement');
const router = express.Router();

router.use(authRequired, adminRequired);
router.get('/engagement', safe('admin')(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  const report = await engagementReport(req.query);
  if (!report) return res.status(400).json({ error: 'Проверьте период и выбранную рассылку' });
  res.json(report);
}));

const materialSchema = z.object({
  title: z.string().min(1).max(300),
  description: z.string().max(2000).optional().default(''),
  url: z.union([z.string().url().max(2000).regex(/^https?:\/\//i), z.literal('')]).default(''),
  category: z.enum(['gl', 'expert', 'internship', 'calendar', 'general']).optional().default('gl'),
  materialType: z.enum(['presentation', 'recording', 'document', 'link', 'registration']).optional().default('link'),
  eventId: z.string().max(120).optional().default(''),
  published: z.boolean().optional().default(true),
}).refine(item => !!item.url || (item.category === 'expert' && item.materialType === 'link' && !item.eventId && !!item.description.trim()))
  .refine((item) => item.materialType !== 'registration' || /^https:\/\//i.test(item.url));

const announcementSchema = z.object({
  publication: keySchema.optional(),
  title: z.string().min(1).max(200),
  message: z.string().min(1).max(2000),
  audience: z.string().min(1).max(120).optional().default('all'),
});
const approvalSchema = z.object({
  status: z.enum(['approved', 'rejected']),
});
const registrationLinkSchema = z.object({
  maxRegistrations: z.number().int().min(1).max(2147483647).nullish(),
  verifyEmail: z.boolean().optional().default(false),
}).strict();
const userIdSchema = z.coerce.number().int().positive();

function serializeMaterial(row) {
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    url: row.url,
    category: row.category,
    materialType: row.material_type || 'link',
    eventId: row.event_id || '',
    published: !!row.published,
    createdBy: row.created_by_name || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function getAnnouncementRecipients(audience) {
  if (audience === 'directors') {
    return db.prepare("SELECT id FROM users WHERE role = 'director' AND approval_status = 'approved'").all();
  }
  if (audience && audience.indexOf('event:') === 0) {
    const eventId = Number(audience.slice(6));
    if (!Number.isFinite(eventId)) return [];
    return db
      .prepare(
        `SELECT DISTINCT er.registered_by AS id
         FROM event_registrations er
         JOIN users u ON u.id = er.registered_by
         WHERE er.event_id = ?
           AND (u.role = 'admin' OR u.approval_status = 'approved')`
      )
      .all(eventId);
  }
  if (audience && audience.indexOf('category:') === 0) {
    const category = audience.slice(9);
    return db
      .prepare(
        `SELECT DISTINCT er.registered_by AS id
         FROM extra_registrations er
         JOIN users u ON u.id = er.registered_by
         WHERE er.category = ?
           AND (u.role = 'admin' OR u.approval_status = 'approved')`
      )
      .all(category);
  }
  return db.prepare("SELECT id FROM users WHERE role = 'admin' OR approval_status = 'approved'").all();
}

router.get('/registration-links', safe('admin')(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ links: await registration.listLinks() });
}));

router.post('/registration-links', safe('admin')(async (req, res) => {
  const parsed = registrationLinkSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Проверьте настройки приглашения. Лимит должен быть целым положительным числом.' });
  const { maxRegistrations, verifyEmail } = parsed.data;
  res.status(201).json({ link: await registration.createLink(req.user.id, maxRegistrations ?? null, verifyEmail) });
}));

router.delete('/registration-links/:id', safe('admin')(async (req, res) => {
  const parsed = userIdSchema.safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: 'Некорректная ссылка' });
  res.json(await registration.revokeLink(parsed.data));
}));

router.get('/applications', safe('admin')(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ applications: await registration.listApplications() });
}));

router.put('/applications/:id', safe('admin')(async (req, res) => {
  const parsedId = userIdSchema.safeParse(req.params.id);
  const parsed = approvalSchema.safeParse(req.body);
  if (!parsedId.success || !parsed.success) return res.status(400).json({ error: 'Некорректные данные заявки' });
  try {
    res.json(parsed.data.status === 'approved'
      ? await registration.issueCredentials(req.user.id, parsedId.data)
      : await registration.rejectApplication(req.user.id, parsedId.data));
  } catch (error) {
    if (error.status === 503) return res.status(503).json({ error: error.message });
    throw error;
  }
}));

router.post('/applications/:id/resend-credentials', safe('admin')(async (req, res) => {
  const parsed = userIdSchema.safeParse(req.params.id);
  if (!parsed.success) return res.status(400).json({ error: 'Некорректная заявка' });
  try { res.json(await registration.issueCredentials(req.user.id, parsed.data, true)); }
  catch (error) {
    if (error.status === 503) return res.status(503).json({ error: error.message });
    throw error;
  }
}));

router.get(
  '/users',
  safe('admin')(async (req, res) => {
    const rows = await db
      .prepare(
        `
    SELECT u.id, u.name, u.email, u.role, u.created_at,
           COALESCE(r.total_score, 0) AS total_score,
           COALESCE(r.is_public, 0) AS is_public
    FROM users u
    LEFT JOIN ratings r ON r.user_id = u.id
    WHERE u.role != 'admin' AND u.approval_status = 'approved'
    ORDER BY total_score DESC, u.name
  `
      )
      .all();
    const userIds = rows.map((r) => r.id);
    const lastActs = {};
    if (userIds.length) {
      const placeholders = userIds.map(() => '?').join(',');
      const acts = await db
        .prepare(
          `SELECT user_id, description, points, created_at FROM rating_activities
       WHERE user_id IN (${placeholders}) ORDER BY created_at DESC`
        )
        .all(...userIds);
      for (const a of acts) {
        if (!lastActs[a.user_id]) lastActs[a.user_id] = [];
        if (lastActs[a.user_id].length < 3) lastActs[a.user_id].push(a);
      }
    }
    res.json({
      users: rows.map((r) => ({
        id: r.id,
        name: r.name,
        email: r.email,
        role: r.role,
        totalScore: r.total_score,
        public: !!r.is_public,
        createdAt: r.created_at,
        lastActivities: (lastActs[r.id] || []).map((a) => ({
          description: a.description,
          points: a.points,
          date: a.created_at,
        })),
      })),
    });
  })
);

router.get(
  '/overview',
  safe('admin')(async (req, res) => {
    const directors = await db
      .prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'director' AND approval_status = 'approved'")
      .get();
    const pendingApplications = await db
      .prepare("SELECT COUNT(*) AS c FROM registration_applications WHERE status = 'pending'")
      .get();
    const active7 = await db
      .prepare(
        "SELECT COUNT(*) AS c FROM users WHERE role = 'director' AND approval_status = 'approved' AND last_seen_at >= NOW() - INTERVAL '7 days'"
      )
      .get();
    const active30 = await db
      .prepare(
        "SELECT COUNT(*) AS c FROM users WHERE role = 'director' AND approval_status = 'approved' AND last_seen_at >= NOW() - INTERVAL '30 days'"
      )
      .get();
    const sleeping = await db
      .prepare(
        "SELECT COUNT(*) AS c FROM users WHERE role = 'director' AND approval_status = 'approved' AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL '30 days')"
      )
      .get();
    const events = await db.prepare("SELECT COUNT(*) AS c FROM events WHERE deleted_at IS NULL AND status = 'published'").get();
    const eventRegs = await db.prepare('SELECT COUNT(*) AS c FROM event_registrations').get();
    const extraRegs = await db.prepare('SELECT COUNT(*) AS c FROM extra_registrations').get();
    const materials = await db.prepare('SELECT COUNT(*) AS c FROM seminar_materials WHERE published = 1').get();
    const announcements = await db.prepare('SELECT COUNT(*) AS c FROM announcements').get();
    const eventRegs7 = await db
      .prepare("SELECT COUNT(*) AS c FROM event_registrations WHERE registered_at >= NOW() - INTERVAL '7 days'")
      .get();
    const extraRegs7 = await db
      .prepare("SELECT COUNT(*) AS c FROM extra_registrations WHERE registered_at >= NOW() - INTERVAL '7 days'")
      .get();
    const upcomingEvents = await db
      .prepare(
        `SELECT id, title, date, created_at
         FROM events
         WHERE deleted_at IS NULL AND status = 'published'
         ORDER BY created_at DESC
         LIMIT 5`
      )
      .all();
    const topEvents = await db
      .prepare(
        `SELECT e.id, e.title, e.date, COUNT(r.id) AS registrations_count
         FROM events e
         LEFT JOIN event_registrations r ON r.event_id = e.id
         WHERE e.deleted_at IS NULL
         GROUP BY e.id, e.title, e.date
         ORDER BY registrations_count DESC, e.created_at DESC
         LIMIT 5`
      )
      .all();
    const tabViews = await db
      .prepare(
        `SELECT ae.meta AS tab, COUNT(*) AS views
         FROM analytics_events ae
         JOIN users u ON u.id = ae.user_id
         WHERE ae.type = 'tab_view'
           AND u.role = 'director'
           AND ae.created_at >= NOW() - INTERVAL '30 days'
         GROUP BY ae.meta
         ORDER BY views DESC`
      )
      .all();
    res.json({
      overview: {
        directors: Number(directors.c),
        pendingApplications: Number(pendingApplications.c),
        activeDirectors7d: Number(active7.c),
        activeDirectors30d: Number(active30.c),
        sleepingDirectors: Number(sleeping.c),
        events: Number(events.c),
        registrations: Number(eventRegs.c) + Number(extraRegs.c),
        registrationsLast7Days: Number(eventRegs7.c) + Number(extraRegs7.c),
        materials: Number(materials.c),
        announcements: Number(announcements.c),
        upcomingEvents: upcomingEvents.map((e) => ({
          id: e.id,
          title: e.title,
          date: e.date,
          createdAt: e.created_at,
        })),
        topEvents: topEvents.map((e) => ({
          id: e.id,
          title: e.title,
          date: e.date,
          registrationsCount: Number(e.registrations_count || 0),
        })),
        tabViews: tabViews.map((t) => ({
          tab: t.tab || '',
          views: Number(t.views || 0),
        })),
      },
    });
  })
);

router.get(
  '/events',
  safe('admin')(async (req, res) => {
    const rows = await db
      .prepare(
        `
        SELECT e.id, e.title, e.date, e.description, e.max_participants, e.status, e.created_at, e.updated_at,
               u.name AS creator_name, u.email AS creator_email,
               COUNT(r.id) AS registrations_count
        FROM events e
        LEFT JOIN users u ON u.id = e.creator_id
        LEFT JOIN event_registrations r ON r.event_id = e.id
        WHERE e.deleted_at IS NULL
        GROUP BY e.id, e.title, e.date, e.description, e.max_participants, e.status, e.created_at, e.updated_at, u.name, u.email
        ORDER BY e.created_at DESC
        `
      )
      .all();
    res.json({
      events: rows.map((r) => ({
        id: r.id,
        title: r.title,
        date: r.date,
        description: r.description,
        max: r.max_participants,
        status: r.status || 'published',
        creator: r.creator_name || '',
        creatorEmail: r.creator_email || '',
        registrationsCount: Number(r.registrations_count || 0),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    });
  })
);

const EXTRA_TITLES = {
  gl: {
    // Keep the names of retired events for historical registration reports.
    gl1: { title: 'Школа молодого директора', date: 'Май 2026' },
    gl2: { title: 'Лидерские компетенции', date: 'Постоянно' },
    gl3: { title: 'Кейс-чемпионат «Управляю школой»', date: 'До 20 апреля' },
  },
  internship: {
    int1: { title: 'Стажировка в лучших школах МО', date: '15–17 мая' },
    int2: { title: 'Виртуальная стажировка', date: 'Постоянно' },
    int3: { title: 'Заявка на стажировку', date: 'По запросу' },
  },
  calendar: {
    cal1: { title: 'Вебинар «Эффективное бюджетирование»', date: '12 апреля' },
    cal2: { title: 'Форум «Лидеры образования Подмосковья»', date: '25 апреля' },
    cal3: { title: 'Онлайн-марафон «Наставничество в школе»', date: '1–5 мая' },
  },
};

function getExtraMeta(category, eventId) {
  return (EXTRA_TITLES[category] && EXTRA_TITLES[category][eventId]) || { title: eventId, date: '' };
}

function getCategoryLabel(category) {
  if (category === 'gl') return 'Гравитация лидерства';
  if (category === 'internship') return 'Стажировка';
  if (category === 'calendar') return 'Календарь';
  return category;
}

router.get(
  '/registrations',
  safe('admin')(async (req, res) => {
    const eventRows = await db
      .prepare(
        `
        SELECT 'event' AS source, r.id AS registration_id, e.id AS event_id, e.title AS event_title, e.date AS event_date,
               r.employee_name, r.position, r.school_name, r.phone, r.city, r.registered_at,
               u.id AS registered_by_id, u.name AS registered_by_name, u.email AS registered_by_email
        FROM event_registrations r
        JOIN events e ON e.id = r.event_id
        LEFT JOIN users u ON u.id = r.registered_by
        WHERE e.deleted_at IS NULL
        ORDER BY r.registered_at DESC
        `
      )
      .all();

    const extraRows = await db
      .prepare(
        `
        SELECT r.id AS registration_id, r.category, r.event_id, r.employee_name, r.position, r.school_name,
               r.phone, r.city, r.registered_at,
               u.id AS registered_by_id, u.name AS registered_by_name, u.email AS registered_by_email
        FROM extra_registrations r
        LEFT JOIN users u ON u.id = r.registered_by
        ORDER BY r.registered_at DESC
        `
      )
      .all();

    const registrations = eventRows
      .map((r) => ({
        source: 'Мероприятие',
        registrationId: r.registration_id,
        eventId: r.event_id,
        sourceKey: `event:${r.event_id}`,
        eventTitle: r.event_title,
        eventDate: r.event_date,
        participantName: r.employee_name,
        position: r.position,
        schoolName: r.school_name,
        phone: r.phone || '',
        city: r.city || '',
        registeredBy: r.registered_by_name || '',
        registeredById: r.registered_by_id,
        registeredByEmail: r.registered_by_email || '',
        registeredAt: r.registered_at,
      }))
      .concat(
        extraRows.map((r) => {
          const meta = getExtraMeta(r.category, r.event_id);
          return {
            source: getCategoryLabel(r.category),
            registrationId: r.registration_id,
            eventId: r.event_id,
            category: r.category,
            sourceKey: `extra:${r.category}:${r.event_id}`,
            eventTitle: meta.title,
            eventDate: meta.date,
            participantName: r.employee_name,
            position: r.position,
            schoolName: r.school_name,
            phone: r.phone || '',
            city: r.city || '',
            registeredBy: r.registered_by_name || '',
            registeredById: r.registered_by_id,
            registeredByEmail: r.registered_by_email || '',
            registeredAt: r.registered_at,
          };
        })
      )
      .sort((a, b) => new Date(b.registeredAt || 0) - new Date(a.registeredAt || 0));

    res.json({ registrations });
  })
);

router.get(
  '/materials',
  safe('admin')(async (req, res) => {
    const rows = await db
      .prepare(
        `
        SELECT m.*, u.name AS created_by_name
        FROM seminar_materials m
        LEFT JOIN users u ON u.id = m.created_by
        WHERE m.archived_at IS NULL
        ORDER BY m.created_at DESC
        `
      )
      .all();
    res.json({ materials: rows.map(serializeMaterial) });
  })
);

router.get(
  '/announcements',
  safe('admin')(async (req, res) => {
    const rows = await db
      .prepare(
        `
        SELECT a.id, a.title, a.message, a.audience, a.recipient_count, a.created_at, a.sent_at,
               u.name AS created_by_name
        FROM announcements a
        LEFT JOIN users u ON u.id = a.created_by
        ORDER BY a.created_at DESC
        LIMIT 100
        `
      )
      .all();
    res.json({
      announcements: rows.map((r) => ({
        id: r.id,
        title: r.title,
        message: r.message,
        audience: r.audience,
        recipientCount: Number(r.recipient_count || 0),
        createdBy: r.created_by_name || '',
        createdAt: r.created_at,
        sentAt: r.sent_at,
      })),
    });
  })
);

router.post(
  '/materials',
  safe('admin')(async (req, res) => {
    const parsed = materialSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные', details: parsed.error.issues });
    const data = parsed.data;
    const info = await db
      .prepare(
        `INSERT INTO seminar_materials (title, description, url, category, material_type, event_id, created_by, published)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      )
      .run(data.title, data.description, data.url, data.category, data.materialType, data.eventId || null, req.user.id, data.published ? 1 : 0);
    const row = await db
      .prepare(
        `SELECT m.*, u.name AS created_by_name
         FROM seminar_materials m
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.id = ?`
      )
      .get(info.lastInsertRowid);
    res.json({ material: serializeMaterial(row) });
  })
);

router.put(
  '/materials/:id',
  safe('admin')(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректный ID материала' });
    const parsed = materialSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные', details: parsed.error.issues });
    const data = parsed.data;
    const result = await db
      .prepare(
        `UPDATE seminar_materials
         SET title = ?, description = ?, url = ?, category = ?, material_type = ?, event_id = ?, published = ?, updated_at = NOW()
         WHERE id = ? AND archived_at IS NULL`
      )
      .run(data.title, data.description, data.url, data.category, data.materialType, data.eventId || null, data.published ? 1 : 0, id);
    if (!result.rowCount) return res.status(404).json({ error: 'Материал не найден' });
    const row = await db
      .prepare(
        `SELECT m.*, u.name AS created_by_name
         FROM seminar_materials m
         LEFT JOIN users u ON u.id = m.created_by
         WHERE m.id = ?`
      )
      .get(id);
    res.json({ material: serializeMaterial(row) });
  })
);

router.delete(
  '/materials/:id',
  safe('admin')(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Некорректный ID материала' });
    await db.prepare('UPDATE seminar_materials SET published=0, archived_at=NOW() WHERE id = ?').run(id);
    res.json({ ok: true });
  })
);

router.post(
  '/announcements',
  safe('admin')(async (req, res) => {
    const parsed = announcementSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Некорректные данные', details: parsed.error.issues });
    const data = parsed.data;
    const recipients = await getAnnouncementRecipients(data.audience);
    const recipientIds = Array.from(new Set(recipients.map((r) => r.id).filter(Boolean)));

    const info = await db.transaction(async (tx) => {
      if (data.publication && !await destination(data.publication, tx)) return null;
      const result = await tx.prepare(
        'INSERT INTO announcements (title,message,audience,recipient_count,created_by,sent_at,publication_key) VALUES (?,?,?,?,?,NOW(),?) RETURNING id'
      ).run(data.title, data.message, data.audience, recipientIds.length, req.user.id, data.publication || null);
      if (recipientIds.length) {
        const holders = recipientIds.map(() => '?').join(',');
        const link = data.publication ? result.lastInsertRowid : null;
        if (link) await tx.prepare(
          'INSERT INTO publication_audience (announcement_id,user_id) SELECT CAST(? AS BIGINT),id FROM users WHERE id IN (' + holders + ')'
        ).run(link, ...recipientIds);
        await tx.prepare(
          "INSERT INTO notifications (user_id,type,title,message,entity_id) SELECT id,'admin_announcement',?,?,CAST(? AS BIGINT) FROM users WHERE id IN (" + holders + ')'
        ).run(data.title, data.message, link, ...recipientIds);
      }
      return result;
    })();
    if (!info) return res.status(400).json({ error: 'Публикация недоступна' });
    for (const userId of recipientIds) {
      notifyUser(userId, 'admin_announcement', {
        announcementId: info.lastInsertRowid,
        title: data.title,
        message: data.message,
      });
    }

    await sendPushToMany(recipientIds, {
      type: 'admin_announcement',
      title: data.title,
      body: data.message,
      url: data.publication ? '/#announcement/' + info.lastInsertRowid : '/',
      tag: `admin_announcement:${info.lastInsertRowid}`,
    });

    res.json({ ok: true, announcementId: info.lastInsertRowid, recipients: recipientIds.length });
  })
);

module.exports = router;
