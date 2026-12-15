const { test, expect } = require('@playwright/test');

async function login(page, admin) {
  await page.route('https://fonts.googleapis.com/**', (route) => route.abort());
  await page.goto('/');
  await page.click('#loginBtn');
  await page.fill('#loginEmail', admin ? 'admin@test.ru' : 'elena@school11.ru');
  await page.fill('#loginPassword', admin ? 'admin123' : 'demo1234');
  await page.click('#doLoginBtn');
  await expect(page.locator('#directors.active')).toBeVisible();
}
async function more(page, tab) {
  await page.click('#moreNavBtn');
  await page.click('#moreRow button[data-tab="' + tab + '"]');
}
async function openAdmin(page) {
  await more(page, 'admin');
  await page.click('[data-admin-section="engagement"]');
  await expect(page.locator('.eng-tabs')).toBeVisible();
}
test('Engagement links a broadcast to the right publication and counts directors across sections', async ({
  page,
  browser,
}) => {
  test.setTimeout(100000);
  await login(page, true);
  await more(page, 'events');
  await page.fill('#eventTitle', 'Учебное занятие');
  await page.fill('#eventDate', '2027-01-20T12:00');
  await page.fill('#eventDesc', 'Для проверки аналитики');
  await page.click('#createEventBtn');
  await expect(page.locator('#eventsList')).toContainText('Учебное занятие');
  await openAdmin(page);
  for (const category of ['expert', 'gl']) {
    await page.click('[data-admin-section="materials"]');
    await page.fill('#materialTitle', 'Тест охвата ' + category);
    await page.selectOption('#materialCategory', category);
    await page.selectOption('#materialType', category === 'gl' ? 'registration' : 'link');
    if (category === 'gl') await page.fill('#materialUrl', 'https://example.test/form');
    await page.fill('#materialDescription', 'Текст публикации. '.repeat(20));
    await page.click('#saveMaterialBtn');
    await expect(page.locator('[data-admin-panel="overview"].active')).toBeVisible();
  }
  await page.click('[data-admin-section="engagement"]');
  const card = (title) => page.locator('.eng-item').filter({ hasText: title });
  await card('Тест охвата expert').locator('[data-send]').click();
  await expect(page.locator('#announcementTitle')).toHaveValue('Тест охвата expert');
  await page.fill('#announcementMessage', 'Откройте статью');
  await page.selectOption('#announcementAudience', 'directors');
  const sent = page.waitForResponse(
    (r) => r.url().endsWith('/api/admin/announcements') && r.request().method() === 'POST'
  );
  await page.click('#sendAnnouncementBtn');
  const { announcementId } = await (await sent).json();
  const viewer = await browser.newPage();
  await viewer.context().route('https://example.test/**', (r) => r.fulfill({ body: 'form' }));
  await login(viewer, false);
  await expect(viewer.locator('#notifBadge')).toBeVisible();
  await viewer.click('#notifBell');
  await expect(viewer.locator('#notifDropdown')).toBeVisible();
  await viewer.locator('.notif-open').filter({ hasText: 'Тест охвата expert' }).click({ timeout: 6000 });
  const expert = viewer.locator('#expert .publication-target');
  await expect(expert).toContainText('Тест охвата expert');
  const viewed = viewer.waitForResponse(
    (r) => r.url().endsWith('/api/analytics/publications') && r.request().postData().includes('"view"')
  );
  await viewed;
  await expert.locator('summary').click();
  await viewer.click('#topNav button[data-tab="gl"]');
  const link = viewer.locator('#gl .external-event').filter({ hasText: 'Тест охвата gl' }).locator('a');
  const [form] = await Promise.all([viewer.waitForEvent('popup'), link.click()]);
  await form.close();
  await more(viewer, 'events');
  const ev = viewer.locator('.event-card').filter({ hasText: 'Учебное занятие' });
  await ev.locator('[data-action="reg"]').click();
  await viewer.fill('#regParticipantSchool', 'Школа');
  await viewer.fill('#regParticipantPhone', '+7 (999) 000-00-01');
  await viewer.fill('#regParticipantCity', 'Город');
  await viewer.click('#registrationSubmitBtn');
  await expect(ev.locator('.registration-list')).toBeVisible();
  await viewer.close();
  await page.reload();
  await expect(page.locator('#mainContent')).toBeVisible();
  await openAdmin(page);
  for (const [title, metric] of [
    ['Тест охвата expert', 'expand'],
    ['Тест охвата gl', 'link'],
    ['Учебное занятие', 'book'],
  ]) {
    const item = card(title);
    await expect(item.locator('[data-stat="view"] b')).toHaveText('1');
    await expect(item.locator('[data-stat="' + metric + '"] b')).toHaveText('1');
  }
  await page.selectOption('#engCampaign', String(announcementId));
  await expect(page.locator('.eng-item')).toHaveCount(1);
  await expect(page.locator('[data-stat="notice"] b')).toHaveText('1');
  await page.locator('[data-stat="view"]').click();
  await expect(page.locator('.eng-people tbody tr')).toHaveCount(1);
  await expect(page.locator('.eng-people tbody td').last()).toHaveText('1');
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page.locator('[data-close]')).toBeVisible();
  expect(await page.locator('.engagement').evaluate((el) => el.scrollWidth <= el.clientWidth + 2)).toBe(true);
});
