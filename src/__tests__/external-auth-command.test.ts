/**
 * `forge-sim auth --provider <key>` driven end to end: the command prints the
 * authorization URL, opens the browser, waits on its own callback listener,
 * exchanges the code and saves the token under the default Atlassian account.
 *
 * HERMETIC: HOME points at a temp dir before any import (the credential
 * store's global path is computed when credentials.ts loads). The provider is
 * a loopback HTTP server, `node:child_process.exec` is replaced so no browser
 * opens, and the callback listener binds a free port, not 5173.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const hermetic = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-sim-provider-auth-home-'));
  const prevHome = process.env.HOME;
  process.env.HOME = home;
  return { home, prevHome, opened: [] as string[] };
});

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  exec: (command: string, callback?: (err: Error | null, stdout: string, stderr: string) => void) => {
    hermetic.opened.push(command);
    callback?.(null, '', '');
  },
}));

const { externalAuthCommand } = await import('../auth/external-auth-command.js');
const { ensureCallbackHost } = await import('../auth/standalone-callback-host.js');
const { getOAuthCallbackRegistry, _resetOAuthCallbackRegistryForTests, OAUTH_CALLBACK_PATH } =
  await import('../auth/oauth-callback-registry.js');
const { ExternalAuthStore } = await import('../external-auth-store.js');
const { parseManifest } = await import('../manifest.js');
const { createSimulator } = await import('../simulator.js');
const { createApiHandler } = await import('../tools/api.js');

const ACCOUNT_ID = 'tester-1';

function manifestYaml(providerPort: number): string {
  // No `app.name`: a manifest written by `forge create` has none.
  return `
app:
  id: ari:cloud:ecosystem::app/provider-auth-command
  runtime:
    name: nodejs22.x
modules:
  function:
    - key: resolver
      handler: index.handler
remotes:
  - key: acme-api
    baseUrl: http://127.0.0.1:${providerPort}
permissions:
  external:
    fetch:
      backend:
        - remote: acme-api
providers:
  auth:
    - key: acme
      name: Acme
      type: oauth2
      clientId: acme-client-id
      scopes:
        - read
      remotes:
        - acme-api
      bearerMethod: authorization-header
      actions:
        authorization:
          remote: acme-api
          path: /authorize
        exchange:
          remote: acme-api
          path: /token
        retrieveProfile:
          remote: acme-api
          path: /me
          resolvers:
            id: id
            displayName: name
`;
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('bind failed');
  return address.port;
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/** A port nothing is listening on. */
async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

/** The URL the command handed to the browser opener. */
function openedUrl(): URL {
  const quoted = hermetic.opened[0].match(/"(http[^"]+)"/);
  if (!quoted) throw new Error(`no URL in opener command: ${hermetic.opened[0]}`);
  return new URL(quoted[1]);
}

function storeAccount(): void {
  mkdirSync(join(hermetic.home, '.forge-sim'), { recursive: true });
  writeFileSync(join(hermetic.home, '.forge-sim', 'credentials.json'), JSON.stringify({
    accounts: [{
      id: ACCOUNT_ID, name: 'Tester', email: 'tester@forge-sim-test.invalid',
      site: 'forge-sim-test.invalid', cloudId: 'cloud-1', accountId: 'aaid-1',
      authType: 'pat', accessToken: 'pat-token', refreshToken: '', expiresAt: 0, scopes: [], default: true,
    }],
    thirdParty: {},
  }));
}

