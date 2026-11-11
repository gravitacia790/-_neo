const fs = require('fs');
const { expect } = require('@playwright/test');

async function adminRequest(page) {
  const request = page.context().request;
  await request.get('/');
  const cookie = (await page.context().cookies()).find((entry) => entry.name === 'csrf');
  const headers = { 'X-CSRF-Token': cookie.value };
  const response = await request.post('/api/auth/login', {
    headers,
    data: { email: 'admin@test.ru', password: 'admin123' },
  });
  expect(response.ok()).toBeTruthy();
  return { request, headers };
}

function readCredentials(email) {
  const rows = fs
    .readFileSync(process.env.E2E_MAILBOX, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return rows.findLast((entry) => entry.email === email);
}

async function registerDirector(page) {
  const email = 'e2e-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '@school.ru';
  const password = 'DirectorPass2026';
  const { request, headers } = await adminRequest(page);
  const created = await request.post('/api/admin/registration-links', { headers });
  expect(created.status()).toBe(201);
  const { link } = await created.json();
  await request.post('/api/auth/logout', { headers });
  await page.goto(link.path);
  await expect(page.locator('#invitationForm')).toBeVisible();
  await expect(page.locator('#invitationForm input')).toHaveCount(6);
  await page.fill('#invitationFamilyName', 'E2E');
  await page.fill('#invitationGivenName', 'Director');
  await page.fill('#invitationEmail', email);
  await page.fill('#invitationPassword', password);
  await page.fill('#invitationPasswordConfirmation', password);
  await page.click('#invitationSubmit');
  await expect(page.getByRole('heading', { name: 'Заявка отправлена' })).toBeVisible();

  const admin = await adminRequest(page);
  const { applications } = await (await admin.request.get('/api/admin/applications')).json();
  const application = applications.find((item) => item.email === email);
  const approved = await admin.request.put('/api/admin/applications/' + application.id, {
    headers: admin.headers,
    data: { status: 'approved' },
  });
  expect(approved.ok()).toBeTruthy();
  expect((await approved.json()).deliveryStatus).toBe('sent');
  const credentials = readCredentials(email);
  expect(credentials).toBeTruthy();
  await admin.request.post('/api/auth/logout', { headers: admin.headers });
  await page.goto('/');
  await page.click('#loginBtn');
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', password);
  await page.click('#doLoginBtn');
  await expect(page.locator('#directors.active')).toBeVisible();
  return { email };
}

module.exports = { adminRequest, readCredentials, registerDirector };
