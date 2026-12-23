/**
 * What a deploy evicts from Node's CommonJS cache, and what it leaves.
 *
 * A deploy drops the modules it loaded last time, so a redeploy runs fresh
 * code and releases the old: the previous bundle under
 * `<app>/.forge-sim/bundles/`, and for a manual-packaged app everything under
 * `app.package.path`, which is loaded as it is.
 *
 * Nothing else under the app directory belongs to the deploy. A project's own
 * `node_modules` hold what its test files loaded, React included: evicting
 * them hands the next `require('react')` a second copy while the ES module
 * loader keeps the first, and a render then fails with
 * "Cannot read properties of null (reading 'useState')".
 *
 * The scratch apps here have a real `node_modules` directory. A link to the
 * repo's would resolve to a path outside the app, where no eviction reaches.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { createSimulator, type ForgeSimulator } from '../simulator.js';
import { deploy, deployBundleDir } from '../deployer.js';

const nativeRequire = createRequire(import.meta.url);

/** The require-cache keys under `dir`. Keys are real paths. */
function cachedUnder(dir: string): string[] {
  const prefix = realpathSync(dir) + sep;
  return Object.keys(nativeRequire.cache).filter((key) => key.startsWith(prefix));
}

const WEBTRIGGER = `
modules:
  webtrigger:
    - key: hook
      function: hook-fn
  function:
    - key: hook-fn
      handler: index.run
`;

const BUNDLED_MANIFEST = `
app:
  id: ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555
  runtime:
    name: nodejs22.x
${WEBTRIGGER}`;

const MANUAL_MANIFEST = `
app:
  id: ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555
  runtime:
    name: nodejs22.x
  package:
    bundler: manual@2026
    path: out
${WEBTRIGGER}`;

describe('what a deploy evicts from the require cache', () => {
  let appDir: string;
  let sim: ForgeSimulator;

  /** A dependency installed in the project, as `npm install` leaves one. */
  async function installProbe(): Promise<string> {
    const dir = join(appDir, 'node_modules', 'probe-dep');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'package.json'), '{ "name": "probe-dep", "main": "index.js" }', 'utf8');
    await writeFile(join(dir, 'index.js'), 'module.exports = { loadedAt: Symbol("probe-dep") };', 'utf8');
    return join(dir, 'index.js');
  }

  beforeEach(async () => {
    appDir = await mkdtemp(join(tmpdir(), 'forge-sim-require-cache-'));
    sim = createSimulator();
  });

  afterEach(async () => {
    await sim.stop();
    await rm(appDir, { recursive: true, force: true });
  });

  describe('a bundled app', () => {
    beforeEach(async () => {
      await writeFile(join(appDir, 'manifest.yml'), BUNDLED_MANIFEST, 'utf8');
      await mkdir(join(appDir, 'src'), { recursive: true });
      await writeFile(
        join(appDir, 'src', 'index.js'),
        `export const run = () => ({ statusCode: 200, body: 'v1' });`,
        'utf8',
      );
    });

    it("keeps a module the project loaded from its own node_modules", async () => {
      const probe = await installProbe();
      const before = nativeRequire(probe);

      const result = await deploy(sim, appDir);
      expect(result.errors).toEqual([]);

      // The same instance, not a second evaluation of the file.
      expect(nativeRequire(probe)).toBe(before);
    });

    it('keeps it across a redeploy too', async () => {
      const probe = await installProbe();
      await deploy(sim, appDir);
      const before = nativeRequire(probe);

      await deploy(sim, appDir);
      expect(nativeRequire(probe)).toBe(before);
    });

    it("releases the previous deploy's bundle", async () => {
      await deploy(sim, appDir);
      const first = cachedUnder(deployBundleDir(appDir));
      // Guards the check below: the deploy did load its bundle through require.
      expect(first.length).toBeGreaterThan(0);

      await deploy(sim, appDir);
      const second = cachedUnder(deployBundleDir(appDir));
      expect(second.length).toBeGreaterThan(0);
      expect(second.filter((key) => first.includes(key))).toEqual([]);
    });

    it('runs the edited handler after a redeploy', async () => {
      await deploy(sim, appDir);
      expect((await sim.fireWebTrigger('hook')).body).toBe('v1');

      await writeFile(
        join(appDir, 'src', 'index.js'),
        `export const run = () => ({ statusCode: 200, body: 'v2' });`,
        'utf8',
      );
      await deploy(sim, appDir);
      expect((await sim.fireWebTrigger('hook')).body).toBe('v2');
    });
  });

  describe('a manual-packaged app', () => {
    let helper: string;

    beforeEach(async () => {
      await writeFile(join(appDir, 'manifest.yml'), MANUAL_MANIFEST, 'utf8');
      await mkdir(join(appDir, 'out'), { recursive: true });
      helper = join(appDir, 'out', 'helper.cjs');
      await writeFile(helper, `module.exports = { loadedAt: Symbol('helper') };`, 'utf8');
      await writeFile(
        join(appDir, 'out', 'index.js'),
        `module.exports.run = () => ({ statusCode: 200, body: 'manual' });`,
        'utf8',
      );
    });

    it('evicts what is inside app.package.path', async () => {
      const before = nativeRequire(helper);

      const result = await deploy(sim, appDir);
      expect(result.errors).toEqual([]);

      // A fresh evaluation: the package directory is the app's code, loaded
      // as it is, and a redeploy must not serve the old copy of any of it.
      expect(nativeRequire(helper)).not.toBe(before);
    });

    it("keeps the project's node_modules, which are outside app.package.path", async () => {
      const probe = await installProbe();
      const before = nativeRequire(probe);

      await deploy(sim, appDir);
      expect(nativeRequire(probe)).toBe(before);
    });
  });
});
