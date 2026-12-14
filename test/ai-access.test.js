import { createRequire } from 'node:module';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import supertest from 'supertest';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'synthetic-ai-access-secret-for-local-testing';
process.env.ADMIN_EMAIL = 'admin@example.test';
process.env.ADMIN_PASSWORD = 'SyntheticAdmin123!';
process.env.YANDEX_FOLDER_ID = 'fixture-folder';
process.env.YANDEX_API_KEY = 'fixture';
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const { signToken } = require('../server/auth');
const { createApp } = require('../server');
const { sendMessage } = require('../server/services/aiAssistantService');
const { reindexDirectorAi, searchDirectors } = require('../server/services/aiSearchService');
const { generatePlan } = require('../server/services/developmentAiService');
const { requirePermission } = require('../server/services/aiAccess');

const viewer = { id: 1, role: 'director', email: 'viewer@example.test', name: 'Автор' };
const task = 'Как организовать практикум?';
const provider = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ output_text: 'Совет' }) }));
const grant = (id, purpose) => db.prepare(
  "INSERT INTO ai_permissions (user_id,purpose,policy_version,evidence_ref) VALUES (?,?,'v1','test')"
).run(id, purpose);

beforeAll(async () => {
  await migrateUp();
  await db.exec(`INSERT INTO users (email,name,password_hash,role,approval_status) VALUES
    ('viewer@example.test','Автор','-','director','approved'),
    ('peer@example.test','Коллега','-','director','approved');
    INSERT INTO profiles (user_id,consent) VALUES (1,1)`);
  vi.stubGlobal('fetch', provider);
});
beforeEach(async () => {
  process.env.AI_ACCESS_MODE = 'individual';
  delete process.env.AI_BASIS_REF;
  await db.exec("DELETE FROM ai_control_log; DELETE FROM ai_exclusions; UPDATE ai_control SET revision=0, binding='', features=''");
  process.env.EXTERNAL_AI_ENABLED = 'true';
  process.env.EXTERNAL_AI_FEATURES = 'advice';
  process.env.AI_POLICY_VERSION = 'v1';
  await db.exec('DELETE FROM ai_permissions; DELETE FROM ai_messages; DELETE FROM ai_conversations; DELETE FROM director_ai_profiles');
  provider.mockClear();
});
const access = require('../server/services/aiAccess');
it('topics sends identical fixed prompts for different directors and never embeds or sends the local query', async () => {
  process.env.AI_ACCESS_MODE = 'topics';
  process.env.EXTERNAL_AI_FEATURES = 'advice,plan,search,index';
  delete process.env.AI_POLICY_VERSION;
  expect((await access.status()).features).toEqual(['advice', 'search', 'plan']);
  const q = 'Помоги организовать наставничество. Анна Миронова, школа № 652, demo@example.invalid, Неизвестноеслово.';
  await sendMessage(viewer, null, q);
  await sendMessage({ ...viewer, id: 2 }, null, 'Наставничество для коллег. УникальныйМаркер.');
  const [a,b] = provider.mock.calls.map(call => JSON.parse(call[1].body));
  expect(a.input).toContain('наставничество');
  expect(a.input).not.toMatch(/652|Маркер|Миронова|demo|Неизвестноеслово|ЛИЦО/);
  expect(a).toEqual(b);
  expect(a.store).toBe(false);
  await expect(sendMessage(viewer, null, 'Уникальная строка без темы')).rejects.toMatchObject({ status: 422 });
  await expect(access.setControl(1, 0, ['index'])).rejects.toMatchObject({ status: 400 });
  expect(await reindexDirectorAi(1)).toMatchObject({ skipped: true });
  await db.exec("INSERT INTO profiles(user_id,experience) VALUES (2,'Школьная медиация')");
  const found = await sendMessage(viewer, null, 'Кто внедрил школьную медиацию?', 'search');
  expect(found.matches).toHaveLength(1);
  await access.revokePermission(2, 'index');
  expect((await searchDirectors(viewer,'Школьная медиация')).matches).toHaveLength(0);
  expect(provider).toHaveBeenCalledTimes(2);
  await access.setControl(1, 0, []);
  await expect(sendMessage(viewer, null, q)).rejects.toMatchObject({ status: 403 });
  expect((await access.status()).features).toEqual([]);
  expect(await db.prepare('SELECT id FROM ai_permissions').all()).toEqual([]);
});

