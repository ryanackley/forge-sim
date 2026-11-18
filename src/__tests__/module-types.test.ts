/**
 * The module-type registry's behaviour through its consumers: the parser
 * splits frames as the descriptors say, the context builder fills a frame's
 * keys from `describe`, a frame's `view.submit()` lands in the one host-state
 * store, and the dev server's restamp re-describes a frame of another module.
 * docs/reference/module-types.md.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { join } from 'node:path';
import { ForgeSimulator } from '../simulator.js';
import { parseManifestContent, type ManifestUIModule } from '../manifest.js';
import { buildDefaultContext, buildForgeContext, customFieldId, restampSubModuleContext } from '../context.js';
import { HostStateStore, recordSubmit, splitModule, moduleTypeDescriptor } from '../module-types/index.js';

const APP = 'app:\n  runtime:\n    name: nodejs22.x\n';

describe('splitting manifest modules into frames', () => {
  it('a custom field\'s frames carry the entry point\'s render flag and the manifest key', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customFieldType:
    - key: score
      name: Score
      type: number
      view:
        resource: view-res
        render: native
        experience: [issue-view]
      edit:
        resource: edit-res
        render: native
        experience: [issue-view]
resources:
  - key: view-res
    path: fe/view
  - key: edit-res
    path: fe/edit
${APP}`);
    const view = manifest.uiModules.find((m) => m.key === 'score--view')!;
    const edit = manifest.uiModules.find((m) => m.key === 'score--edit')!;
    // A manual-packaged resource is classified UI Kit by this flag alone, so
    // the frame must carry it (src/deployer.ts, src/dev-command.ts).
    expect(view.render).toBe('native');
    expect(edit.render).toBe('native');
    expect(view.manifestKey).toBe('score');
    expect(edit.manifestKey).toBe('score');
    expect(view.viewMode).toBe('view');
    expect(edit.fieldDataType).toBe('number');
  });

  it('a custom field\'s legacy top-level resource serves the view entry point', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: legacy
      name: Legacy
      type: string
      resource: main
      render: native
resources:
  - key: main
    path: fe
${APP}`);
    expect(manifest.uiModules.map((m) => m.key)).toEqual(['legacy--view']);
    expect(manifest.uiModules[0].resourceKey).toBe('main');
    expect(manifest.uiModules[0].render).toBe('native');
  });

  it('a workflow rule\'s frames report the manifest key as moduleKey', () => {
    const manifest = parseManifestContent(`
modules:
  jira:workflowCondition:
    - key: my-cond
      name: My Condition
      expression: "true"
      create:
        resource: create-ui
      edit:
        resource: edit-ui
        render: native
resources:
  - key: create-ui
    path: fe/create
  - key: edit-ui
    path: fe/edit
${APP}`);
    expect(manifest.uiModules.map((m) => m.key)).toEqual(['my-cond--create', 'my-cond--edit']);
    for (const m of manifest.uiModules) expect(m.manifestKey).toBe('my-cond');
    expect(manifest.uiModules[1].render).toBe('native');
    const ctx = buildDefaultContext('my-cond--edit', 'jira:workflowCondition', null, undefined, manifest);
    expect(ctx.moduleKey).toBe('my-cond');
    expect(ctx.extension).toEqual({ type: 'jira:workflowCondition' });
  });

  it('a macro splits only when a config resource is present; the flat shape has no viewMode', () => {
    const descriptor = moduleTypeDescriptor('macro')!;
    const flat = splitModule(descriptor, 'macro', { key: 'plain', title: 'Plain', resource: 'main', icon: 'i.svg' });
    expect(flat.frames).toHaveLength(1);
    expect(flat.frames[0]).toMatchObject({ key: 'plain', title: 'Plain', resourceKey: 'main', icon: 'i.svg' });
    expect(flat.frames[0].viewMode).toBeUndefined();
    expect(flat.frames[0].manifestKey).toBeUndefined();

    const split = splitModule(descriptor, 'macro', {
      key: 'cfg', title: 'Cfg', resource: 'main', render: 'native', icon: 'i.svg',
      config: { resource: 'config-res', icon: 'c.svg' },
    });
    expect(split.frames.map((f) => f.key)).toEqual(['cfg--view', 'cfg--config']);
    expect(split.frames[0]).toMatchObject({ manifestKey: 'cfg', viewMode: 'view', title: 'Cfg (View)', icon: 'i.svg', render: 'native' });
    expect(split.frames[1]).toMatchObject({ manifestKey: 'cfg', viewMode: 'config', title: 'Cfg (Config)', icon: 'c.svg', resourceKey: 'config-res' });
    // The module's flag is not the config's: a config that names its own
    // resource is UI Kit only when it says so itself.
    expect(split.frames[1].render).toBeUndefined();

    const native = splitModule(descriptor, 'macro', {
      key: 'cfg', title: 'Cfg', resource: 'main',
      config: { resource: 'config-res', render: 'native' },
    });
    expect(native.frames[0].render).toBeUndefined();
    expect(native.frames[1].render).toBe('native');
  });
});

describe('the host-state store', () => {
  const field = (key: string, viewMode: 'view' | 'edit'): ManifestUIModule => ({
    type: 'jira:customFieldType', key: `${key}--${viewMode}`, manifestKey: key, viewMode, resourceKey: 'r',
  });
  const macroFrame = (viewMode: 'view' | 'config'): ManifestUIModule => ({
    type: 'macro', key: `survey--${viewMode}`, manifestKey: 'survey', viewMode, resourceKey: 'r',
  });

  it('a custom field\'s edit submit is stored per field and issue; a view submit is an event', () => {
    const store = new HostStateStore();
    expect(recordSubmit(store, field('score', 'edit'), 7, { issue: { key: 'A-1' } })).toEqual({
      manifestKey: 'score', key: 'fieldValue', scope: 'A-1', value: 7,
    });
    expect(recordSubmit(store, field('score', 'view'), 9, { issue: { key: 'A-1' } })).toBeUndefined();
    expect(store.get('score', 'A-1')).toBe(7);
    expect(store.get('score', 'A-2')).toBeUndefined();
    expect(store.get('score')).toBeUndefined();
  });

  it('a macro\'s config submit is unwrapped from the documented wrapper; its view submit is an event', () => {
    const store = new HostStateStore();
    expect(recordSubmit(store, macroFrame('config'), { config: { q: 'Lunch?' }, body: 'x', keepEditing: false }, {}))
      .toEqual({ manifestKey: 'survey', key: 'config', scope: '', value: { q: 'Lunch?' } });
    expect(store.get('survey')).toEqual({ q: 'Lunch?' });
    expect(recordSubmit(store, macroFrame('config'), 'not an object', {})?.value).toEqual({});
    expect(recordSubmit(store, macroFrame('view'), { config: { q: 'no' } }, {})).toBeUndefined();
  });

  it('a module type without host state stores nothing', () => {
    const store = new HostStateStore();
    const panel: ManifestUIModule = { type: 'jira:issuePanel', key: 'panel', resourceKey: 'r' };
    expect(recordSubmit(store, panel, { any: 1 }, {})).toBeUndefined();
  });
});

describe('re-describing a built context for another frame', () => {
  const manifest = parseManifestContent(`
modules:
  jira:customFieldType:
    - key: alpha
      name: Alpha
      type: number
      view:
        resource: r
        experience: [issue-view]
      edit:
        resource: r
        experience: [issue-create]
    - key: beta
      name: Beta
      type: string
      view:
        resource: r
        experience: [issue-view]
resources:
  - key: r
    path: fe
${APP}`);
  const mod = (key: string) => manifest.uiModules.find((m) => m.key === key)!;

  it('a sibling frame of the same module keeps the field and swaps the entry point keys', () => {
    const ctx = buildDefaultContext('alpha--view', 'jira:customFieldType', null, { fieldValue: 5 }, manifest);
    restampSubModuleContext(ctx, mod('alpha--edit'), manifest);
    expect(ctx.moduleKey).toBe('alpha');
    expect(ctx.extension.entryPoint).toBe('edit');
    expect(ctx.extension.renderContext).toBe('issue-create');
    expect(ctx.extension.fieldId).toBe(customFieldId('alpha'));
    // A value the startup context carried for this field stays.
    expect(ctx.extension.fieldValue).toBe(5);
    // A stored value replaces it.
    restampSubModuleContext(ctx, mod('alpha--view'), manifest, () => 11);
    expect(ctx.extension.fieldValue).toBe(11);
    expect(ctx.extension.entryPoint).toBe('view');
  });

  it('a frame of another module gets its own field, never the first module\'s', () => {
    const ctx = buildDefaultContext('alpha--view', 'jira:customFieldType', null, undefined, manifest);
    expect(ctx.extension.fieldValue).toBe(42);
    restampSubModuleContext(ctx, mod('beta--view'), manifest, undefined, 'alpha');
    expect(ctx.moduleKey).toBe('beta');
    expect(ctx.extension.fieldId).toBe(customFieldId('beta'));
    expect(ctx.extension.fieldType).toMatch(/\/static\/beta$/);
    expect(ctx.extension.fieldValue).toBe('Sample value');
  });
});

describe('macro config through the one store', () => {
  const CUSTOM = join(import.meta.dirname, 'fixtures/macro-custom-config');
  const INLINE = join(import.meta.dirname, 'fixtures/macro-inline-config');
  let sim: ForgeSimulator;

  beforeAll(async () => {
    sim = new ForgeSimulator();
    await sim.deploy(CUSTOM);
  });
  afterAll(() => { sim.ui.resetAll(); });

  // useProductContext() resolves after the first reconcile, so wait for the
  // frame's print before reading it.
  const settled = async (key: string, text: string, options?: Parameters<typeof sim.ui.render>[1]) => {
    await sim.ui.render(key, options);
    await sim.ui.waitForContent(key, text, 15_000);
    return sim.ui.getTextContent(sim.ui.getForgeDoc(key)!);
  };

  it('a config frame\'s view.submit({ config }) is the view\'s config on the next render, headless', async () => {
    expect(await settled('survey--view', 'config:')).toContain('config:{}');

    const configText = await settled('survey--config', 'Save A');
    expect(configText).toContain('moduleKey:survey');
    await sim.ui.interact(sim.ui.findByTypeAndText(sim.ui.getForgeDoc('survey--config')!, 'Button', 'Save A'), 'onClick');
    expect(sim.ui.getMacroConfig('survey')).toEqual({ question: 'Lunch?', options: 2 });
    expect(sim.ui.getHostState('survey--config')).toEqual({ question: 'Lunch?', options: 2 });

    expect(await settled('survey--view', 'Lunch?')).toContain('config:{"question":"Lunch?","options":2}');
  });

  it('an explicit context config wins over the stored one; the one-shot option wins over both', async () => {
    sim.ui.setMacroConfig('survey', { question: 'Stored' });
    const stored = await buildForgeContext(sim, 'survey--view', 'macro');
    expect(stored.extension.config).toEqual({ question: 'Stored' });
    const explicit = await buildForgeContext(sim, 'survey--view', 'macro', { context: { config: { question: 'Explicit' } } });
    expect(explicit.extension.config).toEqual({ question: 'Explicit' });

    expect(await settled('survey--view', 'OneShot', { macroConfig: { question: 'OneShot' } }))
      .toContain('config:{"question":"OneShot"}');
    expect(sim.ui.getMacroConfig('survey')).toEqual({ question: 'Stored' });
  });

  it('an inline-config macro reads the same store through setMacroConfig', async () => {
    const inline = new ForgeSimulator();
    try {
      await inline.deploy(INLINE);
      inline.ui.setMacroConfig('pet-card', { name: 'Rex', tier: 'gold' });
      expect(inline.ui.getHostState('pet-card')).toEqual({ name: 'Rex', tier: 'gold' });
      const ctx = await buildForgeContext(inline, 'pet-card', 'macro');
      expect(ctx.extension.config).toEqual({ name: 'Rex', tier: 'gold' });
    } finally {
      inline.ui.resetAll();
      await inline.stop?.();
    }
  });
});
