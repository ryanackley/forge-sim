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

**Update 2026-11-29.** Whatever the decision, the pointer never reaches anyone today. The real
package's `Modal.open()` catches any bridge rejection and throws its own
`BridgeAPIError('Unable to open modal.')` (`node_modules/@forge/bridge/out/modal/modal.js`),
and neither `openModal` in `src/bridge/hosts/headless.ts:275-281` nor the dispatcher
(`callBridge` in `src/bridge/protocol/dispatcher.ts`) logs the host's message. A headless test
sees "Unable to open modal." with no mention of `forge-sim dev`, in the error or in
`sim.getLogs()`. If the throw stays, the host should write its message to the sim log before
rejecting.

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

## Sample contexts for portal, pull request and context menu modules: guesses where the pages are silent

The JSM portal modules, the Bitbucket pull request modules and the Confluence context menu get a canned sample of every extension key their reference pages list (`src/module-types/descriptors/hosted.ts`). Three things in it are forge-sim's reading, not the pages': the format of `location` (the pages say "the full URL of the host page" and no more), which portal page carries which of `portal.id`, `request.typeId` and `request.key` for a header, subheader or footer ("depending on the page where it is rendered"), and a macro view frame carrying `macro.isConfiguring: false` and `isInserting: false` outside any editor. Not modelled at all: `request.property` on `portalRequestDetail` (it would need the create panel's submit stored per request), `macro.body` unless the caller passes it, and the macro context keys `isEditing`, `references`, `autoConvertLink` and `template.id`. The other JSM, Bitbucket and Compass types stay `{ type }` (`known-bare.ts`). There are no `forge-sim dev` flags for a portal, a request or a pull request; `--context` carries them. A fix must decide whether these samples should become hydrated placements (a `--request` flag reading the Service Desk API, a `--pull-request` flag reading Bitbucket's), which needs a Bitbucket connection the sim does not have.


## A provider token can only be kept under a stored Atlassian account

The OAuth exchange for a `providers.auth` entry uses only the provider's client id, client secret and the returned code. The Atlassian account is needed purely for storage: `credentials.json` files tokens as `thirdParty[<account id>][<provider key>]` (`setThirdPartyToken` in `src/auth/credentials.ts`), and `loadAuthFromEnv` reads `thirdParty[defaultAccount.id]` only in the branch that found an account (`src/simulator.ts`). With no account stored, `forge-sim auth --provider <key>` saves the client secret and stops before the browser (`src/auth/external-auth-command.ts`), and a Tools UI connection is kept in memory only, so it is gone when dev restarts (`src/tools/api.ts`, the `/api/providers/<key>/start` handler). An app that calls only a third-party API therefore needs a real Atlassian API token to keep a provider token, and storing that account makes `forge-sim dev` connect to the site by default. `--offline` avoids the site, but then stored tokens and client secrets do not load either. `FORGE_SIM_PROVIDER_<KEY>_TOKEN` is the only route with no account, and it skips the OAuth flow. Left by the owner's decision. One fix files tokens under a fixed key when no account is stored and loads them whether or not an account connects. It changes the on-disk shape for that case and touches the save, load and disconnect paths (CLI, Tools API, `loadAuthFromEnv`, `unloadAuth` provenance), and it must decide whether provider tokens and secrets should load under `--offline`.

## A client secret saved while `forge-sim dev` is running needs a restart

Client secrets load when dev boots, with the rest of the stored credentials. One saved to `<app>/.forge-sim/providers.json` while dev is running leaves the Providers tab's Connect button disabled until a restart. Left because it is a lifecycle decision. A fix must decide whether dev watches `providers.json` or the Providers tab takes the secret itself.

## `forge-sim --help` does not list `render`

`forge-sim render <moduleKey>` exists (`src/cli.ts`, the `render` command) and is the only CLI command that renders a module; `forge-sim ui` re-prints the tree from the last render. The usage text does not list it. The usage text also prints `trigger <event> [--data json]` where both that form and a positional JSON argument work. Left because the documentation pass that found it changes no code. A fix adds `render` and its context flags to the usage text and picks one spelling for the trigger payload.

**Update 2026-11-29.** More of the usage text is stale. The Auth Options describe `--clear` as keeping and `--clear-all` as removing "OAuth app config", but Atlassian OAuth was removed, and `--clear-all` clears the service config such as the Anthropic key (`src/auth/auth-command.ts:138-152`); the section also leaves out `--remove`, `--local`, `--llm`, `--provider`, `--providers` and `--secret`. The `--context` line says the JSON is "merged into extension", but canonical fields such as `accountId` and `theme` go to the top level (`partitionContextOverrides` in `src/context.ts`). The usage comment at the top of `src/cli.ts` (lines 5-24) omits `render` and `scheduled`. The advertised `logs [--level x]` has its own entry below.

