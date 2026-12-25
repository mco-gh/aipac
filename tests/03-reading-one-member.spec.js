const { test, expect } = require('@playwright/test');
const { openSite, people } = require('./helpers');

test('a member’s page gives the totals, and every entry with its source', async ({ page }) => {
  await openSite(page);
  await people(page).filter({ hasText: 'Chris Pappas' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Chris Pappas' })).toBeVisible();
  await expect(page).toHaveTitle('Chris Pappas · AIPAC Money in Congress');
  const totals = page.getByRole('table', { name: 'Totals by election cycle' });
  // Given, earmarked, spent for, spent against. The super PAC column includes money that went through others.
  await expect(totals.getByRole('row', { name: /^2023–24/ })).toContainText(/\$10,000\s*\$325,403/);
  await expect(totals.getByRole('row', { name: /^2025–26/ })).toContainText('$1,393all via other PACs');
  await expect(totals.getByRole('row', { name: /^All cycles/ })).toContainText(/\$24,200\s*\$649,363/);

  await expect(page.getByText(/^33 entries, newest first\./)).toBeVisible();
  const entry = page.getByRole('listitem').filter({ hasText: '133 earmarked gifts passed on by AIPAC PAC to Chris Pappas For Senate' });
  await expect(entry).toContainText('$218,779');
  await expect(entry).toContainText('Mar 1–31, 2025 report');
  await expect(entry.getByRole('link')).toHaveAttribute('href', 'https://docquery.fec.gov/cgi-bin/forms/C00797670/1903077/sb/23');

  await page.getByRole('link', { name: '← All members' }).filter({ visible: true }).click();
  await expect(people(page)).toHaveCount(9);
});

test('a member with nothing reported says so', async ({ page }) => {
  await openSite(page, '/#/m/S000033');
  await expect(page.getByRole('heading', { level: 1, name: 'Bernard Sanders' })).toBeVisible();
  await expect(page.getByText(/^No AIPAC PAC contributions, earmarks or United Democracy Project spending was reported/)).toBeVisible();
});
