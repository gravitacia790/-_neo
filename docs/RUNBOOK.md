# RUNBOOK — Гравитация

The live invitation-only pilot runs on AdminVPS in Moscow. The ministry data centre is the planned migration target. Local setup instructions apply to isolated development databases.

Product context and the canonical terminology are in [`PROJECT_CONTEXT.md`](PROJECT_CONTEXT.md). This runbook describes the operational implementation, not a change to the closed-club access policy.

## 1. Purpose

This document helps a developer or operator:

- run the project locally;
- verify that the service is healthy;
- apply PostgreSQL migrations;
- deploy the app;
- understand required environment variables;
- diagnose common production issues.

## 2. Runtime

Local development:

- Node.js `22.5+`
- npm `10+`
- PostgreSQL connection string in `DATABASE_URL`

Production:

- Node.js `22.x`
- PostgreSQL database
- HTTPS termination through the platform or a reverse proxy
- persistent external storage for user uploads if profile photos must survive redeploys

The app serves the static frontend from `public/` and the API from the same Express process.

The product is a closed club for school directors of Moscow Region. Launch access is invitation-only and the scale target is up to 1500 registered accounts, not 1500 concurrent users. The current source is maintained in `main`. The entry screen offers login; registration uses an administrator-generated invitation link.

Directors provide their name, email and chosen password. New invitations created in the UI default to automatic approval after email verification: SMTP sends a six-digit code, and successful verification creates the account. The administrator can instead choose manual approval; in that mode an application is stored separately until review. A completed registration consumes a place on an email-verification invitation; submitting an application consumes a place on a manual-approval invitation. Links can be limited or revoked. Legacy applications without a chosen password still require SMTP to deliver generated credentials.

## 3. Environment

Create `.env` from `.env.example` and set the real values.

Required outside tests:

```env
NODE_ENV=production
PORT=3000
JWT_SECRET=<random string, at least 32 chars>
DATABASE_URL=postgres://user:password@host:5432/database
ADMIN_EMAIL=admin@example.ru
ADMIN_PASSWORD=<strong password, at least 10 chars>
APP_URL=https://your-domain.example
TRUST_PROXY=1
```

Optional:

```env
COOKIE_DOMAIN=.example.ru
ALLOWED_ORIGINS=https://example.ru
VAPID_SUBJECT=mailto:admin@example.ru
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
REDIS_URL=redis://localhost:6379
REDIS_ENABLED=true
WS_REDIS_CHANNEL=ws:broadcast
```

Production startup fails intentionally when required secrets are missing or weak.

Set `REDIS_ENABLED=false` only for local or single-instance operation without Redis. For multiple app instances, shared rate limiting and WebSocket delivery require a reachable Redis and a consistent `REDIS_URL`.

## 4. Local Start

Install dependencies:

```bash
npm ci
```

Apply migrations:

```bash
npm run db:migrate
```

Start the server:

```bash
npm run dev
```

Open:

```text
http://localhost:3000
```

The frontend is built before the development server starts. For production, run `npm run build`, then `npm start`. The `.env` file, PostgreSQL data, user uploads and database backups are excluded from Git and must be supplied separately when moving the project.

### Production database safeguards

Keep NODE_ENV=production and leave DEMO_MODE, SEED_DEMO and RESTORE_DEMO_DIRECTORS unset or false on the VPS. The profile initializer in server/db.js is skipped in production by default. If enabled, its restore option can delete existing director accounts. Use fixture data only in isolated databases. Source fixtures do not establish which records exist on the VPS.

## 5. Migrations

Migration files live in `server/migrations/postgres/`.

Apply pending migrations:

```bash
npm run db:migrate
```

Check migration status:

```bash
npm run db:migrate:status
```

Rollback one migration:

```bash
npm run db:migrate:down
```

The server also runs pending migrations during startup.

## 6. Health Checks

Liveness:

```http
GET /health
```

