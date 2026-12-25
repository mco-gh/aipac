const { test, expect } = require('@playwright/test');
const { openSite, people } = require('./helpers');

test.use({ serviceWorkers: 'allow' });

test('the last figures you saw can be read without a network', async ({ page, context }) => {
  // The real figures here: the offline copy is made by the browser itself.
  await page.goto('/');
  await expect(people(page).first()).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready); // the offline copy is saved
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('searchbox', { name: 'Find someone' }).fill('NH');
  await expect(people(page)).toHaveCount(4); // two in the House, two in the Senate
  await people(page).first().click();
  await expect(page.getByRole('heading', { name: 'Totals by election cycle' })).toBeVisible();
});
