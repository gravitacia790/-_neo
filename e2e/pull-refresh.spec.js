/* global document, window */
const { test, expect } = require('@playwright/test');

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function login(page) {
  await page.goto('/');
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'csrf').value;
  const response = await page.request.post('/api/auth/login', {
    headers: { 'X-CSRF-Token': csrf },
    data: { email: 'elena@school11.ru', password: 'demo1234' },
  });
  expect(response.ok()).toBeTruthy();
  const { user } = await response.json();
  await page.evaluate((value) => localStorage.setItem('currentUser', JSON.stringify(value)), user);
  await page.goto('/#events');
  await page.reload();
  await expect(page.locator('#events.active')).toBeVisible();
  await expect(page.locator('#directorPhone')).not.toHaveValue('');
  return user;
}

async function pull(page, distance = 150, end = true) {
  await page.evaluate(() => {
    document.activeElement.blur();
    window.scrollTo({ top: 0, behavior: 'instant' });
    document.getElementById('mainContent').scrollTop = 0;
  });
  await expect(page.locator('#app')).not.toHaveClass(/keyboard-open/);
  const heading = await page.locator('#mainContent .tab-content.active .tab-title').boundingBox();
  return drag(page, { y: heading.y + heading.height / 2, distance, end });
}

async function drag(page, { x = 195, y = 110, dx = 0, distance = 150, end = true } = {}) {
  const client = await page.context().newCDPSession(page);
  await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  for (const fraction of [0.15, 0.3, 0.55, 1]) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x + dx * fraction, y: y + distance * fraction, id: 1 }],
    });
  }
  if (end) {
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await client.detach();
  }
  return client;
}

test('pull refresh reloads the document, preserves login and returns to the same tab', async ({ page }) => {
  const user = await login(page);
  await page.route('**/js/app.bundle.js', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()) + '\nwindow.refreshNewVersionLoaded = true;' });
  });
  await page.evaluate(() => {
    window.refreshTestMarker = 'old-document';
  });
  const client = await pull(page, 150, false);
  await expect(page.locator('#pullRefreshIndicator')).toContainText('Отпустите для обновления');
  await page.screenshot({ path: 'test-results/mobile-pull-refresh.png' });
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }),
  ]);
  await client.detach();
  await expect(page.locator('#events.active')).toBeVisible();
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  expect(await page.evaluate(() => window.refreshTestMarker)).toBeUndefined();
  expect(await page.evaluate(() => window.refreshNewVersionLoaded)).toBe(true);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('currentUser')).id)).toBe(user.id);
  expect(await page.evaluate(() => sessionStorage.getItem('gravitacia:page-refresh'))).toBeNull();
});

test('short pull cancels and offline refresh leaves the current page usable', async ({ page, context }) => {
  await login(page);
  await page.evaluate(() => {
    window.refreshTestMarker = 'old-document';
  });
  await pull(page, 90);
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  expect(await page.evaluate(() => window.refreshTestMarker)).toBe('old-document');
  await context.setOffline(true);
  await pull(page);
  await expect(page.locator('.toast')).toContainText('Нет подключения к интернету');
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  await expect(page.locator('#events.active')).toBeVisible();
  expect(await page.evaluate(() => window.refreshTestMarker)).toBe('old-document');
  await context.setOffline(false);
  await page.locator('#eventTitle').fill('Незавершённый черновик');
  await page.evaluate(() => document.activeElement.blur());
  await expect(page.locator('#app')).not.toHaveClass(/keyboard-open/);
  await page.locator('#mobileMoreBtn').click();
  await page.locator('#refreshPageBtn').click();
  await expect(page.locator('.modal-overlay')).toContainText('Есть несохранённые изменения');
  await page.locator('[data-dialog-action="cancel"]').click();
  await expect(page.locator('#eventTitle')).toHaveValue('Незавершённый черновик');
  await page.locator('#eventTitle').fill('');
  await page.evaluate(() => document.activeElement.blur());
  await expect(page.locator('#app')).not.toHaveClass(/keyboard-open/);
  await page.locator('#mobileMoreBtn').click();
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.locator('#refreshPageBtn').click(),
  ]);
  await expect(page.locator('#events.active')).toBeVisible();
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
});

test('unsaved profile requires confirmation and can be kept or discarded', async ({ page }) => {
  await login(page);
  await page.locator('#mobileMoreBtn').click();
  await page.locator('#moreSheet [data-tab="profile"]').click();
  const phone = page.locator('#directorPhone');
  const saved = await phone.inputValue();
  await phone.fill('+7 (999) 123-45-67');
  await pull(page);
  await expect(page.locator('.modal-overlay')).toContainText('Есть несохранённые изменения');
  await page.locator('[data-dialog-action="cancel"]').click();
  await expect(phone).toHaveValue('+7 (999) 123-45-67');
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  await pull(page);
  await expect(page.locator('.modal-overlay')).toContainText('Есть несохранённые изменения');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.locator('[data-dialog-action="confirm"]').click(),
  ]);
  await expect(page.locator('#profile.active')).toBeVisible();
  await expect(phone).toHaveValue(saved);
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), pull(page)]);
  await expect(page.locator('#profile.active')).toBeVisible();
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
});

test('scrolling in the middle, horizontal swipes, screen edges and form controls do not refresh', async ({ page }) => {
  await login(page);
  let checks = 0;
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/health') checks++;
  });
  await page.evaluate(() => {
    window.refreshTestMarker = 'old-document';
    window.scrollTo({ top: 250, behavior: 'instant' });
  });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await drag(page, { y: 180 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  await drag(page, { distance: 30, dx: 120 });
  await drag(page, { x: 15 });
  const field = await page.locator('#eventTitle').boundingBox();
  await drag(page, { y: field.y + field.height / 2 });
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
  expect(checks).toBe(0);
  expect(await page.evaluate(() => window.refreshTestMarker)).toBe('old-document');
});

test('manual refresh retains director search and sorting on mobile', async ({ page }) => {
  await login(page);
  await page.locator('#mobileBottomNav [data-tab="directors"]').click();
  await page.locator('#directorsSortSelect').selectOption('recent');
  await page.locator('#directorSearchInput').fill('школа');
  await page.evaluate(() => document.activeElement.blur());
  await expect(page.locator('#app')).not.toHaveClass(/keyboard-open/);
  await page.locator('#mobileMoreBtn').click();
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
    page.getByRole('button', { name: 'Обновить страницу' }).click(),
  ]);
  await expect(page.locator('#directors.active')).toBeVisible();
  await expect(page.locator('#directorSearchInput')).toHaveValue('школа');
  await expect(page.locator('#directorsSortSelect')).toHaveValue('recent');
  await expect(page.locator('#pullRefreshIndicator')).toBeHidden();
});
