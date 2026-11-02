/**
 * Dev-server getContext — context.theme follows the frame, context.permissions
 * the manifest.
 *
 * The browser bridge sends the page's color mode (`hostTheme`) with every
 * getContext RPC; the server answers with that theme state in place of the
 * headless default, so view.getContext().theme and useTheme() describe what
 * the page is showing, as the real host's would. permissions is what the
 * deployed manifest grants, on every branch of the context builder: the
 * startup context, a per-module rebuild, and a URL-driven placement.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createSimulator, ForgeSimulator } from '../simulator.js';
import { createDevServer } from '../dev-server.js';
import type { DevServer } from '../dev-server.js';
import { buildDefaultContext } from '../context.js';
import { WebSocket } from 'ws';

const MANIFEST = `
modules:
  jira:issuePanel:
    - key: perm-panel
      title: Permissions Panel
      icon: https://example.com/icon.svg
      resource: main
      render: native
      resolver:
        function: resolver
  jira:globalPage:
    - key: perm-page
      title: Permissions Page
      icon: https://example.com/icon.svg
      resource: main
      render: native
      resolver:
        function: resolver
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: main
    path: src/frontend.tsx
permissions:
  scopes:
    - read:jira-work
  external:
    fetch:
      backend:
        - address: https://api.example.com
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/theme-permissions-test
  name: Theme Permissions Test
`;

const GRANTED = { scopes: ['read:jira-work'], external: { fetch: { backend: [{ address: 'https://api.example.com' }] } } };
const THEME = (colorMode: string) => ({ colorMode, light: 'light', dark: 'dark', spacing: 'spacing' });

describe('Dev-server getContext — theme from the frame, permissions from the manifest', () => {
  const TEST_PORT = 15192;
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
    // Mirror dev-command: the startup context is built once for the primary
    // module, with the deployed manifest.
    server = await createDevServer({
      port: TEST_PORT,
      simulator: sim,
      context: buildDefaultContext('perm-panel', 'jira:issuePanel', undefined, undefined, sim.getManifest()),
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

  it('serves the theme state for the color mode the frame reports', async () => {
    const dark = await rpc('getContext', { moduleKey: 'perm-panel', hostTheme: { colorMode: 'dark' } });
    expect(dark.theme).toEqual(THEME('dark'));
    const light = await rpc('getContext', { moduleKey: 'perm-panel', hostTheme: { colorMode: 'light' } });
    expect(light.theme).toEqual(THEME('light'));
  });

  it('falls back to the light default when the frame reports nothing usable', async () => {
    expect((await rpc('getContext', { moduleKey: 'perm-panel' })).theme).toEqual(THEME('light'));
    expect((await rpc('getContext', { moduleKey: 'perm-panel', hostTheme: { colorMode: 'auto' } })).theme).toEqual(THEME('light'));
  });

  it('applies the frame theme to a URL-driven placement too', async () => {
    const ctx = await rpc('getContext', {
      moduleKey: 'perm-page',
      contextOptions: { issueKey: 'TEST-1' },
      hostTheme: { colorMode: 'dark' },
    });
    expect(ctx.theme).toEqual(THEME('dark'));
    expect(ctx.extension.type).toBe('jira:globalPage');
  });

  it('grants what the manifest declares on every branch', async () => {
    expect((await rpc('getContext', { moduleKey: 'perm-panel' })).permissions).toEqual(GRANTED);
    expect((await rpc('getContext', { moduleKey: 'perm-page' })).permissions).toEqual(GRANTED);
    expect((await rpc('getContext', { moduleKey: 'perm-page', contextOptions: { accountId: 'u-1' } })).permissions).toEqual(GRANTED);
  });
});
