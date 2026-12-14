const { test, expect } = require('@playwright/test');

async function login(page, email) {
  await page.goto('/');
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'csrf').value;
  const response = await page.request.post('/api/auth/login', {
    headers: { 'X-CSRF-Token': csrf },
    data: { email, password: 'demo1234' },
  });
  expect(response.ok()).toBeTruthy();
  const { user } = await response.json();
  await page.evaluate((value) => localStorage.setItem('currentUser', JSON.stringify(value)), user);
  await page.goto('/#notifications');
  await page.reload();
  await expect(page.locator('#notifDropdown')).toBeVisible();
  return { user, headers: { 'X-CSRF-Token': csrf } };
}

test('contact request is visible live on mobile and can be approved from the notification', async ({ browser }) => {
  const recipientContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const requesterContext = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const recipient = await recipientContext.newPage();
    const requester = await requesterContext.newPage();
    const owner = await login(recipient, 'elena@school11.ru');
    const colleague = await login(requester, 'anna@school3.ru');
    const before = await requester.request.get('/api/directors/' + owner.user.id);
    expect((await before.json()).director.phone).toBeNull();
    const request = await requester.request.post('/api/phone-visibility-requests/' + owner.user.id, {
      headers: colleague.headers,
      data: {},
    });
    expect(request.ok()).toBeTruthy();
    const { requestId } = await request.json();
    const approve = recipient.locator('[data-notification-action="approved"][data-request-id="' + requestId + '"]');
    await expect(approve).toBeVisible();
    await expect(recipient.locator('#notifDropdown [data-push-status]')).toContainText('не настроены на сервере');
    await recipient.screenshot({ path: 'test-results/mobile-contact-notification.png' });
    await approve.click();
    await expect(recipient.locator('#notifList')).toContainText('Номер разрешён');
    const after = await requester.request.get('/api/directors/' + owner.user.id);
    expect((await after.json()).director.phone).toBeTruthy();
    await recipient.goto('/#events');
    await expect(recipient.locator('#events.active')).toBeVisible();
    await expect(recipient.locator('#notifDropdown')).toBeHidden();
  } finally {
    await recipientContext.close();
    await requesterContext.close();
  }
});

test('iPhone browser explains how to enable Home Screen notifications', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
  });
  try {
    const page = await context.newPage();
    await login(page, 'dmitry@licey10.ru');
    await expect(page.locator('#notifDropdown [data-push-status]')).toContainText('На экран Домой');
    await expect(page.locator('#notifDropdown [data-enable-push]')).toBeHidden();
    await page.screenshot({ path: 'test-results/iphone-push-instructions.png' });
  } finally {
    await context.close();
  }
});