Expected response:

```json
{
  "status": "ok",
  "uptime": 123.45
}
```

Readiness:

```http
GET /ready
```

Expected response:

```json
{
  "status": "ready",
  "db": "ok",
  "pool": {
    "total": 5,
    "idle": 4,
    "waiting": 0
  }
}
```

If `/ready` returns `503`, the process is alive but cannot use PostgreSQL.

## 7. Quality Gate

Run before deploy:

```bash
npm run format:check
npm run lint
npm run check:buttons-db
npm test
npm run test:coverage
npm run build
npm run test:e2e
```

CI is configured in `.github/workflows/ci.yml`.

## 8. Deployment

The production VPS uses Ubuntu 24.04, Node.js 22, PostgreSQL, nginx and the `gravitacia.service` systemd unit.

### Automatic production deployment

`.github/workflows/ci.yml` runs on pushes to `main`, PRs and manual dispatch. The `Deploy VPS` job runs only for `main`, after both Quality and Playwright E2E succeed. A production concurrency group prevents overlapping deployments. An older run is skipped if `main` has already advanced. There is no deploy from a PR or feature branch.

CI builds the frontend, packages tracked source plus the generated bundle, and transfers the archive over SSH. The server installs runtime dependencies with lifecycle scripts disabled because the frontend is already built. No GitHub token or private repository key is installed on the VPS.

The receiver creates a separate directory in `/srv/gravitacia/releases`, links the existing environment and uploads, saves a PostgreSQL dump and an upload archive under `/srv/gravitacia/backups`, stops the service, runs migrations, switches `current` and starts the service. It waits for `/ready`. If activation or readiness fails, it restores the previous code and restarts the service. Schema changes are **not** automatically reversed; migrations must remain compatible with the previous application version. A migration that fails after some earlier migrations committed may require operator intervention. Failed and previous releases and backups are retained for diagnosis; monitor disk space and rotate them deliberately.

Deployment preserves existing account data and authentication secrets. There is a short service interruption during migrations and restart; connected clients may need to reconnect.

### One-time server setup

Required layout:

- `/srv/gravitacia/current` points to a release under `/srv/gravitacia/releases`;
- `/srv/gravitacia/shared/uploads` holds persistent user uploads;
- `/etc/gravitacia/app.env` is readable by the `gravitacia` account;
- `gravitacia.service` runs as `gravitacia`, with `WorkingDirectory=/srv/gravitacia/current` and the existing environment file;
- `/usr/bin/node` is Node.js 22; npm, pg_dump, curl, flock and sudo are installed;
- readiness is reachable locally at `http://127.0.0.1:3000/ready`.

Generate a dedicated Ed25519 deployment key outside Git. Keep its private half only in GitHub Secrets. On the server, from a checked copy of the repository, run:

```bash
sudo bash scripts/deploy/install.sh /path/to/deploy_ed25519.pub
```

The installer checks the existing service and paths, installs root-owned receiver scripts and creates the locked `gravitacia-deploy` account. Its SSH public key has a forced command and disables forwarding and interactive sessions. sudo permits only the receiver as `gravitacia`; the application account can stop, start or restart only `gravitacia.service`. The application account needs write access to the release directories and `current` symlink. A legacy `current` directory is moved into `releases` with a brief service restart.

The receiver invokes migrations with Node's `--env-file=/etc/gravitacia/app.env`; the standalone migration entry point does not load dotenv itself. Changes to the root-owned receiver or SSH entry script require an operator to rerun the installer from the reviewed source; normal application deployments cannot replace these privileged configuration files.

Add repository Actions secrets (or secrets in the `production` environment):

| Secret | Value |
| --- | --- |
| `VPS_HOST` | VPS IP or hostname |
| `VPS_USER` | `gravitacia-deploy` |
| `VPS_SSH_KEY` | Dedicated deployment private key, with no passphrase |
| `VPS_KNOWN_HOSTS` | Verified SSH host-key entry for that host |

