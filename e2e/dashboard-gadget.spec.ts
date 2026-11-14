/**
 * E2E tests for jira:dashboardGadget in `forge-sim dev`: the view and edit
 * frames, the edit view's submit becoming `gadgetConfiguration`, and the
 * gear menu's refresh buttons (Jira reloads a gadget on the default
 * behaviour; one with `refreshable: false` gets
 * JIRA_DASHBOARD_GADGET_REFRESH instead).
 *
 * The frames are opened top-level, one per page: two UI Kit iframes loading
 * at once exhaust headless Chromium (see custom-field.spec.ts).
 */

import { test, expect, type Page } from '@playwright/test';
import { startForgeSimDev, type DevServerInstance } from './helpers/forge-sim-harness';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

test.describe('Dashboard gadgets', () => {
  test.describe.configure({ mode: 'serial' });

  let server: DevServerInstance;

  test.beforeAll(async () => {
    server = await startForgeSimDev({
      appDir: resolve(__dirname, 'fixtures/dashboard-gadget'),
      timeoutMs: 45_000,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  const openGear = async (page: Page) => {
    await page.getByRole('button', { name: 'forge-sim settings' }).click();
    await expect(page.getByRole('button', { name: 'Refresh gadget' })).toBeVisible();
  };

  test('the picker lists the gadget with an edit view as one module and the flat one by its key', async ({ page }) => {
    await page.goto(server.url);
    await expect(page.locator('a[href="/module/stats/"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('a[href="/module/clock/"]')).toBeVisible();
  });

  test('the combined page has View and Edit tabs and the refresh buttons in its gear', async ({ page }) => {
    await page.goto(`${server.url}/module/stats/`);
    await expect(page.getByRole('button', { name: 'View', exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
    await expect(page.getByText('Dashboard Gadget', { exact: true })).toBeVisible();
    await openGear(page);
    await expect(page.getByRole('button', { name: 'Refresh dashboard' })).toBeVisible();
  });

  test('the view frame gets the gadget keys and no entryPoint', async ({ page }) => {
    await page.goto(`${server.url}/module/stats--view/`);
    await expect(page.getByText('mode:view', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('moduleKey:stats', { exact: true })).toBeVisible();
    await expect(page.getByText('entryPoint:undefined', { exact: true })).toBeVisible();
    await expect(page.getByText('config:{}', { exact: true })).toBeVisible();
    await expect(page.getByText(/^ids:10000\/\d{5}$/)).toBeVisible();
  });

  test('the edit frame renders the edit branch of the same resource', async ({ page }) => {
    await page.goto(`${server.url}/module/stats--edit/`);
    await expect(page.getByText('mode:edit', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('moduleKey:stats', { exact: true })).toBeVisible();
    await expect(page.getByText('entryPoint:edit', { exact: true })).toBeVisible();
  });

  test('refreshable: false — the refresh buttons deliver the event and the frame stays mounted', async ({ page }) => {
    await page.goto(`${server.url}/module/stats--view/`);
    await expect(page.getByText('refreshes:[]', { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => { (window as any).__stillMounted = true; });

    await openGear(page);
    await page.getByRole('button', { name: 'Refresh gadget' }).click();
    await expect(page.getByText(/^refreshes:\[\{"origin":"gadget","gadgetId":"\d{5}"\}\]$/)).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: 'Refresh dashboard' }).click();
    await expect(page.getByText(/^refreshes:\[\{"origin":"gadget","gadgetId":"\d{5}"\},\{"origin":"dashboard"\}\]$/))
      .toBeVisible({ timeout: 10_000 });
    expect(await page.evaluate(() => (window as any).__stillMounted)).toBe(true);
  });

  test('the default behaviour — the gadget\'s refresh button reloads the frame', async ({ page }) => {
    await page.goto(`${server.url}/module/clock/`);
    await expect(page.getByText('refreshes:[]', { exact: true })).toBeVisible({ timeout: 20_000 });
    await page.evaluate(() => { (window as any).__beforeReload = true; });

    await openGear(page);
    await page.getByRole('button', { name: 'Refresh gadget' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__beforeReload ?? null), { timeout: 15_000 }).toBeNull();
    await expect(page.getByText('refreshes:[]', { exact: true })).toBeVisible({ timeout: 20_000 });
  });

  test('the edit view\'s submit is the configuration the view is served next', async ({ page }) => {
    await page.goto(`${server.url}/module/stats--edit/`);
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    await page.goto(`${server.url}/module/stats--view/`);
    await expect(page.getByText('config:{"jql":"project = X","refresh":15}', { exact: true })).toBeVisible({ timeout: 20_000 });
  });
});