**Update 2026-11-29, invoke and mock usage.** `forge-sim --help` describes `invoke` as "Call a resolver function" with the argument `<fn>` (`src/cli.ts:61`; the header comment at `:8` says "Invoke a resolver function"), while the command's own usage error prints `forge-sim invoke <functionKey>` (`:375`). The command calls whatever `sim.invoke()` takes: for a resolver the key is its `resolver.define()` definition key, and a manifest function key of another kind (action, workflow, JQL, custom field value, pre-uninstall) works too. So "resolver function" is too narrow, and `<functionKey>` reads as the manifest key, which is the wrong key for a resolver. The `forge_invoke` MCP parameter description (`src/mcp-server.ts:542`) already words it correctly. The `mock routes` usage error lists "jira, confluence, bitbucket, or a remote key" (`src/cli.ts:869`), and the help line names the same four (`:78`). `stargate` works as well, because `POST /api/mock/routes` passes any product to `sim.mockProductRoutes` (`src/tools/api.ts:595-600`). A fix rewords these lines along with the rest of the usage text, and must decide whether the help names the key to pass for each function kind or points at the docs.

## A manual-packaged app whose `app.package.path` is the app root still has its `node_modules` evicted on deploy

A deploy evicts from `require.cache` the previous bundle under `<app>/.forge-sim/bundles/` and, for manual packaging, everything under `app.package.path` (`clearRequireCacheUnder` in `src/deployer.ts`). The manifest schema takes any string for the path, so `path: .` makes the package directory the app root, and the root `node_modules` are then evicted with it. If such an app also has a UI Kit resource that forge-sim bundles, whose React is pinned to the app's copy (`PINNED_FRONTEND` in `src/bundler.ts`), a test file that loaded `react` before deploying can again get a second React and fail a render with `Cannot read properties of null (reading 'useState')`. Not reproduced; it follows from the two rules. Left because the package directory is the app's code under manual packaging, and a redeploy that kept its dependencies' old module state would differ from a fresh Forge process. A fix must decide whether `node_modules` inside the package path are evicted at all, or whether only the packages the frontend runtime pins are kept.

## Source comments cite out-of-band finding ids

About 110 comment lines across 28 files under `src/` (and about 60 more in `src/__tests__/`) name an eval run, a publish gate or an adversarial trial and its finding id: "Eval-6 F3/F4", "publish-gate F8", "F3 from run #8", "eval HIGH-1" and the like. `src/dev-command.ts`, `src/mcp-server.ts`, `src/tools/api.ts`, `src/context.ts` and `src/llm.ts` carry the most. The convention is that a comment cites a file, a line or an upstream doc. Left because the documentation pass that found them edits no source. A fix rewrites each comment to state the behaviour and the invariant, and drops the id. `src/trigger-event-templates.ts` and `src/trigger-event-types.ts` also open with "First cut: Confluence product events only", and the registry now covers Jira, Jira Software and app lifecycle events too.

**Update 2026-11-29.** Two more forms of the same thing. Some comments cite the maintainer's own notes instead of a finding id: `src/staleness.ts:12-13` ("logged in workspace MEMORY.md") and `:86` ("Skill run #12"). And twelve test files are named after the review round that produced them rather than the behaviour they cover: `src/__tests__/eval4-findings.test.ts`, `eval6-findings.test.ts`, `eval6-cli-webtrigger.test.ts`, the three `eval7-f*` files, `eval8-findings.test.ts`, `eval9-entity-api.test.ts`, `eval10-fixes.test.ts`, `eval11-findings.test.ts`, `realtime-doc-parity-round2.test.ts` and `tools-api-f8-shapes.test.ts`. `docs/reference/implementation-matrix.md` cannot cite them in its Tests column, so rows whose only coverage is there (the queue retry rows) show "—". A fix renames each file after what it covers, splitting the catch-all ones by surface.

## A current-user route still calls the connected site when an acting user is picked

`ProductApi.request()` in `src/product-api.ts` awaits the product handler before it applies the acting-user override, so with a site connected and a user picked under "Acting as", a `GET /rest/api/3/myself` goes to the real site and its answer is thrown away. The documentation says forge-sim answers these routes itself while connected. Left because it was found during a documentation pass. A fix checks the override before calling the handler, keeping the rule that an app's own mock of the route wins.

## A resolver's `req.context` has no `environmentType` or `environmentId` unless the invoke passes one

`getDefaultContext` in `src/simulator.ts` and the render overlay in `src/ui/simulator-ui.ts` leave both fields out, so a resolver reads `undefined` where the frontend context reads `DEVELOPMENT`. Whether real Forge puts both on a resolver's context was not checked against Atlassian's reference during the documentation pass that noticed it. A fix must confirm that first, then add the fields with the same default and override rule as the frontend context.

