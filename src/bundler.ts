/**
 * App bundler — esbuild over an app's entry points, the way `forge deploy`
 * builds a function before the Forge runtime ever loads it. Backend bundles
 * inline EVERY dependency; frontend bundles inline everything except the
 * shared runtime packages, which are pinned to absolute paths (see
 * PINNED_FRONTEND for why).
 *
 * Why inline instead of leaving dependencies external: real Forge never
 * performs module resolution at runtime. The bundler has already resolved
 * every `@forge/*` import, applied CommonJS↔ESM interop (an `__esModule`
 * default is handed back as the default), inferred extensions on deep
 * imports, honoured `browser` fields and deduplicated React — and the
 * runtime loads one file and injects the globals. Doing the same here means
 * the sim needs none of the loader-side re-implementations of those bundler
 * behaviours (the CJS default facade, passthrough resolution, the
 * browser-field mapping, React dedup), and what remains is exactly what real
 * Forge has: the seams.
 *
 * Two sim-side touches on the real packages happen at bundle time, both tiny
 * and both named here so nobody discovers them by surprise:
 *  - `@forge/resolver/out/index.js` gets a few appended lines that record,
 *    per Resolver instance, the keys `define()` was given and tag the closure
 *    `getDefinitions()` returns with that set (a global WeakMap, read by
 *    `bundledResolverDefinitions` below). The real class keeps its handlers
 *    in a private map and the platform only ever calls the closure, so
 *    without this the sim could route a key (it asks the closure, as Forge
 *    does) but not list one: `forge_sim_info`'s resolver list, per-module
 *    ownership and the "No resolver defined for X" hint read the tag. The
 *    package's own behaviour is untouched: duplicate keys throw, results are
 *    JSON-sanitised, `define()` chains.
 *  - `@forge/api/out/api/i18n.js` gets one appended line registering its
 *    module-level `resetTranslationsCache` in a global set, so the sim's
 *    i18n store can still invalidate the TranslationsGetter cache of a copy
 *    that lives inside an app bundle (src/i18n-store.ts) — a copy that is
 *    in no module cache. The package does not export that function
 *    anywhere public. (The pinned frontend `@forge/bridge` needs no such
 *    line: it is a real module in Node's cache, reached from there.)
 *
 * Caching: a build is keyed by its entry set and platform, and considered
 * fresh while every input file esbuild recorded (the metafile) still has the
 * same mtime and size. A hit copies the cached output into the caller's
 * unique output dir — the unique dir is what defeats module caches (Node's
 * and vite-node's) on redeploy and re-render, so it is never skipped.
 */

import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import type { Metafile, Plugin } from 'esbuild';
import { PASSTHROUGH_OK } from './shims/shim-registry.js';

export type BundlePlatform = 'node' | 'browser';

export interface BundleOptions {
  /** The app root. Entry paths are reported relative to it; its node_modules win. */
  appDir: string;
  /**
   * Absolute paths of the files to bundle. One esbuild build, one output per
   * entry, no chunk splitting: each output carries its own copy of every
   * shared module, as @forge/bundler emits `[name].cjs` per handler module.
   */
  entryPoints: string[];
  platform: BundlePlatform;
  /** Unique, not-yet-existing directory to write this build (or the cache hit) into. */
  outDir: string;
  /** Skip the cache entirely (always rebuild, never store). */
  noCache?: boolean;
}

export interface BundleResult {
  /**
   * Absolute entry path → absolute path of that entry's own output file.
   * `importEntry()` does the lookup. The Forge runtime wrapper does the
   * same per invocation: `require(<appCodeDir>/<dir>/bundled/<file>.cjs)`
   * and calls the export the handler string names, so two handler files
   * never share a module instance, while two functions in one file do.
   */
  entryFiles: Map<string, string>;
  /** `file://` URL of the first entry's output (single-entry callers: the frontend render). */
  url: string;
  /** True when the output came from the cache rather than a fresh build. */
  cached: boolean;
  /** `@forge/<name>` packages whose code ended up inside the bundle (any depth). */
  inlinedForgePackages: string[];
  /** `@forge/<name>` packages imported DIRECTLY by app code (not transitively). */
  directForgeImports: string[];
  /** The same, per importing app file (path relative to the app dir). */
  directForgeImportsByFile: Record<string, string[]>;
}

// ── Locations ─────────────────────────────────────────────────────────────

