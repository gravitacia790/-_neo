import { createRequire } from 'node:module';
import { afterAll, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = require('node:crypto').randomBytes(32).toString('hex');
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const { listEvents } = require('../server/services/eventService');
const { orderedEventIds } = require('../server/services/eventOrder');
afterAll(async () => { await pool.end(); });

it('uses Moscow time, keeps date-only events through midnight and resolves ties by id', () => {
  const rows = [
    { id: 1, date: '2027-01-01' },
    { id: 2, date: '1 января 2027, 23:45' },
    { id: 3, date: '2027-01-01T20:45:00Z' },
    { id: 4, date: '2027-01-02T00:00' },
    { id: 5, date: '2027-01-01T23:29' },
  ];
  expect(orderedEventIds(rows, Date.parse('2027-01-01T20:30Z'))).toEqual([1,3,2,4,5]);
  expect(orderedEventIds(rows, Date.parse('2027-01-01T21:00Z'))).toEqual([4,3,2,5,1]);
});

it('orders all published events before paging and preserves unknown dates', async () => {
  await migrateUp();
  await db.exec("INSERT INTO users (email,name,password_hash) VALUES ('owner@example.test','Автор','-')");
  const dates = ['15 января 2099, 09:00', ...Array(20).fill('2099-02-01T10:00'),
    '2001-02-10', 'согласуется', '2002-01-01', '31 февраля 2099', '2099-01-15T06:30:00Z'];
  for (const [i, date] of dates.entries()) {
    await db.prepare("INSERT INTO events (title,date,description,creator_id) VALUES (?,?,'-',1)").run(String(i), date);
  }
  const first = await listEvents(null, 1, 20);
  const second = await listEvents(null, 2, 20);
  expect(first.pagination).toMatchObject({ total: 26, totalPages: 2 });
  expect(first.events.map(e => e.date).slice(0, 2)).toEqual([dates[0], dates[25]]);
  const all = first.events.concat(second.events);
  expect(new Set(all.map(e => e.id)).size).toBe(26);
  expect(all.slice(-4,-2).map(e => e.date)).toEqual(['2002-01-01','2001-02-10']);
  expect(all.slice(-2).map(e => e.date).sort()).toEqual(['31 февраля 2099','согласуется']);
});
