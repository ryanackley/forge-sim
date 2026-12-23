# Local development

`forge-sim dev` runs an unmodified Forge app on your machine, so you can test each change without deploying it to Atlassian. It serves your UI Kit and Custom UI modules and simulates the backend services: functions, queues, consumers, SQL and KVS.

```bash
cd /path/to/forge/app
forge-sim dev
```

## Before you start

`forge-sim dev` previews UI modules, so your manifest needs at least one UI module with a `resource`. Without one, it exits with `No UI modules found`. For a backend-only app, deploy it with `forge-sim deploy` and use the [CLI daemon commands](../reference/cli.md#daemon-commands), or write tests with the [test library](../testing/README.md).

Run `npm install` in your app before the first run. forge-sim resolves your imports from the app's own `node_modules`, as `forge deploy` does, so install every package your app imports, `@forge/resolver` included. If a package is missing, the dev server starts anyway, but the console shows build errors, and the functions and modules that import that package do not work. For a function, the error names the package and says to run `npm install`.

Build your Custom UI before you start dev, or run it on its own dev server and use [proxy mode](#proxy-mode). forge-sim leaves out a Custom UI module whose resource directory does not exist yet.

If you have stored an Atlassian account with `forge-sim auth`, `forge-sim dev` connects to that site. Read [Connecting your site](#connecting-your-site) before your first run, or start with `forge-sim dev --offline`.

> npm prints warnings during `npm install -g forge-sim`, and they are safe to ignore. It reports peer-dependency conflicts under Atlaskit, because `@atlaskit/analytics-next-stable-react-context` and `react-scrolllock` still declare React 16. npm 11.6 and later also skips two postinstall scripts. Neither script needs to run. esbuild gets its native binary from an optional dependency, and iframe-resizer's script only prints an upgrade notice.

### UI Kit or Custom UI

`forge-sim dev` decides how to render each module from its resource. As it starts, the console prints a line for each module, ending in `UIKit 2` for a UI Kit module or `Custom UI` for a Custom UI module:

```
🎯 Module: my-panel (jira:issuePanel) — UIKit 2
   Resource: src/frontend/index.jsx
```

With `--proxy`, every module is listed as `Proxied`.

- A resource directory that contains an `index.html` is Custom UI.
- A resource file whose source mentions `@forge/react` or `ForgeReconciler` is UI Kit. Any other file, and a directory without an `index.html`, is Custom UI. The path may leave out the file extension, and dev then tries `.tsx`, `.ts`, `.jsx` and `.js` in that order.
- A resource with `bundler: manual@2026` holds build output, so dev goes by the manifest. `render: native` on the module means UI Kit, and anything else is Custom UI. See [Manual packaging](./manual-packaging.md).

One app can have both kinds of module.

## Running the dev server

`forge-sim dev` opens a browser tab with the module index, which lists your app's UI modules with their key, type and title:

![Module index listing every UI module in the manifest](../media/dev-module-index.png)

Click a module to render it. UI Kit modules render with Atlaskit components, and your resolvers run against the simulated backend. Edits hot-reload, and Chrome DevTools debugs your original source:

![A UI Kit module rendered with Atlaskit components and data from its resolvers](../media/dev-uikit-module.png)

In the example above, the Add buttons push events onto Forge queues, consumers process them, and the board re-renders from KVS.

The Tools UI shows what the simulated backend is doing. Open it at the URL the console prints after `➜ Tools:`, which is `http://127.0.0.1:5173/__tools/` by default. If port 5173 is taken, the dev server uses the next free port and the console prints that URL instead.

The log viewer below shows the same app booting. Queue consumers register, resolvers are invoked with their payloads and return values, and the app's own `console.log` output appears. Other tabs hold a KVS browser, a SQL console, an event trigger panel, OAuth provider connections and TypeScript diagnostics:

![Tools UI log viewer with consumer registrations, resolver invocations and captured console output](../media/dev-tools-logs.png)

[Tools UI](./dev-tools.md) describes what each panel does and its HTTP API. The [CLI reference](../reference/cli.md#forge-sim-dev) lists every flag of `forge-sim dev`, such as `--module`, `--port`, `--clean` and `--no-open`.

## Giving a module its context

Without a context flag, an issue panel gets no issue, and a project or space page gets a canned `SIM` project or space. Name the issue with `--issue`:

```bash
forge-sim dev --issue PROJ-42
```

`--project <key>`, `--content <id>` and `--space <key>` do the same for Jira project pages and for Confluence content and space modules. `--context '<json>'` sets any other context field, such as `locale`. Each flag reaches only the modules it applies to.

When you pass no context flag and a module could use one, the console shows a hint at startup:

```
💡 No context flags — modules render with default context.
   Hydrate real context: forge-sim dev --issue PROJ-1  (or --context '<json>')
```

forge-sim looks up the issue, project or content through the product API, so on a connected site the module gets the real item. Offline, mock the lookup in [`.forge-sim/mocks.json`](#file-based-mocks-forge-simmocksjson), for example `GET /rest/api/3/issue/PROJ-42`. With neither, the module gets minimal context built from the key you passed, and the console shows a warning. [Setting context in `forge-sim dev`](../reference/module-contexts.md#setting-context-in-forge-sim-dev) lists what each flag fills in.

## File-based mocks: `.forge-sim/mocks.json`

A mock answers your app's product API calls ahead of your site, so on a connected site you can keep specific calls local while the rest reach the site. [Mocks and the connected site](./atlassian-apis.md#mocks-and-the-connected-site) says what happens to a call that no mock answers, offline and connected.

You can register mocks at runtime through the Tools UI's HTTP API, with `POST /__tools/api/mock/routes` and `POST /__tools/api/mock/graphql`. Code that runs during boot, such as deploy-time scheduled triggers and resolver warm-up paths, runs before you can register mocks that way. For those, put mocks in this file, and `forge-sim dev` applies them before the initial deploy. Only `forge-sim dev` reads the file. The CLI daemon ignores it, even when you deploy with `forge-sim deploy --connect`, and so does the MCP server. Register their mocks with `forge-sim mock routes` or `forge_mock_routes`.

A `<your-app>/.forge-sim/mocks.json` looks like this:

```json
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

For the file above, the console shows `🎭 Loaded .forge-sim/mocks.json (2 jira routes, 1 GraphQL op)` when it starts.

- Top-level keys are product names (`jira`, `confluence`, `bitbucket`, `stargate`) or a remote key from your manifest. Each value is a route map in the same shape the runtime mock APIs take. Route keys are `"METHOD /path"`, and the method defaults to `GET`. Paths match by prefix.
- Mock `requestGraph()`, `requestAtlassian()` and the other Atlassian gateway calls under `stargate`. [Where an unmocked call goes](./atlassian-apis.md#where-an-unmocked-call-goes) lists the key for each app call, and [What forge-sim sends](./remotes.md#what-forge-sim-sends) says how a remote key's routes answer.
- A bare JSON object is returned as a `200` response body. To control the status and headers, use the tagged `{ "__forgeSimMockResponse": true, "status": ..., "body": ..., "headers": ... }` shape.
- The reserved key `graphql` maps GraphQL operation names to response bodies. In that map, the operation name `"*"` is a catch-all.
- forge-sim reloads the file when you save it. A reload merges the file into the mocks already registered, as every other way of adding mocks does. An edited route takes effect at once. A route you delete from the file stays mocked until you restart the dev server.
- JSON cannot express handlers that compute a response per request. For dynamic responses, use the [test library](../testing/README.md) in tests.
- When you reset through the Tools UI's HTTP API, with `POST /__tools/api/reset` or a `/__tools/api/deploy` that resets, forge-sim re-applies this file before the dev server reconnects, so the routes it declares are not sent to your site.

## Connecting your site

> [!WARNING]
> Once you store an Atlassian account with `forge-sim auth`, every `forge-sim dev` run sends your site each Atlassian API call that no mock answers, including writes. [Talking to Atlassian APIs](./atlassian-apis.md#connect-your-site-api-token) explains how to stay offline.

[Talking to Atlassian APIs](./atlassian-apis.md) shows how to connect your site with an API token so `requestJira()` and `requestConfluence()` return live data, and where each call goes when no mock answers it.

Two more pages cover the other services an app calls:

- [Talking to third-party APIs](./third-party-apis.md): `asUser().withProvider()` OAuth against services such as Google, GitHub and Slack, with manual tokens or the live OAuth flow.
- [Talking to your remote backend](./remotes.md): Forge Remotes.

[Credentials](./credentials.md) covers what the three pages share: where credentials are stored, [when each channel uses them](./credentials.md#when-stored-credentials-are-used), managing accounts, and the environment variables for CI and the LLM key.

## The gear menu

Every UI Kit module page has a small `⚙️ forge-sim` button in the bottom-right corner. Some modules are shown as several frames on one page, such as a custom field with a view and an edit entry point. For those, the button is on the page that holds the frames. Click it to open the render settings popover. forge-sim adds the button, and it is not part of your app.

### Color mode

Switch between Light, Dark and Auto. Auto follows your OS `prefers-color-scheme` setting, and the Auto button shows which mode that is. The module is rendered with the same theme stylesheet the product loads, so colors that ignore design tokens stand out in dark mode.

The choice is stored in the browser's `localStorage`, so it survives restarts, and every module page shares it. Your app receives the gear's mode as the host's theme. Until you choose a mode, the gear shows Light and your app is told your OS preference. A `?theme=dark` or `?theme=light` on the page URL takes precedence over the gear in what your app is told. [Theme and color mode](../reference/module-contexts.md#theme-and-color-mode) explains how the mode is chosen, how your app reads it, and when the page is drawn in a different mode from the one the app is told.

### Preview width

A module's width depends on where it appears in the product. An issue panel gets a narrow column, and a global page gets most of the viewport. The width presets match those surfaces:

| Preset | Width | Matches |
|--------|-------|---------|
| Narrow | ~700px | Issue panels, modals |
| Standard | ~900px | Full-page apps |
| Wide | ~1280px | Global / project pages |
| Full width | 100% | Dashboards, edge cases |
| Custom | your call | Pixel input (200–4000) |

forge-sim picks a default preset from the module's type and marks it with a `• module default` badge in the menu. A `jira:issuePanel` starts narrow, a `jira:globalPage` starts wide and a `jira:dashboardGadget` starts at full width. You can choose another preset, and forge-sim remembers your choice for each module.

The popover footer shows the detected module type, so you can confirm which default applied.

### Acting user

The Acting as dropdown changes who your app thinks is using it. When you pick a user, forge-sim changes the `accountId` in your resolver's `context` and the answer from the current-user routes: `` requestJira(route`/rest/api/3/myself`) `` and the Confluence current-user endpoint. Both ways an app can ask "who am I" then return the same person. Use it to test per-user state, such as a "you already voted" flag, permission-gated UI or assignee filters.

What the dropdown offers depends on whether a site is connected:

- Offline, it lists a seeded roster of five people (a lead, two engineers, a designer and a PM) with stable fake `accountId`s.
- Connected to a site, it searches the real users on your site, so a call to the real API never receives a fake `accountId`.

For the current-user routes, precedence from highest to lowest is your app's own `/myself` mock, the acting user, the real API, and the seeded default user. So switching users changes the identity even when connected, and a mock you set yourself still wins.

Switching reloads the page, so the `invoke` calls your app makes on mount run again as the new user. The choice lasts until the dev server stops, and a restart goes back to the default user.

## Custom UI and proxy mode

forge-sim serves a built Custom UI resource from the directory your manifest names. It adds a bridge script to each HTML page, ahead of your code, so the `@forge/bridge` calls in your bundle reach the simulator. The files are read on each request, so reloading the page shows your latest build.

Build with relative asset paths (`base: './'` in Vite's config). Forge serves resources from a nested path, where absolute URLs return 404. forge-sim does not warn about absolute paths in a Custom UI page.

If your app uses manual packaging (`bundler: manual@2026`), `forge-sim dev` loads your build output, and you run your own compiler beside it. See [Manual packaging](./manual-packaging.md).

### Proxy mode

While developing, you will usually run your Custom UI on its own webpack, Vite or Parcel dev server for hot reload, and point forge-sim at it with `--proxy`. Vite and forge-sim both use port 5173 by default, and in proxy mode forge-sim does not fall back to a free port. Give your dev server another port, so forge-sim keeps 5173:

```bash
# Start your dev server on a port of its own
cd static/my-ui && npx vite --port 5180

# In another terminal, proxy it through forge-sim
forge-sim dev --proxy http://localhost:5180
```

Then open `http://localhost:5173/`. You can move forge-sim instead, for example with `forge-sim dev --port 5180 --proxy http://localhost:5173`. Connecting an OAuth provider from the Tools UI then fails, because the provider redirects to port 5173.

forge-sim acts as a reverse proxy in front of your dev server. It forwards every request to it, injects the bridge script into each HTML page before your code runs, and passes WebSocket connections through, so HMR keeps working.

Proxy mode serves only the proxied page, with no module index and no gear menu. Run without `--proxy` to see your UI Kit modules. The Tools UI is still at `/__tools/` on the forge-sim port.

The proxied page runs as one module. In an app with more than one UI module, pass `--module <key>` with `--proxy` to choose which module's context and resolver the page gets. Without it, forge-sim uses the first UI module in the manifest.

<!-- *🎬 Demo video placeholder — proxy mode: Vite dev server running, `forge-sim dev --proxy`, Custom UI proxied through forge-sim with HMR.* -->

<!-- TODO(demo): record proxy-mode demo and replace the line above. To embed on GitHub, edit this file on github.com and drag the .mp4/.mov in. -->

### Common gotchas

#### Don't wrap your Custom UI app in `React.StrictMode` with Atlaskit

Atlaskit components break under `React.StrictMode`'s double invocation, especially components that use portals or the design-token theme provider. Symptoms include invisible components, duplicated portals, and a DOM that looks empty while warnings still fire. Remove `<React.StrictMode>` from `main.tsx` or `index.tsx` in a Custom UI app that uses Atlaskit.

In a UI Kit module, forge-sim's renderer draws the Atlaskit components outside your app's React tree. The renderer runs without strict mode unless you start dev with `--strict-mode`.

#### Atlaskit needs `setGlobalTheme()` at boot

Atlaskit reads its colors from design tokens at runtime. Without `setGlobalTheme()`, components render with unresolved tokens and are often invisible. Call it in your Custom UI app's theme init:

```ts
import { setGlobalTheme } from '@atlaskit/tokens';

setGlobalTheme({
  colorMode: 'auto',
  light: 'light',
  dark: 'dark',
  spacing: 'spacing',
  shape: 'shape',
});
```

The snippet leaves out `typography` because `@atlaskit/tokens` 10 and later turns that theme on by default. `colorMode: 'auto'` follows the OS setting. To follow the host's theme instead, read the mode from the `?theme=` query string, or call `view.theme.enable()` from `@forge/bridge`. [Theme and color mode](../reference/module-contexts.md#theme-and-color-mode) says which mode a dev page reports.

## App environment variables

Forge apps read configuration from `process.env`, which you set in production with `forge variables set`. forge-sim sets the variables at deploy time, before your handler modules load, from two sources:

- `<your-app>/.forge-sim/variables.json`, read again at every deploy, including the redeploys `forge-sim dev` runs when you save a file:

  ```json
  {
    "MY_KEY": "value",
    "SECRET": { "value": "s3cret", "encrypt": true }
  }
  ```

- Host environment variables prefixed `FORGE_USER_VAR_`. `FORGE_USER_VAR_MY_KEY=x forge-sim dev` exposes `process.env.MY_KEY` to your app. `forge tunnel` uses the same convention. When both sources define a key, `variables.json` wins.

As on Forge, changes take effect at the next deploy. In dev mode, saving an app file triggers one. `encrypt` only masks the value where variables are listed, and your app always reads the plain value from `process.env`.

For tests, call `sim.setVariables()` before `sim.deploy()`. See the [programmatic API](../reference/api.md#environment-variables).

## Debugging

### Frontend: Chrome DevTools

UI modules run in the browser with source maps. Open DevTools, set breakpoints in your `.tsx` and `.jsx` files, and use React DevTools as usual. This applies to UI Kit modules rendered by the dev server and to Custom UI, whether forge-sim serves it or proxies it with `--proxy`.

### Backend: attach VS Code to `forge-sim dev`

Resolvers, triggers and consumers run inside the `forge-sim dev` Node process. forge-sim bundles backend code with source maps, so once a debugger is attached, breakpoints bind in your original `.ts`, `.tsx` or `.jsx` source. Each source map is written as a `.map` file next to its bundle. Under manual packaging, forge-sim loads your build as it is, so have your own compiler emit source maps if you want breakpoints to bind in your source.

The simplest way is VS Code's JavaScript Debug Terminal. Open one from the Command Palette with "Debug: JavaScript Debug Terminal", run `forge-sim dev` in it, and set breakpoints in your resolver source. The debugger attaches by itself, and invoking a resolver from the browser stops on the breakpoint. This works with a global install and needs no `launch.json`.

To start it with F5 instead, add a launch configuration. This needs forge-sim installed as a dev dependency:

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

`--enable-source-maps` is optional. It makes the stack traces the dev server prints point at your TypeScript source.

To debug automated tests, see [Debugging tests](../testing/README.md#debugging-tests).

## The `.forge-sim/` directory

forge-sim keeps its per-app files in `<your-app>/.forge-sim/`.

| Path | Written by | Holds secrets? |
|---|---|---|
| `mocks.json`, `variables.json` | you | `variables.json` holds its values in clear text, the `encrypt: true` ones included |
| `credentials.json`, `providers.json` | `forge-sim auth --local`, a provider authorization | Yes: API tokens, OAuth tokens and client secrets |
| `fit-keys/` | any deploy of an app with remotes | Yes: a private signing key |
| `state/` | `forge-sim dev` | Your app's stored data, which can include data read from a connected site |
| `bundles/`, `tmp/`, `tsconfig.check.json` | every deploy and render, tests included, and `forge-sim dev` | No |

Keep the directory out of git. `forge-sim dev` writes a `.forge-sim/.gitignore` that ignores everything in the directory, unless it runs in proxy mode. The other commands, tests included, do not write that file, so add `.forge-sim/` to your own `.gitignore` as well.

## In this section

- [Talking to Atlassian APIs](./atlassian-apis.md)
- [Talking to third-party APIs](./third-party-apis.md)
- [Talking to your remote backend (Forge Remotes)](./remotes.md)
- [Credentials](./credentials.md): where they are stored and when each channel uses them
- [Tools UI](./dev-tools.md): what each panel does and its HTTP API
- [Manual packaging](./manual-packaging.md): running and building an app with `bundler: manual@2026`
