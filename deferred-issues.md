# Deferred issues

A staging file for work that should become a GitHub issue but hasn't yet.

**Why this exists:** multiple agents work in this repo concurrently. If each
one files issues directly they collide — duplicates, races on numbering, and
issues opened against work another agent is mid-way through changing. So
agents append here instead, and a single agent is handed this file later to
open the issues in one pass.

## Conventions

- Append to the end; don't renumber or reorder existing entries.
- One `##`-level heading per item, a few sentences at most: what's wrong, why
  it was left, and what a fix would need to decide. Link code as
  `path/to/file.ts` or `path/to/file.ts:123`.
- Don't delete an entry when the work lands — the agent that files the issues
  prunes what's already fixed.

---

## Headless `Modal.open()` throws instead of rendering

`Modal.open()` is the one bridge command whose behaviour differs by surface.
The browser host draws a real overlay; the headless host
(`src/bridge/hosts/headless.ts`) throws, because there is no window to draw
into and silently resolving `undefined` would leave the app waiting on a
modal that never appears. That is defensible today, but it means a headless
test cannot exercise any flow that opens a modal, and a prebuilt bundle
running the real `@forge/bridge` hits it unavoidably.

Worth revisiting: headless could instead treat a modal as a second render
tree (as it already does for macro inline config), so `sim.ui` could render
the modal module by key and drive submit/close through the existing view-event
stream. The decision to make is whether the modal's ForgeDoc becomes a
first-class thing `sim.ui` exposes, or stays a thrown error with a pointer to
`forge-sim dev`.

## Dev mode does not hot-reload `__LOCALES__` edits

`forge-sim dev` now loads the app's translations at boot (`sim.i18n.loadFromAppDir`
in `src/dev-command.ts`) and serves them at `<page>/__LOCALES__/<file>`. The store
caches each locale after first read, and nothing re-reads on change, so editing
`en-US.json` while dev is running has no effect until restart. The file watcher
already fires for the app dir; the fix is to call `loadFromAppDir` again (it
clears the caches) when a changed path is under a `__LOCALES__` directory, then
let the page's next `useTranslation` fetch pick it up. Decide whether a locale
change should also trigger a browser reload, since the real package caches
translations per page load too.

**Update 2026-11-01.** `loadFromAppDir` is gone: the `__LOCALES__` bundle is now built from
the manifest's `translations:` on every deploy (`src/i18n-bundle.ts`), and `forge-sim dev`
redeploys on every save under the app dir, so a locale file edit under `locales/` is rebuilt
and served on the next request. What remains open is the browser side: the real
`@forge/bridge` caches translations per page load, so the page still needs a reload after
the redeploy (the dev server's redeploy broadcast may already cause one; verify in the
browser before closing this). A hand-written `__LOCALES__` folder is now ignored with a
warning, so edits there never had an effect to reload.

## Per-deploy heap growth that is NOT the module graph (~140–550 KB/deploy)

After the CJS-output switch, bundle retention is provably closed — a heap snapshot after 40
redeploys holds exactly one copy of the app's source and one `.forge-sim/bundles` entry in
`require.cache`, and backend source maps are external so Node's source-map cache holds nothing.
Yet `heapUsed` still grows per deploy: ~137 KB on a one-handler app, ~550 KB on an app inlining
`@forge/api` + `@forge/events` + `@forge/kvs` (measured with `--expose-gc`, gc twice, 40 deploys
after warm-up). It scales with app size but is not source text, so it is sim-side state
produced per deploy — candidates are deploy summaries/warnings kept on the simulator, console
capture buffers, bundler cache metadata (`meta.json` inputs are ~150 bytes × every inlined file),
or registry entries keyed by something per-deploy. Pre-existing: the ESM baseline showed the
same residual (280 KB on the tiny app) underneath the module-graph retention it has now lost.
Harmless for tests; it is the remaining unbounded term for long `forge-sim dev` / MCP daemon
sessions. A fix needs a heap-snapshot retainer-path diff between deploy N and N+10 to name the
holder before changing anything.

## `getFrameDispatch` stays rejected — close by design unless a real app calls it

