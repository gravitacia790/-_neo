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
