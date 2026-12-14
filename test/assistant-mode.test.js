import { createRequire } from 'node:module';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.YANDEX_FOLDER_ID = 'fixture-folder';
process.env.EXTERNAL_AI_ENABLED = 'true';
process.env.YANDEX_API_KEY = 'fixture';
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const { sendMessage, listMessages } = require('../server/services/aiAssistantService');
const viewer = { id: 1, role: 'director' };
const approved = '[{"rank":1,"relevant":true,"reason":"В профиле указана медиация"}]';
let assessment;
let calls;
let inputs;

beforeAll(async () => {
  await migrateUp();
  await db.exec(`INSERT INTO users (email,name,password_hash,role,approval_status) VALUES
    ('viewer@example.test','Автор','-','director','approved'),
    ('peer@example.test','Коллега','-','director','approved');
    INSERT INTO director_ai_profiles (user_id,source_hash,source_text,embedding_json,embedding_model)
    VALUES (2,'fixture','Может помочь, реализованный опыт: медиация и инженерные классы','[1,0,0]',
    'emb://fixture-folder/text-embeddings-v2-doc/latest')`);
  await require('./helpers/ai-permissions.cjs').permitFixtures(db);
  vi.stubGlobal('fetch', async (url, opts) => {
    const { input } = JSON.parse(opts.body);
    inputs?.push(input);
    const type = url.endsWith('/embeddings') ? 'vector' : input.includes('JSON-объектом') ? 'intent'
      : input.includes('Кандидаты:') ? 'assessment' : 'advice';
    calls.push(type);
    if (assessment === type) throw new Error('offline');
    const data = type === 'vector' ? { data: [{ embedding: [1,0,0] }] }
      : { output_text: type === 'assessment' ? assessment : type === 'intent' ? '{}' : 'Совет' };
    return { ok: true, status: 200, json: async () => data };
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await pool.end(); });

it('does not send a search when all indexed experience is private or unrecognised', async () => {
  const { searchDirectors } = require('../server/services/aiSearchService');
  const original = await db.prepare('SELECT source_text FROM director_ai_profiles WHERE user_id = 2').get();
  calls = [];
  try {
    for (const source of ['Неизвестное поле: PRIVATE', 'Личный опыт: случай с семиклассницей']) {
      await db.prepare('UPDATE director_ai_profiles SET source_text = ? WHERE user_id = 2').run(source);
      await expect(searchDirectors(viewer, 'Кто внедрил медиацию?')).rejects.toMatchObject({ status: 409 });
      expect(calls).toHaveLength(0);
    }
  } finally {
    await db.prepare('UPDATE director_ai_profiles SET source_text = ? WHERE user_id = 2').run(original.source_text);
  }
});

it('does not restore a conversation cleared in another tab during a reply', async () => {
  const { createConversation, clearConversations } = require('../server/services/aiAssistantService');
  const conversation = await createConversation(viewer.id, 'Параллельный запрос');
  const original = global.fetch;
  global.fetch = async () => {
    await clearConversations(viewer.id);
    return { ok: true, json: async () => ({ output_text: 'Поздний ответ' }) };
  };
  try {
    await expect(sendMessage(viewer, conversation.id, 'Помоги с планом')).rejects.toMatchObject({ status: 404 });
    expect(await listMessages(viewer.id, conversation.id)).toBeNull();
    expect(await db.prepare('SELECT id FROM ai_messages WHERE conversation_id = ?').get(conversation.id)).toBeNull();
  } finally {
    global.fetch = original;
  }
});

it('keeps school and personal experience through indexing and assessment, excluding wishes', async () => {
  const { reindexDirectorAi } = require('../server/services/aiSearchService');
  calls = [];
  inputs = [];
  assessment = approved;
  await db.prepare('INSERT INTO profiles (user_id,experience,interests) VALUES (2,?,?)')
    .run('Медиация', 'Астрономия');
  await db.prepare('INSERT INTO schools (user_id,useful_experience,want_to_know) VALUES (2,?,?)')
    .run('Инженерные классы ' + 'практика '.repeat(120), 'Обсерватория');
  await reindexDirectorAi(2);
  expect(await reindexDirectorAi(2)).toMatchObject({ unchanged: true });
  await sendMessage(viewer, null, 'Нужен наставник по медиации', 'search');
  const source = JSON.parse(inputs.at(-1).split('Кандидаты:\n')[1])[0].source;
  for (const text of [inputs[0], source]) {
    expect(text).toContain('Личный опыт: Медиация');
    expect(text).toContain('Опыт школы: Инженерные классы');
    expect(text).not.toMatch(/Астрономия|Обсерватория/);
  }
  expect(source.length).toBeLessThanOrEqual(900);
  inputs = null;
});

it('saves the school and reports a failed background index without logging personal data', async () => {
  const logger = require('../server/logger');
  const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
  const { saveSchool } = require('../server/services/profileService');
  calls = [];
  assessment = 'vector';
  vi.useFakeTimers({ toFake: ['setTimeout','clearTimeout'] });
  try {
    const saved = await saveSchool(1, {
      name: 'Учебная школа', address: '', students: 30, teachers: 3, type: '', buildingCount: 1,
      usefulExperience: 'Школьный театр', wantToKnow: '',
    });
    expect(saved.name).toBe('Учебная школа');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('ai.profile_reindex_failed'));
    assessment = undefined;
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(calls).toEqual(['vector','vector']));
    await vi.waitFor(async () => {
      const row = await db.prepare('SELECT source_text FROM director_ai_profiles WHERE user_id = 1').get();
      expect(row?.source_text).toContain('Опыт школы: Школьный театр');
    });
  } finally {
    vi.useRealTimers();
    warn.mockRestore();
    assessment = undefined;
  }
});

