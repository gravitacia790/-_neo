const { test, expect } = require('@playwright/test');
const { registerDirector } = require('./helpers/registration');

test('catalog, mentors and favorites use the same word search on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await registerDirector(page);
  const response = await page.request.get('/api/directors?q=' + encodeURIComponent('Громова'));
  expect(response.ok()).toBeTruthy();
  const target = (await response.json()).directors.find((director) => director.name.includes('Елена'));
  expect(target).toBeTruthy();
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'csrf');
  const added = await page.request.post(`/api/directors/${target.id}/favorite`, {
    headers: { 'X-CSRF-Token': csrf.value },
  });
  expect((await added.json()).isFavorite).toBe(true);

  for (const segment of ['all', 'mentors', 'favorites']) {
    await page.locator(`#directorSegments [data-segment="${segment}"]`).click();
    for (const q of [
      'Громова',
      'Химки',
      'Елена Громова',
      'Громова Елена',
      'Громова Химки',
      'Химки Громова',
      'Громова обсерватория',
    ]) {
      const path = segment === 'all' ? '/api/directors' : `/api/directors/${segment}`;
      const loaded = page.waitForResponse((res) => {
        const url = new URL(res.url());
        return url.pathname === path && url.searchParams.get('q') === q;
      });
      await page.locator('#directorSearchInput').fill(q);
      expect((await loaded).ok()).toBeTruthy();
      const card = page.locator(`#directorsList .director-card[data-id="${target.id}"]`);
      if (q.includes('обсерватория')) {
        await expect(page.locator('#directorsList .list-state')).toBeVisible();
        await expect(card).toHaveCount(0);
      } else {
        await expect(card).toBeVisible();
      }
    }
  }
});
