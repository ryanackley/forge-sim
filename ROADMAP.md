# forge-sim Roadmap

> **If it works in forge-sim, it should work in Forge. If it wouldn't work in Forge, it shouldn't work in forge-sim.**

## Architecture overview

```
┌──────────────────────────────────────────────┐
│            Forge Sim Tools (/__tools/)        │
│  ┌────┬───┬───┬──────┬─────────┬──────────┐  │
│  │Logs│KVS│SQL│Events│Providers│TypeScript│  │
│  └────┴───┴───┴──────┴─────────┴──────────┘  │
├──────────────────────────────────────────────┤
│  App Preview (:5173)      │  Proxy Mode      │
│  Vite + Atlaskit render   │  --proxy <url>   │
│  UIKit 2 / Custom UI      │  Any bundler     │
├──────────────────────────────────────────────┤
│         Bridge RPC (:5174 WebSocket)         │
├──────────────────────────────────────────────┤
│              forge-sim core                   │
│  ┌─────┬─────┬─────┬──────┬────────┬──────┐ │
│  │ KVS │ SQL │Queue│Remote│ProdAPI │ FIT  │ │
│  │     │     │     │Proxy │mock+real│ JWT  │ │
│  └─────┴─────┴─────┴──────┴────────┴──────┘ │
│  ┌──────────┬────────────┬─────────────────┐ │
│  │ Entity   │ Module     │ Function        │ │
│  │ Store    │ Routing    │ Registry        │ │
│  └──────────┴────────────┴─────────────────┘ │
│         .forge-sim/ (persistent)              │
│    credentials │ state │ config               │
└──────────────────────────────────────────────┘
```

## Current focus

Status as of 2026-10-08: v0.1.19 on npm, 2,732 tests, 41 MCP tools. The simulator is in maintenance plus planned feature releases. The changelog watcher (`forge-changelog-watch` cron) files an `upstream-changelog` issue for every Atlassian Forge changelog entry that touches a simulated surface; those issues are the parity backlog and are triaged into the releases below.

Guiding property for every release: **determinism**. Same inputs, same outputs, no credentials and no Docker required for the common case.

### 0.2 Platform catch-up (4 to 6 weeks)

