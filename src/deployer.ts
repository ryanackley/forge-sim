/**
 * Deployer — loads a Forge app directory into the simulator.
 *
 * Reads the manifest, resolves handler strings (e.g. "index.handler") to actual
 * module files in src/, dynamically imports them, and wires everything up:
 * resolvers, consumers, triggers, scheduled triggers.
 *
 * This is the "deploy to sim" equivalent — one call, zero app modifications.
 */

import { setSimulator } from './shims/globals.js';
import { resolve, join, dirname, sep as pathSep, relative } from 'node:path';
import { access, mkdir, writeFile, readFile, readdir, unlink, stat, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { interceptCjsForgeRequires } from './loader/cjs-interception.js';
import { bundleEntries, importEntry, unsimulatedForgeImports, bundledResolverDefinitions, type BundleResult, FRONTEND_ONLY_PACKAGES } from './bundler.js';
import { parseManifest, type ParsedManifest, type ManifestFunction, type ManifestResource, type ManifestUIModule } from './manifest.js';
import { validateManifestFile, printManifestWarnings } from './manifest-validation.js';
import { entryPointLabel } from './module-types/index.js';
import {
  buildI18nBundle,
  findAuthoredLocalesDirs,
  translationsManifestSnippet,
  I18nBundleError,
  I18N_BUNDLE_FOLDER_NAME,
  type I18nBundle,
} from './i18n-bundle.js';
import { checkAppForgeVersions, readAppForgeDeps } from './forge-package-versions.js';
import type { ForgeSimulator } from './simulator.js';
import { callDispatch, type ResolverDispatch } from './resolver.js';
import type { TypeCheckError } from './type-checker.js';

/** Per-app cache dir for esbuild deploy bundles. Convention follows fit-keys/
 *  and other forge-sim sidecar state. Bundles live here briefly between
 *  deploys; we sweep stale ones at the start of every redeploy. */
export function deployBundleDir(appDir: string): string {
  return join(appDir, '.forge-sim', 'bundles');
}

/**
 * Module-scoped dedupe set for manifest-warning stderr prints.
 *
 * Skill run #14 surfaced that the original per-simulator-instance dedupe was
 * too narrow: vitest test files commonly call `createSimulator()` in a fresh
 * `beforeEach`, so the per-instance Set reset every test → the same Node
 * runtime-mismatch warning printed once per `it()`, multiplying noise by the
 * test count.
 *
 * Module scope is the right granularity. Each worker process gets its own
 * Set; within a worker, every sim instance shares the dedupe, so a unique
 * warning message prints exactly once for the lifetime of the process — both
 * in vitest workers AND in long-running dev servers. The `result.warnings`
 * array still carries every warning on every deploy for programmatic callers
 * (MCP responses, in-process inspection), which is the real contract.
 *
 * The Set + print helper live in manifest-validation.ts so loadManifest()
 * shares the same dedupe; re-exported here for back-compat.
 */
export { _resetPrintedManifestWarnings } from './manifest-validation.js';


/** Only bundles at least this old are swept. Two simulators can deploy the
 *  same app dir concurrently (vitest runs test files in parallel workers, and
 *  several suites share fixture dirs) — an unconditional sweep let deploy A
 *  delete deploy B's freshly written, not-yet-imported bundle, failing B with
 *  "Cannot find module …/bundles/deploy-….mjs". Age-gating keeps in-flight
 *  bundles safe while still bounding growth: anything older gets cleaned on
 *  the next deploy. */
const BUNDLE_SWEEP_MIN_AGE_MS = 5 * 60 * 1000;

/** Best-effort sweep of older deploy bundles so the dir doesn't grow without
 *  bound across many redeploys. Only removes bundles older than
 *  {@link BUNDLE_SWEEP_MIN_AGE_MS} so concurrent deploys of the same app dir
 *  can't delete each other's in-flight bundles. Failures are swallowed (e.g.
 *  dir doesn't exist yet, or files are still in-use somewhere on Windows). */
export async function sweepStaleBundles(dir: string): Promise<void> {
  try {
    const names = await readdir(dir);
    const cutoff = Date.now() - BUNDLE_SWEEP_MIN_AGE_MS;
    await Promise.all(
      names
        // Per-deploy output directories, per-render directories that an
        // interrupted render left behind (a completed render removes its own),
        // and the single-file bundles of older versions. The `cache/` entry is
        // the content-keyed bundle cache and is never swept here.
        .filter((n) => n.startsWith('deploy-') || n.startsWith('render-'))
        .map(async (n) => {
          const path = join(dir, n);
          try {
            const s = await stat(path);
            if (s.mtimeMs >= cutoff) return;
            if (s.isDirectory()) await rm(path, { recursive: true, force: true });
            else await unlink(path);
          } catch {
            // Already gone or unreadable — either way, not our problem.
          }
        })
    );
  } catch {
    // Dir doesn't exist yet — nothing to sweep.
  }
}

/**
 * Bundle every handler file of a deploy in ONE esbuild build, every dependency
 * inlined, ONE OUTPUT PER FILE (src/bundler.ts), into a fresh per-deploy
 * directory under `<appDir>/.forge-sim/bundles/`.
 *
 * One output per file is Forge's shape: @forge/bundler makes one entry per
 * distinct handler module and splits nothing, and the runtime wrapper loads
 * one file per invocation. So a module shared between handler files —
 * `@forge/*` included — is one instance PER FILE: `@forge/sql`'s
 * migrationRunner enqueued in one handler file is not the runner another
 * file runs, exactly as on Forge.
 *
 * A fresh directory per deploy is what makes a redeploy a real re-evaluation:
 * the URL is one neither Node's ESM cache nor vite-node's path cache has
 * seen. It is also what retires the old `clearMigrationRegistry` reach into
 * the app's `@forge/sql` copy — a fresh bundle has a fresh singleton, which is
 * the cold-process parity the clear was imitating.
 *
 * Why not `data:` URLs (the original attempt): no parent path, so no
 * resolution root for anything left external (node builtins).
 */
export async function bundleHandlers(entryPaths: string[], appDir: string): Promise<BundleResult> {
  const outDir = join(deployBundleDir(appDir), `deploy-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  return bundleEntries({ appDir, entryPoints: entryPaths, platform: 'node', outDir });
}

/** What esbuild refused, grouped by source file, for per-function error reports. */
interface BuildFailure {
  /** Absolute source file → that file's messages (`line:col: text`). */
  byFile: Map<string, string[]>;
  /** Every message, one per line, for functions in files without their own. */
  summary: string;
}

/**
 * esbuild rejects a build with a BuildFailure whose `errors[]` carry a
 * `location.file` relative to the app dir (esbuild's Message type); anything
 * else (a plugin throw, a crash) has only a message.
 */
function describeBuildFailure(err: unknown, absDir: string): BuildFailure {
  const byFile = new Map<string, string[]>();
  const lines: string[] = [];
  const messages = (err as { errors?: Array<{ text: string; location?: { file?: string; line?: number; column?: number } | null }> })?.errors;
  if (Array.isArray(messages) && messages.length > 0) {
    for (const m of messages) {
      const loc = m.location;
      const where = loc?.file ? `${loc.file}:${loc.line ?? 0}:${loc.column ?? 0}: ` : '';
      // esbuild's own advice ("mark it as external … or surround it with
      // try/catch") does not apply: on Forge the dependency simply has to be
      // installed, and the app's own node_modules chain is the only place
      // forge-sim looks.
      const unresolved = /^Could not resolve "([^"]+)"/.exec(m.text)?.[1];
      const text = unresolved
        ? `Could not resolve "${unresolved}": the app must declare and install it (npm install). ` +
          `forge deploy fails the same way, and forge-sim resolves only from the app's own node_modules chain.`
        : m.text;
      lines.push(`${where}${text}`);
      if (loc?.file) {
        const abs = resolve(absDir, loc.file);
        byFile.set(abs, [...(byFile.get(abs) ?? []), `${loc.line ?? 0}:${loc.column ?? 0}: ${text}`]);
      }
    }
  } else {
    lines.push(err instanceof Error ? err.message : String(err));
  }
  return { byFile, summary: lines.join('\n') };
}

// Bridge is now managed by sim.ui — no direct bridge imports needed here

/** Summary entry for a trigger, matching the MCP `forge_deploy` response shape. */
export interface DeployTriggerSummary {
  key: string;
  events: string[];
  function: string;
}

/** Summary entry for a queue consumer, matching the MCP `forge_deploy` response shape. */
export interface DeployConsumerSummary {
  key: string;
  queue: string;
  function: string;
}

/** Summary entry for a UI module, matching the MCP `forge_deploy` response shape. */
export interface DeployUIModuleSummary {
  key: string;
  type: string;
  resource?: string;
  resolver?: string;
}

/** Summary entry for a web trigger, matching the MCP `forge_deploy` response shape. */
export interface DeployWebTriggerSummary {
  key: string;
  function: string;
}

