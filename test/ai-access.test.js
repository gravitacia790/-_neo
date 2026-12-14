import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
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
  delete process.env.AI_POLICY_TEXT;
  process.env.EXTERNAL_AI_ENABLED = 'true';
  process.env.EXTERNAL_AI_FEATURES = 'advice';
  process.env.AI_POLICY_VERSION = 'v1';
  await db.exec('DELETE FROM ai_permissions; DELETE FROM ai_messages; DELETE FROM ai_conversations; DELETE FROM director_ai_profiles');
  provider.mockClear();
});
afterEach(() => { delete process.env.AI_POLICY_TEXT; });

async function permissionClient() {
  const agent = supertest.agent(createApp());
  const bootstrap = await agent.get('/api/auth/me');
  const csrf = bootstrap.headers['set-cookie'].find(value => value.startsWith('csrf=')).split(';')[0].slice(5);
  return (method = 'get', suffix = '') => agent[method]('/api/ai/permissions' + suffix)
    .set('X-CSRF-Token', csrf).set('Authorization', 'Bearer ' + signToken(viewer));
}

it('binds a voluntary grant to one account, purpose and exact terms', async () => {
  const call = await permissionClient();
  expect((await call()).body.revision).toBe('');
  const post = data => call('post', '/advice').send(data);
  await post({ accepted: true, revision: 'v1' }).expect(409);
  process.env.AI_POLICY_TEXT = 'Условия для теста';
  const { revision, items } = (await call()).body;
  expect(items.every(item => !item.active)).toBe(true);
  const body = { accepted: true, revision };
  await post({ ...body, userId: 2 }).expect(400);
  await post({ ...body, accepted: false }).expect(400);
  await call('post', '/plan').send(body).expect(403);
  await post(body).expect(204);
  await post(body).expect(204);
  expect(await db.prepare('SELECT user_id, purpose FROM ai_permissions').all()).toEqual([{ user_id: 1, purpose: 'advice' }]);
  expect(provider).not.toHaveBeenCalled();
  await sendMessage(viewer, null, task);
  expect(provider).toHaveBeenCalledOnce();
  process.env.AI_POLICY_TEXT = 'Другие условия';
  await post(body).expect(409);
  await expect(sendMessage(viewer, null, task)).rejects.toMatchObject({ code: 'AI_PERMISSION_REQUIRED' });
  process.env.EXTERNAL_AI_ENABLED = 'false';
  await call('delete', '/advice').expect(204);
  expect((await call()).body.items.every(item => !item.stored)).toBe(true);
  expect(provider).toHaveBeenCalledOnce();
});

it('keeps independent grants and withdrawal history when granting again', async () => {
  process.env.AI_POLICY_TEXT = 'Учебная версия';
  process.env.EXTERNAL_AI_FEATURES = 'advice,plan,search,index';
  const call = await permissionClient();
  const body = { accepted: true, revision: (await call()).body.revision };
  for (const key of ['advice', 'plan', 'search', 'index']) await call('post', '/' + key).send(body).expect(204);
  await call('delete', '/advice').expect(204);
  expect((await call()).body.items.filter(item => item.active).map(item => item.purpose)).toEqual(['search', 'index', 'plan']);
  await call('post', '/advice').send(body).expect(204);
  expect(await db.prepare('SELECT id FROM ai_permissions').all()).toHaveLength(5);
  expect(provider).not.toHaveBeenCalled();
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
