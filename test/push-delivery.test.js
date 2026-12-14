import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'push-test-secret-at-least-32-characters-long';
process.env.ADMIN_EMAIL = 'push-admin@example.test';
process.env.ADMIN_PASSWORD = 'SyntheticAdmin123!';
process.env.REDIS_ENABLED = 'false';
const require = createRequire(import.meta.url);
const webPush = require('web-push');
const keys = webPush.generateVAPIDKeys();
process.env.VAPID_SUBJECT = 'mailto:push-admin@example.test';
process.env.VAPID_PUBLIC_KEY = keys.publicKey;
process.env.VAPID_PRIVATE_KEY = keys.privateKey;
const send = vi.spyOn(webPush, 'sendNotification').mockResolvedValue({ statusCode: 201 });
const { init, db, pool } = require('../server/db');
const push = require('../server/push');
const contacts = require('../server/services/phoneVisibilityService');
const events = require('../server/services/eventService');
let requester, target;
const device = (id) => ({ endpoint: `https://push.example.test/${id}`, keys: { p256dh: 'synthetic-p256dh-key', auth: 'synthetic-auth-key' } });

beforeAll(async () => {
  await init();
  [requester, target] = await db.prepare("SELECT id, name, email, role FROM users WHERE role = 'director' ORDER BY id LIMIT 2").all();
  await db.prepare("UPDATE users SET phone = '+79990000000', phone_public = FALSE WHERE id = ?").run(target.id);
  await push.saveSubscription(requester.id, device(requester.id));
  await push.saveSubscription(target.id, device(target.id));
});
beforeEach(async () => {
  send.mockReset();
  send.mockResolvedValue({ statusCode: 201 });
  await db.prepare('DELETE FROM phone_visibility_requests').run();
});
afterAll(async () => { send.mockRestore(); await pool.end(); });

it('sends one private contact request push and no duplicate on repeated requests', async () => {
  const request = await contacts.createPhoneVisibilityRequest(requester, target.id);
  expect(request.status).toBe('pending');
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].endpoint).toBe(device(target.id).endpoint);
  const payload = JSON.parse(send.mock.calls[0][1]);
  expect(payload).toMatchObject({ type: 'phone_visibility_request', url: '/#notifications' });
  expect(payload.body).not.toContain('+79990000000');
  await contacts.createPhoneVisibilityRequest(requester, target.id);
  expect(send).toHaveBeenCalledOnce();
  const notification = await db.prepare('SELECT entity_id FROM notifications WHERE user_id = ? AND type = ?').get(target.id, 'phone_visibility_request');
  expect(Number(notification.entity_id)).toBe(Number(request.requestId));
});

it('notifies the requester after approval without disclosing the phone in the push', async () => {
  const request = await contacts.createPhoneVisibilityRequest(requester, target.id);
  send.mockClear();
  await contacts.respondToPhoneVisibilityRequest(target, request.requestId, 'approved');
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].endpoint).toBe(device(requester.id).endpoint);
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ type: 'phone_visibility_response', url: '/#notifications' });
  expect(send.mock.calls[0][1]).not.toContain('+79990000000');
});

it('sends event announcements and registration pushes to the right devices', async () => {
  const result = await events.createEvent(target, { title: 'Push event', date: '2027-01-10T10:00', description: 'Test', max: 20 });
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, raw] of send.mock.calls) {
    expect(JSON.parse(raw)).toMatchObject({
      type: 'event_created', title: 'Организатор — ' + target.name, body: 'Новое мероприятие «Push event»',
      url: '/#events/' + result.event.id + '/register',
    });
    expect(raw).not.toContain(target.email);
  }
  send.mockClear();
  await events.registerForEvent(requester, result.event.id, { employeeName: 'Test employee', position: 'Teacher', schoolName: 'Test school' });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].endpoint).toBe(device(target.id).endpoint);
  const first = JSON.parse(send.mock.calls[0][1]);
  expect(first).toMatchObject({
    type: 'event_registered', url: '/#events/' + result.event.id,
    title: 'Новый участник — Test employee', body: '«Push event»',
  });
  const third = await db.prepare("SELECT id, name FROM users WHERE role = 'director' AND approval_status = 'approved' ORDER BY id LIMIT 1 OFFSET 2").get();
  send.mockClear();
  await events.registerForEvent(third, result.event.id, {
    employeeName: 'Второй участник', position: 'Teacher', schoolName: 'School', phone: '+70000000000',
  });
  expect(send.mock.calls.map(([sub]) => sub.endpoint).sort()).toEqual([device(requester.id).endpoint, device(target.id).endpoint].sort());
  const second = JSON.parse(send.mock.calls[0][1]);
  expect(second.title).toContain('Второй участник');
  expect(second.tag).not.toBe(first.tag);
  expect(send.mock.calls[0][1]).not.toContain('+70000000000');
  send.mockClear();
  await events.deleteEvent(target, result.event.id);
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ type: 'event_deleted', url: '/#events' });
});

