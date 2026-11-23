# CLI Reference

## `forge-sim dev`

Start the dev server with live UI preview. This is the primary command for local development.

```bash
forge-sim dev [appDir]
```

| Option | Default | Description |
|--------|---------|-------------|
| `--port <port>` | 5173 | Dev server port |
| `--ws-port <port>` | 5174 | WebSocket bridge port |
| `--proxy <url>` | — | Proxy mode: reverse-proxy an existing dev server, inject bridge shim |
| `--no-open` | — | Don't open browser automatically |
| `--module <key>` | auto | Specific UI module key to render |
| `--clean` | — | Start fresh (wipe app state, keep credentials) |
| `--offline` | — | Don't load stored credentials. Dev connects to your site by default when `forge-sim auth` has an account (see [Connecting to a real site](#connecting-to-a-real-site)) |
| `--connect` | — | Load stored credentials even when `FORGE_SIM_CONNECT=0` is set (the default for dev already connects) |
| `--issue <key>` | — | Set Jira issue context (e.g., `PROJ-42`); hydrates via real API if connected |
| `--content <id>` | — | Set Confluence content context (e.g., `12345`) |
| `--space <key>` | — | Set Confluence space context (e.g., `SPACEKEY`) |
| `--project <key>` | — | Set Jira project context (e.g., `PROJ`); hydrates via real API if connected |
| `--context <json>` | — | Set raw context JSON (merged into `extension`) |
| `--strict-mode` | off | Enable React.StrictMode (off by default because it breaks Atlaskit portals) |

**What starts:**
- Dev server at `http://localhost:5173` (app preview: Vite for UIKit/Custom UI, reverse proxy with `--proxy`)
- WebSocket bridge at `ws://localhost:5174` (event bridge)
- Dev tools at `http://localhost:5173/__tools/` (KVS browser, SQL console, logs, events)
- JWKS endpoint at `http://localhost:5173/__forge/jwks.json` (when remotes are configured)
- Web trigger endpoints at `http://localhost:5173/__trigger/<key>` (when web triggers are defined)

**State persistence:** On exit (`Ctrl+C`) and every 30 s, the app's state is saved to `<app>/.forge-sim/state/`: KVS, Custom Entities and secrets (`entities.json`), Object Store objects and unexpired pre-signed URLs (`object-store.json`), web trigger URLs (`web-triggers.json`) and SQL (`sql.dump`). A save writes what the stores hold at that moment, an empty store included, so a delete, a dropped table or a cleared store survives a restart as surely as a write. On the next startup the state is restored **before** the backend deploys, so the scheduled triggers that fire at boot see it, as they would on Forge. Web trigger URLs are stable across restarts (the host derives from the app id, the ids are persisted), and a pre-signed URL keeps answering until its own expiry. SQL comes back by replaying `sql.dump` statement by statement into the freshly started MySQL, views included; if a statement fails, the boot stops with that statement and the database's error printed, rather than running on a partial schema (`--clean` discards the dump). `--clean` deletes the state directory before anything loads, so nothing from before it can come back on a later boot.

