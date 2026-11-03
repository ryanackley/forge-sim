/**
 * Custom field entry points get the placement Jira describes to them.
 *
 * Per the module reference (developer.atlassian.com/platform/forge/manifest-
 * reference/modules/jira-custom-field-type/ § Extension data) a view or edit
 * entry point's extension carries `entryPoint`, `fieldId` (customfield_<n>),
 * `fieldType` (the field type's ARI), `fieldValue` (typed as the field's data
 * type), `renderContext` and `experience`, beside the issue; and
 * `context.moduleKey` is the manifest module's key. Forge has one module with
 * two entry points; the sim addresses them as `<key>--view` / `<key>--edit`
 * but reports the manifest key, to the frontend and to the resolver alike.
 * An edit entry point's `view.submit(value)` is the host storing the value:
 * the next render of either entry point for that issue reports it.
 *
 * Fixture: src/__tests__/fixtures/custom-field-context — a number field with
 * both entry points (the edit one listing no issue-view experience) and a
 * read-only string field whose edit resource Jira would never render.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  createSimulator,
  buildDefaultContext,
  customFieldId,
  customFieldTypeAri,
  type ForgeSimulator,
} from '../index.js';

const APP = fileURLToPath(new URL('./fixtures/custom-field-context', import.meta.url));
const FIELD_ID = customFieldId('risk-score');
const ARI = 'ari:cloud:ecosystem::extension/custom-field-context-test/sim-env/static/risk-score';

function textNodes(doc: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n?.type === 'String' && typeof n.props?.text === 'string') out.push(n.props.text);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(doc);
  return out;
}

/** `prefix:value` lines the fixture prints → the value, by prefix. */
function placement(lines: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of lines) {
    const i = l.indexOf(':');
    if (i > 0) out[l.slice(0, i)] = l.slice(i + 1);
  }
  return out;
}