## A non-ARI `app.id` gets no placeholder hint

`REMEDIATION_HINTS` in `src/manifest-validation.ts` matches `app/id must match pattern`, and the installed `@forge/manifest` words the error `app property id '<value>' must match pattern "ari:cloud:ecosystem::app/[^\s]+"`. A manifest with `id: sim-app` therefore fails the deploy with no hint, while a missing `app.id` still gets the hint that offers `forge register` or the placeholder id. Left because it was found during a documentation pass. A fix widens the pattern and adds a test that deploys a manifest with a non-ARI id and reads the hint.

## `useContentProperty`, `useSpaceProperty` and `/wiki` property paths never reach the property store

`ProductApi.request()` consults the property store before mocks and the connected site (`src/product-api.ts:689`), but the store's Confluence routes match only `/rest/api/content/{id}/property/{key}` and `/rest/api/space/{key}/property/{key}`, with no `/wiki` prefix (`src/property-store.ts:153`, `:182`). Real Confluence REST paths through `requestConfluence` carry `/wiki`. The `@forge/react` hooks call the v2 routes (`/wiki/api/v2/<entity>/<id>/properties?key=...`, `node_modules/@forge/react/out/hooks/confluenceEntity.js:30-33`), which no code handles, so `useContentProperty` and `useSpaceProperty` fall through to mocks or the connected site. Only Jira issue properties reach the store from app code. The Jira regexes (`:83`, `:100`, `:129`) are anchored on the raw path, so a property call with a query string (`?expand=...`) falls through the same way. The file header (`:5-6`) says the store is bypassed while a real API is connected, which `src/product-api.ts:689` contradicts. Left because it was found during a documentation pass, which changed no source. A fix must decide whether the store models the v2 property API (property ids, versions, the `?key=` lookup the hooks use) or only the v1 paths with `/wiki` accepted, whether query strings are stripped before matching, and whether a connected site should answer these calls instead of the local store.

## A UI Kit dev page is drawn in one color mode and tells the app another

The host side of a dev page answers `useTheme()` and `view.getContext().theme` from `readHostColorMode()` (`src/bridge/hosts/browser/theme.ts:49`): `?theme=` first, then the gear, then the OS preference. The renderer draws the UI Kit tree from `readStoredColorMode()` (`renderer/src/chrome/prefs.ts:115`, read at `renderer/src/ForgeSimModulePage.tsx:127`), which ignores `?theme=` and returns `'light'` when the gear was never set. So `?theme=dark` with no gear set, or a dark OS with no gear set, gives an app that is told dark on a page drawn light, and `?theme=light` with the gear on Dark gives the reverse. On Forge the host draws UI Kit in the theme it reports. `docs/reference/module-contexts.md#theme-and-color-mode` and the Theme section of `docs/reference/cli.md` describe the current behaviour and change with a fix. Left because it was found during a documentation pass, which changed no source. A fix must decide which side moves: the renderer follows `readHostColorMode()`'s order (including the OS preference for an unset gear), or the host reports the mode the page is drawn in. It must also decide whether `?theme=` overrides the gear on a UI Kit page, as it does for Custom UI.

## The provider OAuth redirect is always `localhost:5173`, whatever port dev runs on

The Tools UI provider flow registers its callback without a `redirectUri` (`src/tools/api.ts:653`), so `OAuthCallbackRegistry.register()` falls back to `http://localhost:5173/__tools/oauth/callback` (`src/auth/oauth-callback-registry.ts:27`, `:99-100`). When dev is not on 5173, because proxy mode was given `--port` or Vite fell through to the next free port, the provider redirects to a port this dev server is not on and the connection never completes. The CLI flow (`src/auth/external-auth-command.ts:177`) uses the port of the host it bound. Left because it was found during a documentation pass, which changed no source. A fix must decide whether the redirect follows the dev server's real port, which then has to be registered with the provider's OAuth app (so the Providers panel should show it), or stays fixed with a startup warning when dev is elsewhere.

## Two daemons can run at once, and either one's exit deletes the other's pid and port files

`getDaemonStatus()` (`src/daemon-client.ts:33`) reports `running: false` when the process is alive but `/api/health` fails or takes over 2 s. `forge-sim status` then prints "stale PID file (PID N is dead)" for a live process, and `ensureDaemon()` (`:67-73`) deletes `~/.forge-sim/daemon.{pid,port}` and spawns a second daemon, orphaning the first. `forge-sim serve` (`src/daemon.ts`, `writePidFile` at `:175`) likewise overwrites both files without checking for a running background daemon. Each daemon's exit handler (`process.on('exit', cleanupPidFile)` at `:160`, `cleanupPidFile` at `:83`) unlinks both files unconditionally, so when the orphan reaches its idle timeout it deletes the files that name the live daemon, and the next CLI command spawns another. Left because it was found during a documentation pass, which changed no source. A fix must decide how a daemon proves it owns the files (compare the PID before unlinking, or a lock), what a slow but alive daemon means to `status` and `ensureDaemon` (wait, or report it as not responding and refuse to spawn), and whether `serve` refuses to start while a background daemon runs.

