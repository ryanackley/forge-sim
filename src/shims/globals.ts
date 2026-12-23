/**
 * Global singleton the seam installers connect to.
 *
 * The ForgeSimulator instance is set here before loading user app code, and
 * the seams the real @forge/* packages talk to (`__forge_fetch__`,
 * `__forge_runtime__`, `globalThis.__bridge`) are installed against it.
 */

import type { ForgeSimulator } from '../simulator.js';
import { installForgeRuntime } from '../runtime/forge-runtime.js';
import { installForgeFetch, uninstallForgeFetch } from '../runtime/seam-fetch.js';
import { installBridgeSeam, detachBridgeSimulator } from '../ui/bridge.js';

const SIM_KEY = Symbol.for('forge-sim.instance');

/**
 * Simulators constructed and not yet stopped. The seams are process
 * globals, so only one simulator can own them at a time: whichever bound
 * them last. A second live simulator means app code deployed into the
 * first now reaches the second, which is why constructing one warns.
 */
const liveSimulators = new Set<ForgeSimulator>();
let warnedSecondLive = false;

/**
 * Set the active simulator instance.
 *
 * @deprecated Since v0.x — the ForgeSimulator constructor now calls this automatically.
 * You no longer need to call setSimulator() manually. It remains available for
 * backward compatibility and advanced use cases (e.g., swapping simulator instances).
 *
 * Also installs the three platform seams the real `@forge/*` packages call
 * at runtime, so bundled copies behave like shimmed ones:
 *   global.__forge_fetch__   — backend I/O (src/runtime/seam-fetch.ts)
 *   global.__forge_runtime__ — backend identity + config (src/runtime/forge-runtime.ts)
 *   globalThis.__bridge      — the frontend bridge, headless host (src/ui/bridge.ts)
 */
export function setSimulator(sim: ForgeSimulator): void {
  (globalThis as any)[SIM_KEY] = sim;
  installForgeFetch(sim);
  installForgeRuntime(sim);
  installBridgeSeam(sim);
}

/**
 * Bind a freshly constructed simulator (called by the ForgeSimulator
 * constructor). Warns, once per process, when another simulator is still
 * live: forge-sim binds one simulator per process, and the earlier one's
 * app code now reaches this one.
 */
export function bindNewSimulator(sim: ForgeSimulator): void {
  if (!warnedSecondLive && [...liveSimulators].some((s) => s !== sim)) {
    warnedSecondLive = true;
    console.warn(
      '[forge-sim] A second simulator was constructed while an earlier one is still live. ' +
      'forge-sim binds one simulator per process: the real @forge/* packages reach whichever ' +
      'simulator was bound last, so app code deployed into the earlier simulator now talks to ' +
      'this one. Call sim.stop() on a simulator before constructing the next, or keep one ' +
      'simulator per test file. (Reported once per process.)',
    );
  }
  liveSimulators.add(sim);
  setSimulator(sim);
}

/**
 * Release a simulator (called by `sim.stop()`). When it is the bound one,
 * the backend I/O seam and the bridge are detached, so a late call from
 * its app code fails naming the stop instead of landing in a dead store,
 * and `getSimulator()` throws until the next simulator is constructed.
 * A simulator that another one has since superseded is only forgotten:
 * the live one keeps the seams.
 *
 * `__forge_runtime__` stays installed: the real packages read it while
 * their module bodies evaluate (see src/runtime/seam-registry.ts,
 * `when: 'import'`), so it must never be absent. Outside any invocation it
 * describes nothing but defaults.
 */
export function unbindSimulator(sim: ForgeSimulator): void {
  liveSimulators.delete(sim);
  if ((globalThis as any)[SIM_KEY] !== sim) return;
  delete (globalThis as any)[SIM_KEY];
  uninstallForgeFetch();
  detachBridgeSimulator(sim);
}

/** True while `sim` has been constructed and not stopped. */
export function isLiveSimulator(sim: ForgeSimulator): boolean {
  return liveSimulators.has(sim);
}

/**
 * Get the active simulator instance (called by shim modules).
 */
export function getSimulator(): ForgeSimulator {
  const sim = (globalThis as any)[SIM_KEY];
  if (!sim) {
    throw new Error(
      'forge-sim: no live simulator. Construct one with createSimulator() before loading app code; ' +
      'a stopped simulator is unbound by sim.stop().'
    );
  }
  return sim;
}