/** Summary entry for a scheduled trigger, matching the MCP `forge_deploy` response shape. */
export interface DeployScheduledTriggerSummary {
  key: string;
  function: string;
  interval: string;
}

/**
 * Record of one deploy-time scheduled trigger fire (eval-7 F4). The deploy
 * step fires each scheduled trigger once (unless `fireScheduledTriggers:
 * false`); previously the only evidence was a "⏰ Firing..." console banner
 * — invisible to API callers, and stdout pollution on the MCP stdio
 * transport. This structured record makes the fires first-class response
 * data on every surface.
 */
export interface DeployScheduledTriggerFire {
  key: string;
  function: string;
  /** HTTP-ish status from the handler's `{ statusCode }` contract. */
  statusCode?: number;
  /** Present when the fire failed (bad status, thrown error). */
  error?: string;
}

export interface DeployOptions {
  /**
   * Fire each scheduled trigger once at deploy time (default: true).
   *
   * Parity note: real Forge starts every scheduled trigger "shortly after it
   * is created, about 5 minutes after app deployment" and re-creates/resets
   * them on every redeploy that touches the module — so a deploy-time fire is
   * the time-compressed equivalent, and it's what makes migration triggers
   * (okr-tracker pattern) run before tests touch the database. Set to false
   * when a side-effectful job (daily digest, outbound webhook) shouldn't run
   * as part of deploy; fire it explicitly with sim.fireScheduledTrigger(key).
   */
  fireScheduledTriggers?: boolean;
  /**
   * Throw a {@link DeployError} when the deploy finishes with errors
   * (default: true).
   *
   * Eval-6 F3: a broken import used to "deploy" with 0/5 functions loaded and
   * `errors: [...]` silently ignored — every test then failed far from the
   * cause with "No resolver defined". Real `forge deploy` fails hard on lint/
   * build errors, so throwing is the parity-correct default for the test API.
   * The thrown DeployError carries the full result on `.result` for
   * inspection. Set to false to get the old return-the-errors behavior —
   * that's what the MCP / daemon / dev surfaces do (continue-and-inform),
   * and what tests that deliberately deploy broken apps should pass.
   */
  throwOnError?: boolean;
  /**
   * Reset the simulator before wiring this deploy, AFTER its build succeeded
   * (default: false). `forge deploy` uploads nothing when the bundle fails,
   * so the version already deployed keeps running; a surface that reset
   * before building left an empty simulator behind every failed redeploy
   * ("No resolver defined … Available: none"). MCP and the daemon pass this
   * instead of calling `sim.reset()` themselves.
   */
  reset?: boolean;
  /** Runs right after the reset that `reset: true` performs (the daemon re-applies its mocks file here). */
  afterReset?: () => void | Promise<void>;
  /**
   * Run TypeScript type checking as part of the deploy (default: false).
   *
   * Opt-in for the in-process surface because it shells out to `tsc`
   * synchronously — seconds per call, which would dominate a vitest suite
   * that deploys in every `beforeEach`. The MCP and daemon surfaces always
   * run it (they deploy once per iteration). When enabled, results land on
   * `result.typeErrors`, and any errors count toward `throwOnError` — real
   * `forge deploy` fails its build on type errors, so a CI-gating deploy
   * should too. (Eval-6 F4: the surface you'd use for CI gating was the one
   * that never checked.)
   */
  typeCheck?: boolean;
}

/**
 * Thrown by {@link deploy} when the finished deploy has errors and
 * `throwOnError` wasn't disabled. Carries the complete {@link DeployResult}
 * so callers can still inspect everything the deploy learned.
 */
export class DeployError extends Error {
  constructor(public readonly result: DeployResult) {
    const parts: string[] = [];
    if (result.errors.length > 0) {
      parts.push(
        `${result.errors.length} deploy error(s):\n` +
        result.errors.map((e) => `  - ${e.functionKey}: ${e.error}`).join('\n')
      );
    }
    const te = result.typeErrors ?? [];
    if (te.length > 0) {
      parts.push(
        `${te.length} type error(s):\n` +
        te.map((e) => `  - ${e.file}:${e.line}:${e.column} ${e.code}: ${e.message}`).join('\n')
      );
    }
    super(
      `Deploy failed with ${parts.join(' and ')}\n` +
      `(Inspect the full result on error.result, or pass { throwOnError: false } to sim.deploy() to handle errors yourself.)`
    );
    this.name = 'DeployError';
  }
}

export interface DeployResult {
  manifest: ParsedManifest;
  loadedFunctions: string[];
  loadedResources: string[];
  /**
   * Convenience summaries mirroring the MCP `forge_deploy` response.
   *
   * Publish-gate F3: the MCP tool returned `{resolvers, triggers, uiModules}`
   * while the in-process `sim.deploy()` only exposed the raw manifest —
   * assertions written against one surface failed on the other. Both
   * surfaces now share these fields (the MCP handler consumes them
   * directly), so the shapes cannot drift.
   */
  /** Registered resolver function keys after this deploy. */
  resolvers: string[];
  triggers: DeployTriggerSummary[];
  consumers: DeployConsumerSummary[];
  uiModules: DeployUIModuleSummary[];
  /**
   * Web trigger modules (eval B4: these used to be silently folded into
   * `resolvers`, misrepresenting their (request, context) calling
   * convention). Fire them with `sim.fireWebTrigger(key)` or the MCP
   * `forge_fire_web_trigger` tool — NOT `sim.invoke()`.
   */
  webTriggers: DeployWebTriggerSummary[];
  /**
   * Scheduled trigger modules (eval-4 F10: previously missing from the
   * summary even though deploy fires them). Fire again with
   * `sim.fireScheduledTrigger(key)` or MCP `forge_fire_scheduled_trigger`.
   */
  scheduledTriggers: DeployScheduledTriggerSummary[];
  /**
   * Deploy-time scheduled trigger fires (eval-7 F4): one entry per trigger
   * actually fired during this deploy, with the handler's statusCode and
   * any failure detail. Empty when `fireScheduledTriggers: false` or the
   * manifest has no scheduled triggers.
   */
  scheduledTriggerFires: DeployScheduledTriggerFire[];
  /**
   * Everything that makes this deploy invalid: handler load failures,
   * function-reference lint, deploy-time scheduled trigger failures, AND
   * error-level manifest validation problems (missing app.runtime, bad
   * entity schemas, …). Eval-6 F5: error-level validation used to print a
   * beautiful ❌ to the console while this array stayed `[]` — tooling
   * built on the API couldn't see what the human saw. Manifest-level
   * entries use `functionKey: 'manifest'`.
   */
  errors: Array<{ functionKey: string; error: string }>;
  /**
   * Manifest validation warnings and info-level notes. Mirrored from
   * `manifest.warnings` so both the in-process API and the MCP path can
   * surface them in the same place. Error-level entries are NOT here —
   * they're real deploy failures and live in `errors` (eval-6 F5).
   */
  warnings: ParsedManifest['warnings'];
  /**
   * TypeScript diagnostics, present only when the deploy ran with
   * `{ typeCheck: true }` (always on for the MCP and daemon surfaces).
   * `undefined` = type checking didn't run; `[]` = ran and found nothing.
   */
  typeErrors?: TypeCheckError[];
  /**
   * The esbuild build this deploy ran (default packaging only; manual
   * packaging imports the shipped files as-is). `cached` is true when the
   * content-keyed bundle cache answered instead of a fresh build.
   */
  bundle?: { cached: boolean; inlinedForgePackages: string[] };
}

/**
 * Resolve a Forge handler string like "index.handler" to a file path and export name.
 *
 * Convention: "file.exportName" → src/file.{js,ts,mjs} → import { exportName }
 * Supports nested: "resolvers/issue.handler" → src/resolvers/issue.{js,ts,mjs}
 */
export function parseHandlerString(handler: string): { fileStem: string; exportName: string } {
  const lastDot = handler.lastIndexOf('.');
  if (lastDot === -1) {
    return { fileStem: handler, exportName: 'default' };
  }
  return {
    fileStem: handler.substring(0, lastDot),
    exportName: handler.substring(lastDot + 1),
  };
}

const FILE_EXTENSIONS = ['.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs'];

// Manual packaging ships built output that the Forge runtime loads as-is,
// and the packaging standard allows "<path>.js (or the same path with a
// different extension that Node.js can load)". So: .js and .cjs, plus .ts —
// Node 22.18+ strips types natively, so it IS loadable, but it draws a
// parity warning at deploy (the Forge runtime's exact Node is not ours and
// shipping source is almost never intended). Deliberately NOT .tsx/.jsx:
// Node cannot load JSX, so a handler that resolved to one here (the sim's
// loader hooks transpile them) would be found by forge-sim and crash on
// Forge — the inverse parity violation. Deliberately NOT .mjs either:
// upstream lint's handler extension set is (tsx|jsx|ts|js|cjs) and lint
// gates real deploys — resolving .mjs here while the validator rejects it
// produced contradictory errors (adversarial finding #6). The standard
// requires CommonJS handlers regardless (see nearestPackageType below).
const MANUAL_FILE_EXTENSIONS = ['.js', '.cjs', '.ts'];

