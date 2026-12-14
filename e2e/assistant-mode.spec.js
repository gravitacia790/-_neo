const { test, expect } = require('@playwright/test');
const { registerDirector } = require('./helpers/registration');

test('director controls individual AI permissions from the mobile profile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await registerDirector(page);
  let active = false;
  const writes = [];
  await page.route('**/api/ai/permissions', (route) =>
    route.fulfill({
      json: {
        version: 'test',
        revision: 'test:sample',
        terms: 'Учебные условия',
        items: [
          { purpose: 'advice', title: 'Советы', description: 'Вопрос', available: true, active, stored: active },
          { purpose: 'index', title: 'Участие в подборе', description: 'Опыт', available: false },
        ],
      },
    })
  );
  await page.route('**/api/ai/permissions/advice', (route) => {
    active = route.request().method() === 'POST';
    writes.push(active ? route.request().postDataJSON() : 'revoke');
    return route.fulfill({ status: 204 });
  });
  await page.locator('#directorSegments [data-segment="ai"]').click();
  await expect(page.locator('.ai-history-actions button')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Разрешения' })).toHaveCount(0);
  await page.locator('#mobileMoreBtn').click();
  await page.locator('#moreSheet [data-tab="profile"]').click();
  await page.locator('#uniqueExperience').fill('Сохранить черновик');
  const settings = page.locator('#profile .ai-permissions');
  await settings.locator('summary').click();
  await expect(settings).toContainText('Учебные условия');
  await expect(settings.getByRole('checkbox')).toHaveCount(1);
  const allow = settings.getByRole('button', { name: 'Разрешить' });
  await expect(allow).toBeDisabled();
  await settings.getByRole('checkbox').check();
  await allow.click();
  await settings.getByRole('button', { name: 'Отозвать разрешение' }).click();
  await expect(settings).toContainText('Разрешение отозвано');
  await settings.locator('summary').click();
  await expect(page.locator('#uniqueExperience')).toHaveValue('Сохранить черновик');
  expect(writes).toEqual([{ revision: 'test:sample', accepted: true }, 'revoke']);
});

test('advice alone needs no mode selector and still sends in one click', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await registerDirector(page);
  await page.route('**/api/ai/conversations', (route) =>
    route.fulfill({ json: { conversations: [], adviceOnly: true } })
  );
  const modes = [];
  await page.route('**/api/ai/chat', (route) => {
    modes.push(route.request().postDataJSON().mode);
    return route.fulfill({ json: { message: { content: 'Совет готов' }, matches: [] } });
  });
  await page.locator('#directorSegments [data-segment="ai"]').click();
  const messages = page.locator('#aiAssistantMessages');
  await expect(messages).toContainText('Опишите ситуацию');
  await expect(messages).not.toContainText('найти коллегу');
  await expect(page.locator('.ai-modes')).toBeHidden();
  await page.locator('#aiAssistantInput').fill('Составь план совещания');
  await page.locator('#aiAssistantForm button').click();
  await expect(messages).toContainText('Совет готов');
  expect(modes).toEqual(['advice']);
});

test('assistant sends the selected mode on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await registerDirector(page);
  const modes = [];
  await page.route('**/api/ai/chat', (route) => {
    const { mode } = route.request().postDataJSON();
    modes.push(mode);
    return route.fulfill({
      json: { message: { content: mode === 'search' ? 'Нет подтверждения' : 'Совет готов' }, matches: [] },
    });
  });
  await page.locator('#directorSegments [data-segment="ai"]').click();
  const input = page.locator('#aiAssistantInput');
  const send = page.locator('#aiAssistantForm button');
  await input.fill('Не ищи коллег, просто составь план');
  await send.click();
  await expect(page.locator('#aiAssistantMessages')).toContainText('Совет готов');
  expect(modes).toEqual(['advice']);
  await expect(page.getByRole('button', { name: /что отправляется в яндекс/i })).toHaveCount(0);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Найти коллегу' }).check();
  await input.fill('Кто?');
  await send.click();
  await expect(input).toHaveValue('Кто?');
  await input.fill('Кто запускал школьную обсерваторию?');
  await send.click();
  await expect(page.locator('#aiAssistantMessages')).toContainText('Нет подтверждения');
  await expect(page.locator('#aiAssistantMessages .director-card')).toHaveCount(0);
  expect(modes).toEqual(['advice', 'search']);
});

