/**
 * One live simulator per process.
 *
 * The three seams the real @forge/* packages talk to are process globals
 * (src/shims/globals.ts), so only one simulator can own them: whichever
 * bound them last. These tests pin what that implies for the lifecycle:
 * a second live simulator warns, a deploy binds the deploying simulator
 * whether or not the app has UI resources, and sim.stop() releases what the
 * simulator put in the process (the seams, process.env, the bridge call
 * log, the global reference) so the next simulator starts clean.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import * as forgeKvs from '@forge/kvs';
import { createSimulator, getSimulator, type ForgeSimulator } from '../simulator.js';

const CTX_ECHO = fileURLToPath(new URL('./fixtures/ctx-echo', import.meta.url));
const SIMPLE_PANEL = fileURLToPath(new URL('./fixtures/simple-panel', import.meta.url));
const ENV_KEY = 'FORGE_SIM_LIFECYCLE_TEST_FLAG';

const sims: ForgeSimulator[] = [];
function fresh(): ForgeSimulator {
  const sim = createSimulator();
  sims.push(sim);
  return sim;
}

afterEach(async () => {
  for (const sim of sims.splice(0)) await sim.stop();
  delete process.env[ENV_KEY];
  vi.restoreAllMocks();
});

describe('one live simulator per process', () => {
  it('constructing a second simulator while the first is live warns, once per process', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const first = fresh();
    expect(warn).not.toHaveBeenCalled();

    fresh();
    const warnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('second simulator'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('Call sim.stop() on a simulator before constructing the next');

    // A third live one does not repeat the warning; a construction after a
    // stop was never a problem in the first place.
    fresh();
    await first.stop();
    fresh();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('second simulator'))).toHaveLength(1);
  });

  it('a deploy binds the deploying simulator even without UI resources', async () => {
    const a = fresh();
    const b = fresh();
    expect(getSimulator()).toBe(b);

    // ctx-echo has a resource; deploy it to A and the seams point at A again…
    await a.deploy(CTX_ECHO);
    expect(getSimulator()).toBe(a);

    // …and a backend-only deploy to B binds B, the same way.
    await b.deploy(fileURLToPath(new URL('./fixtures/webtrigger-app', import.meta.url)));
    expect(getSimulator()).toBe(b);
  });
});

describe('sim.stop() releases what the simulator put in the process', () => {
  it('unbinds the seams: a late backend call from its app code fails naming the stop', async () => {
    const sim = fresh();
    await sim.deploy(CTX_ECHO);
    await forgeKvs.kvs.set('before-stop', 1);
    expect(await sim.kvs.get('before-stop')).toBe(1);

    await sim.stop();
    sims.length = 0;

    await expect(forgeKvs.kvs.set('after-stop', 2)).rejects.toThrow(/no live simulator .*has been stopped/);
    expect(() => getSimulator()).toThrow(/no live simulator/);
    expect(await sim.kvs.get('after-stop')).toBeUndefined();
  });

  it('restores the process.env keys a deploy injected', async () => {
    const sim = fresh();
    sim.setVariables({ [ENV_KEY]: 'on' });
    await sim.deploy(CTX_ECHO);
    expect(process.env[ENV_KEY]).toBe('on');

    await sim.stop();
    sims.length = 0;
    expect(process.env[ENV_KEY]).toBeUndefined();

    // The next simulator starts without the earlier app's flags.
    const next = fresh();
    await next.deploy(CTX_ECHO);
    expect(process.env[ENV_KEY]).toBeUndefined();
  });

  it('clears the bridge call log, so a new simulator does not inherit it', async () => {
    const sim = fresh();
    await sim.deploy(SIMPLE_PANEL);
    await sim.ui.render('simple-panel');
    expect(sim.ui.getBridgeCalls().length).toBeGreaterThan(0);

    await sim.stop();
    sims.length = 0;
    const next = fresh();
    expect(next.ui.getBridgeCalls()).toEqual([]);
  });

  it('stopping a superseded simulator leaves the live one bound', async () => {
    const a = fresh();
    const b = fresh();
    await b.deploy(CTX_ECHO);
    expect(getSimulator()).toBe(b);

    await a.stop();
    sims.splice(sims.indexOf(a), 1);
    expect(getSimulator()).toBe(b);
    await forgeKvs.kvs.set('still-b', true);
    expect(await b.kvs.get('still-b')).toBe(true);
  });
});
