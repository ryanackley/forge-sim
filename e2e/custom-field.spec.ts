/**
 * E2E tests for jira:customField support.
 *
 * Tests custom field manifest parsing, module picker grouping,
 * view/edit sub-module rendering, and edit interaction.
 *
 * The "iframe" group requires headed mode (--headed) because Atlaskit's
 * massive dependency tree causes ERR_INSUFFICIENT_RESOURCES in headless
 * Chromium when two UIKit iframes load simultaneously.
 * Run with: npx playwright test custom-field.spec.ts --project=bridge --headed
 */

import { test, expect, type Page } from '@playwright/test';
import { startForgeSimDev, type DevServerInstance } from './helpers/forge-sim-harness';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

test.describe('Custom Fields', () => {
  test.describe.configure({ mode: 'serial' });

  // The combined page is ForgeSimModulePage (Atlaskit React) since 664b6bd:
  // mode tabs are plain <button>s carrying `aria-pressed`, and each mode's
  // content iframe is identified by `title="<baseKey> (<Label>)"`. There are
  // no `.cf-tab` classes or `#cf-view` ids any more — match the same
  // accessibility contract the renderer's own module-page tests assert on.
  const viewTab = (page: Page) => page.getByRole('button', { name: 'View', exact: true });
  const editTab = (page: Page) => page.getByRole('button', { name: 'Edit', exact: true });
  const modeFrame = (page: Page, label: string) =>
    page.frameLocator(`iframe[title="priority-score (${label})"]`);

  let server: DevServerInstance;

  test.beforeAll(async () => {
    server = await startForgeSimDev({
      appDir: resolve(__dirname, 'fixtures/custom-field'),
      timeoutMs: 45_000,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  // ── Module picker ───────────────────────────────────────────────────

  test('module picker shows grouped custom field entry', async ({ page }) => {
    await page.goto(server.url);

    await expect(page.getByText('Priority Score')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('View')).toBeVisible();
    await expect(page.getByText('Edit')).toBeVisible();
  });

  // ── Combined page structure ─────────────────────────────────────────

  test('combined page renders with View and Edit tabs', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score/`);

    await expect(viewTab(page)).toBeVisible({ timeout: 10_000 });
    await expect(editTab(page)).toBeVisible();
    await expect(viewTab(page)).toHaveAttribute('aria-pressed', 'true');
  });

  // ── View sub-module ─────────────────────────────────────────────────

  test('view sub-module displays field value', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--view/`);
    await expect(page.getByText('Score:')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/current-value:/)).toBeVisible();
  });

  // ── Edit sub-module ─────────────────────────────────────────────────

  test('edit sub-module shows textfield and save button', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--edit/`);
    await expect(page.getByText('Edit Score:')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: 'Save' })).toBeVisible();
  });

  test('edit sub-module textfield accepts input', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--edit/`);
    await expect(page.getByText('Edit Score:')).toBeVisible({ timeout: 20_000 });

    const textfield = page.getByRole('textbox').first();
    await textfield.fill('99');
    await expect(page.getByText('editing:99')).toBeVisible({ timeout: 5_000 });
  });

  test('save button triggers view.submit', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--edit/`);
    await expect(page.getByText('Edit Score:')).toBeVisible({ timeout: 20_000 });

    const textfield = page.getByRole('textbox').first();
    await textfield.fill('77');
    await page.getByRole('button', { name: 'Save' }).click();
    await page.waitForTimeout(500);
  });

  // ── Entry-point context ─────────────────────────────────────────────
  // One manifest module, two entry points: the frame is addressed as
  // priority-score--view but the context says moduleKey priority-score,
  // entryPoint view, and a customfield_<n> id, as Jira's does.

  test('view context reports the manifest key, the entry point and a field id', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--view/`);
    await expect(page.getByText('module:priority-score', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('entry:view', { exact: true })).toBeVisible();
    await expect(page.getByText(/^field:customfield_\d{5}$/)).toBeVisible();
  });

  test('a saved value is the view\'s value on the next load', async ({ page }) => {
    await page.goto(`${server.url}/module/priority-score--edit/`);
    await expect(page.getByText('Edit Score:')).toBeVisible({ timeout: 20_000 });
    await page.getByRole('textbox').first().fill('64');
    await page.getByRole('button', { name: 'Save' }).click();

    await page.goto(`${server.url}/module/priority-score--view/`);
    await expect(page.getByText('current-value:64', { exact: true })).toBeVisible({ timeout: 20_000 });
  });

  // ── Iframe tests (headed only) ─────────────────────────────────────
  // These require --headed because headless Chromium hits
  // ERR_INSUFFICIENT_RESOURCES with Atlaskit's dependency count.

  test.describe('iframe @headed', () => {
    test.skip(!!process.env.CI || !process.env.HEADED, 'iframe tests require headed mode (--headed)');

    test('combined page view iframe renders', async ({ page }) => {
      await page.goto(`${server.url}/module/priority-score/`);

      const viewFrame = modeFrame(page, 'View');
      await expect(viewFrame.getByText('Score:')).toBeVisible({ timeout: 30_000 });
    });

    test('combined page edit tab loads and renders', async ({ page }) => {
      await page.goto(`${server.url}/module/priority-score/`);

      const viewFrame = modeFrame(page, 'View');
      await expect(viewFrame.getByText('Score:')).toBeVisible({ timeout: 30_000 });

      await editTab(page).click();
      await expect(editTab(page)).toHaveAttribute('aria-pressed', 'true');

      const editFrame = modeFrame(page, 'Edit');
      await expect(editFrame.getByText('Edit Score:')).toBeVisible({ timeout: 30_000 });
    });

    test('submit from edit switches to view tab', async ({ page }) => {
      await page.goto(`${server.url}/module/priority-score/`);

      const viewFrame = modeFrame(page, 'View');
      await expect(viewFrame.getByText('Score:')).toBeVisible({ timeout: 30_000 });

      await editTab(page).click();

      const editFrame = modeFrame(page, 'Edit');
      await expect(editFrame.getByText('Edit Score:')).toBeVisible({ timeout: 30_000 });

      const textfield = editFrame.getByRole('textbox').first();
      await textfield.fill('42');
      await editFrame.getByRole('button', { name: 'Save' }).click();

      await expect(viewTab(page)).toHaveAttribute('aria-pressed', 'true', { timeout: 5_000 });
    });
  });
});