const HERE = fileURLToPath(import.meta.url);
/** Package root: src/bundler.ts and dist/bundler.js are both one level down. */
const PKG_ROOT = resolve(dirname(HERE), '..');
/**
 * The modules Forge's webpack config ignores (IgnorePlugin entries in
 * @forge/bundler out/config/common.js): the optional dependencies node-fetch,
 * ws and bunyan `require` behind try/catch. They stay external here, so the
 * require fails at call time as it does on Forge. Every OTHER bare specifier
 * must resolve from the app's own node_modules chain or the build fails, as
 * `forge deploy` fails: forge-sim's own node_modules are never a fallback.
 * Asserted against the installed package by bundler-spec-contract.test.ts.
 */
export const FORGE_IGNORED_SPECIFIERS: readonly RegExp[] = [/^encoding$/, /^(bufferutil|utf-8-validate)$/, /^dtrace-provider$/];
/**
 * Fingerprint of THIS module's compiled source, mixed into every cache key so
 * a change to how bundles are produced (plugins, banner, interop rewrite,
 * output shape) invalidates every cache entry on disk. Without it a cache
 * under a fixture kept serving bundles from a previous bundler version —
 * found when a cache hit imported 20x slower than a fresh build of the same
 * app, because the hit was an older output shape vite-node had to transform.
 */
const BUNDLER_FINGERPRINT = createHash('sha1').update(readFileSync(HERE)).digest('hex').slice(0, 12);

/**
 * Extension resolution order, mirrored from @forge/bundler's webpack
 * `resolve.extensions` — backend from config/common.js, frontend from
 * config/nativeui.js minus the image types (esbuild would need loaders for
 * those; Forge serves them as asset/resource URLs). Order only matters when
 * siblings differ by extension, but `.ts` before `.tsx` and `.js` before
 * `.jsx` is Forge's order, not esbuild's default (`.tsx` first). Asserted
 * against the installed package by bundler-spec-contract.test.ts.
 */
export const RESOLVE_EXTENSIONS: Record<BundlePlatform, string[]> = {
  node: ['.ts', '.tsx', '.js', '.jsx', '.json', '.cjs'],
  browser: ['.ts', '.tsx', '.js', '.jsx'],
};

/**
 * Where the sim's esbuild output KNOWINGLY differs from Forge's webpack
 * output. The contract test asserts each entry in both directions — if
 * Atlassian changes their side or we change ours, it fails and the record
 * must be revisited rather than quietly drift. Keep the reasons honest.
 */
export const KNOWN_SPEC_DEVIATIONS = {
  backendTarget: {
    forge: 'node18',
    ours: 'node22',
    reason:
      'esbuild `target` only lowers syntax. Forge lowers to node18 and runs the result on the nodejs22.x ' +
      'runtime the manifest names; node22 syntax is a superset the same runtime executes identically.',
  },
} as const;

/**
 * The static esbuild options every build shares — one object so the contract
 * test can compare them with @forge/bundler's config instead of reading the
 * build call.
 *
 * JSX is deliberately NOT set. Forge's bundler (config/nativeui.js) has two
 * rules: .jsx goes through Babel with `pragma: 'React.createElement'`
 * (classic, always), and .tsx goes through ts-loader with no override, so
 * the app's own tsconfig.json decides. esbuild unset does exactly that
 * pair: tsconfig `jsx` for .tsx, `React.createElement` otherwise. Forcing
 * 'automatic' (the old setting) let a .tsx app with no React import and no
 * tsconfig render here and fail `forge deploy` — the inverse parity
 * violation. No `minify` either: Forge builds `mode: production` with
 * `optimization.minimize: false`.
 *
 * Format: CJS for the backend — what Forge ships (`libraryTarget:
 * 'commonjs'`) and what its runtime loader require()s. Native `require`/
 * `__dirname` in scope (the old ESM output needed a banner to fake them),
 * bundles evict from `require.cache` on redeploy instead of pinning their
 * module graph in Node's ESM registry forever, and importing them bypasses
 * vite-node. `import.meta` in app code becomes undefined with a build
 * warning — measured against the real pipeline: webpack freezes
 * `import.meta.url` into a compile-time string of the build machine's
 * source path, so it is already meaningless on Forge, and nothing in any
 * fixture, docs example or real app reads it. ESM for the frontend —
 * browsers load `<script type="module">` as ESM by definition, and the
 * pinned-runtime facade is `file://` imports.
 */
