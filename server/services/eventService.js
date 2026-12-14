const { db } = require('../db');
const { orderedEventIds, hasEventStarted } = require('./eventOrder');
const { cancelParticipation, awardOnce, recordActivity } = require('../rating');
const { broadcastAndInsert, notifyUser, insertNotification } = require('../ws');
const { sendPushToMany } = require('../push');

async function getSchoolName(userId) {
  const row = await db.prepare('SELECT name FROM schools WHERE user_id = ?').get(userId);
  return row ? row.name : 'Школа не указана';
}

function serializeRegistration(row, viewer, event) {
  const canSeePrivate =
    viewer && (viewer.role === 'admin' || event.creator_id === viewer.id || row.registered_by === viewer.id);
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
    canCancel: !!(viewer && (viewer.role === 'admin' || event.creator_id === viewer.id || row.registered_by === viewer.id)),
  };
}

async function listEvents(viewer, page, limit, eventId) {
  const offset = (page - 1) * limit;
  const filter = "deleted_at IS NULL AND status = 'published'" + (eventId ? ' AND id = ?' : '');
  const params = eventId ? [eventId] : [];
  // Legacy dates are free text. Only load full cards and registrations for the requested page.
  const dates = await db.prepare('SELECT id, date FROM events WHERE ' + filter).all(...params);
  const total = dates.length;
  const ids = orderedEventIds(dates).slice(offset, offset + limit);
  const rows = ids.length ? await db.prepare(
    "SELECT * FROM events WHERE deleted_at IS NULL AND status = 'published' AND id IN (" + ids.map(() => '?').join(',') + ')'
  ).all(...ids) : [];
  const byId = new Map(rows.map(row => [row.id, row]));
  const events = ids.map(id => byId.get(id)).filter(Boolean);
  if (!events.length) return { events: [], pagination: { page, limit, total, totalPages: Math.ceil(total / limit) } };

  const eventIds = events.map((e) => e.id);
  const placeholders = eventIds.map(() => '?').join(',');
  const creatorIds = [...new Set(events.map((e) => e.creator_id))];
  const allRegs = await db
    .prepare(
      `SELECT id, event_id, employee_name, position, school_name, phone, city, registered_by, registered_at FROM event_registrations WHERE event_id IN (${placeholders}) ORDER BY registered_at`
    )
    .all(...eventIds);
  const regsByEvent = {};
  for (const r of allRegs) {
    if (!regsByEvent[r.event_id]) regsByEvent[r.event_id] = [];
    regsByEvent[r.event_id].push(r);
  }
  const cPlaceholders = creatorIds.map(() => '?').join(',');
  const materialRows = await db
    .prepare(
      `SELECT id, title, description, url, category, material_type, event_id
       FROM seminar_materials
       WHERE published = 1 AND event_id IN (${placeholders})
       ORDER BY created_at DESC`
    )
    .all(...eventIds.map((id) => String(id)));
  const materialsByEvent = {};
  for (const m of materialRows) {
    if (!materialsByEvent[m.event_id]) materialsByEvent[m.event_id] = [];
    materialsByEvent[m.event_id].push({
      id: m.id,
      title: m.title,
      description: m.description || '',
      url: m.url,
      category: m.category,
      materialType: m.material_type || 'link',
    });
  }
  const creators = await db
    .prepare(
      `SELECT u.id, u.name, u.email, s.name AS school_name FROM users u LEFT JOIN schools s ON s.user_id = u.id WHERE u.id IN (${cPlaceholders})`
    )
    .all(...creatorIds);
  const creatorMap = {};
  for (const c of creators) creatorMap[c.id] = c;

  return {
    events: events.map((e) => {
      const c = creatorMap[e.creator_id];
      const canSeeCreatorEmail = viewer && (viewer.role === 'admin' || viewer.id === e.creator_id);
      return {
        id: e.id,
        title: e.title,
        date: e.date,
        publishedAt: e.created_at,
        description: e.description,
        max: e.max_participants,
        creator: c ? c.name : 'Неизвестно',
        creatorSchool: c ? c.school_name || 'Школа не указана' : '',
        creatorEmail: c && canSeeCreatorEmail ? c.email : '',
        creatorId: e.creator_id,
        status: e.status || 'published',
        materials: materialsByEvent[String(e.id)] || [],
        registrations: (regsByEvent[e.id] || []).map((r) => serializeRegistration(r, viewer, e)),
        alreadyRegistered: !!viewer && (regsByEvent[e.id] || []).some(r => String(r.registered_by) === String(viewer.id)),
      };
    }),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
}

async function createEvent(user, data) {
  const row = await db.transaction(async trx => {
    const created = await trx.prepare(
      'INSERT INTO events (title, date, description, max_participants, creator_id, speaker_requested) VALUES (?, ?, ?, ?, ?, ?) RETURNING *'
    ).get(data.title, data.date, data.description, data.max, user.id, !!data.isSpeaker);
    await recordActivity(trx, user.id, 'create_event', `Создал мероприятие "${data.title}"`, 10);
    return created;
  })();
  const author = user.name.trim().replace(/\s+/g, ' ');
  const recipients = await broadcastAndInsert('event_created', 'Новое мероприятие', `Организатор — ${author}. «${data.title}»`, null, row.id);
  await sendPushToMany(
    recipients,
    {
      type: 'event_created',
      title: `Организатор — ${author}`,
      body: `Новое мероприятие «${data.title}»`,
      url: `/#events/${row.id}/register`,
      tag: `event_created:${row.id}`,
    }
  );
  return {
    event: {
      id: row.id,
      title: row.title,
      date: row.date,
      publishedAt: row.created_at,
      description: row.description,
      max: row.max_participants,
      creator: user.name,
      creatorSchool: await getSchoolName(user.id),
      creatorEmail: user.email,
      creatorId: user.id,
      registrations: [],
    },
  };
}

async function confirmSpeaker(admin, eventId) {
  return db.transaction(async trx => {
    const event = await trx.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL FOR UPDATE').get(eventId);
    if (!event) return { status: 404, error: 'Мероприятие не найдено' };
    if (admin.role !== 'admin' || String(admin.id) === String(event.creator_id)) {
      return { status: 403, error: 'Выступление должен подтвердить другой администратор' };
    }
    if (!event.speaker_requested || event.status === 'draft' || !hasEventStarted(event.date)) {
      return { status: 409, error: 'Проверьте дату мероприятия и заявку на выступление' };
    }
    if (event.speaker_confirmed_at) return { status: 409, error: 'Выступление уже подтверждено' };
    await awardOnce(trx, event.creator_id, 'speaker:' + event.id, 'speaker', `Подтверждено выступление на «${event.title}»`, 15);
    await trx.prepare('UPDATE events SET speaker_confirmed_at = NOW() WHERE id = ?').run(event.id);
    return { ok: true };
  })();
}

async function registerForEvent(user, eventId, data) {
  const result = await db.transaction(async (trx) => {
    const ev = await trx
      .prepare("SELECT * FROM events WHERE id = ? AND deleted_at IS NULL AND status = 'published' FOR UPDATE")
      .get(eventId);
    if (!ev) return { error: 'Мероприятие не найдено', status: 404 };
    const duplicate = await trx.prepare('SELECT id FROM event_registrations WHERE event_id = ? AND registered_by = ?')
      .get(ev.id, user.id);
    if (duplicate) return { error: 'Вы уже записаны на это мероприятие', status: 409 };
    const countRow = await trx
      .prepare('SELECT COUNT(*) AS c FROM event_registrations WHERE event_id = ?')
      .get(ev.id);
    const count = Number(countRow.c);
    if (count >= ev.max_participants) return { error: 'Максимум участников', status: 409 };
    const registration = await trx
      .prepare(
        'INSERT INTO event_registrations (event_id, employee_name, position, school_name, phone, city, registered_by) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id'
      )
      .run(ev.id, data.employeeName, data.position, data.schoolName, data.phone || '', data.city || '', user.id);
    await awardOnce(trx, user.id, 'event-registration:' + registration.lastInsertRowid, 'participation',
      `Запись на «${ev.title}»`, 2);
    return { ev, registrationId: registration.lastInsertRowid };
  })();
  if (result.error) return result;

  const organizer = await db.prepare(
    "SELECT id FROM users WHERE id = ? AND (role = 'admin' OR approval_status = 'approved')"
  ).get(result.ev.creator_id);
  const participant = data.employeeName.trim().replace(/\s+/g, ' ');
  const message = `${participant} · «${result.ev.title}»`;
  if (organizer) {
    await insertNotification(organizer.id, 'event_registered', 'Новый участник', message, result.ev.id);
    if (Number(organizer.id) !== Number(user.id)) {
      notifyUser(organizer.id, 'event_registered', {
        title: 'Новый участник', message, eventId: result.ev.id, employeeName: participant, registeredBy: user.name,
      });
    }
  }
  // The bell is for the organizer. The push goes to other approved directors.
  const audience = await db.prepare(
    "SELECT id FROM users WHERE role = 'director' AND approval_status = 'approved' AND id != ?"
  ).all(user.id);
  await sendPushToMany(audience.map(row => row.id), {
    type: 'event_registered',
    title: `Новый участник — ${participant}`,
    body: `«${result.ev.title}»`,
    url: `/#events/${result.ev.id}`,
    tag: `event_registered:${result.ev.id}:${result.registrationId}`,
  });
  return { ok: true };
}

async function updateEvent(user, eventId, data) {
  const ev = await db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(eventId);
  if (!ev) return { error: 'Не найдено', status: 404 };
  if (ev.creator_id !== user.id && user.role !== 'admin') return { error: 'Редактировать можно только свои мероприятия', status: 403 };
  await db
    .prepare(
      `UPDATE events
       SET title = ?, date = ?, description = ?, max_participants = ?, status = ?, updated_at = NOW()
       WHERE id = ?`
    )
    .run(data.title, data.date, data.description, data.max, data.status || ev.status || 'published', ev.id);
  const row = await db.prepare('SELECT * FROM events WHERE id = ?').get(ev.id);
  return {
    event: {
      id: row.id,
      title: row.title,
      date: row.date,
      publishedAt: row.created_at,
      description: row.description,
      max: row.max_participants,
      status: row.status || 'published',
      creatorId: row.creator_id,
      updatedAt: row.updated_at,
    },
  };
}

async function cancelEventRegistration(user, eventId, registrationId) {
  const row = await db
    .prepare(
      `SELECT r.id, r.registered_by, r.employee_name, e.creator_id, e.title
       FROM event_registrations r
       JOIN events e ON e.id = r.event_id
       WHERE r.id = ? AND r.event_id = ? AND e.deleted_at IS NULL`
    )
    .get(registrationId, eventId);
  if (!row) return { error: 'Регистрация не найдена', status: 404 };
  const canCancel = user.role === 'admin' || row.creator_id === user.id || row.registered_by === user.id;
  if (!canCancel) return { error: 'Недостаточно прав для отмены регистрации', status: 403 };
  return db.transaction(async trx => {
    const removed = await trx.prepare('DELETE FROM event_registrations WHERE id = ? AND event_id = ? RETURNING id')
      .get(row.id, eventId);
    if (!removed) return { error: 'Регистрация не найдена', status: 404 };
    await cancelParticipation(trx, row.registered_by, 'event-registration:' + row.id, `Отмена записи на «${row.title}»`);
    return { ok: true };
  })();
}

async function deleteEvent(user, eventId) {
  const ev = await db.prepare('SELECT * FROM events WHERE id = ? AND deleted_at IS NULL').get(eventId);
  if (!ev) return { error: 'Не найдено', status: 404 };
  if (ev.creator_id !== user.id && user.role !== 'admin') return { error: 'Удалять можно только свои мероприятия', status: 403 };
  await db.prepare('UPDATE events SET deleted_at = NOW() WHERE id = ?').run(ev.id);
  const recipients = await broadcastAndInsert('event_deleted', 'Мероприятие удалено', `Мероприятие "${ev.title}" удалено`, ev.creator_id, ev.id);
  await sendPushToMany(
    recipients,
    {
      type: 'event_deleted',
      title: 'Мероприятие удалено',
      body: `Мероприятие "${ev.title}" удалено`,
      url: '/#events',
      tag: `event_deleted:${ev.id}`,
    }
  );
  return { ok: true };
}

async function getEventById(viewer, eventId) {
  const result = await listEvents(viewer, 1, 1, eventId);
  return result.events.length ? { event: result.events[0] } : { error: 'Мероприятие недоступно: оно удалено или больше не опубликовано', status: 404 };
}

module.exports = { cancelEventRegistration, confirmSpeaker, createEvent, deleteEvent, getEventById, listEvents, registerForEvent, updateEvent };
