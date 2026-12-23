# Bundled `@forge/*` packages

This page records how Atlassian's `@forge/*` packages talk to the Forge runtime, as measured from the installed packages. It is the reference for the globals forge-sim installs in the runtime's place.

Apps run the real `@forge/*` packages. They reach the simulator through three globals that forge-sim installs, which this page calls seams: `__forge_fetch__`, `__forge_runtime__` and `globalThis.__bridge`. They are described in [Runtime seams that survive bundling](#runtime-seams-that-survive-bundling). `@forge/resolver` makes no I/O and needs no seam, as [its section](#forgeresolver-is-the-one-package-with-no-seam) explains. forge-sim bundles every app it deploys or renders under default packaging, in `src/bundler.ts`, so those apps always run as shape 2 of [Two packaging shapes](#two-packaging-shapes). A manual-packaged app (`app.package.bundler: manual@2026`) is imported as-is, so the sim runs whichever shape the app ships. That is shape 2 if the app inlined `@forge/*`, or shape 1 if it kept bare specifiers, which Node resolves from the app's own `node_modules`. `bundled-app-e2e.test.ts` runs a manual-packaged app whose backend and UI have `@forge/*` inlined, end to end.

The current design is in [Architecture](./architecture.md). What a manual-packaged app needs is in [Manual packaging](../local-development/manual-packaging.md).

The sections up to [Reproducing these findings](#reproducing-these-findings) describe the packages at the versions pinned in `src/forge-package-versions.ts`. Re-verify them after a dependency bump. The last section, [The superseded shim approach](#the-superseded-shim-approach), records how forge-sim worked before these seams and what was measured then.

## Two packaging shapes

Manual packaging (`app.package.bundler: manual@2026`) uploads the app's
output unmodified. Forge does not run `npm install` on it, so
dependencies must ship inside the package. That admits two shapes:

| | Shape 1: compiled, not bundled | Shape 2: bundled |
|---|---|---|
| Produced by | `tsc` and similar | esbuild, webpack, rollup or Parcel over the backend |
| `@forge/*` imports in output | present as bare specifiers | inlined, with no specifier left |
| `node_modules` | shipped in the package | not needed for `@forge/*` |

Forge accepts both.

The split applies only to the backend. A UI resource is always built output,
because a browser cannot run raw JSX. So a manual-packaged UI Kit resource
always has `@forge/react` and `@forge/bridge` inlined.

## Runtime seams that survive bundling

The real packages read three globals, independent of module resolution:

- `global.__forge_fetch__(descriptor, path, init)`, defined in
  `src/runtime/seam-fetch.ts` and installed by `setSimulator` in
  `src/shims/globals.ts`.
- `global.__forge_runtime__`, defined in `src/runtime/forge-runtime.ts`.
  `@forge/api`, `@forge/realtime`, `@forge/kvs` and `@forge/llm` read it,
  some fields at import time (see `src/runtime/seam-registry.ts`).
- `globalThis.__bridge.callBridge(cmd, data)`. The headless host installs it
  in `src/ui/bridge.ts` and mirrors it on `window.__bridge`. The browser host
  installs it in `src/bridge/hosts/browser/entry.ts`.

| Package | Seam reached when bundled | Routed by forge-sim |
|---|---|---|
| `@forge/api` | `__forge_fetch__` | Yes. Product REST, `requestGraph` and `requestAtlassian`, web trigger GraphQL, the third-party `withProvider()` fetch (`tpp`) and `invokeRemote`. `invokeService` throws not-implemented, because container services are a developer preview |
| `@forge/kvs` | `__forge_fetch__` (`type: 'kvs'`) | Yes |
| `@forge/sql` | `__forge_fetch__` (`type: 'sql'`) | Yes |
| `@forge/events` | `__forge_fetch__` (`type: 'fpp'`, `/webhook/queue/*` and `/forge/events/v1/app-events`) | Yes, in `src/runtime/seam-fetch.ts` |
| `@forge/object-store` | `__forge_fetch__` (`type: 'os'`) | Yes, in `src/runtime/seam-fetch.ts` |
| `@forge/llm` | `__forge_fetch__` (`type: 'llm'`) | Yes, in `src/runtime/seam-fetch.ts` |
| `@forge/realtime` | `__forge_fetch__` (`type: 'realtime'`) | Yes, in `src/runtime/seam-fetch.ts` |
| `@forge/react`, `@forge/bridge`, `@forge/*-bridge` | `globalThis.__bridge` (see the `@forge/bridge` notes below) | Yes |
| `@forge/resolver` | None. It makes no I/O | Not applicable. The sim calls the exported closure as the platform does, and a bundle-time tag in `src/bundler.ts` adds listing |

`src/runtime/seam-fetch.ts` handles every descriptor type in the table. Its
registry is `src/runtime/seam-registry.ts`, and
`src/__tests__/seam-fetch.test.ts` runs the real packages against it.

Two `@forge/bridge` paths bypass `globalThis.__bridge`. They work
headless only because `src/ui/bridge.ts` patches the browser globals they
use. Both were measured in October 2026 against the `@forge/bridge` version
pinned in `src/forge-package-versions.ts`.

- `i18n.createTranslationFunction` and `getTranslations` load
  `./__LOCALES__/i18n-info.json` and `./__LOCALES__/<locale>.json` with a
  page-relative global `fetch()` (`out/i18n/index.js`), and send no bridge
  command. Unpatched, undici rejects the relative URL headless, the real
  `I18nProvider` effect rejects, and `t()` silently returns keys. The files
  are build output. `forge deploy` generates `__LOCALES__` from the
  manifest's `translations:` section (`@forge/cli-shared`'s
  `I18nResourceBundlingService`), and so does the sim (`src/i18n-bundle.ts`).
- `parseRequest` (`out/fetch/fetch.js`) runs the init of every `requestJira`,
  `requestConfluence`, `requestBitbucket` and `requestRemote` call through
  `new Request('', init)`. Unpatched, Node throws `Invalid URL` there, before
  `fetchProduct` or `fetchRemote` is sent. The property hooks are built on
  `requestJira` and `requestConfluence` and fail the same way.

Three more `@forge/bridge` frame details were measured.
`invokeRemote` and `invokeService` are sent on the `invoke` command, with
`invokeType: 'ui-remote-fetch'` or `'ui-container-fetch'`
(`out/invoke-endpoint/invoke-endpoint.js`). They have no command of their
own. `requestRemote` is `fetchRemote` with the path inside
`fetchRequestInit`. Request headers cross the bridge as
`[...headers.entries()]` pairs.

### Descriptor shapes observed

These were captured by wrapping `__forge_fetch__` and calling each real package:

```
@forge/events  {"type":"fpp","provider":"app","remote":"stargate"}
               /webhook/queue/{publish,cancel,stats}/{contextAri}/{environmentId}/{appId}/{appVersion}
               (placeholders arrive UNEXPANDED)
@forge/object-store  {"type":"os","provider":"app","remote":"os"}   api/v1/metadata
@forge/llm           {"type":"llm"}        (model on the descriptor for POST)
@forge/realtime      {"type":"realtime"}   path "/" (GraphQL body)
```

`type: 'fpp'` is shared with `@forge/api`. Every `@forge/api` product
request sends it (`node_modules/@forge/api/out/api/fetch.js`).
`requestJira`, `requestConfluence` and `requestBitbucket` carry a `remote` of
`'jira'`, `'confluence'` or `'bitbucket'`, and `withContext` sends only a
`contextAri`, with no `remote`. `requestGraph`, `requestAtlassian`,
`requestConnectedData` and `requestTeamworkGraph` carry `remote: 'stargate'`.
`@forge/events` and `@forge/api`'s web-trigger helpers go through
`__requestAtlassianAsApp`, which sends
`{"type":"fpp","provider":"app","remote":"stargate"}`. That is the same
descriptor as `asApp().requestGraph`, `requestAtlassian` and
`requestConnectedData`, so for this traffic only the path tells them apart.

## `@forge/resolver` is the one package with no seam

`node_modules/@forge/resolver/out/index.js` is pure in-process glue.
`define()` stores a callback in a private map, and `getDefinitions()` returns
a closure over it. It never performs I/O.

The simulator runs that class as is. The app's resolver keys are private to
its own `Resolver` instance. The exported dispatch function is the only entry
point, for the platform and for the sim:

```js
async ({ call: { functionKey, payload, jobId }, context }, backendRuntimePayload) => …
```

Two behaviors of the real dispatcher matter:

- It overwrites `context.accountId` with
  `backendRuntimePayload.principal.accountId`, and `installContext`,
  `license` and `installation` with the fields of the same name. Passing
  `{}` as that second argument blanks those four fields. It also sets
  `context.jobId` from `call.jobId`.
- It throws `Resolver has no definition for '<key>'.` for a key it does not
  own. That error means "not mine". Any other error comes from the app's own
  handler.

The deployer registers every resolver function's closure
(`SimulatedResolver.registerDispatch`), and `invoke()` calls it with the
requested key, the way the platform does. A module's invoke goes only to its
own function's closure.

The real class cannot list its keys. So the bundler appends a few lines to
`@forge/resolver/out/index.js` inside every bundle it builds
(`forge-sim-resolver-definitions` in `src/bundler.ts`). `define()` records
the key per instance once the real method has accepted it, and
`getDefinitions()` tags the closure it returns with that set. The deployer
reads the tag (`bundledResolverDefinitions`) for `sim.resolver.getDefinitions()`,
"Available:" error text and per-module ownership. A module-less
`sim.invoke()` of a key two functions define is an error naming both.

A closure forge-sim did not build carries no tag. That includes every
manual-packaged app's closure, because forge-sim imports those apps as-is.
The deployer recognises such a closure by inspecting its source
(`detectResolverDispatch` in `src/deployer.ts`), and `invoke()` asks these
closures, in manifest order, for a key no tag owns. Their keys are missing
from `sim.resolver.getDefinitions()`, and no ownership is recorded for them.
For a module-scoped invoke, `validateResolverAccess` in `src/simulator.ts`
finds no owner for such a key and lets the call through.
`SimulatedResolver.dispatch` in `src/resolver.ts` then asks the module's own
closure, and the package's own "no definition" error becomes the refusal.
Routing works for these closures, and listing does not.

## The real `@forge/api` runs on the seam alone

Loaded by explicit path against a bare `createSimulator()`, the real package:

- imports cleanly, with 37 exports
- builds routes with `route()`
- routes `asApp().requestJira(...)` through `__forge_fetch__` into
  `sim.productApi`

Only the I/O path was exercised. Egress and permission checks on `fetch`
were not. `storage` was removed upstream in 8.x, and forge-sim does not
provide it either. An older bundled `@forge/api` that calls it gets an error
telling the app to migrate to `@forge/kvs`.

Apps run the real `route`, `routeFromAbsolute` and `assumeTrustedRoute`,
so product-request surfaces enforce the Route requirement, and
`route-parity.test.ts` pins that behavior.

Real `route()` is mode-aware (`node_modules/@forge/api/out/safeUrl.js`).
Before the first `?` or `#` in the template, it rejects a parameter that
contains `/`, `\`, `?`, `#`, `..`, or an encoded `..` such as `.%2e`.
After it, it applies `encodeURIComponent`, and `URLSearchParams` pass
through as their `toString()`.

## Where the developer-experience instrumentation lives

Console capture (`withCapture`), invocation logging, the `forge_logs` MCP
tool and mock registration all hang off `sim.*`. `__forge_fetch__` routes
into `sim.kvs`, `sim.productApi` and the other `sim.*` subsystems, so a
seam-routed call keeps that instrumentation.

The bridge hosts log the product-bridge calls that do nothing in the sim.
They write the log line while answering the bridge command, in
`src/bridge/hosts/product-surfaces.ts`, so it appears whether forge-sim built
the app's UI or the app shipped a prebuilt bundle. One example is
`uiModificationsApi.onChange() — registered (no-op, host-driven)`. An unknown
bridge command rejects with `Unknown bridge command "<cmd>"`.

## Reproducing these findings

The descriptor shapes were captured by wrapping the global and invoking each
real package by explicit path:

```ts
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createSimulator } from 'forge-sim';

async function captureSeamCalls(repoRoot: string) {
  createSimulator(); // installs global.__forge_fetch__
  const g = global as unknown as Record<string, any>;
  const orig = g.__forge_fetch__;
  g.__forge_fetch__ = async (d: unknown, p: string, i?: unknown) => {
    console.log('SEAM', JSON.stringify(d), p);
    return orig(d, p, i);
  };

  // Explicit path to the installed real package.
  const real = createRequire(import.meta.url)(
    join(repoRoot, 'node_modules/@forge/events/out/index.js'),
  );
  await new real.Queue({ key: 'q' }).push([{ body: {} }]);
}
```

The contract tests load packages by explicit path in the same way, through
`src/__tests__/helpers/real-forge-packages.ts`. Under vitest a bare
`@forge/*` import resolves to the installed real package, because
`vitest.config.ts` has no `@forge` alias. The explicit path is therefore
optional, but it pins exactly which copy is measured.

## The superseded shim approach

Before the bare-seam migration, forge-sim replaced `@forge/*` packages with
shims of its own, loaded in place of the real package. The sections below
record that approach and what was measured while it existed. The current
design is in [Architecture](./architecture.md).

### Interception was keyed on the specifier

Both interception mechanisms matched the specifier string `@forge/<pkg>`:

- `src/loader/hooks.ts`, the Node ESM resolve hooks
- `src/loader/cjs-interception.ts`, a scoped `Module._resolveFilename` patch

Shape 1 kept the specifiers, so interception fired and the shims ran. Shape 2
had no specifier left, so no shim loaded. That held for every shimmed
package. What differed was whether the real inlined code still reached the
simulator by another route.

Both files remain, with narrower jobs.
[Loader hooks for code forge-sim does not bundle](./architecture.md#loader-hooks-for-code-forge-sim-does-not-bundle)
describes what `src/loader/hooks.ts` does now, and
[Manual packaging: no bundling at all](./architecture.md#manual-packaging-no-bundling-at-all)
describes the `require` containment in `src/loader/cjs-interception.ts`.

### Divergence between the real `route()` and the shim

forge-sim's `@forge/api` shim reimplemented `route()`. This table records how
it differed from the real package when it was measured:

| Input | real `@forge/api` | forge-sim shim |
|---|---|---|
| `` route`/x/${'a b'}` `` | `/x/a b`, with path segments left unencoded | `/x/a%20b` |
| `` route`/x/${'../y'}` `` | **throws** `Disallowing path manipulation attempt` | silently encodes |
| return value | `ReadonlyRoute` (assigning `.value` throws) | plain object |

### Log call sites under the shims

These call-site counts were measured before the bare-seam migration, when
the shims existed:

| Location | `log()` call sites |
|---|---|
| `src/simulator.ts` | 43 |
| backend shims (`api`, `kvs`, `events`, `object-store`, `llm`, `realtime`) | 0 |
| frontend bridge shims (`bridge`, `jira-bridge`, `confluence-bridge`, `dashboards-bridge`) | 26 |

### Cost of the shim approach

Measured before the bare-seam migration:

- `src/shims/` held about 3,200 lines of reimplemented packages.
- `src/__tests__/shim-contract-{surface,types,quirks}.test.ts` held 669
  lines that checked the shims against the real packages.

The migration removed the shims. The contract tests and the three-step
dependency-bump ritual in `CLAUDE.md` remain in use. The surface and type
tests check every package in `SHIM_NAMES`, which is empty, so they apply
only if a shim is added again. The quirk index pins behaviour of the real
packages. A bump is also checked by `runtime-seam.test.ts` and
`bridge-protocol.test.ts`, which re-derive the seam tables from the installed
packages. The ritual's last step, updating `VERIFIED_FORGE_VERSIONS` in
`src/forge-package-versions.ts`, is enforced by
`forge-package-versions.test.ts`, and that table drives the deploy-time
warning about an app whose `@forge/*` major differs from forge-sim's.

### Lessons from the frontend consolidation

The frontend went from three hand-written `callBridge` switches and an aliased `@forge/bridge` shim to one protocol and two hosts, with every surface running the real package. The work is in commits `7a57bfd`..`4e0f9c7` (October 2026), and the design is in [Architecture](./architecture.md#the-bridge-one-protocol-two-hosts). At that point the backend was where the frontend had started: `src/shims/*` behind loader-hook aliases, plus `global.__forge_fetch__`, the one bare seam the real CJS packages already used. These lessons were written as guidance for the backend work, before it started. That work is done, but the compiler gate that lesson 7 proposes for a backend protocol module was not added.

1. Find the seam the real package already uses, then implement that completely. We did not design `globalThis.__bridge`. It is what `@forge/bridge` calls. Once it was implemented fully, the alias could go, and the real package ran unchanged. The backend equivalent is whatever each real `@forge/*` package calls out to at runtime: `__forge_fetch__`, the Atlassian-internal HTTP endpoints, and env vars like `FORGE_*`. Measure it from `node_modules/@forge/<pkg>/out/*.js` and write it down with file references, as this page does for the descriptor shapes. Where a package has no seam, name that explicitly and design around it early. For example, `@forge/resolver` holds its map in a closure, and `@forge/bridge` i18n fetches files.
2. Derive the contract from the installed package, in a test. `bridge-protocol.test.ts` greps `node_modules/@forge/bridge/out` for every `callBridge('x')` and fails if the registry is missing or over-complete. That turned "did a bump add a command?" from a memory exercise into CI. For the backend, the analogue is enumerating every `__forge_fetch__({ type })` descriptor and every outbound URL and env read per package, and pinning the table to `VERIFIED_FORGE_VERSIONS`.
3. Use one dispatcher, put the hosts behind a typed interface, and keep transport out of the protocol. `BridgeHost` has two kinds of methods. Backend calls vary by transport, and surface calls vary by environment. That split let headless and browser share a dispatcher while answering differently. The backend split the same way, across two globals. Storage, HTTP and queue calls go through `__forge_fetch__` and always reach `sim.*`. Identity and configuration, such as the invoking user and the time left in the invocation, come from `__forge_runtime__`.
4. Never resolve `undefined` for something you don't handle. Every late-found bridge bug (`invokeType`, header pairs, `fetchRemote`, modals in Custom UI) had the same symptom. A missing case returned `undefined`, and the app failed somewhere unrelated. The dispatcher rejects unknown and unsupported commands, and that rule alone would have surfaced each bug on first use. The backend seam follows the same rule. `src/runtime/seam-fetch.ts` rejects every descriptor type it does not know, and the one known type it does not route (`fcc`, from `invokeService`) throws not-implemented.
5. Tests that drove the shim's exports proved nothing about the real path. Source-mode tests were green for months because they tested our stand-in against itself. The tests that caught real bugs ran the real package against the host. They were prebuilt bundles in Chromium, and jsdom suites that install the real host and send the real package's frames. For the backend, test handlers that `require` the real `@forge/kvs` or `@forge/sql`, which was already the pattern via `__forge_fetch__`.
6. Don't reimplement details from memory. The modal flag (`modal=1` vs `_modal=true`) and `?context=` decoding (URI-encoded vs base64) were both wrong in a first draft written without reading the code being replaced. Porting the modal properly forced the read and found both. Diff the old implementation line by line before deleting it.
7. Isolate environments with the compiler, since a comment enforces nothing. `tsconfig.bridge-protocol.json` (`lib: ES2022`, `types: []`) makes a stray `window` or `process` a build error. A backend protocol module should get the same gate, so that Node, the dev server and any future non-Node host can share it without it accreting dependencies.
8. Build boundaries decide packaging. A workspace package for the protocol was considered and rejected. The renderer is shipped as source and materialized with `npm ci` into `~/.forge-sim/renderer/<version>/`, where a `file:` dependency dangles. Check how each consumer is published before choosing `file:`, workspaces or bundling. For the backend the consumers are `dist/` (tsc) and whatever the loader hooks inject, so a plain `src/` directory with its own tsconfig gate is probably again the right answer.
9. Replace injected strings with built artifacts. The 538-line inline bridge script existed because it had to run before app code and could not import. A classic `<script src>` without `async` or `defer` has the same ordering guarantee and can be ordinary TypeScript with tests. The backend analogue is anything stringified into a generated entry or `--import` preamble, which is a candidate for a built module.
10. Expect the real package to be stricter than the shim, and let fixtures fail. The shims accepted `showFlag` without an `id`, `getUrl` with a plain string and `requestJira` with a plain string, and the real packages reject all three. Each surfaced as a fixture "regression" that was really the fixture being wrong. Budget for a pass over `src/__tests__/fixtures/*` and `e2e/fixtures/*` when the backend shims come out.
11. Fix the harness before chasing flakes. Two full days of "random" `ERR_CONNECTION_REFUSED` were another worktree's dev server on a hardcoded port. Nobody saw it, because the harness killed nothing and reported nothing. Free ports, awaited shutdown, and printing the child's last output on unexpected exit turned every later failure into a real signal. The core suite's port use (`bridge-invoke-routing`, dev-server tests) should get the same treatment before the backend work adds more servers.
12. Phase it, verify every slice end to end, and commit each slice. The protocol and headless host came first, pinned by the existing suite. The new host came next, behind Custom UI, a feature that already had e2e coverage. Then came UI Kit, the surface with the most hidden state, and the alias went last. Each slice ran core, renderer, e2e and a clean build before commit, and each commit message records what was verified and what was not. The one thing left unexplained, why a plain-string `requestJira` fixture ever passed, is recorded in the commit that touched it (`29e94df`).