export function esbuildBaseOptions(platform: BundlePlatform) {
  const isNode = platform === 'node';
  return {
    bundle: true as const,
    format: isNode ? ('cjs' as const) : ('esm' as const),
    platform,
    target: isNode ? KNOWN_SPEC_DEVIATIONS.backendTarget.ours : 'es2022',
    resolveExtensions: RESOLVE_EXTENSIONS[platform],
    // Backend maps are EXTERNAL (bundle.cjs.map): Node caches every loaded
    // module's inline source map in memory and keeps it after the module is
    // evicted from require.cache — measured at ~950 KB/deploy on a fat app
    // (heap snapshot: 41 sourceMappingURL strings after 40 deploys, 1 module
    // source). A linked map keeps stack traces readable at zero heap cost.
    // Frontend bundles keep inline maps: their file is deleted right after
    // import, so a linked map would 404.
    sourcemap: isNode ? ('linked' as const) : ('inline' as const),
    metafile: true as const,
    write: false as const,
    logLevel: 'silent' as const,
  };
}

/**
 * Force bundler-style ("Babel") CommonJS interop for default imports.
 *
 * esbuild decides per importer: an ESM file inside a `"type": "module"`
 * package (or any .mjs/.mts) gets NODE semantics — `import kvs from
 * '@forge/kvs'` yields the whole `module.exports`, and `kvs.get` is undefined
 * — while every other importer gets the bundler convention where an
 * `__esModule` module's default is `exports.default`. There is no option to
 * override it. Forge's own bundler applies the bundler convention to every
 * app, which is why Atlassian's documented default-import style works in
 * production for `"type": "module"` apps too. forge-sim's package.json is
 * itself `"type": "module"`, so every in-repo fixture without a package.json
 * of its own would otherwise hit Node mode.
 *
 * The output is unminified, so the helper call is stable and greppable:
 * `__toESM(require_x(), 1)` — the `1` is `isNodeMode`. Dropping it is the
 * whole switch (esbuild's `__toESM` reads only that flag).
 */
function forceBundlerInterop(code: string): string {
  return code.replace(/__toESM\((require_[A-Za-z0-9_$]+\(\)), 1\)/g, '__toESM($1)');
}

/** Global registry of bundled `@forge/api` i18n cache resets; read by src/i18n-store.ts. */
export const I18N_RESET_REGISTRY_KEY = Symbol.for('forge-sim.i18n-cache-resets');

/**
 * Global registry of bundled `@forge/resolver` definitions: dispatch closure
 * (what `getDefinitions()` returned) → the keys its Resolver was given.
 * Written by the lines the bundler appends to the package (plugin below).
 */
export const RESOLVER_DEFINITIONS_KEY = Symbol.for('forge-sim.resolver-definitions');

/**
 * The definition keys a bundled `@forge/resolver` dispatch closure owns, or
 * null for a closure forge-sim did not bundle (manual packaging, a Resolver
 * built in a test file): the real package ran without the hook there, and
 * its keys stay private, so the deployer falls back to asking the closure.
 */
export function bundledResolverDefinitions(dispatch: unknown): ReadonlySet<string> | null {
  const registry = (globalThis as Record<symbol, unknown>)[RESOLVER_DEFINITIONS_KEY] as
    WeakMap<object, Set<string>> | undefined;
  if (!registry || (typeof dispatch !== 'function' && typeof dispatch !== 'object') || dispatch === null) return null;
  return registry.get(dispatch) ?? null;
}

// ── Plugins ───────────────────────────────────────────────────────────────

/**
 * Frontend bundles PIN the shared runtime packages instead of inlining them.
 *
 * A fully self-contained browser bundle re-evaluates React, the reconciler
 * and @forge/bridge (~1 MB) on EVERY headless render, where Node used to
 * cache them once per process — measured at ~750 ms a render and a 4x slower
 * suite. So react*, @forge/react*, @forge/bridge* and the product bridges are
 * resolved at BUILD time to absolute paths (importer-first, forge-sim's copy
 * as the fallback, React always from wherever @forge/react resolves so there
 * is exactly one React) and left external as `file://` imports. Nothing is
 * resolved at runtime, the per-render bundle is the app's own code, and the
 * cache check stats only app files. Everything else is inlined.
 *
 * Each pinned import goes through a generated interop facade (namespace
 * `forge-sim-pinned`): esbuild cannot apply CommonJS interop to a module it
 * does not bundle, and Node's own default import of a CJS file is
 * `module.exports`, so `import ForgeReconciler from '@forge/react'` would
 * hand back the namespace and `.render` would be undefined. The facade
 * applies the bundler convention — this is the loader hook's old
 * CJS_DEFAULT_FACADE, now emitted by the bundler where it belongs.
 */