test('earlier AI cards still open and toggle only once after a second search', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await registerDirector(page);
  let id = 100;
  let toggles = 0;
  await page.route('**/api/ai/chat', (route) => {
    id++;
    const director = {
      id,
      name: 'Коллега ' + id,
      city: 'Клин',
      school: 'Учебная школа',
      isFavorite: false,
      schoolExperience: 'Инженерные классы',
      uniqueExperience: 'Медиация',
    };
    return route.fulfill({
      json: { message: { content: 'Есть совпадение' }, matches: [{ director, reason: 'Реализованный опыт' }] },
    });
  });
  await page.route('**/api/directors/101/favorite', (route) => {
    toggles++;
    return route.fulfill({ json: { isFavorite: true } });
  });
  await page.locator('#directorSegments [data-segment="ai"]').click();
  await page.getByRole('radio', { name: 'Найти коллегу' }).check();
  const cards = page.locator('#aiAssistantMessages .director-card');
  for (const topic of ['Школьная медиация', 'Инженерные классы']) {
    await page.locator('#aiAssistantInput').fill(topic);
    await page.locator('#aiAssistantForm button').click();
    await expect(cards.last()).toContainText('Коллега ' + (topic === 'Школьная медиация' ? 101 : 102));
  }
  await expect(cards).toHaveCount(2);
  await expect(cards.first().getByText('Личный опыт директора')).toBeVisible();
  await expect(cards.first().getByText('Опыт школы')).toBeVisible();
  await expect(cards.locator('.favorite-note')).toHaveCount(0);
  await cards.first().locator('.favorite-btn').click();
  await expect(cards.first().locator('.favorite-btn')).toHaveAttribute('aria-pressed', 'true');
  await cards.first().locator('.contact-btn').click();
  await expect(page.locator('.contact-actions-modal')).toHaveCount(1);
  expect(toggles).toBe(1);
});

test('first visit links to experience and failed advice stays in the same conversation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await registerDirector(page);
  await page.getByRole('button', { name: 'Поделиться опытом' }).click();
  await expect(page.locator('#uniqueExperience')).toBeFocused();
  await page.reload();
  await expect(page.locator('#directors.active .director-card').first()).toBeVisible();
  await expect(page.locator('#experienceStart')).toBeHidden();
  const ids = [];
  await page.route('**/api/ai/chat', (route) => {
    ids.push(route.request().postDataJSON().conversationId);
    if (ids.length === 1) return route.fulfill({ status: 503, json: { error: 'Временный сбой', conversationId: 42 } });
    return route.fulfill({ json: { message: { content: 'Ответ получен' }, matches: [] } });
  });
  await page.locator('#directorSegments [data-segment="ai"]').click();
  const input = page.locator('#aiAssistantInput');
  const send = page.locator('#aiAssistantForm button');
  const question = 'Как организовать практикум?';
  await input.fill(question);
  await send.click();
  await expect(page.locator('#aiAssistantConversation')).toHaveValue('42');
  await expect(input).toHaveValue(question);
  await send.click();
  await expect(page.locator('#aiAssistantMessages')).toContainText('Ответ получен');
  await expect(page.locator('.ai-assistant-message--user')).toHaveCount(1);
  expect(ids).toEqual([null, 42]);
});
test('first visit can start a search with both sources visible', async ({ page }) => {
  await registerDirector(page);
  await page.locator('#experienceStart [data-start="find"]').click();
  await expect(page.locator('#directorSearchInput')).toBeFocused();
  await expect(page.locator('#directorsList')).toContainText('Личный опыт директора');
  await expect(page.locator('#directorsList')).toContainText('Опыт школы');
});
