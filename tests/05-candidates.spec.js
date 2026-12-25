const { test, expect } = require('@playwright/test');
const { openSite, people, row } = require('./helpers');

test('candidates who aren’t in Congress can be shown, alone or with the members', async ({ page }) => {
  await openSite(page);
  const show = page.getByLabel('Show', { exact: true });
  await show.selectOption('Other candidates');
  await expect(people(page)).toHaveCount(3);
  await expect(row(page, 'Ed Gallrein')).toContainText('R, KY-4 · House candidate, 2026');
  await expect(row(page, 'Ed Gallrein')).toContainText('$579,316');
  await expect(row(page, 'Katherine M. Abughazaleh')).toContainText('$181,254all via other PACs');
  await show.selectOption('Everyone');
  await expect(page.getByText(/^12 people shown/)).toBeVisible();
  await people(page).filter({ hasText: 'Ed Gallrein' }).click();
  await expect(page.getByText('Republican · KY-4 · House candidate, 2026 · not a current member of Congress')).toBeVisible();
});
