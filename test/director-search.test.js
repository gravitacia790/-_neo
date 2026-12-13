import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
const require = createRequire(import.meta.url);
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const service = require('../server/services/directorsService');
let viewer;
let target;

beforeAll(async () => {
  await migrateUp();
  const insert = (email, name, status = 'approved') => db.prepare(
    "INSERT INTO users (email, name, password_hash, role, approval_status) VALUES (?, ?, '-', 'director', ?) RETURNING id"
  ).get(email, name, status);
  viewer = { ...await insert('viewer@example.test', 'Тестовый наблюдатель'), role: 'director' };
  target = await insert('search@example.test', 'Елена Викторовна Громова');
  const unrelated = await insert('other@example.test', 'Елена Миронова');
  const pending = await insert('pending@example.test', 'Елена Громова', 'pending');
  for (const user of [target, pending]) {
    await db.prepare("INSERT INTO profiles (user_id, city, experience, is_mentor) VALUES (?, 'Химки', 'Робототехника и Ёлки', 1)").run(user.id);
    await db.prepare("INSERT INTO schools (user_id, name, useful_experience) VALUES (?, 'Лицей 100%_тест', 'Медиация')").run(user.id);
    await db.prepare("INSERT INTO profile_strengths (user_id, name, value) VALUES (?, 'Лидерство', 5)").run(user.id);
    await db.prepare("INSERT INTO profile_skills (user_id, name, level) VALUES (?, 'Переговоры', 5)").run(user.id);
    await db.prepare("INSERT INTO profile_tags (user_id, tag) VALUES (?, 'Команда')").run(user.id);
  }
  await db.prepare("INSERT INTO profiles (user_id, city, is_mentor) VALUES (?, 'Химки', 1)").run(unrelated.id);
  for (const user of [target, unrelated, pending]) {
    await db.prepare('INSERT INTO director_favorites (user_id, director_id) VALUES (?, ?)').run(viewer.id, user.id);
  }
});

afterAll(async () => { await pool.end(); });

const queries = ['Громова', 'Химки Громова', 'Елена Громова', 'Громова Елена',
  'Громова Химки', 'Химки Елена Громова', 'ГРОМОВА  химки', 'Громова ёлки',
  'Громова елки', 'Громова ЁЛКИ', 'Громова робототехника медиация',
  'Громова лидерство переговоры команда', '"Громова" Химки', 'Громова Громова',
  'Громова 100%_тест'];

for (const indexed of [false, true]) {
  describe(indexed ? 'with search index' : 'without search index', () => {
    beforeAll(async () => {
      if (indexed) await service.reindexDirector(target.id);
    });
    for (const [method, key] of [['listDirectors', 'directors'], ['listMentors', 'mentors'], ['listFavorites', 'favorites']]) {
      it.each(queries)(`${method} matches all words: %s`, async (q) => {
        const result = await service[method](viewer, { q, sort: 'name', limit: 1 });
        expect(result[key].map((row) => row.id), q).toEqual([target.id]);
        if (key === 'directors') expect(result.pagination.total, q).toBe(1);
      });
      it(`${method} requires every word and treats LIKE wildcards literally`, async () => {
        for (const q of ['Громова обсерватория', 'Громова 100_тест', 'Громова 100%Xтест']) {
          const result = await service[method](viewer, { q });
          expect(result[key], q).toEqual([]);
          if (key === 'directors') expect(result.pagination.total, q).toBe(0);
        }
      });
      it(`${method} preserves empty search, approval and favorite/mentor filters`, async () => {
        for (const q of ['', '   ', '"\'']) {
          const result = await service[method](viewer, { q });
          expect(result[key]).toHaveLength(key === 'directors' ? 3 : 2);
        }
      });
    }
  });
}

it('preserves both sources in the index and public card', async () => {
  await service.reindexDirector(target.id);
  const row = await db.prepare('SELECT content FROM director_search WHERE user_id = ?').get(target.id);
  expect(row.content.toLowerCase()).toContain('робототехника');
  expect(row.content.toLowerCase()).toContain('медиация');
  const { director: card } = await service.getDirectorById(viewer, target.id);
  expect(card.schoolExperience).toBe('Медиация');
  expect(card.uniqueExperience).toContain('Робототехника');
});
