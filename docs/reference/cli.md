# CLI Reference

The `forge-sim` command has three groups of subcommands:

- [`forge-sim dev`](#forge-sim-dev) runs the dev server, which previews your app's UI modules in the browser and runs its backend.
- The [daemon commands](#daemon-commands), such as `deploy`, `invoke` and `render`, drive an app in the CLI daemon from a shell or an agent.
- [`forge-sim auth`](#forge-sim-auth) stores Atlassian accounts, third-party provider tokens and the Anthropic key.

`forge-sim --version` prints the version, and `forge-sim --help` prints a usage summary. The MCP server is a separate command, `forge-sim-mcp`, described in [MCP server](../ai/mcp.md).

## `forge-sim dev`

Start the dev server, which previews your app's UI modules in the browser and runs its backend.

```bash
forge-sim dev [appDir]
```

`forge-sim dev` needs at least one UI module with a `resource`. Without one, it exits with `No UI modules found`. For a backend-only app, use `forge-sim deploy` and the [daemon commands](#daemon-commands), or the [test library](../testing/README.md).

| Option | Default | Description |
|--------|---------|-------------|
| `--port <port>` | 5173 | Dev server port. If the port is taken, including a port you pass, the next free one is used and the console prints the URL. Proxy mode uses the port as given, and dev exits if it is taken. |
| `--ws-port <port>` | 5174 | WebSocket bridge port. If 5174 is taken, the next free port is used. A port you pass is used as given, and dev fails if it is taken. |
| `--proxy <url>` | — | Reverse-proxy your own dev server and inject the bridge script. See [Proxy Mode](#proxy-mode). |
| `--no-open` | — | Don't open the browser at startup |
| `--module <key>` | all | Serve only this UI module. Without it, every UI module is served and listed on the module index at `/`. |
| `--clean` | — | Delete the app's saved state before starting. Credentials are kept. |
| `--offline` | — | Don't load stored credentials. Without it, dev connects to your site when credentials are stored. See [Connecting to a real site](#connecting-to-a-real-site). |
| `--connect` | — | Load stored credentials even when `FORGE_SIM_CONNECT=0` is set. Dev already connects by default. |
| `--issue <key>` | — | Set the Jira issue context, for example `PROJ-42`. The issue is looked up through the product API. |
| `--content <id>` | — | Set the Confluence content context, for example `12345`. The content is looked up through the product API. |
| `--space <key>` | — | Set the Confluence space key, for example `SPACEKEY`. The space is not looked up. |
| `--project <key>` | — | Set the Jira project context, for example `PROJ`. The project is looked up through the product API. |
| `--context <json>` | — | Set raw context JSON. Canonical fields such as `accountId` and `locale` go to the top level of the context. Other keys fill `extension`. See [Module Context](#module-context). |
| `--strict-mode` | off | Enable React.StrictMode. It is off by default because it breaks Atlaskit portals. |

On the default ports, `forge-sim dev` starts:

- The dev server at `http://localhost:5173`, which the console prints as `http://127.0.0.1:5173/`. Its root page is the module index, which lists your UI modules, and each module page is at `/module/<key>/`. With `--proxy`, every page comes from your own dev server instead, as [Proxy Mode](#proxy-mode) describes.
- The WebSocket bridge at `ws://localhost:5174`.
- The [Tools UI](../local-development/dev-tools.md) at `http://localhost:5173/__tools/`, with a KVS browser, SQL console, logs and events.
- A JWKS endpoint at `http://localhost:5173/__forge/jwks.json`, when remotes are configured.
- Web trigger endpoints at `http://localhost:5173/__trigger/<key>`, when web triggers are defined.

On exit (`Ctrl+C`) and every 30 seconds, dev saves the app's state to `<app>/.forge-sim/state/`:

- KVS, Custom Entities and secrets in `entities.json`
- Object Store objects and unexpired pre-signed URLs in `object-store.json`
- web trigger URLs in `web-triggers.json`
- SQL tables and views in `sql.dump`

A save writes every store, empty ones included, so a delete or a dropped table also survives a restart. On the next start, the state is restored before the backend deploys, so scheduled triggers that fire at boot see it. Web trigger URLs stay the same across restarts, and a pre-signed URL keeps working until it expires. If a statement in `sql.dump` fails to replay, the boot stops and prints the statement and the database error. `--clean` deletes the whole state directory, the SQL dump included, before anything loads.

Dev applies `<app>/.forge-sim/mocks.json` before the first deploy and reloads it when the file changes. See [Local development](../local-development/README.md#file-based-mocks-forge-simmocksjson).

`forge-sim dev` deploys the backend the way `sim.deploy()`, the MCP server and the CLI daemon do, with the same checks. The manifest is validated, and every trigger, scheduled trigger, consumer and web trigger must reference a function declared in `modules.function`. You get a warning when one of your `@forge/*` packages is on a different major version from the one forge-sim is verified against. A redeploy on save keeps the app's state and does not fire scheduled triggers. They fire at startup and on a deploy made through the [Tools API](../local-development/dev-tools.md#http-api). If the build fails on save, nothing is deployed, and the previous handlers keep answering until you save code that builds. The build error is printed in the terminal only. A manifest error is also printed, and the server keeps running so you can fix it and save.

### Connecting to a real site

`forge-sim dev` connects to your site at startup when it finds an Atlassian account, stored with `forge-sim auth` or set in [environment variables](../local-development/credentials.md#environment-variables). Product API calls that no mock answers then go to your site. Pass `--offline` to start without credentials. [Credentials](../local-development/credentials.md#forge-sim-dev) describes what dev loads and prints, and how to handle the scheduled triggers that fire before it connects. [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) describes where each unmocked call goes.

### Module Context

UI modules such as `jira:issuePanel` expect product context, for example the issue they are shown on. Set it with the context flags in the options table:

```bash
# Issue panel on PROJ-42, looked up through the product API
forge-sim dev --issue PROJ-42

# Confluence macro with content and space context
forge-sim dev --content 12345 --space MYSPACE

# Context JSON. Keys that are not canonical context fields go into extension.
forge-sim dev --context '{"issueKey":"PROJ-42","customField":"value"}'

# Combined with other flags
forge-sim dev --module my-issue-panel --issue PROJ-42 --port 3000
```

[Setting context in `forge-sim dev`](./module-contexts.md#setting-context-in-forge-sim-dev) describes what each flag fills in, which modules it reaches and how the flags combine.

### Proxy Mode

Use `--proxy` when your Custom UI app has its own dev server, such as webpack, Vite or Parcel. Proxy mode listens on `--port` as given, 5173 by default, and does not move to a free port. Vite's dev server also uses 5173 by default, so start your dev server on another port and pass that URL to `--proxy`:

```bash
npx vite --port 5180
forge-sim dev --proxy http://localhost:5180
```

Then open `http://localhost:5173`. Every page there comes from your dev server. Proxy mode has no module index and no gear menu, and forge-sim renders no UI Kit module in it. The Tools UI and your app's backend run as they do without `--proxy`.

In proxy mode, forge-sim:

- forwards HTTP requests to your dev server
- injects the bridge script into HTML responses, right after `<head>`, so `@forge/bridge` works
- passes WebSocket upgrades through to your dev server, so HMR keeps working
- answers its own routes before proxying: `/__tools/*`, `/__forge/*`, `/__object-store/*` and `…/__LOCALES__/*`, plus `/__trigger/*`, `/x1/*` and `/public/*` when the manifest declares web triggers
- sets one module key in the bridge script, and the proxied page runs as that module. The key is the `--module` key, or else the first UI module in the manifest. With several UI modules, pass `--module` to pick one.
- asks your dev server for uncompressed responses (`accept-encoding: identity`) so it can inject the script

If the port is taken on `127.0.0.1`, dev exits with `EADDRINUSE`. On some systems, macOS among them, a dev server that listens on `localhost` holds only the IPv6 address. Both servers then start on the same port, and a browser that opens `http://localhost:5173` can reach your dev server directly, without the bridge script.

If your dev server is unreachable, forge-sim returns a 502 page with the connection error.

### Theme (dark / light)

`?theme=dark` or `?theme=light` on a module page URL sets the theme that `useTheme()` and `view.getContext().theme` report to your app. A UI Kit page is drawn in the gear menu's color mode whatever the URL says.

```
http://localhost:5173/module/<key>/?theme=dark
http://localhost:5173/module/<key>/?theme=light
```

For a module split into frames, such as a custom field or a macro with a config, add it to the frame URL, for example `/module/<key>--view/?theme=dark`. In proxy mode, add it to the proxied page URL, for example `http://localhost:5173/?theme=dark`. A `?theme=` on the module index does not reach the module you open from it.

[Theme and color mode](./module-contexts.md#theme-and-color-mode) describes what the app is told without `?theme=`, how to see a UI Kit module drawn dark, and how to set the theme in a headless render.

---

## Daemon Commands

These commands work on the CLI daemon, a background process that holds one simulator between commands. Deploy an app with `forge-sim deploy`, then run the other commands against it. The CLI daemon is a separate simulator from `forge-sim dev` and from the MCP server, so these commands do not see the state of a running dev session or MCP session.

| Command | What it does |
|---------|--------------|
| [`deploy`](#forge-sim-deploy) | Deploy an app to the CLI daemon |
| [`invoke`](#forge-sim-invoke) | Call a resolver or another function |
| [`trigger`](#forge-sim-trigger) | Fire a product event trigger |
| [`webtrigger`](#forge-sim-webtrigger) | Fire a web trigger |
| [`scheduled`](#forge-sim-scheduled) | Fire a scheduled trigger |
| [`kvs`](#forge-sim-kvs) | List, read and write KVS keys |
| [`entity`](#forge-sim-entity) | List, read, write and delete Custom Entities |
| [`sql`](#forge-sim-sql) | Run a SQL query |
| [`render`](#forge-sim-render) | Render a UI Kit module and print its first render |
| [`ui`](#forge-sim-ui) | Print the current tree of the last rendered module |
| [`logs`](#forge-sim-logs) | Print the logs |
| [`reset`](#forge-sim-reset) | Clear all state and undeploy the app |
| [`mock`](#forge-sim-mock) | Register product API and GraphQL mocks |
| [`status`](#forge-sim-status) | Show whether the CLI daemon is running |
| [`stop`](#forge-sim-stop) | Stop the CLI daemon |
| [`serve`](#forge-sim-serve) | Run the CLI daemon in the foreground |

The CLI has no command to click or type in a rendered module, wait for content, or mock an `@forge/llm` call. The [MCP server](../ai/mcp.md) has tools for those.

### Daemon Lifecycle

The first command that needs the CLI daemon starts it. Every daemon command except `status`, `stop` and `serve` needs it. The daemon listens on a free port on `127.0.0.1`, so other machines cannot reach it. It writes these files:

| File | Purpose |
|------|---------|
| `~/.forge-sim/daemon.pid` | Process ID |
| `~/.forge-sim/daemon.port` | Port number |
| `~/.forge-sim/daemon.log` | Daemon start, shutdown and fatal-error lines. App output is in `forge-sim logs`. |

The CLI daemon keeps the deployed app and all its data in memory and saves nothing to disk. When it exits, the app and its data are gone. The next command starts an empty daemon, so run `forge-sim deploy` again.

The daemon exits after 30 minutes without a request, or when you run `forge-sim stop`. Any daemon command, `forge-sim status` included, restarts the 30-minute idle timer. When it exits, it stops its MySQL server and deletes the PID and port files. If the process was killed before it could, the next command that needs the daemon finds that the process in the PID file is gone, deletes both files and starts a new daemon.

The daemon inherits its environment from the command that started it, and keeps running the forge-sim version it started with. It does not see environment variables you set later, such as a new API token in `FORGE_SIM_PAT`, a `FORGE_SIM_SITE` or an `ANTHROPIC_API_KEY`. After you change the environment or upgrade forge-sim, run `forge-sim stop`. The next command then starts a daemon with your current environment and version.

The daemon serves the [Tools API endpoints](../local-development/dev-tools.md#http-api) at `http://127.0.0.1:<port>/api/`. It answers a browser page only when the page's `Origin` is a loopback host.

### `forge-sim deploy`

Deploy a Forge app to the CLI daemon.

```bash
forge-sim deploy [appDir]
forge-sim deploy ./my-app --no-reset
forge-sim deploy ./my-app --connect
```

| Option | Description |
|--------|-------------|
| `--no-reset` | Keep the daemon's existing state. Without it, each deploy resets the simulator, which also clears mocks registered with `forge-sim mock`. [`sim.reset()`](./api.md#simreset) lists what a reset clears. |
| `--connect` | Load stored credentials into the daemon after deploying. Product API calls that no mock answers then go to your site. Off by default. `FORGE_SIM_CONNECT=1` also turns it on. |
| `--offline` | Don't load stored credentials. This is the default. |

The command prints the functions, resolvers, triggers and UI modules it deployed. Each deploy also type-checks the app with `tsc --noEmit`. The command prints deploy errors and type errors, and exits 1 if there are any.

Each deploy decides afresh whether to connect, so a deploy without `--connect` unloads the credentials an earlier `--connect` loaded. Credentials in environment variables are read from the daemon's own environment, as [Daemon Lifecycle](#daemon-lifecycle) describes. [Credentials](../local-development/credentials.md#cli-daemon) covers what a connect loads, what the CLI prints and how `FORGE_SIM_CONNECT` applies.

The daemon ignores `<app>/.forge-sim/mocks.json`, which only `forge-sim dev` applies. Register mocks with [`forge-sim mock`](#forge-sim-mock) after each deploy.

### `forge-sim invoke`

Call a function of the deployed app and print the response as JSON.

```bash
forge-sim invoke <key> [--payload payloadJSON]

# Examples
forge-sim invoke getIssue --payload '{"issueKey": "PROJ-1"}'
forge-sim invoke listItems
```

For a resolver, `<key>` is the name passed to `resolver.define()`, not the key of the resolver's function in the manifest. For any other function, such as a trigger or a queue consumer, `<key>` is the function's key in the manifest. `invoke` refuses the function of a web trigger. Fire it with [`forge-sim webtrigger`](#forge-sim-webtrigger).

The payload may also be passed positionally, as in `forge-sim invoke getIssue '{...}'`. The function's return value is under `result` in the response. If the function throws, the command prints the error and exits 1.

### `forge-sim trigger`

Fire a product event trigger.

```bash
forge-sim trigger <event> [--data dataJSON]

# Example
forge-sim trigger avi:jira:created:issue --data '{"issue": {"key": "PROJ-1"}}'
```

The data may also be passed positionally, as in `forge-sim trigger <event> '{...}'`.

### `forge-sim webtrigger`

Fire a web trigger, as if an HTTP request reached the trigger's URL. `<key>` is the web trigger's key in the manifest. The command prints the handler's `WebTriggerResponse` as JSON. It exits 1 if the response status is 5xx, which is what a handler error or a malformed response produces.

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
| `--method <verb>` | HTTP method. The default is `GET`, or `POST` when `--data` is given. |
| `--data <body>` | Request body. Valid JSON is re-serialized compactly before it reaches the handler, so it may not match your text byte for byte. Any other text is sent as is. |
| `--path <userPath>` | Extra path appended after the trigger URL, for example `/hooks/push` |
| `--header 'Name: value'` | Request header. Repeat it for more headers. |
| `--query 'name=value'` | Query parameter. Repeat it for more parameters. |

The request carries only the headers you pass. If the handler checks `Content-Type`, pass `--header 'Content-Type: application/json'`.

### `forge-sim scheduled`

Fire a scheduled trigger. `<triggerKey>` is the scheduled trigger's key in the manifest.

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

Custom Entity Store operations. Custom Entities live in their own store, so `forge-sim kvs list` does not show them. Once the deployed manifest declares entities under `app.storage.entities`, a write to an undeclared entity name fails with `ENTITY_NOT_FOUND`, and a value that breaks the entity's schema fails with `VALIDATION_ERROR`. With no entities declared, any name is accepted.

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

Run a SQL query against the app's Forge SQL database, which is a local MySQL 8.4 server.

```bash
forge-sim sql <query>

# Examples
forge-sim sql "SELECT * FROM objectives"
forge-sim sql "SHOW TABLES"
forge-sim sql "DESCRIBE users"
```

### `forge-sim render`

Render a UI Kit module headlessly in the CLI daemon, and print its ForgeDoc tree and context. A [ForgeDoc](./renderer.md#forgedoc) is the UI tree that `@forge/react` produces.

```bash
forge-sim render <moduleKey> [--issue KEY] [--content ID] [--space KEY] [--context JSON]
```

`render` prints the tree from the module's first render. A module that loads its data with `invoke` in an effect shows its loading state there. Run [`forge-sim ui`](#forge-sim-ui) afterwards to print the tree with the data the resolver returned. The CLI has no command that waits for content, so if the resolver is slow, run `forge-sim ui` again.

`--issue`, `--content` and `--context` set the context of the module you name, whatever it renders on. With `--content`, `--space` is the space to use when the content can't be fetched or has none. On its own, `--space` sets the space only on a [Confluence space module](./module-contexts.md#confluence-space-modules), and only when you pass no `--context`. `render` has no `--project` flag. [Setting context in `forge-sim dev`](./module-contexts.md#setting-context-in-forge-sim-dev) describes what each flag fills in.

### `forge-sim ui`

Print the current ForgeDoc tree of the module the CLI daemon rendered last. The tree includes every update since [`forge-sim render`](#forge-sim-render), such as the data an effect loaded. A deploy renders nothing, so run `forge-sim render` first.

```bash
forge-sim ui
```

### `forge-sim logs`

Print the CLI daemon's logs, including `console.*` output from app code.

```bash
forge-sim logs
```

### `forge-sim reset`

Clear all simulator state, undeploy the app, and unload the credentials an earlier `forge-sim deploy --connect` loaded. The mocks registered with `forge-sim mock` are cleared too. [`sim.reset()`](./api.md#simreset) lists everything a reset clears. Run `forge-sim deploy` again, and register your mocks again, before invoking anything.

```bash
forge-sim reset
```

### `forge-sim mock`

Register mock responses in the CLI daemon.

```bash
forge-sim mock routes <product> '<routesJSON>'
forge-sim mock graphql '<operationsJSON>'

# Example
forge-sim mock routes jira '{"GET /rest/api/3/version/10001": {"id":"10001"}}'
```

For `mock routes`, `<product>` is `jira`, `confluence`, `bitbucket`, `stargate` or a remote key from the manifest. The JSON maps `"METHOD /path"` to a response, in the same form as a product's routes in [`.forge-sim/mocks.json`](../local-development/README.md#file-based-mocks-forge-simmocksjson). For `mock graphql`, the JSON maps operation names to response bodies. Each call adds to the mocks already registered, and a route or operation you register again gets the new response.

A `forge-sim deploy` without `--no-reset` and a `forge-sim reset` both clear registered mocks, so register them after deploying.

### `forge-sim status`

Show whether the CLI daemon is running, with its PID, port, uptime, idle timeout and deployed app. It does not start a daemon. If the process in the PID file is gone, it prints `Daemon: stale PID file (PID <pid> is dead)`, deletes the PID and port files, and exits 1.

```bash
forge-sim status
```

### `forge-sim stop`

Stop the CLI daemon. Its deployed app and data are lost. Without this command, the daemon exits after 30 minutes without a request.

```bash
forge-sim stop
```

### `forge-sim serve`

Run the CLI daemon in the foreground, for debugging the daemon itself. It listens on the port you pass, or on a free port without `--port`. It writes the same PID and port files as a background daemon, so the other commands use it while it runs. Its log lines go to the terminal as well as to `daemon.log`. Run `forge-sim stop` first if a background daemon is running, and press `Ctrl+C` to stop the foreground one.

```bash
forge-sim serve [--port=N]
```

---

## `forge-sim auth`

Manage Atlassian accounts, third-party provider credentials and the Anthropic key. See [Talking to Atlassian APIs](../local-development/atlassian-apis.md) and [Credentials](../local-development/credentials.md) for details.

```bash
# Atlassian accounts (API token)
forge-sim auth                # Add an account, or pick the default when accounts exist
forge-sim auth --list         # List configured accounts
forge-sim auth --remove ID    # Remove a specific account
forge-sim auth --clear        # Empty the global credentials file, keep the Anthropic key
forge-sim auth --clear-all    # Same, and also remove the Anthropic key
forge-sim auth --local        # Store credentials in ./.forge-sim/credentials.json
forge-sim auth --llm          # Configure Anthropic API key (for @forge/llm)
forge-sim auth --llm --clear  # Remove the stored Anthropic API key

# External auth providers (third-party OAuth), run from the app directory
forge-sim auth --provider google          # Authorize one provider
forge-sim auth --provider google --secret # Same, with a reworded secret prompt
forge-sim auth --providers                # Authorize every provider in the manifest
forge-sim auth --providers --list         # Show auth status for all providers
```

When accounts exist, `forge-sim auth` lists them first. Picking one makes it the default, and the last entry adds a new account.

`--local` stores credentials in `./.forge-sim/credentials.json`, so run it from the app directory. For that app, this file is used instead of `~/.forge-sim/credentials.json`. The two files are not merged. Without `--local`, `--list` and `--remove` act only on the global file. `--clear` and `--clear-all` always empty the global file, and empty the app's local file only when you add `--local`. A local file left behind keeps that app connected.

The provider commands read `providers.auth` and `remotes` from `./manifest.yml`, so run them from the app directory. A provider token is stored under your default Atlassian account, so add an account with `forge-sim auth` first. Without one, the command saves the client secret and stops before it opens the browser. The flow listens for the provider's callback on port 5173, so stop `forge-sim dev` first or authorize from the Providers tab of its Tools UI. The token is written to `<app>/.forge-sim/credentials.json` along with a copy of your accounts. From then on, that file is used for the app instead of `~/.forge-sim/credentials.json`.

`--provider <key>` asks for the client secret when none is stored, and stops if you leave it empty. `--secret` changes only the wording of that prompt, and does not replace a stored secret. To change a stored secret, edit or delete its entry in `<app>/.forge-sim/providers.json`, where client secrets are stored with mode 0600. See [Talking to third-party APIs](../local-development/third-party-apis.md) for details.
