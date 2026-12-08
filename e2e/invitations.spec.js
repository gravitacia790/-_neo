const { test, expect } = require('@playwright/test');
const { readCredentials } = require('./helpers/registration');

test('director confirms email and signs in without manual approval on a limited invitation', async ({ page }) => {
  const email = 'invitation-flow-' + Date.now() + '@school.ru';
  const password = 'DirectorPass2026';
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('#registerBtn')).toHaveCount(0);
  await page.click('#loginBtn');
  await page.fill('#loginEmail', 'admin@test.ru');
  await page.fill('#loginPassword', 'admin123');
  await page.click('#doLoginBtn');
  await page.click('#moreNavBtn');
  await page.click('#moreRow button[data-tab="admin"]');
  await page.click('[data-admin-section="applications"]');
  await page.fill('#registrationLinkLimit', '1');
  await expect(page.getByRole('checkbox', { name: 'Одобрять автоматически после подтверждения почты' })).toBeChecked();
  const creation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/admin/registration-links' && response.request().method() === 'POST'
  );
  await page.click('#createRegistrationLinkBtn');
  const created = await creation;
  expect(created.status()).toBe(201);
  const { link: createdLink } = await created.json();
  const link = new URL(createdLink.path, page.url()).href;
  const input = page.locator('.registration-link-input[value=' + JSON.stringify(link) + ']');
  await expect(input).toBeVisible();
  await page.click('#logoutBtn');

  const desktopViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(link);
  await expect(page.locator('#invitationForm')).toBeVisible();
  const fields = page.locator('#invitationForm input');
  await expect(fields).toHaveCount(6);
  const sizes = await fields.evaluateAll((inputs) =>
    inputs.map((input) => {
      const { width, height } = input.getBoundingClientRect();
      return { width, height };
    })
  );
  expect(sizes).toEqual(Array(6).fill(sizes[0]));
  await page.fill('#invitationFamilyName', 'Иванов');
  await page.fill('#invitationGivenName', 'Иван');
  await page.fill('#invitationPatronymic', 'Иванович');
  await page.fill('#invitationEmail', email);
  await page.fill('#invitationPassword', password);
  await page.fill('#invitationPasswordConfirmation', 'Mismatch2026');
  await page.click('#invitationSubmit');
  await expect(page.locator('#invitationError')).toHaveText('Пароли не совпадают.');
  await page.fill('#invitationPasswordConfirmation', password);
  await page.click('#invitationSubmit');
  await expect(page.getByRole('heading', { name: 'Подтвердите почту' })).toBeVisible();
  const { code } = readCredentials(email);
  expect(code).toMatch(/^\d{6}$/);
  await page.fill('#invitationCode', code);
  await page.click('#invitationConfirm');
  await expect(page.getByRole('heading', { name: 'Регистрация завершена' })).toBeVisible();

  await page.goto(link);
  await expect(page.locator('#invitationStatus')).toHaveText('Лимит регистраций по этой ссылке исчерпан.');
  await expect(page.locator('#invitationForm')).toBeHidden();

  await page.setViewportSize(desktopViewport);
  await page.goto('/');
  await page.click('#loginBtn');
  await page.fill('#loginEmail', 'admin@test.ru');
  await page.fill('#loginPassword', 'admin123');
  await page.click('#doLoginBtn');
  await page.click('#moreNavBtn');
  await page.click('#moreRow button[data-tab="admin"]');
  await page.click('[data-admin-section="applications"]');
  await expect(page.getByText('Лимит исчерпан. Подтверждено регистраций: 1 из 1')).toBeVisible();
  const card = page.locator('.admin-application-card').filter({ hasText: email });
  await expect(card).toContainText('Иванов Иван Иванович');
  await page
    .locator('.admin-list-card')
    .filter({ has: input })
    .getByRole('button', { name: 'Закрыть ссылку', exact: true })
    .click();
  await page.locator('[data-dialog-action="confirm"]').click();
  await expect(input).toHaveCount(0);
  await expect(card).toContainText(link);
  await expect(card).toContainText('Почта подтверждена кодом');
  await expect(card.getByRole('button', { name: 'Создать аккаунт', exact: true })).toHaveCount(0);
  await page.click('#logoutBtn');
  await page.click('#loginBtn');
  await page.fill('#loginEmail', email);
  await page.fill('#loginPassword', password);
  await page.click('#doLoginBtn');
  await expect(page.locator('#directors.active')).toBeVisible();
});

test('invalid invitation shows an error and no form on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/join/' + '0'.repeat(64));
  await expect(page.locator('#invitationStatus')).toContainText('Ссылка недействительна');
  await expect(page.locator('#invitationForm')).toBeHidden();
});
