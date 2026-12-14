const { redact, safeContext } = require('./aiPrivacy');
const { requirePermission, policyVersion, assertExternalAiEnabled, central, topicsOnly } = require('./aiAccess');
const crypto = require('crypto');
const { db } = require('../db');
const directorsService = require('./directorsService');
const logger = require('../logger');
const { getAiClient, getOutputText } = require('./aiClient');

const MAX_INDEXED_DIRECTORS = 2500;
const AI_CANDIDATE_LIMIT = Number(process.env.AI_CANDIDATE_LIMIT) || 12;
const AI_RESULT_LIMIT = Number(process.env.AI_RESULT_LIMIT) || 5;
const AI_MIN_SCORE = Number(process.env.AI_MIN_SCORE) || 0.18;
const AI_LEXICAL_BOOST = 0.2;
const AI_STOP_WORDS = new Set([
  'директор',
  'директора',
  'школа',
  'школы',
  'коллега',
  'коллеги',
  'найти',
  'нужно',
  'нужен',
  'нужна',
  'нужны',
  'есть',
  'опыт',
  'задача',
  'задачи',
  'помочь',
  'который',
  'которая',
  'которые',
  'чтобы',
  'может',
  'могу',
  'хочу',
]);

function hashText(text) {
  return crypto.createHash('sha256').update(text || '').digest('hex');
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function normalizeSearchText(value) {
  return normalizeText(value).toLowerCase().replace(/ё/g, 'е');
}

function stemSearchWord(word) {
  return word
    .replace(/(иями|ями|ами|ого|ему|ому|ыми|ими|ая|яя|ое|ее|ые|ие|ый|ий|ой|ом|ем|ам|ям|ах|ях|ов|ев|ей|ию|ью|ия|ья|ие|ия|а|я|ы|и|о|е|у|ю|ь)$/u, '')
    .trim();
}

function getMeaningfulTerms(text) {
  const words = normalizeSearchText(text).match(/[a-zа-я0-9]{4,}/giu) || [];
  const terms = [];
  words.forEach((word) => {
    if (AI_STOP_WORDS.has(word)) return;
    const stem = stemSearchWord(word);
    if (stem.length < 4 || AI_STOP_WORDS.has(stem)) return;
    if (!terms.includes(stem)) terms.push(stem);
  });
  return terms;
}

function getLexicalMatches(query, sourceText) {
  const terms = getMeaningfulTerms(query);
  if (!terms.length) return [];
  const source = normalizeSearchText(sourceText);
  return terms.filter((term) => source.includes(term));
}

async function fetchProfileRows(userId) {
  const base = await db
    .prepare(
      `SELECT p.experience, s.useful_experience
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN schools s ON s.user_id = u.id
       WHERE u.id = ? AND u.role = 'director' AND u.approval_status = 'approved'`
    )
    .get(userId);
  if (!base) return null;
  const strengths = await db.prepare('SELECT name FROM profile_strengths WHERE user_id = ?').all(userId);
  const skills = await db.prepare('SELECT name, level FROM profile_skills WHERE user_id = ?').all(userId);
  const tags = await db.prepare('SELECT tag FROM profile_tags WHERE user_id = ?').all(userId);
  return { base, strengths, skills, tags };
}

// В индекс попадают ТОЛЬКО поля, подтверждающие компетенцию.
// «Хочет узнать» и «Личные интересы» сознательно исключены: совпадение
// по ним означает, что директор сам ищет этот опыт, а не обладает им.
function buildAiProfileText(parts) {
  const base = parts.base;
  const strengths = parts.strengths.map((s) => s.name).join(', ');
  const skills = parts.skills.map((s) => s.name + (s.level ? ' (' + s.level + ')' : '')).join(', ');
  const tags = parts.tags.map((t) => t.tag).join(', ');
  const school = normalizeText(base.useful_experience);
  const personal = normalizeText(base.experience);
  return [
    'Опыт школы: ' + school,
    personal && normalizeSearchText(school) !== normalizeSearchText(personal) ? 'Личный опыт: ' + personal : '',
    'Профессиональные навыки: ' + normalizeText(skills),
    'Сильные стороны: ' + normalizeText(strengths),
    'Теги опыта: ' + normalizeText(tags),
  ]
    .filter((line) => line.replace(/^[^:]+:\s*/, '').trim())
    .join('\n');
}

// Only forward experience fields we know, including the legacy experience label.
function getMatchableText(sourceText) {
  return String(sourceText || '')
    .split('\n')
    .filter((line) => /^(Опыт школы|Личный опыт|Профессиональные навыки|Сильные стороны|Теги опыта|Может помочь, реализованный опыт):/u.test(line.trim()))
    .join('\n');
}

async function requestAi(client, path, payload) {
  let response;
  try {
    response = await client.request(path, payload, 25000);
  } catch (error) {
    if (error.code === 'AI_PRIVACY_BLOCKED') throw error;
    const err = new Error('Не удалось связаться с AI-сервисом поиска.');
    err.status = 503;
    throw err;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error('AI-сервис временно недоступен.');
    err.status = response.status === 429 ? 429 : response.status >= 500 ? 503 : 400;
    logger.warn('ai.provider_failed', {
      path,
      model: payload && payload.model,
      status: response.status,
    });
    throw err;
  }
  logger.info('ai.provider_ok', {
    path,
    model: payload && payload.model,
    inputTokens: data && data.usage && (data.usage.input_tokens || data.usage.prompt_tokens || data.usage.total_tokens),
    outputTokens: data && data.usage && (data.usage.output_tokens || data.usage.completion_tokens),
  });
  return data;
}

async function createEmbedding(client, model, input) {
  const data = await requestAi(client, 'embeddings', {
    model,
    input: input.slice(0, 12000),
    encoding_format: 'float',
  });
  const embedding = data && data.data && data.data[0] && data.data[0].embedding;
  if (!Array.isArray(embedding)) {
    const err = new Error('AI-сервис не вернул embedding.');
    err.status = 503;
    throw err;
  }
  return embedding;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let aLen = 0;
  let bLen = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    aLen += a[i] * a[i];
    bLen += b[i] * b[i];
  }
  if (!aLen || !bLen) return 0;
  return dot / (Math.sqrt(aLen) * Math.sqrt(bLen));
}

