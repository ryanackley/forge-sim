/**
 * Dev-server getContext — every module gets its OWN context.
 *
 * `forge-sim dev` used to build one context at startup for the first module
 * and serve every other module a copy: a global page reported the macro's
 * `extension.type`, `--issue` put an issue on a Confluence space page, and a
 * project page opened beside an issue panel had no project. The dev server
 * now builds each requested module's context with the builder a headless
 * render uses (`buildForgeContext`), and each session flag reaches only the
 * module types that have that placement (`renderOptionsForPlacement`).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createSimulator, ForgeSimulator } from '../simulator.js';
import { createDevServer } from '../dev-server.js';
import type { DevServer } from '../dev-server.js';
import { buildDefaultContext, buildForgeContext, renderOptionsForPlacement, type RenderContextOptions } from '../context.js';
import { WebSocket } from 'ws';

const MANIFEST = `
modules:
  macro:
    - key: standup-macro
      title: Standup Board
      resource: board
      render: native
      resolver:
        function: resolver
  jira:globalPage:
    - key: standup-page
      title: Standup Report
      resource: board
      render: native
      resolver:
        function: resolver
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: board
    path: src/frontend.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/module-context-test
  name: Module Context Test
`;

describe('Dev-server getContext — per-module extension.type', () => {
  const TEST_PORT = 15191;
  let sim: ForgeSimulator;
  let server: DevServer;
  let ws: WebSocket;

  const rpc = (method: string, params: any = {}): Promise<any> =>
    new Promise((resolve, reject) => {
      const requestId = `test-${Date.now()}-${Math.random()}`;
      const timeout = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000);
      const handler = (raw: Buffer) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.requestId === requestId) {
            ws.off('message', handler);
            clearTimeout(timeout);
            if (msg.error) reject(new Error(msg.error));
            else resolve(msg.result);
          }
        } catch {}
      };
      ws.on('message', handler);
      ws.send(JSON.stringify({ type: 'rpc', requestId, method, params }));
    });

  beforeAll(async () => {
    sim = createSimulator();
    await sim.loadManifest(MANIFEST);
    // Mirror dev-command: the startup context is built for the PRIMARY
    // module — here the macro, like the adversarial App 2.
    server = await createDevServer({
      port: TEST_PORT,
      simulator: sim,
      context: buildDefaultContext('standup-macro', 'macro', undefined),
    });
  });

  beforeEach(async () => {
    ws = new WebSocket(`ws://localhost:${server.port}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
  });

  afterEach(() => {
    if (ws.readyState === WebSocket.OPEN) ws.close();
  });

  afterAll(async () => {
    server.close();
    await sim.stop();
  });

  it('a non-primary module gets ITS type, not the primary module\'s', async () => {
    const ctx = await rpc('getContext', { moduleKey: 'standup-page' });
    expect(ctx.moduleKey).toBe('standup-page');
    expect(ctx.extension.type).toBe('jira:globalPage');
  });

  it('the primary module still gets its own type', async () => {
    const ctx = await rpc('getContext', { moduleKey: 'standup-macro' });
    expect(ctx.moduleKey).toBe('standup-macro');
    expect(ctx.extension.type).toBe('macro');
  });

  it('a moduleKey the manifest does not have falls back to the startup context', async () => {
    const ctx = await rpc('getContext', { moduleKey: 'not-in-manifest' });
    expect(ctx.moduleKey).toBe('not-in-manifest');
    expect(ctx.extension.type).toBe('macro');
  });
});

const PLACEMENTS = `
modules:
  jira:issuePanel:
    - key: panel
      title: Panel
      icon: https://example.com/i.svg
      resource: ui
      render: native
      resolver:
        function: resolver
  jira:projectPage:
    - key: project
      title: Project
      resource: ui
      render: native
      resolver:
        function: resolver
  jira:globalPage:
    - key: global
      title: Global
      resource: ui
      render: native
  jira:dashboardGadget:
    - key: gadget
      title: Gadget
      description: A gadget
      thumbnail: https://example.com/t.svg
      resource: ui
      render: native
  jira:customFieldType:
    - key: score
      name: Score
      description: A number
      type: number
      view:
        resource: ui
        render: native
        experience: [issue-view]
    - key: tags
      name: Tags
      description: A string
      type: string
      view:
        resource: ui
        render: native
        experience: [issue-view]
  confluence:spacePage:
    - key: space
      title: Space
      route: space
      resource: ui
      render: native
  macro:
    - key: the-macro
      title: Macro
      resource: ui
      render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: ui
    path: src/frontend.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/module-context-placements
`;

describe('Dev-server getContext — placement is per module', () => {
  let sim: ForgeSimulator;
  const open: Array<{ server: DevServer; ws: WebSocket }> = [];

  /** Boot a dev server the way dev-command does for these session flags. */
  async function boot(port: number, renderContext?: RenderContextOptions) {
    const startup = renderContext
      ? await buildForgeContext(sim, 'panel', 'jira:issuePanel', renderOptionsForPlacement(renderContext, 'jira:issuePanel'))
      : buildDefaultContext('panel', 'jira:issuePanel', undefined, undefined, sim.getManifest());
    const server = await createDevServer({ port, simulator: sim, context: startup, renderContext });
    const ws = new WebSocket(`ws://localhost:${server.port}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
    open.push({ server, ws });
    return (method: string, params: any = {}): Promise<any> =>
      new Promise((resolve, reject) => {
        const requestId = `test-${Date.now()}-${Math.random()}`;
        const timeout = setTimeout(() => reject(new Error(`RPC timeout: ${method}`)), 5000);
        const handler = (raw: Buffer) => {
          const msg = JSON.parse(raw.toString());
          if (msg.requestId !== requestId) return;
          ws.off('message', handler);
          clearTimeout(timeout);
          if (msg.error) reject(new Error(msg.error));
          else resolve(msg.result);
        };
        ws.on('message', handler);
        ws.send(JSON.stringify({ type: 'rpc', requestId, method, params }));
      });
  }

  const frames = () => sim.getManifest()!.uiModules;
  /** What a headless render of the module would be handed for the same flags. */
  const headless = async (key: string, renderContext?: RenderContextOptions) => {
    const type = frames().find((m) => m.key === key)!.type;
    return (await buildForgeContext(sim, key, type, renderOptionsForPlacement(renderContext, type))).extension;
  };

  beforeAll(async () => {
    sim = createSimulator();
    await sim.loadManifest(PLACEMENTS);
    sim.productApi.mockRoutes('jira', {
      'GET /rest/api/3/issue/PROJ-1': {
        key: 'PROJ-1', id: '10100',
        fields: { issuetype: { name: 'Task', id: '3' }, project: { id: '10001', key: 'PROJ', projectTypeKey: 'software' } },
      },
    });
  });

  afterEach(() => {
    for (const { server, ws } of open.splice(0)) {
      if (ws.readyState === WebSocket.OPEN) ws.close();
      server.close();
    }
  });

  afterAll(async () => {
    await sim.stop();
  });

  it('--issue reaches the modules that render on an issue and no other', async () => {
    const flags = { issueKey: 'PROJ-1' };
    const rpc = await boot(15194, flags);

    for (const key of ['panel', 'score--view', 'tags--view']) {
      const ctx = await rpc('getContext', { moduleKey: key });
      expect(ctx.extension.issue, key).toEqual({ key: 'PROJ-1', id: '10100', type: 'Task', typeId: '3' });
      expect(ctx.extension.project.key, key).toBe('PROJ');
    }
    for (const key of ['project', 'global', 'gadget', 'space', 'the-macro']) {
      const ctx = await rpc('getContext', { moduleKey: key });
      expect('issue' in ctx.extension, key).toBe(false);
      expect('issueKey' in ctx.extension, key).toBe(false);
    }

    // And each one is exactly what a headless render would be handed.
    for (const frame of frames()) {
      const ctx = await rpc('getContext', { moduleKey: frame.key });
      expect(ctx.extension, frame.key).toEqual(await headless(frame.key, flags));
    }
  });

  it('with no flags, a project page and a space page have their canned placement beside an issue panel', async () => {
    const rpc = await boot(15195);
    expect((await rpc('getContext', { moduleKey: 'project' })).extension).toEqual({
      type: 'jira:projectPage',
      project: { key: 'SIM', id: '10001', type: 'software' },
      projectKey: 'SIM',
      projectId: '10001',
    });
    expect((await rpc('getContext', { moduleKey: 'space' })).extension).toEqual({
      type: 'confluence:spacePage',
      space: { key: 'SIM', id: '65536' },
      spaceKey: 'SIM',
    });
    for (const frame of frames()) {
      const ctx = await rpc('getContext', { moduleKey: frame.key });
      expect(ctx.extension, frame.key).toEqual(await headless(frame.key));
    }
  });

  it('no module carries another module\'s keys', async () => {
    const rpc = await boot(15196);
    const score = (await rpc('getContext', { moduleKey: 'score--view' })).extension;
    const tags = (await rpc('getContext', { moduleKey: 'tags--view' })).extension;
    const gadget = (await rpc('getContext', { moduleKey: 'gadget' })).extension;
    expect(score.fieldValue).toBe(42);
    expect(tags.fieldValue).toBe('Sample value');
    expect(tags.fieldId).not.toBe(score.fieldId);
    expect(Object.keys(gadget).sort()).toEqual(['dashboard', 'gadget', 'gadgetConfiguration', 'type']);
  });

  it('--space reaches the Confluence modules, --project the project ones', async () => {
    const flags = { spaceKey: 'DOCS', projectKey: 'PROJ' };
    const rpc = await boot(15197, flags);
    expect((await rpc('getContext', { moduleKey: 'space' })).extension.space.key).toBe('DOCS');
    expect((await rpc('getContext', { moduleKey: 'project' })).extension.project.key).toBe('PROJ');
    const panel = (await rpc('getContext', { moduleKey: 'panel' })).extension;
    expect(panel).toEqual({ type: 'jira:issuePanel' });
  });

  it('--context is the explicit override and reaches every module', async () => {
    const rpc = await boot(15198, { context: { tenant: 'acme' } });
    for (const frame of frames()) {
      const ctx = await rpc('getContext', { moduleKey: frame.key });
      expect(ctx.extension.tenant, frame.key).toBe('acme');
      expect(ctx.extension.type, frame.key).toBe(frame.type);
    }
  });

  it('hydrates a flagged issue once per session, and again after clearPlacementCache()', async () => {
    let hits = 0;
    let summary = 'first';
    sim.productApi.mockRoutes('jira', {
      'GET /rest/api/3/issue/PROJ-2': () => {
        hits++;
        return { key: 'PROJ-2', id: summary, fields: { issuetype: { name: 'Bug', id: '1' }, project: { id: '10001', key: 'PROJ' } } };
      },
    });
    const rpc = await boot(15200, { issueKey: 'PROJ-2' });
    sim.resolver.define('whereAmI', async (req: any) => req.context.extension);
    const before = hits; // the startup context, built outside the server

    const first = await rpc('getContext', { moduleKey: 'panel' });
    await rpc('getContext', { moduleKey: 'panel' });
    await rpc('invoke', { functionKey: 'whereAmI', moduleKey: 'panel' });
    // A second issue-placed type hydrates for itself: the placement carries its type.
    const field = await rpc('getContext', { moduleKey: 'score--view' });
    await rpc('getContext', { moduleKey: 'score--view' });
    expect(hits - before).toBe(2);
    expect(first.extension.type).toBe('jira:issuePanel');
    expect(field.extension.type).toBe('jira:customFieldType');
    expect(first.extension.issue.id).toBe('first');

    // A reader stamping keys onto its copy does not reach the next reader.
    expect((await rpc('getContext', { moduleKey: 'panel' })).extension).toEqual(first.extension);

    summary = 'second';
    open[0].server.clearPlacementCache();
    expect((await rpc('getContext', { moduleKey: 'panel' })).extension.issue.id).toBe('second');
    expect(hits - before).toBe(3);
  });

  it('a resolver invoked from a module sees that module\'s extension', async () => {
    const rpc = await boot(15199, { issueKey: 'PROJ-1' });
    sim.resolver.define('whereAmI', async (req: any) => req.context.extension);
    const fromPanel = await rpc('invoke', { functionKey: 'whereAmI', moduleKey: 'panel' });
    const fromProject = await rpc('invoke', { functionKey: 'whereAmI', moduleKey: 'project' });
    expect(fromPanel.issue.key).toBe('PROJ-1');
    expect(fromProject).toEqual((await rpc('getContext', { moduleKey: 'project' })).extension);
    expect('issue' in fromProject).toBe(false);
  });
});

describe('the two context builders agree on a module with a canned placement', () => {
  it('buildDefaultContext gives a project page and a space page what buildForgeContext does', async () => {
    const sim = createSimulator();
    try {
      await sim.loadManifest(PLACEMENTS);
      for (const frame of sim.getManifest()!.uiModules) {
        const viaDefault = buildDefaultContext(frame.key, frame.type, undefined, undefined, sim.getManifest());
        const viaForge = await buildForgeContext(sim, frame.key, frame.type);
        expect(viaDefault.extension, frame.key).toEqual(viaForge.extension);
        expect(viaDefault.moduleKey, frame.key).toBe(viaForge.moduleKey);
      }
    } finally {
      await sim.stop();
    }
  });
});