test('event notification opens registration for the exact event and can be removed without cancelling participation', async ({
  browser,
}) => {
  const authorContext = await browser.newContext({ serviceWorkers: 'block' });
  const memberContext = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  try {
    const author = await authorContext.newPage();
    const member = await memberContext.newPage();
    const owner = await login(author, 'elena@school11.ru');
    const attendee = await login(member, 'dmitry@licey10.ru');
    const title = 'Регистрация из колокольчика ' + Date.now();
    const created = await author.request.post('/api/events', {
      headers: owner.headers,
      data: { title, date: '2099-03-01T10:00', description: 'Проверка уведомления', max: 20 },
    });
    expect(created.ok()).toBeTruthy();
    const { event } = await created.json();
    for (let index = 0; index < 21; index++) {
      const newer = await author.request.post('/api/events', {
        headers: owner.headers,
        data: {
          title: 'Более новое мероприятие ' + index,
          date: '2099-02-02T10:00',
          description: 'Проверка перехода за пределы первой страницы',
          max: 20,
        },
      });
      expect(newer.ok()).toBeTruthy();
    }
    const firstPage = await (await member.request.get('/api/events')).json();
    expect(firstPage.events.some((item) => item.id === event.id)).toBe(false);
    const notices = await (await member.request.get('/api/notifications')).json();
    const notice = notices.items.find((item) => item.type === 'event_created' && Number(item.entity_id) === event.id);
    expect(notice).toBeTruthy();
    const item = member.locator('.notif-item[data-id="' + notice.id + '"]');
    await expect(item).toContainText(event.creator);
    await expect(item.locator('.notif-open')).toBeVisible();
    await expect(item.locator('.notif-link-label')).toHaveText('Перейти к регистрации');
    await item.scrollIntoViewIfNeeded();
    await member.screenshot({ path: 'test-results/mobile-event-notification.png' });
    await item.locator('.notif-open').click();
    const form = member.locator('#registrationForm');
    await expect(form).toBeVisible();
    await expect(form.locator('.registration-event-title')).toHaveText(title);
    await form.locator('#regParticipantPhone').fill('+79990000000');
    await form.locator('#regParticipantSchool').fill('Школа участника');
    await form.locator('#regParticipantCity').fill('Москва');
    await form.locator('#registrationSubmitBtn').click();
    await expect(form).toBeHidden();
    await expect(member.locator('.event-card[data-id="' + event.id + '"]')).toBeVisible();
    await member.locator('#notifBell').click();
    await expect(item).toBeVisible();
    await item.locator('[data-delete-notification]').click();
    await expect(item).toHaveCount(0);
    const details = await (await member.request.get('/api/events/' + event.id)).json();
    expect(details.event.registrations.some((reg) => reg.registeredBy === attendee.user.id)).toBe(true);
    await member.goto('/#events/' + event.id + '/register');
    await expect(member.locator('.event-card[data-id="' + event.id + '"]')).toContainText('Вы уже записаны');
    await expect(member.locator('#registrationForm')).toHaveCount(0);
    const more = member.locator('#eventsList [data-action="more-events"]');
    await expect(more).toBeVisible();
    await more.click();
    await expect(more).toHaveCount(0);
    await expect(member.locator('#eventsList .event-card')).toHaveCount(firstPage.pagination.total);
    await expect(member.locator('.event-card[data-id="' + event.id + '"]')).toHaveCount(1);
    const full = await author.request.put('/api/events/' + event.id, {
      headers: owner.headers,
      data: { title, date: '2099-03-01T10:00', description: 'Мест больше нет', max: 1, status: 'published' },
    });
    expect(full.ok()).toBeTruthy();
    await member.goto('/#events/' + event.id + '/register');
    await expect(member.locator('.toast').filter({ hasText: 'Регистрация на это мероприятие закрыта' })).toBeVisible();
    await expect(member.locator('#registrationForm')).toHaveCount(0);
    expect((await author.request.delete('/api/events/' + event.id, { headers: owner.headers })).ok()).toBeTruthy();
    await member.goto('/#events/' + event.id + '/register');
    await expect(member.locator('.toast').filter({ hasText: 'Мероприятие недоступно: оно удалено' })).toBeVisible();
    await expect(member.locator('#registrationForm')).toHaveCount(0);
  } finally {
    await authorContext.close();
    await memberContext.close();
  }
});

test('clearing read notifications keeps unanswered contact requests and the event', async ({ browser }) => {
  const authorContext = await browser.newContext({ serviceWorkers: 'block' });
  const memberContext = await browser.newContext({ viewport: { width: 320, height: 740 }, serviceWorkers: 'block' });
  try {
    const author = await authorContext.newPage();
    const member = await memberContext.newPage();
    const owner = await login(author, 'dmitry@licey10.ru');
    const recipient = await login(member, 'anna@school3.ru');
    const created = await author.request.post('/api/events', {
      headers: owner.headers,
      data: {
        title: 'Очистка колокольчика',
        date: '2027-03-01T10:00',
        description: 'Мероприятие сохраняется',
        max: 20,
      },
    });
    const { event } = await created.json();
    const contact = await author.request.post('/api/phone-visibility-requests/' + recipient.user.id, {
      headers: owner.headers,
      data: {},
    });
    expect(contact.ok()).toBeTruthy();
    const { requestId } = await contact.json();
    const pending = member
      .locator('.notif-item')
      .filter({ has: member.locator('[data-request-id="' + requestId + '"]') });
    await expect(pending).toBeVisible();
    await expect(pending.locator('[data-delete-notification]')).toHaveCount(0);
    await member.locator('#notifMarkAllRead').click();
    await expect(member.locator('#notifDeleteRead')).toBeEnabled();
    await member.locator('#notifDeleteRead').click();
    await member.locator('[data-dialog-action="confirm"]').click();
    await expect(member.locator('#notifDropdown')).toBeVisible();
    await expect(pending).toBeVisible();
    const notices = await (await member.request.get('/api/notifications')).json();
    expect(notices.items.some((item) => item.type === 'event_created' && Number(item.entity_id) === event.id)).toBe(
      false
    );
    expect((await member.request.get('/api/events/' + event.id)).ok()).toBeTruthy();
    await member.screenshot({ path: 'test-results/mobile-notifications-cleaned.png' });
  } finally {
    await authorContext.close();
    await memberContext.close();
  }
});