it('topics rejects a raw payload and builds plan prompts only from internal labels', async () => {
  process.env.AI_ACCESS_MODE = 'topics';
  process.env.EXTERNAL_AI_FEATURES = 'advice,plan,search';
  const client = require('../server/services/aiClient').getAiClient('test','advice');
  expect(() => client.request('responses', { input: 'Запрос о наставничестве' }, 1000)).toThrow();
  expect(() => client.request('embeddings', { input: 'Профиль' }, 1000)).toThrow();
  await db.exec("UPDATE profiles SET experience='КонтрольныйМаркер' WHERE user_id=1");
  provider.mockImplementationOnce(async () => ({ ok: true, status: 200, json: async () => ({
    output_text: JSON.stringify({ title: 'План', actions: [1,2,3,4].map(weekNumber => ({ title: 'Задача', description: 'Детали', weekNumber })) })
  }) }));
  await generatePlan(viewer, 'Медиация в центре «КонтрольныйМаркер»');
  expect(provider).toHaveBeenCalledOnce();
  const body = JSON.parse(provider.mock.calls[0][1].body);
  expect(body.input).toContain('школьная медиация');
  expect(body.input).not.toContain('КонтрольныйМаркер');
});
function central() {
  process.env.AI_ACCESS_MODE = 'central';
  process.env.AI_BASIS_REF = 'fixture-only';
  process.env.EXTERNAL_AI_FEATURES = 'advice,plan,search,index';
}

it('central access requires a configured basis, an admin switch and current approval, without creating grants', async () => {
  central();
  await grant(1, 'advice');
  await expect(requirePermission(1, 'advice')).rejects.toMatchObject({ status: 403 });
  delete process.env.AI_BASIS_REF;
  await expect(access.setControl(1, 0, ['advice'])).rejects.toMatchObject({ status: 400 });
  central();
  await expect(access.setControl(1, 0, ['search'])).rejects.toMatchObject({ status: 400 });
  await access.setControl(1, 0, ['advice']);
  await expect(access.setControl(1, 0, [])).rejects.toMatchObject({ status: 409 });
  const { id } = await db.prepare("INSERT INTO users (email,name,password_hash,role,approval_status) VALUES ('new@example.test','Test','-','director','pending') RETURNING id").get();
  await expect(requirePermission(id, 'advice')).rejects.toMatchObject({ status: 403 });
  await db.prepare("UPDATE users SET approval_status='approved' WHERE id=?").run(id);
  await requirePermission(id, 'advice');
  await requirePermission(2, 'advice');
  await expect(requirePermission(2, 'index')).rejects.toMatchObject({ status: 403 });
  expect(await db.prepare('SELECT id FROM ai_permissions').all()).toHaveLength(1);
  process.env.AI_POLICY_VERSION = 'v2';
  await expect(requirePermission(id, 'advice')).rejects.toMatchObject({ status: 403 });
  expect(provider).not.toHaveBeenCalled();
});

