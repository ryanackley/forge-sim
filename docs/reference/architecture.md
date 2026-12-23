# Architecture

How forge-sim runs your Forge app code unmodified and connects it to the simulator. This page is written for people working on forge-sim.

## Overview

forge-sim is a single in-process simulator, `ForgeSimulator`. It exposes Forge's storage, queues, product APIs, UI rendering, triggers, remotes, LLM and realtime as plain methods on a `sim` object. This page explains how your app code, which calls `requestJira()`, `kvs.set()`, `chat()` and so on, reaches those methods.

The app runs the real `@forge/*` packages on the backend and the frontend. The packages reach the simulator through globals that forge-sim installs in the places the Forge platform would:

```
┌─────────────────────────────────────────┐   ┌─────────────────────────────────────────┐
│ Frontend                                │   │ Backend (Node)                          │
│                                         │   │                                         │
│ Custom UI / UI Kit module               │   │ resolver.ts, trigger.ts, etc.           │
│ import { invoke } from '@forge/bridge'  │   │ import { requestJira } from             │
│      │                                  │   │ '@forge/api'                            │
│      ▼                                  │   │      │                                  │
│ real @forge/bridge                      │   │      ▼                                  │
│      │                                  │   │ real @forge/api, inlined by esbuild     │
│      ▼                                  │   │ into the deploy bundle                  │
│ globalThis.__bridge.callBridge          │   │      │                                  │
│      │                                  │   │      ▼                                  │
│      ├──────────────────┐               │   │ global.__forge_fetch__   (platform I/O) │
│      ▼                  ▼               │   │ global.__forge_runtime__ (identity)     │
│ headless host      browser host         │   │      │                                  │
│ (tests, MCP)       (dist/bridge.js      │   │      ▼                                  │
│      │              in a dev page)      │   │ src/runtime/seam-fetch.ts               │
│      │                  │               │   │ src/runtime/forge-runtime.ts            │
│      │             WebSocket RPC        │   │      │                                  │
│      │             to the dev server    │   │      │                                  │
│      │ direct call      │               │   │      │ direct call                      │
└──────┼──────────────────┼───────────────┘   └──────┼──────────────────────────────────┘
       │                  │                          │
       └──────────────────┴────────────┬─────────────┘
                                       ▼
                            ┌──────────────────────┐
                            │   ForgeSimulator     │
                            │    (sim.kvs, sim.    │
                            │     productApi, ...) │
                            └──────────────────────┘
```

### The globals real Forge provides

The real `@forge/api`, `@forge/kvs`, `@forge/sql`, `@forge/llm` and the other backend packages leave the platform calls to the host. They depend on two globals that the Forge container installs before your handler is imported:

- `global.__forge_fetch__(descriptor, path, init)` carries every platform call: product APIs, remotes, third-party providers, KVS, SQL, the Object Store, LLM, realtime and events.
- `global.__forge_runtime__` carries per-invocation identity and configuration, such as `appContext`, `aaid`, `metrics`, `tracing` and `proxy`.

```js
// node_modules/@forge/api/out/api/runtime.js
function __getRuntime() {
  const runtime = global.__forge_runtime__;
  if (!runtime) throw new Error('Forge runtime not found.');
  return runtime;
}
```

The frontend `@forge/bridge` is also a thin client over a global the host installs. Every command goes through `globalThis.__bridge.callBridge(command, frame)`.

This page calls these host-installed globals seams. The backend has two and the frontend has one. `src/runtime/seam-registry.ts` lists every descriptor type and runtime field the installed backend packages use, and `src/bridge/protocol/commands.ts` lists every bridge command.

### Trade-offs

Running the real packages against seams has these benefits:

- Client-side validation and request shapes come from Atlassian's own code, and apps that bundle `@forge/*` themselves work.
- The packages in `node_modules` are unchanged. Apps see the same dependency tree as production, and `npm ls @forge/api` shows the real package.

It has these costs:

- forge-sim must emulate the host side of three seams, including a synthetic `__forge_runtime__`.
- A package bump that adds a fetch descriptor, a runtime field or a bridge command needs a sim-side answer. `runtime-seam.test.ts` and `bridge-protocol.test.ts` re-derive these from the installed packages and fail until the answer exists. At runtime, an unknown or unrouted fetch descriptor and an unsupported bridge command reject with an error that names them, so the gap is visible in the app as well.
- A frontend bug and a backend bug can look similar from the app's side. The diagram above shows which path each call takes.

## Backend

forge-sim bundles an app before it runs it, as Forge does. `sim.deploy()` runs esbuild over every handler file with every dependency inlined, the `@forge/*` packages included. An inlined package reaches the simulator through `global.__forge_fetch__` and `global.__forge_runtime__` in the same way a package loaded from `node_modules` would. By the time a bundle loads, all three seams are installed. Apart from Node built-ins and the optional packages Forge's bundler also leaves external, nothing in the bundle is resolved at runtime. Headless UI renders are bundled too, as [How a headless render loads the UI](#how-a-headless-render-loads-the-ui) describes. The measurements this design rests on are in [Bundled `@forge/*` packages](./bundled-forge-packages.md).

### The real packages on the seams

Every `@forge/*` package forge-sim answers is listed in `PASSTHROUGH_OK` in `src/shims/shim-registry.ts`, and each one runs as Atlassian ships it. On the backend these are `@forge/api`, `@forge/kvs`, `@forge/sql`, `@forge/llm`, `@forge/object-store`, `@forge/events` and the backend `@forge/realtime`. Each routes its I/O through `global.__forge_fetch__({ type, ... })`, and `src/runtime/seam-fetch.ts` answers it from the simulator's subsystems, such as its MySQL database and entity store. `@forge/resolver` makes no I/O, and [How resolvers are dispatched](#how-resolvers-are-dispatched) covers it.

A package in `PASSTHROUGH_OK` that sets `__esModule` and `exports.default` gets the documented default-import style from the bundler, through `forceBundlerInterop` and the pinned-import facade in `src/bundler.ts`.

Because the real `@forge/api` runs, `route`, `routeFromAbsolute` and `assumeTrustedRoute` are Atlassian's own, and `route-parity.test.ts` pins their behaviour against the installed package. Backend product requests such as `requestJira` accept only a `Route`, and a plain string throws as it does in Forge. The frontend `requestJira` in `@forge/bridge` is a different API that takes a plain path string, so the bridge host must keep accepting a string.

### How a deploy bundles the app

A deploy runs one esbuild build, with one output per handler file and every dependency inlined, as `forge deploy` does. The code is in `src/deployer.ts` and `src/bundler.ts`. The outputs are written to a fresh `<appDir>/.forge-sim/bundles/deploy-<timestamp>-<random>/<dir>/<file>.cjs`. This matches `@forge/bundler`, which makes one webpack entry per distinct handler module with no `splitChunks` and emits `[name].cjs` for each. The Forge runtime loads one of those files per invocation with `require(<file>.cjs)[exportName]`.

Module state is therefore per handler file. Two functions in one file share it and two files each have their own, so `@forge/sql`'s migrationRunner is one instance per file. A throw while evaluating one file fails only that file's functions.

The sim loads each `.cjs` output with `require()`. Every deploy first evicts the previous deploy's outputs from `require.cache`, which are the modules under `<app>/.forge-sim/bundles/`, and the fresh directory gives each output a path that Node's module cache and vite-node's path cache have never seen. A redeploy therefore evaluates the new code, transitive imports included, and releases the previous deploy's module graph. The eviction leaves the app's `node_modules` alone. A test file in the project may have loaded React from there, and a second copy of React breaks hooks. A query string on the entry URL, such as `?t=Date.now()`, would bust Node's import cache for the entry file only. Its transitive imports resolve to plain URLs and would stay cached across redeploys, so an agent that edits `validation.js` and redeploys would still see the old error message.

The build runs before the simulator is touched. A build error, such as a syntax error or a top-level `await` in CommonJS output, is reported in `errors[]` for each function and names the failing file. `forge deploy` uploads nothing in that case, so a deploy that asked for `reset: true` keeps the previous version running. At the start of each deploy, `deploy-*` and `render-*` directories older than five minutes are swept. Newer ones are left alone so that concurrent deploys of the same app cannot delete each other's bundles.

