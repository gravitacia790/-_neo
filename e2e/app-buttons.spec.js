const { test, expect } = require('@playwright/test');

const { registerDirector } = require('./helpers/registration');
const ADMIN_EMAIL = 'admin@test.ru';
const ADMIN_PASSWORD = 'admin123';

async function openTopTab(page, tab) {
  await page.click('#topNav button[data-tab="' + tab + '"]');
  await expect(page.locator('#' + tab + '.active')).toBeVisible();
}

async function openMoreTab(page, tab) {
  await page.click('#moreNavBtn');
  await page.click('#moreRow button[data-tab="' + tab + '"]');
  await expect(page.locator('#' + tab + '.active')).toBeVisible();
}

async function registerOrLogin(page) {
  await registerDirector(page);
}

test.describe('UI buttons DB flows', () => {
  test('mobile splash shows auth buttons and hides bottom nav when logged out', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await context.clearCookies();
    await page.goto('/');

    await expect(page.locator('#splashScreen')).toBeVisible();
    await expect(page.locator('#loginBtn')).toBeVisible();
    await expect(page.locator('#registerBtn')).toHaveCount(0);
    await expect(page.locator('#mobileBottomNav')).toBeHidden();

    await context.close();
  });

  test('start screen auth buttons and session flow', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#loginBtn')).toBeVisible();
    await expect(page.locator('#registerBtn')).toHaveCount(0);

    await registerOrLogin(page);
    await expect(page.locator('#mainContent')).toBeVisible();

    await page.click('#logoutBtn');
    await expect(page.locator('#splashScreen')).toBeVisible();
  });

  test('notifications button opens DB-backed list', async ({ page }) => {
    await registerOrLogin(page);

    const notifBadge = page.locator('#notifBadge');
    await page.click('#notifBell');
    await expect(page.locator('#notifDropdown')).toBeVisible();
    await expect(page.locator('#notifList')).toBeVisible();

    await page.click('#notifMarkAllRead');
    await expect(page.locator('#notifDropdown')).toBeVisible();
    await expect(notifBadge).toBeHidden();
  });

  test('directors and events action buttons keep backend connectivity', async ({ page }) => {
    await registerOrLogin(page);

    await page.click('#topNav button[data-tab="directors"]');
    await expect(page.locator('#directorsList')).toBeVisible();

    const favoriteBtn = page.locator('[data-action="favorite"]').first();
    await expect(favoriteBtn).toBeVisible();
    await favoriteBtn.click();

    const contactBtn = page.locator('[data-action="contact"]').first();
    await contactBtn.click();
    await expect(page.locator('#contactActionsModal')).toBeVisible();
    await expect(page.locator('#contactActionsModal [data-contact-action="request-phone"]')).toBeVisible();
    await page.click('.modal-overlay .close-modal');

    await openMoreTab(page, 'events');
    await expect(page.locator('#eventsList')).toBeVisible();
    await page.fill('#eventTitle', 'E2E Event');
    await page.fill('#eventDate', '2026-06-30T10:00');
    await page.fill('#eventDesc', 'E2E auto event');
    await page.fill('#eventMax', '20');
    await page.click('#createEventBtn');
    await expect(page.locator('#eventsList')).toContainText('E2E Event');

    await page.reload();
    await expect(page.locator('#mainContent')).toBeVisible();
    await openMoreTab(page, 'events');
    await expect(page.locator('#eventsList')).toContainText('E2E Event');
  });

  test('profile and school save buttons persist through DB-backed APIs', async ({ page }) => {
    await registerOrLogin(page);

    await openMoreTab(page, 'profile');
    await expect(page.locator('#profile.active #saveProfileBtn')).toBeVisible();
    await page.fill('#directorPhone', '+7 (999) 111-22-33');
    await expect(page.locator('#profile .strength-name')).toHaveValue('');
    await expect(page.locator('#profile .skill-name')).toHaveValue('');
    await page.fill('#profile .strength-name', 'Переговоры');
    await page.fill('#profile .skill-name', 'Наставничество');
    await page.fill('#uniqueExperience', 'E2E уникальный опыт');
    await page.fill('#personalInterests', 'E2E интересы');
    await page.click('#saveProfileBtn');
    await expect(page.locator('#profile .form-status-box')).toContainText('Профиль сохранён');

    await openMoreTab(page, 'school');
    await expect(page.locator('#doSaveSchool')).toBeVisible();
    const editBtn = page.locator('#editSchoolBtn');
    if (await editBtn.isVisible().catch(() => false)) {
      await editBtn.click();
    }
    await page.fill('#schoolName', 'E2E School');
    await page.fill('#schoolAddress', 'Москва, E2E, 1');
    await page.fill('#usefulExperience', 'Помогаем с управлением');
    await page.fill('#wantToKnow', 'Хотим изучить новые подходы');
    await page.click('#doSaveSchool');
    await expect(page.locator('#school .form-status-box')).toContainText('Информация о школе сохранена');

    await page.reload();
    await expect(page.locator('#mainContent')).toBeVisible();
    await openMoreTab(page, 'school');
    await expect(page.locator('#schoolView')).toContainText('E2E School');
  });

  test('removed programs and expert examples stay unavailable', async ({ page, context }) => {
    await registerOrLogin(page);

    await openTopTab(page, 'expert');
    await expect(page.locator('#expert')).toContainText('Публикаций пока нет');
    await expect(page.locator('#expert .expert-card')).toHaveCount(0);
    await openTopTab(page, 'gl');
    await expect(page.locator('#gl')).toContainText('Открытых программ пока нет');
    await openMoreTab(page, 'internship');
    await expect(page.locator('#internship')).toContainText('Открытых программ пока нет');
    const csrf = (await page.context().cookies()).find((c) => c.name === 'csrf').value;
    for (const [category, id] of [
      ['gl', 'gl2'],
      ['internship', 'int1'],
      ['calendar', 'cal1'],
    ]) {
      const url = '/api/extras/' + category;
      expect((await (await page.request.get(url)).json()).items).toEqual([]);
      expect(
        (
          await page.request.post(url + '/' + id + '/register', { headers: { 'X-CSRF-Token': csrf }, data: {} })
        ).status()
      ).toBe(404);
    }

    await openTopTab(page, 'calendar');
    await expect(page.locator('#calendar .cal-nav[data-dir="next"]')).toBeVisible();
    await page.click('#calendar .cal-nav[data-dir="next"]');
    await page.click('#calendar .cal-nav[data-dir="prev"]');

    const eventDay = page.locator('#calendar .cal-day.cal-has-events').first();
    if (await eventDay.isVisible().catch(() => false)) {
      await eventDay.click();
      await expect(page.locator('#closeCalDetail')).toBeVisible();
      await page.click('#closeCalDetail');
    }

    await context.clearCookies();
  });

  test('admin tab loads DB-backed admin panel after switching accounts', async ({ page }) => {
    await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
    await page.goto('/');
    await page.click('#loginBtn');
    await page.fill('#loginEmail', 'elena@school11.ru');
    await page.fill('#loginPassword', 'demo1234');
    await page.click('#doLoginBtn');
    await expect(page.locator('#directors.active')).toBeVisible();
    const csrf = (await page.context().cookies()).find((c) => c.name === 'csrf').value;
    const created = await page.request.post('/api/events', {
      headers: { 'X-CSRF-Token': csrf },
      data: { title: 'Практикум спикера', date: '2020-01-02', description: 'Учебный пример', isSpeaker: true },
    });
    expect(created.ok()).toBeTruthy();
    const { event } = await created.json();
    await page.click('#logoutBtn');

    await page.click('#loginBtn');
    await page.fill('#loginEmail', ADMIN_EMAIL);
    await page.fill('#loginPassword', ADMIN_PASSWORD);
    await page.click('#doLoginBtn');
    await expect(page.locator('#mainContent')).toBeVisible();

    await page.click('#moreNavBtn');
    const adminBtn = page.locator('#moreRow button[data-tab="admin"]');
    await expect(adminBtn).toBeVisible();
    await adminBtn.click();
    await expect(page.locator('#admin [data-admin-panel="overview"].active')).toBeVisible();
    await expect(page.locator('#admin .admin-metric-grid')).toBeVisible();
    const features = [];
    await page.route('**/api/ai/control', async (route) => {
      if (route.request().method() === 'PUT') features.push(route.request().postDataJSON().features);
      await route.fulfill({
        json: {
          central: true,
          configured: true,
          allowed: ['advice', 'index', 'search', 'plan'],
          features: features.at(-1) || [],
          revision: features.length,
        },
      });
    });
    await page.click('[data-admin-section="ai-control"]');
    const settings = page.locator('.admin-ai');
    await expect(settings.locator('[value="search"]')).toBeDisabled();
    await settings.locator('[value="advice"]').check();
    await settings.locator('[data-save]').click();
    await page.locator('[data-dialog-action="confirm"]').click();
    await expect(settings.getByRole('status')).toHaveText('Настройки сохранены.');
    await settings.locator('[data-stop]').click();
    await expect(settings.getByRole('status')).toHaveText('Все функции выключены.');
    expect(features).toEqual([['advice'], []]);
    await page.click('#adminTabs [data-admin-section="events"]');
    const confirm = page.locator('.confirm-speaker-btn[data-id="' + event.id + '"]');
    await confirm.click();
    await page.locator('[data-dialog-action="cancel"]').click();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await page.locator('[data-dialog-action="confirm"]').click();
    await expect(page.locator('#admin [data-admin-panel="events"]')).toContainText('Выступление подтверждено');
    await expect(confirm).toHaveCount(0);
  });

  test('mobile more button opens and closes sheet', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await registerOrLogin(page);

    const mobileMore = page.locator('#mobileMoreBtn');
    await expect(mobileMore).toBeVisible();
    await mobileMore.click();
    await expect(page.locator('#moreSheet')).toBeVisible();
    await expect(page.locator('#moreSheetBackdrop')).toBeVisible();

    await page.click('#moreSheetClose');
    await expect(page.locator('#moreSheet')).toBeHidden();

    await context.close();
  });

  test('mobile detail modal closes and more sheet opens from more tabs', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await registerOrLogin(page);

    await page.click('#mobileBottomNav button[data-tab="directors"]');
    const detailBtn = page.locator('[data-action="detail"]').first();
    await expect(detailBtn).toBeVisible();
    await detailBtn.click();
    const detailModal = page.locator('.modal-overlay .modal-content').first();
    await expect(detailModal).toBeVisible();

    await page.click('.modal-overlay .close-modal');
    await expect(detailModal).toBeHidden();

    await page.click('#mobileBottomNav button[data-tab="gl"]');
    await expect(page.locator('#gl.active')).toBeVisible();

    await page.click('#mobileMoreBtn');
    await expect(page.locator('#moreSheet')).toBeVisible();
    await context.close();
  });

  test('mobile navigation switches between primary and more tabs', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1',
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await registerOrLogin(page);

    await page.click('#mobileMoreBtn');
    await page.click('#moreSheet [data-tab="events"]');
    await expect(page.locator('#events.active')).toBeVisible();
    await page.click('#mobileBottomNav button[data-tab="directors"]');
    await expect(page.locator('#directors.active')).toBeVisible();

    await page.click('#mobileMoreBtn');
    await page.click('#moreSheet [data-tab="events"]');
    await expect(page.locator('#events.active')).toBeVisible();
    await context.close();
  });
});
