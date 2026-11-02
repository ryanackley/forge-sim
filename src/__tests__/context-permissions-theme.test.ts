/**
 * context.permissions and context.theme are set on every rendered context,
 * the way real Forge sets them: `permissions` is what the manifest grants
 * (RuntimePermissions in node_modules/@forge/bridge/out/types.d.ts — "the
 * scopes and external permissions that the app has been granted, as
 * configured in the manifest.yml file"), `theme` the host's theme state.
 * Without them the real packages fail closed: usePermissions() errors
 * "This feature is not available yet"
 * (node_modules/@forge/react/out/hooks/usePermissions.js), checkPermissions()
 * returns `{ granted: false, missing: null }` for everything, and useTheme()
 * stays null (node_modules/@forge/react/out/hooks/useTheme.js).
 *
 * Fixture: src/__tests__/fixtures/permissions-app — scopes plus
 * `permissions.external`, a UI Kit panel that prints what the real hooks
 * answer, and a resolver that asks the backend package the same questions.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { fileURLToPath } from 'node:url';
import { createSimulator, parseManifestContent, runtimePermissions, themeState, type ForgeSimulator } from '../index.js';

const PERMISSIONS_APP = fileURLToPath(new URL('./fixtures/permissions-app', import.meta.url));

function textNodes(doc: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n?.type === 'String' && typeof n.props?.text === 'string') out.push(n.props.text);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(doc);
  return out;
}

// `external` as written: the object form, which both packages read through
// their extractUrlString (node_modules/@forge/bridge/out/permissions/permissionsUtil.js).
const GRANTED = {
  scopes: ['read:jira-work', 'storage:app'],
  external: {
    fetch: { backend: [{ address: 'https://api.example.com' }] },
    images: [{ address: 'https://images.example.com' }],
  },
};

describe('runtimePermissions(manifest)', () => {
  const manifest = (permissions: string) => parseManifestContent(`
modules:
  function:
    - key: fn
      handler: index.handler
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/perm-shape
${permissions}
`);

  it('is the scopes array and the external block as written', () => {
    const m = manifest(`
permissions:
  scopes:
    - read:jira-work
    - storage:app
  external:
    fetch:
      backend:
        - address: https://api.example.com
    images:
      - address: https://images.example.com
`);
    expect(runtimePermissions(m)).toEqual(GRANTED);
  });

  it('lists the scope names of the map form, allowImpersonation included', () => {
    const m = manifest(`
permissions:
  scopes:
    read:jira-work: {}
    write:jira-work:
      allowImpersonation: true
`);
    expect(runtimePermissions(m)).toEqual({ scopes: ['read:jira-work', 'write:jira-work'], external: {} });
  });

  it('grants nothing without a permissions section or a manifest', () => {
    expect(runtimePermissions(manifest(''))).toEqual({ scopes: [], external: {} });
    expect(runtimePermissions(null)).toEqual({ scopes: [], external: {} });
  });

  it('hands out copies, so a context override cannot edit the manifest', () => {
    const m = manifest('permissions:\n  scopes:\n    - read:jira-work\n');
    runtimePermissions(m).scopes.push('write:jira-work');
    expect(m.permissions).toEqual(['read:jira-work']);
  });
});

describe('the rendered context', () => {
  let sim: ForgeSimulator;

  beforeEach(async () => {
    sim = createSimulator();
    await sim.deploy(PERMISSIONS_APP);
  });

  afterEach(async () => {
    await sim.stop();
  });

  it('carries the manifest grants and a light theme by default', async () => {
    await sim.ui.render('perm-panel');
    const ctx = sim.ui.getContext('perm-panel')!;
    expect(ctx.permissions).toEqual(GRANTED);
    expect(ctx.theme).toEqual({ colorMode: 'light', light: 'light', dark: 'dark', spacing: 'spacing' });
    expect(themeState()).toEqual(ctx.theme);
    // Still absent, as for an unlicensed app in a development environment.
    expect(ctx.license).toBeUndefined();
    expect(ctx.surfaceColor).toBeUndefined();
    expect(ctx.userAccess).toBeUndefined();
  });

  it('is what the real usePermissions / checkPermissions / useTheme answer from', async () => {
    const doc = await sim.ui.waitForContent('perm-panel', 'declared:true:null', 15_000);
    const lines = textNodes(doc);
    expect(lines).toContain('declared:true:null');
    // An undeclared scope and an undeclared egress host come back as what is missing.
    expect(lines).toContain(
      'undeclared:false:' + JSON.stringify({ scopes: ['write:jira-work'], external: { fetch: { backend: ['https://other.example.net'] } } }),
    );
    expect(lines).toContain('theme:light');
    expect(lines).toContain('check:' + JSON.stringify({ granted: true, missing: null }));
  });

  it('agrees with what the backend package answers from the runtime seam', async () => {
    const backend = await sim.invoke('backendPermissions', {});
    expect(backend).toEqual({ declared: true, undeclared: false, canFetch: true, cannotFetch: false });
  });

  it('a context override models an installation that lags the manifest, and a dark host', async () => {
    await sim.ui.render('perm-panel', {
      context: { permissions: { scopes: ['storage:app'] }, theme: { colorMode: 'dark' } },
    });
    const ctx = sim.ui.getContext('perm-panel')!;
    expect(ctx.permissions).toEqual({ scopes: ['storage:app'] });
    expect(ctx.theme).toEqual({ colorMode: 'dark' });

    const doc = await sim.ui.waitForContent('perm-panel', 'theme:dark', 15_000);
    const lines = textNodes(doc);
    expect(lines).toContain('theme:dark');
    // read:jira-work is no longer granted; the egress hosts went with `external`.
    expect(lines.find((l) => l.startsWith('declared:'))).toBe(
      'declared:false:' + JSON.stringify({
        scopes: ['read:jira-work'],
        external: { fetch: { backend: ['https://api.example.com/v1/items'] }, images: ['https://images.example.com/logo.png'] },
      }),
    );
  });
});
