const { expect } = require('@playwright/test');
const path = require('path');

const FROZEN = path.join(__dirname, 'data');
const button = (page, name) => page.getByRole('button', { name, exact: true });

/**
 * Open the site on a frozen copy of twelve people's figures, taken on 24 December 2026.
 * The real data changes every night, and tests need numbers that stay put.
 */
async function openSite(page, at = '/') {
  await page.clock.setFixedTime(new Date('2026-12-25T09:00:00Z'));
  await page.context().route(/\/data\/(members|status)\.json/, (route) => route.fulfill({ path: path.join(FROZEN, new URL(route.request().url()).pathname.split('/').pop()) }));
  await page.route('https://unitedstates.github.io/**', (route) => route.abort()); // photos
  await page.goto(at);
}

const table = (page) => page.getByRole('table', { name: 'Members of Congress and candidates, and AIPAC money' });
/** The people listed, from the top. */
const people = (page) => table(page).getByRole('link');
const row = (page, name) => table(page).getByRole('row').filter({ hasText: name });

module.exports = { button, openSite, table, people, row, expect };