## `forge-sim dev --proxy` crashes on a taken port, and can share a port number with the upstream

`listen()` in `src/proxy-server.ts:134-138` has no `'error'` listener, so when the proxy port is taken the process dies with an unhandled `EADDRINUSE` stack trace after the startup banner and its Tools URL have printed (`src/dev-command.ts:1613`, banner at `:1804`). Normal mode falls through to the next free port through Vite. The proxy binds `127.0.0.1` only, so an upstream Vite dev server on its default `localhost:5173` (IPv6 `::1` on macOS) can listen on the same port number beside it, and the `http://localhost:<port>` the proxy banner prints (`:1615`) can resolve to the upstream and skip forge-sim's bridge injection. Normal mode prints `http://127.0.0.1:<port>/` from Vite's `resolvedUrls` (`:1987`), so the two banners also disagree on the host. Left because it was found during a documentation pass, which changed no source. A fix must decide between a clear error and a port fallback on `EADDRINUSE` (a fallback also moves the provider OAuth redirect, see the entry above), whether to bind both address families or detect the clash, and one host spelling for both banners.

## A UI Kit resource whose path is a directory is served as Custom UI in dev

`detectModuleType()` in `src/dev-command.ts:352-375` tries `base` itself before `join(base, 'index.tsx')` and the other `index.*` names. `existsSync` is true for a directory, `readFileSync` throws `EISDIR`, the empty `catch` swallows it, and the function returns `mode: 'customui'` with the directory as the resource path, so the `index.*` candidates are never reached. Calling it on a resource `path: src/frontend` with `render: native`, holding an `index.tsx` that imports `@forge/react`, returns Custom UI, and an empty resource directory is detected as Custom UI instead of being left out. Left because it was found during a documentation pass, which changed no source. A fix must decide whether to skip directories in the candidate loop or stat once and branch, whether Forge itself accepts a directory as a UI Kit resource path, and whether `render: native` should decide UI Kit for a bundled app as it already does for a manual-packaged one (`:315-335`) instead of sniffing for `@forge/react`.

**Update 2026-11-29.** The candidate order also differs from Forge's. For an extensionless path the loop tries `.tsx` before `.ts` and `.jsx` before `.js` (`src/dev-command.ts:351-361`), while Forge's webpack config resolves `.ts`, `.tsx`, `.js`, `.jsx` in that order (`node_modules/@forge/bundler/out/config/common.js:72`), and so does the sim's own bundler (`RESOLVE_EXTENSIONS` in `src/bundler.ts:128`). The detected file becomes the module page's import (`:1901`), so with `index.ts` and `index.tsx` side by side, dev serves the `.tsx` file where Forge would build the `.ts` one. A fix that reorders the candidates should take the order from `RESOLVE_EXTENSIONS` instead of keeping a second list.

## A consumer that overruns its limit is not reported in the sim log

Every other function kind goes through `checkInvocationTime()` (`src/simulator.ts:1326`), which writes a `TIMEOUT` error, or a `SLOW` warning past 80% of the budget, to `sim.getLogs()`. The consumer path in `src/queue.ts:298-307` checks its budget itself and only calls `console.error` on an overrun, with no `SLOW` warning and nothing in `sim.getLogs()`, so a test or MCP client that reads the sim log never sees a consumer that Forge would have killed. Left because it was found during a documentation pass, which changed no source; `docs/reference/api.md` documents the difference. A fix routes the consumer through the same check (the queue needs a logging callback, as the realtime and LLM services already get) and decides whether the `console.error` line stays.

## `forge-sim render` and `forge-sim invoke` cannot pass options the simulator accepts

`POST /api/ui/render` keeps only `moduleKey`, `context`, `issueKey`, `contentId`, `spaceKey` and `extension` (`src/tools/api.ts:514`), dropping `projectKey` and `macroConfig`, which `sim.ui.render()` and the MCP `forge_ui_render` tool accept. `forge-sim render` (`src/cli.ts:689-718`) has no `--project` flag either. `forge-sim invoke` sends only `functionKey` and `payload` (`src/cli.ts:394`), although `/api/invoke` takes `moduleKey`, `actionKey` and `context`, so a resolver key that two resolver functions define cannot be told apart from the CLI unless an earlier `forge-sim render` set the active module. Left because it was found during a documentation pass, which changed no source. A fix must first settle how complete the CLI is meant to be next to the MCP server (it also has no commands for queues, LLM mocks, variables, the Object Store or Realtime), then add the flags and pass the fields through the routes.

