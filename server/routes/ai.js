const express = require('express');
const { z } = require('zod');
const authRequired = require('../middleware/authRequired');
const adminRequired = require('../middleware/adminRequired');
const { safe } = require('../middleware/safe');
const aiSearchService = require('../services/aiSearchService');
const aiAssistantService = require('../services/aiAssistantService');
const { enabled, central, status, setControl, topicsOnly } = require('../services/aiAccess');

const router = express.Router();

router.get('/control', authRequired, adminRequired, safe('ai')(async (req, res) => {
  res.set('Cache-Control', 'no-store').json(await status());
}));

router.put('/control', authRequired, adminRequired, safe('ai')(async (req, res) => {
  const data = z.object({
    revision: z.number().int().nonnegative(),
    features: z.array(z.enum(['advice', 'index', 'search', 'plan'])).max(4),
  }).strict().safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: 'Некорректные настройки ИИ.' });
  res.json(await setControl(req.user.id, data.data.revision, data.data.features));
}));

const searchSchema = z.object({
  query: z.string().min(8).max(1000),
});

const conversationSchema = z.object({
  title: z.string().max(100).optional(),
});

const messageSchema = z.object({
  mode: z.enum(['advice', 'search']).optional(),
  content: z.string().min(2).max(4000),
});

const chatSchema = messageSchema.extend({
  conversationId: z.coerce.number().int().positive().nullable().optional(),
});

function parseId(value) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

router.get(
  '/conversations',
  authRequired,
  safe('ai')(async (req, res) => {
    const features = central() ? (await status()).features : null;
    const modes = features?.filter(key => key === 'search' || key === 'advice');
    const adviceOnly = modes ? modes.length === 1 && modes[0] === 'advice' : enabled('advice') && !(enabled('search') && enabled('index'));
    res.json({ conversations: await aiAssistantService.listConversations(req.user.id), adviceOnly, modes, topicsOnly: topicsOnly() });
  })
);

router.delete(
  '/conversations/:id',
  authRequired,
  safe('ai')(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Некорректный идентификатор разговора' });
    const deleted = await aiAssistantService.deleteConversation(req.user.id, id);
    if (!deleted) return res.status(404).json({ error: 'Разговор не найден' });
    res.json({ deleted });
  })
);

router.delete(
  '/conversations',
  authRequired,
  safe('ai')(async (req, res) => {
    if (req.body?.confirm !== true) return res.status(400).json({ error: 'Подтвердите очистку истории' });
    res.json({ deleted: await aiAssistantService.clearConversations(req.user.id) });
  })
);

router.post(
  '/conversations',
  authRequired,
  safe('ai')(async (req, res) => {
    const parsed = conversationSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Некорректное название разговора' });
    res.status(201).json({ conversation: await aiAssistantService.createConversation(req.user.id, parsed.data.title) });
  })
);

router.get(
  '/conversations/:id/messages',
  authRequired,
  safe('ai')(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Некорректный идентификатор разговора' });
    const result = await aiAssistantService.listMessages(req.user.id, id);
    if (!result) return res.status(404).json({ error: 'Разговор не найден' });
    res.json(result);
  })
);

router.post(
  '/conversations/:id/messages',
  authRequired,
  safe('ai')(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Некорректный идентификатор разговора' });
    const parsed = messageSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Напишите сообщение подробнее' });
    try {
      res.json(await aiAssistantService.sendMessage(req.user, id, parsed.data.content, parsed.data.mode));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || 'AI-ассистент временно недоступен', conversationId: err.conversationId });
    }
  })
);

router.post(
  '/chat',
  authRequired,
  safe('ai')(async (req, res) => {
    const parsed = chatSchema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Напишите сообщение подробнее' });
    try {
      res.json(await aiAssistantService.sendMessage(req.user, parsed.data.conversationId || null, parsed.data.content, parsed.data.mode));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || 'AI-ассистент временно недоступен', conversationId: err.conversationId });
    }
  })
);

router.post(
  '/search',
  authRequired,
  safe('ai')(async (req, res) => {
    const parsed = searchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Опишите задачу подробнее' });
    try {
      res.json(await aiSearchService.searchDirectors(req.user, parsed.data.query));
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || 'AI-поиск временно недоступен' });
    }
  })
);

router.post(
  '/reindex/me',
  authRequired,
  safe('ai')(async (req, res) => {
    res.json(await aiSearchService.reindexDirectorAi(req.user.id));
  })
);

router.post(
  '/reindex-all',
  authRequired,
  adminRequired,
  safe('ai')(async (req, res) => {
    try {
      const counts = await aiSearchService.ensureAiIndex();
      res.json({ ok: true, ...counts });
    } catch (err) {
      res.status(err.status || 500).json({ error: err.message || 'AI-индекс временно недоступен' });
    }
  })
);

// A withdrawal must remain possible even when the external provider is disabled.
router.delete('/permissions/:purpose', authRequired, safe('ai')(async (req, res) => {
  const purpose = req.params.purpose;
  if (!['advice', 'search', 'index', 'plan'].includes(purpose)) return res.sendStatus(404);
  await require('../services/aiAccess').revokePermission(req.user.id, purpose);
  res.sendStatus(204);
}));

module.exports = router;
