const { test, expect } = require('@playwright/test');
const { registerDirector } = require('./helpers/registration');

test('booking in the feed and cancelling in the calendar changes the same two points', async ({ page, request }) => {
  await registerDirector(page);
  const score = async () => (await (await page.request.get('/api/ratings/me')).json()).rating.totalScore;
  const original = await score();
  const start = await request.get('/');
  const csrf = (await request.storageState()).cookies.find((item) => item.name === 'csrf').value;
  expect(start.ok()).toBeTruthy();
  const headers = { 'X-CSRF-Token': csrf };
  const login = await request.post('/api/auth/login', {
    headers,
    data: { email: 'elena@school11.ru', password: 'demo1234' },
  });
  expect(login.ok()).toBeTruthy();
  const date = await page.evaluate(() => {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
  });
  const result = await request.post('/api/events', {
    headers,
    data: { title: 'Практикум по медиации', date: date + 'T23:59', description: 'Учебный пример', max: 5 },
  });
  expect(result.ok()).toBeTruthy();
  const { event } = await result.json();
  await page.click('#moreNavBtn');
  await page.click('#moreRow [data-tab="events"]');
  const card = page.locator('#eventsList .event-card[data-id="' + event.id + '"]');
  await expect(card).toContainText(/Опубликовано \d{2}\.\d{2}\.\d{4}, \d{2}:\d{2} МСК/);
  await card.locator('[data-action="reg"]').click();
  await page.fill('#regParticipantSchool', 'Учебная школа');
  await page.fill('#regParticipantPhone', '+79990000001');
  await page.fill('#regParticipantCity', 'Клин');
  await page.click('#registrationSubmitBtn');
  await expect(card).toContainText('Вы уже записаны');
  expect(await score()).toBe(original + 2);
  const [year, month, number] = date.split('-');
  const monthName = 'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ')[
    Number(month) - 1
  ];
  const shortDate = number + ' ' + monthName;
  await page.route('**/api/extras/calendar', (route) =>
    route.fulfill({
      json: {
        items: [
          { id: 'unknown', title: 'Без года', date: shortDate },
          { id: 'previous', title: 'Прошлый год', date: shortDate + ' ' + (Number(year) - 1) },
          { id: 'current', title: 'Текущий год', date: shortDate + ' ' + year },
        ],
      },
    })
  );
  await page.click('#topNav [data-tab="calendar"]');
  const day = page.locator('.cal-day[data-key="' + date + '"]');
  await day.click();
  await expect(page.locator('.cal-detail-card').filter({ hasText: 'Текущий год' })).toBeVisible();
  await expect(page.locator('.cal-detail-card').filter({ hasText: /Без года|Прошлый год/ })).toHaveCount(0);
  const detail = page.locator('.cal-detail-card').filter({ hasText: event.title });
  await expect(detail).toContainText('Вы уже записаны');
  await expect(detail).toContainText('Опубликовано');
  await detail.locator('.cal-cancel-btn').click();
  await page.locator('[data-dialog-action="confirm"]').click();
  await expect(detail).toHaveCount(0);
  expect(await score()).toBe(original);
  await day.click();
  await expect(detail.locator('.cal-register-btn')).toBeVisible();
});
