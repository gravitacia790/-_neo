require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { validateConfig } = require('./server/config');
const { authenticatedOrIpKey } = require('./server/rateLimitKey');
const logger = require('./server/logger');
const { db, pool } = require('./server/db');
const { createRateLimitStore } = require('./server/redis-rate-limit-store');

const config = validateConfig(process.env);

const { init: initDb, checkWeakAdminPassword } = require('./server/db');
const { init: initWs, close: closeWs } = require('./server/ws');
// Dev-only: generate ADMIN_PASSWORD in memory before DB seed creates admin.
checkWeakAdminPassword();
let server;
let rateLimitStoreFactory = null;

function createApp(options) {
  options = options || {};
  const app = express();
  const allowedOrigins = config.ALLOWED_ORIGINS
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.set('trust proxy', config.TRUST_PROXY);

  if (config.NODE_ENV !== 'production') {
    app.use(
      cors({
        origin: function (origin, callback) {
          if (!origin || allowedOrigins.indexOf(origin) !== -1) return callback(null, true);
          callback(null, false);
        },
        credentials: true,
      })
    );
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        directives: {
          'script-src': ["'self'", 'blob:'],
          'style-src': ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
          'img-src': ["'self'", 'data:', 'blob:'],
          'connect-src': ["'self'", 'wss:', 'https:'],
          'worker-src': ["'self'", 'blob:'],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );
  app.use(compression());
  app.use(
    morgan(function (tokens, req, res) {
      return JSON.stringify({
        ts: new Date().toISOString(),
        level: 'info',
        event: 'http.request',
        method: tokens.method(req, res),
        path: tokens.url(req, res).replace(/(\/join\/|\/api\/auth\/invitations\/)[^/?]+/g, '$1[invitation]'),
        status: Number(tokens.status(req, res)),
        duration_ms: Number(tokens['response-time'](req, res)),
      });
    })
  );
  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));
  app.get('/csrf-bootstrap', (req, res) => res.json({ ok: true }));

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
  });

  app.get('/ready', async (req, res) => {
    try {
      await db.prepare('SELECT 1 AS ready').get();
      res.json({
        status: 'ready',
        db: 'ok',
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount },
      });
    } catch (err) {
      logger.error('readiness.failed', { message: err.message });
      res.status(503).json({ status: 'not_ready', db: 'error' });
    }
  });

  app.use(require('./server/middleware/csrf'));

  const rateLimitFactory = options.rateLimitStoreFactory || null;
  function buildRateLimitStore(prefix) {
    if (!rateLimitFactory || typeof rateLimitFactory.create !== 'function') return undefined;
    return rateLimitFactory.create(prefix);
  }
  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: config.NODE_ENV === 'test' ? 1000 : config.API_RATE_LIMIT_MAX,
    store: buildRateLimitStore('rl:api:'),
    keyGenerator: authenticatedOrIpKey,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Слишком много запросов, попробуйте позже' },
  });
  app.use('/api', apiLimiter);

  function authRateLimit(prefix, max, message) {
    return rateLimit({
      windowMs: 15 * 60 * 1000,
      max,
      store: buildRateLimitStore(prefix),
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: message },
    });
  }
  app.post('/api/auth/login', authRateLimit('rl:login:', 90, 'Слишком много попыток входа, попробуйте через 15 минут'));
  app.post('/api/auth/register', authRateLimit('rl:register:', 45, 'Слишком много заявок на регистрацию, попробуйте позже'));
  app.post('/api/auth/register/confirm', authRateLimit('rl:reg-confirm:', 60, 'Слишком много попыток подтвердить регистрацию, попробуйте позже'));
  app.post(
    ['/api/auth/forgot-password', '/api/auth/reset-password'],
    authRateLimit('rl:pwd:', 5, 'Слишком много попыток восстановления пароля, попробуйте позже')
  );
  const messagesSendLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    store: buildRateLimitStore('rl:msg:'),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Слишком много сообщений за короткое время, попробуйте позже' },
  });
  app.use('/api/auth', require('./server/routes/auth'));
  app.use('/api/profile', require('./server/routes/profile'));
  app.use('/api/directors', require('./server/routes/directors'));
  app.use('/api/events', require('./server/routes/events'));
  app.use('/api/extras', require('./server/routes/extras'));
  app.use('/api/materials', require('./server/routes/materials'));
  app.use('/api/ratings', require('./server/routes/ratings'));
  app.use('/api/notifications', require('./server/routes/notifications'));
  app.use('/api/phone-visibility-requests', require('./server/routes/phoneVisibility'));
  app.use('/api/push', require('./server/routes/push'));
  app.use('/api/admin', require('./server/routes/admin'));
  app.use('/api/messages', messagesSendLimiter, require('./server/routes/messages'));
  app.use('/api/integrations/max', require('./server/routes/maxIntegration'));
  app.use('/api/analytics', require('./server/routes/analytics'));
  app.use('/api/ai', require('./server/routes/ai'));
  app.use('/api/development', require('./server/routes/development'));
  app.use('/api/docs', require('./server/routes/docs'));

  app.get('/join/:token', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.sendFile(path.join(__dirname, 'public', 'invitation.html'));
  });
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  app.get('/api/stats', async (req, res) => {
    try {
      const row = await db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'director'").get();
      res.json({ directors: Number(row.c) });
    } catch (err) {
      logger.error('stats.failed', { message: err.message });
      res.status(500).json({ error: 'Не удалось получить статистику' });
    }
  });

  app.use((err, req, res, _next) => {
    logger.error('http.unhandled_error', { method: req.method, path: req.path, message: err.message });
    res.status(err.status || 500).json({ error: 'Внутренняя ошибка сервера' });
  });
  return app;
}

const PORT = config.PORT;
const allowedOrigins = config.ALLOWED_ORIGINS
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

const http = require('http');
async function startServer() {
  try {
    await initDb();
  } catch (err) {
    logger.error('db.init_failed', {
      message: err && err.message ? err.message : String(err),
      stack: err && err.stack ? err.stack : null,
      code: err && err.code ? err.code : null,
    });
    process.exit(1);
  }

  rateLimitStoreFactory = await createRateLimitStore(config).catch((err) => {
    logger.warn('rate_limit.redis_disabled', { message: err.message });
    return null;
  });
  if (rateLimitStoreFactory) {
    logger.info('rate_limit.redis_enabled');
  } else {
    logger.info('rate_limit.memory_store_enabled');
  }
  const runtimeApp = createApp({ rateLimitStoreFactory });

  server = http.createServer(runtimeApp);
  await initWs(server);
  server.listen(PORT, () => {
    logger.info('server.started', {
      port: PORT,
      docs: `http://localhost:${PORT}/api/docs`,
      ws: `ws://localhost:${PORT}/ws`,
      corsOrigins: allowedOrigins,
      nodeEnv: config.NODE_ENV,
    });
  });
}
if (require.main === module) {
  startServer();
}

async function shutdown(signal) {
  logger.warn('server.shutdown_started', { signal });
  if (!server) {
    process.exit(0);
    return;
  }

  try {
    await closeWs();
  } catch (err) {
    logger.warn('server.ws_close_failed', { message: err.message });
  }
  if (rateLimitStoreFactory && typeof rateLimitStoreFactory.close === 'function') {
    try {
      await rateLimitStoreFactory.close();
    } catch (_) {
      logger.warn('server.rate_limit_store_close_failed');
    }
    rateLimitStoreFactory = null;
  }

  server.close(async () => {
    try {
      await pool.end();
    } catch (_) {
      logger.warn('server.db_close_failed');
    }
    logger.info('server.shutdown_completed');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = { createApp };
