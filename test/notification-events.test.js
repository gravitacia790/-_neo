import { beforeAll, beforeEach, afterAll, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import supertest from 'supertest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'notification-events-test-secret-at-least-32-characters';
process.env.ADMIN_EMAIL = 'notification-admin@example.test';
process.env.ADMIN_PASSWORD = 'SyntheticAdmin123!';
process.env.REDIS_ENABLED = 'false';
process.env.VAPID_PUBLIC_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
process.env.VAPID_SUBJECT = '';
const require = createRequire(import.meta.url);
const { init, db, pool } = require('../server/db');
const { signToken } = require('../server/auth');
const { createApp } = require('../server');
let client, csrf, creator, colleague, creatorToken, colleagueToken;

beforeAll(async () => {
  await init();
  [creator, colleague] = await db.prepare("SELECT id, name, email, role FROM users WHERE role = 'director' ORDER BY id LIMIT 2").all();
  creatorToken = signToken(creator);
  colleagueToken = signToken(colleague);
  client = supertest.agent(createApp());
  const bootstrap = await client.get('/api/auth/me');
  csrf = bootstrap.headers['set-cookie'].find(value => value.startsWith('csrf=')).split(';')[0].slice(5);
});
beforeEach(async () => {
  await db.prepare('DELETE FROM notifications').run();
  await db.prepare('DELETE FROM phone_visibility_requests').run();
});
afterAll(async () => { await pool.end(); });
const post = (url, token) => client.post(url).set('X-CSRF-Token', csrf).set('Authorization', `Bearer ${token}`);
const remove = (url, token) => client.delete(url).set('X-CSRF-Token', csrf).set('Authorization', `Bearer ${token}`);
const get = (url, token) => client.get(url).set('Authorization', `Bearer ${token}`);
const eventData = { title: 'Точное мероприятие', date: '2027-01-20T10:00', description: 'Проверка перехода из колокольчика', max: 30 };
async function createEvent() {
  const response = await post('/api/events', creatorToken).send(eventData);
  expect(response.status).toBe(200);
  return response.body.event;
}
async function insertNotice(userId, read) {
  const result = await db.prepare('INSERT INTO notifications (user_id, type, title, message, read) VALUES (?, ?, ?, ?, ?) RETURNING id').run(userId, 'info', 'Проверка', 'Сообщение', read);
  return result.lastInsertRowid;
}

it('stores the exact event ID in notifications and opens an event outside the first page', async () => {
  const event = await createEvent();
  const notices = await get('/api/notifications', colleagueToken);
  expect(notices.status).toBe(200);
  expect(notices.body.items).toEqual(expect.arrayContaining([expect.objectContaining({
    type: 'event_created', entity_id: event.id, event_id: event.id, event_status: 'published', event_creator_id: creator.id,
  })]));
  for (let index = 0; index < 21; index++) {
    await db.prepare('INSERT INTO events (title, date, description, max_participants, creator_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('Более новое ' + index, eventData.date, 'Описание', 30, creator.id, new Date(Date.now() + 60000 + index * 1000));
  }
  const firstPage = await get('/api/events', colleagueToken);
  expect(firstPage.body.events.some(item => item.id === event.id)).toBe(false);
  const detail = await get('/api/events/' + event.id, colleagueToken);
  expect(detail.status).toBe(200);
  expect(detail.body.event.title).toBe(eventData.title);
  expect(detail.body.event.creatorEmail).toBe('');
});

it('deletes only the notification and preserves the event and participant registration', async () => {
  const event = await createEvent();
  const registration = await post('/api/events/' + event.id + '/register', colleagueToken).send({ employeeName: 'Участник', position: 'Директор', schoolName: 'Школа', phone: '+79990000000', city: 'МО' });
  expect(registration.status).toBe(200);
  const notices = await get('/api/notifications', colleagueToken);
  const notice = notices.body.items.find(item => item.type === 'event_created');
  const deleted = await remove('/api/notifications/' + notice.id, colleagueToken);
  expect(deleted.status).toBe(200);
  expect(deleted.body.unread).toBe(notices.body.unread - 1);
  expect(await db.prepare('SELECT id FROM notifications WHERE id = ?').get(notice.id)).toBeNull();
  const detail = await get('/api/events/' + event.id, colleagueToken);
  expect(detail.body.event.registrations).toHaveLength(1);
  expect(detail.body.event.registrations[0].employeeName).toBe('Участник');
});

it('rejects removal of another user notification, invalid IDs and requests without CSRF or authentication', async () => {
  const id = await insertNotice(creator.id, 0);
  expect((await remove('/api/notifications/' + id, colleagueToken)).status).toBe(404);
  expect((await remove('/api/notifications/not-an-id', creatorToken)).status).toBe(400);
  expect((await client.delete('/api/notifications/' + id).set('Authorization', `Bearer ${creatorToken}`)).status).toBe(403);
  expect((await client.delete('/api/notifications/' + id).set('X-CSRF-Token', csrf)).status).toBe(401);
  expect(await db.prepare('SELECT id FROM notifications WHERE id = ?').get(id)).not.toBeNull();
});

it('clears only own read notices and protects unanswered contact requests', async () => {
  const readId = await insertNotice(creator.id, 1);
  const unreadId = await insertNotice(creator.id, 0);
  const otherId = await insertNotice(colleague.id, 1);
  const request = await post('/api/phone-visibility-requests/' + creator.id, colleagueToken).send({});
  expect(request.status).toBe(200);
  const pending = await db.prepare('SELECT id FROM notifications WHERE user_id = ? AND type = ?').get(creator.id, 'phone_visibility_request');
  await db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(pending.id);
  const before = await get('/api/notifications', creatorToken);
  expect(before.body.clearableRead).toBe(1);
  expect((await remove('/api/notifications/' + pending.id, creatorToken)).status).toBe(409);
  const cleared = await remove('/api/notifications/read', creatorToken);
  expect(cleared.status).toBe(200);
  expect(cleared.body.removed).toBe(1);
  expect(cleared.body.unread).toBe(1);
  expect(await db.prepare('SELECT id FROM notifications WHERE id = ?').get(readId)).toBeNull();
  for (const id of [unreadId, otherId, pending.id]) expect(await db.prepare('SELECT id FROM notifications WHERE id = ?').get(id)).not.toBeNull();
  expect((await get('/api/notifications', creatorToken)).body.clearableRead).toBe(0);
  const approved = await client.put('/api/phone-visibility-requests/' + request.body.requestId).set('Authorization', `Bearer ${creatorToken}`).set('X-CSRF-Token', csrf).send({ decision: 'approved' });
  expect(approved.status).toBe(200);
  expect((await remove('/api/notifications/' + pending.id, creatorToken)).status).toBe(200);
  expect((await db.prepare('SELECT status FROM phone_visibility_requests WHERE id = ?').get(request.body.requestId)).status).toBe('approved');
});

it('does not offer access to archived or deleted events', async () => {
  const event = await createEvent();
  await db.prepare("UPDATE events SET status = 'archived' WHERE id = ?").run(event.id);
  expect((await get('/api/events/' + event.id, colleagueToken)).status).toBe(404);
  const notices = await get('/api/notifications', colleagueToken);
  expect(notices.body.items.find(item => item.entity_id === event.id).event_status).toBe('archived');
  await db.prepare("UPDATE events SET status = 'published', deleted_at = NOW() WHERE id = ?").run(event.id);
  expect((await get('/api/events/' + event.id, colleagueToken)).status).toBe(404);
  expect((await get('/api/events/not-an-id', colleagueToken)).status).toBe(400);
});