The real package side is a pure passthrough: `node_modules/@forge/bridge/out/view/
getFrameDispatch.js` is `callBridge('getFrameDispatch')` returned verbatim, so the only
question was ever what the Atlassian host answers — an internal frame-dispatch handle for
nested frames with no documented shape. Guessing a shape would violate no-silent-stubs
worse than rejecting does, so the registry keeps `unsupported` with its current message.
Revisit only if a real app is observed calling it (the command registry will say which
module), in which case capture the real host's answer shape first.

## Adversarial 1019 minors — stale `dev.lock` after clean shutdown (F12)

Ctrl-C / `kill` of `forge-sim dev` leaves `<app>/.forge-sim/state/dev.lock` behind (startup
still works, so stale-lock detection covers it). Left because it is cosmetic; a fix is removing
the lock in the same shutdown path that prints "💾 Saved …", and deciding what SIGKILL leaves
behind is out of scope.

## Adversarial 1019 minors — dev-page console noise from Atlaskit internals (F14)

Every dev-mode UI Kit page logs repeated `Multiple versions of FeatureGateClients found`,
`You are loading @emotion/react when it is already loaded`, and a feature-gate "Client must be
initialized" error object — none from app code. Worth a look at whether the page shell
double-loads something; purely cosmetic otherwise.

## Adversarial 1019 doc gaps — MCP deploy wipes pre-registered mocks; getConsoleLogs shape

Two small doc debts from the trial: (1) `docs/ai/mcp.md` should say that `forge_deploy`
(reset defaults true) wipes mock routes registered before it — agents must re-register after
deploy; the forge_deploy/forge_mock_routes tool descriptions should say so too. (2) The element
shape of `sim.getConsoleLogs()` is undocumented in `docs/reference/api.md`.

## resolve.modules setting has no affect

In the vite.config this seems to be a hallucination for a config that doesn't exist. It's been verified this 
setting has no effect. 

## The render context overlay is one global, not per module

`sim.resolver.setRenderContext()` (`src/ui/simulator-ui.ts`) holds the last
render's user and module key for every later resolver invoke, so after
rendering panel A as alice and panel B as bob, an invoke that panel A's effect
fires late runs as bob. The overlay should be keyed by module (the headless
host already knows which module scope a bridge call comes from via
`runInModuleScope`). A fix must decide what a cold `sim.invoke()` with no
module sees once overlays are per module: defaults + sticky only is the
simplest answer.

## Pre-uninstall, custom field value, workflow and JQL functions have no firing API

They are driven through `sim.invoke()`, which wraps the payload resolver-style
(`{ payload, context }`) while Forge calls them `(payload, context)`. Identity
is right since `invoke` builds a user-less context for these kinds, but the
argument convention is not. A fix would add `sim.firePreUninstall()`,
`sim.fireCustomFieldValue(fieldKey, issues)` and the like, calling the
registered function with Forge's two-argument shape, and point `sim.invoke()`
at them the way it already points web trigger functions at
`fireWebTrigger()`.

Update 2026-10-28: `sim.invoke()` now calls every non-resolver kind
`(payload, context)` with the payload passed through as given, so the
convention is right; what remains open is only whether dedicated
`fire*` helpers that build each module's documented payload are worth adding.

## Installation ARIs are always Jira

`getDefaultContext().installContext` and `contextAri` in
`src/runtime/forge-runtime.ts` are `ari:cloud:jira::site/<cloudId>` whatever
the app targets, so a Confluence or Bitbucket app sees a Jira install ARI. The
manifest's module types say which product the app is installed on; a fix must
decide the ARI for apps that span products (Forge installs per product, so one
sim instance would have to pick one or model several contexts).

## Connected `requestAtlassian` paths other than `/graphql` are an unverified guess

An unmocked `stargate` call reaches the connected site's `/gateway/api` for
every path (`createRealHandler` in `src/product-api.ts`). That is known to
work for `/graphql`, which `sim.productApi.requestGraph()` always used. For
any other `requestAtlassian` / `requestConnectedData` path it is a guess
that the tenanted gateway proxies the service and accepts a PAT; real Forge
sends these to `api.atlassian.com` with an app token. Atlassian's fetch docs
do not list `requestAtlassian`; the package's only internal caller is the
privacy API (`/app/report-accounts`). Worth measuring against a real site
before relying on it. A fix must decide whether a non-GraphQL path while
connected should be tried, or refused with a message saying only the GraphQL
gateway is a known-good target.

## ESM manual-packaged handlers are not contained to `app.package.path`

