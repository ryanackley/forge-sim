# Tools UI

The Tools UI is a page that `forge-sim dev` serves to show what the simulated backend is doing. Its header reads "Forge Sim Tools". This page describes what each panel does, then the WebSocket and HTTP APIs behind it. The CLI daemon serves the same HTTP API.

Open the Tools UI at the URL the console prints after `➜ Tools:`, which is `http://127.0.0.1:5173/__tools/` by default. If port 5173 is taken, the dev server uses the next free port and the console prints that URL instead. In [proxy mode](./README.md#proxy-mode) the dev server stays on 5173, or the port you pass with `--port`, and the console prints `http://localhost:<port>/__tools/`.

The Tools UI's HTTP API, the CLI daemon's API and both WebSockets that `forge-sim dev` opens bind to `127.0.0.1`. They answer a browser only when the page's `Origin` is `localhost`, `127.0.0.1` or `::1`, on any port. Any other origin gets a `403` before a handler runs, and its WebSocket handshakes are refused. Requests with no `Origin`, such as those from curl, the CLI and MCP clients, pass. When the `Origin` is a loopback address, the two HTTP APIs return that same origin in `Access-Control-Allow-Origin`.

## Panels

### Logs
Shows simulator and app log entries as they are written. The checkboxes filter by level:

| Checkbox | Shows |
|----------|-------|
| info | General simulator messages |
| invoke | Resolver invocations |
| trigger | Product trigger firings |
| warn, error | Warnings and errors |
| console | `console.log` output captured from your app code |

Scheduled-trigger entries and your app's `console.warn` and `console.error` output always show. Web-trigger entries and `console.info` and `console.debug` output do not appear in the panel. `GET /__tools/api/logs` returns every entry, including those.

### KVS
Browse and search Key-Value Storage entries. The panel is read-only. To change a value, use `PUT` or `DELETE /__tools/api/kvs/:key`.
- Search matches any part of the key, ignoring case.
- Values show inline as JSON.
- The type column shows string, number, boolean, object or array.
- Custom Entity rows are listed too, as `<entity> ▸ <key>` with the type `entity: <name>`.
- The list reloads each time you switch to the tab.

### SQL
Interactive SQL console:
- Click a table in the sidebar to run `SELECT * FROM <table> LIMIT 100`.
- Type a query in the editor and press `Ctrl+Enter` to run it.
- Results show as a table of the first 200 rows.
- Write and DDL statements such as `INSERT` or `CREATE TABLE` do run, but the panel then shows an error in place of a result.

### Events
Fire triggers, invoke Rovo actions and push queue events:
- Pick a product trigger event from your manifest, edit its JSON payload and fire it. Confluence, Jira, Jira Software and app lifecycle events come with a sample payload that fills in when you pick the event.
- Each scheduled trigger has a "Fire Now" button.
- When the manifest declares Rovo actions, pick one, fill in its inputs and invoke it. The inputs are validated against the action's schema.
- To push to a queue, pick the queue and enter one event as JSON, in the form `{ "body": {...}, "delayInSeconds"? }`. The message body goes inside the `body` field.

### Providers
Connect and disconnect the external OAuth providers your app uses, such as Google, GitHub or Slack. The panel has one row per `providers.auth` entry in your manifest. Each row shows whether the provider is connected and, if it is, the connected account's display name. The panel updates on its own when a connection changes.

A provider needs a client secret before you can connect it. Rows without a secret show a warning, and their Connect button is disabled. Set a secret with `forge-sim auth --provider <key>`, which asks for it when none is stored. While dev is running, that command saves the secret and then stops, because dev holds the callback port.

Client secrets load with the other stored credentials when dev starts, so they are not loaded when dev runs offline, with `--offline` or `FORGE_SIM_CONNECT=0`. If you set a secret while dev is running, restart dev to load it, then switch back to the Providers tab. A restart keeps your app's stored data. `POST /__tools/api/reset` also loads the secret, but it wipes all simulator state and undeploys your app until you next save a file in it.

Connect opens a popup for the OAuth flow. The popup closes itself on success. The provider redirects back to `http://localhost:5173/__tools/oauth/callback`, so register that exact URI with the provider. The flow completes only when `forge-sim dev` runs on port 5173.

Disconnect deletes the stored token from memory and from disk.

### TypeScript
Shows your app's TypeScript errors as you edit. Dev runs `tsc --watch` in the background to find them. The panel stays inactive for manual-packaged apps.

By default the panel lists only critical errors, such as a missing module, a syntax error or a wrong argument type. Tick "Show all errors" to see the rest.

Plain-JS apps are checked too. If your app has no `tsconfig.json` of its own, the panel hides two kinds of error. In `.js`, `.jsx`, `.mjs` and `.cjs` files, it hides TS2339, TS2488 and TS2349, three codes that only JSDoc annotations could fix. In every file, it hides "Cannot find module '@forge/…'" errors. Add a `tsconfig.json` to have them all reported.

## WebSocket API

For live updates, connect to `/__tools/ws` on the Tools UI's host and port, for example `ws://127.0.0.1:5173/__tools/ws`.

### Messages from the server

```typescript no-check
// Initial state on connect
{ type: 'init', data: { manifest: {...}, functionCount: N } }

// Live log entries
{ type: 'log', data: { timestamp, level, message, data? } }

// An external OAuth provider was connected or disconnected
{ type: 'stateChange', changeType: 'providerConnected' | 'providerDisconnected', data: { providerKey } }

// TypeScript check results: the latest one on connect, then each new check
{ type: 'typeErrors', data: { errors, critical, checking } }
```

## HTTP API

Under `forge-sim dev`, the `/api/` paths in the table below sit under `/__tools`, so `/api/health` is `/__tools/api/health`. The CLI daemon serves the same endpoints at `http://127.0.0.1:<port>/api/`, with the port written to `~/.forge-sim/daemon.port`. The daemon has no WebSocket, Tools UI or OAuth callback. [Daemon Lifecycle](../reference/cli.md#daemon-lifecycle) says when it starts and stops.

Requests and responses are JSON. Fields that the matching MCP tool also takes, such as `triggerKey`, `queueKey`, `events` and `functionKey`, have the same names here. Some tool parameters are ignored here: `extension` on `/api/invoke`, `projectKey` and `macroConfig` on `/api/ui/render`, `params` on `/api/sql/query`, and `options` on an entity `PUT`. KVS and entity keys go in the URL path.

| Method | Path | Request body | Response / notes |
|--------|------|--------------|------------------|
| GET | `/api/manifest` | — | Deployed app manifest summary |
| GET | `/api/functions` | — | `{ registered: [{key, type}], resolverDefinitions }` |
| GET | `/api/kvs?prefix=` | — | `[{ key, value }]` |
| GET | `/api/kvs/:key` | — | `{ key, value }`; 404 if absent |
| PUT | `/api/kvs/:key` | `{ "value": <data> }`. A body without a `value` field is a 400. | `{ success, key }` |
| DELETE | `/api/kvs/:key` | — | `{ success, key }` |
| GET | `/api/sql/tables` | — | `{ tables: [...] }` |
| POST | `/api/sql/query` | `{ "query": "SELECT ..." }` | `{ rows, rowCount }` for a statement that returns rows. For a write or DDL statement, `rows` is MySQL's result header (`affectedRows`, `insertId`, …) and there is no `rowCount`. SQL errors are 400. |
| GET | `/api/sql/schema` | — | `{ <table>: [columns...] }` |
| GET | `/api/queues` | — | Queue statistics |
| POST | `/api/queue/push` | `{ "queueKey": "<key>", "events": [{ "body": {...}, "delayInSeconds"? }] }`. `events` must be an array, even for one event. A non-array `events` is ignored and an event with an empty body is pushed. The legacy single-event form `{ "queue", "body" }` is also accepted. | `{ jobId }` |
| GET | `/api/logs` | — | All simulator logs |
| GET | `/api/logs/console` | — | Captured console output only |
| POST | `/api/invoke` | `{ "functionKey": "<key>", "payload"?: {...}, "moduleKey"?, "context"?, "actionKey"? }` | `{ success, result }`. For a resolver, `functionKey` is the name passed to `resolver.define()`. For any other function, it is the function's key in the manifest. |
| POST | `/api/trigger` | `{ "event": "avi:...", "data"?: {...} }` | `{ event, triggersMatched, results }` |
| POST | `/api/scheduled-trigger` | `{ "triggerKey": "<trigger key>" }` (legacy `key` also accepted) | `{ statusCode }`, which is 204 when the handler completes, or 500 with an `error` field if it threw |
| POST | `/api/webtrigger` | `{ "triggerKey": "<trigger key>", "method"?, "userPath"?, "headers"?, "queryParameters"?, "body"? }` (legacy `key` also accepted) | The web trigger's `{ statusCode, headers, body }` response. Handler errors come back as a 5xx `statusCode` inside it. |
| POST | `/api/deploy` | `{ "appDir": "<path>", "reset"?: boolean, "connect"?: boolean }`. A non-boolean `connect` is a 400. | Deploy summary (`loadedFunctions`, `errors`, `warnings`, …). Unless the body says `"reset": false`, the deploy resets the simulator, as [What a deploy resets](../reference/api.md#what-a-deploy-resets) describes. Under `forge-sim dev` it loads stored credentials unless dev runs offline (`--offline` or `FORGE_SIM_CONNECT=0`) or the body says `"connect": false`. On the CLI daemon it loads them only with `"connect": true`. Every deploy first unloads any credentials loaded earlier, and one that loads them does so after deploying. [When stored credentials are used](./credentials.md#when-stored-credentials-are-used) has the rules for each channel. The response adds `auth` when the deploy loaded credentials, `disconnected` when a deploy that does not load credentials unloaded earlier ones, and `mockFile` when dev re-applied `.forge-sim/mocks.json` after the reset. A deploy that throws is a 500 `{ error }` with the same `auth`, `disconnected` and `mockFile` fields, and it still loads credentials if it was going to. |
| POST | `/api/reset` | — | Unloads any loaded credentials and runs [`sim.reset()`](../reference/api.md#simreset), which clears the simulator's state and undeploys the app, so deploy again afterwards: `POST /api/deploy` on the daemon, or save a file in your app under `forge-sim dev`. Under dev, the reset then re-applies `.forge-sim/mocks.json` (`mockFile` in the response) and, unless dev runs offline (`--offline` or `FORGE_SIM_CONNECT=0`), reloads stored credentials (`auth`). |
| GET | `/api/health` | — | `{ status, deployed, appName, uptime }` |
| GET | `/api/ui/state` | — | `{ rendered: true, tree }` after a headless render, where `tree` is a text rendering of the ForgeDoc that leaves out object and function props. `{ rendered: false, message }` before one. See the note below the table. |
| POST | `/api/ui/render` | `{ "moduleKey": "<key>", "issueKey"?, "contentId"?, "spaceKey"?, "context"?, "extension"? }` | `{ rendered, tree, context }`, with `tree` as in `/api/ui/state`. Headless renders only; see the note below the table. |
| GET | `/api/ui/context?module=` | — | Forge context of the last headless render; 404 before one |
| GET | `/api/entities` | — | `{ schemas, entities }` |
| GET/PUT/DELETE | `/api/entities/:name/:key` | PUT: `{ "value": <entity data> }` | GET of a missing key is 404. A PUT that violates the entity's schema is 400. When the app declares entities, a PUT to an undeclared entity is 404, and a GET or DELETE on one is 500. When the app declares none, every entity name is accepted. |
| POST | `/api/mock/routes` | `{ "product": "jira", "routes": { "<METHOD /path>": <response> } }` | `{ success, product, routeCount }`. Mocks live in memory. A restart, `POST /api/reset` and a deploy that resets (the default) all clear them, so register them after deploying or deploy with `"reset": false`. The redeploy `forge-sim dev` runs when you save a file keeps them. |
| POST | `/api/mock/graphql` | `{ "operations": { "<OperationName>": <response> } }` | `{ success, operationCount }`. Cleared the same way as `/api/mock/routes`. |
| GET | `/api/providers` | — | External OAuth providers and their connection status |
| POST | `/api/providers/:key/start` | — | `{ authUrl, state, redirectUri }` |
| DELETE | `/api/providers/:key` | — | Disconnects the provider by deleting its stored token |
| GET | `/__tools/oauth/callback` | — | The OAuth redirect URI every provider's popup flow returns to |

> The `ui/*` endpoints track headless renders. `POST /api/ui/render` renders a module inside the simulator process, under `forge-sim dev` and on the daemon, so you can inspect what a module renders without a browser. A module open in a browser tab renders in the browser, so it does not populate `/api/ui/state` or `/api/ui/context`. Those two answer only after a headless render through this API, or through `sim.ui.render()` in the same process.
