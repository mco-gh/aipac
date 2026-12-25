const { test, expect } = require('@playwright/test');
const { button, openSite, table, people, row } = require('./helpers');

test('narrow the list, sort it by any column, and find it that way again', async ({ page }) => {
  await openSite(page);
  await expect(people(page).first()).toHaveText('Bradley Scott Schneider'); // most earmarked money
  await table(page).getByRole('button', { name: 'Member' }).click();
  await expect(people(page)).toHaveText(['Becca Balint', 'Danny K. Davis', 'Maggie Goodlander', 'Margaret Wood Hassan', 'Chris Pappas', 'Bernard Sanders', 'Bradley Scott Schneider', 'Jeanne Shaheen', 'Peter Welch']);
  await table(page).getByRole('button', { name: 'Member' }).click();
  await expect(people(page).first()).toHaveText('Peter Welch');

  await page.getByLabel('Only people with AIPAC money').check();
  await expect(people(page)).toHaveText(['Bradley Scott Schneider', 'Chris Pappas', 'Maggie Goodlander']);
  await page.getByRole('combobox', { name: 'Election cycle' }).selectOption('2021–22');
  await expect(people(page)).toHaveText(['Bradley Scott Schneider', 'Chris Pappas', 'Margaret Wood Hassan']);
  await expect(row(page, 'Margaret Wood Hassan')).toContainText('$111,837');
  await page.getByLabel('Chamber').selectOption('Senate');
  await expect(people(page)).toHaveText(['Margaret Wood Hassan']);
  await expect(page.getByText(/^1 member shown, 1 with AIPAC money in 2021–22/)).toBeVisible();
  await page.reload();
  await expect(people(page)).toHaveText(['Margaret Wood Hassan']);
  await page.getByLabel('Chamber').selectOption('All');
  await page.getByLabel('State').selectOption('IL');
  await expect(people(page)).toHaveText(['Bradley Scott Schneider']);
  await page.getByLabel('Party').selectOption('Republican');
  await expect(people(page)).toHaveCount(0);
});