it('restricts central controls to admins and records changes, including a global stop', async () => {
  central();
  const agent = supertest.agent(createApp());
  const bootstrap = await agent.get('/api/auth/me');
  const csrf = bootstrap.headers['set-cookie'].find(value => value.startsWith('csrf=')).split(';')[0].slice(5);
  const update = (user, revision, features) => agent.put('/api/ai/control').set('X-CSRF-Token', csrf)
    .set('Authorization', 'Bearer ' + signToken(user)).send({ revision, features });
  await update(viewer, 0, ['advice']).expect(403);
  await agent.get('/api/ai/control').set('Authorization', 'Bearer ' + signToken(viewer)).expect(403);
  const admin = await db.prepare("INSERT INTO users (email,name,password_hash,role,approval_status) VALUES ('admin2@example.test','Admin','-','admin','approved') RETURNING id,email,role,name").get();
  await update(admin, 0, ['advice']).expect(200);
  await requirePermission(1, 'advice');
  await update(admin, 1, []).expect(200);
  await expect(sendMessage(viewer, null, task)).rejects.toMatchObject({ status: 403 });
  expect(await db.prepare('SELECT features FROM ai_control_log ORDER BY revision').all()).toEqual([{ features: 'advice' }, { features: '' }]);
  expect(provider).not.toHaveBeenCalled();
});