Backend bundles ship a linked sourcemap, a `.cjs.map` beside each output, so stack traces point at user source. A linked map avoids the memory Node keeps for an inline map after the module is evicted.

### Bundler behaviours that match Forge's

Three more bundler behaviours match Forge's bundler:

- Default imports of CommonJS packages follow the bundler convention. For an ESM file inside a `"type": "module"` package, esbuild applies Node's default-import semantics and has no option to change that. Under those semantics, `import kvs from '@forge/kvs'` gets the whole `module.exports`, so `kvs.get` is undefined. Forge's bundler applies the `__esModule`-aware convention to every app. To match it, `forceBundlerInterop()` drops the `isNodeMode` flag from esbuild's `__toESM` calls in the output. forge-sim's own `package.json` is `"type": "module"`, so without this every in-repo fixture that lacks a `package.json` of its own would get Node's semantics.
- Backend bundles are CommonJS, the format Forge ships: `.cjs` files loaded with `require()`. Inlined CommonJS packages that call `require('fs')` get the real `require`, and `__dirname` and `__filename` point at the bundle, as in Forge's output.
- Only Forge's ignore set stays external. `@forge/bundler` ignores `encoding`, `bufferutil`, `utf-8-validate` and `dtrace-provider`, the optional dependencies that node-fetch, ws and bunyan `require` inside try/catch, so those fail at call time as on Forge. Every other bare specifier must resolve from the app's own `node_modules` chain or the build fails, as `forge deploy` fails with "Module not found". Native `.node` addons are external too, because they do not run in Forge either.

### Dependencies resolve from the app only

An app that imports `@forge/kvs` or `zod` without installing it gets a deploy error naming the package and `npm install`, the same outcome `forge deploy` produces. forge-sim's own `node_modules` are never a fallback. `@forge/resolver` follows the same rule. The bundle-time tag is applied to the app's own copy, so the app must ship the package. Apps nested inside a repository resolve through the parent's `node_modules`, as webpack would for a real deploy from the same place. A scratch app in a temp directory needs an install, and the test helper `linkNodeModules` links the repo's.

Under manual packaging the rule is tighter, because Forge uploads only `app.package.path`. A CommonJS `require` from inside that directory must resolve inside it, through its own `node_modules` or a link there, and one that resolves outside fails with "Cannot find module".

### The bundle cache

The bundle cache keys a build by its entry set and platform. The build stays fresh while every input file esbuild recorded in its metafile has the same mtime and size. An unchanged redeploy copies the cached output into the new directory without rebuilding, and editing any transitive file is a miss. The key also includes a fingerprint of the bundler module itself, so a change to the bundler invalidates every entry on disk. Entries live under `.forge-sim/bundles/cache/<key>/`. Each is written to a temp directory that is then renamed, because vitest workers share fixture directories. `DeployResult.bundle.cached` reports whether the cache was used.

### Changes to real packages at bundle time

Two sim-side changes to real packages happen at bundle time, both named in `src/bundler.ts`:

