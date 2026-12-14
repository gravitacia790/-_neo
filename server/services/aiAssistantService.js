const { protectQuestion, redact, safeContext } = require('./aiPrivacy');
const { db } = require('../db');
const { searchDirectors } = require('./aiSearchService');
const logger = require('../logger');
const { requirePermission, assertExternalAiEnabled, central, topicsOnly } = require('./aiAccess');
const { getAiClient, getOutputText } = require('./aiClient');

const { fixedPrompt } = require('./aiTopics');
const MAX_MESSAGE_LENGTH = 4000;
const MAX_HISTORY = 12;

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

async function requestAnswer(prompt, userId, topicQuestion) {
  const client = getAiClient('AI-ассистент', 'advice');
  await requirePermission(userId, 'advice');
  let response;
  try {
    response = await client.request('responses', { model: client.answerModel, input: prompt, topicQuestion, max_output_tokens: 700 }, 25000);
  } catch (cause) {
    if (cause.code === 'AI_PRIVACY_BLOCKED') throw cause;
    logger.warn('ai.assistant_provider_unreachable');
    const error = new Error('Не удалось связаться с AI-ассистентом. Проверьте подключение и попробуйте ещё раз.');
    error.status = 503;
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error('AI-ассистент временно недоступен.');
    error.status = response.status >= 500 ? 503 : 400;
    logger.warn('ai.assistant_provider_failed', { status: response.status });
    throw error;
  }
  return data;
}

async function loadSchoolContext(userId) {
  const row = await db
    .prepare(
      `SELECT p.experience, s.useful_experience, s.want_to_know
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       LEFT JOIN schools s ON s.user_id = u.id
       WHERE u.id = ?`
    )
    .get(userId);
  if (!row) return '';

  const strengths = await db.prepare('SELECT name FROM profile_strengths WHERE user_id = ?').all(userId);
  const skills = await db.prepare('SELECT name, level FROM profile_skills WHERE user_id = ?').all(userId);
  const tags = await db.prepare('SELECT tag FROM profile_tags WHERE user_id = ?').all(userId);
  const lines = [
    `Опыт директора: ${row.experience || ''}`,
    `Практики школы: ${row.useful_experience || ''}`,
    `Что хочет развивать школа: ${row.want_to_know || ''}`,
    `Сильные стороны: ${strengths.map((item) => item.name).join(', ')}`,
    `Навыки: ${skills.map((item) => item.name + (item.level ? ` (${item.level})` : '')).join(', ')}`,
    `Теги опыта: ${tags.map((item) => item.tag).join(', ')}`,
  ];
  return lines.filter((line) => line.split(': ').slice(1).join(': ').trim()).join('\n');
}

async function loadDevelopmentContext(userId) {
  const tracks = await db
    .prepare(
      `SELECT id, title, focus_area, outcome
       FROM development_tracks
       WHERE user_id = ? AND status = 'active'
       ORDER BY updated_at DESC, id DESC
       LIMIT 2`
    )
    .all(userId);
  if (!tracks.length) return '';
  const lines = [];
  for (const track of tracks) {
    const actions = await db
      .prepare('SELECT title, status, week_number FROM development_actions WHERE track_id = ? ORDER BY week_number, id')
      .all(track.id);
    lines.push(
      `Трек развития: ${track.title}\n` +
        `Фокус: ${track.focus_area || ''}\n` +
        `Результат: ${track.outcome || ''}\n` +
        `Практики: ${actions.map((item) => `${item.week_number}. ${item.title} — ${item.status === 'completed' ? 'выполнено' : 'запланировано'}`).join('; ')}`
    );
  }
  return lines.join('\n\n');
}

async function getConversation(userId, conversationId) {
  if (!conversationId) return null;
  return db.prepare('SELECT id, user_id, title, created_at, updated_at FROM ai_conversations WHERE id = ? AND user_id = ?').get(conversationId, userId);
}

async function createConversation(userId, title) {
  const result = await db
    .prepare('INSERT INTO ai_conversations (user_id, title) VALUES (?, ?) RETURNING id, title, created_at, updated_at')
    .run(userId, normalizeText(title).slice(0, 100) || 'Новый разговор');
  return db.prepare('SELECT id, user_id, title, created_at, updated_at FROM ai_conversations WHERE id = ?').get(result.lastInsertRowid);
}

