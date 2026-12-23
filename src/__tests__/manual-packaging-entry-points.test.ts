/**
 * Manual packaging × nested entry points.
 *
 * A manual-packaged resource is prebuilt output, so nothing can be sniffed
 * from it: whether a frame is UI Kit or Custom UI is the `render` flag the
 * manifest writes beside the resource the frame uses
 * (docs/reference/module-types.md § Splitting). This suite builds one
 * prebuilt UI Kit bundle, points every module type with a nested entry point
 * at it, and checks each frame three ways: the flag the parser put on it,
 * what `forge-sim dev` would serve it as, and whether it renders headless.
 *
 * The fixture is checked against the registry, so a descriptor that gains an
 * entry point fails here until the manifest below names it.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { resolve, join } from 'node:path';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'os';
import { createSimulator, type ForgeSimulator } from '../simulator.js';
import { detectModuleType } from '../dev-command.js';
import { parseManifestContent, type ParsedManifest } from '../manifest.js';
import { MODULE_TYPE_DESCRIPTORS } from '../module-types/index.js';
import { linkNodeModules } from './helpers/scratch-app.js';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');

const FRAME_SRC = `
import React from 'react';
import ForgeReconciler, { Text, useProductContext } from '@forge/react';

const App = () => {
  const ctx = useProductContext();
  return <Text>{ctx ? 'frame:' + ctx.moduleKey + ':' + (ctx.extension?.entryPoint ?? 'none') : 'loading'}</Text>;
};
ForgeReconciler.render(<App />);
`;

// One resource serves every frame, native or not: the flag is the frame's,
// not the resource's.
const MANIFEST = `
app:
  id: ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555
  runtime:
    name: nodejs22.x
modules:
  jira:customField:
    - key: score
      name: Score
      description: Both entry points UI Kit
      type: number
      view:
        resource: ui
        render: native
        experience: [issue-view]
      edit:
        resource: ui
        render: native
        experience: [issue-view]
    - key: mixed
      name: Mixed
      description: UI Kit view, Custom UI edit
      type: string
      view:
        resource: ui
        render: native
        experience: [issue-view]
      edit:
        resource: ui
        experience: [issue-view]
    - key: legacy
      name: Legacy
      description: The module's own resource serves the view
      type: string
      resource: ui
      render: native
  jira:customFieldType:
    - key: kind
      name: Kind
      description: A field type
      type: string
      view:
        resource: ui
        render: native
        experience: [issue-view]
      edit:
        resource: ui
        render: native
        experience: [issue-view]
  macro:
    - key: note
      title: Note
      resource: ui
      render: native
      config:
        resource: ui
        render: native
    - key: note-custom-config
      title: Note with a Custom UI config
      resource: ui
      render: native
      config:
        resource: ui
  jira:dashboardGadget:
    - key: gadget
      title: Gadget
      description: A gadget
      thumbnail: https://example.com/t.svg
      resource: ui
      render: native
      edit:
        resource: ui
        render: native
    - key: gadget-custom-edit
      title: Gadget with a Custom UI edit
      description: A gadget
      thumbnail: https://example.com/t.svg
      resource: ui
      render: native
      edit:
        resource: ui
  jira:workflowValidator:
    - key: rule
      name: Rule
      description: A validator
      function: rule-fn
      create:
        resource: ui
        render: native
      edit:
        resource: ui
        render: native
      view:
        resource: ui
  jira:workflowCondition:
    - key: gate
      name: Gate
      description: A condition
      expression: "true"
      create:
        resource: ui
        render: native
      edit:
        resource: ui
        render: native
      view:
        resource: ui
        render: native
  jira:workflowPostFunction:
    - key: after
      name: After
      description: A post function
      function: rule-fn
      create:
        resource: ui
        render: native
      edit:
        resource: ui
        render: native
      view:
        resource: ui
        render: native
  jira:issuePanel:
    - key: panel-custom
      title: A Custom UI panel on the same resource
      icon: https://example.com/icon.svg
      resource: ui
  function:
    - key: rule-fn
      handler: index.handler
resources:
  - key: ui
    bundler: manual@2026
    path: frontend/ui
`;

/** Every frame the manifest above should produce, and what Forge runs it as. */
const FRAMES: Array<{ key: string; manifestKey: string; native: boolean }> = [
  { key: 'score--view', manifestKey: 'score', native: true },
  { key: 'score--edit', manifestKey: 'score', native: true },
  { key: 'mixed--view', manifestKey: 'mixed', native: true },
  { key: 'mixed--edit', manifestKey: 'mixed', native: false },
  { key: 'legacy--view', manifestKey: 'legacy', native: true },
  { key: 'kind--view', manifestKey: 'kind', native: true },
  { key: 'kind--edit', manifestKey: 'kind', native: true },
  { key: 'note--view', manifestKey: 'note', native: true },
  { key: 'note--config', manifestKey: 'note', native: true },
  { key: 'note-custom-config--view', manifestKey: 'note-custom-config', native: true },
  { key: 'note-custom-config--config', manifestKey: 'note-custom-config', native: false },
  { key: 'gadget--view', manifestKey: 'gadget', native: true },
  { key: 'gadget--edit', manifestKey: 'gadget', native: true },
  { key: 'gadget-custom-edit--view', manifestKey: 'gadget-custom-edit', native: true },
  { key: 'gadget-custom-edit--edit', manifestKey: 'gadget-custom-edit', native: false },
  { key: 'rule--create', manifestKey: 'rule', native: true },
  { key: 'rule--edit', manifestKey: 'rule', native: true },
  { key: 'rule--view', manifestKey: 'rule', native: false },
  { key: 'gate--create', manifestKey: 'gate', native: true },
  { key: 'gate--edit', manifestKey: 'gate', native: true },
  { key: 'gate--view', manifestKey: 'gate', native: true },
  { key: 'after--create', manifestKey: 'after', native: true },
  { key: 'after--edit', manifestKey: 'after', native: true },
  { key: 'after--view', manifestKey: 'after', native: true },
  { key: 'panel-custom', manifestKey: 'panel-custom', native: false },
];