## `forge-sim logs --level` is advertised and ignored

`forge-sim --help` lists `forge-sim logs [--level x]` (`src/cli.ts:74`), but the `logs` command (`src/cli.ts:776-795`) never reads its arguments and `GET /api/logs` (`src/tools/api.ts:409-412`) has no filter, so `--level error` silently prints every entry. Left because it was found during a documentation pass, which changed no source. A fix either implements the filter (in the CLI, or as a query parameter on the route, using the level names `sim.getLogs()` records) or drops the flag from the usage text, and decides whether an unknown flag on a CLI command should be an error.

## `forge-sim status` always reports `Idle: 0s`, and checking status resets the idle timer

The daemon calls `touch()` at the top of every request (`src/daemon.ts:93`), before the `/` handler computes `idleSeconds` (`:124`), and `getDaemonStatus()` first probes `/api/health` (`src/daemon-client.ts:54`), which touches the clock too. So `forge-sim status` always prints `Idle: 0s`, and every status check restarts the 30-minute idle timeout it reports. Left because it was found during a documentation pass, which changed no source; the docs describe status as showing the timeout rather than the idle time. A fix must decide which routes count as activity (probably neither `/` nor `/api/health`) and compute `idleSeconds` before touching.

## The dev connect banner says only resolvers reach the connected site

`src/dev-command.ts:112` prints "Unmocked product API requests from resolvers hit this site for real." Unmocked calls from the browser preview, triggers, scheduled triggers and consumers go through the same product API layer and reach the site too. The daemon's version of the line (`src/cli.ts:318`) leaves out "from resolvers" and is right. Left because it was found during a documentation pass, which changed no source; `docs/local-development/atlassian-apis.md` corrects it in prose. A fix rewords the line ("from your app") so the doc can drop the correction.

## `sim.webTriggerUrls.deleteUrl()` rejects v2 (`/public/`) URLs that `@forge/api` accepts

`URL_ID_REGEX` in `src/web-trigger-urls.ts:47` matches only `/x1/<id>`, and the file header (`:13-15`) says that mirrors the real package. The installed `@forge/api` matches `/(?:x1|public)/` (`node_modules/@forge/api/out/webTrigger.js:49`), so a direct `sim.webTriggerUrls.deleteUrl(v2Url)` throws "Failed to parse web trigger URL for ID" where Forge deletes the URL. App code is unaffected: the real client parses the id itself and `src/runtime/seam-fetch.ts:386` rebuilds an `/x1/` URL. Left because it was found during a documentation pass, which changed no source. A fix widens the regex and corrects the header.

## The `sim.idle()` timeout message calls every in-flight invocation a resolver

`sim.idle()` throws "N resolver invocation(s) still in flight" (`src/simulator.ts:828-831`), but `pendingInvokeCount` goes up for every `sim.invoke()` whatever the function kind (`:738`) and for `fireWebTrigger()` (`:1196`). A test that times out on a hung web trigger or Rovo action is told to look for a hung resolver. Left because it was found during a documentation pass, which changed no source. A fix rewords the message to "invocation(s)", or tracks the kinds in flight and names them.

## `sim.objectStore.put()` and `download()` claim parity with methods `@forge/object-store` does not have

The JSDoc on `put()` and `download()` (`src/object-store.ts:469`, `:506`) says they are "Kept for parity with @forge/object-store's deprecated put()" (and `download()`), but the installed `@forge/object-store` 2.0.1 (`out/object-store.d.ts`) has neither. They are sim-only seeding helpers, and `seedObject()` (`:743`) is the one that is not deprecated, yet the upgrade warning in `docs/testing/README.md:1100` tells readers to seed with `sim.objectStore.put()`. Left because it was found during a documentation pass, which changed no source. A fix must decide whether to remove `put()` and `download()` (breaking tests that seed with them) or keep them with an accurate deprecation note pointing at `seedObject()`, and change the callout to match.

## `INVOCATION_LIMITS.remote` is never read

`src/simulator.ts:57` declares `remote: 5` ("events delivered to a Forge Remote"), but `remote` is not a `ForgeFunctionType` (`src/function-registry.ts:16-27`) and no call to `invocationBudgetSeconds()` or `checkInvocationTime()` passes it, so the 5-second figure applies to nothing. Left because it was found during a documentation pass, which changed no source. A fix must decide whether to delete the entry or give calls routed to a remote endpoint a timing check, after confirming the limit against Atlassian's Forge Remote reference.

## Source comments that describe removed mechanisms or promise work that has landed

