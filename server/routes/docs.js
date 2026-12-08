const express = require('express');
const swaggerUi = require('swagger-ui-express');
const authRequired = require('../middleware/authRequired');
const adminRequired = require('../middleware/adminRequired');
const { INVITATION_TOKEN_PATTERN } = require('../services/registrationService');

const SPEC = {
  openapi: '3.0.3',
  info: {
    title: 'Гравитация API',
    version: '2.0.0',
    description: 'API профессионального сообщества директоров школ Московской области',
  },
  servers: [{ url: '/', description: 'Local' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'token' },
    },
    schemas: {
      User: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          email: { type: 'string', format: 'email' },
          name: { type: 'string' },
          role: { type: 'string', enum: ['director', 'admin'] },
          approval_status: { type: 'string', enum: ['pending', 'approved', 'rejected'] },
        },
      },
      Error: { type: 'object', properties: { error: { type: 'string' } } },
      Pagination: {
        type: 'object',
        properties: {
          page: { type: 'integer' },
          limit: { type: 'integer' },
          total: { type: 'integer' },
          totalPages: { type: 'integer' },
        },
      },
      Director: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          name: { type: 'string' },
          email: { type: 'string' },
          school: { type: 'string' },
          city: { type: 'string' },
          phone: {
            type: 'string',
            nullable: true,
            description: 'Телефон возвращается только владельцу, администратору или при публичном разрешении владельца.',
          },
          isMentor: { type: 'boolean' },
          photo: { type: 'string', nullable: true },
          rating: {
            type: 'object',
            nullable: true,
            properties: { totalScore: { type: 'integer' }, public: { type: 'boolean' } },
          },
        },
      },
    },
  },
  security: [{ bearerAuth: [], cookieAuth: [] }],
  paths: {
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Подать заявку или запросить код подтверждения почты по приглашению',
        security: [],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string' },
                  inviteToken: { type: 'string', pattern: INVITATION_TOKEN_PATTERN.source },
                  password: { type: 'string', format: 'password', minLength: 8, description: 'Цифра, строчная и заглавная английские буквы. До 72 байт.' },
                  passwordConfirmation: { type: 'string', format: 'password' },
                },
                required: ['name', 'email', 'inviteToken', 'password', 'passwordConfirmation'],
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          202: {
            description: 'Заявка ожидает решения администратора или отправлен код подтверждения почты',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean' },
                    pendingApproval: { type: 'boolean', example: true, description: 'Для ссылки с ручным одобрением' },
                    verificationRequired: { type: 'boolean', description: 'Для ссылки с подтверждением почты' },
                    verificationId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                    expiresInMinutes: { type: 'integer', example: 10 },
                    message: { type: 'string' },
                  },
                },
              },
            },
          },
          409: { description: 'Email занят' },
          410: { description: 'Лимит регистраций исчерпан' },
        },
      },
    },
    '/api/auth/register/confirm': {
      post: {
        tags: ['Auth'], summary: 'Подтвердить почту кодом из письма и создать аккаунт', security: [],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object',
            properties: { verificationId: { type: 'string', pattern: '^[a-f0-9]{64}$' }, code: { type: 'string', pattern: '^[0-9]{6}$' } },
            required: ['verificationId', 'code'],
            additionalProperties: false,
          } } },
        },
        responses: {
          201: { description: 'Почта подтверждена, аккаунт создан' },
          400: { description: 'Неверный или просроченный код' },
          404: { description: 'Приглашение закрыто' },
          409: { description: 'Email занят' },
          410: { description: 'Лимит регистраций исчерпан' },
          429: { description: 'Превышено число попыток' },
        },
      },
    },
    '/api/auth/invitations/{token}': {
      get: {
        tags: ['Auth'], summary: 'Проверить активность приглашения', security: [],
        parameters: [{ in: 'path', name: 'token', required: true, schema: { type: 'string', pattern: INVITATION_TOKEN_PATTERN.source } }],
        responses: { 200: { description: 'Приглашение активно' }, 404: { description: 'Ссылка недействительна или закрыта' }, 410: { description: 'Лимит регистраций исчерпан' } },
      },
    },
    '/api/admin/registration-links': {
      get: { tags: ['Admin'], summary: 'Список ссылок приглашения', responses: { 200: { description: 'Ссылки администратора' } } },
      post: {
        tags: ['Admin'], summary: 'Создать ссылку приглашения',
        requestBody: {
          content: { 'application/json': { schema: {
            type: 'object', properties: {
              maxRegistrations: { type: 'integer', minimum: 1, maximum: 2147483647, nullable: true },
              verifyEmail: { type: 'boolean', default: false, description: 'Автоматически одобрить после подтверждения почты' },
            },
          } } },
        },
        responses: { 201: { description: 'Ссылка создана' } },
      },
    },
    '/api/admin/registration-links/{id}': {
      delete: {
        tags: ['Admin'], summary: 'Закрыть ссылку для новых заявок',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Ссылка закрыта' } },
      },
    },
    '/api/admin/applications/{id}/resend-credentials': {
      post: {
        tags: ['Admin'], summary: 'Повторить неудачную отправку данных входа с новым паролем',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Результат отправки в deliveryStatus' }, 409: { description: 'Письмо уже отправлено или отправляется' }, 503: { description: 'SMTP или APP_URL не настроены' } },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Вход',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: { email: { type: 'string' }, password: { type: 'string' } },
                required: ['email', 'password'],
              },
            },
          },
        },
        responses: {
          200: { description: 'Успех' },
          401: { description: 'Неверные данные' },
          403: { description: 'Заявка ещё не одобрена или отклонена' },
        },
      },
    },
    '/api/auth/logout': {
      post: { tags: ['Auth'], summary: 'Выход', responses: { 200: { description: 'Успех' } } },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Текущий пользователь',
        security: [{ bearerAuth: [], cookieAuth: [] }],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/directors': {
      get: {
        tags: ['Directors'],
        summary: 'Список директоров с пагинацией',
        parameters: [
          { in: 'query', name: 'page', schema: { type: 'integer', default: 1 } },
          { in: 'query', name: 'limit', schema: { type: 'integer', default: 20 } },
          { in: 'query', name: 'q', schema: { type: 'string' }, description: 'Поиск' },
        ],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/directors/mentors': {
      get: { tags: ['Directors'], summary: 'Наставники', responses: { 200: { description: 'Успех' } } },
    },
    '/api/directors/{id}': {
      get: {
        tags: ['Directors'],
        summary: 'Детально о директоре',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Успех' }, 404: { description: 'Не найдено' } },
      },
    },
    '/api/profile': {
      get: { tags: ['Profile'], summary: 'Профиль + школа', responses: { 200: { description: 'Успех' } } },
      put: { tags: ['Profile'], summary: 'Обновить профиль', responses: { 200: { description: 'Успех' } } },
    },
    '/api/profile/school': {
      get: { tags: ['Profile'], summary: 'Информация о школе', responses: { 200: { description: 'Успех' } } },
      put: { tags: ['Profile'], summary: 'Обновить школу', responses: { 200: { description: 'Успех' } } },
    },
    '/api/profile/photo': {
      post: {
        tags: ['Profile'],
        summary: 'Загрузить фото',
        requestBody: {
          required: true,
          content: {
            'multipart/form-data': {
              schema: { type: 'object', properties: { photo: { type: 'string', format: 'binary' } } },
            },
          },
        },
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/events': {
      get: { tags: ['Events'], summary: 'Все мероприятия', responses: { 200: { description: 'Успех' } } },
      post: { tags: ['Events'], summary: 'Создать мероприятие', responses: { 200: { description: 'Успех' } } },
    },
    '/api/events/{id}/register': {
      post: {
        tags: ['Events'],
        summary: 'Зарегистрировать сотрудника',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/events/{id}': {
      delete: {
        tags: ['Events'],
        summary: 'Удалить мероприятие',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/extras/{category}': {
      get: {
        tags: ['Extras'],
        summary: 'Категория доп. программ',
        parameters: [
          {
            in: 'path',
            name: 'category',
            required: true,
            schema: { type: 'string', enum: ['gl', 'internship', 'calendar'] },
          },
        ],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/extras/{category}/{eventId}/register': {
      post: {
        tags: ['Extras'],
        summary: 'Регистрация на доп. программу',
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/ratings/me': {
      get: { tags: ['Ratings'], summary: 'Мой рейтинг', responses: { 200: { description: 'Успех' } } },
    },
    '/api/ratings/me/visibility': {
      put: { tags: ['Ratings'], summary: 'Изменить видимость рейтинга', responses: { 200: { description: 'Успех' } } },
    },
    '/api/ratings/by-id/{id}': {
      get: {
        tags: ['Ratings'],
        summary: 'Рейтинг по ID',
        parameters: [{ in: 'path', name: 'id', required: true, schema: { type: 'integer' } }],
        responses: { 200: { description: 'Успех' } },
      },
    },
    '/api/admin/users': {
      get: { tags: ['Admin'], summary: 'Все пользователи (admin)', responses: { 200: { description: 'Успех' } } },
    },
  },
};

const router = express.Router();

router.use(
  '/',
  authRequired,
  adminRequired,
  swaggerUi.serve,
  swaggerUi.setup(SPEC, {
  customSiteTitle: 'Гравитация API',
    customCss: '.swagger-ui .topbar { display: none }',
  })
);

router.get('/json', authRequired, adminRequired, (req, res) => res.json(SPEC));

module.exports = router;