Verify the host key through an authenticated server connection or the provider console. Do not trust an unauthenticated key scan by itself. Never put private keys, the application environment or database dumps into the repository.

### Verification and recovery

Push/merge to `main`, or choose **Actions → CI → Run workflow → main**. All tests run before deployment. Check the `Deploy VPS` job, the release's `.release-sha`, `systemctl status gravitacia.service`, `/health`, `/ready`, login and profile images.

If a bad application passes readiness but needs rollback, choose a known-good release under `/srv/gravitacia/releases` and, as an operator, stop the service, switch `current` and restart it. Confirm schema compatibility before doing so. For incompatible schema changes, restore the paired database backup only as a deliberate recovery action: restoring it discards writes made since the backup. Never restore a dump automatically during a code rollback.

To revoke deployment access, remove the dedicated public key from `/home/gravitacia-deploy/.ssh/authorized_keys` and remove or replace `VPS_SSH_KEY`. Rotating the key requires updating both ends. To pause automatic deploys, disable the `deploy` job in CI before merging other changes.

## 9. Data And Uploads

Primary data is stored in PostgreSQL.

Profile photos are currently written to:

```text
public/uploads/
```

On the live VPS, public/uploads points to /srv/gravitacia/shared/uploads across releases.

Back up:

- PostgreSQL database;
- object storage or `public/uploads/` if local uploads are still used;
- environment variable values stored in the deployment platform.

## 10. Common Issues

Server does not start:

- check `JWT_SECRET`;
- check `DATABASE_URL`;
- check `ADMIN_EMAIL` and `ADMIN_PASSWORD` in production;
- check startup logs for migration errors.

`/ready` returns `503`:

- PostgreSQL is unavailable;
- `DATABASE_URL` is wrong;
- migrations failed;
- network access to the database is blocked.

Login does not work:

- account may be locked after repeated failed attempts;
- cookies may be blocked or sent over HTTP while production requires secure cookies;
- `JWT_SECRET` changed and old sessions are invalid.

Profile photos do not upload:

- file is larger than 1 MB;
- file is not JPEG, PNG, or WebP;
- the process cannot write to `public/uploads/`;
- the hosting platform does not preserve local files.

Password reset (self-service, OTP):

- `POST /api/auth/forgot-password` issues a 6-digit code, stored only as a SHA-256 hash with a 10-minute TTL; previous active codes are invalidated;
- the code is delivered by email via SMTP (`server/services/notifier.js`). Configure `SMTP_HOST`/`SMTP_PORT`/`SMTP_SECURE`/`SMTP_USER`/`SMTP_PASS`/`MAIL_FROM` (see `.env.example`);
- after configuring SMTP, send a live check with `npm run mail:test -- recipient@example.com`; the command prints only whether settings are present and does not echo the password;
- SMTP is disabled in automated tests by default. Set `SMTP_ENABLE_IN_TEST=true` on a local preview process to send real mail with the in-memory database.
- Outside production, the API returns a recovery code for local testing only when the account has no configured delivery channel.
- `POST /api/auth/reset-password` takes `{ email, code, password }`; max 5 attempts per code, then it is invalidated;
- responses never reveal whether an account exists (anti-enumeration);
- the `forgot-password`/`reset-password` endpoints are rate-limited (5 / 15 min);
- if the user has linked MAX (see below), the code is also delivered to MAX.

### Phone push notifications

Contact requests and decisions create a persistent notification and send Web Push to the recipient's subscribed devices. Event creation, registration and deletion also send Web Push. WebSocket notifications alone cannot reach a phone when the website is closed.

Configure all three `VAPID_*` variables in the server's environment (`/etc/gravitacia/app.env` on the VPS), then restart the application. Generate a key pair once with `npx web-push generate-vapid-keys`; keep the private key secret and preserve the same pair across deployments. Set `VAPID_SUBJECT` to a real `mailto:` contact or HTTPS URL. Local `.env` settings do not configure the VPS.

