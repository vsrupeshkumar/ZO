import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { toCase } from '../../src/replay/engine/case';
import { automationFor } from '../../src/replay/engine/handlers';
import { SAMPLES } from '../../src/replay/engine/samples';

const WRONG = '3 expected. 3 created. 1 repeated. 1 missing.';
const RIGHT = '3 expected. 3 created. All right.';
const says = (page: Page, words: string) => expect(page.locator('h1')).toHaveText(words);
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();
const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto('/');
  await says(page, WRONG);
});
test.afterEach(() => expect(errors).toEqual([]));

test('from the incident to a test that catches it', async ({ page }) => {
  await expect(page.getByText('Both had the same key: Order O-41, Day received 2027-01-13.')).toBeVisible();
  await press(page, 'Reproduce it');
  await expect(page.getByText('1 of 4 handled')).toBeVisible();
  await expect(page.getByText('4 of 4 handled')).toBeVisible();
  await says(page, WRONG);

  await tab(page, 'Compare a correction');
  await press(page, 'The same request');
  await press(page, 'Two requests');
  // The parcel alone looks like enough until M-04 comes up.
  const panel = page.getByRole('tabpanel');
  await expect(panel.locator('.message').last()).toContainText('O-42 / 01');
  await press(page, 'Two requests');
  await press(page, 'Use this key');
  await says(page, RIGHT);

  await tab(page, 'Other orders');
  await expect(panel.locator('h2')).toHaveText('Right in all 24 orders');
  await tab(page, 'Save as test');
  await expect(panel.locator('.proof .verdict')).toHaveText(['Test fails', 'Test passes', 'Test fails']);
  const [file] = await Promise.all([page.waitForEvent('download'), press(page, 'Download the test')]);
  expect(readFileSync(await file.path(), 'utf8')).toBe(
    readFileSync('docs/replay/example/dispatch.test.mjs', 'utf8'),
  );
});

test('other orders, and one of them opened', async ({ page }) => {
  await tab(page, 'Other orders');
  const panel = page.getByRole('tabpanel');
  await expect(panel.locator('h2')).toHaveText('Wrong in 12 of 24 orders');
  await panel.getByRole('checkbox').check();
  await expect(panel.locator('h2')).toHaveText('Wrong in 4 of 12 orders');
  await panel.getByRole('button', { name: 'M-01 M-03 M-02 M-04' }).click();
  await says(page, RIGHT);
});

test('messages can be changed, made fewer and put back', async ({ page }) => {
  await page.getByText('Change the messages').click();
  await page.getByLabel('M-01 received').fill('2027-01-13T00:00:01');
  await says(page, '3 expected. 2 created. 1 missing.');
  await press(page, 'Reset');
  await says(page, WRONG);
  await press(page, 'Add a message for a new parcel');
  await says(page, '4 expected. 3 created. 1 repeated. 2 missing.');
  await press(page, 'Reset');
  await press(page, 'Keep only these messages');
  await says(page, '1 expected. 2 created. 1 repeated.');
});

test('every incident opens in every tab', async ({ page }) => {
  for (const name of Object.keys(SAMPLES)) {
    await page.getByLabel('Incident').selectOption(name);
    for (const t of ['Smallest example', 'Compare a correction', 'Other orders', 'Save as test']) {
      await tab(page, t);
      await expect(page.getByRole('tabpanel')).not.toBeEmpty();
    }
  }
});

test('files: a case, a run read from CRM, and one that is neither', async ({ page }) => {
  const w = SAMPLES.warehouse!;
  const give = (name: string, value: unknown) =>
    page
      .locator('input[type=file]')
      .setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });
  await give('bad.json', { a: 1 });
  await expect(page.getByRole('alert')).toContainText('bad.json was not opened.');
  await give('case.json', toCase(w, ['order'], ['order', 'parcel']));
  await says(page, '3 expected. 2 created. 1 missing.');
  const { effects } = automationFor(['order', 'day'], w.mapping).run(w.deliveries, w.mapping);
  await give('run.json', {
    format: 'contextcourt-replay-run/1',
    run: 'RUN-1',
    readAt: '2027-01-13T01:00:00.000Z',
    complete: true,
    waiting: [],
    made: effects,
    ...w,
  });
  await says(page, WRONG);
  await expect(page.getByText('Observed in CRM: run RUN-1')).toBeVisible();
  await expect(page.getByText('one dispatch for each order and day received makes')).toBeVisible();
});

test('on a phone, and with the keyboard alone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const t of ['Smallest example', 'Compare a correction', 'Other orders', 'Save as test']) {
    await tab(page, t);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(
      0,
    );
  }
  await page.getByRole('tab', { name: 'Save as test' }).press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Smallest example' })).toBeFocused();
  await expect(page.locator('#panel h2')).toHaveText('2 of 4 messages are enough to see it');
  const row = page.getByRole('button', { name: /O-41 \/ 01/ }).first();
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Why O-41 / 01 has 2' })).toBeVisible();
});
