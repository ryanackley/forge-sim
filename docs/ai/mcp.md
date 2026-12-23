# MCP Server

`forge-sim-mcp` gives AI agents a headless forge-sim simulator through the [Model Context Protocol](https://modelcontextprotocol.io/).

## Transport and client configuration

The server speaks MCP over stdio. Your client starts it from an entry in its config and keeps it running. [First MCP session](./README.md#first-mcp-session) gives the two entries, one for a global install and one for `npx`, and says where they go. `forge-sim-mcp --help` prints the server's options.

The server holds one simulator for the life of its process, so every tool call in a session shares state. The state is lost when the client restarts the server.

The `forge-sim` CLI commands, such as `deploy` and `invoke`, talk to a separate process, the CLI daemon, over HTTP. The CLI daemon is not an MCP server and shares no state with `forge-sim-mcp`. [Daemon Lifecycle](../reference/cli.md#daemon-lifecycle) says how it starts and stops.

## Talking to real Atlassian APIs and providers

The MCP server stays offline unless you start it connected, even when `forge-sim auth` has stored an account. Offline, an Atlassian product API call that no mock answers fails, and `withProvider()` calls get no stored token. Some calls leave your machine even then, as [What leaves your machine](./README.md#what-leaves-your-machine) lists.

To send the app's unmocked calls to your Atlassian site and your provider endpoints, start the server with `--connect`:

```json
{
  "mcpServers": {
    "forge-sim": {
      "command": "forge-sim-mcp",
      "args": ["--connect"]
    }
  }
}
```

With the `npx` entry, put the flag after the binary: `"args": ["-y", "-p", "forge-sim", "forge-sim-mcp", "--connect"]`. The Claude Code plugin starts its server with no flags. To connect, configure a server by hand, as [Connecting a real account](./README.md#connecting-a-real-account) describes.

You can set `FORGE_SIM_CONNECT=1` in the server's `env` block instead. Put credentials you pass as environment variables in the same block, because a client may start the server without the variables exported in your shell profile. `FORGE_SIM_PAT` holds the API token:

```json
{
  "mcpServers": {
    "forge-sim": {
      "command": "forge-sim-mcp",
      "args": [],
      "env": {
        "FORGE_SIM_CONNECT": "1",
        "FORGE_SIM_SITE": "mysite.atlassian.net",
        "FORGE_SIM_EMAIL": "you@example.com",
        "FORGE_SIM_PAT": "ATATT3x..."
      }
    }
  }
}
```

You store credentials with `forge-sim auth`, outside the MCP session. [Credentials: MCP server](../local-development/credentials.md#mcp-server) says what connecting loads, and [Environment variables](../local-development/credentials.md#environment-variables) lists every variable.

On a connected server, each `forge_deploy` loads credentials again after it deploys. When it loads an Atlassian account or a provider token, its response includes an `auth` block saying what connected. You can call `forge_auth_status` at any time. It reports the connect `policy`, the current account, provider tokens, the manifest's providers and whether an Anthropic key is set.

On an offline server, both tools tell you when `--connect` would load an Atlassian account. `forge_deploy` returns `auth.atlassian.credentialsFound` and a `hint`, and `forge_auth_status` returns `atlassian.available` and a `hint`.

A registered mock answers ahead of your site, whatever status it returns. [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) says where each unmocked call goes. `forge_deploy` clears registered mocks unless you pass `reset: false`. On a connected server, a call whose mock a deploy cleared goes to your site, so register mocks again after each deploy.

## Overlap with `forge-sim dev`

The MCP server, the CLI daemon and `forge-sim dev` are separate processes. Each holds its own simulator, with its own in-memory KVS, embedded MySQL instance, queues, logs and deployed app. Nothing you do in one is visible in the others at runtime.

`forge-sim kvs list` and the other daemon commands show the CLI daemon's state, not the MCP session's or the dev server's. Use `forge_kvs_list` to inspect the MCP session, and the [Tools UI](../local-development/dev-tools.md) to inspect `forge-sim dev`. The Tools UI is at `/__tools/` on the URL `forge-sim dev` prints, port 5173 by default.

What they do share is the `.forge-sim/` directory on disk. Keep it out of git, as [The `.forge-sim/` directory](../local-development/README.md#the-forge-sim-directory) explains. This table shows which of its files the processes share.

| Path | Shared? | Notes |
|------|---------|-------|
| `credentials.json` | ✅ Shared | Atlassian accounts and provider tokens. When the app directory has its own `.forge-sim/credentials.json`, the simulator reads only that file. Otherwise it reads `~/.forge-sim/credentials.json`. [When stored credentials are used](../local-development/credentials.md#when-stored-credentials-are-used) says when each channel reads it. |
| `providers.json` | ✅ Shared | OAuth client secrets for manifest providers. |
| `variables.json` | ✅ Shared | Environment variables, read at deploy time by every process. |
| `fit-keys/` | ✅ Shared | FIT signing keys for remotes. Because they are shared, your remote backend's cached JWKS stays valid whichever process signs the request. |
| `bundles/` | ✅ Shared | Resolver bundle cache. Each deploy writes fresh files, so concurrent use is safe. |
| `state/` | ❌ Dev mode only | Persisted KVS, Object Store, web trigger URL and SQL state, saved and restored by `forge-sim dev`. The MCP server, the CLI daemon and the test library don't read or write it. A value set with `forge_kvs_set` doesn't appear in dev mode, and dev-mode data doesn't appear in `forge_kvs_list`. |

You can run `forge-sim dev` and an MCP session against the same app directory at the same time. They won't corrupt each other's data, and neither sees the other's.

## Tools

<!-- BEGIN:STATS_COMPACT -->
3,588 tests · 41 MCP tools · 4 MCP resources
<!-- END:STATS_COMPACT -->

Where the [Tools HTTP API](../local-development/dev-tools.md#http-api) has an equivalent route, it uses the same field names as these tools (`triggerKey`, `queueKey`, `events`, `{ value }`). It covers fewer tools and options, though. For example, its SQL route takes no bind params, its invoke route takes no `extension`, and its render route takes no `projectKey` or `macroConfig`. Check the HTTP API reference before reusing a tool's arguments.

| Tool | Description |
|------|-------------|
| `forge_deploy` | Deploy a Forge app from a directory. Resets simulator state, mocks included, unless `reset: false`. Loads stored credentials only when the server runs with `--connect` or `FORGE_SIM_CONNECT=1` |
| `forge_sim_info` | Return the server process's version, PID, start time, loaded `mcp-server.js` mtime, stale flag, auto-restart setting and connect policy. Check it before debugging confusing tool errors |
| `forge_invoke` | Call a function with a payload. For a resolver, `functionKey` is the name passed to `resolver.define()`. For any other function, such as an action, workflow, JQL, custom field value or pre-uninstall function, it is the manifest function key, and the function is called with the convention of its kind |
| `forge_fire_trigger` | Simulate product event triggers |
| `forge_fire_scheduled_trigger` | Fire a scheduled trigger by key |
| `forge_fire_web_trigger` | Fire a web trigger by key as a simulated HTTP request. The handler is called with `(request, context)`, and the tool returns `{ statusCode, headers, body }` |
| `forge_ui_render` | Render a UI module by manifest key and return its ForgeDoc. Inline-config macros also return their MacroConfig tree |
| `forge_ui_wait_for` | Wait for text to appear in a module's rendered tree. Use it after `forge_ui_render` or `forge_ui_interact` when content arrives through an async `useEffect → invoke()` chain |
| `forge_ui_state` | Get the current ForgeDoc UI tree |
| `forge_ui_interact` | Click buttons and fire events on components found by type or text |
| `forge_ui_fill_form` | Fill form fields by name and optionally submit. Sends each field type the event shape it expects, such as an option object for Select or a checked boolean for Checkbox, and settles pending effects first. Prefer it over `forge_ui_interact` for form input |
| `forge_kvs_get` | Get a KVS value by key |
| `forge_kvs_set` | Set a KVS value for test setup |
| `forge_kvs_list` | List KVS contents, optionally filtered by key prefix |
| `forge_objectstore_list` | List Object Store object metadata, optionally filtered by bucket |
| `forge_objectstore_get` | Get an object's metadata and content: UTF-8 for text types, base64 otherwise, capped at 64 kB |
| `forge_objectstore_put` | Seed an object directly for test setup |
| `forge_objectstore_delete` | Delete an object by key |
| `forge_objectstore_create_download_url` | Create a pre-signed download URL that works with curl, including Range requests |
| `forge_variables_set` | Set ephemeral environment variables. They take effect at the next deploy |
| `forge_variables_unset` | Remove an ephemeral env variable |
| `forge_variables_list` | List env variables from all sources, with encrypted values masked |
| `forge_queue_push` | Push events to a queue |
| `forge_queue_state` | Inspect queue jobs and event log |
| `forge_logs` | Get simulator logs and captured `console.*` output |
| `forge_sql_execute` | Execute a SQL query, with optional bind params, against the simulator's MySQL database |
| `forge_sql_migrate` | Run idempotent database migrations |
| `forge_sql_schema` | Inspect database schema |
| `forge_entity_get` | Get a Custom Entity by name and key |
| `forge_entity_set` | Create or update a Custom Entity, with an optional `options` object that takes `ifNotExists` and `ttlSeconds`. Applies the same key, value and schema checks as app code |
| `forge_entity_delete` | Delete a Custom Entity |
| `forge_entity_query` | Query entities with indexes, filters, sorting and pagination. The page size is 1 to 100, default 10 |
| `forge_entity_list` | List all entities and schemas |
| `forge_auth_status` | Show the connect policy, the Atlassian account, third-party provider tokens, manifest providers and whether an Anthropic key is set |
| `forge_mock_routes` | Register mock HTTP responses for the Jira, Confluence and Bitbucket APIs, remotes, provider remotes or `stargate`, the gateway. A `stargate` route answers `requestAtlassian` calls, and `requestGraph` calls that no operation mock answers |
| `forge_mock_graphql` | Register mock GraphQL operation responses. They answer the app's `requestGraph` and `requestTeamworkGraph` calls and win over a `stargate` route mock |
| `forge_llm_mock` | Queue mock responses for `@forge/llm` `chat()` and `stream()` calls |
| `forge_llm_history` | Inspect captured `@forge/llm` `chat()` and `stream()` call history |
| `forge_realtime_publish` | Publish events to a Forge Realtime channel |
| `forge_realtime_state` | Inspect realtime subscriptions and event log |
| `forge_reset` | Clear all simulator state, mocks included, undeploy the app and drop every SQL table, as [`sim.reset()`](../reference/api.md#simreset) does. Ephemeral variables, provider tokens, client secrets and a loaded Anthropic key survive. A `--connect` site connection is dropped until the next `forge_deploy` |

## Mock arguments

`forge_deploy` clears registered mocks unless you pass `reset: false`, so register them after you deploy.

`forge_mock_routes` takes a `product` and a `routes` map. The product is `jira`, `confluence`, `bitbucket`, a remote key from `manifest.yml` or `stargate`. Each route key is `"METHOD /path"`. Paths match by prefix, and the longest matching prefix wins. A plain JSON value is the body of a `200` response. For any other status, or to set headers, write the tagged object that `mockResponse()` builds in the test library:

```json
{
  "product": "jira",
  "routes": {
    "GET /rest/api/3/myself": { "accountId": "user-123" },
    "PUT /rest/api/3/issue/FAIL-1": { "__forgeSimMockResponse": true, "status": 500, "body": { "error": "boom" } },
    "POST /rest/api/3/search/jql": {
      "__forgeSimMockResponse": true,
      "status": 429,
      "body": { "msg": "slow down" },
      "headers": { "Retry-After": "60" }
    }
  }
}
```

In the tagged object, `status` is required, and `body` and `headers` are optional. A second call for the same product adds its routes to the ones already registered, and a route key you register again gets the new response.

Once you mock any route for a remote key, every call to that remote stays local, and a path with no matching route gets a `404` whose message is `No mock route matched: <METHOD> <path>`. A provider remote that `withProvider()` calls works the same way. [What forge-sim sends](../local-development/remotes.md#what-forge-sim-sends) describes how an unmocked remote call is sent.

`forge_mock_graphql` takes an `operations` map from operation name to response body. A `"*"` entry answers any operation that no other entry names:

```json
{ "operations": { "GetIssue": { "data": { "issue": { "key": "TEST-1" } } } } }
```

`forge_llm_mock` queues one response for the app's next `@forge/llm` call, `chat()` or `stream()`. Responses are used in the order you queue them. `content` is a string or an array of `{ "type": "text", "text": "..." }` blocks. `tool_calls` and `finish_reason` are optional:

```json
{
  "content": "I need to look that up.",
  "tool_calls": [
    {
      "id": "call_1",
      "type": "function",
      "index": 0,
      "function": { "name": "searchIssues", "arguments": { "query": "auth bugs" } }
    }
  ],
  "finish_reason": "tool_use"
}
```

Without `finish_reason`, a response with tool calls finishes with `tool_use` and any other response with `end_turn`. `forge_llm_history` returns each call that got a response, with the prompt and the response.

## Resources (4)

| URI | Description |
|-----|-------------|
| `forge://manifest` | Summary of the deployed manifest: app, functions, UI modules, consumers, triggers, scheduled triggers and resources |
| `forge://functions` | Registered resolver functions |
| `forge://triggers` | Registered triggers and events |
| `forge://state` | Snapshot of KVS, the last 50 queue events and the current UI tree |

## Common gotchas

### The MCP server serves stale code after a forge-sim rebuild

If you work on forge-sim itself and MCP calls fail with "method is not a function" right after you rebuild `dist/`, the long-running MCP server still has the old code in memory.

When the server runs from a checkout or an npm-linked install, it checks on every response whether `dist/mcp-server.js` has changed since it started. For a copy installed under `node_modules`, set `FORGE_SIM_STALE_CHECK=on` to turn the check on. `FORGE_SIM_STALE_CHECK=off` turns it off. When the file on disk is newer, the server restarts itself. The response in flight was produced by the old code, so it carries a `♻️ STALE ... auto-restarting` notice. The server exits right after replying, and the MCP client respawns it with the new code on the next tool call. In-memory simulator state is lost with the old process, so call `forge_deploy` again before you invoke anything.

`forge_sim_info` reports the server's PID, start time, stale flag and auto-restart setting. Set `FORGE_SIM_STALE_AUTORESTART=off` to get a warning instead of a restart, then stop the process yourself with `kill <pid>`. In that mode the simulator state stays in memory until you stop the process.

After you upgrade forge-sim, a running server keeps the version it started with until the client restarts it. The check is off for a copy installed under `node_modules`, which includes a global install and the `npx` entry, so restart the server from your client after you upgrade.