it('alerts other approved directors when the organizer signs up and skips duplicates', async () => {
  const admin = await db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get();
  const inactive = await db.prepare("INSERT INTO users (name,email,password_hash,role,approval_status) VALUES ('Pending','other-pending@example.test','-','director','pending') RETURNING id").get();
  for (const row of [admin, inactive]) await push.saveSubscription(row.id, device(row.id));
  try {
    const { event } = await events.createEvent(target, { title: 'Обмен опытом', date: '2027-01-10T10:00', description: 'Test', max: 5 });
    send.mockClear();
    const data = { employeeName: target.name, position: 'Director', schoolName: 'School' };
    expect((await events.registerForEvent(target, event.id, data)).ok).toBe(true);
    expect((await events.registerForEvent(target, event.id, data)).status).toBe(409);
    expect(send.mock.calls.map(([sub]) => sub.endpoint)).toEqual([device(requester.id).endpoint]);
    expect(JSON.parse(send.mock.calls[0][1]).title).toContain(target.name);
  } finally {
    for (const row of [admin, inactive]) await push.removeSubscription(row.id, device(row.id).endpoint);
  }
});

it('only the recipient receives a neutral alert and the message stays in the conversation', async () => {
  const messages = require('../server/services/messagesService');
  const text = 'PERSONAL_MESSAGE_123';
  await messages.sendMessage(requester.id, target.id, text);
  expect(send).toHaveBeenCalledOnce();
  const [subscription, payload] = send.mock.calls[0];
  expect(subscription.endpoint).toBe(device(target.id).endpoint);
  expect(JSON.parse(payload)).toMatchObject({ type: 'message_new', title: 'Новое сообщение', tag: 'message_new' });
  expect(payload).not.toContain(requester.name);
  expect(payload).not.toContain(text);
  expect((await messages.listMessages(target.id)).messages.some(row => row.text === text)).toBe(true);
});

it('keeps inactive accounts out of both the bell and pushes even with a subscription', async () => {
  const inactive = await db.prepare("INSERT INTO users (name,email,password_hash,role,approval_status) VALUES ('Pending','pending@example.test','-','director','pending') RETURNING id").get();
  await push.saveSubscription(inactive.id, device(inactive.id));
  await push.sendPushToUser(inactive.id, { title: 'Must not be sent' });
  await push.sendPushToMany([inactive.id], { title: 'Must not be sent' });
  expect(send).not.toHaveBeenCalled();
  const { event } = await events.createEvent(target, { title: 'Audience check', date: '2027-01-10T10:00', description: 'Test', max: 10 });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls.map(([sub]) => sub.endpoint)).not.toContain(device(inactive.id).endpoint);
  const recipients = await db.prepare("SELECT user_id FROM notifications WHERE type = 'event_created' AND entity_id = ?").all(event.id);
  expect(recipients.map(row => Number(row.user_id))).not.toContain(inactive.id);
  expect(recipients.map(row => Number(row.user_id))).toContain(requester.id);
  const ids = await require('../server/ws').broadcastAndInsert('gl_registered', 'Запись', 'Имя участника', requester.id);
  expect(ids).toContain(target.id);
  expect(ids).not.toContain(requester.id);
  expect(ids).not.toContain(inactive.id);
});

it('does not send decisions or registration details after the recipient loses approval', async () => {
  const { requestId } = await contacts.createPhoneVisibilityRequest(requester, target.id);
  const { event } = await events.createEvent(requester, { title: 'Проверка статуса', date: '2027-01-10T10:00', description: 'Test', max: 5 });
  send.mockClear();
  await db.prepare("UPDATE users SET approval_status = 'pending' WHERE id = ?").run(requester.id);
  try {
    await contacts.respondToPhoneVisibilityRequest(target, requestId, 'rejected');
    const registration = await events.registerForEvent(target, event.id, { employeeName: 'Example', position: 'Teacher', schoolName: 'School' });
    expect(registration.ok).toBe(true);
    const notices = await db.prepare(
      "SELECT id FROM notifications WHERE user_id = ? AND ((type = 'event_registered' AND entity_id = ?) OR (type = 'phone_visibility_response' AND entity_id = ?))"
    ).all(requester.id, event.id, requestId);
    expect(notices).toHaveLength(0);
    expect(send).not.toHaveBeenCalled();
  } finally {
    await db.prepare("UPDATE users SET approval_status = 'approved' WHERE id = ?").run(requester.id);
  }
});

it('removes expired device subscriptions and keeps temporary failures for retry', async () => {
  send.mockRejectedValueOnce({ statusCode: 410 });
  expect(await push.sendPushToUser(target.id, { title: 'Test' })).toMatchObject({ delivered: 0 });
  expect(await db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id = ?').all(target.id)).toHaveLength(0);
  await push.saveSubscription(target.id, device(target.id));
  send.mockRejectedValueOnce({ statusCode: 503 });
  await push.sendPushToUser(target.id, { title: 'Test' });
  expect(await db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id = ?').all(target.id)).toHaveLength(1);
});
