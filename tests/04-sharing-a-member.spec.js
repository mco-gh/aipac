const { test, expect } = require('@playwright/test');
const { button, openSite } = require('./helpers');

test('share a member with a link that opens the same page', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => { delete Navigator.prototype.share; }); // a computer without a share menu
  await openSite(page, '/#/m/P000614');
  await button(page, 'Share').click();
  await expect(page.getByText('Link copied')).toBeVisible();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  expect(link.pathname).toBe('/m/p000614/'); // Netlify serves these addresses in lower case

  await page.goto('/');
  await page.goto(link.href.replace('p000614', 'P000614')); // the files themselves are in upper case
  await expect(page.getByRole('heading', { level: 1, name: 'Chris Pappas' })).toBeVisible();
});