The server operator can also run `sudo node scripts/deploy/configure-push.js --env-file /etc/gravitacia/app.env` from the release directory, then restart `gravitacia.service`. This helper uses `APP_URL` as the contact URL by default (or accepts `--subject mailto:admin@example.ru`), saves a protected backup before changes, preserves existing valid keys and prints no secrets. Repeating the command does not rotate the key pair. It refuses mismatched keys or a missing private key when a public key already exists.

1. Check `GET /api/push/config`: `enabled` must be `true`. This endpoint exposes only the public key. If false, verify the three variables and logs for `push.invalid_configuration`.
2. Use the HTTPS website. Log in and open the bell or Profile → «Уведомления на телефон». Tap «Включить уведомления» and accept the browser's permission prompt. After this device's subscription has been saved, the button is replaced by «Уведомления включены на этом устройстве».
3. On iPhone/iPad (iOS/iPadOS 16.4+), add the site to the Home Screen using Safari's Share menu, launch it from the icon, then enable notifications inside the app. A normal browser tab does not support this flow. See [WebKit's Web Push requirements](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).
4. If permission is denied, enable it in the browser/phone settings and return to the app. The subscription is refreshed automatically when the app becomes visible or focused. For a temporary connection error, tap «Попробовать снова». Check OS notification settings and Focus/Do Not Disturb when testing lock-screen display.
5. From a second director account, request a hidden phone number. Close the recipient's app and verify a phone notification arrives. Tapping it opens the bell with approval controls. Approving sends a response to the requesting director without putting the private number in the push body.
6. Create an event and register a participant from another account. Verify event pushes open the Events tab. Test Android and an installed iPhone app separately on actual devices.

Expired subscriptions (HTTP 404/410) are removed. Other delivery failures are logged as `push.delivery_failed` with status/code, without contact details or device endpoints. The next app entry retries subscription registration. Logging out removes this device's subscription; other devices remain subscribed. Automated tests simulate push-provider acceptance; they do not verify delivery by a phone's operating system.

### Bell notifications and event registration

New event notifications retain the event ID in `notifications.entity_id`. The bell links directly to `/#events/<id>/register`; participant notifications for the organizer link to `/#events/<id>`. The app fetches the selected event separately, so links work even when it is outside the first page of the event list. The registration form shows the selected event's title. Full events show that registration is closed; archived/deleted events cannot be registered for. Legacy notifications without an event ID open the general Events tab.

Each notification can be removed from the current user's bell, and «Удалить прочитанные» clears that user's read notices after confirmation. These actions delete only notification rows: events, participant registrations and approved contact permissions remain intact. Unanswered contact requests cannot be removed, including through bulk cleanup, so their approval controls remain available. Once a request is approved or declined, its notification can be removed. The unread badge is refreshed from the server after deletion.

API: `GET /api/events/:id` returns a published event; `DELETE /api/notifications/:id` removes an owned notice; `DELETE /api/notifications/read` removes owned read notices except unanswered contact requests. All endpoints require authentication; deletion requires CSRF protection. `GET /api/notifications` includes event availability, contact-request status and `clearableRead` for the cleanup control.

MAX messenger integration (account linking + code/notification delivery):

