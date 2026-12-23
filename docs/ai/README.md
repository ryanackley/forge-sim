# AI-driven development

forge-sim gives an AI agent a simulated Forge runtime on your machine. The agent can deploy an app, invoke resolvers, fire triggers, render UI Kit modules, read and seed KVS, Custom Entities and SQL, and read logs. It needs no Atlassian account and no permission to deploy.

## Choose a surface

| Surface | Needs | Covers |
|---|---|---|
| Claude Code plugin | Claude Code, and Node.js 22.18 or later with npm | The `forge-local-dev` skill, which teaches the agent the develop-and-test loop, and the MCP server, which the plugin starts offline with `npx` |
| MCP server | A client that runs stdio MCP servers, and Node.js 22.18 or later | Every tool in the [tool list](./mcp.md#tools), including clicking, filling forms, waiting for content and mocking `@forge/llm` |
| CLI | A shell, Node.js 22.18 or later, and `npm install -g forge-sim` | Deploy, invoke, fire triggers, render, read the UI tree, read and write KVS and Custom Entities, run SQL, read logs, mock routes and GraphQL, reset |

Use the MCP server if your client supports MCP. The CLI has no command to click, fill a form, wait for content or mock an LLM call. An agent on the CLI can render a module and read its tree, but it cannot interact with it.

The MCP server, the CLI daemon and `forge-sim dev` each run their own simulator. An app deployed through the CLI is not deployed in the MCP server. The plugin's server and a server you configure by hand are also two separate simulators. If you run both, for example to [connect a real account](#connecting-a-real-account), turn one off in your client or tell the agent which one to use.

To use the skill with another agent, copy `skills/forge-local-dev/` from this repository into that agent's skills directory and configure the MCP server by hand.

## First MCP session

In Claude Code, the plugin installs the skill and configures the server:

```
/plugin marketplace add ryanackley/forge-sim
/plugin install forge-sim@forge-sim
```

To configure the server by hand, add an entry under `mcpServers` in your client's config. In Claude Code, that file is `.mcp.json` at the root of your project. Other clients take the same `command` and `args` in their own config file, most of them under the same `mcpServers` key.

If you installed forge-sim globally with `npm install -g forge-sim`:

```json
{
  "mcpServers": {
    "forge-sim": {
      "command": "forge-sim-mcp",
      "args": []
    }
  }
}
```

Without a global install, `npx` downloads forge-sim from npm and runs it. The plugin uses this entry:

```json
{
  "mcpServers": {
    "forge-sim": {
      "command": "npx",
      "args": ["-y", "-p", "forge-sim", "forge-sim-mcp"]
    }
  }
}
```

The client starts the server and talks to it over stdin and stdout, so you do not start `forge-sim-mcp` yourself. Started in a terminal, it waits for a client on stdin and does nothing else.

To check that the client started the server, ask the agent to call `forge_sim_info`. It returns the server's version and whether it connects to a real site. If the agent has no `forge_sim_info` tool, the client has not started the server.

Then give the agent a first task. Use the app's absolute path, because the server resolves a relative path against the directory the client started it in:

```text
Deploy the Forge app at <absolute path to the app>. Render the <module key> module,
wait until it shows "<text you expect>", and show me the tree.
```

`forge_ui_render` returns the module's first render, which is often a loading state. `forge_ui_wait_for` waits for the text and returns the tree once it appears.

`forge_deploy` resets the simulator before it deploys, which clears stored data and registered mocks. [`sim.reset()`](../reference/api.md#simreset) lists everything a reset clears. Seed data and register mocks after you deploy, or deploy with `reset: false` to keep them. [Mock arguments](./mcp.md#mock-arguments) shows how to call `forge_mock_routes` and `forge_mock_graphql`. The server ignores `<app>/.forge-sim/mocks.json`, which only `forge-sim dev` reads.

[MCP server](./mcp.md) lists every tool and resource.

## First CLI session

Install forge-sim globally so the `forge-sim` command is on your path:

```bash
npm install -g forge-sim
```

The first command starts a background process, the CLI daemon, which keeps the simulator's state in memory between commands. It exits after 30 minutes without a request, or when you run `forge-sim stop`, and the state goes with it. [Daemon Lifecycle](../reference/cli.md#daemon-lifecycle) has the details. Unless you pass `--no-reset`, each `forge-sim deploy` resets the simulator first and clears registered mocks, so seed data and register mocks after you deploy.

```bash
forge-sim deploy ./my-forge-app
forge-sim invoke getIssues '{"project": "PROJ"}'
forge-sim render issue-panel --issue PROJ-1
forge-sim ui
forge-sim kvs list
forge-sim sql "SELECT * FROM objectives"
forge-sim logs
```

For a resolver, the key `forge-sim invoke` takes is the name passed to `resolver.define()`. For any other function it is the manifest function key.

`forge-sim render <moduleKey>` renders a UI module in the daemon and prints its first render. A module that loads its data in an effect shows its loading state there. The CLI cannot wait for content, so run `forge-sim ui` a moment later to print the tree as it is then. Set the module's context with `--issue`, `--content`, `--space` or `--context`. A deploy renders nothing, so `forge-sim ui` has nothing to show until `forge-sim render` has run.

Register route mocks with `forge-sim mock routes <product> '<json>'`, where the product is `jira`, `confluence`, `bitbucket`, `stargate` or a remote key. Register GraphQL mocks with `forge-sim mock graphql '<json>'`. The daemon ignores `<app>/.forge-sim/mocks.json`, which only `forge-sim dev` reads.

The list below holds the commands an agent uses and is short enough to paste into its prompt. The [CLI reference](../reference/cli.md#daemon-commands) has every flag.

```text
forge-sim deploy <appDir> [--no-reset]      Deploy an app to the daemon
forge-sim invoke <key> [json]               Call a resolver by its resolver.define() name,
                                            or another function by its manifest key
forge-sim trigger <event> [json]            Fire a product event trigger
forge-sim scheduled <triggerKey>            Fire a scheduled trigger
forge-sim webtrigger <key> [--data body]    Fire a web trigger as an HTTP request
forge-sim render <moduleKey> [--issue KEY]  Render a UI module and print its first render
forge-sim ui                                Print the current tree of the last render
forge-sim kvs list | get <key> | set <key> <json>
                                            Read and write KVS
forge-sim entity list | get | set | delete  Read and write Custom Entities
forge-sim sql "<query>"                     Run SQL against the app's database
forge-sim logs                              Print logs and the app's console output
forge-sim mock routes <product> <json>      Register route mocks
forge-sim mock graphql <json>               Register GraphQL operation mocks
forge-sim reset                             Clear all state and undeploy the app
forge-sim status                            Show the daemon's PID, port and deployed app
forge-sim stop                              Stop the daemon
```

## Staying offline, and connecting

### What leaves your machine

The following go over the network on every channel, whether or not you connect. That includes a test, `forge-sim dev`, the MCP server and the CLI daemon.

- The first time forge-sim starts MySQL on a machine, it downloads a MySQL 8.4 server binary of a few hundred MB and caches it in the OS temp directory under `mysqlmsn/binaries`. Later starts use the cache. If a MySQL 8.4 `mysqld` is on your PATH, forge-sim runs that one and downloads nothing. MySQL starts when something first queries it, such as the app's first `@forge/sql` call. On a CI runner that starts empty, cache that directory.
- An unmocked `invokeRemote` goes to the remote's `baseUrl` from the manifest. Once you mock any route for that remote key, its calls stay local, and a path with no mock gets a 404.
- A `withProvider()` call goes to the provider when the simulator holds a token for that provider and nothing is mocked for the provider's remote. A token a test seeds with `sim.externalAuth.setToken()` counts.
- An unmocked `@forge/llm` call goes to Anthropic when `ANTHROPIC_API_KEY` is set in the environment of the process that runs the simulator, and the call is billed to that key. That process is your test runner, `forge-sim dev`, the MCP server or the CLI daemon.
- A `fetch()` from the app's code to an external URL goes to that URL.

To keep `@forge/llm` calls local, queue mock responses. A queued mock answers ahead of the key. In a test, queue them with `sim.llm.mockResponse()`, as [Mocking @forge/llm](../testing/README.md#mocking-forgellm) shows. Over MCP, queue them with `forge_llm_mock`. The CLI has no LLM mock command, so start the daemon from a shell without the key. The daemon keeps the environment of the command that first started it. After you unset the key, run `forge-sim stop`, and the next command starts a new daemon without it.

The HTTP and WebSocket servers forge-sim starts listen on 127.0.0.1 only, and so does MySQL.

### Connecting a real account

The MCP server and the CLI daemon stay offline until you ask them to connect, even when `forge-sim auth` has stored an account. `forge-sim dev` connects by default.

- The MCP server connects when it is started with `--connect`, or with `FORGE_SIM_CONNECT=1` in its environment. [Talking to real Atlassian APIs and providers](./mcp.md#talking-to-real-atlassian-apis-and-providers) shows the config. The plugin starts its server without flags. To connect, configure a second server by hand with `--connect`. The agent then has two forge-sim servers, each with its own simulator, so turn the plugin's server off in your client or tell the agent which one to use.
- The CLI daemon connects for each `forge-sim deploy --connect`, or a `forge-sim deploy` run with `FORGE_SIM_CONNECT=1`. A deploy that does not connect unloads the credentials an earlier deploy loaded.

Once a channel connects, unmocked product API calls, `withProvider()` calls and `@forge/llm` calls can reach real services. A route you mock keeps answering locally. [When stored credentials are used](../local-development/credentials.md#when-stored-credentials-are-used) says what connecting loads and how each channel decides, and [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) says where each unmocked call goes.

## In this section

- [MCP server](./mcp.md): client configuration, connecting, mock arguments, the tool list and resources.
- [CLI reference: daemon commands](../reference/cli.md#daemon-commands): every flag of the commands above.