function parseEmbeddingJson(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

async function reindexDirectorAi(userId) {
  const client = getAiClient(null, 'index');
  if (!client) return { skipped: true, reason: 'not_configured' };
  let binding;
  try {
    binding = await requirePermission(userId, 'index');
  } catch (err) {
    if (!['AI_PERMISSION_REQUIRED', 'EXTERNAL_AI_DISABLED'].includes(err.code)) throw err;
    return { skipped: true, reason: 'permission_required' };
  }
  const parts = await fetchProfileRows(userId);
  if (!parts) {
    await db.prepare('DELETE FROM director_ai_profiles WHERE user_id = ?').run(userId);
    return { indexed: false };
  }
  const sourceText = safeContext(buildAiProfileText(parts));
  if (!sourceText) {
    await db.prepare('DELETE FROM director_ai_profiles WHERE user_id = ?').run(userId);
    return { indexed: false, reason: 'empty_profile' };
  }
  const sourceHash = hashText(sourceText);
  const model = client.profileEmbeddingModel;
  const existing = await db
    .prepare('SELECT source_hash, embedding_model, central_binding FROM director_ai_profiles WHERE user_id = ?')
    .get(userId);
  if (existing?.source_hash === sourceHash && existing.embedding_model === model && existing.central_binding === (binding || null)) {
    return { indexed: false, unchanged: true };
  }
  await requirePermission(userId, 'index');
  const embedding = await createEmbedding(client, model, sourceText);
  // Lock the current grant until the upsert commits so withdrawal cannot leave a stale index.
  await db.transaction(async trx => {
    await requirePermission(userId, 'index', trx);
    await trx
      .prepare(
        `INSERT INTO director_ai_profiles (user_id, source_hash, source_text, embedding_json, embedding_model, central_binding, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW())
         ON CONFLICT (user_id) DO UPDATE SET
           source_hash = EXCLUDED.source_hash,
           source_text = EXCLUDED.source_text,
           embedding_json = EXCLUDED.embedding_json,
           embedding_model = EXCLUDED.embedding_model,
           central_binding = EXCLUDED.central_binding,
           updated_at = NOW()`
      )
      .run(userId, sourceHash, sourceText, JSON.stringify(embedding), model, binding || null);
  })();
  return { indexed: true };
}

async function ensureAiIndex() {
  getAiClient('AI-поиск', 'index');
  const rows = await db
    .prepare(
      `SELECT id
       FROM users
       WHERE role = 'director' AND approval_status = 'approved'
       ORDER BY id
       LIMIT ?`
    )
    .all(MAX_INDEXED_DIRECTORS);
  let available = 0;
  for (const row of rows) {
    const result = await reindexDirectorAi(row.id);
    if (result.indexed || result.unchanged) available++;
  }
  return { available, checked: rows.length };
}

// ЭТАП 1 двухэтапного анализа: LLM интерпретирует запрос — формулирует
// суть задачи и ключевые темы с синонимами («травля» → «буллинг», «конфликт»).
// Темы расширяют и семантический (embedding), и лексический поиск.
// При любом сбое возвращает null — поиск идёт по исходному запросу, как раньше.
async function extractIntent(client, query) {
  try {
    const data = await requestAi(client, 'responses', {
      model: client.answerModel,
      input:
        'Ты анализируешь запрос директора школы, который ищет коллег с уже реализованным релевантным опытом. ' +
        'Определи: (1) какую задачу хочет решить пользователь; (2) ключевые темы для поиска — 5-12 слов на русском, ' +
        'включая сами термины из запроса, их синонимы и близкие понятия (например, для «травля» добавь «буллинг», «конфликт»). ' +
        'Ответ верни строго одним JSON-объектом без пояснений: {"task": "краткая формулировка задачи", "keywords": ["слово1", "слово2"]}.\n\n' +
        'Запрос: ' + query,
    });
    const outputText = getOutputText(data);
    const jsonMatch = outputText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (typeof parsed.task !== 'string' || !Array.isArray(parsed.keywords)) return null;
    const task = normalizeText(redact(parsed.task)).slice(0, 300);
    const keywords = parsed.keywords
      .filter((k) => typeof k === 'string' && normalizeText(k).length >= 2)
      .map((k) => normalizeText(redact(k)))
      .slice(0, 15);
    if (!task || !keywords.length) return null;
    return { task, keywords };
  } catch {
    logger.warn('ai.intent_failed');
    return null;
  }
}

// Reserve space for both fields when a long school description fills the excerpt.
function assessmentExcerpt(text) {
  if (text.length <= 900 || !text.includes('\nЛичный опыт: ')) return text.slice(0, 900);
  const lines = text.split('\n');
  const personal = lines.find(line => line.startsWith('Личный опыт: ')).slice(0, 440);
  const rest = lines.filter(line => !line.startsWith('Личный опыт: '))
    .sort((a,b) => Number(b.startsWith('Опыт школы:')) - Number(a.startsWith('Опыт школы:'))).join('\n');
  return personal + '\n' + rest.slice(0, 899 - personal.length);
}

async function validateRelevantMatches(client, query, intent, matches) {
  if (!matches.length) return [];
  const compact = matches.map((match, index) => ({
    rank: index + 1,
    source: assessmentExcerpt(match.sourceText),
  }));
  const data = await requestAi(client, 'responses', {
    model: client.answerModel,
    input:
      'Ты помогаешь директорам школ найти коллег с уже реализованным релевантным опытом. ' +
      'Для каждого кандидата реши, подходит ли он под запрос пользователя. ' +
      'Ставь relevant=true только если в source явно есть РЕАЛИЗОВАННЫЙ опыт, навык, тег или решённая задача, близкие к запросу. ' +
      'ВАЖНО: поля «Хочет узнать» и «Личные интересы» означают, что кандидат сам ищет этот опыт и НЕ обладает им — совпадение только по ним даёт relevant=false. ' +
      'Если связь слабая, общая или кандидат просто похож по профессии, ставь relevant=false. ' +
      'В причине указывай источник: личный опыт директора, практика школы или указанный навык. Не приписывай директору лично результаты команды. ' +
      'Не выдумывай факты и не добавляй кандидатов, которых нет в списке. ' +
      'Ответ верни строго JSON массивом объектов {"rank": number, "relevant": boolean, "reason": string}. ' +
      'reason для relevant=true должен коротко объяснять, какой опыт совпал. Для relevant=false reason можно оставить пустым.\n\n' +
      'Запрос: ' + query +
      (intent ? '\nИнтерпретация задачи: ' + intent.task + '\nКлючевые темы: ' + intent.keywords.join(', ') : '') +
      '\n\nКандидаты:\n' + JSON.stringify(compact),
  });
  const text = getOutputText(data).trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const parsed = JSON.parse(fenced ? fenced[1] : text);
  if (!Array.isArray(parsed)) throw new Error('Invalid candidate list');
  const seen = new Set();
  for (const item of parsed) {
    if (!Number.isInteger(item?.rank) || item.rank < 1 || item.rank > matches.length ||
        seen.has(item.rank) || typeof item.relevant !== 'boolean' ||
        (item.reason !== undefined && typeof item.reason !== 'string') ||
        (item.relevant && !item.reason?.trim())) {
      throw new Error('Invalid candidate assessment');
    }
    seen.add(item.rank);
  }
  return parsed;
}

async function localMatches(viewer, query) {
  await requirePermission(viewer.id, 'search');
  const rows = await db.prepare(
    `SELECT u.id, p.experience, s.useful_experience
     FROM users u LEFT JOIN profiles p ON p.user_id=u.id LEFT JOIN schools s ON s.user_id=u.id
     LEFT JOIN ai_exclusions x ON x.user_id=u.id AND x.purpose='index'
     WHERE u.role='director' AND u.approval_status='approved' AND u.id <> ? AND x.user_id IS NULL
     ORDER BY u.id`
  ).all(viewer.id);
  const ranked = rows.map(row => {
    const personal = getLexicalMatches(query, row.experience);
    const school = getLexicalMatches(query, row.useful_experience);
    return { id: row.id, score: new Set([...personal, ...school]).size,
      reason: personal.length ? 'Совпадение в личном опыте директора' : 'Совпадение в практике школы' };
  }).filter(item => item.score).sort((a,b) => b.score - a.score).slice(0, AI_RESULT_LIMIT);
  const matches = [];
  for (const item of ranked) {
    const result = await directorsService.getDirectorById(viewer, item.id);
    if (result?.director) matches.push({ director: result.director, reason: item.reason, score: item.score / getMeaningfulTerms(query).length });
  }
  return { query, intent: null, matches };
}

async function searchDirectors(viewer, query) {
  const q = normalizeText(redact(query)).slice(0, 1000);
  if (q.length < 8) {
    const err = new Error('Опишите задачу чуть подробнее.');
    err.status = 400;
    throw err;
  }
  if (topicsOnly()) return localMatches(viewer, q);
  const client = getAiClient('AI-поиск', 'search');
  assertExternalAiEnabled('index');
  const binding = await requirePermission(viewer.id, 'search');
  const rows = central() ? await db.prepare(
    `SELECT aip.user_id, aip.source_text, aip.embedding_json
     FROM director_ai_profiles aip JOIN users u ON u.id = aip.user_id
     LEFT JOIN ai_exclusions x ON x.user_id = u.id AND x.purpose = 'index'
     WHERE x.user_id IS NULL AND aip.central_binding = ? AND u.role = 'director'
       AND u.approval_status = 'approved' AND u.id <> ? AND aip.embedding_model = ?`
  ).all(binding, viewer.id, client.profileEmbeddingModel) : await db
    .prepare(
      `SELECT aip.user_id, aip.source_text, aip.embedding_json
       FROM director_ai_profiles aip
       JOIN users u ON u.id = aip.user_id
       JOIN ai_permissions p ON p.user_id = u.id AND p.purpose = 'index' AND p.policy_version = ?
         AND p.revoked_at IS NULL AND p.granted_at <= NOW()
       WHERE u.role = 'director' AND u.approval_status = 'approved' AND u.id <> ?
         AND aip.embedding_model = ? AND aip.central_binding IS NULL`
    )
    .all(policyVersion(), viewer.id, client.profileEmbeddingModel);
  // Check older profiles before sending even the query. Unrecognised fields and
  // sensitive profiles cannot serve as evidence for recommending a colleague.
  const eligible = [];
  for (const [index, row] of rows.entries()) {
    // Give other requests time to run during a large local catalogue scan.
    if (index && index % 25 === 0) await new Promise(resolve => setImmediate(resolve));
    const sourceText = safeContext(getMatchableText(row.source_text));
    if (sourceText.trim()) eligible.push({ userId: row.user_id, sourceText, embeddingJson: row.embedding_json });
  }
  if (!eligible.length) {
    const err = new Error('AI-индекс ещё не подготовлен. Администратору нужно запустить переиндексацию профилей.');
    err.status = 409;
    throw err;
  }

  // Этап 1: понять задачу и расширить её синонимами. При сбое используем исходный запрос.
  await requirePermission(viewer.id, 'search');
  const intent = await extractIntent(client, q);
  const semanticQuery = intent ? q + '\nЗадача: ' + intent.task + '\nТемы: ' + intent.keywords.join(', ') : q;
  const lexicalQuery = intent ? q + ' ' + intent.keywords.join(' ') : q;

  // Этап 2: семантическое ранжирование по расширенному запросу.
  await requirePermission(viewer.id, 'search');
  const queryEmbedding = await createEmbedding(client, client.queryEmbeddingModel, semanticQuery);
  const ranked = eligible
    .map(({ userId, sourceText, embeddingJson }) => ({
      userId,
      sourceText,
      score: cosineSimilarity(queryEmbedding, parseEmbeddingJson(embeddingJson)),
      lexicalMatches: getLexicalMatches(lexicalQuery, sourceText),
    }))
    .filter((row) => row.score >= AI_MIN_SCORE || row.lexicalMatches.length)
    .sort((a, b) => (b.score + b.lexicalMatches.length * AI_LEXICAL_BOOST) - (a.score + a.lexicalMatches.length * AI_LEXICAL_BOOST))
    .slice(0, AI_CANDIDATE_LIMIT);

  const matches = [];
  for (const item of ranked) {
    const result = await directorsService.getDirectorById(viewer, item.userId);
    if (result && result.director) {
      matches.push({
        director: result.director,
        score: Number(item.score.toFixed(4)),
        sourceText: item.sourceText,
      });
    }
  }

  // Similarity selects candidates only. A card requires a positive assessment.
  for (const item of matches) await requirePermission(item.director.id, 'index');
  await requirePermission(viewer.id, 'search');
  let validations;
  try {
    validations = await validateRelevantMatches(client, q, intent, matches);
  } catch {
    logger.warn('ai.validation_failed');
    const error = new Error('Не удалось проверить опыт коллег. Попробуйте позже или откройте раздел «Все».');
    error.status = 503;
    throw error;
  }
  const relevantMatches = validations
    .filter((item) => item.relevant)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, AI_RESULT_LIMIT)
    .map((item) => ({ ...matches[item.rank - 1], reason: normalizeText(item.reason).slice(0, 500) }));

  await db
    .prepare('INSERT INTO ai_search_logs (user_id, query, matched_director_ids) VALUES (?, ?, ?)')
    .run(viewer.id, q, relevantMatches.map((m) => m.director.id).join(','));

  return {
    query: q,
    intent: intent || null,
    matches: relevantMatches.map((match) => ({
      director: match.director,
      score: match.score,
      reason: match.reason,
    })),
  };
}

module.exports = { searchDirectors, reindexDirectorAi, ensureAiIndex };