/**
 * Does Node load this `.js` file as an ES module? Mirrors Node's own rule:
 * the nearest package.json's "type" field. Used only under manual
 * packaging, where files ship as-is and the Forge packaging standard
 * requires CommonJS handlers ("a CommonJS module file <path>.js" —
 * manifest-reference/packaging/standard/); Forge's runtime loader
 * require()s the file. The sim's import() loads ESM just as happily, so
 * without this check an ESM backend passes here while being off-standard
 * in production — the inverse parity violation.
 */
async function nearestPackageType(filePath: string): Promise<string | undefined> {
  let dir = dirname(filePath);
  for (;;) {
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf-8'));
      return typeof pkg.type === 'string' ? pkg.type : undefined;
    } catch { /* no package.json at this level */ }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export interface HandlerResolutionOptions {
  /** Directory handlers resolve from, relative to the app root (ParsedManifest.handlersDirectory). */
  handlersDirectory?: string;
  /** True when app.package.bundler is manual@2026 — resolution is confined to handlersDirectory. */
  manualPackaging?: boolean;
}

/**
 * Find the actual file for a handler stem.
 *
 * Default packaging: appDir-relative first ("src/resolver" written out in the
 * handler), then under src/. Manual packaging: ONLY inside the package path —
 * per the packaging standard, the packaged directory must contain every
 * handler, so an app-root fallback would load files real Forge never uploads.
 */
export async function resolveHandlerFile(
  appDir: string,
  fileStem: string,
  options: HandlerResolutionOptions = {},
): Promise<string | null> {
  const { handlersDirectory = 'src', manualPackaging = false } = options;

  if (manualPackaging) {
    for (const ext of MANUAL_FILE_EXTENSIONS) {
      const candidate = resolve(appDir, handlersDirectory, fileStem + ext);
      try {
        await access(candidate);
        return candidate;
      } catch {}
    }
    return null;
  }

  // Try appDir-relative first (handles "src/resolver" → appDir/src/resolver.ts)
  for (const ext of FILE_EXTENSIONS) {
    const candidate = resolve(appDir, fileStem + ext);
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }

  // Fallback: try under src/ (handles "resolver" → appDir/src/resolver.ts)
  for (const ext of FILE_EXTENSIONS) {
    const candidate = resolve(appDir, handlersDirectory, fileStem + ext);
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }

  return null;
}

/**
 * Drop every CommonJS module cached from inside `dir`.
 *
 * A deploy calls this for the directories whose modules it loaded last time,
 * so a redeploy runs fresh code and the old module graph is released:
 *
 *   - `<app>/.forge-sim/bundles/`, where the previous deploy's `bundle.cjs`
 *     lives (importEntry in src/bundler.ts loads it through `require`);
 *   - `app.package.path` of a manual-packaged app. Its handlers are imported
 *     without bundling, so the `?forge-sim-deploy=` query only cache-busts
 *     the ESM wrapper of the entry file: a CJS handler and what it requires
 *     live in the shared require cache and would be served stale. (Native
 *     ESM files inside the package dir have no clearable cache, a limitation
 *     the manual-packaging docs describe.)
 *
 * Never the app directory as a whole. In a real project that holds
 * `node_modules`, and with it whatever the process already loaded from
 * there: a test file's React, for one. Evict that and the next
 * `require('react')` builds a second React while the ES module loader keeps
 * the first, so a render fails with "Cannot read properties of null (reading
 * 'useState')".
 */
export function clearRequireCacheUnder(dir: string): void {
  const require = createRequire(import.meta.url);
  // require.cache keys are realpaths (Node resolves symlinks for CJS cache
  // identity), so match against both the given dir and its realpath — on
  // macOS, tmpdir() hands out /var/... while the cache holds /private/var/...
  const prefixes = new Set([dir]);
  try {
    prefixes.add(realpathSync(dir));
  } catch {}
  for (const key of Object.keys(require.cache)) {
    for (const p of prefixes) {
      if (key.startsWith(p.endsWith(pathSep) ? p : p + pathSep)) {
        delete require.cache[key];
        break;
      }
    }
  }
}

/**
 * Find the actual file for a resource path, trying exact match first then extensions.
 */
export async function resolveResourceFile(appDir: string, resourcePath: string): Promise<string | null> {
  const exact = resolve(appDir, resourcePath);

  // If the path ends in .tsx/.ts/.jsx, try .js first (Node can't import tsx natively)
  if (/\.tsx?$|\.jsx$/.test(resourcePath)) {
    const jsPath = exact.replace(/\.tsx?$|\.jsx$/, '.js');
    try {
      await access(jsPath);
      return jsPath;
    } catch {}
  }

  // Try exact path
  try {
    await access(exact);
    return exact;
  } catch {}

  // Try without extension + each extension
  const withoutExt = exact.replace(/\.[^.]+$/, '');
  for (const ext of FILE_EXTENSIONS) {
    const candidate = withoutExt + ext;
    try {
      await access(candidate);
      return candidate;
    } catch {}
  }

  return null;
}

/**
 * Does this exported handler look like real @forge/resolver's
 * `getDefinitions()` dispatch function?
 *
 * The fallback for code forge-sim did not bundle (manual packaging, where
 * the app's own bundler inlined the package): a closure the bundler built
 * carries its definition keys (`bundledResolverDefinitions`), one it did not
 * is recognised by its signature alone:
 *
 *   async ({ call: { functionKey, payload }, context }, backendRuntimePayload)
 *
 * Detection is by source inspection, never by probing: calling the function
 * to see what happens would execute the app's own resolver code and cause
 * real side effects (writes, fetches) at deploy time.
 *
 * Real Forge supports inlined @forge/resolver, so failing to spot this is a
 * parity violation: the app deploys clean and every invoke 404s.
 */
export function detectResolverDispatch(handler: Function): boolean {
  // Arity 2 (the dispatch closure's own shape) plus both destructured names.
  // A hand-written `(req) => ...` resolver has arity 1 and fails fast here.
  if (handler.length !== 2) return false;
  const src = handler.toString();
  return src.includes('functionKey') && src.includes('call');
}

// ── UI resource entry resolution (manual packaging + entry maps, #40) ─────

export interface ResolvedUiResource {
  /**
   * 'uikit-source'    — a source file; consumers compile/import it as today.
   * 'uikit-prebuilt'  — manual packaging + render:native; `filePath` is the
   *                     built ESM entry script extracted from the entry HTML.
   * 'customui'        — a static directory; `entryHtml` names the page to
   *                     serve (index.html unless a multi-entry map says else).
   */
  kind: 'uikit-source' | 'uikit-prebuilt' | 'customui';
  /** Absolute path: entry file for uikit kinds, resource directory for customui. */
  filePath: string;
  /**
   * uikit-prebuilt only: ALL module scripts from the entry HTML in document
   * order (absolute paths; `filePath` is the last of them). Multi-entry
   * bundlers (Parcel) list shared bundles before the entry bundle, and a
   * browser executes every module script in order — consumers must import
   * them all, not just one.
   */
  filePaths?: string[];
  /** Custom UI only: HTML filename (relative to the dir) to serve as the page. */
  entryHtml?: string;
  /**
   * uikit-prebuilt only: the resource directory the scripts live in. Headless
   * render copies the whole .js graph from here per render (chunks are
   * imported relative to the entry, so the entry alone is not enough).
   */
  resourceDir?: string;
}

// Tag-level parsing instead of one mega-regex: Parcel's production optimizer
// emits UNQUOTED attribute values (<script src=app.js type=module>), which a
// quotes-required src matcher classifies as "no script" (adversarial B1).
const SCRIPT_TAG_RE = /<script\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/i;
const MODULE_TYPE_RE = /\btype\s*=\s*(?:"module"|'module'|module(?=[\s/>]|$))/i;

/**
 * Extract the app script srcs from a manual-packaged UI Kit entry HTML, in
 * document order.
 *
 * A browser executes EVERY `type="module"` script in order, and multi-entry
 * builds (Parcel) rely on that: the shared bundle is listed before the entry
 * bundle, and importing only one of them renders nothing with zero
 * diagnostic (adversarial B2 — an earlier version picked a single "best"
 * script). So: all module scripts, in order. When module scripts exist,
 * plain scripts beside them (analytics, polyfills) are skipped — they don't
 * mount the app (adversarial finding #2). When NO module script exists the
 * page is a classic-script build — Forge's own `@forge/bundler` emits
 * `<script defer>` via HtmlWebpackPlugin — and a browser runs every classic
 * script in order too, so all of them are returned. webpack/Rspack
 * `splitChunks` pages list the shared chunk first and the entry last;
 * evaluating only the first (the previous fallback) ran the shared chunk and
 * never the entry, rendering "(no doc)" with no diagnostic (bundler-matrix
 * lab).
 *
 * Absolute srcs (`/assets/app.js` — Vite's default without `base: './'`)
 * draw a parity warning: forge-sim can resolve them against the resource
 * dir, but real Forge serves resources from a nested CDN path where absolute
 * URLs 404 (packaging standard: "asset paths relative to the resource
 * root"). Warn-not-throw: real Forge fails at runtime, not deploy.
 */
export function extractEntryScripts(
  html: string,
  warnContext?: string,
): string[] {
  const scripts: { src: string; isModule: boolean }[] = [];
  for (const [tag] of html.matchAll(SCRIPT_TAG_RE)) {
    const m = SRC_ATTR_RE.exec(tag);
    const src = m?.[1] ?? m?.[2] ?? m?.[3];
    if (src) scripts.push({ src, isModule: MODULE_TYPE_RE.test(tag) });
  }
  if (scripts.length === 0) return [];

  const moduleScripts = scripts.filter((s) => s.isModule);
  const chosen = moduleScripts.length > 0 ? moduleScripts : scripts;

  if (warnContext) {
    const absolute = chosen.find((s) => s.src.startsWith('/'));
    if (absolute) {
      warnEntryScriptOnce(
        `${warnContext}: entry script src "${absolute.src}" is ABSOLUTE. forge-sim resolves it against ` +
        `the resource directory, but real Forge serves resources from a nested path where ` +
        `absolute URLs 404 — the page will load blank in production. Use relative paths ` +
        `(Vite: set \`base: './'\` in the build config, per the Forge packaging docs).`
      );
    }
    if (moduleScripts.length === 0) {
      warnEntryScriptOnce(
        `${warnContext}: no <script type="module"> found; evaluating ${scripts.length} classic ` +
        `script${scripts.length === 1 ? '' : 's'} in document order (${scripts.map((s) => `"${s.src}"`).join(', ')}). ` +
        `UI Kit entry HTML should load the built bundle with a module script (the packaging standard's shape).`
      );
    }
  }

  // './index.js' → 'index.js'; '/assets/x.js' → 'assets/x.js'
  return chosen.map((s) => s.src.replace(/^(\.\/|\/)/, ''));
}

/**
 * Single-script convenience over extractEntryScripts: the app ENTRY script —
 * the LAST module script in document order (multi-entry builds list shared
 * bundles first, entry last). Null when the HTML has no script src at all.
 */
export function extractEntryScript(
  html: string,
  warnContext?: string,
): string | null {
  const scripts = extractEntryScripts(html, warnContext);
  return scripts.length > 0 ? scripts[scripts.length - 1] : null;
}

// One warning per distinct message per process — entry HTML is re-read on
// every render/detect pass and would otherwise spam.
const warnedEntryScripts = new Set<string>();
function warnEntryScriptOnce(message: string): void {
  if (warnedEntryScripts.has(message)) return;
  warnedEntryScripts.add(message);
  console.warn(`[forge-sim] ⚠️ ${message}`);
}

/**
 * Resolve a UI module's resource reference to a concrete entry, covering all
 * four manifest shapes with ONE code path shared by headless render
 * (simulator-ui) and the dev server (detectModuleType):
 *
 *   1. plain resource, source file          → uikit-source / customui (sniffed by caller)
 *   2. plain resource, dir with index.html  → customui
 *   3. entry map without manual packaging   → entry value is a SOURCE file in the dir
 *   4. bundler: manual@2026                 → entry value (or index.html) is an HTML
 *      page; UI Kit vs Custom UI comes from the module's `render: native` flag
 *      (the manifest contract — prebuilt bundles can't be sniffed).
 */
export async function resolveUiResourceEntry(
  appDir: string,
  resource: ManifestResource,
  uiModule: Pick<ManifestUIModule, 'key' | 'entryKey'> & { render?: string },
): Promise<ResolvedUiResource | null> {
  const resourceDir = resolve(appDir, resource.path);

  if (resource.bundler === 'manual@2026') {
    const entryHtml = uiModule.entryKey
      ? resource.entry?.[uiModule.entryKey]
      : 'index.html';
    if (!entryHtml) {
      throw new Error(
        `Module "${uiModule.key}" references entry "${uiModule.entryKey}" but resource ` +
        `"${resource.key}" does not define it. Declared entries: ` +
        `${Object.keys(resource.entry ?? {}).join(', ') || '(none)'}.`
      );
    }
    const htmlPath = join(resourceDir, entryHtml);
    try {
      await access(htmlPath);
    } catch {
      throw new Error(
        `Manual-packaged resource "${resource.key}": entry file "${entryHtml}" not found in ` +
        `${resource.path}/. Run your frontend build so the compiled output exists there.`
      );
    }

    // render: native marks UI Kit (UIKit-2 manifest contract); everything
    // else is Custom UI and serves the directory as static pages.
    if (uiModule.render !== 'native') {
      return { kind: 'customui', filePath: resourceDir, entryHtml };
    }

    const html = await readFile(htmlPath, 'utf-8');
    const scripts = extractEntryScripts(html, `resource "${resource.key}" (${entryHtml})`);
    if (scripts.length === 0) {
      throw new Error(
        `Manual-packaged UI Kit entry "${entryHtml}" in resource "${resource.key}" has no ` +
        `<script src> — per the packaging standard it must reference the built JS with a ` +
        `relative script tag.`
      );
    }
    const filePaths = scripts.map((s) => join(resourceDir, s));
    return { kind: 'uikit-prebuilt', filePath: filePaths[filePaths.length - 1], filePaths, resourceDir };
  }

  // Multi-entry WITHOUT manual packaging: entry values are source files
  // directly inside the resource path (the CLI bundles them in real Forge).
  if (uiModule.entryKey) {
    const entryFile = resource.entry?.[uiModule.entryKey];
    if (!entryFile) {
      throw new Error(
        `Module "${uiModule.key}" references entry "${uiModule.entryKey}" but resource ` +
        `"${resource.key}" does not define it. Declared entries: ` +
        `${Object.keys(resource.entry ?? {}).join(', ') || '(none)'}.`
      );
    }
    const filePath = await resolveResourceFile(appDir, join(resource.path, entryFile));
    if (!filePath) return null;
    return { kind: 'uikit-source', filePath };
  }

  // Plain resource — existing semantics, shape sniffing stays with the caller.
  const filePath = await resolveResourceFile(appDir, resource.path);
  if (!filePath) return null;
  return { kind: 'uikit-source', filePath };
}

/**
 * Adapt a v1 (@forge/events 1.x) consumer resolver-method handler to the
 * queue's (event, context) calling convention.
 *
 * v1 consumers are declared as `resolver: { function, method }` and the
 * method handler uses the resolver convention — a single ({ payload,
 * context }) object where payload is the event body (retryContext rides on
 * the payload) and jobId is available via context. (Eval-4 F3.)
 */
export function wrapV1ConsumerHandler(
  methodHandler: (req: { payload: unknown; context: unknown }) => unknown
) {
  return async (event: any, context: any) =>
    methodHandler({
      payload: {
        ...(event?.body ?? {}),
        ...(event?.retryContext !== undefined ? { retryContext: event.retryContext } : {}),
      },
      context: { ...(context ?? {}), jobId: event?.jobId },
    });
}

/**
 * Deploy a Forge app directory into a simulator instance.
 *
 * 1. Reads manifest.yml from appDir
 * 2. For each function in the manifest, resolves the handler file and imports it
 * 3. Wires up resolvers, consumers, and triggers on the simulator
 */
/** App dirs already warned about a hand-written `__LOCALES__` (once per process; dev redeploys on every save). */
const warnedAuthoredLocales = new Set<string>();

/**
 * A `__LOCALES__` directory written by hand is build output Forge never
 * reads: the CLI generates the folder from `translations:` and ships that.
 * The sim does the same, so the authored copy is ignored — say so once,
 * with the section that would make the locales ship.
 */
function warnAboutAuthoredLocales(absDir: string): void {
  const found = findAuthoredLocalesDirs(absDir);
  if (found.length === 0 || warnedAuthoredLocales.has(absDir)) return;
  warnedAuthoredLocales.add(absDir);
  console.warn(
    `[forge-sim] Warning: ${found.join(' and ')} ignored. \`${I18N_BUNDLE_FOLDER_NAME}\` is build output: ` +
    `forge deploy generates it from the manifest's translations: section and never reads a hand-written one, ` +
    `so neither does forge-sim. Move the locale files out (e.g. locales/<locale>.json) and declare them:\n` +
    `${translationsManifestSnippet()}\n` +
    `See https://developer.atlassian.com/platform/forge/manifest-reference/translations/`,
  );
}

export async function deploy(sim: ForgeSimulator, appDir: string, options: DeployOptions = {}): Promise<DeployResult> {
  const absDir = resolve(appDir);
  const manifestPath = join(absDir, 'manifest.yml');

  // 1. Parse manifest
  const manifest = await parseManifest(manifestPath);

  // 1a. Run the official @forge/manifest validator (same FullValidationProcessor
  // that `forge lint` / `forge deploy` use). Error-level findings become deploy
  // failures via the existing warnings→errors plumbing below — manifests that
  // real Forge rejects must not deploy here. Core parity principle.
  manifest.warnings.push(...(await validateManifestFile(manifestPath)));

  // 1a-ii. Compare the app's own @forge/* versions against the versions our
  // shims are verified against (#10 step 4). Warning-level only, major
  // mismatches only — see forge-package-versions.ts for why. Never throws, so
  // a version advisory can't be what breaks a deploy.
  manifest.warnings.push(...checkAppForgeVersions(absDir, await readAppForgeDeps(absDir)));

  // Surface manifest validation warnings (deduped per process — see
  // printManifestWarnings in manifest-validation.ts, F7).
  printManifestWarnings(manifest.warnings);

  // Manual packaging (#40): the app ships prebuilt code in app.package.path
  // and real Forge uploads it UNMODIFIED. Three deviations from the default
  // path below: handlers resolve only inside the package dir, modules are
  // imported without esbuild (bundling breaks require()/__dirname/data files
  // /wasm — the very things manual packaging legitimizes), and CJS requires
  // of @forge/* from app code are routed to the shims (the ESM hooks never
  // see require()).
  const manualPackaging = manifest.raw.app?.package?.bundler === 'manual@2026';
  const handlerResolution = {
    handlersDirectory: manifest.handlersDirectory,
    manualPackaging,
  };

  // Sweep old deploy bundles so this dir doesn't grow without bound. Bundles
  // from previous deploys are no longer needed once their modules are cached
  // by Node — we generate a fresh one per deploy anyway.
  await sweepStaleBundles(deployBundleDir(absDir));

  // 2. Build the backend the way `forge deploy` does, BEFORE touching the
  // simulator: every handler file resolved up front and built in one esbuild
  // run, one output per file (see bundleEntries). A build that fails deploys
  // nothing — `forge deploy` fails before upload and the deployed version is
  // unchanged — so the failure is recorded here and reported per function
  // below, and the reset a surface asked for happens only after a build that
  // succeeded. Resolution failures are reported per function in the loop.
  let bundle: BundleResult | null = null;
  let buildFailure: BuildFailure | null = null;
  if (!manualPackaging) {
    const files = new Set<string>();
    for (const fnDef of manifest.functions.values()) {
      try {
        const { fileStem } = parseHandlerString(fnDef.handler);
        const f = await resolveHandlerFile(absDir, fileStem, handlerResolution);
        if (f) files.add(f);
      } catch { /* reported in the per-function loop */ }
    }
    if (files.size > 0) {
      try {
        bundle = await bundleHandlers([...files], absDir);
      } catch (err) {
        buildFailure = describeBuildFailure(err, absDir);
      }
    }
  }

  if (buildFailure) {
    // Nothing deploys: `forge deploy` fails before upload and the deployed
    // version is unchanged, so the simulator is left exactly as it was (no
    // reset, no wiring, no manifest swap) and every function says why.
    const errors: Array<{ functionKey: string; error: string }> = manifest.warnings
      .filter((w) => w.level === 'error')
      .map((w) => ({ functionKey: 'manifest', error: w.message }));
    const failing = [...buildFailure.byFile.keys()].map((f) => relative(absDir, f)).join(', ') || 'the bundle';
    for (const [fnKey, fnDef] of manifest.functions) {
      let own: string[] | undefined;
      let file = fnDef.handler;
      try {
        const { fileStem } = parseHandlerString(fnDef.handler);
        const filePath = await resolveHandlerFile(absDir, fileStem, handlerResolution);
        if (filePath) {
          own = buildFailure.byFile.get(filePath);
          file = relative(absDir, filePath);
        }
      } catch { /* an unparseable handler string has no file to attribute */ }
      errors.push({
        functionKey: fnKey,
        error: own
          ? `Build failed in ${file}:\n${own.join('\n')}`
          : `Not loaded: the build failed in ${failing} (forge deploy uploads nothing when the bundle ` +
            `fails):\n${buildFailure.summary}`,
      });
    }
    return finishDeploy({ loadedFunctions: [], loadedResources: [], bundle: null, scheduledTriggerFires: [], errors });
  }

  // 2a. Build the i18n bundle (`__LOCALES__`) from `translations:`, the way
  // the CLI does at deploy (src/i18n-bundle.ts). Like the backend build, a
  // bundle the CLI would refuse deploys nothing. An app with no
  // `translations:` ships no bundle — a hand-written `__LOCALES__` folder
  // is not one Forge would read, so it is ignored, with a warning that
  // names the section that does ship locales.
  let i18nBundle: I18nBundle | null = null;
  try {
    i18nBundle = await buildI18nBundle(absDir, manifest);
  } catch (err) {
    if (!(err instanceof I18nBundleError)) throw err;
    const errors: Array<{ functionKey: string; error: string }> = manifest.warnings
      .filter((w) => w.level === 'error')
      .map((w) => ({ functionKey: 'manifest', error: w.message }));
    errors.push({ functionKey: 'translations', error: `${err.message} (forge deploy uploads nothing when the i18n bundle fails)` });
    return finishDeploy({ loadedFunctions: [], loadedResources: [], bundle: null, scheduledTriggerFires: [], errors });
  }
  if (!i18nBundle) warnAboutAuthoredLocales(absDir);

  if (options.reset) {
    await sim.reset();
    sim.ui.reset();
    await options.afterReset?.();
  }

  // 1b. Bind this simulator to the seams before any app code loads: the
  // code registers through them, and a backend-only app needs that as much
  // as one with UI resources. With resources, also install the bridge.
  setSimulator(sim);
  if (manifest.resources.size > 0) {
    sim.ui.ensureBridge();
  }

  // 1c. Register Custom Entity Store schemas from app.storage.entities.
  // Without this, entity.set() silently accepts wrongly-typed values and
  // entity.query().index() drops partition/range filters → apps that work
  // in forge-sim fail in real Forge. This was P1 in the post-run-4 bug haul.
  // Tests that manually call sim.kvs.registerEntitySchema() still work —
  // they just no-op-overwrite with the same schema if the manifest also
  // declared it, or register fresh if they're using a fixture without
  // app.storage.entities.
  for (const [entityName, entityDef] of manifest.entities) {
    sim.kvs.registerEntitySchema(entityName, {
      attributes: entityDef.attributes,
      indexes: entityDef.indexes ?? [],
    });
  }

  // 1d. Inject environment variables into process.env BEFORE loading any
  // handler modules — top-level handler code reads process.env at module
  // evaluation time. Re-reads .forge-sim/variables.json on every deploy,
  // so (like real Forge) variable changes take effect at redeploy.
  await sim.variables.inject(absDir);

  // 1e. Serve the i18n bundle built in 2a: the backend reads it off disk
  // under container.appCodeDir, the frontend fetches it page-relative, both
  // from sim.i18n. After the reset above, so a reset deploy does not drop
  // it, and before any app code runs, so a scheduled trigger can translate.
  // The module titles the product would show are the default locale's
  // values of their `i18n:` keys (i18n-info.json's `translations`).
  sim.i18n.load(i18nBundle);
  if (i18nBundle) {
    const { locales, fallback } = i18nBundle.info.config;
    console.log(` 🌐 Translations: ${locales.join(', ')} (default ${fallback.default}; ${I18N_BUNDLE_FOLDER_NAME} built from manifest translations)`);
    for (const ui of manifest.uiModules) {
      if (!ui.titleI18nKey) continue;
      const translated = i18nBundle.info.translations[ui.titleI18nKey]?.[fallback.default];
      // A frame of a split module keeps its entry-point suffix: "Stats (Edit)".
      if (translated) ui.title = ui.viewMode ? `${translated} (${entryPointLabel(ui.viewMode)})` : translated;
    }
  }

  const loadedFunctions: string[] = [];
  const loadedResources: string[] = [];
  const errors: Array<{ functionKey: string; error: string }> = [];

  // Error-level manifest validation problems are deploy failures, not
  // warnings — real Forge lint rejects these manifests. They keep printing
  // via the warnings loop above (dedupe intact) but ALSO land in `errors`
  // so programmatic callers see what the console shows. (Eval-6 F5)
  for (const w of manifest.warnings) {
    if (w.level === 'error') {
      errors.push({ functionKey: 'manifest', error: w.message });
    }
  }

  // Start a deploy epoch: existing resolver keys become "stale", so the
  // re-evaluated app code silently REPLACES them instead of tripping the
  // "overwriting an existing definition" warning. Redeploying without
  // reset() is normal (real Forge redeploys replace the app wholesale);
  // the warning is reserved for the same key defined twice WITHIN one
  // deploy — the actual duplicate-key footgun. Publish-gate F6.
  sim.resolver.beginDeployEpoch();

  // 2b. Register @forge/* loader hooks (redirects @forge/api etc. to our shims).
  //    Called lazily so users don't need --import. Hooks apply to all subsequent
  //    dynamic imports, which is exactly how we load app handler modules below.
  //    Safe to call multiple times — Node deduplicates registered hooks.
  //    Always target dist/loader/hooks.js because hooks run in a Node worker
  //    thread where tsx/TypeScript isn't available.
  try {
    const { register } = await import('node:module');
    const { fileURLToPath: toPath } = await import('node:url');
    const { resolve: pathResolve, dirname: pathDirname } = await import('node:path');
    const thisFile = toPath(import.meta.url);
    // From src/deployer.ts → ../../dist/loader/, from dist/deployer.js → ../dist/loader/
    const pkgRoot = pathResolve(pathDirname(thisFile), thisFile.endsWith('.ts') ? '..' : '..');
    const hooksDir = pathToFileURL(pathResolve(pkgRoot, 'dist', 'loader') + '/').href;
    register('./hooks.js', hooksDir);
  } catch {
    // Fallback: loader hooks already registered via --import, or Node version doesn't support register()
  }

  if (manualPackaging) {
    // Requires from inside app.package.path must resolve inside it: that
    // directory is all Forge uploads.
    interceptCjsForgeRequires(absDir, join(absDir, manifest.handlersDirectory));
  }
  // Evict what the previous deploy loaded through require: its bundle.cjs
  // under .forge-sim/bundles/, and for manual packaging the package
  // directory, which is loaded as it is. This is what makes a redeploy
  // actually RELEASE the old module graph; the fresh-URL ESM output this
  // replaced was retained for the life of the process (Node's ESM registry
  // never evicts). The rest of the app directory is left alone, its
  // node_modules above all: see clearRequireCacheUnder.
  clearRequireCacheUnder(deployBundleDir(absDir));
  if (manualPackaging) clearRequireCacheUnder(join(absDir, manifest.handlersDirectory));

  // 3. Load each function module
  const handlerExports = new Map<string, any>();
  // Per-deploy bundle/import cache keyed by absolute source path. Many manifests
  // route multiple function entries through the same source file (e.g. OKR's
  // `index.handler`, `index.runMigration`, `index.recalcKeyResult` all live in
  // `src/index.ts`). Without this cache, each function re-bundled and re-imported
  // the same file under a unique URL, re-evaluating its top-level code N times
  // and tripping the "resolver.define overwriting" warning on every redundant
  // pass. We still want fresh evaluation across distinct `deploy()` calls
  // (that's what cache-busts edits between iterations), so the cache lives in
  // function scope and dies when this call returns. (F8 root cause)
  const moduleCache = new Map<string, any>();

  if (bundle) {
    // Advisory: a DIRECT import of an @forge/* package the sim does not
    // answer. The real package is inlined and runs, but outside the Forge
    // runtime it may throw or misbehave when called — this is the #1
    // "works in Forge, breaks mysteriously in the sim" footgun, so name it
    // at deploy time. (Replaces the loader hook's import-time warning,
    // which a bundle never triggered.)
    for (const pkg of unsimulatedForgeImports(bundle)) {
      const w = {
        level: 'warning' as const,
        message: `"${pkg}" is not simulated by forge-sim — the real Atlassian package is bundled ` +
          `and will run, but outside the Forge runtime it may throw or return unexpected results ` +
          `when called. If calls into "${pkg}" fail, this is why.`,
      };
      manifest.warnings.push(w);
      printManifestWarnings([w]);
    }
    // A frontend package in a backend function works here because the
    // headless host lives in the same process; on Forge the first call
    // throws (see FRONTEND_ONLY_PACKAGES).
    for (const [file, pkgs] of Object.entries(bundle.directForgeImportsByFile)) {
      for (const pkg of pkgs.filter((p) => FRONTEND_ONLY_PACKAGES.includes(p))) {
        const w = {
          level: 'warning' as const,
          message: `${file} imports ${pkg}, a frontend package, from a backend function. On Forge a function ` +
            `has no bridge host, so the first call throws "Unable to establish a connection with the Custom UI ` +
            `bridge". Headless forge-sim answers it because the test process is also the frontend host, so this ` +
            `works here and fails there: call the bridge from the UI, and @forge/api from the backend.`,
        };
        manifest.warnings.push(w);
        printManifestWarnings([w]);
      }
    }
  }

  for (const [fnKey, fnDef] of manifest.functions) {
    try {
      const { fileStem, exportName } = parseHandlerString(fnDef.handler);
      const filePath = await resolveHandlerFile(absDir, fileStem, handlerResolution);


      if (!filePath) {
        errors.push({
          functionKey: fnKey,
          error: manualPackaging
            ? `Could not find handler file for "${fnDef.handler}" under app.package.path ` +
              `(tried ${manifest.handlersDirectory}/${fileStem}.{js,cjs,ts} — .tsx/.jsx are not loadable ` +
              `by Node, .mjs is not accepted by Forge lint, and the packaging standard requires CommonJS ` +
              `handlers). Manual packaging ` +
              `resolves handlers ONLY inside the package directory — run your build so the ` +
              `compiled file exists there.`
            : `Could not find handler file for "${fnDef.handler}" (tried src/${fileStem}.{js,ts,mjs,cjs} and ${fileStem}.{js,ts,mjs,cjs})`,
        });
        continue;
      }

      if (manualPackaging && filePath.endsWith('.ts')) {
        const w = {
          level: 'warning' as const,
          message: `Handler "${fnDef.handler}" resolved to a TypeScript source file ` +
            `(${filePath.slice(absDir.length + 1)}). Manual packaging uploads files as-is; Node 22.18+ ` +
            `can strip types, but the Forge runtime's Node is not yours and shipping source is rarely ` +
            `intended — point app.package.path at your compiled CommonJS output.`,
        };
        manifest.warnings.push(w);
        printManifestWarnings([w]);
      }

      if (manualPackaging && filePath.endsWith('.js') && (await nearestPackageType(filePath)) === 'module') {
        const w = {
          level: 'warning' as const,
          message: `Handler "${fnDef.handler}" resolved to ${filePath.slice(absDir.length + 1)}, which Node ` +
            `loads as an ES module because the nearest package.json declares "type": "module". The Forge ` +
            `packaging standard requires manual-packaged handlers to be CommonJS modules ` +
            `(developer.atlassian.com/platform/forge/manifest-reference/packaging/standard/) — the Forge ` +
            `runtime require()s the file. forge-sim can import it, so the app runs here but is off-standard ` +
            `in production. Build to CommonJS (esbuild --format=cjs, tsc "module": "commonjs", webpack ` +
            `output.library.type commonjs).`,
        };
        manifest.warnings.push(w);
        printManifestWarnings([w]);
      }

      // Import the source file exactly once per deploy, reusing the same
      // module for every manifest function that points at it. See the
      // `moduleCache` comment above for the F8 backstory.
      let mod = moduleCache.get(filePath);
      if (!mod) {
        if (manualPackaging) {
          // As-is import — no esbuild. The query string busts the ESM cache
          // for the entry across deploys; CJS trees were already evicted via
          // clearRequireCacheUnder above.
          const fileUrl = pathToFileURL(filePath).href +
            `?forge-sim-deploy=${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
          mod = await import(fileUrl);
        } else {
          if (!bundle) throw new Error(`forge-sim: no bundle was built for ${filePath}`);
          mod = await importEntry(bundle, filePath);
        }
        moduleCache.set(filePath, mod);
      }

      const handler = mod[exportName] ?? mod.default?.[exportName];
      if (!handler) {
        errors.push({
          functionKey: fnKey,
          error: `Module "${filePath}" has no export "${exportName}". Available: ${Object.keys(mod).join(', ')}`,
        });
        continue;
      }

      handlerExports.set(fnKey, handler);
      loadedFunctions.push(fnKey);
    } catch (err) {
      errors.push({
        functionKey: fnKey,
        error: `Failed to load "${fnDef.handler}": ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // ── Function reference validation (eval-4 F2) ────────────────────────────
  // Real Forge lint rejects any module that references an undeclared function.
  // Before this check, a trigger pointing at a missing function deployed with
  // errors: [] and firing the event was a silent no-op — the inverted parity
  // violation (green in forge-sim, rejected by Forge lint).
  {
    const declaredKeys = [...manifest.functions.keys()];
    const available = declaredKeys.length > 0
      ? ` Declared functions: ${declaredKeys.join(', ')}`
      : ' No functions are declared in modules.function.';
    const checkFunctionRef = (moduleDesc: string, fnKey: string | undefined) => {
      if (fnKey === undefined) {
        errors.push({
          functionKey: moduleDesc,
          error: `${moduleDesc} does not reference a function. Real Forge lint rejects this manifest.`,
        });
        return;
      }
      if (!manifest.functions.has(fnKey)) {
        errors.push({
          functionKey: fnKey,
          error: `${moduleDesc} references function "${fnKey}" which is not declared in modules.function. ` +
            `Real Forge lint rejects this manifest.${available}`,
        });
      }
    };
    for (const t of manifest.triggers) checkFunctionRef(`Trigger "${t.key}"`, t.functionKey);
    for (const c of manifest.consumers) checkFunctionRef(`Consumer "${c.key}"`, c.functionKey);
    for (const st of manifest.scheduledTriggers) checkFunctionRef(`Scheduled trigger "${st.key}"`, st.functionKey);
    for (const wt of manifest.webTriggers) checkFunctionRef(`Web trigger "${wt.key}"`, wt.functionKey);
  }

  // ── Determine function types from manifest context ──────────────────────
  // Build sets of function keys by how they're used in the manifest
  const triggerFnKeys = new Set(manifest.triggers.map(t => t.functionKey));
  const consumerFnKeys = new Set(manifest.consumers.map(c => c.functionKey));
  const scheduledFnKeys = new Set(manifest.scheduledTriggers.map(s => s.functionKey));
  const resolverFnKeys = new Set<string>();
  for (const uiModule of manifest.uiModules) {
    if (uiModule.resolverFunctionKey) resolverFnKeys.add(uiModule.resolverFunctionKey);
  }

  // 3. Wire up resolvers (UI bridge pattern) and register module routing
  // UI modules reference functions via resolver.function — those functions
  // export a Resolver's getDefinitions() result, the dispatch closure the
  // platform calls with the requested key. The sim registers the closure
  // under its function key and routes a module's invoke to it; the keys it
  // defines come from the bundler's tag when forge-sim built the bundle.
  const registerResolverFunction = (fnKey: string, exported: Function): boolean => {
    const keys = bundledResolverDefinitions(exported);
    if (keys === null && !detectResolverDispatch(exported)) return false;
    sim.resolver.registerDispatch(fnKey, exported as any, keys);
    return true;
  };
  for (const uiModule of manifest.uiModules) {
    // Register module routing (resolver function key and/or endpoint key)
    sim.registerModuleRoute(uiModule.key, {
      resolverFunctionKey: uiModule.resolverFunctionKey,
      endpointKey: uiModule.endpointKey,
      moduleType: uiModule.type,
    });

    if (!uiModule.resolverFunctionKey) continue;

    const exported = handlerExports.get(uiModule.resolverFunctionKey);
    if (!exported) continue;

    if (typeof exported === 'object') {
      // A plain `{ foo: fn }` map exported without @forge/resolver: register
      // each function so invoke() can reach it, once per key (a second
      // module naming the same function must not re-define its keys and
      // trip the "overwriting" warning meant for duplicate definitions).
      const already = new Set(sim.resolver.getDefinitions());
      for (const [defKey, defHandler] of Object.entries(exported)) {
        if (typeof defHandler !== 'function') continue;
        if (!already.has(defKey)) sim.resolver.define(defKey, defHandler as any);
        sim.registerResolverOwnership(defKey, uiModule.resolverFunctionKey);
      }
    } else if (typeof exported === 'function') {
      if (registerResolverFunction(uiModule.resolverFunctionKey, exported)) {
        // Ownership (one owner per key) feeds validateResolverAccess and the
        // module a module-less invoke is attributed to; a key two functions
        // share is settled by the invoking module's own closure.
        for (const key of bundledResolverDefinitions(exported) ?? []) {
          sim.registerResolverOwnership(key, uiModule.resolverFunctionKey);
        }
      } else if (!sim.resolver.getDefinitions().includes(uiModule.resolverFunctionKey)) {
        // A bare `(req) => ...` handler exported as the resolver function.
        sim.resolver.define(uiModule.resolverFunctionKey, exported);
        sim.registerResolverOwnership(uiModule.resolverFunctionKey, uiModule.resolverFunctionKey);
      }
    }
  }

  // Also register non-resolver functions that export definitions maps
  // (e.g., functions used by invoke() but not referenced by UI modules)
  for (const [fnKey, handler] of handlerExports) {
    if (typeof handler === 'object') {
      // Definitions map — register each sub-handler as resolver type
      for (const [defKey, defHandler] of Object.entries(handler)) {
        if (typeof defHandler === 'function' && !sim.resolver.getDefinitions().includes(defKey)) {
          sim.resolver.define(defKey, defHandler as any);
        }
      }
    } else if (typeof handler === 'function' && !resolverFnKeys.has(fnKey)) {
      // A resolver function no UI module claims (the loop above only covers
      // modules with `resolver.function`). Apps call its definitions straight
      // through sim.invoke(), so it is registered the same way. Trigger,
      // consumer and web-trigger handlers are never mistaken for one: the
      // bundler's tag names the closures it built, and the signature
      // fallback needs `call`/`functionKey`, which (event, context) handlers
      // do not mention.
      registerResolverFunction(fnKey, handler);
    }
  }

  // Keys registered by THIS deploy pass. The web-trigger and generic steps
  // below must not clobber a more specific type registered a few lines up —
  // but they MUST clobber registrations from a PREVIOUS deploy, or a redeploy
  // keeps serving the old handler (web triggers did exactly that: the old
  // guard was `!sim.functions.has(key)`, which is indistinguishable from
  // "registered by deploy #1"). Fresh code on redeploy is the whole point.
  const registeredThisDeploy = new Set<string>();
  const registerFresh = (key: string, handler: (...args: any[]) => any, type: Parameters<typeof sim.registerFunction>[2]) => {
    sim.registerFunction(key, handler, type);
    registeredThisDeploy.add(key);
  };

  // 4. Register trigger functions in the function registry
  // Triggers receive (event, context) as two separate arguments.
  for (const trigger of manifest.triggers) {
    const handler = handlerExports.get(trigger.functionKey);
    if (handler && typeof handler === 'function') {
      registerFresh(trigger.functionKey, handler, 'trigger');
    }
  }

  // 5. Wire up consumers
  // v2+ (@forge/events 2.x): the function IS the handler, invoked with
  // (event, context) as two separate arguments where event is the AsyncEvent
  // ({ body, jobId, retryContext }).
  // v1 (deprecated `resolver: { function, method }` shape): the function
  // exports a Resolver's dispatch closure; `method` names which definition
  // receives queue events, invoked with the resolver convention — a single
  // ({ payload, context }) object where payload is the event body and jobId
  // rides on context. (This shape used to be a silent event sink.)
  // What getAppContext() and the runtime budget describe for a delivery: the
  // consumer module's key, its function, and that function's timeoutSeconds.
  const consumerRegistration = (consumer: { key: string; functionKey: string }) => ({
    functionKey: consumer.functionKey,
    moduleKey: consumer.key,
    timeoutSeconds: manifest.functions.get(consumer.functionKey)?.timeoutSeconds,
  });
  for (const consumer of manifest.consumers) {
    const exported = handlerExports.get(consumer.functionKey);
    if (!exported) continue; // missing/failed function already surfaced in errors

    if (consumer.resolverMethod !== undefined) {
      const method = consumer.resolverMethod;
      // The closure's definition keys, when the bundler tagged it; a plain
      // `{ key: fn }` map's own keys; null for an untagged closure, whose
      // keys only it knows (a missing method then fails at delivery).
      const isDispatch = typeof exported === 'function' && sim.resolver.getDispatchKeys().includes(consumer.functionKey);
      const defs = typeof exported === 'object' ? exported as Record<string, unknown> : undefined;
      const available: string[] | null = isDispatch
        ? (bundledResolverDefinitions(exported) ? [...bundledResolverDefinitions(exported)!] : null)
        : defs ? Object.keys(defs).filter((k) => typeof defs[k] === 'function') : [];
      if ((!isDispatch && !defs) || (available && !available.includes(method))) {
        errors.push({
          functionKey: consumer.functionKey,
          error: `Consumer "${consumer.key}" uses the v1 resolver shape with method ` +
            `"${method}", but function "${consumer.functionKey}" ` +
            (isDispatch || defs
              ? `has no resolver definition with that name. Available: ${available!.join(', ') || '(none)'}`
              : `does not export a Resolver's definitions (export resolver.getDefinitions()).`),
        });
        continue;
      }
      const methodHandler = isDispatch
        ? (req: { payload: unknown; context: unknown }) => callDispatch(exported as ResolverDispatch, method, req as any)
        : (defs![method] as (req: { payload: unknown; context: unknown }) => unknown);
      const wrapped = wrapV1ConsumerHandler(methodHandler);
      registerFresh(consumer.functionKey, wrapped, 'consumer');
      sim.registerConsumer(consumer.queue, wrapped, consumerRegistration(consumer));
      continue;
    }

    if (typeof exported === 'function') {
      registerFresh(consumer.functionKey, exported, 'consumer');
      sim.registerConsumer(consumer.queue, exported, consumerRegistration(consumer));
    }
  }

  // 6. Register scheduled trigger functions
  // Scheduled triggers receive ({ context: { cloudId, moduleKey }, contextToken }, context)
  // and must return { statusCode, body?, headers?, statusText? }.
  for (const st of manifest.scheduledTriggers) {
    const handler = handlerExports.get(st.functionKey);
    if (handler && typeof handler === 'function') {
      registerFresh(st.functionKey, handler, 'scheduledTrigger');
    }
  }

  // 7. Register web trigger functions
  // Web triggers receive (request, context) — request is { method, path,
  // headers, queryParameters, body }. Registering them with their real type
  // (instead of letting them fall through to the generic/resolver bucket
  // below) keeps them OUT of the resolvers list and lets sim.invoke() catch
  // the wrong-convention call with a pointer to fireWebTrigger (eval B4).
  for (const wt of manifest.webTriggers) {
    const handler = handlerExports.get(wt.functionKey);
    if (handler && typeof handler === 'function' && !registeredThisDeploy.has(wt.functionKey)) {
      registerFresh(wt.functionKey, handler, 'webTrigger');
    }
  }

  // 8. Register remaining functions under the kind the manifest gives them
  // (pre-uninstall, custom field value, JQL, workflow, action, resolver), or
  // generic when no known module binds them. The kind is what decides whether
  // sim.invoke() hands the function a user (function-registry.ts).
  for (const [fnKey, handler] of handlerExports) {
    if (typeof handler === 'function' && !registeredThisDeploy.has(fnKey)) {
      registerFresh(fnKey, handler, manifest.functions.get(fnKey)?.type ?? 'generic');
      // Also make it available via resolver.define() for backward compat.
      // Not a dispatch closure: that is reached through its definitions,
      // and handed a resolver request directly it would die on
      // `undefined.functionKey`.
      if (!sim.resolver.getDefinitions().includes(fnKey) && !sim.resolver.getDispatchKeys().includes(fnKey)) {
        sim.resolver.define(fnKey, handler);
      }
    }
  }

  // Store manifest + app dir on simulator BEFORE firing scheduled triggers —
  // fireScheduledTrigger looks the trigger up in sim.manifest and throws
  // "No manifest loaded" otherwise. loadManifestData only sets state
  // (manifest ref, module routing, webTrigger URLs, remotes), so hoisting it
  // above the firing step is side-effect-free.
  sim.loadManifestData(manifest);
  sim.setAppDir(absDir);

  // 9. Fire scheduled triggers once on deploy (unless opted out)
  // In real Forge, every scheduled trigger "starts shortly after it is
  // created, about 5 minutes after app deployment", then repeats on its
  // interval — so firing each one once at deploy time is the time-compressed
  // equivalent, and it's what runs migration triggers before tests touch the
  // database. Opt out with { fireScheduledTriggers: false } for apps whose
  // scheduled jobs have side effects you don't want on every deploy.
  //
  // Delegates to sim.fireScheduledTrigger — the single source of truth for
  // the request shape ({ context: { cloudId, moduleKey }, contextToken }) and
  // full context (installContext, connected-account identity). Per Atlassian's
  // scheduled-trigger doc the handler's RETURN VALUE IS IGNORED — so only a
  // THROWING handler lands in `errors` (and fails the deploy by default). An
  // earlier version demanded the web-trigger { statusCode } shape and failed
  // the whole deploy for the no-return handler Atlassian's own example uses
  // (adversarial 1019 F4). Requires loadManifestData to have run first — see
  // the hoisted call above.
  const fireScheduled = options.fireScheduledTriggers !== false;
  const scheduledTriggerFires: DeployScheduledTriggerFire[] = [];
  for (const st of fireScheduled ? manifest.scheduledTriggers : []) {
    const handler = handlerExports.get(st.functionKey);
    if (handler && typeof handler === 'function') {
      console.log(` ⏰ Firing scheduled trigger: ${st.key} (${st.functionKey})`);
      try {
        const result = await sim.fireScheduledTrigger(st.key);
        if (result.statusCode >= 400) {
          const detail = result.error ?? `status ${result.statusCode}`;
          console.error(` ⚠️ Scheduled trigger "${st.key}" failed: ${detail}`);
          errors.push({ functionKey: st.functionKey, error: `Scheduled trigger error: ${detail}` });
          scheduledTriggerFires.push({
            key: st.key,
            function: st.functionKey,
            statusCode: result.statusCode,
            error: detail,
          });
        } else {
          scheduledTriggerFires.push({
            key: st.key,
            function: st.functionKey,
            statusCode: result.statusCode,
          });
        }
      } catch (err: any) {
        console.error(` ⚠️ Scheduled trigger "${st.key}" failed:`, err.message);
        errors.push({ functionKey: st.functionKey, error: `Scheduled trigger error: ${err.message}` });
        scheduledTriggerFires.push({
          key: st.key,
          function: st.functionKey,
          error: err.message,
        });
      }
    }
  }

  // 10. UI resources are NOT loaded during deploy — they're lazy-loaded by
  //    sim.ui.render(moduleKey) for per-module ForgeDoc isolation and proper
  //    context scoping. We DO record the resource keys at deploy time so the
  //    deploy response accurately reflects what the simulator knows about,
  //    and surface a clear error for any resource whose `path` doesn't resolve
  //    to a real file on disk — that's a typo waiting to explode at render.
  for (const resource of manifest.resources.values()) {
    const resolved = await resolveResourceFile(absDir, resource.path);
    if (resolved === null) {
      errors.push({
        functionKey: resource.key,
        error: `Resource "${resource.key}" path "${resource.path}" does not resolve to a file (tried exact + ${FILE_EXTENSIONS.join('/')} extensions).`,
      });
      continue;
    }
    loadedResources.push(resource.key);
  }

  // Initialize FIT provider if the manifest has remotes
  if (manifest.remotes.size > 0) {
    await sim.fit.init(absDir);
  }

  return finishDeploy({ loadedFunctions, loadedResources, bundle, scheduledTriggerFires, errors });

  /**
   * The result every exit of deploy() goes through: the manifest-derived
   * summaries, the optional type check, and the throwOnError contract.
   */
  async function finishDeploy(outcome: {
    loadedFunctions: string[];
    loadedResources: string[];
    bundle: BundleResult | null;
    scheduledTriggerFires: DeployScheduledTriggerFire[];
    errors: Array<{ functionKey: string; error: string }>;
  }): Promise<DeployResult> {
    const { loadedFunctions, loadedResources, bundle, scheduledTriggerFires, errors } = outcome;
    // Optional TypeScript check (opt-in here; always on for MCP/daemon —
    // see DeployOptions.typeCheck for the cost rationale). Eval-6 F4.
    let typeErrors: TypeCheckError[] | undefined;
    if (options.typeCheck) {
      const { typeCheck } = await import('./type-checker.js');
      typeErrors = typeCheck(absDir);
    }

    const result: DeployResult = {
      manifest,
      loadedFunctions,
      loadedResources,
      resolvers: sim.resolver.getDefinitions(),
      bundle: bundle ? { cached: bundle.cached, inlinedForgePackages: bundle.inlinedForgePackages } : undefined,
      triggers: manifest.triggers.map((t) => ({
        key: t.key,
        events: t.events,
        function: t.functionKey,
      })),
      consumers: manifest.consumers.map((c) => ({
        key: c.key,
        queue: c.queue,
        function: c.functionKey,
      })),
      uiModules: manifest.uiModules.map((u) => ({
        key: u.key,
        type: u.type,
        resource: u.resourceKey,
        resolver: u.resolverFunctionKey,
      })),
      webTriggers: manifest.webTriggers.map((wt) => ({
        key: wt.key,
        function: wt.functionKey,
      })),
      scheduledTriggers: manifest.scheduledTriggers.map((st) => ({
        key: st.key,
        function: st.functionKey,
        interval: st.interval,
      })),
      scheduledTriggerFires,
      errors,
      // Error-level entries were promoted into `errors` above (eval-6 F5) —
      // keeping them here too would double-report on every surface.
      warnings: manifest.warnings.filter((w) => w.level !== 'error'),
      ...(typeErrors !== undefined ? { typeErrors } : {}),
    };

    // Eval-6 F3: throw by default so a broken deploy fails AT the deploy, not
    // 19 tests later with "No resolver defined". MCP / daemon / dev pass
    // { throwOnError: false } and inform instead.
    if (
      options.throwOnError !== false &&
      (errors.length > 0 || (typeErrors?.length ?? 0) > 0)
    ) {
      throw new DeployError(result);
    }

    return result;
  }
}