- enable by setting `MAX_BOT_TOKEN`, `MAX_BOT_NAME`, `MAX_WEBHOOK_SECRET` (and optionally `MAX_API_BASE`, default `https://platform-api.max.ru`);
- create the bot via `@MasterBot` in MAX; the token is sent in the `Authorization` header (no `Bearer` prefix);
- subscribe the webhook: `POST {MAX_API_BASE}/subscriptions` with your public URL `https://<host>/api/integrations/max/webhook?secret=<MAX_WEBHOOK_SECRET>` and `update_types: ["bot_started"]` (HTTPS with a trusted CA is required by MAX);
- linking flow: user clicks "Привязать MAX" in profile → `POST /api/integrations/max/link` returns a deep link `https://max.ru/<bot>?start=<nonce>` (nonce TTL 15 min) → user opens the bot → MAX calls the webhook with `bot_started` + payload → `max_user_id` is stored in `profiles`; one MAX account maps to one profile;
- endpoints: `GET /api/integrations/max/status`, `POST /api/integrations/max/link`, `POST /api/integrations/max/unlink` (auth required); `POST /api/integrations/max/webhook` (public, secret-protected, CSRF-exempt);
- without `MAX_BOT_TOKEN` the integration is off and the profile linking block is hidden; message sending fails soft (logged, never throws).

## 11. Production Checklist

- `NODE_ENV=production`
- strong `JWT_SECRET`
- strong `ADMIN_PASSWORD`
- PostgreSQL backups enabled
- upload storage strategy decided
- HTTPS enabled
- `/health` returns `200`
- `/ready` returns `200`
- `npm run format:check` passes
- `npm run lint` passes
- `npm run check:buttons-db` passes
- `npm test` passes
- `npm run test:coverage` passes with the agreed threshold and no critical area is untested
- `npm run build` passes
- `npm run test:e2e` passes
- if more than one app instance is used: Redis configured and reachable (`REDIS_ENABLED=true`, `REDIS_URL`), and WS multi-instance delivery verified (Pub/Sub)
- HTTP load smoke completed in the target environment (`npm run load:smoke:http -- <url> 1000 50`)

Extended release-readiness checklist for up to 1500 registered accounts:

- [`docs/GO_LIVE_1500.md`](GO_LIVE_1500.md)

## Invitation account provisioning

Configure SMTP, MAIL_FROM and the canonical APP_URL to send account emails in production. Applications with a chosen password can be approved without SMTP. Older applications that have no chosen password require SMTP to deliver the generated password.

Migration 022 creates registration_links and registration_applications and imports pending/rejected legacy users without deleting them. Existing approved accounts are unchanged. Application IDs are independent from user IDs. Back up the database before applying migrations.

The administrator generates a link under Applications and can set its limit. For new links created in the UI, email verification is selected by default. It requires SMTP. The six-digit code expires after 10 minutes and allows five guesses. Confirming the code creates the approved account and uses one place on the link. For manual approval links, each submission counts toward the limit, including applications later rejected.

Migration 024 adds limits and chosen passwords. Migration 025 adds email verification. Existing links keep manual approval. API clients can pass `verifyEmail: true` when creating a link to enable email verification.

The account and its password hash are saved in a transaction. SMTP runs after commit. The confirmation email for an application with a chosen password includes the login URL and email address. Retrying that email preserves the password. For older applications, a retry generates a fresh password for the same account. The application API stores and returns no plaintext passwords.

E2E tests capture credential emails in a temporary local mailbox via the test-server preload. They do not contact real SMTP or expose a test-mail endpoint. The mailbox is removed after the run.

## Daily backups

On AdminVPS, gravitacia-daily-backup.timer runs at 03:00 Europe/Moscow. The service runs as gravitacia. Each UTC timestamp directory in /srv/gravitacia/daily-backups contains database.dump, uploads.tar.gz and SHA256SUMS. It checks pg_restore output, tar and gzip readability and checksums before publishing. It removes daily sets older than 14 days only after success. Deployment backups in /srv/gravitacia/backups are separate.

Check systemctl list-timers gravitacia-daily-backup.timer and systemctl show gravitacia-daily-backup.service -p Result -p ExecMainStatus. Verify sha256sum -c SHA256SUMS in the chosen directory. Rehearse restoration on an isolated database and separate filesystem. Never restore over live data during a test.

## Внешний ИИ · локальная версия P1 от 14.12.2026