const PINNED_FRONTEND = /^(react|react-dom)(\/.*)?$|^@forge\/(react|bridge|jira-bridge|confluence-bridge|dashboards-bridge)(\/.*)?$/;
const REACT_SPECIFIER = /^(react|react-dom)(\/.*)?$/;
const PINNED_NS = 'forge-sim-pinned';

/**
 * The directory `react` must be resolved FROM so the bundle gets the same
 * copy @forge/react itself requires: the directory of @forge/react's entry
 * file, found through the app's own resolution. From there, esbuild walks
 * the same node_modules chain Node walks for @forge/react's `require('react')`
 * — a nested `@forge/react/node_modules/react` included. An app that does
 * not ship @forge/react resolves from its own root instead, where the
 * build then fails on the missing package, as `forge deploy` does.
 *
 * Resolve the entry, NOT `@forge/react/package.json`: @forge/react's
 * `exports` map does not expose `./package.json`, so that probe throws
 * ERR_PACKAGE_PATH_NOT_EXPORTED for every app and silently fell back to
 * forge-sim's React while @forge/react still came from the app — two Reacts,
 * `Cannot read properties of null (reading 'useState')` on the first hook.
 */
async function reactResolveDir(appDir: string): Promise<string> {
  const { createRequire } = await import('node:module');
  try {
    return dirname(createRequire(join(appDir, 'package.json')).resolve('@forge/react'));
  } catch {
    return appDir;
  }
}

function pinnedFacade(absPath: string): string {
  // An absolute PATH, not a file:// URL. Node accepts both; vite-node
  // externalizes `/…/node_modules/…` by path pattern and would otherwise
  // transform the whole @forge/react graph on every render (measured:
  // ~700 ms a render under vitest vs ~35 ms under plain Node).
  const spec = JSON.stringify(absPath);
  return [
    `import cjs from ${spec};`,
    `export * from ${spec};`,
    `export default (cjs && cjs.__esModule && 'default' in cjs) ? cjs.default : cjs;`,
    '',
  ].join('\n');
}