`src/forge-package-versions.ts:1-26` and `:35-40` call `VERIFIED_FORGE_VERSIONS` the versions "each shim was verified against". `src/shims/shim-registry.ts:1-30` describes the loader mapping to `dist/shims/<base>.js` and a vitest alias as live mechanisms, though `vitest.config.ts` has no `@forge/*` alias and `@forge/realtime` and `@forge/llm` now run for real. `src/runtime/seam-registry.ts:30-33` calls the dispatcher "Phase 2" intent and says the environment tsconfig gate "lands with that dispatcher", but `src/runtime/seam-fetch.ts` exists and no tsconfig covers `src/runtime/` (only `tsconfig.bridge-protocol.json` and `tsconfig.bridge-browser.json` exist). `src/auth/standalone-callback-host.ts:9-12` and `:51-55` say the CLI flow "is scoped to a later commit" and that the Tools UI Providers panel comes "in the next commit"; the panel exists. `src/__tests__/helpers/doc-snippets.ts:15` and `src/__tests__/docs-examples/api-examples.test.ts:3` point at a `docs/testing/README.md` section "Doc examples are tested" that the page no longer has. Left because they were found during a documentation pass, which changed no source. A fix rewrites each comment to say what the code does now; for the doc-snippet references it must decide where contributors find the `run=` block convention.

**Update 2026-11-29.** One more: the doc comment on `sim.currentModuleKey` (`src/simulator.ts:134-137`) says it is "set by dev-command when rendering a module", and `src/runtime/forge-runtime.ts:219-220` calls it "what the dev server sets while rendering a module". Nothing in `src/` assigns it. Only tests do (`remotes.test.ts`, `shims.test.ts`, `invocation-identity.test.ts`, `realtime-doc-parity-round2.test.ts`), so it is a test knob, as the comment on its sibling `currentExtension` (`src/simulator.ts:140-146`) already says. Whether `reset()` should clear it has its own entry below.

## The `forge-sim dev` module index uses old names for UI Kit, itself and the Tools UI

The page `forge-sim dev` serves at `/` labels UI Kit modules with a "UIKit" badge (`src/dev-command.ts:869`), is titled "forge-sim — Module Picker" (`:945`), and links to the Tools UI as "Open Dev Tools" (`:958`). The `forge-sim --help` line for `dev` says "live UIKit/Custom UI preview" (`src/cli.ts:58`). The documentation calls these UI Kit, the module index and the Tools UI. Left because it was found during a documentation pass, which changed no source. A fix renames the labels. It must also decide whether the section comments (`src/dev-command.ts:854` and the "Module Picker" headings in four test files) follow, and update `src/__tests__/multi-module-routing.test.ts:377`, which asserts the page contains `UIKit`.

## MCP tool descriptions that misdescribe `forge_invoke`, `forge_reset`, `forge_sim_info` and `forge_llm_mock`

An agent chooses and uses a tool from its description, and four of them are wrong. `forge_invoke` (`src/mcp-server.ts:540`) says "Invoke a resolver function by key" and "Returns the resolver result", while its own `functionKey` parameter (`:542`) correctly says it takes a resolver definition key or a manifest function key of any kind. `forge_reset` (`:1735`) lists what it clears but leaves out the route and GraphQL mocks, the Object Store and the connected site, all of which `sim.reset()` drops (`ProductApi.clear()` in `src/product-api.ts:850-861` empties the mock tables and nulls `realApiAccount`). It says nothing of what survives (ephemeral variables, provider tokens, client secrets, a loaded Anthropic key), and it tells the agent to "Use sim.stop() to shut down the SQL server", which no MCP tool can do. Its reply (`:1740`) says "All state cleared". `docs/ai/mcp.md:128` has the accurate list. `forge_sim_info` (`:345-348`) calls the MCP server's own process "daemon-process" and its failures "stale-daemon symptoms", while the docs reserve "CLI daemon" for the separate process behind the `forge-sim` CLI commands (`docs/ai/mcp.md:11`). `forge_llm_mock` (`:1851-1853`, and the tool list in the header comment at `:42`) says a mock answers the next `chat()` call, but `stream()` takes from the same queue: `SimulatedLlm.stream()` calls `chat()` (`src/llm.ts:243-246`), and the seam sends a streaming request to `sim.llm.chat` too (`src/runtime/seam-fetch.ts:509-517`). Left because it was found during a documentation pass, which changed no source. A fix rewords each description from what the tool does. For `forge_reset` it must decide whether the description lists what survives or points at the docs, and for `forge_sim_info` what to call the process it reports on.

## Credential and connect messages that name the wrong command or claim too much

Four messages in the credential flows mislead. The unmocked-call error (`src/product-api.ts:266-268`) says "the MCP server and daemon with --connect". The documentation's term is the CLI daemon, which connects with `forge-sim deploy --connect`, while the MCP server takes `--connect` or `FORGE_SIM_CONNECT=1`.

