# Гравитация NEO

Веб-платформа профессионального сообщества директоров школ Московской области. Система объединяет профили директоров и школ, поиск коллег и наставников, мероприятия, сообщения, уведомления, рейтинг активности и административные инструменты.

Это закрытый клуб с доступом по приглашениям. Ориентир в 1500 — верхняя граница зарегистрированных аккаунтов, а не количество одновременных пользователей. Единые термины и границы текущей реализации зафиксированы в [`docs/PROJECT_CONTEXT.md`](docs/PROJECT_CONTEXT.md).

## Актуальная версия

Основная ветка проекта — `main`. Она включает регистрацию по приглашениям, подтверждение почты с автоматическим созданием аккаунта, ручное одобрение заявок, отдельные ограничения частоты запросов входа и поддержку OpenAI и Yandex AI. На стартовом экране доступен вход; для регистрации директор использует ссылку администратора. Демо-подсказка из формы входа удалена.

В репозитории хранятся исходный код, миграции базы, тесты и инструкции. Файл `.env`, содержимое PostgreSQL, загрузки пользователей и резервные копии хранятся отдельно и исключены из Git. Для восстановления сайта вместе с данными нужны актуальный дамп базы и папка загрузок; клонирование репозитория переносит только код.

## Регистрация по ссылке администратора

1. В админ-панели откройте «Заявки», при необходимости укажите максимум регистраций и выберите способ одобрения. По умолчанию включено автоматическое одобрение после подтверждения почты. Нажмите «Сгенерировать ссылку».
2. Направьте ссылку `/join/<токен>` директорам. При автоматическом одобрении место занимает завершённая регистрация, при ручном — отправленная заявка. При исчерпании лимита или закрытии ссылки приём регистраций прекращается.
3. Директор указывает ФИО, почту и дважды вводит пароль. Пароль должен содержать не менее 8 символов, цифру, строчную и заглавную английские буквы. В заявке хранится только хеш пароля.
4. При автоматическом одобрении директор получает на почту шестизначный код. Код действует 10 минут, допускает до 5 неверных попыток; после подтверждения создаётся аккаунт и доступен вход с выбранным паролем. Для отправки кода нужен настроенный SMTP.
5. При ручном одобрении аккаунт создаёт администратор после проверки заявки. Для заявки с выбранным паролем это возможно и без SMTP.

Если настроен SMTP, система отправляет подтверждение с адресом входа. Для этого в production задайте `APP_URL=https://ваш-домен`. Заявки, поданные до появления поля пароля, по-прежнему обрабатываются с генерацией пароля и его отправкой письмом.

## Текущая архитектура

- приложение работает как единый Node.js-сервис: Express раздаёт SPA и обслуживает API;
- единственная рабочая база данных — PostgreSQL;
- схема изменяется версионируемыми миграциями из `server/migrations/postgres/`;
- Vitest использует совместимую PostgreSQL-базу в памяти через `pg-mem`;
- WebSocket обеспечивает обновление уведомлений без перезагрузки страницы;
- production-конфигурация рассчитана на same-origin развёртывание.

## Стек

- **Бэкенд:** Node.js 22 + Express 4, PostgreSQL (`pg`), JWT в httpOnly cookie, Zod, WebSocket (`ws`).
- **Фронтенд:** ванильный JS + HTML + CSS (same-origin с API).
- **Безопасность:** helmet (CSP), CSRF double-submit, rate limit, bcrypt, structured logs.
- **Качество:** Vitest, Supertest, Playwright, ESLint, Prettier, GitHub Actions.

## Запуск (development)

```bash
npm ci
copy .env.example .env   # Windows
# Задайте DATABASE_URL, JWT_SECRET (мин. 32 символа) и ADMIN_* в .env
npm run dev   # собирает фронтенд (Vite) и запускает сервер
```

> Фронтенд — ES-модули в `public/src/`, которые Vite собирает в `public/js/app.bundle.js`
> (бандл в git не хранится). `npm run dev` делает сборку и запуск; для продакшена сборка
> выполняется отдельно: `npm run build`, затем `npm start`. Исходники правьте только в `public/src/`.

Откройте http://localhost:3000

При первом запуске:
- применяются ожидающие миграции PostgreSQL
- создаётся администратор (если заданы `ADMIN_EMAIL` / `ADMIN_PASSWORD`)
- в development и test создаются 4 демо-директора (`elena@school11.ru` / `demo1234`); в production демо-данные создаются только при `DEMO_MODE=true` или `SEED_DEMO=true`

## Production (рекомендуемая схема)

**Same-origin:** UI и API на одном домене. TLS на reverse-proxy (nginx/Caddy), Node слушает локально.

```bash
# .env
NODE_ENV=production
PORT=3000
JWT_SECRET=<случайная строка 48+ символов>
DATABASE_URL=postgres://postgres:postgres@localhost:5432/gravitacia
ADMIN_EMAIL=admin@example.ru
ADMIN_PASSWORD=<сильный пароль 10+ символов>
```

```bash
npm ci
npm run build   # сборка фронтенд-бандла (нужны devDependencies)
npm start
```

### nginx (пример)

```nginx
server {
    listen 443 ssl http2;
    server_name gravitacia.example.ru;

  ssl_certificate     /etc/letsencrypt/live/gravitacia.example.ru/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/gravitacia.example.ru/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
  }
}
```

Node использует `trust proxy` — cookie `Secure` и rate limit работают корректно за прокси.

### Render (временный тестовый стенд)

В репозитории есть `render.yaml` (Blueprint) для веб-сервиса.

1. Загрузите изменения в GitHub.
2. В Render: **New +** → **Blueprint** → выберите этот репозиторий.
3. Render создаст сервис приложения и базу PostgreSQL.
4. В переменных окружения задайте:
   - `ADMIN_EMAIL`
   - `ADMIN_PASSWORD` (сильный, 10+ символов)