До установки версии с переключателем переменная не действует. В новой версии отсутствие EXTERNAL_AI_ENABLED или любое значение кроме точной строки true отключает отправку во внешний ИИ. Значение по умолчанию в .env.example — false. После изменения серверного окружения требуется перезапуск всех процессов приложения и заданий. Уже отправленные запросы не отзываются. Ключи сами по себе не включают обработку. Не выставлять true для пилота до согласования B6.

Проверить на изолированной базе через test/api.test.js и test/ai-privacy.test.js. При выключенном режиме чат, AI-поиск, генерация плана и массовое индексирование возвращают 403, фоновое индексирование пропускается, каталог и история доступны. Скрипт scripts/check-ai-privacy.js без параметров использует имитацию. Для --live потребуется явное разрешение через переменную в отдельном тестовом процессе, при этом расходуется бюджет. Не менять ради теста параметры рабочего сервера.

## P1.4 и P1.6 · локальные изменения 14.12.2026

Для рассылок мероприятий WebSocket использует новый тип сообщения Redis audience со списком ID в служебной части. Обновлять экземпляры согласованно. В смешанной версии старые процессы не обработают новый тип, а новые по-прежнему принимают прежний broadcast. До выпуска на нескольких экземплярах проверить доставку между ними на изолированной площадке.

После обновления проверить активную версию sw.js. На двух тестовых устройствах проверить получение объявления о событии, имя организатора и переход к событию. С третьей учётной записи оформить запись. Пуш с именем участника должен прийти другим одобренным директорам с подпиской, в том числе не записанным на событие. Инициатор пуш не получает. Проверить настройки показа на экране блокировки. Для связи в интерфейсе используется запрос телефона. Личных сообщений между директорами в интерфейсе нет. При выходе проверить отвязку подписки и вход под другим аккаунтом. Уже доставленные уведомления сохраняются на устройстве по правилам ОС.

Журнал приложения теперь содержит шаблоны маршрутов. Для статики и неизвестных адресов выводится [static or unmatched]. В общих логах исключены подробности исключений. Для диагностики использовать событие, время, метод, статус и технический код. Перед выпуском отдельно проверить настройки прокси, служебные скрипты и хранение прошлых журналов.

## 14.12.2026 · локальные изменения после 15a3729, миграция 027

Для отправки в Яндекс одного EXTERNAL_AI_ENABLED=true недостаточно. По умолчанию все функции закрыты. До отдельной приёмки B6 оставить EXTERNAL_AI_ENABLED=false. Перед выпуском проверить миграцию 027 на изолированном PostgreSQL. Миграция не переносит согласия из анкеты. Откат с удалением таблицы приведёт к потере записей о разрешениях и отзывах.

После согласования для одних только советов используется EXTERNAL_AI_FEATURES=advice. Другие функции задаются через запятую. search требует также index для обработки разрешённых профилей, plan включает генерацию плана развития. После изменений перезапустить все процессы.

AI_POLICY_VERSION должна совпадать с утверждённой версией условий. В режиме individual для каждой цели у участника должна быть действующая запись ai_permissions с подтверждением evidence_ref. Не создавать разрешения автоматически. Процедуру подтверждения ещё нужно согласовать. Тестовые записи допустимы только в изолированной учебной базе.

DELETE /api/ai/permissions/:purpose отзывает разрешения текущего пользователя на выбранную цель, даже когда ИИ выключен. Для index удаляется также запись из director_ai_profiles. Остальные цели и уже сохранённые разговоры сохраняются. Новую отправку после отзыва проверить на тестовых данных.

## 14.12.2026 · централизованное управление Яндексом, миграция 028

По умолчанию AI_ACCESS_MODE=individual и EXTERNAL_AI_ENABLED=false. Миграция создаёт выключенные настройки и переносит прежние отзывы в исключения. Она не назначает индивидуальные согласия. Централизованный режим предназначен для целей, на которые у оператора есть подтверждённое основание для всех затронутых участников, включая новых. Если такого основания для цели нет, не включайте её в список. Идентификатор в конфигурации сам по себе ничего не подтверждает.