The Providers "No client secret" error (`src/tools/api.ts:649`) and the token-exchange warning (`src/external-auth-store.ts:501-504`) tell the user to run `forge-sim auth --provider <key> --secret`. `--secret` only rewords the secret prompt, and when a secret is already stored it asks for nothing (`src/auth/external-auth-command.ts:116-138`), although the header comment (`:9`) says it sets the client secret. A user who runs it to replace a wrong secret is never asked for one.

When dev holds the callback port, `forge-sim auth --provider` stops with "Use the Tools UI Providers panel (…) to add provider credentials" (`src/auth/standalone-callback-host.ts:55-59`). By then the command has already saved any secret it asked for (`src/auth/external-auth-command.ts:116-138`, before `ensureCallbackHost` at `:164`). The panel cannot take a secret, and a secret saved while dev runs leaves Connect disabled until dev restarts (see "A client secret saved while `forge-sim dev` is running needs a restart"). The message names neither the saved secret nor the restart.

`forge-sim auth --clear` and `--clear-all` print "All credentials cleared" (`src/auth/auth-command.ts:143`, `:150`), and the header comment (`:7`) says `--clear` removes all credentials. Without `--local` they empty only `~/.forge-sim/credentials.json` (`clearCredentials` in `src/auth/credentials.ts:235-244`). An app's per-app `.forge-sim/credentials.json`, which a provider authorization creates with a copy of the accounts, keeps its accounts and provider tokens, so that app still connects. `docs/local-development/credentials.md:25` documents the behaviour.

Left because they were found during a documentation pass, which changed no source. A fix rewords each message, and must decide whether `--secret` should replace a stored secret (so the hints mean something) or be dropped from them, whether the callback-host message should tell a just-saved secret apart from one dev already loaded, and whether `--clear` run inside an app directory should also empty that app's per-app file or name the file it emptied and warn about the one left behind.

## A Forge Remote's FIT names a different offline site from the app's context

With no site connected, `RemoteProxy` signs the FIT with `context.siteUrl` `https://sim.atlassian.net` (`src/remote-proxy.ts:211`), while every other offline context reports `https://sim-site.atlassian.net` (`src/context.ts:376`, `:680`, `src/resolver.ts:59`, `getDefaultContext` in `src/simulator.ts:938`, `DEFAULT_SITE` in `src/module-types/descriptors/hosted.ts:19`). The cloud id and account id defaults agree (`sim-cloud-001`, `sim-user-001`); only the site differs. A remote backend that compares the FIT's `siteUrl` with the site the frontend or resolver sends sees two sites in one offline session. `docs/local-development/remotes.md:86` documents the FIT value as it is and changes with a fix. Left because it was found during a documentation pass, which changed no source. A fix must pick one default (the context's, which five places use) and decide whether all of them should read one shared constant so they cannot drift again.

## `loadAuthFromEnv()` loads a stored provider token, then overwrites it from the environment

In step 1 of `loadAuthFromEnv()` (`src/simulator.ts:1478-1492`), a stored provider token is skipped "if not already set by env var", but `envProviderKeys` is still empty at that point: the `FORGE_SIM_PROVIDER_<KEY>_TOKEN` variables are read in step 2 (`:1497-1513`). The guard never fires. The environment token still wins, because step 2 overwrites the stored one, but the sim log records both loads. With a stored `google` token under a temp `HOME` and `FORGE_SIM_PROVIDER_GOOGLE_TOKEN` set, `result.providers` is `['google']`, the token in use is the environment's, and the log shows "Loaded 3p token (.forge-sim): google" followed by "Loaded 3p token (env): google". Step 3 (`:1515-1538`, the env-PAT branch) runs after step 2, so its identical guard works. Left because it was found during a documentation pass, which changed no source. A fix must decide whether to read the environment tokens before step 1, which makes the guard real and logs one line per provider, or to drop the guard and say in a comment that step 2 overrides.

## `sim.reset()` keeps `sim.currentModuleKey` and `sim.currentExtension`

`reset()` (`src/simulator.ts:1656-1688`) clears every store and registry, the sticky `setContext()` overrides included, but not these two test knobs, so a value one test sets survives the next test's `reset()`. While `currentModuleKey` is set it wins over the rendered module for every headless frontend call (`activeModuleKey` in `src/bridge/hosts/headless.ts:105-108`), a rendered module's `invoke()` included, and it is the module an invocation that names none is attributed to (`src/simulator.ts:690`, `src/runtime/forge-runtime.ts:223`). `currentExtension` wins over the render's placement the same way (`src/bridge/hosts/headless.ts:118`). `docs/reference/api.md:491` documents this and tells tests to unset both. Left because it was found during a documentation pass, which changed no source. A fix must decide whether `reset()` (and `sim.ui.reset()`) should clear them as it clears the sticky context, or whether they stay set by design and the docs keep the warning.