describe('manual packaging: every nested entry point is classified by its own render flag', () => {
  let appDir: string;
  let sim: ForgeSimulator;
  let manifest: ParsedManifest;

  beforeAll(async () => {
    appDir = await mkdtemp(join(tmpdir(), 'forge-sim-manual-entry-points-'));
    linkNodeModules(appDir);
    await writeFile(join(appDir, 'package.json'), '{ "name": "t", "private": true }', 'utf8');
    await writeFile(join(appDir, 'manifest.yml'), MANIFEST, 'utf8');
    await mkdir(join(appDir, 'src'), { recursive: true });
    await writeFile(join(appDir, 'src', 'index.js'), 'export const handler = async () => ({ result: true });\n', 'utf8');

    // Source outside the resource dir; only built output goes in.
    const srcDir = join(appDir, 'frontend', 'src');
    const outDir = join(appDir, 'frontend', 'ui');
    await mkdir(srcDir, { recursive: true });
    await mkdir(outDir, { recursive: true });
    await writeFile(join(srcDir, 'frame.jsx'), FRAME_SRC, 'utf8');
    const esbuild = await import('esbuild');
    await esbuild.build({
      entryPoints: [join(srcDir, 'frame.jsx')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      outfile: join(outDir, 'index.js'),
      nodePaths: [join(REPO_ROOT, 'node_modules')],
      logLevel: 'silent',
    });
    await writeFile(
      join(outDir, 'index.html'),
      '<!doctype html><html><head></head><body><script type="module" src="./index.js"></script></body></html>',
      'utf8',
    );

    manifest = parseManifestContent(MANIFEST);
    sim = createSimulator();
    await sim.deploy(appDir, { throwOnError: false });
  }, 60_000);

  afterAll(async () => {
    sim?.ui.resetAll();
    await sim?.stop();
    await rm(appDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('the fixture names every entry point the registry models', () => {
    for (const descriptor of MODULE_TYPE_DESCRIPTORS) {
      for (const ep of descriptor.entryPoints ?? []) {
        const frame = manifest.uiModules.find((m) => m.type === descriptor.type && m.viewMode === ep.name);
        expect(frame, `${descriptor.type}: no frame in this fixture for entry point "${ep.name}"`).toBeDefined();
      }
    }
  });

  it('the parser produces exactly the expected frames', () => {
    expect(manifest.uiModules.map((m) => m.key).sort()).toEqual(FRAMES.map((f) => f.key).sort());
  });

  describe.each(FRAMES)('$key', ({ key, manifestKey, native }) => {
    const frame = () => manifest.uiModules.find((m) => m.key === key)!;

    it(`carries render: ${native ? 'native' : '(none)'}`, () => {
      expect(frame().render).toBe(native ? 'native' : undefined);
    });

    it(`forge-sim dev serves it as ${native ? 'UI Kit' : 'Custom UI'}`, () => {
      const detected = detectModuleType(appDir, manifest, frame());
      expect(detected?.mode).toBe(native ? 'uikit' : 'customui');
      if (native) {
        expect(detected?.prebuilt).toBe(true);
        expect(detected?.resourcePath).toBe(join(appDir, 'frontend', 'ui', 'index.js'));
      } else {
        expect(detected?.entryHtml).toBe('index.html');
      }
    });

    if (native) {
      it('renders headless and reports the manifest key', async () => {
        const doc = await sim.ui.waitForContent(key, `frame:${manifestKey}:`, 15_000);
        expect(JSON.stringify(doc)).toContain(`frame:${manifestKey}:`);
      });
    } else {
      it('is refused headless as a Custom UI module', async () => {
        await expect(sim.ui.render(key)).rejects.toThrow(/is a Custom UI module/);
      });
    }
  });
});