CommonJS requires from inside the package directory are contained by the
`Module._resolveFilename` patch in `src/loader/cjs-interception.ts`. A
manual-packaged handler that is ESM (off the packaging standard, which
requires CommonJS, and already warned about at deploy) is imported by Node
directly, and its bare imports walk up to a `node_modules` Forge would not
upload. Containing them needs the ESM loader hook (`src/loader/hooks.ts`) to
know the registered package directories, which means passing them to the
hook worker (a MessageChannel on `register()`) and refusing a resolution
outside them. Decide whether that is worth the machinery for an off-standard
layout, or whether the deploy warning should become an error instead.

## The headless frame lacks `FileReader` and has Node-version-dependent Web Storage

The real `@forge/bridge` parses a `FormData` request body and a `Blob` event
payload with `new FileReader()` (`@forge/bridge/out/utils/blobParser.js`),
which Node does not provide, so `requestJira` with a `FormData` body (the
attachment-upload path) and `events.emit` with a blob payload throw
`ReferenceError: FileReader is not defined` in a headless render and over
MCP `forge_ui_render`, while the browser dev page handles both. Separately,
Node 25 ships process-wide `sessionStorage`/`localStorage`, so a headless
frame on Node 25 sees storage shared by every render and simulator, and a
frame on Node 22 (the version the manifest names) sees none. A fix would
give the headless frame a `FileReader` matching the browser's for the
shapes the bridge uses, and a per-render `sessionStorage`/`localStorage`
torn down with the render on every Node version. Decided against hiding
`window`/`document` from backend code: the headless host is one process by
design, and a backend importing a frontend package now gets a deploy
warning instead (`FRONTEND_ONLY_PACKAGES` in `src/bundler.ts`).

## No consent prompt for `requestCredentials()` on either host

On Forge, a resolver that calls `withProvider().requestCredentials()` throws
`NeedsAuthenticationError` and the platform replaces the app with a consent
button that starts the OAuth flow. In the sim the invocation rejects with
that error (which the app's `invoke()` then sees as a failed promise), and
the sim log names the provider and the out-of-band ways to authorize it. A
closer imitation would have the headless host record a pending consent
request per module (inspectable from tests and MCP) and the browser host
render the button, wired to the existing `/__tools/api/providers/<key>/start`
flow. Decide whether the frontend's `invoke()` should stay rejected (what
the app sees today) or be held open until the consent completes, as the
platform does.

## Function-level `providers` references are not parsed or enforced

