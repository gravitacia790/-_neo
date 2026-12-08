import { once } from 'node:events';
import { afterAll, beforeAll, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'auth-rate-limit-test-secret-at-least-32-characters';
process.env.ADMIN_EMAIL = 'rate-limit-admin@example.test';
process.env.ADMIN_PASSWORD = 'SyntheticAdmin123!';
process.env.TRUST_PROXY = '1';

const { init, db, pool } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
const { createLink } = await import('../server/services/registrationService.js');
const { createApp } = await import('../server.js');

const password = 'SyntheticUser123!';
const emails = Array.from({ length: 30 }, (_, index) => `director-${index}@example.test`);
const headers = { 'X-Forwarded-For': '192.0.2.30' };
let server;
let origin;
let invitation;

beforeAll(async () => {
  await init();
  const admin = await db.prepare('SELECT id FROM users WHERE email = ?').get(process.env.ADMIN_EMAIL);
  const link = await createLink(admin.id, 30);
  invitation = link.path.split('/').pop();

  const hash = hashPassword(password);
  for (const email of emails) {
    await db.prepare(
      `INSERT INTO users (email, password_hash, name, role, approval_status)
       VALUES (?, ?, ?, 'director', 'approved')`
    ).run(email, hash, email);
  }

  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
}, 10_000);

afterAll(async () => {
  if (server?.listening) {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
  await pool.end();
});

function get(path, cookie) {
  return fetch(origin + path, { headers: cookie ? { ...headers, Cookie: cookie } : headers });
}

function post(path, csrf, body) {
  return fetch(origin + path, {
    method: 'POST',
    headers: {
      ...headers,
      Cookie: `csrf=${csrf}`,
      'X-CSRF-Token': csrf,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

it('allows 30 concurrent logins from one IP and preserves independent limits', async () => {
  const clients = await Promise.all(emails.map(async (email) => {
    expect((await get(`/join/${invitation}`)).status).toBe(200);
    expect((await get(`/api/auth/invitations/${invitation}`)).status).toBe(200);
    const session = await get('/api/auth/me');
    expect(session.status).toBe(401);
    const csrf = session.headers.getSetCookie().find((cookie) => cookie.startsWith('csrf='));
    return { email, csrf: csrf.split(';')[0].slice('csrf='.length) };
  }));

  const responses = await Promise.all(clients.map(({ email, csrf }) =>
    post('/api/auth/login', csrf, { email, password })
  ));
  expect(responses.map((response) => response.status)).toEqual(emails.map(() => 200));
  expect(responses.every((response) => response.headers.get('ratelimit-limit') === '90')).toBe(true);

  const loggedInEmails = await Promise.all(responses.map(async (response) => {
    const token = response.headers.getSetCookie().find((cookie) => cookie.startsWith('token='));
    const session = await get('/api/auth/me', token.split(';')[0]);
    expect(session.status).toBe(200);
    return (await session.json()).user.email;
  }));
  expect(loggedInEmails).toEqual(emails);

  const [{ email, csrf }, anotherUser] = clients;
  const failures = await Promise.all(Array.from({ length: 5 }, () =>
    post('/api/auth/login', csrf, { email, password: 'wrong' })
  ));
  expect(failures.map((response) => response.status).sort()).toEqual([401, 401, 401, 401, 429]);
  const locked = await post('/api/auth/login', csrf, { email, password });
  expect(locked.status).toBe(429);
  expect((await locked.json()).error).toContain('Аккаунт временно заблокирован');
  expect((await post('/api/auth/login', anotherUser.csrf, { email: anotherUser.email, password })).status).toBe(200);

  const registration = await post('/api/auth/register', csrf, {});
  const confirmation = await post('/api/auth/register/confirm', csrf, {});
  expect(registration.headers.get('ratelimit-limit')).toBe('45');
  expect(confirmation.headers.get('ratelimit-limit')).toBe('60');
  const recoveryPath = '/api/auth/forgot-password';
  for (let index = 0; index < 5; index++) {
    expect((await post(recoveryPath, csrf, { email: 'missing@example.test' })).status).toBe(200);
  }
  expect((await post(recoveryPath, csrf, { email: 'missing@example.test' })).status).toBe(429);

  // 30 successful logins, five bad passwords, one locked account and one successful retry.
  const untilLimit = 90 - 37;
  const remaining = await Promise.all(Array.from({ length: untilLimit }, () => post('/api/auth/login', csrf, {})));
  expect(remaining.every((response) => response.status === 400)).toBe(true);
  const limited = await post('/api/auth/login', anotherUser.csrf, { email: anotherUser.email, password });
  expect(limited.status).toBe(429);
  expect(limited.headers.get('retry-after')).toBeTruthy();
  expect((await get(`/api/auth/invitations/${invitation}`)).status).toBe(200);
}, 25_000);