it.each(['Я директор, составь план совещания', 'Помоги подготовить выступление',
  'Порекомендуй три книги по управлению', 'Подбери название для конференции',
  'Найди ошибку в тексте письма', 'Как снять нагрузку с классного руководителя?',
  'Не ищи коллег, просто составь план', 'Сделай памятку для заместителя директора'])('advice skips search: %s', async (q) => {
  calls = [];
  const result = await sendMessage(viewer, null, q, 'advice');
  expect(calls).toEqual(['advice']);
  expect(result.message.metadata.searchPerformed).toBe(false);
});

it.each(['Кто уже внедрил медиацию в школе?', 'Нужен наставник по медиации',
  'С кем обсудить адаптацию учителей?', 'Найди коллегу по медиации',
  'Кто запускал инженерные классы?', 'Подбери эксперта по инклюзии',
  'У кого можно перенять опыт?', 'Ищу школу с сильным самоуправлением'])('search reaches validation: %s', async (q) => {
  calls = [];
  assessment = '[]';
  const result = await sendMessage(viewer, null, q, 'search');
  expect(calls).toEqual(['intent','vector','assessment']);
  expect(result.message.metadata.searchStatus).toBe('empty');
  expect(result.matches).toEqual([]);
});

const fence = String.fromCharCode(96).repeat(3);
it.each(['', 'json', 'JSON', null])('reads assessments with fence %s', async (language) => {
  calls = [];
  const wrap = (s) => language === null ? s : [fence + language, s, fence].join('\n');
  assessment = wrap(approved);
  const result = await sendMessage(viewer, null, 'Нужен наставник по медиации', 'search');
  expect(result.matches).toHaveLength(1);
  const history = await listMessages(viewer.id, result.conversation.id);
  expect(history.messages.at(-1).metadata.reasons).toEqual(['В профиле указана медиация']);
  assessment = wrap('[{"rank":1,"relevant":false}]');
  const empty = await sendMessage(viewer, result.conversation.id, 'Найди коллегу с опытом организации школьной обсерватории', 'search');
  expect(empty.matches).toEqual([]);
  expect(empty.message.metadata.searchStatus).toBe('empty');
});

it.each(['vector', 'assessment', 'сломанный JSON', '{}', '[null]', approved.replace('true','"true"'),
  approved.replace('1','"1"'), approved.replace('1','2'), approved.replace('1','0'),
  '[{"rank":1,"relevant":true,"reason":42}]', approved.slice(0,-1) + ',{"rank":1,"relevant":false}]'])