function forgeSimPlugins(platform: BundlePlatform, reactDir: string): Plugin[] {
  return [
    {
      name: 'forge-sim-pinned-externals',
      setup(build) {
        if (platform !== 'browser') return;
        // The facade's own imports are absolute paths: leave them external as-is.
        build.onResolve({ filter: /^\// }, (args) =>
          args.namespace === PINNED_NS ? { path: args.path, external: true } : undefined);
        build.onResolve({ filter: PINNED_FRONTEND }, async (args) => {
          if (args.pluginData?.forgeSimInternal) return undefined;
          const r = await build.resolve(args.path, {
            kind: args.kind,
            resolveDir: REACT_SPECIFIER.test(args.path) ? reactDir : args.resolveDir,
            importer: args.importer,
            pluginData: { forgeSimInternal: true },
          });
          if (r.errors.length > 0) return undefined; // let the normal error surface
          return { path: r.path, namespace: PINNED_NS };
        });
        build.onLoad({ filter: /.*/, namespace: PINNED_NS }, (args) => ({
          contents: pinnedFacade(args.path),
          loader: 'js',
        }));
      },
    },
    {
      name: 'forge-sim-resolver-definitions',
      setup(build) {
        // The app's own copy of the package (a missing dependency fails this
        // build as it fails `forge deploy`), with a tail that observes it:
        // `define()` records the key per instance once the real method has
        // accepted it, and `getDefinitions()` tags the closure it returns
        // with that instance's set. `makeResolver()` goes through both.
        // `exports` is the CommonJS module's own object inside esbuild's
        // wrapper; `exports.default` is the Resolver class.
        build.onLoad({ filter: /[\\/]node_modules[\\/]@forge[\\/]resolver[\\/]out[\\/]index\.js$/ }, async (args) => {
          const source = await readFile(args.path, 'utf8');
          const registration =
            `\n;(() => {\n` +
            `  const keysOf = new WeakMap();\n` +
            `  const keys = (r) => keysOf.get(r) ?? (keysOf.set(r, new Set()), keysOf.get(r));\n` +
            `  const proto = exports.default.prototype;\n` +
            `  const { define, getDefinitions } = proto;\n` +
            `  proto.define = function (functionKey, cb) {\n` +
            `    const self = define.call(this, functionKey, cb);\n` +
            `    keys(this).add(functionKey);\n` +
            `    return self;\n` +
            `  };\n` +
            `  proto.getDefinitions = function () {\n` +
            `    const dispatch = getDefinitions.call(this);\n` +
            `    (globalThis[Symbol.for('forge-sim.resolver-definitions')] ??= new WeakMap()).set(dispatch, keys(this));\n` +
            `    return dispatch;\n` +
            `  };\n` +
            `})();\n`;
          return { contents: source + registration, loader: 'js' };
        });
      },
    },
    {
      name: 'forge-sim-i18n-reset-registry',
      setup(build) {
        build.onLoad({ filter: /[\\/]node_modules[\\/]@forge[\\/]api[\\/]out[\\/]api[\\/]i18n\.js$/ }, async (args) => {
          const source = await readFile(args.path, 'utf8');
          // `exports` is the CommonJS module's own object inside esbuild's wrapper.
          const registration =
            `\n;(globalThis[Symbol.for('forge-sim.i18n-cache-resets')] ??= new Set())` +
            `.add(new WeakRef(exports.resetTranslationsCache));\n`;
          return { contents: source + registration, loader: 'js' };
        });
      },
    },
    {
      name: 'forge-sim-externals',
      setup(build) {
        // Native addons cannot be bundled (and do not run in Forge either).
        build.onResolve({ filter: /\.node$/ }, (args) => ({ path: args.path, external: true }));
        // Forge's ignore set stays external (see FORGE_IGNORED_SPECIFIERS).
        // Anything else esbuild cannot resolve is a build error, as on Forge.
        build.onResolve({ filter: /^[^./]/ }, (args) =>
          FORGE_IGNORED_SPECIFIERS.some((re) => re.test(args.path)) ? { path: args.path, external: true } : undefined);
      },
    },
    ...(platform === 'browser' ? [] : []),
  ];
}

// ── Metafile analysis ─────────────────────────────────────────────────────

// Metafile paths are relative to the app dir, so a package installed at the
// app root starts with `node_modules/` and has no separator before it.
const FORGE_PKG_IN_PATH = /(?:^|[\\/])node_modules[\\/](@forge[\\/][^\\/]+)[\\/]/;

function forgePackageOf(path: string): string | null {
  const m = FORGE_PKG_IN_PATH.exec(path);
  return m ? m[1].replace('\\', '/') : null;
}

type BundleAnalysis = Pick<BundleResult, 'inlinedForgePackages' | 'directForgeImports' | 'directForgeImportsByFile'>;

function analyze(meta: Metafile): BundleAnalysis {
  const inlined = new Set<string>();
  const direct = new Set<string>();
  const byFile: Record<string, Set<string>> = {};
  for (const [input, info] of Object.entries(meta.inputs)) {
    const pkg = forgePackageOf(input);
    if (pkg) inlined.add(pkg);
    const fromApp = !/(?:^|[\\/])node_modules[\\/]/.test(input);
    if (!fromApp) continue;
    for (const imp of info.imports) {
      const target = forgePackageOf(imp.path);
      if (!target) continue;
      direct.add(target);
      (byFile[input] ??= new Set()).add(target);
    }
  }
  return {
    inlinedForgePackages: [...inlined].sort(),
    directForgeImports: [...direct].sort(),
    directForgeImportsByFile: Object.fromEntries(Object.entries(byFile).map(([f, s]) => [f, [...s].sort()])),
  };
}

/**
 * Packages that only work inside a frontend frame: each talks to the host
 * through `globalThis.__bridge`, and a Forge backend function has none, so
 * the first call throws "Unable to establish a connection with the Custom UI
 * bridge" (@forge/bridge/out/bridge.js:8-16). Headless forge-sim is ALSO the
 * frontend host of the same process and answers the call, so a backend
 * import of one of these works here and fails there; the deployer warns.
 */
export const FRONTEND_ONLY_PACKAGES: readonly string[] = [
  '@forge/bridge',
  '@forge/react',
  '@forge/jira-bridge',
  '@forge/confluence-bridge',
  '@forge/dashboards-bridge',
];

/**
 * Direct `@forge/*` imports the sim does not answer. Transitive deps of the
 * real packages (`@forge/auth`, `@forge/egress`, `@forge/i18n`,
 * `@forge/manifest` under `@forge/api`) are not "unsimulated" in any sense an
 * app can act on, so only DIRECT imports are judged.
 */
export function unsimulatedForgeImports(result: Pick<BundleResult, 'directForgeImports'>): string[] {
  const simulated = new Set<string>([...PASSTHROUGH_OK, '@forge/resolver']);
  return result.directForgeImports.filter((p) => !simulated.has(p));
}

// ── Cache ─────────────────────────────────────────────────────────────────

interface CacheMeta extends BundleAnalysis {
  version: 4;
  inputs: Array<{ path: string; mtimeMs: number; size: number }>;
  /** Entry (absolute) → its output file, relative to the output directory. */
  entries: Array<[string, string]>;
}

function cacheRoot(appDir: string): string {
  return join(appDir, '.forge-sim', 'bundles', 'cache');
}

function cacheKey(opts: BundleOptions): string {
  const h = createHash('sha1');
  h.update(opts.platform);
  for (const e of [...opts.entryPoints].sort()) h.update('\0' + relative(opts.appDir, e));
  h.update('\0' + PKG_ROOT);
  h.update('\0' + BUNDLER_FINGERPRINT);
  return h.digest('hex').slice(0, 16);
}

async function readCache(dir: string): Promise<CacheMeta | null> {
  try {
    const meta = JSON.parse(await readFile(join(dir, 'meta.json'), 'utf8')) as CacheMeta;
    if (meta.version !== 4) return null;
    for (const input of meta.inputs) {
      const s = await stat(input.path);
      if (s.mtimeMs !== input.mtimeMs || s.size !== input.size) return null;
    }
    for (const [, out] of meta.entries) await stat(join(dir, 'files', out));
    return meta;
  } catch {
    return null; // missing, torn by a concurrent writer, or an input changed/vanished
  }
}

async function writeCache(dir: string, filesFrom: string, meta: CacheMeta): Promise<void> {
  // Build the entry under a temp name and rename into place, so a concurrent
  // reader never sees a half-written entry (vitest workers share fixture dirs).
  const tmp = `${dir}.tmp-${Math.random().toString(36).slice(2)}`;
  try {
    await mkdir(join(tmp, 'files'), { recursive: true });
    await cp(filesFrom, join(tmp, 'files'), { recursive: true });
    await writeFile(join(tmp, 'meta.json'), JSON.stringify(meta), 'utf8');
    await rm(dir, { recursive: true, force: true });
    await rename(tmp, dir);
  } catch {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// ── Build ─────────────────────────────────────────────────────────────────

/**
 * Copy a built output tree file by file: read + write, NOT fs.cp. Under
 * vite-node a bundle produced by cp() took ~1.1 s to import where an
 * identical freshly written file took ~30 ms (measured; cp's APFS clone /
 * dir-event timing interacts badly with Vite's cached fs checks). A plain
 * write behaves like the build. Every cached file comes along — node
 * bundles ship a linked .map next to each output.
 */
async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) await copyTree(src, dst);
    else await writeFile(dst, await readFile(src));
  }
}