async function listConversations(userId) {
  return db
    .prepare('SELECT id, title, created_at, updated_at FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 30')
    .all(userId);
}

// The FK in migration 020 removes the associated messages in the same statement.
async function deleteConversation(userId, conversationId) {
  const result = await db.prepare('DELETE FROM ai_conversations WHERE user_id = ? AND id = ?').run(userId, conversationId);
  return result.rowCount;
}

async function clearConversations(userId) {
  const result = await db.prepare('DELETE FROM ai_conversations WHERE user_id = ?').run(userId);
  return result.rowCount;
}

async function listMessages(userId, conversationId) {
  const conversation = await getConversation(userId, conversationId);
  if (!conversation) return null;
  const messages = await db
    .prepare(
      `SELECT id, role, content, metadata_json, created_at
       FROM ai_messages
       WHERE conversation_id = ?
       ORDER BY created_at ASC, id ASC`
    )
    .all(conversationId);
  return {
    conversation,
    messages: messages.map((message) => ({
      id: message.id,
      role: message.role,
      content: message.content,
      metadata: parseMetadata(message.metadata_json),
      createdAt: message.created_at,
    })),
  };
}

function parseMetadata(value) {
  try {
    const parsed = JSON.parse(value || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

async function sendMessage(user, conversationId, content, mode = 'advice') {
  const message = normalizeText(content).slice(0, MAX_MESSAGE_LENGTH);
  if (message.length < 2) {
    const error = new Error('Напишите вопрос или опишите ситуацию подробнее.');
    error.status = 400;
    throw error;
  }

  if (mode === 'search' && (message.length < 8 || message.length > 1000)) {
    const error = new Error('Для поиска опишите задачу в пределах 8–1000 символов.');
    error.status = 400;
    throw error;
  }
  await requirePermission(user.id, mode);
  if (mode === 'search' && !topicsOnly()) assertExternalAiEnabled('index');
  const protectedMessage = mode === 'advice' ? protectQuestion(message) : { input: redact(message) };
  if (topicsOnly() && mode === 'advice') fixedPrompt(mode, protectedMessage.input);
  let conversation = await getConversation(user.id, conversationId);
  if (conversationId && !conversation) {
    const error = new Error('Разговор не найден.');
    error.status = 404;
    throw error;
  }
  if (!conversation) conversation = await createConversation(user.id, message.slice(0, 80));

  const failed = '{"retryAdvice":true}';
  const last = conversationId && mode === 'advice' && await db.prepare(
    'SELECT id, role, content, metadata_json FROM ai_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 1'
  ).get(conversation.id);
  let question;
  if (last?.role === 'user' && last.content === message && last.metadata_json === failed) {
    question = await db.prepare(
      "UPDATE ai_messages SET metadata_json = '{}' WHERE id = ? AND metadata_json = ? RETURNING id"
    ).get(last.id, failed);
    if (!question) throw Object.assign(new Error('Запрос уже обрабатывается.'), { status: 409 });
  } else question = await db.prepare("INSERT INTO ai_messages (conversation_id, role, content) VALUES (?, 'user', ?) RETURNING id").get(conversation.id, message);
  await db.prepare('UPDATE ai_conversations SET updated_at = NOW() WHERE id = ?').run(conversation.id);

  let matches = [];
  let answer;
  let searchStatus = 'skipped';
  if (mode === 'search') {
    try {
      ({ matches } = await searchDirectors(user, protectedMessage.input));
      searchStatus = matches.length ? 'found' : 'empty';
      answer = matches.length
        ? 'В профилях есть опыт по вашему запросу. Ниже можно посмотреть подробности и связаться с коллегами.'
        : 'В профилях не удалось подтвердить такой опыт. Попробуйте уточнить задачу.';
    } catch (error) {
      if (error.status === 403) throw error;
      logger.warn('ai.assistant_search_failed');
      searchStatus = 'unavailable';
      answer = 'Поиск сейчас недоступен. Попробуйте позже или откройте каталог «Все».';
    }
  } else {
    try {
      answer = protectedMessage.restore(await getAdvice(user, conversation, question.id, protectedMessage.input));
    } catch (error) {
      await db.prepare('UPDATE ai_messages SET metadata_json = ? WHERE id = ?').run(failed, question.id);
      error.conversationId = conversation.id;
      throw error;
    }
  }
  const metadata = {
    mode, searchStatus, searchPerformed: searchStatus === 'found' || searchStatus === 'empty',
    matches: matches.map((item) => item.director),
    reasons: matches.map((item) => item.reason),
  };
  // Another tab may have removed this conversation while the provider was responding.
  if (!(await getConversation(user.id, conversation.id))) {
    const error = new Error('Разговор уже удалён.');
    error.status = 404;
    throw error;
  }
  const inserted = await db
    .prepare('INSERT INTO ai_messages (conversation_id, role, content, metadata_json) VALUES (?, \'assistant\', ?, ?) RETURNING id, created_at')
    .run(conversation.id, answer, JSON.stringify(metadata));
  await db.prepare('UPDATE ai_conversations SET updated_at = NOW() WHERE id = ?').run(conversation.id);

  return {
    conversation: await getConversation(user.id, conversation.id),
    message: { id: inserted.lastInsertRowid, role: 'assistant', content: answer, metadata },
    matches,
  };
}

async function getAdvice(user, conversation, questionId, message) {
  if (topicsOnly()) {
    const response = await requestAnswer('', user.id, message);
    return getOutputText(response) || 'Не удалось получить ответ. Попробуйте ещё раз.';
  }
  const history = central() ? [] : await db
    .prepare(
      `SELECT role, content
       FROM ai_messages
       WHERE conversation_id = ? AND id < ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    .all(conversation.id, questionId, MAX_HISTORY);
  history.reverse();

  const [schoolContext, developmentContext] = central() ? ['', ''] :
    (await Promise.all([loadSchoolContext(user.id), loadDevelopmentContext(user.id)])).map(safeContext);
  const historyText = history.map(item => ({ ...item, content: safeContext(item.content) })).filter(item => item.content).map((item) => `${item.role === 'user' ? 'Пользователь' : 'Ассистент'}: ${item.content}`).join('\n');
  const prompt = [
    'Ты персональный AI-ассистент директора школы.',
    'Метки в квадратных скобках сохраняй без изменений. Не пытайся определить личность.',
    'Отвечай на русском языке, спокойно, практично и без выдуманных фактов.',
    'Работай как наставник. В консультациях помогай директору понять логику решения и развивать управленческие навыки.',
    'Если контекста достаточно, не проси повторно описать ситуацию.',
    'Если просят текст, письмо, приглашение или короткий ответ, верни только запрошенный результат и точно соблюдай объём. Без анализа, плана, заголовков и советов.',
    'Только для развёрнутой консультации строй ответ так: кратко объясни суть ситуации; предложи последовательный план действий; поясни, почему эти шаги важны; при необходимости дай готовую формулировку для разговора, письма или документа; назови риски и критерии результата.',
    'Для развёрнутой консультации пиши достаточно подробно, но используй понятные заголовки и списки, чтобы ответ было удобно читать с телефона.',
    'Только в конце развёрнутой консультации предложи один осмысленный следующий шаг или вопрос, который поможет двигаться дальше.',
    'Не принимай кадровые решения самостоятельно и не выдавай предположения за факты.',
    'Поиск по каталогу не выполнялся. Не предлагай конкретных участников сообщества.',
    '\nКонтекст директора и школы:\n' + (schoolContext || 'Контекст школы пока не заполнен.'),
    developmentContext ? '\nАктивный трек профессионального развития:\n' + developmentContext : '',
    '\nИстория разговора:\n' + (historyText || 'Это начало разговора.'),
    '\nОтветь на последнее сообщение директора:\n' + message,
  ].join('\n');

  const data = await requestAnswer(prompt, user.id);
  return getOutputText(data) || 'Не удалось получить ответ. Попробуйте сформулировать ситуацию иначе.';
}

module.exports = { createConversation, listConversations, listMessages, sendMessage, deleteConversation, clearConversations };
