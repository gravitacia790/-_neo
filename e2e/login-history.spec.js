const { test, expect } = require('@playwright/test');

test('keyboard login keeps focus, describes errors and submits only once', async ({ page }) => {
  await page.goto('/');
  const open = page.locator('#loginBtn');
  await expect(open).toBeVisible();
  await open.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Вход в аккаунт' });
  const email = dialog.getByLabel('Email');
  const password = dialog.getByLabel('Пароль', { exact: true });
  await expect(email).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Закрыть' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.locator('#forgotPasswordLink')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.locator('.close-modal')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(open).toBeFocused();
  await open.press('Enter');
  await dialog.locator('#forgotPasswordLink').press('Enter');
  await expect(page.locator('#forgotEmail')).toBeFocused();
  await page.locator('#backToLoginLink').press('Enter');
  await expect(email).toBeFocused();
  await page.route('**/api/auth/forgot-password', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/auth/reset-password', (route) => route.fulfill({ json: {} }));
  await dialog.locator('#forgotPasswordLink').press('Enter');
  await page.locator('#forgotEmail').fill('fixture@example.test');
  await page.keyboard.press('Enter');
  await expect(page.locator('#resetCode')).toBeFocused();
  await page.locator('#resetCode').fill('123456');
  await page.locator('#resetPassword').fill('TestOnly123');
  await page.locator('#resetPasswordConfirm').fill('TestOnly123');
  await page.keyboard.press('Enter');
  await expect(email).toBeFocused();
  await email.press('Enter');
  await expect(email).toBeFocused();
  await expect(email).toHaveAccessibleDescription('Введите email');
  await expect(password).toHaveAccessibleDescription('Введите пароль');
  await email.fill('wrong');
  await email.press('Enter');
  await expect(email).toHaveAccessibleDescription('Неверный формат email');
  await email.fill('elena@school11.ru');
  await expect(email).not.toHaveAttribute('aria-invalid', 'true');
  await password.fill('demo1234');
  let requests = 0;
  await page.route('**/api/auth/login', async (route) => {
    requests++;
    await route.continue();
  });
  await password.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('#mainContent')).toBeVisible();
  expect(requests).toBe(1);
});

test('AI history on mobile supports cancel, retry, single deletion and complete clearing', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.click('#loginBtn');
  await page.fill('#loginEmail', 'elena@school11.ru');
  await page.fill('#loginPassword', 'demo1234');
  await page.click('#doLoginBtn');
  await expect(page.locator('#mainContent')).toBeVisible();
  const csrf = (await page.context().cookies()).find((c) => c.name === 'csrf').value;
  const url = '/api/ai/conversations';
  for (const title of ['Первый диалог', 'Обмен опытом']) {
    const res = await page.request.post(url, { data: { title }, headers: { 'X-CSRF-Token': csrf } });
    expect(res.status()).toBe(201);
  }
  const ai = page.locator('#directorSegments [data-segment="ai"]');
  await ai.click();
  const select = page.locator('#aiAssistantConversation');
  const remove = page.locator('#deleteAiConversation');
  const clear = page.locator('#clearAiConversations');
  const confirm = page.locator('[data-dialog-action="confirm"]');
  await expect(remove).toBeEnabled();
  await expect(clear).toBeInViewport();
  await expect(page.locator('#aiAssistantForm button')).toBeInViewport();
  await expect(select.locator('option')).toHaveCount(3);
  const selected = await select.inputValue();
  await remove.click();
  await expect(page.getByRole('dialog')).toContainText('Обмен опытом');
  await expect(page.locator('[data-dialog-action="cancel"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  await expect(select).toHaveValue(selected);
  await page.route(
    '**/api/ai/conversations/' + selected,
    (route) => route.fulfill({ status: 503, json: { error: 'Временная ошибка удаления' } }),
    { times: 1 }
  );
  await remove.click();
  await confirm.click();
  await expect(page.locator('.toast')).toContainText('Временная ошибка удаления');
  await expect(select).toHaveValue(selected);
  await expect(select.locator('option')).toHaveCount(3);
  await remove.click();
  await confirm.click();
  await expect(select).toHaveValue('');
  await expect(select.locator('option')).toHaveCount(2);
  await expect(remove).toBeDisabled();
  await clear.click();
  await page.getByRole('button', { name: 'Отмена' }).click();
  await expect(select.locator('option')).toHaveCount(2);
  await clear.click();
  await confirm.click();
  await expect(select.locator('option')).toHaveCount(1);
  await expect(clear).toBeDisabled();
  await page.reload();
  await ai.click();
  await expect(select).toBeEnabled();
  await expect(select.locator('option')).toHaveCount(1);
  await expect(page.locator('#aiAssistantMessages')).toContainText('Опишите ситуацию');
  await expect(page.locator('#aiAssistantForm button')).toBeInViewport();
});