/**
 * One esbuild build per call, ONE OUTPUT PER ENTRY and no chunk splitting —
 * what `forge deploy` does: @forge/bundler makes one webpack entry per
 * distinct handler module (out/common.js getEntryPoints) and emits
 * `[name].cjs` for each (out/runtime.js) with no splitChunks, so every
 * output carries its own copy of every shared module. Module state is
 * therefore per handler file: a counter bumped by `a.js` is invisible to
 * `b.js`, and `@forge/sql`'s migrationRunner is one instance per file.
 * (Splitting was tried and rejected: a dynamically imported CommonJS module
 * becomes a split chunk that exposes only `default`, so an app's
 * `const { route } = await import('@forge/api')` lost its named exports.)
 */
export async function bundleEntries(opts: BundleOptions): Promise<BundleResult> {
  const appDir = resolve(opts.appDir);
  const entries = opts.entryPoints.map((e) => resolve(e));
  const key = cacheKey({ ...opts, appDir, entryPoints: entries });
  const cacheDir = join(cacheRoot(appDir), key);
  const isNode = opts.platform === 'node';
  const toResult = (entryOuts: Array<[string, string]>, cached: boolean, analysis: BundleAnalysis): BundleResult => {
    const entryFiles = new Map(entryOuts.map(([entry, rel]) => [entry, join(opts.outDir, rel)] as [string, string]));
    const first = entryFiles.get(entries[0]) ?? [...entryFiles.values()][0];
    const { inlinedForgePackages, directForgeImports, directForgeImportsByFile } = analysis;
    return { entryFiles, url: pathToFileURL(first).href, cached, inlinedForgePackages, directForgeImports, directForgeImportsByFile };
  };

  if (!opts.noCache) {
    const hit = await readCache(cacheDir);
    if (hit) {
      await copyTree(join(cacheDir, 'files'), opts.outDir);
      return toResult(hit.entries, true, hit);
    }
  }

  const esbuild = await import('esbuild');
  const reactDir = isNode ? appDir : await reactResolveDir(appDir);
  const result = await esbuild.build({
    ...esbuildBaseOptions(opts.platform),
    entryPoints: entries,
    outdir: opts.outDir,
    outbase: appDir,
    entryNames: '[dir]/[name]',
    // .cjs/.mjs so Node picks the loader from the extension alone,
    // independent of the app's package.json `type`.
    outExtension: { '.js': isNode ? '.cjs' : '.mjs' },
    absWorkingDir: appDir,
    plugins: forgeSimPlugins(opts.platform, reactDir),
  });

  await mkdir(opts.outDir, { recursive: true });
  for (const file of result.outputFiles) {
    await mkdir(dirname(file.path), { recursive: true });
    const text = file.path.endsWith('.map') ? file.text : forceBundlerInterop(file.text);
    await writeFile(file.path, text, 'utf8');
  }

  const meta = result.metafile!;
  // Entry → its own output, read off the metafile (paths relative to appDir).
  const entryOuts: Array<[string, string]> = [];
  for (const [outRel, info] of Object.entries(meta.outputs)) {
    if (!info.entryPoint) continue;
    const abs = resolve(appDir, info.entryPoint);
    entryOuts.push([abs, relative(opts.outDir, resolve(appDir, outRel))]);
  }
  for (const e of entries) {
    if (!entryOuts.some(([abs]) => abs === e)) {
      throw new Error(`forge-sim: esbuild produced no output for entry ${e}`);
    }
  }
  const analysis = analyze(meta);

  if (!opts.noCache) {
    const inputs: CacheMeta['inputs'] = [];
    for (const input of Object.keys(meta.inputs)) {
      const abs = isAbsolute(input) ? input : resolve(appDir, input);
      try {
        const s = await stat(abs);
        inputs.push({ path: abs, mtimeMs: s.mtimeMs, size: s.size });
      } catch {
        // virtual or namespaced input — not a file to watch
      }
    }
    await writeCache(cacheDir, opts.outDir, { version: 4, inputs, entries: entryOuts, ...analysis });
  }

  return toResult(entryOuts, false, analysis);
}