describe('forge-sim auth --provider', () => {
  let provider: Server;
  let providerPort: number;
  let exchanges: string[];
  let appDir: string;
  let manifestPath: string;
  let output: string[];

  beforeAll(async () => {
    provider = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (req.method === 'POST' && url.pathname === '/token') {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          exchanges.push(body);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ access_token: 'acme-access', refresh_token: 'acme-refresh', expires_in: 3600 }));
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/me') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'acme-user-1', name: 'Acme Tester' }));
        return;
      }
      res.writeHead(404).end();
    });
    providerPort = await listen(provider);
  });

  afterAll(async () => {
    await close(provider);
    if (hermetic.prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = hermetic.prevHome;
    rmSync(hermetic.home, { recursive: true, force: true });
  });

  beforeEach(() => {
    hermetic.opened.length = 0;
    exchanges = [];
    output = [];
    vi.spyOn(console, 'log').mockImplementation((...args) => { output.push(args.join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...args) => { output.push(args.join(' ')); });
    appDir = mkdtempSync(join(tmpdir(), 'forge-sim-provider-auth-app-'));
    manifestPath = join(appDir, 'manifest.yml');
    writeFileSync(manifestPath, manifestYaml(providerPort));
    mkdirSync(join(appDir, '.forge-sim'), { recursive: true });
    writeFileSync(join(appDir, '.forge-sim', 'providers.json'), JSON.stringify({ acme: { clientSecret: 'acme-secret' } }));
    storeAccount();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetOAuthCallbackRegistryForTests();
    rmSync(appDir, { recursive: true, force: true });
    rmSync(join(hermetic.home, '.forge-sim'), { recursive: true, force: true });
  });

  it('opens the browser, takes the callback, and saves the token under the default account', async () => {
    const port = await freePort();
    const run = externalAuthCommand({ provider: 'acme', appDir, manifestPath, port });

    await vi.waitFor(() => expect(hermetic.opened).toHaveLength(1));
    const authUrl = openedUrl();
    const redirectUri = `http://localhost:${port}${OAUTH_CALLBACK_PATH}`;
    expect(authUrl.origin + authUrl.pathname).toBe(`http://127.0.0.1:${providerPort}/authorize`);
    expect(authUrl.searchParams.get('client_id')).toBe('acme-client-id');
    expect(authUrl.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(output.join('\n')).toContain(authUrl.toString());

    // The provider sends the browser back to the command's own listener.
    const state = authUrl.searchParams.get('state');
    const callback = await fetch(`http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}?state=${state}&code=the-code`);
    expect(callback.status).toBe(200);
    await run;

    const exchanged = new URLSearchParams(exchanges[0]);
    expect(exchanged.get('code')).toBe('the-code');
    expect(exchanged.get('client_secret')).toBe('acme-secret');
    expect(exchanged.get('redirect_uri')).toBe(redirectUri);

    const saved = JSON.parse(readFileSync(join(appDir, '.forge-sim', 'credentials.json'), 'utf-8'));
    expect(saved.thirdParty[ACCOUNT_ID].acme).toMatchObject({
      provider: 'acme',
      accessToken: 'acme-access',
      refreshToken: 'acme-refresh',
      account: { id: 'acme-user-1', displayName: 'Acme Tester' },
    });
    expect(output.join('\n')).toContain('Authorized with Acme');

    // The listener is gone once the command returns.
    await expect(fetch(`http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`)).rejects.toThrow();
  });

  it('reports a provider that refuses the authorization and saves nothing', async () => {
    const port = await freePort();
    const run = externalAuthCommand({ provider: 'acme', appDir, manifestPath, port });

    await vi.waitFor(() => expect(hermetic.opened).toHaveLength(1));
    const state = openedUrl().searchParams.get('state');
    await fetch(`http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}?state=${state}&error=access_denied`);
    await run;

    expect(exchanges).toHaveLength(0);
    expect(output.join('\n')).toContain('OAuth failed');
    expect(existsSync(join(appDir, '.forge-sim', 'credentials.json'))).toBe(false);
  });

  it('stops before the browser when no Atlassian account is stored', async () => {
    rmSync(join(hermetic.home, '.forge-sim', 'credentials.json'));
    const port = await freePort();

    await externalAuthCommand({ provider: 'acme', appDir, manifestPath, port });

    expect(hermetic.opened).toHaveLength(0);
    expect(output.join('\n')).toContain('No Atlassian account is stored');
    expect(output.join('\n')).toContain('`forge-sim auth --provider acme`');
    // Nothing is listening: the command never started a flow.
    await expect(fetch(`http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`)).rejects.toThrow();
  });

  it('points at the Tools UI when forge-sim dev holds the callback port', async () => {
    // The Tools API as dev mounts it, serving an app whose manifest has no `app.name`.
    const sim = createSimulator();
    const handler = createApiHandler(sim, await parseManifest(manifestPath));
    const dev = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/__tools/api/')) { res.writeHead(404).end(); return; }
      url.pathname = url.pathname.slice('/__tools'.length);
      void handler(req, res, url);
    });
    const port = await listen(dev);
    try {
      await expect(ensureCallbackHost({ port })).rejects.toThrow(/forge-sim dev is running on port/);

      await externalAuthCommand({ provider: 'acme', appDir, manifestPath, port });
      expect(hermetic.opened).toHaveLength(0);
      expect(output.join('\n')).toContain('Tools UI Providers panel');
    } finally {
      await close(dev);
      await sim.stop();
    }
  });

  it('says the port is taken when something other than forge-sim dev holds it', async () => {
    const other = createServer((_req, res) => { res.writeHead(404).end(); });
    const port = await listen(other);
    try {
      await expect(ensureCallbackHost({ port })).rejects.toThrow(/in use but not by forge-sim dev/);
    } finally {
      await close(other);
    }
  });
});

describe('sim.externalAuth.interactiveOAuthFlow', () => {
  beforeEach(() => { hermetic.opened.length = 0; });
  afterEach(() => { vi.restoreAllMocks(); _resetOAuthCallbackRegistryForTests(); });

  it('opens the browser itself when no onAuthUrl handler is set', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'forge-sim-provider-auth-flow-'));
    try {
      writeFileSync(join(dir, 'manifest.yml'), manifestYaml(1));
      const manifest = await parseManifest(join(dir, 'manifest.yml'));
      const store = new ExternalAuthStore();
      store.loadFromManifest(manifest.authProviders, manifest.remotes);
      store.setSecret('acme', 'acme-secret');

      const flow = store.interactiveOAuthFlow('acme');
      await vi.waitFor(() => expect(hermetic.opened).toHaveLength(1));
      const state = openedUrl().searchParams.get('state') ?? '';

      // The provider refuses: the flow ends with null and no exchange is attempted.
      await getOAuthCallbackRegistry().handle({ state, error: 'access_denied' });
      await expect(flow).resolves.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
