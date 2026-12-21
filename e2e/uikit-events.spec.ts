/**
 * E2E tests for UIKit event propagation.
 *
 * Tests the full round-trip:
 *   UIKit app (useState + handler) → @forge/react reconciler → ForgeDoc (__fn__:id)
 *   → WS → browser renderer (Atlaskit) → DOM event → wireEventHandlers → WS uiEvent
 *   → server fnRegistry lookup → call real function → React re-render → new ForgeDoc
 *
 * Each test verifies that user interaction in the browser triggers a state change
 * in the UIKit app code running on the server, and the updated UI renders back.
 */

import { test, expect } from '@playwright/test';
import { startForgeSimDev, type DevServerInstance } from './helpers/forge-sim-harness';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

test.describe('UIKit Events', () => {
  test.describe.configure({ mode: 'serial' });

  let server: DevServerInstance;

  test.beforeAll(async () => {
    server = await startForgeSimDev({
      appDir: resolve(__dirname, 'fixtures/uikit-events'),
      timeoutMs: 45_000,
    });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  // Helper: navigate and wait for the app to render
  async function loadApp(page: import('@playwright/test').Page) {
    await page.goto(`${server.url}/module/events-panel/`);
    await expect(page.getByText('UIKit Events E2E')).toBeVisible({ timeout: 20_000 });
  }

  // ── 1. Button onClick → state update ─────────────────────────────────

  test('Button onClick updates state', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('button-count:0')).toBeVisible();

    await page.getByRole('button', { name: 'Increment' }).click();
    await expect(page.getByText('button-count:1')).toBeVisible({ timeout: 5_000 });

    await page.getByRole('button', { name: 'Increment' }).click();
    await expect(page.getByText('button-count:2')).toBeVisible({ timeout: 5_000 });
  });

  // ── 2. Form + Textfield → onSubmit ───────────────────────────────────

  test('Form with Textfield submits collected values', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('form-submitted:none')).toBeVisible();

    // Find the Username text field and type into it
    const usernameField = page.getByRole('textbox').first();
    await usernameField.fill('ryan123');

    // Submit the form
    await page.getByRole('button', { name: 'Submit Form' }).click();

    // Should contain the submitted username
    await expect(page.getByText(/form-submitted:.*ryan123/)).toBeVisible({ timeout: 10_000 });
  });

  // ── 3. Form + CheckboxGroup → onSubmit (the gnarly one) ──────────────

  test('Form with CheckboxGroup submits selected values', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('checkbox-submitted:none')).toBeVisible();

    // Click Apple and Cherry checkboxes
    await page.getByRole('checkbox', { name: 'Apple' }).check();
    await page.getByRole('checkbox', { name: 'Cherry' }).check();

    // Submit
    await page.getByRole('button', { name: 'Submit Checkboxes' }).click();

    // Should contain both selected values
    const resultText = page.getByText(/checkbox-submitted:\{/);
    await expect(resultText).toBeVisible({ timeout: 10_000 });
    const text = await resultText.textContent();
    expect(text).toContain('apple');
    expect(text).toContain('cherry');
    expect(text).not.toContain('banana');
  });

  // ── 4. TextField onChange (live typing) ───────────────────────────────

  test('TextField onChange fires on typing', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('typed:')).toBeVisible();

    // Find the live text field (the one NOT in a form — after form fields)
    // Use a more specific selector
    const section = page.locator('text=textfield-live-test').locator('..');
    const textfield = section.getByRole('textbox');
    await textfield.fill('hello world');

    await expect(page.getByText('typed:hello world')).toBeVisible({ timeout: 5_000 });
  });

  // ── 5. Select onChange ───────────────────────────────────────────────

  test('Select onChange updates on selection', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('selected:none')).toBeVisible();

    // Atlaskit Select is a custom dropdown — click to open, then click option
    // The select renders as a div with role=combobox
    const selectSection = page.locator('text=select-test').locator('..');
    const selectInput = selectSection.getByRole('combobox');
    await selectInput.click();

    // Click the "Green" option in the dropdown
    await page.getByText('Green', { exact: true }).click();

    await expect(page.getByText('selected:green')).toBeVisible({ timeout: 5_000 });
  });

  // ── 6. Toggle onChange ───────────────────────────────────────────────

  test('Toggle onChange flips state', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('toggled:false')).toBeVisible();

    // Atlaskit Toggle has a decorative span that intercepts pointer events
    // Use force:true to bypass the interception check, or click the label
    const toggleSection = page.locator('text=toggle-test').locator('..');
    const toggle = toggleSection.getByRole('checkbox');
    await toggle.click({ force: true });

    await expect(page.getByText('toggled:true')).toBeVisible({ timeout: 5_000 });
  });

  // ── 7. DynamicTable with Button in cell ──────────────────────────────

  test('Button inside DynamicTable cell fires onClick', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('table-clicked:none')).toBeVisible();

    // Verify the table rendered with both items
    await expect(page.getByText('Item Alpha')).toBeVisible();
    await expect(page.getByText('Item Beta')).toBeVisible();

    // Click the button inside the first row
    await page.getByRole('button', { name: 'Click Alpha' }).click();
    await expect(page.getByText('table-clicked:alpha')).toBeVisible({ timeout: 5_000 });

    // Click the button in the second row
    await page.getByRole('button', { name: 'Click Beta' }).click();
    await expect(page.getByText('table-clicked:beta')).toBeVisible({ timeout: 5_000 });
  });

  // ── 7b. DynamicTable edge states ─────────────────────────────────────

  test('empty DynamicTable renders its header with no body rows', async ({ page }) => {
    await loadApp(page);

    // Atlaskit DynamicTable derives its test ids from the one we pass
    // (`<testId>--table`, `--head--cell`, `--loadingSpinner`, ...).
    const table = page.getByTestId('table-empty--table');
    await expect(table).toBeVisible();
    await expect(table.locator('th')).toHaveCount(2);
    await expect(table.locator('th').nth(0)).toHaveText('Name');
    await expect(table.locator('th').nth(1)).toHaveText('Value');
    await expect(table.locator('tbody tr')).toHaveCount(0);
  });

  test('loading DynamicTable shows a spinner', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByTestId('table-loading--loadingSpinner')).toBeVisible();
    // The plain empty table above must not be in a loading state.
    await expect(page.getByTestId('table-empty--loadingSpinner')).toHaveCount(0);
  });

  // ── 8. RadioGroup onChange ───────────────────────────────────────────

  test('RadioGroup onChange updates on selection', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('radio-picked:none')).toBeVisible();

    await page.getByRole('radio', { name: 'Medium' }).check();
    await expect(page.getByText('radio-picked:medium')).toBeVisible({ timeout: 5_000 });

    await page.getByRole('radio', { name: 'Large' }).check();
    await expect(page.getByText('radio-picked:large')).toBeVisible({ timeout: 5_000 });
  });

  // ── 9. InlineEdit onConfirm ──────────────────────────────────────────

  test('InlineEdit onConfirm updates value', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('edited:Click to edit')).toBeVisible();

    // Click the read view to enter edit mode
    const inlineSection = page.locator('text=inline-edit-test').locator('..');
    await inlineSection.getByText('Click to edit').first().click();

    // Find the edit field within the inline-edit section
    const editField = inlineSection.getByRole('textbox');
    await editField.fill('New Value');

    // Confirm by pressing Enter
    await editField.press('Enter');

    await expect(page.getByText('edited:New Value')).toBeVisible({ timeout: 5_000 });
  });

  // ── 10. ChromelessEditor renders with default content ────────────────

  test('ChromelessEditor renders default ADF content', async ({ page }) => {
    await loadApp(page);

    // The editor should render with the default value "Hello editor"
    // ProseMirror renders ADF into contenteditable divs
    const editorSection = page.locator('text=editor-test').locator('..');
    
    // The editor content should be visible in the ProseMirror contenteditable area
    await expect(editorSection.locator('[contenteditable="true"]')).toBeVisible({ timeout: 10_000 });
    await expect(editorSection.getByText('Hello editor')).toBeVisible({ timeout: 5_000 });
  });

  // ── 11. ChromelessEditor onChange fires on typing ────────────────────

  test('ChromelessEditor onChange fires on edit', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('editor-changed:false')).toBeVisible();

    // Find the contenteditable area in the editor section
    const editorSection = page.locator('text=editor-test').locator('..');
    const editorArea = editorSection.locator('[contenteditable="true"]');
    await expect(editorArea).toBeVisible({ timeout: 10_000 });

    // Click into the editor and type
    await editorArea.click();
    await page.keyboard.press('End');
    await page.keyboard.type(' world');

    // onChange should have fired
    await expect(page.getByText('editor-changed:true')).toBeVisible({ timeout: 10_000 });

    // The content should reflect the typed text
    await expect(page.getByText(/editor-content:.*Hello editor.*world/)).toBeVisible({ timeout: 5_000 });
  });

  // ── 12. Popup: the app owns the open state ───────────────────────────

  test('Popup opens from the app\'s trigger and closes on a click outside', async ({ page }) => {
    await loadApp(page);

    await expect(page.getByText('popup-open:false popup-closes:0')).toBeVisible();
    await expect(page.getByText('popup-content')).toHaveCount(0);

    // The trigger is the button the app wrote, and the only one with this name.
    const trigger = page.getByRole('button', { name: 'Toggle popup' });
    await expect(trigger).toHaveCount(1);
    await trigger.click();
    await expect(page.getByText('popup-open:true popup-closes:0')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('popup-content')).toBeVisible({ timeout: 5_000 });

    // The trigger closes it through the app's own onClick, not through onClose.
    await trigger.click();
    await expect(page.getByText('popup-open:false popup-closes:0')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('popup-content')).toHaveCount(0);

    // A click elsewhere on the page reaches the app as onClose.
    await trigger.click();
    await expect(page.getByText('popup-content')).toBeVisible({ timeout: 5_000 });
    await page.getByText('UIKit Events E2E').click();
    await expect(page.getByText('popup-open:false popup-closes:1')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByText('popup-content')).toHaveCount(0);
  });

  // ── 13. Comment: avatar and body ─────────────────────────────────────

  test('Comment draws the avatar and the body the app passed', async ({ page }) => {
    await loadApp(page);

    const comment = page.locator('text=comment-test').locator('..');
    await expect(comment.getByText('Alice Chen')).toBeVisible();
    await expect(comment.getByText('comment-avatar')).toBeVisible();
    await expect(comment.getByText('comment-body')).toBeVisible();
    // An unknown node type is drawn as a dashed box labelled with this mark.
    await expect(page.getByText('⚠')).toHaveCount(0);
  });
});
