const { test, expect } = require('@playwright/test');

const { registerDirector } = require('./helpers/registration');

async function registerOrLogin(page) {
  await registerDirector(page);
}

test.describe('Critical smoke flows', () => {
  test('auth + directors/events render + register/cancel lifecycle', async ({ page }) => {
    await registerOrLogin(page);

    await page.click('#topNav button[data-tab="directors"]');
    await expect(page.locator('#directors.active')).toBeVisible();
    await expect(page.locator('#directorsList')).toBeVisible();
    await expect(page.locator('#directorsList .director-card').first()).toBeVisible();

    await page.click('#moreNavBtn');
    await page.click('#moreRow button[data-tab="events"]');
    await expect(page.locator('#events.active')).toBeVisible();
    await expect(page.locator('#eventsList')).toBeVisible();

    const eventTitle = 'E2E Smoke Event ' + Date.now();
    await page.fill('#eventTitle', eventTitle);
    await page.fill('#eventDate', '2026-07-01T10:00');
    await page.fill('#eventDesc', 'Critical smoke event');
    await page.fill('#eventMax', '5');
    await page.click('#createEventBtn');

    await expect(page.locator('#eventsList')).toContainText(eventTitle);

    const targetCard = page.locator('#eventsList .event-card').filter({ hasText: eventTitle }).first();
    await expect(targetCard).toBeVisible();

    const regButton = targetCard.locator('[data-action="reg"]');
    if (await regButton.isVisible().catch(() => false)) {
      await regButton.click();
      const modal = page.locator('.modal-overlay').last();
      await expect(modal.locator('#registrationForm')).toBeVisible();
      await modal.locator('#regParticipantSchool').fill('Smoke School');
      await modal.locator('#regParticipantPhone').fill('+7 (999) 000-10-10');
      await modal.locator('#regParticipantCity').fill('Moscow');
      await modal.locator('#registrationSubmitBtn').click();
      await expect(modal).toBeHidden();
      await expect(targetCard).toContainText('E2E Smoke Director');

      const cancelBtn = targetCard.locator('[data-action="cancel-reg"]').first();
      if (await cancelBtn.isVisible().catch(() => false)) {
        await cancelBtn.click();
        const confirmModal = page.locator('.modal-overlay').last();
        await expect(confirmModal.locator('[data-dialog-action="confirm"]')).toBeVisible();
        await confirmModal.locator('[data-dialog-action="confirm"]').click();
        await expect(confirmModal).toBeHidden();
      }
    }
  });
});
