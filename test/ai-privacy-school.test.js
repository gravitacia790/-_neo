import { createRequire } from 'node:module';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { mask, keep, block } = require('../scripts/ai-privacy-examples');
const { getAiClient } = require('../server/services/aiClient');
const { redact, protectQuestion, safeContext } = require('../server/services/aiPrivacy');

let client;
let fetchMock;

beforeEach(() => {
  vi.stubEnv('EXTERNAL_AI_ENABLED', 'true');
  vi.stubEnv('EXTERNAL_AI_FEATURES', 'advice');
  vi.stubEnv('YANDEX_API_KEY', 'fixture');
  vi.stubEnv('YANDEX_FOLDER_ID', 'fixture');
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  client = getAiClient(null, 'advice');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function capture(text) {
  client.request('responses', { input: text, model: client.answerModel }, 1000);
  client.request('embeddings', { input: text, model: client.profileEmbeddingModel }, 1000);
  return fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).input);
}

it.each(mask)('masks identifying details but retains the task in %s', (text, forbidden, remaining) => {
  const filtered = redact(text);
  expect(filtered).not.toMatch(forbidden);
  expect(filtered).toContain(remaining);
  expect(redact(filtered)).toBe(filtered);
  expect(safeContext(text)).toBe(filtered);
  expect(capture(text)).toEqual([filtered, filtered]);
  const question = protectQuestion(text);
  expect(question.input).not.toMatch(forbidden);
  expect(question.input).toContain(remaining);
  expect(redact(question.input)).toBe(question.input);
});

it.each(keep)('leaves a general professional request intact in %s', (text) => {
  expect(capture(text)).toEqual([text, text]);
  expect(protectQuestion(text).input).toBe(text);
});

it.each(block)('blocks current message and excludes previous private text in %s', (text) => {
  const denied = expect.objectContaining({ code: 'AI_PRIVACY_BLOCKED', status: 422 });
  expect(() => protectQuestion(text)).toThrow(denied);
  for (const path of ['responses', 'embeddings']) {
    expect(() => client.request(path, { input: text, model: client.answerModel }, 1000)).toThrow(denied);
  }
  expect(fetchMock).not.toHaveBeenCalled();
  expect(safeContext(text)).toBe('');
});

it('restores a declined name but never the school or its dedication', () => {
  const question = protectQuestion('Обсудили с Мироновой практику. МАОУ СОШ № 789 имени А. С. Котова.');
  expect(question.restore(question.input)).toBe('Обсудили с Мироновой практику. [ОРГАНИЗАЦИЯ].');
});

it('distinguishes a project outline from document details and handles less common class letters', () => {
  expect(redact('Составь паспорт проекта.')).toBe('Составь паспорт проекта.');
  expect(safeContext('Встреча в 9 «Ж».')).toBe('');
  expect(redact('Нашу встречу ведёт Лина.')).toBe('Нашу встречу ведёт [ЧЕЛОВЕК].');
  expect(redact('Модератор форума — Игорь.')).toBe('Модератор форума — [ЧЕЛОВЕК].');
});