describe('custom field entry point context', () => {
  let sim: ForgeSimulator;

  beforeEach(async () => {
    sim = createSimulator();
    await sim.deploy(APP);
  });

  afterEach(async () => {
    await sim.stop();
  });

  async function rendered(key: string, options?: Record<string, unknown>, settle = 'moduleKey:') {
    await sim.ui.render(key, options as any);
    await sim.ui.waitForContent(key, settle, 15_000);
    return placement(textNodes(sim.ui.getForgeDoc(key)));
  }

  it('the view entry point reports the manifest key and the field placement', async () => {
    const p = await rendered('risk-score--view');
    expect(p.moduleKey).toBe('risk-score');
    expect(p.entryPoint).toBe('view');
    expect(p.fieldId).toBe(FIELD_ID);
    expect(p.fieldId).toMatch(/^customfield_\d{5}$/);
    expect(p.fieldType).toBe(ARI);
    expect(p.renderContext).toBe('issue-view');
    expect(p.experience).toBe('issue-view');
    // A number field's sample value is a number, not the string sample.
    expect(p.fieldValue).toBe('42');
    expect(p.issue).toBe('none');
  });

  it('the resolver is told the same moduleKey', async () => {
    const p = await rendered('risk-score--view', undefined, 'resolverModuleKey:risk-score');
    expect(p.resolverModuleKey).toBe('risk-score');
  });

  it('the edit entry point names itself and places itself by its own experience list', async () => {
    const p = await rendered('risk-score--edit');
    expect(p.moduleKey).toBe('risk-score');
    expect(p.entryPoint).toBe('edit');
    expect(p.fieldId).toBe(FIELD_ID);
    expect(p.fieldType).toBe(ARI);
    // edit.experience lists issue-create and issue-transition, no issue-view.
    expect(p.renderContext).toBe('issue-create');
    expect(p.experience).toBe('issue-create');
    expect(p.fieldValue).toBe('42');
  });

  it('issue hydration keeps the field keys and applies the rest of `context`', async () => {
    const p = await rendered('risk-score--view', { issueKey: 'SIM-7', context: { fieldValue: 7 } });
    expect(p.issue).toBe('SIM-7');
    expect(p.fieldValue).toBe('7');
    expect(p.moduleKey).toBe('risk-score');
    expect(p.entryPoint).toBe('view');
    expect(p.fieldId).toBe(FIELD_ID);
    expect(p.renderContext).toBe('issue-view');
  });

  it('`context: { issueKey }` hydrates a custom field like the shortcut', async () => {
    const p = await rendered('risk-score--edit', { context: { issueKey: 'SIM-8' } });
    expect(p.issue).toBe('SIM-8');
    expect(p.entryPoint).toBe('edit');
    expect(p.fieldValue).toBe('42');
  });

  it('a submitted value is the field value for that issue on the next render of either entry point', async () => {
    const submits: Array<[string, unknown]> = [];
    sim.ui.onSubmit((moduleKey, payload) => submits.push([moduleKey, payload]));

    await rendered('risk-score--edit', { issueKey: 'SIM-1' });
    const editDoc = sim.ui.getForgeDoc('risk-score--edit')!;
    await sim.ui.interact(sim.ui.findByTypeAndText(editDoc, 'Button', 'Save 77'), 'onClick');

    // The observation stream still names the sub-module that submitted.
    expect(submits).toEqual([['risk-score--edit', 77]]);
    expect(sim.ui.getFieldValue('risk-score', 'SIM-1')).toBe(77);

    expect((await rendered('risk-score--view', { issueKey: 'SIM-1' })).fieldValue).toBe('77');
    expect((await rendered('risk-score--edit', { issueKey: 'SIM-1' })).fieldValue).toBe('77');
    // Another issue holds its own value.
    expect((await rendered('risk-score--view', { issueKey: 'SIM-2' })).fieldValue).toBe('42');
    // An explicit context value still wins over the stored one.
    expect((await rendered('risk-score--view', { issueKey: 'SIM-1', context: { fieldValue: 1 } })).fieldValue).toBe('1');
  });

  it('setFieldValue seeds the value; a sub-module key names the same field', async () => {
    sim.ui.setFieldValue('risk-score--edit', 9);
    expect(sim.ui.getFieldValue('risk-score')).toBe(9);
    expect((await rendered('risk-score--view')).fieldValue).toBe('9');
    // Issue-less and per-issue values are separate slots.
    expect((await rendered('risk-score--view', { issueKey: 'SIM-3' })).fieldValue).toBe('42');
  });

  it('buildDefaultContext gives the same placement from the manifest', () => {
    const ctx = buildDefaultContext('risk-score--edit', 'jira:customFieldType', null, undefined, sim.getManifest());
    expect(ctx.moduleKey).toBe('risk-score');
    expect(ctx.extension).toMatchObject({
      type: 'jira:customFieldType',
      entryPoint: 'edit',
      fieldId: FIELD_ID,
      fieldType: ARI,
      renderContext: 'issue-create',
      experience: 'issue-create',
      fieldValue: 42,
    });
  });

  it('a read-only field has no edit entry point', async () => {
    const manifest = sim.getManifest()!;
    expect(manifest.uiModules.map((m) => m.key)).toContain('review-note--view');
    expect(manifest.uiModules.map((m) => m.key)).not.toContain('review-note--edit');
    const warning = manifest.warnings.find((w) => w.message.includes('"review-note"') && w.message.includes('readOnly'));
    expect(warning?.level).toBe('warning');
    expect(warning?.message).toContain('"review-note--edit" is not registered');
    await expect(sim.ui.render('review-note--edit')).rejects.toThrow(/No UI module with key "review-note--edit"/);

    const p = await rendered('review-note--view');
    expect(p.moduleKey).toBe('review-note');
    expect(p.entryPoint).toBe('view');
    expect(p.fieldValue).toBe('"Sample value"');
  });
});

describe('custom field identifiers', () => {
  it('customFieldId is stable, distinct per key, and shaped like Jira\'s', () => {
    expect(customFieldId('risk-score')).toBe(customFieldId('risk-score'));
    expect(customFieldId('risk-score')).not.toBe(customFieldId('review-note'));
    expect(customFieldId('risk-score')).toMatch(/^customfield_[1-9]\d{4}$/);
  });

  it('customFieldTypeAri is the static extension ARI', () => {
    expect(customFieldTypeAri('app-uuid', 'env-id', 'risk-score'))
      .toBe('ari:cloud:ecosystem::extension/app-uuid/env-id/static/risk-score');
  });
});
