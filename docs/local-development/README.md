# Local development

Run an unmodified Forge app for development that is completely local to your machine with `forge-sim dev`. It serves your UIKit and Custom UI modules and simulates the backend services (functions, queues, consumers, SQL, KVS).

Iterate faster by not having to deploy to Atlassian's servers to test every change.

```bash
cd /path/to/forge/app
forge-sim dev
```

For the full command and its flags (module selection, context injection, ports, `--clean`, theme), see the [CLI reference](../reference/cli.md#forge-sim-dev).

> **Install warnings are safe to ignore.** On `npm install -g forge-sim`, npm prints Atlaskit peer-dependency conflicts (`@atlaskit/analytics-next-stable-react-context` and `react-scrolllock` still declare React 16) and, on npm 11.6+, skips two postinstall scripts. Neither script needs to run: esbuild ships its native binary as an optional dependency resolved at runtime, and iframe-resizer's script is only a funding notice.

## Running the dev server

Starting `forge-sim dev` opens a browser tab with the **module index**, every UI module declared in your manifest, with its type and title:

![Module index — every UI module in the manifest, ready to render](../media/dev-module-index.png)

Click a module to render it outside of Atlassian products, with the module's Forge context simulated (issue, project, space; injectable via CLI flags). UIKit modules render through real Atlaskit components, backed by your real resolvers running against the simulated backend. Edits hot-reload, and Chrome DevTools debugs your actual source:

![A UIKit module rendering live: real Atlaskit components, real resolver data](../media/dev-uikit-module.png)

The example above works end-to-end locally: The UIKit interface renders AtlasKit components, the Add buttons push events onto Forge queues, consumers process them, and the board re-renders from KVS. The full async loop, locally.

The **dev tools UI** at `http://localhost:5173/__tools/` is a window into the simulated backend. The log viewer below shows that same app booting: queue consumers registering, resolvers invoked with payloads and return values, and the app's own `console.log` output captured inline. Other tabs give you a KVS browser, SQL console, event trigger panel, OAuth provider connections, and TypeScript diagnostics:

![Dev tools — consumer registrations, resolver invocations, and captured console output](../media/dev-tools-logs.png)

See [Dev tools UI](./dev-tools.md) for the full walkthrough.

## The ⚙️ gear menu: preview width, color mode, and acting user

Every rendered UIKit module gets a small **`⚙️ forge-sim`** button pinned to the bottom-right corner. Click it to open the render settings popover. It's dev-only chrome: not part of your app, and it never appears in a real Forge render.

### Color mode

Switch between **Light**, **Dark**, and **Auto**. Auto follows your OS `prefers-color-scheme` setting (the button shows which mode it currently resolves to). This drives Atlaskit's real theming machinery (the correct theme stylesheet is loaded and every design token flips), so your module renders exactly as it would in Jira or Confluence with the user's theme set to dark. Great for catching hardcoded colors that ignore design tokens.

The choice persists across restarts (stored in browser `localStorage`) and applies to all modules. It is also what the app sees as the host's theme: `useTheme()` and `view.getContext().theme` report it, and switching it fires the real `FORGE_CORE_THEME_CHANGED` event in every open module, the way a user changing their Atlassian theme does.

> Custom UI modules theme differently: real Forge passes `?theme=dark|light` on the iframe URL, and forge-sim matches that contract (without the query string a Custom UI page follows the gear's mode, then the OS preference); see [Theme in the CLI reference](../reference/cli.md#theme-dark--light).

### Preview width

Forge modules render at very different widths depending on where they live in the product: an issue panel gets a narrow column while a global page gets most of the viewport. The width presets mirror the real surface widths:

| Preset | Width | Matches |
|--------|-------|---------|
| **Narrow** | ~700px | Issue panels, modals |
| **Standard** | ~900px | Full-page apps |
| **Wide** | ~1280px | Global / project pages |
| **Full width** | 100% | Dashboards, edge cases |
| **Custom** | your call | Pixel input (200–4000) |

forge-sim picks a sensible default from the module's type (`jira:issuePanel` starts narrow, `jira:globalPage` starts wide, `jira:dashboardGadget` starts full) and marks that preset with a **• module default** badge in the menu. Override it freely; your choice is remembered **per module**, so your issue panel and your admin page each keep their own width.

The popover footer shows the detected module type so you can confirm which default applied.

### Acting user

The **Acting as** dropdown changes who your app thinks is looking at it. Pick a user and forge-sim overrides two things at once: the `accountId` in your resolver's `context`, and the current-user identity route (`` requestJira(route`/rest/api/3/myself`) `` and the Confluence current-user endpoint). So both ways an app can ask "who am I", the resolver context and a `/myself` call, agree on the same person. This is how you exercise per-user state (a "you already voted" flag, permission-gated UI, assignee filters) without deploying or juggling logins.

The dropdown is mode-aware:

- **Offline** (no site connected): you get a seeded roster of five people (a lead, two engineers, a designer, a PM) with stable fake `accountId`s. This is forge-sim's no-cloud path: real identities to switch between with nothing to connect to.
- **Connected** (a PAT-linked site, see [Talking to Atlassian APIs](./atlassian-apis.md)): the dropdown searches **real users** on your site live, so you switch between real people with real `accountId`s and never leak a fake id into a call that hits the real API.

Precedence, highest first: an app's own `/myself` mock always wins, then the acting-user override, then the real API, then the seeded default. That ordering means switching users visibly changes identity even in connected mode, while a mock you set on purpose is never clobbered.

Switching triggers a page reload (your app owns its own `invoke` calls in mount effects, so a reload is the clean way to re-run them as the new user). The choice lasts for the life of the dev server; a restart resets to the default user.

## Custom UI and proxy mode

Custom UI pages that are already bundled and referenced in your manifest work out of the box; forge-sim serves them with `window.__bridge` installed ahead of your code, which the real `@forge/bridge` inside your bundle talks to.

While developing, you'll usually run your Custom UI through its own webpack/Vite/Parcel dev server so you get hot reload. Point forge-sim at it with `--proxy`:

```bash
# Start your dev server as usual
cd my-custom-ui-app && npm start  # → http://localhost:3000

# In another terminal, proxy it through forge-sim
forge-sim dev --proxy http://localhost:3000
```

forge-sim sits in front of your dev server and hosts it in an iframe with `window.__bridge` provided, so your real `@forge/bridge` works and HMR and Chrome DevTools keep working.

*🎬 Demo video placeholder — proxy mode: Vite dev server running, `forge-sim dev --proxy`, Custom UI inside the simulated Forge frame with HMR.*

<!-- TODO(demo): record proxy-mode demo and replace the line above. To embed on GitHub, edit this file on github.com and drag the .mp4/.mov in. -->

## Manual packaging (`bundler: manual@2026`)

Apps on [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) run in dev mode with the same semantics as `forge tunnel`: forge-sim loads your **built output** (from `app.package.path` and manual resource dirs), not your sources, so you run your own compiler alongside it — typically in watch mode:

```bash
tsc --watch          # or: vite build --watch
# in another terminal
forge-sim dev
```

What to expect:

- **Backend**: editing files under `app.package.path` hot-redeploys your functions, same as source mode. Code loads as-is — compiled CommonJS, `__dirname` data files, and `.wasm` imports all behave like production.
- **Frontend**: a rebuild that renames hashed bundles (Vite's default) is picked up automatically — forge-sim re-reads the entry HTML and reloads connected browsers onto the new bundle. Sibling assets of a prebuilt UI Kit bundle (webpack/Parcel chunks, hashed CSS, images) are served from the resource dir under `/module/<key>/`, and `<link rel="stylesheet">` / `<script type="importmap">` tags from your entry HTML are carried into the served page — a CSS-only rebuild (new stylesheet hash) also triggers the reload.
- **No TypeScript watcher**: the Tools UI type-error panel is off for manual-packaged apps, matching the real CLI ("Forge CLI does not process the code to upload"). Your own compiler owns type errors.
- UI Kit vs Custom UI for a prebuilt resource is decided by the module's `render: native` flag, since built bundles can't be sniffed. Keep asset paths **relative** (`base: './'` in Vite) — forge-sim warns if an entry script src is absolute, because real Forge serves resources from a nested path where absolute URLs 404.
- Every `<script type="module">` in the entry HTML runs, in document order — so multi-bundle output (e.g. Parcel's shared-bundle-then-entry layout) works as-is, and webpack/Rspack's `publicPath: 'auto'` resolves against the bundle's own directory in headless renders.

### `@forge/*` in your backend build: inlined or external, both work

Your build can inline `@forge/*` into the output or mark them external — forge-sim runs both layouts, because nothing connects at import time. Every real `@forge/*` backend package talks to the runtime through the two globals Forge itself injects (`global.__forge_fetch__` and `global.__forge_runtime__`), and forge-sim installs those same seams. They survive bundling: an inlined `@forge/kvs` calls the same global a `node_modules` one does.

```bash
# Smallest package: inline everything — no node_modules needed in the upload
esbuild src/index.js --bundle --platform=node

# Or keep @forge/* external — then node_modules must ship INSIDE the package
# (real Forge doesn't run npm install on a manually packaged app):
esbuild src/index.js --bundle --platform=node --external:@forge/*
npm install --omit=dev --prefix dist
```

Real Forge accepts both layouts too, so this is not a sim-only liberty — and inlining spares you copying a `node_modules` tree into the package directory. forge-sim enforces the upload boundary: a `require` from inside `app.package.path` that resolves to a `node_modules` outside it (at the app root, say) fails with "Cannot find module", because Forge would not have that file either.

`@forge/resolver` is the one package forge-sim shims rather than runs. An **external** import is routed to the shim by the loader hooks; an **inlined** resolver is recognized at deploy by its dispatch shape (real Forge supports inlined resolvers, so the deployer must too). Either way `invoke()` reaches your resolver definitions.

For the frontend there is nothing to decide: a UI resource is *always* built output — raw JSX can't run in a browser — so a prebuilt UI Kit or Custom UI resource has `@forge/react` and `@forge/bridge` inlined by necessity. Those packages talk to the simulator through the `window.__bridge` protocol, which forge-sim implements completely.

### Per-bundler notes

Gathered from running real builds of the same app through each bundler. Nothing here is forge-sim-specific plumbing — these are the traps that cost time.

- **webpack / Rspack — the `type: module` interop trap.** With `"type": "module"` in `package.json`, webpack treats `.js` config and output as ESM, and a backend built that way can end up emitting `export` statements while your handler files still `require()` each other. Forge's handler resolution follows Node's rules, so the mismatch surfaces as "handler not found" or "Cannot use import statement outside a module" rather than anything pointing at the bundler. Pick one convention per package and keep the output's extension consistent with it (`.cjs` for CommonJS output under `"type": "module"`).
- **webpack / Rspack — `publicPath: 'auto'` needs no special handling.** It reads `document.currentScript` at module eval; forge-sim's headless renderer provides that, so default builds work (and chunk runtime is always present, because `@forge/bridge` dynamically imports `iframe-resizer`).
- **Parcel — the main-field papercut.** Parcel reads `main` from `package.json` as its default output target, so a Forge app whose `main` points at a *source* file (or is absent) gets output written somewhere unexpected — often over your sources. Set `targets` explicitly, or point `main` at the built file inside `app.package.path`.
- **Parcel — production builds emit unquoted HTML attributes.** Supported: forge-sim parses the entry HTML tag-by-tag, quotes or not.
- **Parcel — multi-entry output lists the shared bundle first.** Supported: every `<script type="module">` in the entry HTML runs, in document order.
- **esbuild — the smoothest path.** iife/esm, code splitting, dynamic imports, and minified rebuilds all work, including live re-resolution of renamed hashes in dev.
- **Rollup — `manualChunks` works**; remember `@rollup/plugin-replace` for anything reading `process.env` in frontend code (real browsers have no `process`; see the parity boundary below).

#### Known gap: Parcel importmap-based dynamic imports

Parcel can emit `<script type="importmap">` and have bundles resolve dynamic imports through it. In **dev mode** that importmap is carried into the served page, so the browser honors it. In **headless rendering** (`sim.ui.render` / `waitForContent`) it is not: Node resolves the bundle's imports itself and has no notion of an HTML importmap, so a dynamic import routed through one fails to resolve. Test those modules via `forge-sim dev` in a browser, or configure Parcel to emit relative specifiers. Tracked for 0.2+.

#### Parity boundary: Node-only globals in headless rendering

Headless rendering executes frontend code in **Node**, not a browser. So `process`, `__filename`, `Buffer`, `require`, and `node:*` imports all resolve in `sim.ui.render()` and would fail in a real Forge iframe. forge-sim does not try to detect this class of mistake: it is unbounded, and screening one member of it (say, bare `process.env`) while the rest sail through would be false reassurance. `forge-sim dev` runs your code in an actual browser — that is the check. The parity guarantee covers the **Forge APIs** forge-sim implements, not the absence of the Node runtime.

Background and measurements: [`docs/reference/bundled-forge-packages.md`](../reference/bundled-forge-packages.md).

## Atlassian, third party APIs, and remotes

Real apps integrate with things: Atlassian's own APIs, third-party services, your own backend. forge-sim supports all three:

- **[Talking to Atlassian APIs](./atlassian-apis.md)** — connect your real site with a PAT so `requestJira()` / `requestConfluence()` / `requestBitbucket()` return live data.
- **[Talking to third-party APIs](./third-party-apis.md)** — `asUser().withProvider()` OAuth against Google, GitHub, Slack, …: manual tokens or the full live OAuth flow.
- **[Talking to your remote backend](./remotes.md)** — Forge Remotes.

Credential plumbing shared by all three (account management, storage locations, CI environment variables, the LLM key) lives in the [Credentials](./credentials.md) appendix.

## File-based mocks: `.forge-sim/mocks.json`

Without a connected real site, unmocked product API calls return a `501`. You can register mocks at runtime from the dev tools UI or its HTTP API, but anything that runs **during boot** (deploy-time scheduled triggers, resolver warm-up paths) executes before you get the chance. For those, put mocks in a file and `forge-sim dev` applies them *before* the initial deploy. The file is read **only by `forge-sim dev`**: the CLI daemon (`forge-sim deploy`, even with `--connect`) and the MCP server ignore it, so register their mocks with `forge-sim mock routes` / `forge_mock_routes`.

```json
// <your-app>/.forge-sim/mocks.json
{
  "jira": {
    "GET /rest/api/3/myself": { "accountId": "abc-123" },
    "PUT /rest/api/3/issue/FAIL-1": {
      "__forgeSimMockResponse": true,
      "status": 500,
      "body": { "error": "rate limited" }
    }
  },
  "graphql": {
    "GetIssue": { "data": { "issue": { "key": "TEST-1" } } }
  }
}
```

- **Top-level keys** are product names (`jira`, `confluence`, `bitbucket`, or a remote key from your manifest); values are route maps in the same shape as the runtime mock APIs. Route keys are `"METHOD /path"` (method defaults to `GET`); path matching is prefix-based.
- A **bare JSON object** value is returned as a `200` response body. Use the tagged `{ "__forgeSimMockResponse": true, "status": ..., "body": ..., "headers": ... }` shape to control status and headers.
- The reserved key **`graphql`** maps GraphQL operation names to response bodies (`"*"` is a catch-all).
- The file is **hot-reloaded** on save. Reloads *merge* into the live mock tables (same semantics as every other mock call), so editing a route's value takes effect immediately — but *deleting* a route from the file doesn't un-mock it until the dev server restarts.
- JSON can't express function-valued (per-request) handlers; for dynamic responses use the [programmatic API](../testing/) in tests.
- When a real account is connected (`forge-sim dev` connects by default; `--offline` to skip), mocked routes always win over passthrough, whatever status they return — the file is an easy way to pin specific `jira`/`confluence`/`bitbucket` calls local while everything else hits your real site. For a remote key, mocking any route makes every other path on that key answer `404 "No mock route matched"` instead of reaching the remote.
- A Tools-API reset (`POST /__tools/api/reset`, or a resetting `/__tools/api/deploy`) re-applies this file before the dev server reconnects, so its routes never go unmocked while connected.

## App environment variables

Forge apps read configuration from `process.env` (set in production via `forge variables set`). forge-sim injects variables **at deploy time, before handler modules load**, from two sources:

- **`<your-app>/.forge-sim/variables.json`** — re-read at every deploy (including hot-redeploys in dev mode):

  ```json
  {
    "MY_KEY": "value",
    "SECRET": { "value": "s3cret", "encrypt": true }
  }
  ```

- **Host environment variables prefixed `FORGE_USER_VAR_`** — `FORGE_USER_VAR_MY_KEY=x forge-sim dev` exposes `process.env.MY_KEY` to your app. This is the same convention `forge tunnel` uses, so a tunnel-ready environment works unchanged. `variables.json` wins when both define a key.

Matching real Forge: changes take effect at the **next deploy** (in dev mode, saving an app file triggers one), and `encrypt` only masks the value in list surfaces; your app always reads cleartext from `process.env`.

For tests, use `sim.setVariables()` before `sim.deploy()`; see the [API reference](../reference/api.md#environment-variables).

## Debugging

### Frontend: Chrome DevTools just works

UI modules run in the browser as regular source-mapped code. Open DevTools, set breakpoints in your `.tsx`/`.jsx` files, and use React DevTools as usual; there is nothing to configure. This applies to UIKit modules rendered by the dev server and to Custom UI, in both served and `--proxy` mode.

### Backend: attach VS Code to `forge-sim dev`

Resolvers, triggers, and consumers run inside the `forge-sim dev` Node process. forge-sim transpiles and bundles backend code with inline source maps, so once a debugger is attached, breakpoints bind in your original `.ts`/`.tsx`/`.jsx` source.

The zero-config way is VS Code's **JavaScript Debug Terminal**: open one (Command Palette → "Debug: JavaScript Debug Terminal"), run `forge-sim dev` in it, and set breakpoints in your resolver source. The debugger auto-attaches; invoking a resolver from the browser stops on the breakpoint. This works with a global install, no `launch.json` needed.

Prefer F5? Add a launch configuration (this path requires forge-sim installed as a dev dependency):

```json
{
  "name": "forge-sim dev",
  "type": "node",
  "request": "launch",
  "program": "${workspaceFolder}/node_modules/forge-sim/dist/cli.js",
  "args": ["dev"],
  "runtimeArgs": ["--enable-source-maps"],
  "cwd": "${workspaceFolder}",
  "console": "integratedTerminal",
  "skipFiles": ["<node_internals>/**"]
}
```

`--enable-source-maps` is optional; it makes error stack traces printed by the dev server point at your TypeScript source instead of transpiled code.

For debugging automated tests rather than the dev server, see [Debugging tests](../testing/README.md#debugging-tests).

## Common gotchas

### Don't wrap your Custom UI app in `React.StrictMode` with Atlaskit

Atlaskit components (especially anything that uses portals or the design-token theme provider) break under `React.StrictMode`'s double-invoke. Symptoms range from invisible components to portal duplication to "DOM looks empty but the warnings fire." Drop `<React.StrictMode>` from `main.tsx` / `index.tsx` in any Atlaskit-consuming app, including UIKit 2 modules in browser mode. forge-sim's dev server bridge ships with strict mode **off** for the same reason.

### Atlaskit needs `setGlobalTheme()` at boot

Atlaskit reads its colors from design tokens at runtime. Without `setGlobalTheme()`, components render but with unresolved tokens, often invisible. Custom UI apps need this wired into their theme init:

```ts
import { setGlobalTheme } from '@atlaskit/tokens';

setGlobalTheme({
  colorMode: 'auto',
  light: 'light',
  dark: 'dark',
  spacing: 'spacing',
  typography: 'typography-adg3',
  shape: 'shape',
});
```

## In this section

- [Talking to Atlassian APIs](./atlassian-apis.md)
- [Talking to third-party APIs](./third-party-apis.md)
- [Talking to your remote backend (Forge Remotes)](./remotes.md)
- [Credentials](./credentials.md)
- [Dev tools UI](./dev-tools.md)
