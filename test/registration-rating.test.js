import { createRequire } from 'node:module';
import { afterAll, beforeAll, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = require('node:crypto').randomBytes(32).toString('hex');
process.env.YANDEX_API_KEY = '';
process.env.VAPID_PRIVATE_KEY = '';
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const { getRatingByUserId, recordActivity } = require('../server/rating');
const { saveProfile } = require('../server/services/profileService');
const { createEvent, registerForEvent, getEventById, cancelEventRegistration, confirmSpeaker } = require('../server/services/eventService');
const users = [];
const score = async user => (await getRatingByUserId(user.id)).totalScore;
const event = { title: 'Учебный семинар', description: 'Обмен опытом', date: '2020-03-02', max: 5 };
const entry = { employeeName: 'Участник', schoolName: 'Учебная школа', position: 'Директор' };

beforeAll(async () => {
  await migrateUp();
  for (let i = 0; i < 7; i++) {
    users.push(await db.prepare(
      "INSERT INTO users (name,email,password_hash,role,approval_status) VALUES (?,?,'-',?,'approved') RETURNING id,role,name"
    ).get('Учебный ' + i, 'test' + i + '@example.invalid', i === 0 ? 'admin' : 'director'));
  }
});
afterAll(async () => { await pool.end(); });

it('awards professional profile completion once even after activity history rotates', async () => {
  const person = users[1];
  const form = { experience: '', interests: '', city: '', strengths: [], skills: [] };
  await saveProfile(person.id, form);
  expect(await score(person)).toBe(0);
  form.experience = 'Наставничество';
  await saveProfile(person.id, form);
  await saveProfile(person.id, form);
  expect(await score(person)).toBe(5);
  await db.transaction(async trx => {
    for (let i = 0; i < 21; i++) await recordActivity(trx, person.id, 'test', 'Тест', 0);
  })();
  await saveProfile(person.id, { ...form, experience: 'Медиация' });
  expect(await score(person)).toBe(5);
  expect((await getRatingByUserId(person.id)).activities).toHaveLength(20);
});

it('limits each account separately and reverses points only for the original applicant', async () => {
  const [, , author, member, peer] = users;
  const first = (await createEvent(author, event)).event;
  const other = (await createEvent(author, { ...event, title: 'Вторая встреча' })).event;
  expect((await registerForEvent(member, first.id, entry)).ok).toBe(true);
  expect((await registerForEvent(member, first.id, { ...entry, employeeName: 'Другое имя' })).status).toBe(409);
  expect(await score(member)).toBe(2);
  expect((await registerForEvent(peer, first.id, entry)).ok).toBe(true);
  expect((await registerForEvent(member, other.id, entry)).ok).toBe(true);
  expect(await score(member)).toBe(4);
  const detail = (await getEventById(member, first.id)).event;
  expect(detail.alreadyRegistered).toBe(true);
  const id = detail.registrations.find(r => r.registeredBy === member.id).id;
  expect((await cancelEventRegistration(author, first.id, id)).ok).toBe(true);
  expect((await cancelEventRegistration(author, first.id, id)).status).toBe(404);
  expect(await score(member)).toBe(2);
  expect(await score(author)).toBe(20);
  expect(await score(peer)).toBe(2);
  expect((await getEventById(member, first.id)).event.alreadyRegistered).toBe(false);
  await registerForEvent(member, first.id, entry);
  expect(await score(member)).toBe(4);
});

it('requires independent confirmation of an actual speaker and never pays twice', async () => {
  const admin = users[0];
  const speaker = users[5];
  const past = (await createEvent(speaker, { ...event, isSpeaker: true })).event;
  expect(await score(speaker)).toBe(10);
  expect((await confirmSpeaker(speaker, past.id)).status).toBe(403);
  expect((await confirmSpeaker(admin, past.id)).ok).toBe(true);
  expect((await confirmSpeaker(admin, past.id)).status).toBe(409);
  expect(await score(speaker)).toBe(25);
  const future = (await createEvent(speaker, { ...event, date: '2099-12-12', isSpeaker: true })).event;
  expect((await confirmSpeaker(admin, future.id)).status).toBe(409);
  const noRequest = (await createEvent(speaker, event)).event;
  expect((await confirmSpeaker(admin, noRequest.id)).status).toBe(409);
  expect(await score(speaker)).toBe(45);
});

it('keeps legacy registrations and does not subtract unverified points', async () => {
  const member = users[6];
  const target = (await createEvent(users[0], event)).event;
  await db.prepare('INSERT INTO ratings (user_id,total_score) VALUES (?,64)').run(member.id);
  for (let n = 0; n < 2; n++) {
    await db.prepare("INSERT INTO event_registrations (event_id,employee_name,position,school_name,registered_by) VALUES (?,'Тест','-','-',?)")
      .run(target.id, member.id);
  }
  const ids = (await getEventById(member, target.id)).event.registrations.map(r => r.id);
  expect(ids).toHaveLength(2);
  await cancelEventRegistration(member, target.id, ids[0]);
  expect((await registerForEvent(member, target.id, entry)).status).toBe(409);
  expect(await score(member)).toBe(64);
});
