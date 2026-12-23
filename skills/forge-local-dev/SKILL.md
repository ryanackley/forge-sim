---
name: forge-local-dev
description: Iterate on Atlassian Forge apps locally with forge-sim, the Forge runtime simulator. Use when the user wants to test a Forge app without deploying to Atlassian cloud, run a macro/panel/resolver/trigger locally, drive a fast iterate loop, inspect KVS/SQL/queue state, write automated tests, or build a Forge app from scratch with local-first testing in mind. forge-sim has four channels. The MCP server's tools drive headless iteration in chat, the CLI runs the same loop from a shell, the test library (`createSimulator()` from `'forge-sim'`) runs vitest/jest tests, and `forge-sim dev` shows a UI Kit or Custom UI module in a browser. Complements the Atlassian forge-skills plugin, where forge-app-builder owns scaffolding (forge create), forge-app-review owns pre-deploy audit, and this skill owns the develop-and-test loop in between. Do not use for deploying to Atlassian cloud or scaffolding a new app from scratch (defer to forge-app-builder), or for debugging a deployed production app (defer to forge-debugger).
license: Apache-2.0
labels:
  - forge
  - atlassian
  - testing
  - local-development
---

# Forge Local Dev (forge-sim Workflow)

This skill drives the iterate phase of Forge app development with
[forge-sim](https://github.com/ryanackley/forge-sim), a local Forge runtime
simulator.

## When to use this skill

Use when the user is:

- Building a Forge app and wants a fast feedback loop without `forge deploy`
- Asking to test a macro, panel, resolver or trigger locally
- Debugging app logic and needs to invoke resolvers, fire triggers or render UI without a round trip to Atlassian
- Inspecting KVS, SQL, queue, or entity-store state during development
- Writing automated tests (vitest/jest) for an app's resolvers, triggers, queues, or SQL persistence
- Trying an app in different contexts, such as other issue keys, content IDs or spaces, before deploying it

Do not use this skill for:

- Deploying to Atlassian cloud with `forge deploy`. Use `forge-app-builder`.
- Scaffolding a brand-new app from nothing. Use `forge-app-builder`.
- Pre-deploy security and cost audits. Use `forge-app-review`.
- Debugging a deployed app's production failures. Use `forge-debugger`.

## Where this skill fits

```
┌────────────┐    ┌──────────────────────────┐    ┌──────────────┐    ┌────────────┐
│  Scaffold  │ →  │     Iterate (here)       │ →  │   Review     │ →  │   Deploy   │
│            │    │                          │    │              │    │            │
│ forge      │    │   forge-sim              │    │ forge-app-   │    │ forge-app- │
│ -app-      │    │   (this skill)           │    │ review       │    │ builder    │
│ builder    │    │                          │    │              │    │            │
│            │    │  ┌──────┐  ┌──────────┐  │    │ security,    │    │ forge      │
│ forge      │    │  │ MCP  │  │   test   │  │    │ cost,        │    │ deploy,    │
│ create     │    │  │ CLI  │  │ library  │  │    │ perf,        │    │ install    │
│ login      │    │  │ live │  │  tests   │  │    │ triggers     │    │            │
│            │    │  │ iter │  │ (vitest) │  │    │              │    │            │
│            │    │  └──────┘  └──────────┘  │    │              │    │            │
│            │    │                          │    │              │    │            │
│            │    │  forge-sim dev for a     │    │              │    │            │
│            │    │  browser view            │    │              │    │            │
└────────────┘    └──────────────────────────┘    └──────────────┘    └────────────┘
                            ▲
                            │
                    ────────┴────────
                    iterate until happy
                    (no forge deploy)
```

## Prerequisites

| Tool | Required? | Purpose |
|---|---|---|
| forge-sim MCP server | ✅ Required for Steps 2–3, or the CLI in its place | Provides `forge_deploy`, `forge_invoke`, `forge_ui_render`, `forge_ui_interact`, `forge_logs` and the other `forge_*` tools. It comes with the forge-sim plugin. Without the plugin, register an MCP server named `forge-sim` with command `npx` and args `["-y", "-p", "forge-sim", "forge-sim-mcp"]`. The prefix in front of the tool names depends on how the client registered the server. The examples in this skill use `mcp__forge-sim__`. |
| forge-sim CLI | ⚠️ Fallback for Steps 2–3 | The `forge-sim` command, which you run through a shell when the client has no MCP support. Run it as `npx -y forge-sim <command>` if `forge-sim` is not on the PATH. See [Through the CLI](#through-the-cli). |
| forge-sim npm package | ✅ Required for Step 4 | Automated tests import `forge-sim` from the app's own dependencies (`npm install -D forge-sim`) and need Node 22.18 or later. They do not use the MCP server. |
| Forge MCP server (`https://mcp.atlassian.com/v1/forge/mcp`) | ⚠️ Recommended | Live Forge docs, manifest syntax, module config, UI Kit and backend API guides. Use it to check Forge facts, because your training data on Forge is often out of date. No step needs it. |
| Atlassian forge-skills plugin | ⚠️ Recommended | Provides the `forge-app-builder`, `forge-app-review`, `forge-debugger` and `forge-connector` skills. This skill hands every phase except iteration to them. To install it, run `/plugin marketplace add atlassian/forge-skills` and then `/plugin install forge-skills@atlassian-forge-skills`. |
| ADS MCP server (`https://mcp.atlassian.com/v1/ads/public/mcp`) | Optional | Atlaskit component, token and icon lookup, for Custom UI work. UI Kit apps don't use it. |

If the forge-sim MCP tools are missing, use the CLI when you have a shell. Otherwise stop and tell the user how to install the MCP server. The tools are missing only when none of the `forge_*` tools are available under any prefix. If something else the current step needs is missing, such as the forge-sim package for Step 4, stop and tell the user how to install it. A missing Forge MCP server or forge-skills plugin is no reason to stop.

Don't fill gaps in forge-sim or Forge behavior from training data, because too much of it has changed. Check forge-sim behavior in the docs listed under [References](#references), and Forge behavior with the Forge MCP server or the [Forge developer documentation](https://developer.atlassian.com/platform/forge/). The links into `../../docs/` in this skill resolve on disk when the skill is installed as a plugin. If you only have the skill file, read the same pages on GitHub, under https://github.com/ryanackley/forge-sim/blob/main/docs/.

## Channels

forge-sim runs in four channels, one per row below.

| Channel | Process | Driven by | Use for |
|---|---|---|---|
| MCP server (`forge_*` tools) | The `forge-sim-mcp` server. The MCP client starts it over stdio, and it has its own simulator. | You, in chat, through MCP tool calls | Iterating with the user. Render modules, invoke functions, fire triggers and read logs, all headless. |
| CLI (`forge-sim deploy`, `invoke`, `render` and the rest) | The CLI daemon, a background process that the first command starts. It has its own simulator and exits after 30 minutes idle. | You, through a shell | The same loop when the client has no MCP support. It can render a module, but it cannot click, fill forms or wait for content. |
| Test library (`createSimulator()` from `'forge-sim'`) | None of its own. The simulator runs inside the test runner or script that imports it. | Test code, scripts, custom tooling | Automated tests. Direct method calls such as `sim.invoke`, `sim.fireTrigger`, `sim.kvs.get` and `sim.ui.render`. Runs in CI and stops at breakpoints. |
| `forge-sim dev` (browser) | The `forge-sim dev` process, which runs the simulator, a WebSocket bridge and Vite, and a browser that opens its pages | The user, or you through a browser tool such as Playwright | Seeing or debugging a UI Kit or Custom UI module in a browser, and building Custom UI. It needs a UI module with a resource. For everything else, headless is faster. That includes UI Kit rendering, resolvers, triggers, scheduled and web triggers, queues and consumers, SQL, KVS, custom fields, workflows and Rovo actions. |

Each channel has its own simulator, so an app deployed or state written through one channel is invisible to the others.

### Which channel to use

Whichever channel you use, every app goes through Step 1 (a valid appId) first. After that, the channel decides the steps:

- Iterating with the user in chat: Step 2 (a deploy) and then Step 3, with the MCP tools, or with the CLI when they are missing.
- Writing automated tests for the user's app, when the user asks for them: Step 4, with the test library. The tests deploy the app themselves with `sim.deploy()`, so skip the Step 2 deploy over MCP or the CLI.
- Seeing or debugging a module in a browser, or building Custom UI: run `forge-sim dev` and open the URL it prints. It deploys the app when it starts. Its root page is the module index, which links to each UI module's page at `/module/<key>/`. It keeps running, so start it in the background. It opens the user's browser unless you pass `--no-open`. Unlike the MCP server and the CLI daemon, it loads the user's stored Atlassian credentials by default, so a product API call that no mock answers goes to their real site, writes included. Pass `--offline` unless the user wants the app to reach their site. To drive the page yourself, point Playwright or another browser tool at that URL.

## Workflow

Work through the steps in order, taking the ones [Which channel to use](#which-channel-to-use) gives for your channel. Do Step 4 only when the user asks for tests. Stop at Step 5, and go on to Step 6 only when the user has explicitly asked you to ship.

### Step 1: Make sure the app has a valid appId

**Do not skip this step, even when you're eager to start iterating in chat.** Get the app a real appId from Atlassian before its first deploy to forge-sim. forge-sim only checks that the id has the ARI shape, but an app without a registered id cannot be installed in Forge later. How you get the appId depends on where the app came from (Case A or Case B below).

Registering is the default. If the user would rather not register yet, or has no Atlassian developer account, write the placeholder `ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000` as `app.id` and go to Step 2. Tell the user the app runs in forge-sim as it is and needs `forge register` (Case B) before it can be deployed to Atlassian.

> Forge CLI prompts don't work for an agent. There is no TTY, so an interactive command waits on an arrow-key menu you can't see or drive. Never run one. Discover the options with a `--json` command, ask the user in chat, and pass their choice back as flags. The only command you hand to the user's own terminal is `forge login`, because it takes a secret API token that must never enter the chat.

Non-interactive flags for the commands that otherwise prompt:

| Command | Flags | Purpose |
|---|---|---|
| `forge developer-spaces list` | `--json` | Lists developer spaces as JSON. Needs no TTY. |
| `forge create [name]` | `-t <template>` `-s <space-id>` `-y` | Scaffold a brand-new app |
| `forge register [name]` | `-s <space-id>` `-y` | Give a real appId to an app you already have source for |
| `forge login` | None. The user runs it in their own terminal. | Logs in with a secret API token. Never automate it. |

#### Case A: a new app from a template

If the `forge-app-builder` skill is available, delegate to it. It already runs `forge create` without prompts, by discovering the options, asking the user and passing their choice back as flags.

If it is not available, run `forge create` yourself, non-interactively:

```bash
npm install -g @forge/cli          # once per machine
forge login                        # user's terminal ONLY: secret token, never in chat

forge developer-spaces list --json # discover spaces, then ask the user which one
forge create -t <template> -s <space-id> -y my-app   # -t and -s prevent the interactive pickers
cd my-app && npm install
```

Never run bare `forge create my-app`. Without `-t` and `-s`, it opens the arrow-key template and space menus and hangs with no visible prompt.

#### Case B: existing source that needs a real appId

Use this when you have source for an app with no registered appId, such as an app built against forge-sim with the placeholder id, or a copied source tree. The command is `forge register`, not `forge create`. Register gives existing source an id. Create scaffolds a new app. forge-app-builder does not script this path, so run it here:

```bash
forge developer-spaces list --json             # discover spaces, then ask the user
forge register "My App Name" -y -s <space-id>  # writes a real app.id into manifest.yml
```

Run `forge register` **only once**. Running it again mints a new appId and disconnects the app from its existing environments, variables, and storage.

#### Verify (either case)

```bash
grep -E '^\s+id:' manifest.yml
# Should show: id: ari:cloud:ecosystem::app/<uuid>
```

A real appId is an ARI whose UUID is not `00000000-0000-0000-0000-000000000000`.

forge-sim runs Atlassian's `@forge/manifest` validator on every deploy, as `forge deploy` does. A missing `app.id`, or one that is not an ARI (such as `sim-app`), is a deploy error. In the test library, `sim.deploy()` throws a `DeployError`, and `forge_deploy` reports `⚠️ Deployed with N error(s)`.

The placeholder deploys to forge-sim, but it is not a registered appId. If the manifest has it, tell the user the app cannot be installed in Forge until they run `forge register` (Case B) and the real `app.id` lands in the manifest.

### Step 2: Deploy to forge-sim

Deploy with the `forge_deploy` MCP tool. Don't use the Forge CLI's `forge deploy`, which deploys to Atlassian.

```
mcp__forge-sim__forge_deploy({ appDir: '/path/to/app' })
```

Read the `forge_deploy` response. Its status line and its `errors`, `warnings` and `typeErrors` fields say what went wrong. A manifest that cannot be parsed comes back as `❌ Deploy failed: ...`. Deploy problems are not written to `forge_logs`, so use `forge_logs` afterwards for what the app does at runtime.

Through the CLI, run `forge-sim deploy /path/to/app`. It prints the functions and modules it loaded and any errors, and it exits with a non-zero status when the deploy has errors or type errors.

`forge_deploy` resets the simulator by default (`reset: true`). KVS, entities, SQL tables, logs and every mock are cleared before the app loads, so register mocks again after each redeploy. Scheduled triggers fire once during the deploy, after the reset. If one of them calls Jira or Confluence, register the mocks first and deploy with `forge_deploy({ appDir, reset: false })`, which keeps mocks and state from before the deploy. `forge-sim deploy` resets the CLI daemon the same way unless you pass `--no-reset`. In the test library, `sim.deploy()` resets only when you pass `{ reset: true }`.

Common issues:

- Manifest parse errors: fix the YAML and redeploy.
- Missing module bundle: check that `resources` in the manifest matches the actual file paths.
- Runtime mismatch warning: the manifest's `app.runtime.name` names a different Node major than the one running forge-sim. It does not block the deploy.

### Step 3: Iterate headlessly

This is the loop you will spend most of your time in while working with the user. Drive the simulator with the `forge_*` tools, picking the tool by module type. Without them, use the CLI as [Through the CLI](#through-the-cli) describes.

#### UI modules (macros, issue panels, custom fields, global pages)

```
mcp__forge-sim__forge_ui_render({ moduleKey: 'my-macro' })
mcp__forge-sim__forge_ui_wait_for({ moduleKey: 'my-macro', text: '<text the loaded UI shows>' })
mcp__forge-sim__forge_ui_fill_form({ moduleKey: 'my-macro', values: { summary: 'Weekly report' } })   # form fields by name, where there is a form
mcp__forge-sim__forge_ui_interact({ componentType: 'Button', matchText: 'Save' })
```

`forge_ui_render` returns the first render. When the module loads data in `useEffect`, wait for the loaded text with `forge_ui_wait_for` before you read or click.

A custom field renders as `<key>--view`, and as `<key>--edit` for its edit entry point. The context still reports the manifest key as `moduleKey`.

For modules that need context:
```
mcp__forge-sim__forge_ui_render({
  moduleKey: 'issue-panel',
  issueKey: 'PROJ-1'         # hydrates extension.issue context
})
```

A macro's keys depend on how its manifest declares config.

Inline config (`config: true`, or a config object with no `resource`) keeps the flat key. Rendering it returns the view and, when the bundle calls `ForgeReconciler.addConfig`, a `MacroConfig tree (inline addConfig)` section. Pass `macroConfig` to set what `useConfig()` returns:
```
mcp__forge-sim__forge_ui_render({ moduleKey: 'my-macro' })

mcp__forge-sim__forge_ui_render({
  moduleKey: 'my-macro',
  macroConfig: { projectKey: 'PROJ', lookbackDays: 14 }
})
```

A separate config resource (`config: { resource: ... }`) splits the macro into `my-macro--config` for the config form and `my-macro--view` for the view. Pass `macroConfig` on the view:
```
mcp__forge-sim__forge_ui_render({ moduleKey: 'my-macro--config' })

mcp__forge-sim__forge_ui_render({
  moduleKey: 'my-macro--view',
  macroConfig: { projectKey: 'PROJ', lookbackDays: 14 }
})
```

#### Resolvers

```
mcp__forge-sim__forge_invoke({
  functionKey: 'getHealth',           # For a resolver, the name passed to
                                      # resolver.define(...), NOT the manifest
                                      # function key. The wrong key fails with
                                      # 'No resolver defined for "X". Available: ...',
                                      # which lists the right names.
  payload: { projectKey: 'PROJ' }
})
```

For a resolver, the key is the name passed to `resolver.define()`. For any other function, such as a Rovo action, workflow, JQL, custom field value or pre-uninstall function, it is the manifest function key. For a Rovo action, also pass `actionKey` to validate the payload against the action's input schema. A web trigger's function is refused, so fire it with `forge_fire_web_trigger`.

If the resolver calls Jira or Confluence, register mock responses first:
```
mcp__forge-sim__forge_mock_routes({
  product: 'jira',
  routes: { 'GET /rest/api/3/issue/PROJ-1': { key: 'PROJ-1', fields: { summary: 'Bug' } } }
})
```

Route keys match by path prefix, and the longest matching prefix answers. `:param` placeholders are not supported.

Repeated mock calls merge. Routes accumulate per product, and registering the same `"METHOD /path"` key again replaces that route. `forge_reset`, `sim.reset()` and `forge_deploy` wipe all mocks. `forge_deploy` keeps them when you pass `reset: false`.

The MCP server stays offline unless it was started with `--connect` or `FORGE_SIM_CONNECT=1`, and the CLI daemon stays offline unless you run `forge-sim deploy` with `--connect` or with `FORGE_SIM_CONNECT=1` set. Offline, a product API call that no mock answers fails. It gets a `501` when nothing is mocked for that product, and a `404` naming the route when other routes of that product are mocked. Connected, the call goes to the user's Atlassian site, writes included. A mocked route answers ahead of the site whatever status it returns. [Mocks and the connected site](../../docs/local-development/atlassian-apis.md#mocks-and-the-connected-site) says where each unmocked call goes, and [When stored credentials are used](../../docs/local-development/credentials.md#when-stored-credentials-are-used) says how each channel connects.

A bare value is a 200 response with that body. For another status, such as a failure or rate limit, or to set headers, use the tagged shape. In the test library, the `mockResponse(status, body?, headers?)` factory builds it:

```ts
import { mockResponse } from 'forge-sim';

sim.mockProductRoutes('jira', {
  'GET /rest/api/3/issue/PROJ-1': { key: 'PROJ-1', fields: { ... } },        // bare → 200
  'PUT /rest/api/3/issue/FAIL':  mockResponse(500, { error: 'rate limited' }),
  'GET /rest/api/3/timeout':     mockResponse(504),
  'POST /rest/api/3/throttled':  mockResponse(429, { message: 'slow down' }, { 'Retry-After': '60' }),
});
```

A lambda route can return `mockResponse(...)` to choose the status per request:

```ts
sim.mockProductRoutes('jira', {
  'PUT /rest/api/3/issue/': (path, opts) =>
    path.endsWith('/FAIL')
      ? mockResponse(500, { error: 'oops' })
      : { ok: true },                  // bare → 200
});
```

Over MCP, where you can't import the factory, write the tagged literal yourself:

```
mcp__forge-sim__forge_mock_routes({
  product: 'jira',
  routes: {
    'PUT /rest/api/3/issue/FAIL': {
      __forgeSimMockResponse: true, status: 500, body: { error: 'oops' }
    }
  }
})
```

Do not use `{ __status: 500 }` or `{ _status: 500 }`. The mock registers without an error, but when the app calls that route the request throws an error that points at `mockResponse` and the tagged literal. The tagged shape needs its own marker because real Jira and Confluence bodies often contain a `status` field.

#### Triggers (events)

```
mcp__forge-sim__forge_fire_trigger({
  event: 'avi:jira:created:issue',
  data: { issue: { key: 'PROJ-1', fields: { summary: 'New bug' } } }
})
```

`forge_fire_trigger` delivers exactly the `data` you pass, so over MCP you write the whole payload yourself. forge-sim ships sample payloads for 143 Confluence, Jira, Jira Software and app lifecycle events. In tests, start from `getTriggerEventTemplate('avi:jira:updated:issue')!.samplePayload`, imported from `'forge-sim'`, and override the fields you care about.

#### Scheduled triggers, web triggers, queues

- `forge_fire_scheduled_trigger({ triggerKey })` fires a `scheduledTrigger` handler.
- `forge_fire_web_trigger({ triggerKey, method?, userPath?, headers?, queryParameters?, body? })` fires a web trigger and returns `{ statusCode, headers, body }`. In tests, use `sim.fireWebTrigger(triggerKey, { ... })`. Only under `forge-sim dev` can you also reach the trigger over HTTP, at `http://localhost:<port>/__trigger/<key>` or at the URL `webTrigger.getUrl()` returns there.
- `forge_queue_push({ queueKey, events })` pushes to a queue and runs the consumer.

#### State inspection

| What | Tool |
|---|---|
| KVS contents | `forge_kvs_list({ prefix? })`, `forge_kvs_get({ key })` |
| Custom Entities | `forge_entity_list({ entityName? })`, `forge_entity_query(...)` |
| Forge SQL | `forge_sql_schema()`, `forge_sql_execute({ query })` |
| Queue events | `forge_queue_state({ jobId? })` |
| Console output | `forge_logs({ level?, limit? })` |
| Realtime channels | `forge_realtime_state()` |

#### Reset between scenarios

```
mcp__forge-sim__forge_reset()
```

This unloads the app and clears the simulator: stores, mocks, logs and UI state. It drops the SQL tables, and the MySQL server keeps running. Variables set with `forge_variables_set` survive, as do loaded provider tokens, client secrets and the LLM API key. Run `forge_deploy` again afterwards. [`sim.reset()`](../../docs/reference/api.md#simreset) lists everything a reset clears and keeps.

#### Through the CLI

When the forge-sim MCP tools are missing and you have a shell, run the same loop with `forge-sim` commands. The first command starts the CLI daemon, which keeps the deployed app and its state between commands and exits after 30 minutes idle. When it exits, the app and its data are gone, so deploy again. The daemon keeps the environment and the forge-sim version of the command that started it. After you change an environment variable or upgrade forge-sim, run `forge-sim stop`, and the next command starts a daemon with the current environment and version. [Daemon Lifecycle](../../docs/reference/cli.md#daemon-lifecycle) has the details.

| MCP tool | CLI command |
|---|---|
| `forge_deploy` | `forge-sim deploy <appDir>`. Add `--no-reset` to keep state and mocks. |
| `forge_invoke` | `forge-sim invoke <key> '<payload JSON>'`. For a resolver, `<key>` is the name passed to `resolver.define()`. For any other function, it is the manifest function key. |
| `forge_ui_render` | `forge-sim render <moduleKey>`, with `--issue <key>`, `--content <id>`, `--space <key>` or `--context '<JSON>'` |
| `forge_ui_state` | `forge-sim ui` |
| `forge_fire_trigger` | `forge-sim trigger <event> --data '<JSON>'` |
| `forge_fire_scheduled_trigger` | `forge-sim scheduled <triggerKey>` |
| `forge_fire_web_trigger` | `forge-sim webtrigger <triggerKey>`, with `--method`, `--data`, `--header 'Name: value'`, `--query name=value` and `--path` |
| `forge_mock_routes` | `forge-sim mock routes <product> '<routes JSON>'` |
| `forge_mock_graphql` | `forge-sim mock graphql '<operations JSON>'` |
| `forge_kvs_list`, `forge_kvs_get`, `forge_kvs_set` | `forge-sim kvs list [--prefix <p>]`, `forge-sim kvs get <key>`, `forge-sim kvs set <key> '<JSON>'` |
| `forge_entity_list`, `forge_entity_get`, `forge_entity_set`, `forge_entity_delete` | `forge-sim entity list [name]`, `forge-sim entity get <name> <key>`, `forge-sim entity set <name> <key> '<JSON>'`, `forge-sim entity delete <name> <key>` |
| `forge_sql_execute` | `forge-sim sql "<query>"` |
| `forge_logs` | `forge-sim logs` |
| `forge_reset` | `forge-sim reset` |

A deploy clears the daemon's mocks unless you pass `--no-reset`, so register them with `forge-sim mock` after each deploy. Routes take the same JSON as over MCP, including the tagged literal for a status other than 200.

The CLI can render a module but cannot click, fill a form or wait for content. `forge-sim render` prints the first render. When the module loads its data in `useEffect`, run `forge-sim ui` after the data has loaded to print the current tree. The CLI also has no commands for queues, `@forge/llm` mocks, variables, the Object Store or Realtime. For variables, write them to `<app>/.forge-sim/variables.json`, for example `{ "MY_KEY": "value" }`, and deploy again, because every deploy reads that file. For the others, and for an interaction, write a short script with the test library, which needs the forge-sim npm package (see [Prerequisites](#prerequisites)). It has `sim.queue.push()`, `sim.llm.mockResponse()`, `sim.objectStore`, `sim.realtime`, `sim.ui.interactWith()`, `sim.ui.fillField()` and `sim.ui.waitForContent()`. The script runs its own simulator, so it deploys the app itself. If the client supports MCP and only the forge-sim MCP server is missing, also tell the user how to install it.

### Step 4: Write automated tests with the test library

When the user asks you to "write tests", "make this testable" or "add vitest coverage", switch to the test library. Tests run in their own Node process and cannot reach the MCP server.

Read the [testing guide](../../docs/testing/README.md) before writing tests. It covers test runner configuration and testing patterns for resolvers, SQL, KVS, Custom Entities, triggers, web triggers, queues and UI. It also covers mocks for product APIs, Forge Remotes, GraphQL and `@forge/llm`, and view-event capture (`onSubmit`, `onClose`, `onRefresh`). The summary below is the minimum you need to start a test file.

#### Test runner configuration

The app's `@forge/*` packages run as published, against the simulator. Mock the product APIs they call with `sim.mockProductRoutes`.

Vitest runs forge-sim tests with no configuration. Raise its timeouts for suites that deploy apps and start MySQL:

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
```

Tests that drive the app through `sim.*`, `sim.ui.render()` included, need no setup file. Add `setupFiles: ['forge-sim/setup']` to the runner's config only when a test file itself imports `@forge/bridge`, `@forge/react` or a product bridge package such as `@forge/jira-bridge`, directly or through frontend source it imports. In a plain Node script, import `forge-sim/setup` or `forge-sim` above those imports. The testing guide's [Test runner configuration](../../docs/testing/README.md#test-runner-configuration) section has the setup for each runner.

Jest has to run in ESM mode (`node --experimental-vm-modules node_modules/jest/bin/jest.js`) and needs `testTimeout: 60_000`, which covers hooks as well as tests. When a test file needs the setup file, list it in Jest's `setupFiles`. The testing guide's [Jest section](../../docs/testing/README.md#jest) covers TypeScript and CommonJS projects.

If the project's runner config maps `@forge/*` packages to `forge-sim/shims/...` in its alias map (`resolve.alias` in Vitest, `moduleNameMapper` in Jest), delete those entries. They come from forge-sim 0.x, and a test that loads a package with a leftover entry fails with a module-not-found error.

#### The canonical test shape

```ts
import { describe, it, beforeAll, afterAll, expect } from 'vitest';
import { createSimulator, type ForgeSimulator } from 'forge-sim';
import { resolve } from 'node:path';

describe('audit log', () => {
  let sim: ForgeSimulator;

  beforeAll(async () => {
    sim = createSimulator();
    await sim.sql.start();                       // only if the app uses Forge SQL
    await sim.deploy(resolve(import.meta.dirname, '..'));  // path to the app dir
  });

  afterAll(async () => {
    await sim.stop();                            // stops MySQL, releases everything
  });

  it('records updated events into audit_entries', async () => {
    await sim.fireTrigger('avi:jira:updated:issue', {
      issue: { key: 'TEST-1', fields: { summary: 'Test' } },
    });
    const rows = await sim.sql.query(
      'SELECT * FROM audit_entries WHERE issue_key = ? AND event_type = ?',
      ['TEST-1', 'updated'],
    );
    expect(rows).toHaveLength(1);
  });
});
```

#### Capabilities at a glance

| Need | Method |
|---|---|
| Invoke a resolver or another function | `sim.invoke(functionKey, payload, { moduleKey?, context? })`. For a resolver, `functionKey` is the name passed to `resolver.define()`. For any other function, it is the manifest function key. The third argument is optional. `context` overrides the context for this call only, for example `{ context: { accountId: 'alice' } }`, and leaves the context set by `setContext` unchanged. `moduleKey` picks the module when several register the same key. |
| Fire a product event | `sim.fireTrigger(event, data)` (typed for 143 known events) |
| Fire a scheduled trigger | `sim.fireScheduledTrigger(triggerKey)` |
| Push to a queue (resolves after the consumer has run) | `sim.queue.push(queueKey, events)` |
| Render a UI module | `sim.ui.render(moduleKey, { issueKey?, projectKey?, contentId?, spaceKey?, context? })`. `issueKey`, `projectKey` and `contentId` put the module on that issue, project or Confluence content. `spaceKey` names the space for a space module or for that content. `context` sets raw fields such as `accountId`. Any `context` option also removes the default `SIM` project or space, even with `spaceKey` set. |
| Inspect a ForgeDoc | `sim.ui.findByType(doc, type)` returns `ForgeDoc[]`, `sim.ui.findByTypeAndText(doc, type, text?)` returns a `ForgeDoc`, and `sim.ui.getTextContent(doc)` returns a `string`. |
| Fire an interaction | `sim.ui.interact(node, event, ...args)` is the low-level call and takes a node. `sim.ui.interactWith(type, { matchText?, event? })` finds the component and clicks it in one call, and returns `{ result, updatedDoc }`. |
| Wait for async UI content | `sim.ui.waitForContent(moduleKey, expectedText)` |
| Capture `view.submit/close/refresh` | `sim.ui.onSubmit(cb)`, `sim.ui.onClose(cb)`, `sim.ui.onRefresh(cb)` |
| Mock a product API (Jira, Confluence or Bitbucket) | `sim.mockProductRoutes('jira', { 'GET /rest/api/3/...': ... })` |
| Mock GraphQL | `sim.mockGraphQL({ OperationName: { data: ... } })` |
| Read and write KVS | `sim.kvs.get(key)`, `sim.kvs.set(key, value)`, `sim.kvs.delete(key)`, `sim.kvs.query()`, `sim.kvs.entity('Foo')` |
| Run SQL | `sim.sql.query(sql, params)` |
| Inspect logs | `sim.getLogs()`, `sim.getConsoleLogs()` |
| Clear data, keep the app loaded | `sim.kvs.clear()`, `sim.queue.clear()`, `sim.llm.reset()` |
| Reset state mid-suite | `await sim.reset()` unloads the app and clears the simulator, mocks included. It drops the SQL tables. Values from `sim.setVariables()`, provider tokens, client secrets, the LLM API key and the running MySQL server survive it. Redeploy and re-register mocks after it. [`sim.reset()`](../../docs/reference/api.md#simreset) has the full list. |

#### Test-suite shape

- One simulator per `describe`, created in `beforeAll` and stopped in `afterAll`, so the tests in the file share one deploy.
- Between independent scenarios, clear data with `sim.kvs.clear()` and `sim.queue.clear()`. `sim.queue.clear()` keeps the consumers registered, and `sim.kvs.clear()` keeps entity schemas. They leave SQL tables, their rows and mocks in place. If you call `await sim.reset()` instead, redeploy after it.
- Don't call `sim.stop()` between tests. It shuts down the embedded MySQL server, so save it for `afterAll`.
- MySQL starts on the first SQL query whether or not you call `sim.sql.start()`. Calling it in `beforeAll` moves the multi-second boot out of the first test and into the hook, where `hookTimeout` covers it. Skip it for apps that don't use `@forge/sql`. Unless MySQL 8.4 is installed, the first start on a machine also downloads a MySQL binary of a few hundred MB, which later runs take from a cache. [SQL Tests](../../docs/testing/README.md#sql-tests) in the testing guide has the details.
- Scheduled triggers fire once during `sim.deploy()`. If one calls Jira or Confluence, mock the product APIs before `sim.deploy()`.

#### Async UI rendering caveat

`sim.ui.render()` returns once the initial reconcile finishes. If the component loads data through `useEffect` and `invoke()`, the first render shows the loading state. Wait for the content with `sim.ui.waitForContent(moduleKey, expectedText)` before asserting. It waits up to 5 seconds for the text and for the UI to stop re-rendering. When there is no text to wait for, use `await sim.ui.settle(moduleKey)`. [Your First Test](../../docs/testing/README.md#your-first-test) in the testing guide shows the pattern.

```ts
await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });
const doc = await sim.ui.waitForContent('issue-panel', 'PROJ-42');
expect(sim.ui.getTextContent(doc)).toContain('Fix the bug');

// interact() takes the node to fire on. interactWith() takes a component type
// and searches the most recently rendered tree. Neither is a chained call.
// Two styles depending on how much control you need:

// (1) High-level: find and interact in one call. interactWith() does not wait
// for the re-render the click starts, so wait for the new text and assert on
// the doc waitForContent() returns:
await sim.ui.interactWith('Button', { matchText: 'Pin' });
const pinnedDoc = await sim.ui.waitForContent('issue-panel', 'Pinned');
expect(sim.ui.getTextContent(pinnedDoc)).toContain('Pinned');

// (2) Low-level, when you want to assert on the node before firing:
const saveBtn = sim.ui.findByTypeAndText(doc, 'Button', 'Save');
expect(saveBtn.props.appearance).toBe('primary');
sim.ui.interact(saveBtn, 'onClick');
```

#### What the text helpers read

`waitForContent`, `getTextContent` and `findByTypeAndText` read text from `<String>` child nodes and from a fixed list of visible-text props, such as `Tag.text`, `FormHeader.title` and `EmptyState.header`. The full list is `VISIBLE_TEXT_PROPS` in [`src/ui/doc-utils.ts`](https://github.com/ryanackley/forge-sim/blob/main/src/ui/doc-utils.ts) in the forge-sim repo.

They do not read Select option labels or DynamicTable cells. For those, find the node with `findByType` or `findFirstByType` and read its props:

```ts
// Find a Select option by its label
const select = sim.ui.findFirstByType(doc, 'Select')!;
expect(select.props.options.map(o => o.label)).toContain('Bug Report');

// Assert on the currently-selected value
expect(select.props.value).toBe('bug');

// Filter nodes by an exact prop value
const removeBtn = sim.ui.findByProps(doc, { appearance: 'danger' })[0];
```

If `waitForContent` times out but the text is in the `getForgeDoc(key)` output, the text is probably in a prop these methods don't read. Use `findByType`.

Write tests with the test library. Use `forge-sim dev` in a test only when the test checks Custom UI iframe behavior, because the test library is faster and more deterministic, and it needs no browser.

### Step 5: Stop before `forge deploy`

When local testing passes, the workflow stops here. Don't go on to `forge deploy`. Tell the user:

> Local testing passed. Before deploying to Atlassian, run the forge-app-review skill to audit security, cost, performance, and trigger configuration. Once the review is clean, the forge-app-builder skill walks through the `forge deploy`.

If the `forge-app-review` skill is not available, point the user at:
- The pre-deploy checklist in [Forge security](https://developer.atlassian.com/platform/forge/security/)
- An audit of the manifest's scopes, looking for over-permissive `*` scopes
- An audit of trigger frequency, so that scheduled triggers don't run more often than they need to

Wait for explicit user confirmation before any cloud deploy.

### Step 6: Real deploy (only after review)

Hand control back to the `forge-app-builder` skill for `forge deploy` and `forge install`. This skill never deploys to the cloud.

## Common patterns

Each pattern gives the MCP tool first, for live iteration, and then the test library call. The CLI command for each MCP tool is in the table under [Through the CLI](#through-the-cli).

- "My resolver returns undefined." Check the logs for the captured exception, with `forge_logs({ level: 'error' })` over MCP, or with `sim.getLogs()` and `sim.getConsoleLogs()` in tests.
- "My macro renders blank." Inspect the ForgeDoc tree. Over MCP, use `forge_ui_state()`. In tests, use `sim.ui.getForgeDoc(moduleKey)`, and `sim.ui.prettyPrint(doc)` for a readable dump. A bundle that fails to build or import does not render blank. The render call itself fails, with `❌ Render failed: ...` over MCP and a thrown error from `sim.ui.render` in tests.
- "My inline config isn't loading." Check that the manifest declares inline config with `config: true`, or a config object with no `resource`, and that the bundle calls `ForgeReconciler.addConfig()`. `config: { resource: '...' }` is a different shape. It declares a separate config resource rendered as `<key>--config`, with the view as `<key>--view`, and has no `MacroConfig` tree.
- "I changed the manifest and my old behavior is still showing." Redeploy, because the manifest is read at deploy time. Over MCP, run `forge_deploy`, which also clears mocks and state unless you pass `reset: false`. In tests, call `await sim.deploy(...)` again.
- "I'm hitting a real Atlassian API in my resolver." Register mocks, with `forge_mock_routes` over MCP or `sim.mockProductRoutes('jira', { ... })` in tests. Product API mocks match by path prefix and always answer before a connected site.
- "I want to test with persistence between sessions." Only `forge-sim dev` saves state to disk, under `<app>/.forge-sim/state/`. It saves KVS, Custom Entities, secrets, the Object Store, web trigger URLs and SQL, and restores them on the next start. `forge-sim dev --clean` starts fresh. The MCP server, the CLI daemon and the test library keep state in memory only.
- "My scenario depends on a previous render." UI state carries over between renders, config included, so reset between independent scenarios. Over MCP, run `forge_reset` and then `forge_deploy`. In tests, call `await sim.reset()` and then redeploy, because reset unloads the app.

## Pitfalls

Each of these breaks in Forge:

- `<TextField>` with a capital F. `@forge/react` exports `Textfield`, so the `TextField` import is undefined and the component fails when it renders.
- `<Checkbox name="x">` in macro inline config. Forge allows only `CheckboxGroup` in config. forge-sim renders a `Checkbox` there without complaint. To catch it, call `(await sim.ui.renderInlineConfig(key)).validate()` or `sim.ui.validateInlineConfigTree(doc)`, and the violation suggests `CheckboxGroup`.
- Importing React hooks from `@forge/react`. `useState`, `useEffect` and the other React hooks come from `react`.
- A non-ARI `app.id` such as `sim-app`. It fails the manifest schema (`app property id 'sim-app' must match pattern "ari:cloud:ecosystem::app/[^\s]+"`) in forge-sim and in Forge. Use the id that `forge create` (new app) or `forge register` (existing source) writes into the manifest, or the placeholder from Step 1 for local-only work.

If one of these slips through, fix the source. Don't work around it.

### Queue pushes wait for their consumers

In forge-sim, `push()` resolves only after every consumer has run. Forge's queues are asynchronous.

So if you push events and then, in the same function, do a read-modify-write on shared state, the consumers have already updated that state by the time your write lands. In Forge that code is a race that fails only some of the time. In forge-sim it fails every time. If a test shows state from before the push being overwritten, look at the order of the push and the write before blaming the simulator.

The default `sequential` mode runs a push's events one at a time. `{ queueMode: 'concurrent' }` on `createSimulator()`, or `sim.queue.setMode('concurrent')`, runs them in parallel, respecting concurrency keys, to expose races between consumers. In both modes `push()` resolves only after every consumer has finished.

## What this skill does not cover

- Most Forge CLI commands (`forge create`, `forge deploy`, `forge install`, `forge logs --tail`). See the `forge-app-builder` skill. Step 1 is the exception. It scripts `forge register`, which forge-app-builder doesn't cover.
- Pre-deploy audit of security, cost and performance. See the `forge-app-review` skill.
- Debugging deployed apps: cloud failures, scope issues, install errors. See the `forge-debugger` skill.
- Atlaskit component lookup for Custom UI apps. `forge-sim dev` runs Custom UI apps that import Atlaskit, but use the `ads-mcp` server to look components up.
- Forge connector apps for Rovo Search ingestion. See the `forge-connector` skill.

When in doubt, defer to one of those skills.

## References

- Bundled docs (on disk when installed as a plugin, relative to this file): [testing guide](../../docs/testing/README.md), [programmatic API reference](../../docs/reference/api.md), [MCP tool reference](../../docs/ai/mcp.md), [CLI reference](../../docs/reference/cli.md#daemon-commands), [module support matrix](../../docs/reference/module-support.md)
- The same five on GitHub, for a copy of the skill file on its own: [testing guide](https://github.com/ryanackley/forge-sim/blob/main/docs/testing/README.md), [programmatic API reference](https://github.com/ryanackley/forge-sim/blob/main/docs/reference/api.md), [MCP tool reference](https://github.com/ryanackley/forge-sim/blob/main/docs/ai/mcp.md), [CLI reference](https://github.com/ryanackley/forge-sim/blob/main/docs/reference/cli.md#daemon-commands), [module support matrix](https://github.com/ryanackley/forge-sim/blob/main/docs/reference/module-support.md)
- [forge-sim repo](https://github.com/ryanackley/forge-sim), with the source and the same docs
- [Forge developer documentation](https://developer.atlassian.com/platform/forge/)
- [UI Kit component reference](https://developer.atlassian.com/platform/forge/ui-kit/components/), which also says which components work in macro config