('never recommends on failure: %s', async (value) => {
  calls = [];
  assessment = value;
  const result = await sendMessage(viewer, null, 'Найди коллегу по медиации', 'search');
  expect(result.matches).toEqual([]);
  expect(result.message.metadata.searchStatus).toBe('unavailable');
  expect(result.message.content).toContain('недоступен');
});

it('keeps one question after a provider failure and blocks retries from another account', async () => {
  calls = [];
  inputs = [];
  assessment = 'advice';
  const question = 'Как провести практикум по наставничеству?';
  const failed = await sendMessage(viewer, null, question).catch(error => error);
  expect(failed.status).toBe(503);
  expect(failed.conversationId).toBeTruthy();
  await expect(sendMessage({id:2}, failed.conversationId, question)).rejects.toMatchObject({status:404});
  assessment = undefined;
  const response = await sendMessage(viewer, failed.conversationId, question);
  expect(response.conversation.id).toBe(failed.conversationId);
  const history = await listMessages(viewer.id, failed.conversationId);
  expect(history.messages.map(m=>m.content)).toEqual([question,'Совет']);
  expect(inputs.at(-1).split(question)).toHaveLength(2);
  inputs = null;
});

it('keeps identity fields local in embeddings, previous indexes, advice and development requests', async () => {
  const { reindexDirectorAi, searchDirectors } = require('../server/services/aiSearchService');
  const { generatePlan } = require('../server/services/developmentAiService');
  const person = await db.prepare("INSERT INTO users (email,name,password_hash,role,approval_status) VALUES ('private@example.invalid','PRIVATE_PERSON','-','director','approved') RETURNING id").get();
  const id = person.id;
  await require('./helpers/ai-permissions.cjs').permitFixtures(db, id);
  await db.prepare("INSERT INTO profiles (user_id, experience, interests, city) VALUES (?, 'Служба медиации','PRIVATE_HOBBY','PRIVATE_CITY')").run(id);
  await db.prepare("INSERT INTO schools (user_id, name, address, useful_experience) VALUES (?, 'PRIVATE_SCHOOL','PRIVATE_ADDRESS','Инженерные классы')").run(id);
  const original = global.fetch;
  const requests = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({body,headers:options.headers});
    const plan = {title:'План',actions:[{title:'Шаг 1'},{title:'Шаг 2'}]};
    const output = body.input.includes('Кандидаты:') ? approved : body.input.includes('трек развития на 4 недели') ? JSON.stringify(plan) : '{}';
    const data = url.endsWith('/embeddings') ? {data:[{embedding:[1,0,0]}]} : {output_text:output};
    return {ok:true,status:200,json:async()=>data};
  };
  try {
    await reindexDirectorAi(id);
    await db.prepare('UPDATE director_ai_profiles SET source_text = ? WHERE user_id = ?')
      .run('Директор: PRIVATE_PERSON\nШкола: PRIVATE_SCHOOL\nГород: PRIVATE_ADDRESS\nПрежняя должность: PRIVATE_UNEXPECTED\nPRIVATE_CONTINUATION\nЛичный опыт: Медиация с Мироновой в лицее № 781',id);
    await searchDirectors(viewer,'Кто внедрял медиацию?');
    await sendMessage(person,null,'Как начать работу с командой?');
    await generatePlan(person,'Развитие наставничества');
    expect(requests).toHaveLength(6);
    for(const {body,headers} of requests){
      expect(body.input).not.toMatch(/PRIVATE_|Миронов|781/u);
      expect(headers['x-data-logging-enabled']).toBe('false');
      if(body.model.startsWith('gpt://')) expect(body.store).toBe(false);
    }
    const candidates = JSON.parse(requests[3].body.input.split('Кандидаты:\n')[1]);
    expect(candidates.some(row=>row.source.includes('Личный опыт: Медиация'))).toBe(true);
    for(const row of candidates) expect(Object.keys(row).sort()).toEqual(['rank','source']);
    expect(requests[0].body.input).toContain('Служба медиации');
    expect(requests[5].body.input).toContain('Инженерные классы');
  } finally { global.fetch = original; }
});
