/**
 * Visual regression tests for UIKit 2 component rendering.
 *
 * Uses the kitchen-sink app (e2e/fixtures/kitchen-sink) which renders every
 * UIKit 2 component on a single page. forge-sim dev serves it, then
 * Playwright screenshots each section and compares against baselines.
 *
 * Baselines are stored in e2e/kitchen-sink-visual.e2e.ts-snapshots/.
 * To update baselines: npm run test:e2e -- --update-snapshots
 *
 * Sections:
 *   1. Typography          8. Navigation       15. Atlassian Tiles
 *   2. Buttons             9. Overlays         16. Files
 *   3. Form Controls      10. Charts
 *   4. Display            11. Users
 *   5. Feedback           12. Editors
 *   6. Layout             13. ADF Renderer
 *   7. Data               14. Product Context
 */

import { test, expect } from '@playwright/test';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startForgeSimDev, type DevServerInstance } from './helpers/forge-sim-harness';

const __dirname = dirname(fileURLToPath(import.meta.url));
const KITCHEN_SINK_DIR = resolve(__dirname, 'fixtures/kitchen-sink');

let server: DevServerInstance;

// ── Test Setup ──────────────────────────────────────────────────────────

test.describe('Kitchen Sink Visual Regression', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    server = await startForgeSimDev({ appDir: KITCHEN_SINK_DIR, timeoutMs: 45_000 });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    // The app's sample image comes from picsum.photos. Answer it here, with
    // an image of the size the app asks for (600 by 200), so the layout does
    // not depend on the network: when the real image was slow or missing,
    // everything below it sat 200 pixels higher and the screenshots differed.
    await page.route('**://picsum.photos/**', (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="200"><rect width="600" height="200" fill="#ccc"/></svg>',
      }),
    );
    // Navigate directly to the kitchen-sink module (not the module picker)
    await page.goto(`${server.url}/module/kitchen-sink/`);
    // Wait for the app to fully render — look for a section heading
    await page.waitForSelector('text=1. Typography', { timeout: 15000 });
    // Extra settle time for fonts, charts, async components
    await page.waitForTimeout(1500);
    await page.waitForFunction(() => [...document.images].every((img) => img.complete));
  });

  // ── Full page baseline ────────────────────────────────────────────

  test('full page render', async ({ page }) => {
    // Mask dynamic content: the sample image, calendar (shows today's date)
    const masks = [
      page.locator('img[src*="picsum"]'),
      page.locator('[class*="calendar"], [aria-label*="calendar"]').first(),
    ];

    await expect(page).toHaveScreenshot('full-page.png', {
      fullPage: true,
      maxDiffPixelRatio: 0.02,
      mask: masks,
    });
  });

  // ── Section screenshots ───────────────────────────────────────────

  const sections = [
    { name: 'typography', heading: '1. Typography' },
    { name: 'buttons', heading: '2. Buttons' },
    { name: 'form-controls', heading: '3. Form Controls' },
    { name: 'display', heading: '4. Display' },
    { name: 'feedback', heading: '5. Feedback' },
    { name: 'layout', heading: '6. Layout' },
    { name: 'data', heading: '7. Data' },
    { name: 'navigation', heading: '8. Navigation' },
    { name: 'overlays', heading: '9. Overlays' },
    { name: 'charts', heading: '10. Charts' },
    { name: 'users', heading: '11. Users' },
    { name: 'editors', heading: '12. Editors' },
    { name: 'adf-renderer', heading: '13. ADF Renderer' },
    { name: 'product-context', heading: '14. Product Context' },
    { name: 'atlassian-tiles', heading: '15. Atlassian Tiles' },
    { name: 'files', heading: '16. Files' },
  ];

  for (const section of sections) {
    test(`section: ${section.name}`, async ({ page }) => {
      // Scroll the section heading into view and take a viewport screenshot.
      // This captures the section content visible from that scroll position.
      // Use text= locator since Atlaskit Heading may not render as native h2.
      const heading = page.getByText(section.heading, { exact: true }).first();
      await heading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300); // settle after scroll

      // Mask known dynamic content (random image, calendar date, product context JSON)
      const masks = [
        page.locator('img[src*="picsum"]'),
        page.locator('[class*="calendar"], [aria-label*="calendar"]').first(),
      ];

      await expect(page).toHaveScreenshot(`section-${section.name}.png`, {
        maxDiffPixelRatio: 0.02,
        mask: masks,
      });
    });
  }

  // ── Interactive state screenshots ─────────────────────────────────

  test('modal open state', async ({ page }) => {
    // Scroll to overlays section and click "Open Modal"
    const openBtn = page.locator('button:has-text("Open Modal")');
    await openBtn.scrollIntoViewIfNeeded();
    await openBtn.click();

    // Wait for modal to appear
    await page.waitForSelector('text=Sample Modal', { timeout: 5000 });
    await page.waitForTimeout(500); // animation settle

    // Screenshot the modal overlay
    await expect(page).toHaveScreenshot('modal-open.png', {
      maxDiffPixelRatio: 0.01,
    });
  });

  test('tab switching', async ({ page }) => {
    // Navigate to tabs section
    const detailsTab = page.locator('div[role="tab"]:has-text("Details")');
    await detailsTab.scrollIntoViewIfNeeded();
    await detailsTab.click();
    await page.waitForTimeout(300);

    // Screenshot the tab panel content
    const tabContent = page.locator('text=Project ID: KS-2024-001');
    await tabContent.scrollIntoViewIfNeeded();
    await expect(tabContent.locator('xpath=ancestor::div[contains(@role, "tabpanel")]').first())
      .toHaveScreenshot('tab-details.png', { maxDiffPixelRatio: 0.01 });
  });
});
