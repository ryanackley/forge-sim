/**
 * `jira:dashboardGadget` through every consumer of its descriptor
 * (src/module-types/descriptors/gadget.ts): the parser splits the `edit`
 * entry point into a frame, the context carries what Jira hands a gadget, an
 * edit frame's `view.submit()` becomes `gadgetConfiguration`, and the
 * dashboard's refresh reloads a gadget or sends it
 * `JIRA_DASHBOARD_GADGET_REFRESH`, headless and through the dev server.
 *
 * Reference: https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { ForgeSimulator } from '../simulator.js';
import { parseManifestContent } from '../manifest.js';
import { buildDefaultContext, buildForgeContext, restampSubModuleContext } from '../context.js';
import { createDevServer, type DevServer } from '../dev-server.js';
import { computeModulePageGroups, generateModulePageEntry } from '../dev-command.js';
import {
  GADGET_REFRESH_EVENT,
  SIM_DASHBOARD_ID,
  gadgetId,
  planGadgetRefresh,
} from '../module-types/index.js';

const FIXTURE = join(import.meta.dirname, 'fixtures/dashboard-gadget');
const TYPE = 'jira:dashboardGadget';
const APP = 'app:\n  runtime:\n    name: nodejs22.x\n';

const GADGETS = `
modules:
  jira:dashboardGadget:
    - key: stats
      title: Stats
      description: d
      thumbnail: https://example.com/t.svg
      resource: stats-view
      render: native
      refreshable: false
      edit:
        resource: stats-edit
        render: native
    - key: clock
      title:
        text: Clock
        href: https://example.com
      description: d
      thumbnail: https://example.com/t.svg
      resource: clock-view
    - key: legacy
      title: Legacy
      description: d
      thumbnail: https://example.com/t.svg
      function: legacy-fn
  jira:customFieldType:
    - key: score
      name: Score
      type: number
      view:
        resource: score-view
        experience: [issue-view]
      edit:
        resource: score-edit
        experience: [issue-view]
  function:
    - key: legacy-fn
      handler: index.run
resources:
  - key: stats-view
    path: fe/stats-view
  - key: stats-edit
    path: fe/stats-edit
  - key: clock-view
    path: fe/clock
  - key: score-view
    path: fe/score-view
  - key: score-edit
    path: fe/score-edit
${APP}`;

describe('the parser splits a gadget\'s edit entry point into a frame', () => {
  const manifest = parseManifestContent(GADGETS);
  const frame = (key: string) => manifest.uiModules.find((m) => m.key === key);

  it('a gadget with edit.resource is <key>--view and <key>--edit, each bound to its own resource', () => {
    expect(frame('stats')).toBeUndefined();
    expect(frame('stats--view')).toMatchObject({
      type: TYPE, manifestKey: 'stats', viewMode: 'view', resourceKey: 'stats-view',
      render: 'native', title: 'Stats (View)', refreshable: false,
    });
    expect(frame('stats--edit')).toMatchObject({
      type: TYPE, manifestKey: 'stats', viewMode: 'edit', resourceKey: 'stats-edit',
      render: 'native', title: 'Stats (Edit)', refreshable: false,
    });
  });

  it('a gadget without an edit view keeps its flat key', () => {
    const clock = frame('clock')!;
    expect(clock).toMatchObject({ type: TYPE, resourceKey: 'clock-view', title: 'Clock' });
    expect(clock.viewMode).toBeUndefined();
    expect(clock.manifestKey).toBeUndefined();
    expect(clock.refreshable).toBeUndefined();
  });

  it('the UI Kit 1 shape (function:, no resource:) has no frame and draws a warning', () => {
    expect(frame('legacy')).toBeUndefined();
    expect(manifest.warnings.map((w) => w.message).join('\n'))
      .toMatch(/Dashboard gadget "legacy" uses "function:" without "resource:"/);
  });
});

describe('what Jira hands a gadget frame', () => {
  const manifest = parseManifestContent(GADGETS);

  it('the view gets gadgetConfiguration, dashboard.id and gadget.id, and no entryPoint', () => {
    const ctx = buildDefaultContext('stats--view', TYPE, undefined, undefined, manifest);
    expect(ctx.moduleKey).toBe('stats');
    expect(ctx.extension).toEqual({
      type: TYPE,
      dashboard: { id: SIM_DASHBOARD_ID },
      gadget: { id: gadgetId('stats') },
      gadgetConfiguration: {},
    });
    expect('entryPoint' in ctx.extension).toBe(false);
  });

  it('the edit frame gets the same, plus entryPoint: edit', () => {
    const ctx = buildDefaultContext('stats--edit', TYPE, undefined, undefined, manifest);
    expect(ctx.moduleKey).toBe('stats');
    expect(ctx.extension.entryPoint).toBe('edit');
    expect(ctx.extension.gadget).toEqual({ id: gadgetId('stats') });
  });

  it('a flat gadget is a view: no entryPoint, its own stable gadget id', () => {
    const ctx = buildDefaultContext('clock', TYPE, undefined, undefined, manifest);
    expect('entryPoint' in ctx.extension).toBe(false);
    expect(ctx.extension.gadget).toEqual({ id: gadgetId('clock') });
    expect(gadgetId('clock')).not.toBe(gadgetId('stats'));
    expect(gadgetId('clock')).toMatch(/^\d{5}$/);
  });

  it('keys the caller names win', () => {
    const ctx = buildDefaultContext('stats--view', TYPE, undefined, {
      dashboard: { id: '100' }, gadget: { id: '200' }, gadgetConfiguration: { jql: 'project = TEST' },
    }, manifest);
    expect(ctx.extension.dashboard).toEqual({ id: '100' });
    expect(ctx.extension.gadget).toEqual({ id: '200' });
    expect(ctx.extension.gadgetConfiguration).toEqual({ jql: 'project = TEST' });
  });
});

describe('restamping a dev context for a gadget frame', () => {
  const manifest = parseManifestContent(GADGETS);
  const frame = (key: string) => manifest.uiModules.find((m) => m.key === key)!;

  it('the view frame of the module an edit context was built for loses entryPoint', () => {
    const ctx = buildDefaultContext('stats--edit', TYPE, undefined, undefined, manifest);
    expect(ctx.extension.entryPoint).toBe('edit');
    restampSubModuleContext(ctx, frame('stats--view'), manifest);
    expect('entryPoint' in ctx.extension).toBe(false);
    expect(ctx.extension.gadget).toEqual({ id: gadgetId('stats') });
  });

  it('a gadget frame served off a custom field\'s context gets none of the field\'s keys', () => {
    const ctx = buildDefaultContext('score--edit', 'jira:customFieldType', undefined, undefined, manifest);
    expect(ctx.extension.entryPoint).toBe('edit');
    expect(ctx.extension.fieldValue).toBe(42);
    ctx.extension.type = TYPE;
    restampSubModuleContext(ctx, frame('stats--view'), manifest, undefined, 'score');
    expect(ctx.moduleKey).toBe('stats');
    expect(ctx.extension).toEqual({
      type: TYPE,
      dashboard: { id: SIM_DASHBOARD_ID },
      gadget: { id: gadgetId('stats') },
      gadgetConfiguration: {},
    });
  });

  it('another gadget\'s frame reads its own configuration, scoped by its own gadget id', () => {
    const store = new Map<string, unknown>([[`clock/${gadgetId('clock')}`, { tz: 'UTC' }]]);
    const ctx = buildDefaultContext('stats--view', TYPE, undefined, undefined, manifest);
    restampSubModuleContext(ctx, frame('clock'), manifest, (scope) => store.get(`clock/${scope}`), 'stats');
    expect(ctx.extension.gadget).toEqual({ id: gadgetId('clock') });
    expect(ctx.extension.gadgetConfiguration).toEqual({ tz: 'UTC' });
  });
});

describe('planning a dashboard refresh', () => {
  const manifest = parseManifestContent(GADGETS);

  it('a gadget\'s own button reloads it when it is on the default behaviour, and sends no event', () => {
    expect(planGadgetRefresh(manifest, { manifestKey: 'clock', gadgetId: '7' }))
      .toEqual({ reload: ['clock'], event: null, audience: [] });
  });

  it('a gadget\'s own button with refreshable: false sends the event to every gadget frame', () => {
    expect(planGadgetRefresh(manifest, { manifestKey: 'stats', gadgetId: '7' })).toEqual({
      reload: [],
      event: { origin: 'gadget', gadgetId: '7' },
      audience: ['stats--view', 'stats--edit', 'clock'],
    });
  });

  it('the dashboard\'s button reloads the default gadgets and sends the rest the event', () => {
    expect(planGadgetRefresh(manifest)).toEqual({
      reload: ['clock'],
      event: { origin: 'dashboard' },
      audience: ['stats--view', 'stats--edit'],
    });
  });

  it('a key that is not a gadget is an error naming the gadgets', () => {
    expect(() => planGadgetRefresh(manifest, { manifestKey: 'score', gadgetId: '7' }))
      .toThrow(/"score" is not a jira:dashboardGadget module\. Gadgets: stats, clock\./);
  });
});

describe('a gadget headless: configuration and refresh', () => {
  let sim: ForgeSimulator;

  beforeAll(async () => {
    sim = new ForgeSimulator();
    await sim.deploy(FIXTURE);
  });
  afterAll(() => { sim.ui.resetAll(); });

  const text = (key: string) => sim.ui.getTextContent(sim.ui.getForgeDoc(key)!);
  const settled = async (key: string, expected: string, options?: Parameters<typeof sim.ui.render>[1]) => {
    await sim.ui.render(key, options);
    await sim.ui.waitForContent(key, expected, 15_000);
    return text(key);
  };
  const click = (key: string, label: string) =>
    sim.ui.interact(sim.ui.findByTypeAndText(sim.ui.getForgeDoc(key)!, 'Button', label), 'onClick');

  it('one resource serves both modes off extension.entryPoint', async () => {
    const view = await settled('stats--view', 'mode:');
    expect(view).toContain('moduleKey:stats');
    expect(view).toContain('mode:view');
    expect(view).toContain('entryPoint:undefined');
    expect(view).toContain('config:{}');
    expect(view).toContain(`ids:${SIM_DASHBOARD_ID}/${gadgetId('stats')}`);

    const edit = await settled('stats--edit', 'mode:');
    expect(edit).toContain('moduleKey:stats');
    expect(edit).toContain('mode:edit');
    expect(edit).toContain('entryPoint:edit');
  });

  it('an edit frame\'s view.submit(fields) is the view\'s gadgetConfiguration on the next render', async () => {
    await settled('stats--edit', 'Save');
    await click('stats--edit', 'Save');
    expect(sim.ui.getHostState('stats', gadgetId('stats'))).toEqual({ jql: 'project = X', refresh: 15 });

    expect(await settled('stats--view', 'project = X')).toContain('config:{"jql":"project = X","refresh":15}');
    expect(await settled('stats--edit', 'project = X')).toContain('config:{"jql":"project = X","refresh":15}');
  });

  it('the configuration belongs to the gadget id: another id is another instance', async () => {
    const other = await buildForgeContext(sim, 'stats--view', TYPE, { context: { gadget: { id: '777' } } });
    expect(other.extension.gadgetConfiguration).toEqual({});

    await settled('stats--edit', 'Save', { context: { gadget: { id: '777' } } });
    await click('stats--edit', 'Save bad refresh');
    expect(sim.ui.getHostState('stats', '777')).toEqual({ jql: 'project = Y', refresh: 0 });
    expect(sim.ui.getHostState('stats', gadgetId('stats'))).toEqual({ jql: 'project = X', refresh: 15 });
  });

  it('an explicit gadgetConfiguration wins over the stored one', async () => {
    const ctx = await buildForgeContext(sim, 'stats--view', TYPE, { context: { gadgetConfiguration: { jql: 'explicit' } } });
    expect(ctx.extension.gadgetConfiguration).toEqual({ jql: 'explicit' });
  });

  it('a refresh that is not a positive integer is stored and flagged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await settled('stats--edit', 'Save');
      await click('stats--edit', 'Save bad refresh');
      expect(sim.ui.getHostState('stats', gadgetId('stats'))).toEqual({ jql: 'project = Y', refresh: 0 });
      expect(warn.mock.calls.map((c) => String(c[0])).join('\n'))
        .toMatch(/"stats--edit" view\.submit\(\): .*Jira accepts positive integers.*carried 0/);
      warn.mockClear();
      await click('stats--edit', 'Save');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('a view frame\'s submit is an event, not configuration', async () => {
    const before = sim.ui.getHostState('clock', gadgetId('clock'));
    expect(sim.ui.recordFrameSubmit('clock', { tz: 'UTC' }, { gadget: { id: gadgetId('clock') } })).toBeUndefined();
    expect(sim.ui.getHostState('clock', gadgetId('clock'))).toBe(before);
  });

  it('refreshable: false — the gadget\'s own refresh is the event, with origin and gadgetId, and no reload', async () => {
    sim.ui.setHostState('stats', gadgetId('stats'), { jql: 'first' });
    await settled('stats--view', 'jql');
    // A reload would re-read the context; a mounted frame does not.
    sim.ui.setHostState('stats', gadgetId('stats'), { jql: 'second' });

    await sim.ui.refreshGadget('stats');
    await sim.ui.waitForContent('stats--view', '"origin":"gadget"', 15_000);
    expect(text('stats--view')).toContain(`refreshes:[{"origin":"gadget","gadgetId":"${gadgetId('stats')}"}]`);
    expect(text('stats--view')).toContain('config:{"jql":"first"}');
  });

  it('the default behaviour — the gadget\'s own refresh reloads it, and nobody gets the event', async () => {
    await settled('stats--view', 'refreshes:[]');
    await settled('clock', 'config:{}');
    sim.ui.setHostState('clock', gadgetId('clock'), { tz: 'UTC' });

    await sim.ui.refreshGadget('clock');
    await sim.ui.waitForContent('clock', 'UTC', 15_000);
    expect(text('clock')).toContain('config:{"tz":"UTC"}');
    expect(text('clock')).toContain('refreshes:[]');
    expect(text('stats--view')).toContain('refreshes:[]');
  });

  it('the dashboard\'s refresh reloads the default gadgets and sends the others { origin: dashboard }', async () => {
    await settled('stats--view', 'refreshes:[]');
    sim.ui.setHostState('clock', gadgetId('clock'), { tz: 'EST' });
    await settled('clock', 'EST');
    sim.ui.setHostState('clock', gadgetId('clock'), { tz: 'PST' });

    await sim.ui.refreshGadget();
    await sim.ui.waitForContent('stats--view', '"origin":"dashboard"', 15_000);
    expect(text('stats--view')).toContain('refreshes:[{"origin":"dashboard"}]');
    await sim.ui.waitForContent('clock', 'PST', 15_000);
    expect(text('clock')).toContain('refreshes:[]');
  });

  it('a frame rendered again does not answer for its previous tree', async () => {
    await settled('stats--view', 'refreshes:[]');
    await settled('stats--view', 'refreshes:[]');
    await sim.ui.refreshGadget('stats--view');
    await sim.ui.waitForContent('stats--view', '"origin":"gadget"', 15_000);
    // One listener, one entry: the first render's subscription went with it.
    expect(text('stats--view').match(/"origin":"gadget"/g)).toHaveLength(1);
  });

  it('refreshing something that is not a gadget is an error', async () => {
    await expect(sim.ui.refreshGadget('nope')).rejects.toThrow(/"nope" is not a jira:dashboardGadget module/);
  });

  it('the event name is the one the reference page documents', () => {
    expect(GADGET_REFRESH_EVENT).toBe('JIRA_DASHBOARD_GADGET_REFRESH');
  });
});

describe('a gadget in forge-sim dev', () => {
  const TEST_PORT = 15193;
  let sim: ForgeSimulator;
  let server: DevServer;
  let ws: WebSocket;
  let pushes: any[];

  const rpc = (method: string, params: any = {}): Promise<any> =>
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

  beforeAll(async () => {
    sim = new ForgeSimulator();
    await sim.deploy(FIXTURE);
    // The startup context is built once, for the first module.
    server = await createDevServer({
      port: TEST_PORT,
      simulator: sim,
      context: buildDefaultContext('stats--view', TYPE, undefined, undefined, sim.getManifest()),
    });
  });
  beforeEach(async () => {
    ws = new WebSocket(`ws://localhost:${server.port}`);
    await new Promise<void>((resolve, reject) => { ws.on('open', () => resolve()); ws.on('error', reject); });
    pushes = [];
    ws.on('message', (raw: Buffer) => {
      const msg = JSON.parse(raw.toString());
      if (!msg.requestId) pushes.push(msg);
    });
  });
  afterEach(() => { if (ws.readyState === WebSocket.OPEN) ws.close(); });
  afterAll(async () => {
    server.close();
    sim.ui.resetAll();
    await sim.stop();
  });

  it('each frame is served the keys of its own entry point', async () => {
    const view = await rpc('getContext', { moduleKey: 'stats--view' });
    expect(view.moduleKey).toBe('stats');
    expect('entryPoint' in view.extension).toBe(false);
    const edit = await rpc('getContext', { moduleKey: 'stats--edit' });
    expect(edit.moduleKey).toBe('stats');
    expect(edit.extension.entryPoint).toBe('edit');
    expect(edit.extension.gadget).toEqual({ id: gadgetId('stats') });
    const clock = await rpc('getContext', { moduleKey: 'clock' });
    expect(clock.moduleKey).toBe('clock');
    expect('entryPoint' in clock.extension).toBe(false);
    expect(clock.extension.gadget).toEqual({ id: gadgetId('clock') });
  });

  it('an edit frame\'s submit is the configuration both frames are served next, announced to the page', async () => {
    await rpc('viewSubmit', { moduleKey: 'stats--edit', payload: { jql: 'project = DEV', refresh: 5 } });
    expect(pushes.find((m) => m.type === 'hostStateUpdate')).toMatchObject({
      moduleKey: 'stats', key: 'gadgetConfiguration', value: { jql: 'project = DEV', refresh: 5 },
    });
    const view = await rpc('getContext', { moduleKey: 'stats--view' });
    expect(view.extension.gadgetConfiguration).toEqual({ jql: 'project = DEV', refresh: 5 });
    const edit = await rpc('getContext', { moduleKey: 'stats--edit' });
    expect(edit.extension.gadgetConfiguration).toEqual({ jql: 'project = DEV', refresh: 5 });
    // Not another gadget's.
    const clock = await rpc('getContext', { moduleKey: 'clock' });
    expect(clock.extension.gadgetConfiguration).toEqual({});
  });

  it('a view frame\'s submit stays an event', async () => {
    await rpc('viewSubmit', { moduleKey: 'clock', payload: { tz: 'UTC' } });
    expect(pushes.find((m) => m.type === 'hostStateUpdate')).toBeUndefined();
    const clock = await rpc('getContext', { moduleKey: 'clock' });
    expect(clock.extension.gadgetConfiguration).toEqual({});
  });

  it('the gear\'s refresh buttons push the plan to every frame', async () => {
    expect(await rpc('gadgetRefresh', { gadget: 'stats' })).toEqual({
      reload: [],
      event: { origin: 'gadget', gadgetId: gadgetId('stats') },
      audience: ['stats--view', 'stats--edit', 'clock'],
    });
    expect(pushes.filter((m) => m.type === 'gadgetRefresh')).toEqual([{
      type: 'gadgetRefresh',
      reload: [],
      event: { origin: 'gadget', gadgetId: gadgetId('stats') },
      audience: ['stats--view', 'stats--edit', 'clock'],
    }]);

    expect(await rpc('gadgetRefresh', { gadget: 'clock' })).toEqual({ reload: ['clock'], event: null, audience: [] });
    expect(await rpc('gadgetRefresh')).toEqual({
      reload: ['clock'], event: { origin: 'dashboard' }, audience: ['stats--view', 'stats--edit'],
    });
  });

  it('the dev page for a gadget with an edit view has View and Edit tabs, Save on Edit and the module type for the gear', () => {
    const modules = sim.getManifest()!.uiModules.map((module) => ({ module }));
    const groups = computeModulePageGroups(modules as any);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      baseKey: 'stats',
      type: TYPE,
      badge: 'Dashboard Gadget',
      submitMode: 'edit',
      frames: ['stats--view', 'stats--edit'],
      modes: [{ mode: 'view', label: 'View' }, { mode: 'edit', label: 'Edit' }],
    });
    const entry = generateModulePageEntry(groups[0], 1234, []);
    expect(entry).toContain('"moduleType":"jira:dashboardGadget"');
    expect(entry).toContain('"badge":"Dashboard Gadget"');
  });
});