**File-based mocks:** `<app>/.forge-sim/mocks.json` is applied before the initial deploy and hot-reloaded on save — see [Local development](../local-development/README.md#file-based-mocks-forge-simmocksjson).

**Backend deploy:** `forge-sim dev` deploys the backend through the same pass as `sim.deploy()`, the MCP server and the daemon: the upstream manifest validator, the function-reference check, one build per handler file, the function registry and the `@forge/*` version advisory all apply. Two options make it a tunnel session rather than a fresh install: state is never reset, and a save-triggered redeploy does not re-fire scheduled triggers (they fire once at boot). A build that fails on save deploys nothing, so the previous handlers keep answering until the next save that builds; the error is printed and sent to connected pages. Manifest errors are printed, not fatal: the server keeps running so you can fix and save.

### Connecting to a real site

`forge-sim dev` loads your stored credentials (`forge-sim auth`, or `FORGE_SIM_SITE`/`FORGE_SIM_EMAIL`/`FORGE_SIM_PAT`) at startup and says so on the console (`🔐 Real Atlassian APIs ACTIVE: …`); unmocked product API calls then reach that site for real. Pass `--offline` to start without loading them. `forge-sim deploy` and `forge-sim-mcp` are the opposite: offline unless you pass `--connect`.

`FORGE_SIM_CONNECT=1` forces connecting on and `FORGE_SIM_CONNECT=0` forces it off for `forge-sim dev`, `forge-sim deploy` and `forge-sim-mcp` (the test library ignores it); a `--connect`/`--offline` flag beats the env, and both flags together are an error. Mocks always win over the real site. See [Credentials](../local-development/credentials.md#when-stored-credentials-are-used).

### Module Context

UI modules like `jira:issuePanel` need product context to render properly. Use the context flags to provide it:

```bash
# Issue panel with real Jira issue data (hydrated via API if authenticated)
forge-sim dev --issue PROJ-42

# Confluence macro with content + space context
forge-sim dev --content 12345 --space MYSPACE

# Arbitrary context JSON (merged into the extension object)
forge-sim dev --context '{"issueKey":"PROJ-42","customField":"value"}'

# Combine with other flags
forge-sim dev --module my-issue-panel --issue PROJ-42 --port 3000
```

**Context resolution order:**
1. `--issue` / `--content` / `--space` — shortcut flags, hydrated via real product API if an account is connected (falls back to minimal synthetic context)
2. `--context` — raw JSON merged into the `extension` object (smart detection: if you pass `issueKey` for a Jira module, it tries to hydrate)
3. Defaults — `{ type: moduleType }`, plus the canned `SIM` project or space for a module type that renders on one

Each shortcut flag reaches only the modules that have that placement: `--issue` the modules that render on an issue, `--project` the project pages, `--content` / `--space` the Confluence content and space modules. `--context` reaches every module. See [module contexts](./module-contexts.md#cli-hydration-flags).

When connected to a real Atlassian site (`forge-sim auth`), `--issue PROJ-42` fetches the actual issue data (type, project, IDs) so your app gets the same context it would in production.

### Proxy Mode

Use `--proxy` when your Custom UI app has its own dev server (webpack, Vite, Parcel, etc.):

```bash
# Your dev server runs at http://localhost:3000
forge-sim dev --proxy http://localhost:3000
```

In proxy mode, forge-sim:

- **Reverse-proxies** all HTTP requests to your upstream dev server
- **Injects the bridge shim** into HTML responses (after `<head>`) so `@forge/bridge` works
- **Passes through WebSocket** upgrades to upstream (HMR continues to work)
- **Intercepts forge-sim routes** (`/__tools/*`, `/__forge/*`) before proxying
- **Bakes the module key** into the bridge script for automatic endpoint resolution
- **Requests uncompressed responses** (`accept-encoding: identity`) from upstream so HTML injection works reliably

If the upstream server is unreachable, forge-sim returns a styled 502 error page with the connection error details.

**Note:** In proxy mode, the `/__tools/` UI is minimal. The tools API endpoints still work for programmatic access.

#### Theme (dark / light)

Real Forge hosts your iframe with `?theme=dark` or `?theme=light` on the URL. forge-sim matches that contract; append the query string to pick a theme:

```
http://localhost:5173/?theme=dark
http://localhost:5173/?theme=light
```

Your app's theme init should read `?theme=` from `window.location.search`; the same code works in both forge-sim and production. Omit the param to fall back to the gear's color mode (shared by every page the dev server serves), then the OS preference (`prefers-color-scheme`). Bookmark both if you toggle often.

`view.getContext().theme.colorMode` reports the same value, `view.theme.enable()` applies it to `<html data-color-mode>` and keeps it current, and a change (the gear, or the OS preference with no `?theme=`) arrives as the real `FORGE_CORE_THEME_CHANGED` event, so `useTheme()` in a UI Kit module and an `events.on` listener in Custom UI see it without a reload.

> Atlaskit gotcha: components require `setGlobalTheme({ colorMode, light, dark, spacing, typography, shape })` at app boot, otherwise they render with unresolved tokens and can appear invisible.

---

## Daemon Commands

These commands interact with the forge-sim daemon, a background process that maintains simulator state across CLI calls. The daemon auto-starts on first use and auto-exits after 30 minutes of inactivity.

### `forge-sim deploy`

Deploy a Forge app to the simulator daemon.

```bash
forge-sim deploy [appDir]
forge-sim deploy ./my-app --no-reset
forge-sim deploy ./my-app --connect
```

| Option | Description |
|--------|-------------|
| `--no-reset` | Keep existing state (don't reset before deploying) |
| `--connect` | Load stored credentials into the daemon after deploying: unmocked product API calls reach your real site, except routes you mocked (`forge-sim mock routes`; the daemon does not read `.forge-sim/mocks.json`). Off by default (`FORGE_SIM_CONNECT=1` also turns it on) |
| `--offline` | Don't load stored credentials (the default) |

Each deploy decides for itself: the CLI resolves `--connect`/`--offline`/`FORGE_SIM_CONNECT` and sends the answer to the daemon (setting `FORGE_SIM_CONNECT` on `forge-sim serve` does nothing). A deploy without `--connect` — `--no-reset` included — unloads everything an earlier `--connect` loaded: the Atlassian connection, provider tokens, provider secrets and the `forge-sim auth --llm` key; `forge-sim reset` does the same. A deploy with `--connect` reloads from the store after deploying. The CLI prints `🔐 Real Atlassian APIs ACTIVE: <site>` when a deploy connects to a site, `🔑`/`🔐`/`🤖` lines for the provider tokens, provider secrets and Anthropic key it loaded, a `⚠️` line when a connect found nothing at all, and `🔒 Offline: unloaded …` when it dropped something (a deploy that fails included).

The env credentials (`FORGE_SIM_SITE`/`FORGE_SIM_EMAIL`/`FORGE_SIM_PAT`, `FORGE_SIM_PROVIDER_<KEY>_TOKEN`) are read by the daemon from the environment it was started with, not from each `forge-sim deploy`; run `forge-sim stop` to pick up new ones. `<app>/.forge-sim/mocks.json` is applied only by `forge-sim dev`; register daemon mocks with `forge-sim mock routes`.

### `forge-sim invoke`

Call a resolver function.

```bash
forge-sim invoke <functionKey> [--payload payloadJSON]

# Examples
forge-sim invoke getIssue --payload '{"issueKey": "PROJ-1"}'
forge-sim invoke listItems
```

The payload may also be passed positionally (`forge-sim invoke getIssue '{...}'`).

### `forge-sim trigger`

Fire a product event trigger.

```bash
forge-sim trigger <event> [--data dataJSON]

# Example
forge-sim trigger avi:jira:created:issue --data '{"issue": {"key": "PROJ-1"}}'
```

The data may also be passed positionally (`forge-sim trigger <event> '{...}'`).

### `forge-sim webtrigger`

Fire a web trigger: simulates an HTTP request hitting the trigger's URL, the
same as the dev server's `/__trigger/<key>` endpoint. Prints the handler's
`WebTriggerResponse` as JSON; exits non-zero if the response is a 5xx (handler
error or malformed response shape).

```bash
forge-sim webtrigger <key> [options]

# Examples
forge-sim webtrigger health-check
forge-sim webtrigger github-webhook --data '{"action": "opened"}'
forge-sim webtrigger github-webhook --method POST --path /hooks/push \
  --header 'X-GitHub-Event: push' --query 'ref=main'
```

| Option | Description |
|--------|-------------|
| `--method <verb>` | HTTP method (default `GET`, or `POST` when `--data` is given) |
| `--data <body>` | Request body — parsed as JSON if valid, otherwise sent as a raw string |
| `--path <userPath>` | Extra path appended after the trigger URL (e.g. `/hooks/push`) |
| `--header 'Name: value'` | Request header (repeatable) |
| `--query 'name=value'` | Query parameter (repeatable) |

### `forge-sim scheduled`

Fire a scheduled trigger by key.

```bash
forge-sim scheduled <triggerKey>

# Example
forge-sim scheduled run-migrations
```

### `forge-sim kvs`

Key-Value Store operations.

```bash
forge-sim kvs list [--prefix <prefix>]
forge-sim kvs get <key>
forge-sim kvs set <key> <jsonValue>

# Examples
forge-sim kvs list
forge-sim kvs list --prefix board:
forge-sim kvs get settings:theme
forge-sim kvs set counter '42'
forge-sim kvs set config '{"debug": true}'
```

### `forge-sim entity`

Custom Entity Store operations. Custom Entities live in their own store;
`forge-sim kvs list` does not show them. Writes go through the
schema-validated entity path: an undeclared entity name or a value that
violates the manifest schema is rejected (`ENTITY_NOT_FOUND` /
`VALIDATION_ERROR`), never stored silently.

```bash
forge-sim entity list [entityName]
forge-sim entity get <entityName> <key>
forge-sim entity set <entityName> <key> <jsonValue>
forge-sim entity delete <entityName> <key>

# Examples
forge-sim entity list
forge-sim entity list Task
forge-sim entity get Task t1
forge-sim entity set Task t1 '{"title": "Fix bug", "status": "open", "priority": 1}'
forge-sim entity delete Task t1
```

### `forge-sim sql`

Execute a SQL query against the simulated Forge SQL database (real MySQL 8.4).

```bash
forge-sim sql <query>

# Examples
forge-sim sql "SELECT * FROM objectives"
forge-sim sql "SHOW TABLES"
forge-sim sql "DESCRIBE users"
```

### `forge-sim ui`

Get the current ForgeDoc UI tree (pretty-printed component tree).

```bash
forge-sim ui
```

### `forge-sim logs`

Get simulator logs including captured `console.*` output from app code.

```bash
forge-sim logs
```

### `forge-sim reset`

Reset all simulator state: KVS, queues, SQL, resolvers, UI, logs.

```bash
forge-sim reset
```

### `forge-sim status`

Show daemon status: PID, port, uptime, idle time, deployed app.

```bash
forge-sim status
```

### `forge-sim stop`

Stop the daemon explicitly (normally it auto-exits after 30 min idle).

```bash
forge-sim stop
```

### `forge-sim serve`

Start the daemon in the foreground (useful for debugging the daemon itself).

```bash
forge-sim serve [--port=N]
```

---

## `forge-sim auth`

Manage Atlassian account credentials. See [Talking to Atlassian APIs](../local-development/atlassian-apis.md) and [Credentials](../local-development/credentials.md) for details.

```bash
# Atlassian accounts (PAT only; OAuth was removed)
forge-sim auth              # Add account (interactive PAT flow)
forge-sim auth --list       # List configured accounts
forge-sim auth --remove ID  # Remove a specific account
forge-sim auth --clear      # Remove all accounts (service config preserved)
forge-sim auth --clear-all  # Remove credentials AND service config
forge-sim auth --local      # Store credentials per-app instead of global
forge-sim auth --llm        # Configure Anthropic API key (for @forge/llm)

# External auth providers (third-party OAuth)
forge-sim auth --provider google          # OAuth dance for a specific provider
forge-sim auth --provider google --secret # Set client secret first, then dance
forge-sim auth --providers                # OAuth dance for all manifest providers
forge-sim auth --providers --list         # Show auth status for all providers
```

External auth reads `providers.auth` and `remotes` from your `manifest.yml`. Provider client secrets are stored per-project in `<app>/.forge-sim/providers.json` (mode 0600). See [Talking to third-party APIs](../local-development/third-party-apis.md) for details.

---

## Daemon Lifecycle

The daemon is a background HTTP server that maintains simulator state across CLI calls.

| File | Purpose |
|------|---------|
| `~/.forge-sim/daemon.pid` | Process ID |
| `~/.forge-sim/daemon.port` | Port number |
| `~/.forge-sim/daemon.log` | Stderr log |

- **Auto-starts** on first CLI command (`deploy`, `invoke`, `kvs`, etc.)
- **Binds to `127.0.0.1`** only (not accessible from network), and answers a browser page only when its `Origin` is a loopback host; see [Dev Tools](../local-development/dev-tools.md)
- **Random port** — avoids collisions, written to `~/.forge-sim/daemon.port`
- **Idle timeout** — exits after 30 minutes with no API calls
- **`forge-sim stop`** — kills it explicitly
