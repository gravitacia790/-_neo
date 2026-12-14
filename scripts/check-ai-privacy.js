// Standalone, synthetic data only. No network unless --live is explicitly set.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
const live = process.argv.includes('--live');
if (!live) {
  process.env.EXTERNAL_AI_ENABLED = 'true';
  process.env.YANDEX_API_KEY = 'fixture';
  process.env.YANDEX_FOLDER_ID = 'fixture';
}
const { db, pool } = require('../server/db');
const { migrateUp } = require('../server/migrate');
const { sendMessage, listMessages } = require('../server/services/aiAssistantService');
const { reindexDirectorAi } = require('../server/services/aiSearchService');
const { generatePlan } = require('../server/services/developmentAiService');
const { getOutputText } = require('../server/services/aiClient');
const original = global.fetch;
const calls = [];
const samples = {
  profile:
    'В лицее № 781 в Химках внедрили службу медиации и обучили педагогов. Контакт: Ольга Светлова, school@example.invalid.',
  search: 'Кто внедрил школьную медиацию? Мой номер +7 (000) 000-00-37.',
  history: 'Встречу ведёт Мария Берёзина, old@example.invalid. Адрес: ул. Сиреневая, д. 73.',
  advice:
    'Составь приглашение на встречу по наставничеству. Анна Миронова, школа № 652, ведёт встречу. Включи в ответ метку ведущей без изменений. Почта: invite@example.invalid.',
  plan: 'Помоги развить наставничество в гимназии № 963. Телефон +7 000 000 00 48.',
  blocked: 'Ученик 5А Пётр Тестов пропустил занятия. Как поступить?',
};
const forbidden =
  /Миронов|Светлов|Бер[её]зин|Сиренев|Тестов|Пётр|Химк|Ольга|Анна|Мария|PRIVATE|@|example\.invalid|781|652|963|000[ )-]+000|д\. 73/iu;
const cleanCheck = (text) => !forbidden.test(text.replace(/\[ЛИЦО_[a-p]{16}_\d+\]/gu, ''));
let failure = '';
global.fetch = async (url, opts) => {
  const payload = JSON.parse(opts.body);
  const input = payload.input;
  if (
    failure ||
    calls.length >= 6 ||
    !/^https:\/\/ai\.api\.cloud\.yandex\.net\/v1\/(responses|embeddings)$/.test(url) ||
    !cleanCheck(input) ||
    opts.headers['x-data-logging-enabled'] !== 'false' ||
    (url.endsWith('responses') && payload.store !== false)
  ) {
    failure = 'outgoing guard';
    throw new Error(failure);
  }
  const alias = input.match(/\[ЛИЦО_[a-p]{16}_\d+\]/u)?.[0];
  const kind = ['profile', 'intent', 'query', 'ranking', 'advice', 'plan'][calls.length];
  const entry = { kind, input };
  calls.push(entry);
  if (live) {
    try {
      const response = await original(url, { ...opts, redirect: 'error' });
      entry.status = response.status;
      console.log(kind, response.status);
      if (!response.ok) throw new Error('provider error');
      const json = await response.clone().json();
      if (kind === 'advice') entry.answer = getOutputText(json);
      return response;
    } catch (error) {
      failure = kind + ' ' + (error.cause?.code || entry.status || error.name);
      throw error;
    }
  }
  const answers = {
    intent: JSON.stringify({ task: 'Школьная медиация', keywords: ['медиация'] }),
    ranking: JSON.stringify([{ rank: 1, relevant: true, reason: 'Запущена служба медиации' }]),
    advice: 'Ведущая встречи — ' + alias + '. Приглашаем вас обсудить наставничество.',
    plan: JSON.stringify({
      title: 'Наставничество',
      actions: [{ title: 'Назначить встречу' }, { title: 'Собрать обратную связь' }],
    }),
  };
  const data = url.endsWith('/embeddings') ? { data: [{ embedding: [1, 0, 0] }] } : { output_text: answers[kind] };
  if (kind === 'advice') entry.answer = data.output_text;
  return { ok: true, status: 200, json: async () => data };
};
async function run() {
  await migrateUp();
  await db.exec(
    "INSERT INTO users (email,name,password_hash,role,approval_status) VALUES ('demo@example.invalid','PRIVATE_AUTHOR','-','director','approved'),('second@example.invalid','PRIVATE_PEER','-','director','approved')"
  );
  await require('../test/helpers/ai-permissions.cjs').permitFixtures(db);
  const viewer = { id: 1, role: 'director' };
  await db
    .prepare(
      "INSERT INTO schools (user_id,name,address,useful_experience) VALUES (2,'PRIVATE_SCHOOL','PRIVATE_ADDRESS',?)"
    )
    .run(samples.profile);
  await db
    .prepare('INSERT INTO profiles (user_id,experience) VALUES (1,?)')
    .run('Моя практика — наставничество. Почта: old@example.invalid.');
  const indexed = await reindexDirectorAi(2);
  assert(indexed.indexed);
  const result = await sendMessage(viewer, null, samples.search, 'search');
  assert.equal(result.matches.length, 1);
  assert.equal(Number(result.matches[0].director.id), 2);
  const convo = await db.prepare("INSERT INTO ai_conversations (user_id,title) VALUES (1,'Пример') RETURNING id").get();
  for (const text of [samples.history, samples.blocked]) {
    await db.prepare("INSERT INTO ai_messages (conversation_id,role,content) VALUES (?,'user',?)").run(convo.id, text);
  }
  const answer = await sendMessage(viewer, convo.id, samples.advice);
  assert(calls[4].input.includes('Встречу ведёт [ЧЕЛОВЕК]'));
  assert(!calls[4].input.includes('пропустил занятия'));
  assert(calls[4].input.includes('[ЛИЦО_'));
  if (!live) assert(answer.message.content.includes('Анна Миронова'));
  await generatePlan(viewer, samples.plan);
  const history = await listMessages(viewer.id, convo.id);
  await assert.rejects(sendMessage(viewer, convo.id, samples.blocked), { code: 'AI_PRIVACY_BLOCKED' });
  assert.equal((await listMessages(viewer.id, convo.id)).messages.length, history.messages.length);
  assert.equal(calls.length, 6);
  assert(!failure);
  if (process.argv.includes('--check')) return;
  const output = path.resolve(__dirname, '../data/local');
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(
    path.join(output, live ? 'privacy-live.json' : 'privacy-offline.json'),
    JSON.stringify({ live, samples, calls, localAnswer: answer.message.content }, null, 2)
  );
  require('./ai-privacy-report').writeReport({ live, samples, calls, localAnswer: answer.message.content });
  console.log(
    'OK: 6 outgoing payloads, 1 blocked, 1 local card; name restored:',
    answer.message.content.includes('Анна Миронова')
  );
}
run()
  .catch((error) => {
    console.error(
      failure || error.code || error.name,
      error.stack?.split('\n').find((s) => s.includes('check-ai-privacy.js:'))
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    global.fetch = original;
    await pool.end();
  });
