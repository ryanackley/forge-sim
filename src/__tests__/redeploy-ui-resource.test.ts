/**
 * Which frontend a module renders after a redeploy.
 *
 * A deploy replaces the manifest and the app directory, with or without
 * `reset`, so the file a module's `resource` resolves to belongs to one
 * deploy. A render after a redeploy draws what the deployed manifest names,
 * never the file an earlier deploy resolved for the same module key.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimulator, type ForgeSimulator } from '../simulator.js';
import { linkNodeModules } from './helpers/scratch-app.js';

const manifest = (resourcePath: string) => `
app:
  id: ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555
  runtime:
    name: nodejs22.x
modules:
  jira:issuePanel:
    - key: panel
      title: Panel
      icon: https://example.com/icon.svg
      resource: main
      render: native
resources:
  - key: main
    path: ${resourcePath}
permissions:
  scopes: []
`;

const frontend = (text: string) =>
  `import React from 'react';\nimport ForgeReconciler, { Text } from '@forge/react';\n` +
  `ForgeReconciler.render(<Text>${text}</Text>);\n`;

describe('the frontend a module renders after a redeploy', () => {
  let root: string;
  let sim: ForgeSimulator;

  /** An app whose `a.jsx` and `b.jsx` each say which app and file they are. */
  async function writeApp(name: string): Promise<string> {
    const dir = join(root, name);
    await mkdir(join(dir, 'src'), { recursive: true });
    await writeFile(join(dir, 'package.json'), '{}', 'utf8');
    await writeFile(join(dir, 'manifest.yml'), manifest('src/a.jsx'), 'utf8');
    await writeFile(join(dir, 'src', 'a.jsx'), frontend(`${name} a`), 'utf8');
    await writeFile(join(dir, 'src', 'b.jsx'), frontend(`${name} b`), 'utf8');
    linkNodeModules(dir);
    return dir;
  }

  async function rendered(): Promise<string> {
    await sim.ui.render('panel');
    await sim.ui.settle('panel');
    return sim.ui.getTextContent(sim.ui.getForgeDoc('panel')!);
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'forge-sim-redeploy-ui-'));
    sim = createSimulator();
  });

  afterEach(async () => {
    await sim.stop();
    await rm(root, { recursive: true, force: true });
  });

  it('follows a manifest edit that points the resource at another file', async () => {
    const app = await writeApp('one');
    await sim.deploy(app);
    expect(await rendered()).toBe('one a');

    await writeFile(join(app, 'manifest.yml'), manifest('src/b.jsx'), 'utf8');
    await sim.deploy(app);
    expect(await rendered()).toBe('one b');
  });

  it('renders the second app when another app with the same module key is deployed', async () => {
    const one = await writeApp('one');
    const two = await writeApp('two');
    await sim.deploy(one);
    expect(await rendered()).toBe('one a');

    await sim.deploy(two);
    expect(await rendered()).toBe('two a');
  });

  it('still picks up an edit to the same file', async () => {
    const app = await writeApp('one');
    await sim.deploy(app);
    expect(await rendered()).toBe('one a');

    await writeFile(join(app, 'src', 'a.jsx'), frontend('one a, edited'), 'utf8');
    await sim.deploy(app);
    expect(await rendered()).toBe('one a, edited');
  });
});