5. Дождитесь первого деплоя и откройте URL сервиса.

Render используется для тестирования текущей версии и проверки сценариев перед переносом на постоянную площадку. Это не целевая production-инфраструктура.

Важно:
- `DATABASE_URL` подключается к PostgreSQL из Blueprint;
- `JWT_SECRET` генерируется автоматически Blueprint-ом;
- при free-plan сервис может "засыпать", первый запрос после сна медленнее; такой режим подходит только для тестирования.

### Бэкапы

Используйте бэкапы PostgreSQL (dump/snapshot) на стороне вашего PostgreSQL-провайдера.

### Автообновление VPS из GitHub

После push или объединения PR в `main` GitHub Actions запускает проверки и Playwright. Только после их успешного завершения задача `Deploy VPS` передаёт проверенный коммит на VPS. Коммиты в рабочие ветки и открытые PR сервер не обновляют.

Приложение продолжает использовать `/etc/gravitacia/app.env`, текущую PostgreSQL и `/srv/gravitacia/shared/uploads`. Перед обновлением сохраняются база и загрузки. При неуспешном запуске возвращается предыдущая версия кода; схема базы автоматически не откатывается. Краткая остановка сервиса нужна для миграций и переключения версии.

Однократная настройка SSH, необходимые GitHub Secrets, проверка деплоя и восстановление описаны в [инструкции эксплуатации](docs/RUNBOOK.md#8-deployment).

### Health checks

- `GET /health` — процесс жив
- `GET /ready` — PostgreSQL доступна

### Миграции PostgreSQL

```bash
npm run db:migrate          # применить up-миграции
npm run db:migrate:status   # статус миграций
npm run db:migrate:down     # откатить 1 миграцию
```

## Тесты

```bash
npm test
npm run lint
npm run format:check
npm run check:buttons-db
npm run test:coverage
npm run build
npm run test:e2e
npm run load:smoke:http -- http://127.0.0.1:3000 200 20
```

Браузерные тесты через `npm run test:e2e` сами запускают отдельный сервер на порту `3100` с временной базой `pg-mem`. Они не используют development или production PostgreSQL.

## Структура проекта

```
project/
├── server.js
├── server/
│   ├── db.js, migrate.js, auth.js, ws.js, config.js
│   ├── middleware/   (authRequired, csrf, safe, adminRequired)
│   ├── routes/       (auth, profile, directors, events, …)
│   ├── services/
│   └── migrations/postgres/   (up/down SQL-миграции)
├── public/
│   ├── src/          (ES-модули фронтенда — исходники)
│   ├── js/app.bundle.js  (сборка Vite, gitignored)
│   ├── css/, index.html, sw.js
├── test/             (API и интеграционные тесты)
├── e2e/              (браузерные сценарии)
├── docs/             (эксплуатация и техническое описание)
└── .github/workflows/ci.yml
```

Подробности эксплуатации и развёртывания находятся в [`docs/RUNBOOK.md`](docs/RUNBOOK.md), актуальное описание требований — в [`docs/ТЕХНИЧЕСКОЕ_ЗАДАНИЕ.md`](docs/ТЕХНИЧЕСКОЕ_ЗАДАНИЕ.md).
Чек-лист постоянного запуска закрытого клуба до 1500 зарегистрированных аккаунтов: [`docs/GO_LIVE_1500.md`](docs/GO_LIVE_1500.md).
Продуктовый контекст и спорные термины: [`docs/PROJECT_CONTEXT.md`](docs/PROJECT_CONTEXT.md).

## API (кратко)

| Метод | URL | Описание |
|-------|-----|----------|
| POST | `/api/auth/register` | Заявка: ФИО, почта, токен приглашения |
| POST | `/api/auth/login` | Вход (cookie `token`) |
| POST | `/api/auth/logout` | Выход |
| GET | `/api/auth/me` | Текущий пользователь |
| GET/PUT | `/api/profile` | Профиль |
| GET | `/api/directors` | Список (`?q=`, `?page=`, `?limit=`) |
| GET/POST | `/api/events` | Мероприятия |
| GET | `/api/notifications` | Уведомления |
| POST | `/api/messages` | Сообщения |
| WS | `/ws` | Real-time (только с валидным `token`) |

Защищённые маршруты: cookie `token` **или** `Authorization: Bearer …`.

Для POST/PUT/DELETE нужен CSRF: cookie `csrf` + заголовок `X-CSRF-Token` (фронт делает это в `public/js/api.js`).

## Безопасность

- Пароли: bcrypt (10 раундов), блокировка после 5 неудачных входов.
- Восстановление пароля: 6-значный OTP-код на email (SMTP), хранится только в виде sha256-хэша, TTL 10 минут, до 5 попыток, без раскрытия существования аккаунта. SMTP настраивается через `SMTP_*` в `.env`.
- Регистрация доступна по активной ссылке администратора. Для новых ссылок в админке по умолчанию включено автоматическое одобрение после подтверждения почты шестизначным кодом. Администратор может создать ссылку с ручным одобрением.
- Интеграция с MAX: привязка аккаунта через deep-link/бота (`MAX_*` в `.env`); коды и уведомления могут доставляться в MAX. Webhook защищён секретом и исключён из CSRF.
- JWT в **httpOnly** cookie, `SameSite=Strict` в production.
- CSRF: double-submit (`csrf` cookie + `X-CSRF-Token`).
- WebSocket: без валидного токена соединение закрывается (`1008`).
- CORS в production отключён (ожидается same-origin).
- Helmet CSP: `connect-src` включает `wss:` для WebSocket.