Close the gap between what Forge shipped since July and what the simulator accepts. Gate: the contract test suite (#10) and the tests that re-derive the seam, bridge command and module-type tables check the sim against the installed `@forge/*` packages, so drift is caught automatically instead of by memory.

- ~~Contract tests against real `@forge/*` package typings (#10). First, because it gates everything else.~~ **Done.** Working rule: drift the suite flags is fixed as soon as the step that surfaced it completes (not mid-step, not deferred to a later batch) — allowlist entries are for deliberate deviations only.
- ~~Investigate supporting manually packaged apps that **bundle** `@forge/*` into their backend output.~~ **Decided and done** (backend bare-seam migration, Phases 0–2): the wire protocols behind `@forge/events`, `@forge/object-store`, `@forge/llm` and `@forge/realtime` are now routed at the `__forge_fetch__` seam (`src/runtime/seam-fetch.ts`), with the "no contract test" objection answered by deriving the descriptor registry from the installed packages on every CI run (`src/runtime/seam-registry.ts` + `runtime-seam.test.ts`, pinned to `VERIFIED_FORGE_VERSIONS`) and by `seam-fetch.test.ts` driving the REAL packages through the seam. Bundled backends now behave like unbundled ones; `--external:@forge/*` remains a fine optimization but is no longer required. Phase 3 (flip the backend shims to the real packages one at a time) is done too; no backend shim remains. Findings: `docs/reference/bundled-forge-packages.md`.
- `rovo:mcp` (#46, #25) and `rovo:skill` (#44) modules: parse, validate references, invoke an action as an external MCP client.
- New dashboard modules GA and legacy dashboard deprecation (#37, #38); global full page (#20); `jira:fullPage` and `confluence:fullPage` deprecation (#23); Confluence static macros (#48); Jira page display conditions (#42).
- Small parity items: invocation limits (#31), LLM TPM limit (#45), ~~Opus 5 in `@forge/llm` (#21)~~ (done), bridge invoke metadata (#24), browser storage manifest key (#22), Object Store `currentVersion` deprecation (#17), Bitbucket PR `changes` field (#35), bulk-edit custom field context (#32), `migratedFrom` (#34), regional remote URLs (#49), refreshed labelling (#50).
- ~~`@forge/react` component sync automation (#3).~~ **Done.** Apps run the real `@forge/react`, so there is no export list to sync; `src/__tests__/renderer-component-map.test.ts` checks the renderer's component map against the installed package.
- ~~Maintenance: stale-daemon self-detection in the MCP server, runtime-mismatch warning dedupe, `resolver.define` overwrite warning noise on reset+deploy.~~ **Done.**
- Watch only: Container services developer preview (#19), User Impersonation RFC-149 (#43), dashboard filters EAP.
- Validation exception for loopback remote URLs. The upstream `@forge/manifest` validator rejects a `localhost` / `127.0.0.1` remote `baseUrl` once it is referenced from `permissions.external.fetch.backend`, and we run that validator unmodified, so there is no supported way to point a remote at a local server from the manifest. Production parity is right for a real deploy but wrong for the local loop that is this tool's whole purpose: the OAuth e2e had to declare public hostnames and rewrite `baseUrl` on the parsed manifest after validation. Decide the shape (an explicit sim-side allowance for loopback hosts, or a per-remote dev override surfaced in the deploy log) and make sure the deploy advisory still says the manifest would be rejected by real Forge as written.

### 0.3 Graph and agents (3 to 4 weeks)

Forge apps are becoming agent surfaces. The simulator should be the place you test that before deploying.

- Teamwork Graph shim (#47): `requestTeamworkGraph` on `@forge/bridge` (the `@forge/api` call is already answered by `forge_mock_graphql` / `sim.mockGraphQL`), `read:graph:jira` / `read:graph:confluence` scope validation, a canned fixture graph (work items, sprints, pages, teams, external PRs and deployments) routed through `forge_mock_graphql`. Note: the API is EAP as of 2026-10-07; the shim is built against the documented Cypher-in-GraphQL shape and must be re-verified when Atlassian publishes Preview.
- Local MCP bridge: expose an app's declared `rovo:mcp` tools as a real MCP server on localhost so Claude Desktop, Cursor, or Codex can call a Forge app before it is deployed. Tool invocations run through the same simulator the Tools UI inspects.
- `@forge/llm`: ~~current model list~~ (done), 500k TPM limit, rate-limit error shapes.

### 0.4 Interop and determinism (3 to 4 weeks)

- **Record/replay (cassettes).** Priority chain becomes: property routes, mock routes, cassette, real API, record. Record mode captures every request that falls through the mocks while connected with a PAT into `.forge-sim/cassettes/<name>.json`; replay mode answers from the cassette with no credentials and returns the existing 501 contract (naming the cassette and key) on a miss; auto mode replays when present and records when not (never the CI default). Matching key is method plus path plus query, with a body hash for non-GET and a per-cassette `matchOn` to ignore cache-buster params. A cassette is an ordered sequence, not a map: repeated keys are consumed in order so GET, PUT, GET replays honestly. Redaction is mandatory: strip auth headers and cookies at record time; tokenize account IDs, emails, display names, and site hostnames consistently across the cassette; `cassette scrub` re-cleans old files. Kept response headers are an allowlist (`content-type`, `x-ratelimit-*`, `retry-after`, `link`). Cassette bodies are validated against the OpenAPI spec per route so neither mocks nor the spec can drift unnoticed. `cassette diff` re-records to a temp file and reports shape changes. Surfaces: CLI flags on `dev`, `createSimulator({ cassette })`, MCP tools (`forge_cassette_record`, `forge_cassette_replay`, `forge_cassette_list`, `forge_cassette_scrub`), and a record button in a new Tools UI mock panel. The docs sample app and fixture tests move to cassettes so a fresh clone runs without an Atlassian account.
- **RFC-148 alignment.** Atlassian's Docker-backed local storage prototype becomes the reference for KVS, Custom Entity, Secret Store, and SQL semantics. Build a differential suite that runs the same operations against both, fix the simulator where it disagrees, file upstream where the emulator is wrong. Adopt the `seed --kvs <json>` and `seed --sql <sql>` file formats so seed data moves between `forge tunnel --local-storage` and `forge-sim dev`. Stretch: a `--storage=atlassian-emulator` backend so the simulator can run on their storage while owning modules, renderer, triggers, product API, and cassettes.
- **Playwright story for Custom UI (#8).** A `forge-sim/test` helper boots the dev server in-process on a free port, opens a module with context (`openModule('issue-panel', { issueKey })`), routes bridge `invoke` calls to the same simulator instance the test can inspect, and tears down cleanly. Resolve or properly document the headless Atlaskit-in-iframe `ERR_INSUFFICIENT_RESOURCES` failure instead of tagging tests `@headed`.
- Consumer-install e2e (#2) and richer context mocking (#7) ride along.

### Forge Realtime

Shim shipped and scoping fixed in v0.1.19 (#11); the real `@forge/realtime` has since replaced the shim, running against the `__forge_fetch__` seam. Production wire format is still Atlassian preview; network-layer parity waits for GA.

## Recently shipped

For the full history, see `git log`. Highlights of the last few weeks:

- **Bridge consolidation (0.2)** — one protocol (`src/bridge/protocol`, 56 commands re-derived from the installed `@forge/bridge`, `@forge/react` and the three product bridges) behind two hosts (headless in-process; browser bundled to `dist/bridge.js`, served at `/__forge/bridge.js`). The `@forge/bridge` Vite alias, the inline Custom UI bridge script, the UI Kit shim's command switch, and both renderer mirrors (channel-key, command table) are gone; every surface runs the real client. Fixed along the way: `requestRemote`/`invokeRemote`/header framing for prebuilt bundles, modal frame detection, `?context=` decoding, Custom UI modals and realtime subscribe, and i18n in dev mode (translations were never loaded; the shim called RPCs that did not exist). The e2e harness now allocates free ports and reports dev-server exits; Playwright suites are green and consolidated.
- **`route()` parity — BREAKING (0.2)** — `route`/`routeFromAbsolute`/`assumeTrustedRoute` now serve the real `@forge/api` implementation (mode-aware escaping: path segments reject traversal shapes instead of being encoded; query segments encode). `requestJira`/`requestConfluence`/`requestBitbucket` reject plain-string paths exactly like real Forge; `fetch` keeps accepting string-or-Route (also the real policy). The sim-only string-returning `route` export from `'forge-sim'` is removed — import `route` from `'@forge/api'`. Code these throws break was already broken in production; the sim now surfaces it first.
- **Manual packaging (`bundler: manual@2026`)** (#40) — `app.package` + prebuilt UI resources with entry maps; handlers and bundles load as-is (CJS, `__dirname` data files, wasm). Adversarially tested against real builds from esbuild, Vite, webpack, Rspack, Rollup and Parcel: headless `document.currentScript` for webpack/Rspack `publicPath: 'auto'`, every entry-HTML module script executed in document order (Parcel multi-entry, unquoted attributes), dev-server serving of sibling chunks/CSS plus stylesheet and importmap carry-over, and inlined `@forge/resolver` dispatch. Backends that bundle `@forge/*` run too, against the `__forge_fetch__` / `__forge_runtime__` seams
- **Upstream `@forge/manifest` types adopted** — `ForgeManifest` is now `ManifestSchema`; manifest-shape drift surfaces at compile time on package bumps
- **Dark / light / auto color mode** in the renderer (real-Forge `?theme=` contract)
- **Tools UI parity in `--proxy` mode** — full WebSocket log streaming + type-error broadcasts
- **`@forge/llm`** with Claude 4.5 / 4.6 / 4.7 / 4.8 / 5 + `forge-sim auth --llm`
- **`@forge/realtime`** — channel pub/sub, scoped + global publishes
- **Mock routes** via CLI / MCP / HTTP
- **Trigger event templates** — 143 typed events across Confluence, Jira, Jira Software, App Lifecycle
- **`appEvents.publish()`** — custom app event pub/sub
- **Custom Fields** (`jira:customField` / `customFieldType`) with view/edit/viewSubmit
- **Workflow modules** (validator / condition / postFunction)
- **Rovo Actions** (`action` module) + Command Palette (`jira:command`)
- **Web Triggers** — `/__trigger/<key>` HTTP endpoints with CORS
- **Background scripts** — `issueView`, `dashboard`, `globalBackgroundScript` via postMessage
- **Universal `--proxy` mode** — works with any bundler (forgebuilder uses this)
- **Real API proxy** (PAT + OAuth, mock-first with real fallback)
- **Forge Remotes** (FIT JWT + JWKS endpoint)
- **Per-function-type invocation timeouts** (resolver 25s, trigger 55s, scheduled/consumer up to 900s)
- **TypeScript type checking** integrated into dev workflow
- **General hardening pass** — silent-failure audit, manifest edge cases, error handling, e2e dev server tests, renderer integration tests

## Completed (foundational)

### Core simulator
- KVS, SQL (real MySQL), Queues, Entity Store, Secrets — all but Queues persistent under `forge-sim dev`, all but Secrets MCP-introspectable
- `.forge-sim/state/` directory: `entities.json` + `object-store.json` + `web-triggers.json` + `sql.dump`, auto-save / restore, `--clean` flag

### UIKit 2 renderer
- 89/89 components mapped to real Atlaskit (charts via Recharts)
- Dual-mode: browser (CDT-debuggable) + server (MCP/AI-driven)
- Live preview via WebSocket dev server
- Dark / light / auto color mode

### Custom UI support
- Auto-detects from manifest, serves resource directory via Vite OR proxies external dev server
- Real `@forge/bridge` against the served browser bridge (`/__forge/bridge.js`); no shim injection
- `invoke()`, `view.getContext()`, `requestJira()` all routed through simulator

### Tools UI (`/__tools/`)
- KVS browser, SQL runner, log streaming, event firing, mock routes (HTTP API, no panel)
- Served by Vite middleware AND by proxy mode (full parity)

### Credentials + real API
- PAT (Basic auth) + OAuth 2.0 (3LO) + LLM API key
- `forge-sim auth` CLI
- Real API proxy: mock routes priority, real API fallback
- OAuth token refresh
- External auth providers (`asUser().withProvider()`)

## Test suite

<!-- BEGIN:STATS -->
**2,832 tests** across **152** test files
(2,666 core / 145 files
+ 166 renderer / 7 files)

**41 MCP tools** + **4 resources**
<!-- END:STATS -->

> The block above is auto-generated by `npm run docs:stats`. Run after adding tests or MCP tools.

Coverage spans simulator core, remotes, module routing, bridge invoke routing, proxy server, modal bridge, multi-module routing, deployer, manifest parser + edge cases, KVS, SQL, queues, entity store, product API mock + real, custom fields, workflow modules, Rovo actions, web triggers, background scripts, persistence, dev server e2e, and visual snapshots.

## Three dev modes

| Scenario | Command | What happens |
|----------|---------|--------------|
| UIKit app | `forge-sim dev` | Vite renders Atlaskit components from ForgeDoc |
| Custom UI (simple) | `forge-sim dev` | Vite serves resource directory, injects bridge |
| Custom UI (own dev server) | `forge-sim dev --proxy <url>` | Proxies external server, injects bridge, full Tools UI |
