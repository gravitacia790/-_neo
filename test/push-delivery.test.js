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
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ type: 'event_created', url: `/#events/${result.event.id}/register` });
  send.mockClear();
  await events.registerForEvent(requester, result.event.id, { employeeName: 'Test employee', position: 'Teacher', schoolName: 'Test school' });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0].endpoint).toBe(device(target.id).endpoint);
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ type: 'event_registered', url: `/#events/${result.event.id}` });
  send.mockClear();
  await events.deleteEvent(target, result.event.id);
  expect(send).toHaveBeenCalledOnce();
  expect(JSON.parse(send.mock.calls[0][1])).toMatchObject({ type: 'event_deleted', url: '/#events' });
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
