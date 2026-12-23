/**
 * Dev-server getContext / viewSubmit for a custom field's entry points.
 *
 * Under `forge-sim dev` the field's view and edit frames ask for
 * `<key>--view` / `<key>--edit`; each answer reports the manifest key as
 * moduleKey and its own entry point, on the startup-context branch (no
 * contextOptions: the `--issue` placement the server started with) and the
 * URL-driven branch alike. An edit frame's viewSubmit stores the value for
 * the issue that frame rendered on, and every later getContext for the
 * field on that issue reports it — one store with the headless channel
 * (sim.ui.getFieldValue).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { createSimulator, ForgeSimulator } from '../simulator.js';
import { createDevServer } from '../dev-server.js';
import type { DevServer } from '../dev-server.js';
import { buildForgeContext, customFieldId } from '../context.js';
import { WebSocket } from 'ws';

const MANIFEST = `
modules:
  jira:customFieldType:
    - key: risk-score
      name: Risk Score
      description: Weighted risk score
      type: number
      resolver:
        function: resolver
      view:
        resource: view-resource
        render: native
        experience:
          - issue-view
      edit:
        resource: edit-resource
        render: native
        experience:
          - issue-view
          - issue-create
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: view-resource
    path: src/view.tsx
  - key: edit-resource
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/dev-custom-field-test
  name: Dev Custom Field Test
`;

const ARI = 'ari:cloud:ecosystem::extension/dev-custom-field-test/sim-env/static/risk-score';

describe('Dev-server custom field entry points', () => {
  const TEST_PORT = 15193;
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
    // Mirror dev-command started with `--issue DEV-1`: the session's flags,
    // from which each frame's context is built, and the startup context of
    // the primary module, the field's view entry point.
    server = await createDevServer({
      port: TEST_PORT,
      simulator: sim,
      renderContext: { issueKey: 'DEV-1' },
      context: await buildForgeContext(sim, 'risk-score--view', 'jira:customFieldType', { issueKey: 'DEV-1' }),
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

  it('the view frame gets the manifest key, its entry point and the session\'s issue', async () => {
    const ctx = await rpc('getContext', { moduleKey: 'risk-score--view' });
    expect(ctx.moduleKey).toBe('risk-score');
    expect(ctx.extension).toMatchObject({
      type: 'jira:customFieldType',
      entryPoint: 'view',
      fieldId: customFieldId('risk-score'),
      fieldType: ARI,
      renderContext: 'issue-view',
      experience: 'issue-view',
      fieldValue: 42,
      issue: { key: 'DEV-1' },
    });
  });

  it('the edit frame reports entryPoint edit on the same field and issue', async () => {
    const ctx = await rpc('getContext', { moduleKey: 'risk-score--edit' });
    expect(ctx.moduleKey).toBe('risk-score');
    expect(ctx.extension.entryPoint).toBe('edit');
    expect(ctx.extension.fieldId).toBe(customFieldId('risk-score'));
    expect(ctx.extension.issue).toEqual(expect.objectContaining({ key: 'DEV-1' }));
  });

  it('a submit from the edit frame is the field value for that issue, on both frames and headless', async () => {
    await rpc('viewSubmit', { moduleKey: 'risk-score--edit', payload: 88 });
    expect((await rpc('getContext', { moduleKey: 'risk-score--view' })).extension.fieldValue).toBe(88);
    expect((await rpc('getContext', { moduleKey: 'risk-score--edit' })).extension.fieldValue).toBe(88);
    expect(sim.ui.getFieldValue('risk-score', 'DEV-1')).toBe(88);
  });

  it('a URL-driven placement is its own issue: own value, same field keys', async () => {
    const other = await rpc('getContext', { moduleKey: 'risk-score--view', contextOptions: { issueKey: 'DEV-2' } });
    expect(other.moduleKey).toBe('risk-score');
    expect(other.extension.entryPoint).toBe('view');
    expect(other.extension.issue.key).toBe('DEV-2');
    expect(other.extension.fieldId).toBe(customFieldId('risk-score'));
    expect(other.extension.fieldValue).toBe(42);

    await rpc('viewSubmit', { moduleKey: 'risk-score--edit', payload: 3, contextOptions: { issueKey: 'DEV-2' } });
    expect((await rpc('getContext', { moduleKey: 'risk-score--view', contextOptions: { issueKey: 'DEV-2' } })).extension.fieldValue).toBe(3);
    expect((await rpc('getContext', { moduleKey: 'risk-score--view' })).extension.fieldValue).toBe(88);
  });
});