/**
 * Import one entry's own output and return its module namespace. Backend
 * bundles are CJS and go through `require()` — Node's own CJS loader
 * (vite-node never sees them), and the file lands in `require.cache` where
 * the next deploy's clearRequireCacheUnder() can EVICT it. The old ESM output
 * was pinned in Node's module registry for the life of the process —
 * measured at ~280 KB to several MB per redeploy depending on how much
 * @forge/* was inlined. Frontend bundles stay ESM module scripts and keep
 * dynamic import().
 */
export async function importEntry(bundle: BundleResult, entryPath: string): Promise<any> {
  const file = bundle.entryFiles.get(resolve(entryPath));
  if (!file) throw new Error(`forge-sim: bundle has no entry for ${entryPath}`);
  if (file.endsWith('.cjs')) {
    const require = createRequire(import.meta.url);
    return require(file);
  }
  return await import(pathToFileURL(file).href);
}

/** Remove cache entries for an app (tests, `forge-sim reset`). Best-effort. */
export async function clearBundleCache(appDir: string): Promise<void> {
  await rm(cacheRoot(resolve(appDir)), { recursive: true, force: true }).catch(() => {});
}

/** Names of cache entries present for an app — for tests and diagnostics. */
export async function listBundleCache(appDir: string): Promise<string[]> {
  try {
    return (await readdir(cacheRoot(resolve(appDir)))).filter((n) => !n.includes('.tmp-')).sort();
  } catch {
    return [];
  }
}
