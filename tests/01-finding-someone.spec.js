const { test, expect } = require('@playwright/test');
const { openSite, people, row } = require('./helpers');

test('find a member by name, or by your zip code', async ({ page }) => {
  await openSite(page);
  await expect(page.getByText(/^9 members shown, 3 with AIPAC money in 2025–26/)).toBeVisible();
  const find = page.getByRole('searchbox', { name: 'Find someone' });
  await find.fill('pappas');
  await expect(people(page)).toHaveText(['Chris Pappas']);
  await expect(row(page, 'Chris Pappas')).toContainText('D, NH-1 · House');
  await expect(row(page, 'Chris Pappas')).toContainText('$221,279');

  await find.fill('03301'); // Concord: its House member, and the state's two senators
  await expect(page.getByText(/^Zip code 03301 is in NH-2/)).toBeVisible();
  await expect(people(page)).toHaveCount(3);
  await expect.poll(async () => (await people(page).allTextContents()).sort()).toEqual(['Jeanne Shaheen', 'Maggie Goodlander', 'Margaret Wood Hassan']);
  await find.fill('00000');
  await expect(page.getByText(/^Zip code 00000 isn't in the Census Bureau's list/)).toBeVisible();
  await expect(people(page)).toHaveCount(0);
});