- `@forge/resolver/out/index.js` gets a few appended lines that tag each dispatch closure with its keys. The resolver list, per-module ownership and the "No resolver defined for X" hint depend on that tag. [How resolvers are dispatched](#how-resolvers-are-dispatched) has the details.
- `@forge/api/out/api/i18n.js` gets one appended line that registers its module-level cache reset in a global set, so `sim.i18n.setTranslations()` still reaches the TranslationsGetter of a copy inlined into an app bundle.

### How resolvers are dispatched

`@forge/resolver` is the one backend package with no seam. `define()` stores a callback in a private map, `getDefinitions()` returns a closure over it, and the platform calls that closure with the requested key. The sim runs the real class and calls the closure the same way, through `sim.resolver.registerDispatch`, so the call chain is:

```
app code   → export const handler = new Resolver().define('getText', fn).getDefinitions()
deployer   → sim.resolver.registerDispatch('fn-key', handler, keys)
bridge     → invoke('getText') from module M → M's resolver.function → that closure
simulator  → closure({ call: { functionKey: 'getText', payload }, context }, runtimePayload)
```

The sim passes a realistic `backendRuntimePayload` as the second argument. The real package overwrites `context.accountId`, `installContext`, `license` and `installation` from it, so passing `{}` would blank the fields the app reads.

The real class cannot list its keys, and the sim needs them for its listings and for per-module ownership. The listings are `forge_sim_info`, the Tools UI and the "Available:" hint. So the bundler appends a few lines to the package inside every bundle it builds, as `forge-sim-resolver-definitions` in `src/bundler.ts`. `define()` records each key on its instance after the real method has accepted it. `getDefinitions()` tags the closure it returns with that set, in a global WeakMap that the deployer reads through `bundledResolverDefinitions`. With the tag, listing works and a module-less invoke can be routed to the function that defines its key. The package's own rules still apply. A duplicate key or a non-function callback throws at deploy, `define()` chains, and object results are JSON-sanitised.

When two functions define the same key, the invoking module decides which one runs. A module-less `sim.invoke()` of such a key is an error that names both functions, since Forge has no module-less invoke. A bridge invoke always names its module. The browser host takes it from the page URL, and the headless host from the module being rendered. A frontend `invoke()` of a key that the module's own function does not define is therefore refused on both hosts. Headless, the promise stays pending and the UI stays on its loading state, as an app without error handling would in a browser. `waitForContent`'s timeout then names the module's function and the function that defines the key. In a dev page, the promise rejects with the same routing error.

A bundle forge-sim did not build has no tag. That is the manual-packaging case, where the app's own bundler inlined the package. The deployer recognises the dispatch shape by inspecting the function's source with `detectResolverDispatch()`, so app handlers do not run at deploy time. For any key no tag owns, `invoke()` asks such closures in manifest order and treats the real package's "Resolver has no definition for 'x'" as "not mine". Routing works for these closures, but listing does not.

### Manual packaging: no bundling at all

Apps that declare [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) (`app.package.bundler: manual@2026`) ship prebuilt output, and Forge uploads it unmodified. The simulator does the same. Handlers resolve only inside `app.package.path`, because Forge never uploads a file outside it. The esbuild step is skipped. Bundling would change what such output can rely on, such as `__dirname`, data files read relative to the module, and `.wasm` imports. Node's native wasm-ESM integration handles those imports when no bundler is in the way.

Four consequences the deployer handles:

- Cache busting works without a bundle. The entry import gets a per-deploy query string, and the `require.cache` eviction that runs on every deploy also clears the CommonJS files under `app.package.path`. The eviction matches realpaths, because `require.cache` keys are realpaths and macOS temp directories are symlinks. Native-ESM files imported by the entry have no cache to evict. A changed helper is evaluated again only when its file name changes, which content-hashing bundlers do on every rebuild that changes it.
- CommonJS `require` calls are contained. Manual output is typically TypeScript-compiled CommonJS, and its `require` calls bypass the ESM loader hooks. `require('@forge/api')` from a manual-packaged handler loads the real package from the app's own packaged `node_modules`, and that package reaches the sim through the seams. A `Module._resolveFilename` patch in `src/loader/cjs-interception.ts` makes a `require` from inside `app.package.path` resolve inside it, and fails with "Cannot find module" otherwise.
- Handler extensions follow the packaging standard. A handler may be `.js` or `.cjs`, or `.ts` with a parity warning, since Node 22.18 and later strips types. `.tsx` and `.jsx` are refused because Node cannot load JSX, and `.mjs` is refused because Forge lint rejects it. Handlers must be CommonJS. An ESM `.js` under `"type": "module"` loads but draws a deploy warning.
- A `@forge/resolver` that the app's own bundler inlined carries no definition tag. [How resolvers are dispatched](#how-resolvers-are-dispatched) covers how the deployer handles it.

### Loader hooks for code forge-sim does not bundle

Node's loader hooks apply only to what forge-sim does not bundle: manual-packaged handlers and UI resources, which are imported as-is, and a test script run under plain Node. The hooks live in `src/loader/hooks.ts` and are registered by `sim.deploy()` through `module.register()`, or by `node --import ./dist/loader/register.js`. They do two things:

- They warn once about an `@forge/*` import the sim does not simulate, and hand every `@forge/*` import to Node unchanged.
- They transpile a stray `.tsx` or `.jsx` file and infer extensions on relative imports.

## Frontend

On the frontend, the real `@forge/bridge`, `@forge/react` and the three product bridges run unchanged and reach their host through `window.__bridge.callBridge`. forge-sim provides that object with one protocol and two hosts.

### The bridge: one protocol, two hosts

Real Forge gives an app iframe one seam, `window.__bridge.callBridge(command, frame)`. The real `@forge/bridge` captures it at module evaluation and sends 41 distinct commands through it, covering every frontend host interaction for UI Kit and Custom UI alike. The three product bridges add 13 more, and `@forge/react` adds only `reconcile` and `onError`. forge-sim answers the seam with a protocol and two hosts. Every surface runs the real `@forge/bridge` against it: a source-mode app, a prebuilt bundle, a Custom UI page, a page proxied with `--proxy` and a headless render.

- `src/bridge/protocol/` has no dependencies. It holds the registry of every command, the frame normalizers, the `BridgeHost` interface and `createBridgeDispatcher(host)`. `src/__tests__/bridge-protocol.test.ts` re-derives the registry from the installed `@forge/bridge` and `@forge/react`, so a package bump that adds a command fails CI. The dispatcher normalizes each wire frame and calls one typed host method, so a host never sees a frame. Unknown and unsupported commands reject. A command that resolved `undefined` would surface as a failure somewhere unrelated in the app. `tsconfig.bridge-protocol.json` compiles the subtree with no DOM and no Node types, so an environment dependency is a build error.
- `src/bridge/hosts/headless.ts` answers against the simulator in process, for the test library, the MCP server and the CLI daemon. The seam it serves is installed as soon as forge-sim is loaded, at module scope in `src/ui/bridge.ts`. When a `ForgeSimulator` is constructed, `setSimulator()` installs the two backend seams and calls `installBridgeSeam()`, which attaches the simulator to the bridge seam. Until a simulator is attached, every command rejects with "No simulator connected". The real `@forge/bridge` captures `globalThis.__bridge` at module evaluation and throws if it is absent, so the seam has to exist before any app module loads, as in Forge. `src/__tests__/bridge-seam.test.ts` pins this with the real package under plain `node`. Backend calls go straight to `sim.*`. A resolver invoke names the module being rendered, as the browser host names the module in its page URL, so both hosts send it only to that module's own resolver function. Surface calls have no window to draw in, so they resolve without effect and are recorded in `getBridgeCalls()`. `Modal.open()` rejects, because there is no window to draw the modal in. The real package replaces the host's message with its own "Unable to open modal.", and that is the error the app sees. A flow that opens a modal can be exercised under `forge-sim dev`, where the browser host draws it. Render-lifecycle state, meaning ForgeDoc capture, waiters and the forge context, stays in `src/ui/bridge.ts` and is passed in as dependencies.
- `src/bridge/hosts/product-surfaces.ts` answers the thirteen product-bridge commands from `@forge/jira-bridge`, `@forge/confluence-bridge` and `@forge/dashboards-bridge`, and both hosts share it. These commands drive host-product chrome: a Jira issue modal, the issue form that UI modifications rewrite, the Confluence editor and the dashboard widget save cycle. forge-sim draws no product around the app, in a dev page or headless, so the answer is the same in every environment. Each command logs that the app asked and returns the smallest answer the real package accepts. These packages validate what comes back and throw a `BridgeAPIError` otherwise, so an `undefined` answer would break the app. `uiModificationsApi.onInit()` is the one surface that is not inert. The real package runs the app's callbacks as soon as the internal API resolves, so they run against an empty form and the changes they submit are dropped.
- `src/bridge/hosts/browser/` answers inside a dev page. It talks to the dev server over WebSocket RPC and handles flags, modals, history, navigation and the cross-frame event relay in the DOM. `tsconfig.bridge-browser.json` type-checks it with DOM types allowed. `npm run build` bundles it with esbuild into `dist/bridge.js`, an unminified IIFE with no imports, so the source comments ship with it. The bundle is served at `/__forge/bridge.js`. Every page `forge-sim dev` produces loads it as a classic `<script src>` in `<head>`, without `async` or `defer`, so the parser runs it before any app code. `getCallBridge()` depends on that order. A one-line config script runs before it, carrying the WebSocket port, an optional default module key and the history mode. The default module key is for proxied pages, which have no `/module/<key>/` in their URL. UI Kit pages use an in-memory `view.createHistory()` because the module key lives in the URL path and the bridge reads it back on every call. Custom UI keeps browser history. To subscribe to a realtime channel, the host asks the dev server for the channel key with the `realtimeSubscribe` RPC, and the server computes it with `realtime.resolveSubscriptionKey`. The bundle therefore carries none of the key algorithm, and dev and headless derive keys the same way. The bundle also exposes `window.__forgeSimBridge`, the reconcile stream and raw RPC, for forge-sim's own chrome. App code does not use it.

`renderer/src/bridge/forge-bridge-shim.ts` is forge-sim's own chrome code, separate from `@forge/bridge` despite its name. It holds the hooks that the shell, module page and component map use: `onReconcile`, `rpc`, `setActiveSubmitTree`, and a `view` and `requestJira` that send the real package's frames. Under jsdom it installs a minimal stand-in so renderer unit tests run without the bundle.

These frame details were read from the installed package, and the file references are in `src/bridge/protocol/dispatcher.ts`:

- `invokeRemote()` and `invokeService()` ride the same `invoke` command as resolver calls. Only `invokeType` tells them apart: `'ui-remote-fetch'` or `'ui-container-fetch'`.
- `requestRemote()` is its own `fetchRemote` command, with the path inside `fetchRequestInit`.
- Request headers cross as `[name, value]` pairs.
- `view.submit()` and `close()` send the bare payload.
- `getUrl` requires a `NavigationLocation` with a `target` and runs `new URL()` on what the host returns, so hosts return absolute strings.
- `showFlag` requires an `id`.
- `Modal.open()` passes the real class's defaults.

Version skew is detected in the reconcile payload, which carries a protocol major, `forgeReactMajorVersion`. forge-sim checks it against `VERIFIED_FORGE_REACT_DOC_MAJOR`. The protocol major differs from the npm major: `@forge/react` 12.x emits 11.

### How a headless render loads the UI

On every render, `sim.ui.render()` bundles a source UI Kit entry into a fresh directory, using `src/bundler.ts` with esbuild's `browser` platform. A second render of the same module therefore re-evaluates it, and its top-level `ForgeReconciler.render()` runs again. The file is removed as soon as the import resolves, since the module is then in memory with an inline sourcemap. `forge-react-package.test.ts` pins the second-render case with a tmpdir fixture, the kind vite-node externalizes.

The backend inlines everything, but the frontend bundle pins the shared runtime. The pinned packages are `react*`, `@forge/react*`, `@forge/bridge*` and the product bridges. Inlining them would re-evaluate React and the reconciler on every render, which takes about 750 ms. Pinned packages are resolved at build time to absolute paths. Each is resolved from the file that imports it, except React, which is resolved from wherever `@forge/react` resolves so that there is one React. A frontend that does not ship them fails the build, as on `forge deploy`. The bundle imports each pinned package through a generated interop facade, and nothing is resolved at runtime.

Prebuilt (manual-packaged) bundles also get a fresh path for each render. Each render copies the resource's `.js` graph into a fresh `render-*` directory, with its own `{"type": "module"}` package.json, and imports the copy. A second render therefore re-evaluates the bundle under plain Node and under vite-node. A `?t=` query string would not work here, because vite-node strips it for externalized files and serves the cached module.

### Prebuilt UI bundles

A manual-packaged UI Kit resource is built output with the app's own `@forge/react` and `@forge/bridge` inlined, so no bare `@forge/*` import executes. The bundled `@forge/bridge` reaches its host through the seam real Forge uses, `window.__bridge`, and reads it when its modules evaluate. Both bridge hosts provide that seam: the headless host for headless renders and the browser host in the dev server's pages. Reconcile capture, `invoke` routing and function props go through the same pipeline as source-mode UI Kit. Only the imported files differ. Every `<script type="module">` in the resource's entry HTML is imported in document order, whether its attributes are quoted or not. Parcel's optimizer emits them unquoted. Multi-entry builds list shared bundles before the entry bundle, and a browser executes them all.

### Browser gaps in a headless render

Headless renders cover four gaps between Node and a browser:

- Prebuilt bundles are forced to load as ESM. Browsers load `<script type="module">` as ESM, while Node infers a `.js` file's format from the app's `package.json`. The per-render copy described above has its own `{"type": "module"}` package.json, so a `"type": "commonjs"` backend package cannot misparse its own frontend dist. Source entries are bundled to `.mjs`, which Node loads as ESM whatever the app's `package.json` says.
- A minimal `document` stub is installed when no real `document` exists. Vite's default build injects a modulepreload polyfill whose first statement touches `document`. The stub answers `relList.supports('modulepreload')` with `true`, so the polyfill exits on its own fast path. Every browser Forge supports has native modulepreload, so this is the answer a browser would give. While each bundle is being imported, `document.currentScript` points at that script's file URL, and it is null at rest, as in a browser. The webpack and Rspack `publicPath: 'auto'` runtime reads it at module evaluation and otherwise fails with an opaque "Automatic publicPath is not supported in this browser". Any other access to a browser global at module evaluation is turned into an error that names the global.
- `new Request('')` gets a page base. The real `@forge/bridge` passes every `requestJira`, `requestConfluence`, `requestBitbucket` and `requestRemote` init through `new Request('', init)` to derive headers and body text, in `parseRequest` in `out/fetch/fetch.js`. A browser resolves the empty URL against the document. undici has no base and throws `Invalid URL` inside the package before any bridge command fires. That also breaks `useIssueProperty`, which is built on `requestJira`, and `useContentProperty` and `useSpaceProperty`, which are built on `requestConfluence`. `installBridge()` wraps the global `Request` so that relative and empty URLs resolve against the real document's base when one exists, and against a synthetic headless origin otherwise. Absolute URLs pass through unchanged.
- Page-relative `__LOCALES__` fetches are answered. Headless has no page, so the global `fetch` is wrapped to answer exactly `./__LOCALES__/i18n-info.json` and `./__LOCALES__/<locale>.json` from `sim.i18n`, the bundle the deploy built from the manifest. Every other request, absolute URLs included, goes to the real `fetch`. The pinned `@forge/bridge` is one module for the whole process, so its memoized translations are reset before every render, as a browser page starts with an empty cache.

### Translations (`__LOCALES__`)

The real package's i18n uses no bridge command. It fetches `./__LOCALES__/i18n-info.json` and `./__LOCALES__/<locale>.json` relative to the page. These are static files that Forge's build places beside the entry HTML. The dev server answers `<page>/__LOCALES__/<file>` from `sim.i18n` on both the Vite and `--proxy` paths, and headless patches `fetch` to do the same, as described above. The info file has the shape the CLI writes, `{ translations, config }`. A missing locale, or an app without `translations:`, gets a 404 so that the package raises its own error. `__LOCALES__` is build output. Every deploy builds it from the manifest's `translations:` section in `src/i18n-bundle.ts`, matching the CLI's `I18nResourceBundlingService` step, and a hand-written folder is ignored with a warning.

## Dev server

`forge-sim dev` loads the bridge bundle ahead of app code on every page it serves, in one of three ways:

- In UI Kit mode, the app's source is served through Vite with the bridge bundle loaded ahead of it. `@forge/react` runs in the browser, its reconcile goes to the browser host, and the renderer turns ForgeDoc into Atlaskit components.
- In Custom UI mode, the resource directory, or the entry HTML of a prebuilt resource, is served with the same bundle injected into `<head>`.
- With `--proxy`, forge-sim sits in front of any external dev server and injects the same bundle into HTML responses. It answers its own routes before proxying: `/__forge/*` (the bridge bundle and the JWKS), `/__tools/*`, page-relative `__LOCALES__` files and the Object Store's signed-URL endpoints under `/__object-store`. When the manifest declares web triggers, it also answers `/__trigger` and the managed-URL paths `/x1` and `/public`. Everything else, including the upstream dev server's HMR WebSocket, passes through to the upstream server.

### How dev picks UI Kit or Custom UI

`forge-sim dev` picks the rendering mode for each module from its manifest resource. The rules live in `detectModuleType()` in `src/dev-command.ts`:

1. A module with no `resource` key is server-only, and no UI is rendered.
2. A resource that declares `bundler: manual@2026` is prebuilt output, which cannot be sniffed, so the manifest decides. `render: native` on the module means UI Kit, and the entry HTML's module scripts are resolved and fed through the normal UI Kit pipeline. Anything else is Custom UI serving the entry HTML. A multi-entry resource picks its entry through the module's `resource: <key>/<entry>` reference. When a rebuild renames hashed bundles, `refreshPrebuiltModules` resolves them again on the fly.
3. A resource path that is a directory containing `index.html` is Custom UI, served by Vite or proxied to an external dev server with `--proxy`.
4. Any other resource path is read as a source file, either as written or with `.tsx`, `.ts`, `.jsx` or `.js` appended, in that order. If the source imports `@forge/react` or references `ForgeReconciler`, the module is UI Kit. Otherwise it is Custom UI. A directory without `index.html` also comes out as Custom UI, because the path as written exists and cannot be read as a file. Entry maps without manual packaging resolve the per-module source file first, then sniff it the same way.

Because the detector classifies each module on its own, UI Kit and Custom UI modules can share a project, and the dev server wires the right surface for each. The rules as a user sees them are in [UI Kit or Custom UI](../local-development/README.md#ui-kit-or-custom-ui).

## Where this lives in the code

| Concern | File(s) |
|---|---|
| Backend seams and bundle-time touches | `src/runtime/seam-fetch.ts`, `src/runtime/forge-runtime.ts`, `src/bundler.ts` (plugins) |
| Loader hooks and `require` containment for what is not bundled | `src/loader/hooks.ts`, `src/loader/register.ts`, `src/loader/cjs-interception.ts` |
| Simulator binding and seam installation | `src/shims/globals.ts` |
| Bridge protocol | `src/bridge/protocol/` |
| Bridge hosts | `src/bridge/hosts/headless.ts`, `src/bridge/hosts/browser/`, `src/bridge/hosts/product-surfaces.ts` |
| Headless render lifecycle | `src/ui/bridge.ts` |
| Dev server and bridge WebSocket RPC | `src/dev-command.ts`, `src/dev-server.ts` |
| Frontend bridge (proxy mode) | `src/proxy-server.ts` |
| UI Kit reconciler capture | `src/ui/simulator-ui.ts`, `src/ui/doc-utils.ts` |
| Renderer (browser-side) | `renderer/` package |
| Simulator orchestrator | `src/simulator.ts` |
| MCP server stale-code check | `src/staleness.ts`, called from `src/mcp-server.ts`. It compares the mtime `dist/mcp-server.js` had at startup with the file on disk and ignores a difference of up to 2 seconds, `STALENESS_GRACE_MS`. |

## Further reading

- `CLAUDE.md` gives a quick orientation for agents working in the repo.
- [Programmatic API](./api.md) describes the `sim.*` methods.
- [UI Kit renderer](./renderer.md) covers how ForgeDoc becomes Atlaskit components.
- [Forge Remotes](../local-development/remotes.md) covers FIT JWT signing and JWKS for Forge Remotes.
- [The MCP server serves stale code after a forge-sim rebuild](../ai/mcp.md#the-mcp-server-serves-stale-code-after-a-forge-sim-rebuild) explains how the MCP server restarts itself when you rebuild `dist/` from a checkout.