1. До выпуска проверьте резервную копию БД и загрузок. Согласуйте перечень целей, получателя, сроки и порядок отказа. Поставьте на всех процессах одинаковые AI_ACCESS_MODE=central, AI_POLICY_VERSION и AI_BASIS_REF. Последняя переменная содержит только внутренний номер основания, без секретов и ФИО. Укажите EXTERNAL_AI_FEATURES из списка advice,plan,index,search. Для поиска нужны index и search. Настройте YANDEX_API_KEY и YANDEX_FOLDER_ID. Включите EXTERNAL_AI_ENABLED=true, перезапустите все процессы и проверьте готовность.
2. Зайдите в «Админ-панель» → «Яндекс AI». Включите доступные функции и примените изменения. Сначала проверьте совет на вымышленном вопросе. При включённой индексации нажмите «Обновить индекс». Для выдачи нужен хотя бы один другой подходящий профиль. Массовая индексация отправляет отфильтрованные сведения об опыте в Яндекс. Не запускайте её до согласования. Участникам не требуется менять настройки профиля.
3. Проверяйте действия по ai_control_log. Изменение версии, ссылки на основание, каталога Яндекса или разрешённого набора меняет отпечаток. Сверьте активные функции и обновите индекс. Не возвращайте старые значения для повторного запуска без проверки состояния. При постоянной смене условий используйте новую версию.
4. «Выключить всё» останавливает новые обращения, уже отправленные запросы отозвать нельзя. Аварийный способ — EXTERNAL_AI_ENABLED=false и перезапуск всех процессов. При отключении ранее созданные данные не стираются. Персональный отзыв через DELETE /api/ai/permissions/:purpose сохраняется при повторном включении. Откат 028 удалит журнал и исключения. После реального использования сохраняйте схему и резервную копию, при необходимости откатывайте приложение с внешним ИИ, отключённым на уровне провайдера.

## 14.12.2026 · режим типовых вопросов для пилота

Для выпуска с типовыми ответами задаются AI_ACCESS_MODE=topics, EXTERNAL_AI_ENABLED=true и EXTERNAL_AI_FEATURES=advice,plan,search. Нужны рабочие ключи Яндекса. Индексация во внешнем сервисе в этом режиме запрещена даже при наличии index в списке. Не задавать фиктивные основания и не создавать записи ai_permissions. В журнале изменения настроек указан технический режим topics-v1, поле основания пусто.

На первом запуске при ai_control.revision=0 разрешённые в окружении функции доступны одобренным директорам. После первой правки действуют настройки из «Админ-панель» → «Яндекс AI» с учётом серверных ограничений и отозванных разрешений. При смене настроек окружения на всех процессах проверить вкладку заново. Кнопка «Выключить всё» блокирует новые обращения. Аварийный выключатель — EXTERNAL_AI_ENABLED=false и перезапуск.

Для совета и плана локальный фильтр обрабатывает вопрос и подбирает до двух фиксированных тем. В сервис передаются только готовые фразы из server/services/aiTopics.js. Ответ общий, не учитывает исходные формулировки и переписку. Если тему распознать не удалось, отправки нет. Поиск коллег работает на сервере по словам из опыта директора и практик школы, без обращений в Яндекс. История вопросов остаётся в базе приложения. Переход к передаче произвольного текста и профилей требует отдельного решения по B6.

Приёмка после запуска включает сверку .release-sha, /ready, кнопок админки, синтетического запроса по наставничеству и отказа при отсутствии темы. Проверить доступность поиска без старых векторов. При откате на старую версию 8891a73 её код не знает ограничений topics и может снова отправлять расширенный контекст. Отключить передачу через настройки провайдера до такого отката.
