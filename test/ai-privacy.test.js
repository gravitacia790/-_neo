import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';
const require = createRequire(import.meta.url);
const { redact, protectQuestion, safeContext } = require('../server/services/aiPrivacy');

it.each([
  ['Обучение в МБОУ СОШ № 987, г. Химки, ул. Сиреневая, д. 18, кв. 15', /987|Химки|Сиреневая|18|15/],
  ['Связь +7 (000) 000-00-17, 8 900 123 45 67, @test_user', /\d|test_user/],
  ['Почта school+demo@example.invalid, https://school.invalid/teacher/5 и max.ru/example', /@|example|school|teacher/],
  ['тел. 123-45-67 и +7\u200b(000) 000 00 17', /\d/],
  ['Коллеги: Орлова О. П. и А. И. Котова', /Орлова|Котова/],
  ['ПЕТРОВА АННА, иванова мария петровна, Смирнова-Лесная Анна', /петров|иванов|смирнов|лесная/i],
])('removes identifying fragments from %s', (input, forbidden) => {
  expect(redact(input)).not.toMatch(forbidden);
  expect(redact(redact(input))).toBe(redact(input));
});

it('keeps regular professional requests meaningful', () => {
  const input = 'Как организовать 4 встречи по медиации для педагогов и учеников в 2027 году?';
  expect(redact(input)).toBe(input);
});

it('restores only matching names in the current request, never contact details', () => {
  const question = 'Коллега Анна Орлова, +7 000 000 00 11, a@b.invalid. Анна Орлова, ответьте.';
  const first = protectQuestion(question);
  const second = protectQuestion(question);
  expect(first.input).not.toMatch(/Анна|Орлова|000 000|invalid/);
  const aliases = first.input.match(/\[ЛИЦО_[a-p]{16}_\d+\]/gu);
  expect(aliases).toHaveLength(2);
  expect(new Set(aliases).size).toBe(1);
  expect(second.input).not.toEqual(first.input);
  expect(second.restore(first.input)).toBe(first.input);
  expect(first.restore(first.input)).toBe('Коллега Анна Орлова, [КОНТАКТ], [ПОЧТА]. Анна Орлова, ответьте.');
  expect(first.restore('[ЛИЦО_1]')).toBe('[ЛИЦО_1]');
});

it.each([
  'Ученик из 5А',
  'У ученицы проблема',
  'Есть диагноз: пример',
  'Паспорт 0000 000000',
  'Пароль: секрет',
  'СНИЛС 000-000-000 00',
])('blocks unsafe inputs and drops unsafe history: %s', (value) => {
  expect(() => redact(value)).toThrow(expect.objectContaining({ status: 422, code: 'AI_PRIVACY_BLOCKED' }));
  expect(safeContext(value)).toBe('');
});

it('checks the final outgoing payload and only passes supported fields', async () => {
  vi.stubEnv('EXTERNAL_AI_ENABLED', 'true');
  vi.stubEnv('EXTERNAL_AI_FEATURES', 'advice');
  vi.stubEnv('YANDEX_API_KEY', 'fake');
  vi.stubEnv('YANDEX_FOLDER_ID', 'fake');
  const capture = vi.fn();
  vi.stubGlobal('fetch', capture);
  try {
    const client = require('../server/services/aiClient').getAiClient(null, 'advice');
    expect(() => client.request('responses', { input: 'Ученик рассказал о себе' }, 1000)).toThrow();
    expect(() => client.request('responses', { input: [{ text: 'test' }] }, 1000)).toThrow();
    expect(capture).not.toHaveBeenCalled();
    client.request(
      'responses',
      { model: client.answerModel, input: 'Личная почта mail@test.invalid', metadata: 'PRIVATE', store: true },
      1000
    );
    const body = JSON.parse(capture.mock.calls[0][1].body);
    expect(body).toEqual({ model: client.answerModel, input: 'Личная почта [ПОЧТА]', store: false });
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

it('checks all AI flows with synthetic data offline', () => {
  execFileSync(process.execPath, ['scripts/check-ai-privacy.js', '--check'], { windowsHide: true });
}, 30000);

it('blocks all external AI flows before writes and rechecks existing clients', async () => {
  const capture = vi.fn();
  vi.stubGlobal('fetch', capture);
  vi.stubEnv('YANDEX_API_KEY', 'fixture');
  vi.stubEnv('YANDEX_FOLDER_ID', 'fixture');
  vi.stubEnv('EXTERNAL_AI_ENABLED', 'true');
  vi.stubEnv('EXTERNAL_AI_FEATURES', 'advice');
  try {
    const { getAiClient } = require('../server/services/aiClient');
    const client = getAiClient(null, 'advice');
    const { reindexDirectorAi, searchDirectors, ensureAiIndex } = require('../server/services/aiSearchService');
    const { sendMessage } = require('../server/services/aiAssistantService');
    const { generatePlan } = require('../server/services/developmentAiService');
    const user = { id: 1, role: 'director' };
    const denied = { status: 403, code: 'EXTERNAL_AI_DISABLED' };
    for (const flag of [undefined, 'false', '1', 'TRUE']) {
      vi.stubEnv('EXTERNAL_AI_ENABLED', flag);
      expect(getAiClient(null, 'advice')).toBeNull();
      expect(() => client.request('responses', { input: 'test' }, 500)).toThrow(expect.objectContaining(denied));
      expect((await reindexDirectorAi(1)).skipped).toBe(true);
      for (const run of [
        () => sendMessage(user, null, 'Подбор наставников', 'advice'),
        () => sendMessage(user, null, 'Подбор наставников', 'search'),
        () => searchDirectors(user, 'Подбор наставников'),
        () => ensureAiIndex(),
        () => generatePlan(user, 'Подбор наставников'),
      ])
        await expect(run()).rejects.toMatchObject(denied);
    }
    expect(capture).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