The manifest reference lets a `function` entry declare `providers: { auth:
[key] }`, and the docs' minimal example carries one; `withProvider()` in a
function without the reference fails on Forge. The sim does not parse the
field (`src/manifest.ts` keeps only `key`, `handler`, `timeoutSeconds`,
`type`), so every function gets every provider. A fix must parse the
reference and decide the failure shape (the real package's "Bad provider or
missing config" at construction is the likely one, achieved by projecting
only the invoking function's providers into the runtime metadata).

## Forge SQL value types, query policy: still the raw MySQL passthrough

Errors now use Forge's envelope and foreign keys are off on every
connection, but two documented behaviours of Forge SQL remain unmodelled in
`src/forge-sql.ts`. Values: Forge returns everything JSON-normalised — BIGINT
as a string to keep precision, DATE/DATETIME as strings, JSON columns as
strings, binary as base64-ish — while the sim hands back mysql2's native
types (a BIGINT above 2^53 loses precision as a number, DATE becomes a
shifted ISO timestamp, JSON comes back parsed so `JSON.parse(row.j)`
throws). A fix must pick the mysql2 `typeCast` / `dateStrings` / `bigNumberStrings`
options (and a UTC session time zone) that reproduce the documented shapes
(https://developer.atlassian.com/platform/forge/storage-reference/sql-data-types/)
on both the text and prepared-statement protocols. Policy: Forge rejects
restricted statements with `SQL_POLICY_VIOLATION` before they run (`SET`
other than user variables, `USE`, SQL-level `PREPARE`, most `SHOW`, multiple
statements, non-allowlisted optimizer hints, cross-schema names), while the
sim runs them as MySQL root and their session state leaks into later calls.
A fix must decide between enforcing the documented list, warning, or a
strict mode, given that the audit patterns behind the trigger statements are
not published.

Update 2026-10-31: the dump now round-trips JSON, BIGINT and
`DEFAULT CURRENT_TIMESTAMP` values and views, and the restore replays over
a connection and fails the boot on an error (`src/sql-dump.ts`,
`SimulatedForgeSQL.restoreFromFile`). Query results are still mysql2's
native types, so the value half of this item stands. One more statement
class belongs to the policy half: `CREATE PROCEDURE`, `CREATE FUNCTION` and
`CREATE TRIGGER` succeed in the sim's MySQL but have no equivalent on TiDB
(https://docs.pingcap.com/tidb/stable/mysql-compatibility/ lists stored
routines, triggers and events as unsupported), and the sim neither rejects
them nor persists them (`sql.reset()` does drop them). The policy fix
should reject them the way Forge's parser would.

## Manifest edits during `forge-sim dev` reach the simulator but not the routers

A save-triggered redeploy re-reads `manifest.yml` and loads it into the simulator (module routing, remotes, entity schemas, providers, function kinds), but the web-trigger router (`createWebTriggerHandler` in `src/web-trigger.ts`, built once at boot from the boot manifest's `webTriggers`), the Tools API handler (`createApiHandler` in `src/tools/api.ts`, given the boot manifest), the Vite module pages and the startup banner keep the manifest the server booted with. A web trigger or UI module added mid-session is invisible until a restart, while a function added to an existing module works. `forge tunnel` does not apply manifest changes at all (a redeploy is required), so neither half is parity today. A fix must decide between keeping the boot manifest everywhere and printing "manifest changed, restart to apply" (tunnel parity), or applying the fresh manifest everywhere (routers read `sim.getManifest()` instead of a captured copy, module pages regenerate). Left when the dev path was moved onto `deploy()`, which only changed how the backend is loaded.

**Update 2026-11-01:** the same applies to `context.permissions`. The dev server derives it from the manifest when it builds the startup context (`buildDefaultContext` in `src/dev-command.ts`) and serves that copy to every module, so a scope or `permissions.external` entry added mid-session reaches the backend seam (which reads `sim.getManifest()` per invocation) but not `view.getContext()` until a restart. The fix is the same decision as above.

**Update 2026-11-23:** `context.permissions` no longer lags. The dev server builds each module's context per request with `buildForgeContext`, which reads `sim.getManifest()`, so a scope added mid-session reaches `view.getContext()` after the redeploy. The routers, the Tools API handler, the module pages and the banner still keep the boot manifest.

## `forge-sim dev` installs its shutdown handler after the servers are up

State is restored and the backend deployed (which fires the scheduled triggers) before the Vite and WebSocket servers start, but the SIGINT/SIGTERM handler that saves state is installed only after they are listening (`src/dev-command.ts`, the `cleanup` closures). A Ctrl-C during the first Vite dependency optimize, which can take a while on a cold cache, exits without a save, so whatever the boot-time triggers wrote is lost; nothing persisted earlier is harmed. Left because the handler closes over the servers it tears down. A fix must install an early handler right after the deploy (save state, release the lock, exit) and replace it once the servers exist, or restructure the boot so the servers are created before the deploy fires the triggers.

## A copied app directory inherits a bundle cache that names the original's paths

`.forge-sim/bundles/cache/<key>/meta.json` records every input and entry by ABSOLUTE path,
but the cache key (`cacheKey` in `src/bundler.ts`) hashes entry paths RELATIVE to the app dir.
Copy an app directory (cp -R, a scratch copy in a test, a CI checkout restored to another
path) with its `.forge-sim` and the next deploy hits the cache, which hands back entries for
the original location: `forge-sim: bundle has no entry for <copy>/src/index.ts`, and nothing
deploys until `.forge-sim/bundles` is removed. Left because the fix touches the cache format:
decide whether to store inputs and entries relative to the app dir (and resolve on read) or to
fold the absolute app dir into the key so a moved copy simply misses. `i18n-manifest.test.ts`
works around it by not copying `.forge-sim`.

## The client-side lint rules `forge deploy` runs are not run at deploy

`forge deploy` runs `forge lint`'s client-side rules first and stops on an error; the sim's
deploy gate is only the `@forge/manifest` validator (`src/manifest-validation.ts`). So three
things lint rejects deploy clean and work here: a function with `timeoutSeconds` used by a UI
module (only consumers and scheduled triggers may set one), a function shared between a
consumer and another module, and `@forge/sql` imported without a `sql` module. Lint also warns
on `@forge/llm` without an `llm` module. The rules come from `@forge/lint` (installed through
`@forge/bundler`; `getClientSideLintersOnly` in `out/lint/lint.js` lists sixteen linters, the
manifest-level ones overlapping the validator already run, the source-scanning ones not). Left
because `forge lint` is one CLI call away, needs no login, and is what a developer or agent runs
before a real deploy anyway. A fix must decide whether to run the installed linter set at deploy
on every channel (errors as deploy errors, warnings as warnings, the declared deviations in
`docs/reference/implementation-matrix.md` kept) or port the four source-scanning rules; whether
the SQL seam should answer `APP_NOT_ENABLED` without `modules.sql` (unmeasured against Forge);
and whether documented limits with no lint rule (five scheduled triggers per app) should warn.

## Custom field placements beyond the issue view's view and edit entry points

`jira:customField` / `jira:customFieldType` contexts now carry what Jira hands the view and edit
entry points on the issue view (`applyCustomFieldDefaults` in `src/context.ts`), and a submitted
value is stored per field and issue. Not modelled: the `contextConfig` entry point
(`configurationId`, `configuration`, `fieldContextId`, and its `view.submit({ configuration, schema })`),
the bulk-edit experience (`issues` / `projects` arrays), the transition and portal keys
(`issueTransition.id`, `portal.id`, `request.typeId`), `edit.validation.expression` and the parser /
formatter expressions on submit (Jira expressions, not evaluated anywhere in the sim), and the Edit
issue mock's refusal to write a `readOnly` field (`PUT /rest/api/3/issue/{key}` accepts it). Left
because each needs its own placement model or an expression evaluator. A fix must decide whether
`renderContext` becomes a render option that selects the experience, and whether an entry point
whose `experience` list excludes the selected one should refuse to render (Jira falls back to the
built-in control there); whether the value store should also answer `GET /rest/api/3/issue/{key}`
under the field's `customfield_<n>` id and accept the private field update API; and whether to
evaluate Jira expressions at all.

## Macro configuration is scoped per macro module, not per macro instance

A page can hold several instances of one macro, each with its own configuration, keyed in
Confluence by the instance's `localId`. forge-sim's macro descriptor (`src/module-types/descriptors/macro.ts`)
scopes the saved config to the manifest module key, so every instance shares one config, and
every render mints a fresh `localId`. Left because no render surface places two instances of a
macro on one page yet. A fix must decide whether `localId` becomes a render option that selects
the instance (with `hostState.scope` reading it) and what the dev page's second instance would
look like.

## Entry points the manifest schema declares that no descriptor models

The module-type contract test (`src/__tests__/module-type-registry.test.ts`) lists them: the
`edit` entry point of `jira:dashboardGadget`, `dashboards:widget` and `dashboards:filter`, the
`config` entry point of a Rovo `action` (today parsed by `src/manifest.ts` as a plain module),
and `contextConfig` on `jira:customFieldType`. Each sits in `known-bare.ts` or
`omittedEntryPoints` with a reason. Left because each needs its own context shape and submit
semantics from its reference page. A fix for any of them is a descriptor (entry point, `describe`
keys, `hostState`) plus a test; the gadget's is the next one planned.

**Update 2026-11-14:** `jira:dashboardGadget` has a descriptor now
(`src/module-types/descriptors/gadget.ts`): the `edit` entry point, `gadgetConfiguration`,
`dashboard.id`, `gadget.id` and the refresh. The other entries stand.

## Dashboard gadgets: no auto-refresh timer, no `extension.location`, guesses where the page is silent

The gadget descriptor (`src/module-types/descriptors/gadget.ts`) stores the `refresh` field an
edit view submits ("the automatic refresh interval (in minutes)") but nothing runs off it: a
refresh happens when a test calls `sim.ui.refreshGadget()` or a developer presses the button in
the dev gear menu. Left because a timer measured in minutes is useless headless and a dev-only
timer needs a decision on whether it follows the stored value live. A fix must decide where the
timer lives (the combined dev page is the natural owner), and whether headless exposes the
interval or a fake clock.

`extension.location` ("the full URL of the host page where this module is displayed") is on the
gadget's extension context table and on most other module pages; no module type gets it in the
sim. A fix must decide the simulated host URL per placement (the site URL plus a product path),
and belongs in the context builder for every type, not in one descriptor.

Three behaviours are the sim's choice because the reference page says nothing: an unconfigured
gadget sees `gadgetConfiguration: {}`; `refresh` stays inside the stored configuration; a
`refresh` that is not a positive integer is stored with a warning, and a submit that is not an
object stores `{}` with a warning. Each should be checked against a real Jira dashboard and the
descriptor corrected. Also unverified: whether the view frame's `extension.entryPoint` is absent
(as the dashboard widget page says of its successor module) or `'view'`.

Dev-only gaps: a Custom UI gadget without an edit view is served as the app's own page with no
gear menu, so it has no refresh button; a "Refresh dashboard" press reaches only the gadget
frames open in some browser tab. No MCP tool presses the buttons; `forge_ui_render` and
`forge_ui_interact` reach the edit view and its submit.

## `forge-sim dev` placement cache does not see every mock change

The dev server hydrates a flagged placement (`--issue`, `--project`, `--content`) once per session and reuses it, because a connected site answers a hydration in about 200 ms and every `getContext` and `invoke` builds a context. The cache is cleared on a save-triggered redeploy and on a `.forge-sim/mocks.json` reload, but not when a mock for the same item is registered through the Tools UI or the HTTP API mid-session, nor when the acting account is switched to one on the same site. It was left because the startup context it replaces was never refreshed at all, so nothing regressed. A fix must decide whether the product API layer should announce mock changes (one hook every mock entry point calls) or whether the cache should hold only answers that came from a real backend, which needs the product API to say which kind answered.

## `forge-sim dev --project` no longer reaches issue modules

A dev session's `--project PROJ` used to hydrate a project into every module, an issue panel included, giving it `project` without `issue`. Flags now reach only the module types with that placement, so an issue panel started with `--project` alone gets `{ type }`, and a startup warning says the flag has no effect when the app has no project module. In Jira an issue panel always has both, so neither half-context is parity. A fix must decide whether an issue module with no `--issue` should get a canned issue (as project and space modules get a canned `SIM` placement), and whether `--project` should then pick that issue's project.

## e2e: the manual-packaging spec's first test fails (invoke from a prebuilt panel never resolves)

`npx playwright test e2e/manual-packaging.spec.ts` fails at its first test: the prebuilt panel of `e2e/fixtures/manual-packaging-ui` shows `jira:MOCK-1` (so `requestJira` works) but stays on `invoke-loading`, meaning `invoke('getText')` against the manual-packaged CJS backend in `out/index.js` never resolves in the browser. The remaining eight tests in the file are serial and do not run. It fails the same way with the per-module dev context change stashed, so it predates that change; it was found while running the whole Playwright suite rather than the specs near the change, and the cause was not investigated. The headless counterpart (`src/__tests__/manual-packaging-ui.test.ts`) passes. A fix must first find where the invoke stops (the dev server's `invoke` RPC, the manual-packaged handler load in `deployResolversOnly`, or the reply), then decide whether the fixture's backend shape (`require('@forge/resolver').default` kept external) is still a supported one.

## Sample contexts for portal, pull request and context menu modules: guesses where the pages are silent

The JSM portal modules, the Bitbucket pull request modules and the Confluence context menu get a canned sample of every extension key their reference pages list (`src/module-types/descriptors/hosted.ts`). Three things in it are forge-sim's reading, not the pages': the format of `location` (the pages say "the full URL of the host page" and no more), which portal page carries which of `portal.id`, `request.typeId` and `request.key` for a header, subheader or footer ("depending on the page where it is rendered"), and a macro view frame carrying `macro.isConfiguring: false` and `isInserting: false` outside any editor. Not modelled at all: `request.property` on `portalRequestDetail` (it would need the create panel's submit stored per request), `macro.body` unless the caller passes it, and the macro context keys `isEditing`, `references`, `autoConvertLink` and `template.id`. The other JSM, Bitbucket and Compass types stay `{ type }` (`known-bare.ts`). There are no `forge-sim dev` flags for a portal, a request or a pull request; `--context` carries them. A fix must decide whether these samples should become hydrated placements (a `--request` flag reading the Service Desk API, a `--pull-request` flag reading Bitbucket's), which needs a Bitbucket connection the sim does not have.