it('limits advice to the current question and respects withdrawal after reactivation', async () => {
  central();
  await access.setControl(1, 0, ['advice']);
  await db.exec("UPDATE profiles SET experience='Прежняя практика' WHERE user_id=1");
  const first = await sendMessage(viewer, null, 'Вопрос о школьной медиации');
  await sendMessage(viewer, first.conversation.id, task);
  expect(JSON.parse(provider.mock.calls[1][1].body).input).not.toMatch(/Прежняя практика|школьной медиации/);
  await access.revokePermission(1, 'advice');
  await access.setControl(1, 1, []);
  await access.setControl(1, 2, ['advice']);
  await expect(sendMessage(viewer, null, task)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  expect(provider).toHaveBeenCalledTimes(2);
});

it('central search ignores legacy vectors, and an index withdrawn in flight cannot return', async () => {
  central();
  await access.setControl(1, 0, ['search', 'index']);
  await db.exec(`INSERT INTO director_ai_profiles (user_id,source_hash,source_text,embedding_json,embedding_model)
    VALUES (2,'fixture','Личный опыт: медиация','[1,0,0]','emb://fixture-folder/text-embeddings-v2-doc/latest')`);
  await expect(searchDirectors(viewer, task)).rejects.toMatchObject({ status: 409 });
  expect(provider).not.toHaveBeenCalled();
  await db.exec("UPDATE profiles SET experience='Наставничество' WHERE user_id=1");
  provider.mockImplementationOnce(async () => {
    await access.revokePermission(1, 'index');
    return { ok: true, status: 200, json: async () => ({ data: [{ embedding: [1,0,0] }] }) };
  });
  await expect(reindexDirectorAi(1)).rejects.toMatchObject({ status: 403 });
  expect(await db.prepare('SELECT user_id FROM director_ai_profiles WHERE user_id=1').all()).toHaveLength(0);
});
afterAll(async () => { vi.unstubAllGlobals(); await pool.end(); });

it('offers a choice of modes only when search and indexing are configured alongside advice', async () => {
  const client = supertest(createApp());
  const getHistory = () => client.get('/api/ai/conversations').set('Authorization', 'Bearer ' + signToken(viewer));
  await grant(1, 'advice');
  expect((await getHistory()).body.adviceOnly).toBe(true);
  process.env.EXTERNAL_AI_FEATURES = 'advice,search';
  expect((await getHistory()).body.adviceOnly).toBe(true);
  process.env.EXTERNAL_AI_FEATURES = 'advice,search,index';
  await grant(1, 'search');
  expect((await getHistory()).body.adviceOnly).toBe(false);
  expect(provider).not.toHaveBeenCalled();
});

it('does not treat profile consent, another user or an old policy as permission', async () => {
  await grant(2, 'advice');
  const denied = () => expect(sendMessage(viewer, null, task)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  await denied();
  await grant(1, 'advice');
  process.env.AI_POLICY_VERSION = 'v2';
  await denied();
  process.env.AI_POLICY_VERSION = '';
  await denied();
  expect(await db.prepare('SELECT id FROM ai_conversations').all()).toEqual([]);
  expect(provider).not.toHaveBeenCalled();
});

it('filters in the background and sends advice once, with other functions disabled', async () => {
  await grant(1, 'advice');
  await expect(sendMessage(viewer, null, 'Ученик 5А пропустил уроки. Как помочь?')).rejects.toMatchObject({ status: 422 });
  expect(await db.prepare('SELECT id FROM ai_conversations').all()).toEqual([]);
  await expect(sendMessage(viewer, null, task, 'search')).rejects.toMatchObject({ code: 'EXTERNAL_AI_DISABLED' });
  await expect(generatePlan(viewer, task)).rejects.toMatchObject({ code: 'EXTERNAL_AI_DISABLED' });
  expect(await reindexDirectorAi(1)).toMatchObject({ skipped: true });
  expect(provider).not.toHaveBeenCalled();
  await sendMessage(viewer, null, 'Напиши приглашение. Ведущая — Анна Миронова, школа № 652.');
  expect(provider).toHaveBeenCalledTimes(1);
  const body = JSON.parse(provider.mock.calls[0][1].body);
  expect(body.input).not.toMatch(/Миронова|Анна|652|viewer@example/);
  expect(body.store).toBe(false);
  process.env.EXTERNAL_AI_FEATURES = 'advice,search,index,plan';
  await expect(generatePlan(viewer, task)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  await expect(searchDirectors(viewer, task)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  expect(await reindexDirectorAi(1)).toMatchObject({ reason: 'permission_required' });
  expect(provider).toHaveBeenCalledTimes(1);
});

it('allows withdrawal only for the signed-in user even when AI is off and removes their index', async () => {
  await grant(1, 'index');
  await grant(2, 'index');
  await db.exec(`INSERT INTO director_ai_profiles (user_id,source_hash,source_text,embedding_json,embedding_model)
    VALUES (1,'fixture','Медиация','[1,0,0]','test'),(2,'peer','Опыт','[0,1,0]','test')`);
  process.env.EXTERNAL_AI_ENABLED = 'false';
  const client = supertest.agent(createApp());
  const bootstrap = await client.get('/api/auth/me');
  const csrf = bootstrap.headers['set-cookie'].find(value => value.startsWith('csrf=')).split(';')[0].slice(5);
  await client.delete('/api/ai/permissions/index').set('X-CSRF-Token', csrf)
    .set('Authorization', 'Bearer ' + signToken(viewer)).send({ userId: 2 }).expect(204);
  process.env.EXTERNAL_AI_ENABLED = 'true';
  process.env.EXTERNAL_AI_FEATURES = 'index';
  await expect(requirePermission(1, 'index')).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  await requirePermission(2, 'index');
  expect(await db.prepare('SELECT user_id FROM director_ai_profiles').all()).toEqual([{ user_id: 2 }]);
  expect(provider).not.toHaveBeenCalled();
});

it('excludes stale vectors without current permission before sending the search query', async () => {
  process.env.EXTERNAL_AI_FEATURES = 'search,index';
  await grant(1, 'search');
  await db.exec(`INSERT INTO director_ai_profiles (user_id,source_hash,source_text,embedding_json,embedding_model)
    VALUES (2,'fixture','Личный опыт: медиация','[1,0,0]','emb://fixture-folder/text-embeddings-v2-doc/latest')`);
  await expect(searchDirectors(viewer, task)).rejects.toMatchObject({ status: 409 });
  expect(provider).not.toHaveBeenCalled();
});

it('does not store a vector when indexing permission is withdrawn during the request', async () => {
  process.env.EXTERNAL_AI_FEATURES = 'index';
  await grant(1, 'index');
  await db.prepare('UPDATE profiles SET experience = ? WHERE user_id = ?').run('Медиация в школе', 1);
  provider.mockImplementationOnce(async () => {
    await require('../server/services/aiAccess').revokePermission(1, 'index');
    return { ok: true, status: 200, json: async () => ({ data: [{ embedding: [1, 0, 0] }] }) };
  });
  await expect(reindexDirectorAi(1)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  expect(provider).toHaveBeenCalledOnce();
  expect(await db.prepare('SELECT user_id FROM director_ai_profiles').all()).toEqual([]);
});
