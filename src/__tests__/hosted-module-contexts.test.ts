/**
 * The extension keys the reference pages document for the Confluence
 * context menu, the Jira Service Management portal modules, the Bitbucket
 * pull request modules and a macro in the editor: each is a registry
 * descriptor (src/module-types/descriptors/hosted.ts, macro.ts), so the
 * headless builder, the startup builder and the dev server hand a frame the
 * same sample. docs/reference/module-contexts.md.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocket } from 'ws';
import { createSimulator, type ForgeSimulator } from '../simulator.js';
import { createDevServer, type DevServer } from '../dev-server.js';
import { buildDefaultContext, buildForgeContext, type RenderContextOptions } from '../context.js';

const PORTAL = [
  'portalRequestDetail', 'portalRequestDetailPanel', 'portalRequestViewAction',
  'portalRequestCreatePropertyPanel', 'portalHeader', 'portalSubheader', 'portalFooter',
  'portalProfilePanel', 'portalUserMenuAction',
];
const PULL_REQUEST = ['repoPullRequestAction', 'repoPullRequestCard', 'repoPullRequestOverviewPanel'];

const mod = (type: string, key: string) => `  ${type}:
    - key: ${key}
      title: ${key}
      resource: ui
      render: native
`;

const MANIFEST = `
modules:
${mod('confluence:contextMenu', 'menu')}${PORTAL.map((n) => mod(`jiraServiceManagement:${n}`, n)).join('')}${PULL_REQUEST.map((n) => mod(`bitbucket:${n}`, n)).join('')}  macro:
    - key: plain
      title: Plain
      resource: ui
      render: native
    - key: note
      title: Note
      resource: ui
      render: native
      config:
        resource: ui
        render: native
resources:
  - key: ui
    path: src/frontend.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/hosted-module-contexts
`;

const SITE = 'https://sim-site.atlassian.net';

describe('documented extension keys for hosted module types', () => {
  let sim: ForgeSimulator;
  let server: DevServer;
  let ws: WebSocket;

  const typeOf = (key: string) => sim.getManifest()!.uiModules.find((m) => m.key === key)!.type;
  const ext = async (key: string, options?: RenderContextOptions) =>
    (await buildForgeContext(sim, key, typeOf(key), options)).extension;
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
    sim = createSimulator();
    await sim.loadManifest(MANIFEST);
    sim.productApi.mockRoutes('confluence', {
      'GET /rest/api/content/12345': { id: '12345', type: 'page', space: { key: 'DOCS', id: '98' } },
    });
    server = await createDevServer({ port: 15201, simulator: sim });
    ws = new WebSocket(`ws://localhost:${server.port}`);
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });
  });

  afterAll(async () => {
    ws.close();
    server.close();
    await sim.stop();
  });

  it('the startup builder and the dev server hand every frame what the headless builder does', async () => {
    for (const frame of sim.getManifest()!.uiModules) {
      const headless = await ext(frame.key);
      expect(buildDefaultContext(frame.key, frame.type, undefined, undefined, sim.getManifest()).extension, frame.key).toEqual(headless);
      expect((await rpc('getContext', { moduleKey: frame.key })).extension, frame.key).toEqual(headless);
    }
  });

  describe('confluence:contextMenu', () => {
    it('has a selected text and a location with no placement', async () => {
      expect(await ext('menu')).toEqual({
        type: 'confluence:contextMenu',
        selectedText: 'Sample selected text',
        location: `${SITE}/wiki`,
      });
    });

    it('a hydrated content gains subtype null, and the location is its page', async () => {
      expect(await ext('menu', { contentId: '12345' })).toEqual({
        type: 'confluence:contextMenu',
        content: { id: '12345', type: 'page', subtype: null },
        space: { key: 'DOCS', id: '98' },
        contentId: '12345',
        spaceKey: 'DOCS',
        selectedText: 'Sample selected text',
        location: `${SITE}/wiki/spaces/DOCS/pages/12345`,
      });
    });

    it('the caller\'s selection and subtype win', async () => {
      const e = await ext('menu', { context: { selectedText: 'this bit', content: { id: '7', type: 'page', subtype: 'live' } } });
      expect(e.selectedText).toBe('this bit');
      expect(e.content.subtype).toBe('live');
    });
  });

  describe('Jira Service Management portal modules', () => {
    const onRequest = {
      portal: { id: 1 },
      request: { typeId: 1, key: 'SIM-1' },
      location: `${SITE}/servicedesk/customer/portal/1/SIM-1`,
    };

    it.each(['portalRequestDetail', 'portalRequestDetailPanel', 'portalRequestViewAction'])('%s is on a request', async (key) => {
      expect(await ext(key)).toEqual({ type: `jiraServiceManagement:${key}`, ...onRequest });
    });

    it('the create panel has a portal and a request type, and no request yet', async () => {
      expect(await ext('portalRequestCreatePropertyPanel')).toEqual({
        type: 'jiraServiceManagement:portalRequestCreatePropertyPanel',
        portal: { id: 1 },
        request: { typeId: 1 },
        location: `${SITE}/servicedesk/customer/portal/1/create/1`,
      });
    });

    it.each(['portalHeader', 'portalSubheader', 'portalFooter'])('%s reports its page: a request view by default', async (key) => {
      expect(await ext(key)).toEqual({ type: `jiraServiceManagement:${key}`, page: 'view_request', ...onRequest });
    });

    it('a header on another page carries what that page has', async () => {
      expect(await ext('portalHeader', { context: { page: 'help_center' } })).toEqual({
        type: 'jiraServiceManagement:portalHeader',
        page: 'help_center',
        location: `${SITE}/servicedesk/customer/portals`,
      });
      expect(await ext('portalHeader', { context: { page: 'portal', portal: { id: 9 } } })).toEqual({
        type: 'jiraServiceManagement:portalHeader',
        page: 'portal',
        portal: { id: 9 },
        location: `${SITE}/servicedesk/customer/portal/9`,
      });
    });

    it('a caller\'s request key keeps the sample type id beside it, and names the location', async () => {
      expect(await ext('portalRequestDetail', { context: { request: { key: 'DESK-42' } } })).toEqual({
        type: 'jiraServiceManagement:portalRequestDetail',
        portal: { id: 1 },
        request: { key: 'DESK-42', typeId: 1 },
        location: `${SITE}/servicedesk/customer/portal/1/DESK-42`,
      });
    });

    it('the profile panel has its page, the user menu action only a location', async () => {
      expect(await ext('portalProfilePanel')).toEqual({
        type: 'jiraServiceManagement:portalProfilePanel',
        page: 'profile',
        location: `${SITE}/servicedesk/customer/user/profile`,
      });
      expect(await ext('portalUserMenuAction')).toEqual({
        type: 'jiraServiceManagement:portalUserMenuAction',
        location: `${SITE}/servicedesk/customer/portals`,
      });
    });
  });

  describe('Bitbucket pull request modules', () => {
    it.each(PULL_REQUEST)('%s has a repository and a pull request', async (key) => {
      const e = await ext(key);
      expect(e).toEqual({
        type: `bitbucket:${key}`,
        repository: { uuid: '{00000000-0000-4000-8000-000000000001}' },
        pullRequest: { id: 1 },
        location: 'https://bitbucket.org/sim-workspace/sim-repo/pull-requests/1',
      });
      expect(Number.isInteger(e.pullRequest.id)).toBe(true);
    });

    it('the caller\'s pull request is the one in the location', async () => {
      const e = await ext('repoPullRequestCard', { context: { pullRequest: { id: 77 } } });
      expect(e.pullRequest).toEqual({ id: 77 });
      expect(e.location).toMatch(/\/pull-requests\/77$/);
    });
  });

  describe('a macro in the editor', () => {
    it('isConfiguring is true on the config frame only; nothing is being inserted', async () => {
      expect((await ext('note--config')).macro).toEqual({ isConfiguring: true, isInserting: false });
      expect((await ext('note--view')).macro).toEqual({ isConfiguring: false, isInserting: false });
      expect((await ext('plain')).macro).toEqual({ isConfiguring: false, isInserting: false });
    });

    it('a body the caller passes sits beside the flags; there is none otherwise', async () => {
      const body = { type: 'doc', version: 1, content: [] };
      expect((await ext('note--view', { context: { macro: { body } } })).macro)
        .toEqual({ body, isConfiguring: false, isInserting: false });
      expect('body' in (await ext('note--view')).macro).toBe(false);
    });

    it('a config the caller passes stands whole beside a stored one', async () => {
      sim.ui.recordFrameSubmit('note--config', { config: { a: 1, b: 2 } }, (await ext('note--config')));
      expect((await ext('note--view')).config).toEqual({ a: 1, b: 2 });
      expect((await ext('note--view', { context: { config: { a: 9 } } })).config).toEqual({ a: 9 });
    });
  });

});