## A UI Kit frontend is not built at deploy, so a broken one deploys clean

`sim.deploy()` bundles the backend and reports a build failure in `errors[]`, but a UI Kit resource is only resolved to a file: it is bundled by the first `sim.ui.render()` of its module. A frontend with a syntax error or an import of an uninstalled package therefore deploys with `errors: []` and its key in `loadedResources`, and fails only when rendered, with esbuild's message and without the "declare and install it (npm install)" hint a backend build error carries. `forge deploy` builds every resource and fails on any webpack error (`@forge/bundler/out/webpack.js`). `docs/testing/README.md` (Prerequisites) says so and tells tests to render each module. Left because building every frontend at deploy adds a bundle per resource to every deploy, in suites that deploy once per test. A fix must decide whether to build at deploy always, behind an option, or only to add the install hint to the render-time error.

## A half-configured `app.package` deploys

`app.package.path` without `bundler: manual@2026` deploys as a source app with no warning, and `bundler: manual@2026` without `path` deploys when the sources happen to load (and otherwise fails with load errors that never mention `path`). `forge deploy` refuses both (`@forge/bundler/out/runtime.js:71` and `:125`; texts `manualBundlerPathRequired` and `packagePathOnlySupportedForManualBundler` in `out/text.js`). Left because it was found in a final pre-release pass. A fix adds the two checks to `src/manifest.ts` as error-level findings with Forge's wording.

## `forge-sim dev` says "No UI modules found" when a manual-packaged frontend is not built

With a manifest whose UI module names a resource directory that does not exist yet (a manual-packaged frontend before its first build), `forge-sim dev` exits with "No UI modules found / Your manifest needs a module with a resource" (`src/dev-command.ts:1450`). The manifest has the module; the build output is missing, which `sim.deploy()` reports correctly. A missing backend output directory does not stop dev. Left because it was found in a final pre-release pass. A fix must decide whether dev exits naming the missing directory or starts and waits for the build, as it does for the backend.

## A handler's relative file path resolves against the host's working directory

A function that reads a packaged file with a relative path, as Atlassian's manifest reference shows (`readFileSync('./file.txt')` under "Reading packaged files"), gets `ENOENT` unless the test runner or `forge-sim dev` happens to run from the directory the file is in: handlers run in the host process, whose working directory forge-sim does not change. A `__dirname`-relative path works. Left because changing a process-wide working directory around each invocation affects everything else in the process (the test runner included). A fix must decide between documenting `__dirname`, and switching the working directory for the length of an invocation.

## Handler and resource files whose names start with `__` are accepted

The packaging standard reserves names starting with `__` (they "cannot be used by handlers" and "cannot appear in the output directory"). A manual-packaged handler `triggers/__web.run` and a `__x.js` in a frontend directory both deploy and run with no warning. What Forge does with one is not known: no check for it was found in `@forge/manifest` or `@forge/lint`. Left for that reason. A fix is a deploy warning citing the standard.

## A redeploy in `forge-sim dev` has a short window in which invokes find no resolver

`beginDeployEpoch()` (`src/resolver.ts:148`) clears the dispatch closures before the new handler modules are imported (`src/deployer.ts:1036`), so an invoke that lands between the two fails with `No resolver defined for "<key>". Available: none`. The window measured about 25 ms per save (140 ms on the first). A page that loads inside it shows the app's error state until reloaded. Left because it is rare in practice: thirty saves with a page open hit it zero times. A fix swaps the dispatchers in after the imports succeed, which must keep a failed redeploy serving the previous version.

## `sim.fireTrigger()` hands the handler the caller's payload object

An invoke payload is delivered as JSON (`wireInvokePayload` in `src/simulator.ts`), but a trigger's `data` is spread into the event the handler receives, so nested objects are the caller's own and a non-JSON value such as a `Date` arrives live. On Forge an event payload is JSON. Left because a trigger payload is written by the test as the JSON it stands for, and no app-visible difference was shown. A fix applies the same serialization in `triggerEventPayload`.

## `requestJira({ path, contextAri })` from the frontend ignores `contextAri`

Since `@forge/bridge` 7.3.0, `requestJira` and `requestConfluence` accept a target object, and the `fetch` frame then carries a `contextAri` beside `restPath` (`node_modules/@forge/bridge/out/fetch/fetch.js:86-103`). `BridgeHost.fetchProduct(product, restPath, init)` (`src/bridge/protocol/host.ts`) has no parameter for it, so both hosts send the request to the one simulated site whatever the ARI names. On Forge an app installed in a unit uses it to pick one of several connected product contexts. Left because the simulator has a single site per product and no model of a unit. A fix must decide whether a `contextAri` that does not match the simulated site is refused, or whether mocks can be registered per context.
