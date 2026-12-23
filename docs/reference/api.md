# Programmatic API

The test library runs your Forge app inside your test process, with no `forge deploy`. Import `createSimulator` from `forge-sim`, deploy the app into the simulator it returns, then call the app's functions and inspect its state through `sim`. [Your first test](../testing/README.md#your-first-test) walks through a complete test file.

This page lists the members of `sim`, grouped by subsystem.

## Contents

- [Importing `@forge/*` in a test file](#importing-forge-in-a-test-file)
- [createSimulator](#createsimulator)
- [ForgeSimulator](#forgesimulator)
  - [sim.deploy()](#simdeploy)
  - [sim.reset()](#simreset)
  - [sim.stop()](#simstop)
  - [sim.idle() and sim.pendingInvokes](#simidle-and-simpendinginvokes)
  - [Environment Variables](#environment-variables)
  - [Resolvers & Invocation](#resolvers--invocation)
  - [Triggers](#triggers)
  - [Product API Mocking](#product-api-mocking)
  - [Auth](#auth)
  - [Logs](#logs)
  - [sim.currentModuleKey and sim.currentExtension](#simcurrentmodulekey-and-simcurrentextension)
- [Functions: calling convention, identity and time limits](#functions-calling-convention-identity-and-time-limits)
  - [Who a function runs as](#who-a-function-runs-as)
  - [Invocation time limits](#invocation-time-limits)
- [sim.kvs — Key-Value Storage](#simkvs--key-value-storage)
  - [Basic CRUD](#basic-crud)
  - [Queries](#queries)
  - [Transactions](#transactions)
  - [Entity Store](#entity-store)
  - [Secrets](#secrets)
  - [Dump & Restore](#dump--restore)
  - [Latency Simulation](#latency-simulation)
- [sim.sql — Forge SQL](#simsql--forge-sql)
  - [Errors](#errors)
  - [Persistence](#persistence)
- [sim.objectStore — Object Store](#simobjectstore--object-store)
- [sim.queue — Async Events](#simqueue--async-events)
- [sim.resolver — Resolver Registry](#simresolver--resolver-registry)
- [sim.functions — Function Registry](#simfunctions--function-registry)
- [sim.productApi — Product API](#simproductapi--product-api)
  - [mockResponse() — non-200 responses](#mockresponse--non-200-responses)
- [sim.properties — Entity Properties](#simproperties--entity-properties)
- [sim.externalAuth — Third-Party Auth](#simexternalauth--third-party-auth)
- [sim.remotes — Forge Remotes](#simremotes--forge-remotes)
- [sim.fit — Forge Invocation Tokens](#simfit--forge-invocation-tokens)
- [sim.llm — Anthropic LLM](#simllm--anthropic-llm)
  - [MockLlmResponse shape](#mockllmresponse-shape)
  - [Typical test pattern](#typical-test-pattern)
- [sim.realtime — Realtime](#simrealtime--realtime)
- [sim.webTriggerUrls — Web Trigger URLs](#simwebtriggerurls--web-trigger-urls)
- [sim.ui — UI Rendering](#simui--ui-rendering)
  - [Rendering](#rendering)
  - [Querying the ForgeDoc Tree](#querying-the-forgedoc-tree)
  - [Interaction](#interaction)
  - [Quiescence — settling async UI state](#quiescence--settling-async-ui-state)
  - [Events](#events)
  - [Macro Config](#macro-config)
- [sim.i18n — Translations](#simi18n--translations)
- [Types](#types)

---

## Importing `@forge/*` in a test file

Test files rarely need to import `@forge/*` packages themselves, because the `sim.*` API covers what a test does. When a test file does import one:

- `@forge/kvs`, `@forge/api` and `@forge/sql` can be imported in any order. Call them only after `createSimulator()`, which connects them to the simulator.
- `@forge/llm` reads the runtime when it loads, so a static import throws. Import it with `await import('@forge/llm')` after `createSimulator()`.
- `@forge/bridge` connects to the simulator when it loads, and so does `@forge/react`, which loads it. Add `forge-sim/setup` to the test runner's setup files, as [Test Runner Configuration](../testing/README.md#test-runner-configuration) shows for each runner. Under Vitest and in a plain Node script, importing `forge-sim` before them also works.
- A `Resolver` built in a test file is handed to the sim with `sim.resolver.registerDispatch('<function key>', resolver.getDefinitions())`.

---

## `createSimulator`

```typescript no-check
function createSimulator(config?: SimulationConfig): ForgeSimulator
```

Creates a new simulator and binds to it the process globals that the `@forge/*` packages call: `__forge_fetch__`, `__forge_runtime__` and `globalThis.__bridge`. The packages in deployed app code then reach this simulator. Constructing one while another is still live warns once.

```typescript no-check
interface SimulationConfig {
  context?: Partial<ResolverContext>;          // Mock context values
  initialStorage?: Record<string, any>;        // Pre-seed KVS data
  productApis?: {                              // Product API mock handlers
    jira?: ProductApiHandler;
    confluence?: ProductApiHandler;
    bitbucket?: ProductApiHandler;
  };
  queueMode?: 'sequential' | 'concurrent';    // Default: 'sequential'
  storageLatency?: boolean | number;           // false=instant, true=yield, number=random ms
  forgeSQL?: {
    mysqlVersion?: string;                     // Default: '8.4.x'
    dbName?: string;                           // Default: 'forge_app'
    logLevel?: 'LOG' | 'WARN' | 'ERROR';      // Default: 'ERROR'
  };
}
```

---

## ForgeSimulator

`createSimulator()` returns a `ForgeSimulator`. Each of its subsystems is a property:

| Property | Type | Description |
|----------|------|-------------|
| `sim.kvs` | `UnifiedKVS` | [Key-value storage and the Custom Entity Store](#simkvs--key-value-storage) |
| `sim.sql` | `SimulatedForgeSQL` | [Forge SQL](#simsql--forge-sql), backed by a MySQL server |
| `sim.objectStore` | `SimulatedObjectStore` | [`@forge/object-store` storage](#simobjectstore--object-store) |
| `sim.queue` | `SimulatedQueue` | [Async event queues](#simqueue--async-events) |
| `sim.resolver` | `SimulatedResolver` | [Resolver function registry](#simresolver--resolver-registry) |
| `sim.functions` | `FunctionRegistry` | [Every registered function with its kind](#simfunctions--function-registry) |
| `sim.productApi` | `SimulatedProductApi` | [Product API mocks and the connected site](#simproductapi--product-api) |
| `sim.properties` | `PropertyStore` | [Jira issue properties and Confluence content and space properties](#simproperties--entity-properties) |
| `sim.externalAuth` | `ExternalAuthStore` | [Third-party OAuth providers](#simexternalauth--third-party-auth) |
| `sim.remotes` | `RemoteProxy` | [Forge Remote calls](#simremotes--forge-remotes) |
| `sim.fit` | `FITProvider` | [Forge Invocation Token signing](#simfit--forge-invocation-tokens) |
| `sim.llm` | `SimulatedLLM` | [`@forge/llm` mock queue and Anthropic proxy](#simllm--anthropic-llm) |
| `sim.realtime` | `SimulatedRealtime` | [`@forge/realtime` publish and subscribe](#simrealtime--realtime) |
| `sim.webTriggerUrls` | `WebTriggerUrlRegistry` | [URLs from `webTrigger.getUrl()`](#simwebtriggerurls--web-trigger-urls) |
| `sim.variables` | `VariablesManager` | The store behind [`setVariables()` and `listVariables()`](#environment-variables) |
| `sim.ui` | `SimulatorUI` | [UI Kit rendering and the ForgeDoc tree](#simui--ui-rendering) |
| `sim.i18n` | `I18nStore` | [Translations](#simi18n--translations) |

### `sim.deploy()`

```typescript no-check
sim.deploy(appDir: string, options?: DeployOptions): Promise<DeployResult>

interface DeployOptions {
  fireScheduledTriggers?: boolean;  // default: true
  throwOnError?: boolean;           // default: true, throw DeployError (with .result) on any error
  typeCheck?: boolean;              // default: false, run tsc over the app; results on result.typeErrors
  reset?: boolean;                  // default: false, sim.reset() after a SUCCESSFUL build, before wiring
  afterReset?: () => void | Promise<void>;  // runs right after that reset
}

interface DeployResult {
  manifest: ParsedManifest;
  loadedFunctions: string[];        // function keys whose handler loaded
  loadedResources: string[];        // resource keys whose path resolved
  resolvers: string[];              // resolver keys registered after this deploy
  triggers: Array<{ key: string; events: string[]; function: string }>;
  consumers: Array<{ key: string; queue: string; function: string }>;
  uiModules: Array<{ key: string; type: string; resource?: string; resolver?: string }>;
  webTriggers: Array<{ key: string; function: string }>;
  scheduledTriggers: Array<{ key: string; function: string; interval: string }>;
  scheduledTriggerFires: Array<{ key: string; function: string; statusCode?: number; error?: string }>;
  errors: Array<{ functionKey: string; error: string }>;  // manifest-level errors use functionKey 'manifest'
  warnings: ParsedManifest['warnings'];  // manifest findings below error level
  typeErrors?: TypeCheckError[];         // only with typeCheck: true
  bundle?: { cached: boolean; inlinedForgePackages: string[] };  // absent when no bundle was built, as under manual packaging
}
```
Deploys a Forge app. It reads `manifest.yml`, builds the backend the way `forge deploy` does, imports the handlers and wires resolvers, consumers and triggers. The build makes one output per handler file with every dependency inlined, so each handler file has its own copy of module-level state.

A deploy that ends with errors throws `DeployError`, with the full result on `error.result`. Pass `{ throwOnError: false }` to get the result back and read `result.errors`. Errors include a handler that fails to load, an error-level manifest validation finding, a resource path that does not resolve and a scheduled trigger that throws during the deploy-time fire. With `typeCheck: true`, type errors count as well.

A build error, such as a syntax error or a top-level `await`, adds one entry per function to `errors[]` naming the failing file, and nothing is loaded. With `reset: true` the reset happens only after the build succeeds, so a failed redeploy leaves the previous version running. [What a deploy resets](#what-a-deploy-resets) lists what a deploy keeps and replaces.

By default, each scheduled trigger fires once at deploy time, so a migration trigger has run before your tests touch the database. If a scheduled job has side effects you don't want on every deploy, such as a daily digest or an outbound webhook, pass `{ fireScheduledTriggers: false }` and fire it with `sim.fireScheduledTrigger(key)` when you want it. A scheduled trigger that throws during the deploy-time fire is reported in `scheduledTriggerFires` as well as in `errors`, so with the default `throwOnError` the deploy throws `DeployError`. `forge-sim dev` fires scheduled triggers on its initial deploy and on deploys made through the [Tools API](../local-development/dev-tools.md#http-api), but not on the hot redeploy after a file save.

```typescript no-check
sim.getManifest(): ParsedManifest | null
```
Returns the deployed manifest, or `null` before the first deploy and after a reset.

```typescript no-check
sim.loadManifest(pathOrContent: string, options?: { validate?: boolean }): Promise<ParsedManifest>
```
Parses a manifest and wires its module routing, web triggers, remotes and auth providers without loading any handler code. A string that contains a newline or `modules:` is read as manifest content, and any other string as the path to a manifest file. The manifest goes through the same validator as `forge lint`, and an error-level finding throws. Pass `{ validate: false }` to skip validation.

### `sim.reset()`

```typescript no-check
sim.reset(): Promise<void>
```
Clears the app's state and the module wiring a deploy set up, so call `deploy()` again afterwards. Await the call. An unawaited reset can race the next deploy's migrations.

A reset clears:

- KVS data, secrets, Custom Entity Store entities and entity schemas
- queue jobs, the queue event log and consumer registrations
- resolver definitions, the dispatch closures a deploy registered, and the sticky `setContext()` overrides, including a `createSimulator({ context })` value
- every function in [`sim.functions`](#simfunctions--function-registry), including those from `registerFunction()`
- the routing from each UI module to its resolver function, and the record of which function defines each resolver key
- product API route mocks, full mocks and GraphQL mocks, the Atlassian connection, and the acting user from `sim.productApi.setCurrentUser()`
- every property in [`sim.properties`](#simproperties--entity-properties)
- the deployed translations bundle, and every `setTranslations()` and `setConfig()` override
- the remotes and endpoints [`sim.remotes`](#simremotes--forge-remotes) read from the manifest
- LLM mock responses and call history
- realtime subscriptions and the realtime event log
- object store contents
- web trigger URLs and the web trigger modules they belong to
- the variables read from `.forge-sim/variables.json`. `process.env` gets back the values it had before the last deploy injected variables.
- UI state, as [`sim.ui.reset()`](#events) clears it
- the deployed manifest, and the entries in `getLogs()` and `getConsoleLogs()`
- every SQL table, view and routine. A reset before the first SQL query has nothing to drop.

These survive a reset:

- values from `setVariables()`, which the next deploy injects again
- provider tokens and client secrets in `sim.externalAuth`, and the Anthropic key
- the running MySQL server
- `onLog()` listeners, and the `sim.ui.onRender()` and `sim.ui.onModuleRender()` listeners
- the queue mode from `sim.queue.setMode()` and the latency from `sim.kvs.setLatency()`
- the FIT key pair in [`sim.fit`](#simfit--forge-invocation-tokens)
- [`sim.currentModuleKey` and `sim.currentExtension`](#simcurrentmodulekey-and-simcurrentextension)
- the record of what `loadAuthFromEnv()` loaded, so a later `unloadAuth()` still removes the provider tokens, client secrets and key that came from it

Mocks and context set in a `beforeAll` must be set again after each reset.

#### What a deploy resets

`sim.deploy()` resets only when you pass `reset: true`. `forge-sim dev` does not reset on its startup deploy or on the redeploy after a file save. A deploy through the Tools API or MCP `forge_deploy` resets unless you pass `reset: false`, and `forge-sim deploy` resets unless you pass `--no-reset`.

- A deploy whose build fails changes nothing, even with `reset: true`. The previous version keeps running. A `translations:` bundle that `forge deploy` would refuse counts as a failed build.
- `deploy(appDir, { reset: true })` runs `sim.reset()` once the build succeeds, then `afterReset`, then wires the new version.
- A deploy without `reset` keeps the app's data and test setup: storage, SQL tables, object store contents, queue history, mocks, the sticky context, logs and UI state. It replaces the wiring with the new version's:
  - the manifest, module routing, the file each UI module's resource resolves to, web trigger modules, remotes and auth providers. A web trigger URL whose module is gone is dropped. Stored provider tokens stay.
  - resolver functions, other functions and queue consumers, registered again from the new code. A consumer replaces the previous one for its queue.
  - entity schemas from `app.storage.entities`, registered again. An entity removed from the manifest keeps its schema until a reset.
  - environment variables. `process.env` is restored, `.forge-sim/variables.json` is read again and the variables are injected again.
  - the translations bundle, built again from `translations:`. `setTranslations()` and `setConfig()` overrides stay.
- Every deploy that builds fires each scheduled trigger once, unless you pass `fireScheduledTriggers: false`.

### `sim.stop()`

```typescript no-check
sim.stop(): Promise<void>
```
Stops the background services, including the MySQL server, and releases what the simulator put in the process. It first waits up to 3 seconds for [in-flight invocations](#simidle-and-simpendinginvokes) to finish, and warns and stops anyway if some are still running. The environment variables a deploy injected into `process.env` go back to their earlier values. The process globals that the `@forge/*` packages call are detached, so a late call from this simulator's app code rejects with "no live simulator … has been stopped". The bridge call log is cleared. `getSimulator()`, exported from `forge-sim`, returns the simulator that holds those globals. After a stop it throws until the next simulator is constructed. Call `stop()` when you are done with the simulator.

Only one simulator is live per process, because those globals belong to whichever simulator bound them last. A simulator binds them when it is constructed, when it deploys and when it renders UI. Constructing a second simulator while an earlier one is still live warns once per process, because app code deployed into the earlier one now reaches the new one. Stop a simulator before constructing the next, or keep one per test file. Stopping a simulator that another has since replaced releases only its own environment variables and leaves the live one bound.

### `sim.idle()` and `sim.pendingInvokes`

```typescript no-check
sim.pendingInvokes: number
sim.idle(options?: { quietMs?: number; timeoutMs?: number }): Promise<void>
```
`pendingInvokes` is the number of `sim.invoke()` and `sim.fireWebTrigger()` calls in flight. A frontend `invoke()` in a module rendered with `sim.ui.render()` goes through `sim.invoke()`, so it counts too.

`idle()` resolves once `pendingInvokes` has stayed at 0 for `quietMs` (default 25 ms). Use it to drain the fire-and-forget invokes a frontend starts in its effects, before assertions or shutdown. If invocations are still in flight after `timeoutMs` (default 5000 ms), it throws and says how many. `sim.ui.settle()` and `sim.ui.waitForContent()` also wait for `pendingInvokes` to reach 0.

### Environment Variables

```typescript no-check
sim.setVariables(vars: Record<string, string | { value: string; encrypt?: boolean }>): void
sim.unsetVariable(key: string): boolean
sim.listVariables(): VariableListEntry[]
```

Simulates `forge variables set`. Variables are injected into `process.env` at deploy time, before handler modules load, so set them before calling `sim.deploy()`. A change takes effect at the next deploy. `encrypt: true` only masks the value in `listVariables()` output. App code always reads the cleartext value from `process.env`.

Three sources, from lowest to highest precedence:

1. Host environment variables prefixed `FORGE_USER_VAR_`. `FORGE_USER_VAR_MY_KEY=x` becomes `process.env.MY_KEY`.
2. `<appDir>/.forge-sim/variables.json`, read again at every deploy: `{ "MY_KEY": "value", "SECRET": { "value": "s3cret", "encrypt": true } }`
3. `sim.setVariables({...})`. These are held in memory only and survive `reset()`.

`listVariables()` returns `{ key, value, encrypt, source }` entries with encrypted values masked, as `forge variables list` shows them.

### Resolvers & Invocation

```typescript no-check
sim.invoke(
  functionKey: string,
  payload?: any,
  options?: { moduleKey?: string; context?: Partial<ResolverContext>; extension?: Record<string, unknown> }
): Promise<any>
```
Invokes a function by key, with the calling convention of its kind. For a resolver, the key is the name passed to `resolver.define()`. For any other function, it is the manifest function key. A `@forge/resolver` definition gets one `{ payload, context }` request, as the bridge sends it. Rovo actions, workflow validators and post functions, JQL functions, custom field value functions and pre-uninstall functions are called `(payload, context)`, as the [function arguments reference](https://developer.atlassian.com/platform/forge/function-reference/arguments/) describes. Whatever the kind, the payload reaches the function as JSON, as it does on Forge: a `Date` arrives as a string, a field set to `undefined` is dropped, and the function gets a copy of its own, so it cannot change the caller's object. A payload JSON cannot carry, such as one with a circular reference, rejects the call. Triggers, scheduled triggers, consumers and web triggers have their own entry points. [Functions](#functions-calling-convention-identity-and-time-limits) lists every kind with its arguments, its `context`, who it runs as and its time limit.

The optional third argument is an `InvokeOptions` object:
- `moduleKey`: the module the invoke comes from. The call goes to that module's `resolver.function` and nowhere else, so a key that function does not define is an error even when another function defines it. A module bound to a `resolver.endpoint` refuses `invoke()`. A frontend `invoke()` under `sim.ui.render()` or in `forge-sim dev` passes the rendering module's key, so the same rule applies there. Without `moduleKey`, a key that exactly one function defines needs no module, and a key that two functions define is an error naming both.
- `context`: a context override for this call only. It is merged onto the base and sticky context, and the sticky `setContext()` state is left as it was. Fields match Forge's `req.context` (`accountId`, `cloudId`, `principal`, `license`, ...), except `extension`, which is not allowed here.
- `extension`: replaces the whole `req.context.extension` object for this call.

```typescript
// Vary the calling user per invocation without mutating sticky state
await sim.invoke('castVote', { optionIndex: 0 }, { context: { accountId: 'alice' } });
await sim.invoke('castVote', { optionIndex: 1 }, { context: { accountId: 'bob' } });

// Scope to a specific module
await sim.invoke('getData', payload, { moduleKey: 'panel-a' });

// Combine all three
await sim.invoke('castVote', payload, {
  moduleKey: 'pulse-macro',
  context: { accountId: 'alice' },
  extension: { content: { id: '12345' } },
});
```

A wrong shape throws a `TypeError` that says how to fix it. Passing `{ accountId: 'x' }` directly points you to `{ context: { accountId: 'x' } }`, and nesting `extension` inside `context` points you to the top-level `extension` option.

```typescript no-check
sim.validateActionInputs(actionKey: string, payload: Record<string, any>): string[]
```
Checks a payload against the manifest `inputs` of the Rovo action whose module key is `actionKey`. A required input must be present, and an empty string counts as missing. An input declared as `string`, `integer`, `number` or `boolean` must have that type when present. It returns one message per problem, and an empty list when the payload is valid, when no manifest is loaded or when the manifest has no action with that key.

`sim.invoke()` does not run this check, so call `validateActionInputs()` before `sim.invoke(functionKey, payload)` when a test needs it. MCP `forge_invoke` and the Tools API's invoke route run the check before dispatching when you pass them `actionKey`.

```typescript no-check
sim.registerFunction(key: string, handler: Function, type?: ForgeFunctionType): void
```
Supplies or replaces the handler for a function key. `type` defaults to `'generic'`. The manifest's triggers, scheduled triggers and web triggers look the handler up by key. `sim.invoke()` calls it with `(payload, context)` when the function is an action, a workflow rule, a JQL function, a custom field value function or a pre-uninstall function. When the manifest does not declare the key, `type` sets the calling convention and whether the function runs as a user. A `'generic'` registration is not reachable through `sim.invoke()`. A `'consumer'` registration is not subscribed to any queue. To subscribe a handler to a queue, use `registerConsumer()`.

```typescript no-check
sim.registerConsumer(queueKey: string, handler: (event, context) => any, registration?: { functionKey?: string; moduleKey?: string; timeoutSeconds?: number }): void
```
Registers a consumer handler for a queue key. `registration` says what a delivery is attributed to. `getAppContext().moduleKey` reports `registration.moduleKey`, or the queue key when it is absent. `functionKey` is recorded on the invocation's runtime, but `getAppContext()` does not return it. `timeoutSeconds`, from 1 to 900, replaces the default 55 s limit for each delivery. A deploy fills `registration` from the manifest's consumer module and function.

### Triggers

```typescript no-check
sim.fireTrigger(event: string, data?: object): Promise<any[]>
```
Fires a product event trigger. Known event names have typed `data`. Each trigger subscribed to the event is called with `(event, context)`, where `event` is `{ eventType: <name>, ...data }` and `context` is `{ installContext, license? }`. An `eventType` in `data` is kept as written. The life cycle events `avi:forge:installed:app` and `avi:forge:upgraded:app` get `data` alone, because their payload has no `eventType` on Forge. Before 1.0 the payload carried the name as `event`, a key Forge does not send; a handler that read `event.event` must read `event.eventType`. For a custom app event (`avi:cloud:ecosystem::event/...`), `event` also carries a `contextToken` and a `context` holding `cloudId`, the receiving trigger's `moduleKey` and `userAccess`, unless `data` provides them.

The promise resolves with one entry per matching trigger. An entry is the handler's return value, or `{ error }` when the handler throws or is not loaded. A failing handler does not reject the promise. An event that no trigger subscribes to resolves `[]` and logs a warning. The call throws only when no manifest is loaded.

```typescript no-check
sim.fireScheduledTrigger(triggerKey: string): Promise<{ statusCode: number; error?: string }>
```
Fires a scheduled trigger. The handler is called with `(request, context)`, where `request` is `{ context: { cloudId, moduleKey }, contextToken }` and `context` is `{ installContext, license? }`.

The handler's return value is ignored. The result is the sim's report: `{ statusCode: 204 }` when the handler completes, and `{ statusCode: 500, error }` when it throws. A failed fire is not retried.

```typescript no-check
sim.fireWebTrigger(triggerKey: string, request?: WebTriggerRequestInit): Promise<WebTriggerResponse>
```
Fires a web trigger in-process, with no HTTP server. The handler is called with `(request, context)`. The request has `method`, `path`, multi-value `headers` and `queryParameters`, and a string `body`. Every init field is optional, so a bare `fireWebTrigger(key)` sends `GET <trigger-url>`. An object body is JSON-stringified.

```typescript no-check
interface WebTriggerRequestInit {
  method?: string;                                       // default GET
  userPath?: string;                                     // extra path after the trigger URL
  headers?: Record<string, string | string[]>;           // normalized to lowercase string[]
  queryParameters?: Record<string, string | string[]>;
  body?: string | object | unknown[];                    // objects → JSON.stringify
}

interface WebTriggerResponse {
  statusCode: number;
  headers: Record<string, string[]>;
  body: string;
  bodyEncoding?: 'utf8' | 'latin1';
}
```

A handler exception or a malformed result becomes a 500 response. Only setup problems throw: no manifest, an unknown trigger key, or a handler that is not loaded. A static-output trigger (`response.type: static`) resolves its configured output.

`bodyEncoding` is `'latin1'` when a response with a binary content type had non-ASCII characters in its body. `body` then holds the UTF-8 bytes it would be sent as, one character per byte, and the sim warns. Base64-encode binary bodies.

`sim.invoke()` on a web trigger function throws and points you to `fireWebTrigger()`.

### Product API Mocking

```typescript no-check
sim.mockProductApi(product: string, handler: ProductApiHandler): void
```
Registers a mock handler for a product. It answers every call to that product, ahead of any routes registered before it. The exceptions are the entity-property routes, which [`sim.properties`](#simproperties--entity-properties) answers first, and the current-user routes, which the acting user from [`setCurrentUser()`](#simproductapi--product-api) answers while one is set.

```typescript no-check
sim.mockProductRoutes(product: string, routes: Record<string, any>): void
```
Registers route mocks. A key is a method and a path, such as `'GET /rest/api/3/issue/PROJ-1'`. A key with no method, such as `'/rest/api/3/issue/PROJ-1'`, means GET. A value is the response body, a function that returns the body, or a [`mockResponse()`](#mockresponse--non-200-responses) for another status. Routes registered after a `mockProductApi()` handler answer first, and the handler answers whatever they don't match. How paths match and how repeated calls merge is under [`sim.productApi`](#simproductapi--product-api).

```typescript
sim.mockProductRoutes('jira', {
  'GET /rest/api/3/issue/PROJ-1': { id: '10001', key: 'PROJ-1', fields: { summary: 'Fix the thing' } },
  'POST /rest/api/3/issue': (path: string, opts?: { body?: string }) =>
    ({ id: '10002', key: 'PROJ-2' }),
});
```

A handler, and a route value written as a function, receive the request path and options. The options carry `provider` and, for user requests, `accountId`, so a mock can answer per identity. `provider` is `'app'` for `asApp()`, `'user'` for `asUser()`, `'none'` for the top-level `requestJira()`, `requestConfluence()` and `requestBitbucket()`, and absent on a direct `sim.productApi.request()` call.

Mocks answer ahead of a connected site, whether they were registered before or after `loadAuthFromEnv()`, and whatever status they return. A route mocked as `mockResponse(404, …)` answers 404, and a `mockResponse(501)` for a remote or provider remote answers 501. The call ends there, and nothing is sent to the site or the remote. [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) says where a call that no mock answers goes, and [What forge-sim sends](../local-development/remotes.md#what-forge-sim-sends) covers remotes.

```typescript no-check
sim.mockGraphQL(mocks: Record<string, any>): void
```
Mocks GraphQL responses by operation name. App code's `requestGraph()` and
`requestTeamworkGraph()`, and `sim.productApi.requestGraph()` in tests, call
the `stargate` product's GraphQL endpoint: `POST /graphql`, or
`POST /graphql/twg` for `requestTeamworkGraph()`. Mocks set with
`mockGraphQL()`, with `forge_mock_graphql` over MCP or under the `"graphql"`
key of `.forge-sim/mocks.json` all answer on that endpoint.

An operation-name mock answers first. The operation name is the request's
`operationName`, else the name in the query text. A `'*'` mock answers any
operation, named or anonymous, that has no mock of its own. Next come
`mockProductRoutes('stargate', …)` routes and a
`mockProductApi('stargate', …)` handler for the whole product, in the order
described above, and last the connected site's gateway. Routes match by
prefix, so a `'POST /graphql'` route answers both endpoints and a
`'POST /graphql/twg'` route answers only Teamwork Graph. When nothing answers,
the call gets a `501` that names the fixes: an operation-name mock, a
`stargate` route mock, or connecting a site.

`requestAtlassian`, `requestConnectedData` and the privacy API are plain
`stargate` routes. `withContext(ari)` routes to the product named by the ARI's
resource owner.

### Auth

`createSimulator()` and `deploy()` never load credentials. In the test library, `loadAuthFromEnv()` is the only call that loads them, and `FORGE_SIM_CONNECT` does not apply to it. [When stored credentials are used](../local-development/credentials.md#when-stored-credentials-are-used) says when the other channels load them.

```typescript no-check
sim.loadAuthFromEnv(): Promise<LoadAuthResult>
```
Loads credentials and connects to the site they name. Call it after `deploy()`. Called before, it throws, because it reads files in the app directory. It reads:

- the environment variables below, which take priority over the files
- the app's `.forge-sim/credentials.json`, or `~/.forge-sim/credentials.json` when the app has none
- provider client secrets from `<app>/.forge-sim/providers.json`
- the Anthropic key from `ANTHROPIC_API_KEY` or `~/.forge-sim/config.json`

The Atlassian variables are `FORGE_SIM_SITE`, `FORGE_SIM_EMAIL` and `FORGE_SIM_PAT`, which hold the site, the account's email and its API token. They are used only when all three are set. Otherwise the default account in the credentials file is used, if there is one. `FORGE_SIM_CLOUD_ID` and `FORGE_SIM_ACCOUNT_ID` set the IDs of the account those three describe. Each `FORGE_SIM_PROVIDER_<KEY>_TOKEN` holds one third-party provider's token, such as `FORGE_SIM_PROVIDER_GOOGLE_APIS_TOKEN` for `google-apis`. [Environment variables](../local-development/credentials.md#environment-variables) gives each variable's default and the rule for writing `<KEY>`.

In a CI workflow, set the variables from secrets. For example, in GitHub Actions:

```yaml
env:
  FORGE_SIM_SITE: ${{ secrets.ATLASSIAN_SITE }}
  FORGE_SIM_EMAIL: ${{ secrets.ATLASSIAN_EMAIL }}
  FORGE_SIM_PAT: ${{ secrets.ATLASSIAN_API_TOKEN }}
  FORGE_SIM_PROVIDER_GOOGLE_APIS_TOKEN: ${{ secrets.GOOGLE_TOKEN }}
```

Mocks registered before or after the call keep answering ahead of the site.

```typescript
await sim.deploy('./my-forge-app');
const result = await sim.loadAuthFromEnv();
// result.atlassian: { connected: true, site: 'mysite.atlassian.net', authType: 'pat' }
// result.providers: ['google', 'github']
```

```typescript
interface LoadAuthResult {
  atlassian: { connected: boolean; site?: string; authType?: string };
  providers: string[];        // Provider keys with tokens loaded
  providerSecrets?: number;   // Provider client secrets loaded from <app>/.forge-sim/providers.json (present when > 0)
  llm?: { configured: boolean; source: 'env' | 'config' };  // Anthropic key, when one was found
}
```

```typescript no-check
sim.unloadAuth(): UnloadAuthResult
```
Undoes what `loadAuthFromEnv()` loaded. It disconnects the Atlassian account and drops the provider tokens, provider client secrets and `forge-sim auth --llm` key that the load set. It also drops a provider token derived from one of those, meaning a loaded token that `withProvider()` has since refreshed or a token that an OAuth flow exchanged with a loaded client secret.

Values set some other way stay, such as your own `sim.externalAuth.setToken(...)` or `setSecret(...)` after the load. An `ANTHROPIC_API_KEY` in the process environment also stays. `loadAuthFromEnv()` reports it (`llm.source: 'env'`) but does not record it. A value the load overwrote, such as your own `setToken(...)` made before it, is removed and not restored. The record of what was loaded accumulates across `loadAuthFromEnv()` calls until `unloadAuth()` clears it.

`reset()` drops the Atlassian connection but keeps provider tokens and the Anthropic key. See [`sim.reset()`](#simreset).

```typescript
interface UnloadAuthResult {
  atlassian?: string;       // site it disconnected, if any
  providers: string[];      // provider keys whose loaded (or refreshed / exchanged-from-loaded) token it removed
  providerSecrets: number;  // provider client secrets it removed
  llm: boolean;             // whether it cleared the `auth --llm` key
}
```

### Logs

```typescript no-check
sim.getLogs(): LogEntry[]                    // Simulator logs (deploy, invoke, warnings)
sim.getConsoleLogs(): ConsoleLine[]          // Captured console.* from app code
sim.clearLogs(): void
sim.onLog(listener: (entry: LogEntry) => void): () => void   // Real-time log listener, returns unsubscribe
```

A `LogEntry` has a `timestamp` in milliseconds since the epoch, a `level`, a `message` and an optional `data` value, such as the payload or the return value of an invocation. The levels are `info`, `warn`, `error`, `invoke` and `trigger`. When a function returns, each console line it wrote is also logged, with the level `console.<method>`, such as `console.warn`.

A `ConsoleLine` is one call to `console.log`, `info`, `warn`, `error` or `debug` made during a `sim.invoke()`, `sim.fireTrigger()`, `sim.fireScheduledTrigger()` or `sim.fireWebTrigger()`. It has a `timestamp`, the method name as `level`, the call's `args`, and a `message` that joins the arguments with spaces. In `message`, an object appears as JSON and an `Error` as its stack.

`clearLogs()` empties both lists.

### `sim.currentModuleKey` and `sim.currentExtension`

```typescript no-check
sim.currentModuleKey: string | undefined
sim.currentExtension: Record<string, unknown> | undefined
```

A test can call `@forge/bridge` directly, without rendering a module. Such a call is attributed to the module rendered most recently, or to no module when none has been rendered since the last reset. Set `currentModuleKey` to choose the module. `invokeRemote()` then calls that module's `resolver.endpoint`, as [Endpoint resolution](../local-development/remotes.md#endpoint-resolution) describes, and a module-scoped realtime call belongs to that module. Set `currentExtension` to the placement data that a module-scoped realtime channel is keyed on, such as `{ issue: { id: '10001' } }`.

While they are set, they also apply to a module rendered with `sim.ui.render()`. Its `invoke()` calls then go through the resolver of the module that `currentModuleKey` names. `sim.reset()` does not clear them, so set both back to `undefined` when the test is done.

---

## Functions: calling convention, identity and time limits

forge-sim calls each function the way Forge calls its kind. The kind comes from the manifest module that binds the function, whichever sim API fires it. It decides the arguments, whether the function runs as a user, and the time limit.

| Kind | Arguments | Return value | Runs as | Time limit |
|---|---|---|---|---|
| Resolver, the `resolver.function` of a UI module | `({ payload, context })` | Any JSON value | The invoking user | 25 s |
| Rovo action | `(payload, context)` | A string or JSON | The invoking user | 55 s |
| Product event trigger | `(event, context)` | Any value. `fireTrigger()` returns it | The app | 55 s |
| Scheduled trigger | `(request, context)` | Ignored. Only a thrown error fails the fire | The app | 55 s, or `timeoutSeconds` |
| Consumer | `(event, context)` | A retry request, or anything else for success. See [`sim.queue`](#simqueue--async-events) | The app | 55 s, or `timeoutSeconds` |
| Web trigger | `(request, context)` | `{ statusCode, body?, headers? }` | The app | 55 s |
| Workflow validator or post function | `(payload, context)` | As the module documents | The app | 25 s |
| JQL function | `(payload, context)` | As the module documents | The app | 25 s |
| Custom field value function | `(payload, context)` | As the module documents | The app | 25 s |
| Pre-uninstall | `(payload, context)` | As the module documents | The app | 55 s |

A resolver's `context` is the resolver `req.context`. A Rovo action gets Forge's `Context`, `{ installContext, principal: { accountId }, license? }`. Every kind that runs as the app gets `{ installContext, license? }`, with no `accountId`, `cloudId` or `principal`.

A function that no module binds is called like a resolver when you invoke it with `sim.invoke()`. It runs as the invoking user, with a 25 s limit.

`sim.invoke()` calls resolvers, actions, workflow, JQL, custom field value and pre-uninstall functions. The other kinds have their own entry points, and each entry describes the arguments it passes: [`fireTrigger()`, `fireScheduledTrigger()` and `fireWebTrigger()`](#triggers), and a push to [`sim.queue`](#simqueue--async-events).

### Who a function runs as

Forge attaches a user only to invocations a person starts from the app's own UI: resolvers behind a bridge `invoke`, and Rovo actions. Every other kind runs as the app. A resolver or action takes its user from `setContext()`, from the render context, or from the per-call `context` option of `sim.invoke()`.

In a kind that runs as the app, `@forge/api` behaves as on Forge:

- `asApp()` works.
- `asUser()` is answered 401 with `forge-proxy-error: NEEDS_AUTHENTICATION_ERR`, which the package throws as `NeedsAuthenticationError('Authentication Required')`.
- `authorize()` throws "Couldn’t find the accountId of the invoking user".

A function that runs as the app has no user even when `setContext({ accountId })` set one, when a module was rendered as another user, or when a resolver pushed the queue event it handles. Of the `setContext()` fields, only `installContext` and `license` reach it.

`asUser(accountId)` for another user is offline impersonation. It works from any kind once a scope is declared with `allowImpersonation: true`, which needs the map form of `permissions.scopes`. Without one it gets the same 401.

### Invocation time limits

The limits in the table are Forge's [invocation limits](https://developer.atlassian.com/platform/forge/limits-invocation/). `timeoutSeconds` on the function of a scheduled trigger or consumer sets its limit, from 1 to 900 seconds. A value outside that range fails manifest validation at deploy. `timeoutSeconds` on any other kind is ignored.

forge-sim lets an invocation run to the end however long it takes. When one ends past its limit, the sim logs a `TIMEOUT` error. A function that used more than 80% of its limit gets a `SLOW` warning. A consumer gets only the `TIMEOUT` error, and it is printed to the console instead of the sim log.

---

## `sim.kvs` — Key-Value Storage

Storage behind `@forge/kvs`: plain KVS, secrets and the Custom Entity Store. `@forge/api`'s legacy `storage` export is not supported.

### Basic CRUD

```typescript no-check
sim.kvs.get(key: string): Promise<any>
sim.kvs.set(key: string, value: any, options?: SetOptions): Promise<void | SetResult>
sim.kvs.delete(key: string): Promise<void>

sim.kvs.batchGet(items: Array<{ key, entityName?, options? }>): Promise<{ successfulKeys, failedKeys }>
sim.kvs.batchSet(items: Array<{ key, value, entityName?, options? }>): Promise<{ successfulKeys, failedKeys }>
sim.kvs.batchDelete(items: Array<{ key, entityName? }>): Promise<{ successfulKeys, failedKeys }>

sim.kvs.getMany(keys: string[]): Promise<Map<string, any>>       // sim-only
sim.kvs.setMany(entries: Array<{ key, value }>): Promise<void>   // sim-only
sim.kvs.deleteMany(keys: string[]): Promise<void>                // sim-only
```

`options` is what `kvs.set` takes in `@forge/kvs`: `keyPolicy` (`'OVERRIDE'` or
`'FAIL_IF_EXISTS'`), `returnValue` (`'PREVIOUS'` or `'LATEST'`, which makes the
call resolve with that entry) and `ttl` (`{ value, unit }`). The sim records
`ttl` as the entry's `expireTime`, returned when metadata is requested, but
does not delete or hide an expired entry.

The batch methods mirror `@forge/kvs` and take 1 to 25 items. A rejected item
comes back in `failedKeys` with its error code, and a key that
`batchGet` does not find is left out of the result. A problem with the whole
batch throws: `INVALID_BATCH` for an empty batch, `BATCH_SIZE_EXCEEDED` for more
than 25 items, `DUPLICATE_KEY`, or `MAX_SIZE` for a `batchSet` payload over
4 MB. `getMany`, `setMany` and `deleteMany` have no batch limits. `setMany`
calls `set()` for each entry, so it throws on the first rejected entry and
keeps the writes made before it.

#### Limits and error codes

Forge's storage limits and error codes apply on every path into the store:
this direct API, `kvs.entity().set()`, `setSecret()`, batch items, transaction
items, and app code's `@forge/kvs` calls. A rejected call throws a
`KVSQueryError` with the code in `.code`, except a batch item, which comes back
in `failedKeys`. `KVSQueryError` is not exported from `forge-sim`, so assert on
`err.code`, or on `err.name === 'KVSQueryError'`. App code's `@forge/kvs`
throws its own `ForgeKvsAPIError` with the same code.

| Rule | Code |
|---|---|
| Key matches `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/` | `INVALID_KEY` |
| Key is at most 500 characters | `KEY_TOO_LONG` |
| Key is non-empty | `KEY_TOO_SHORT` (KVS, secrets) / `EMPTY_KEY` (entities) |
| Value is not `null`/`undefined` | `INVALID_VALUE` |
| Serialized value is at most 240 KiB | `MAX_SIZE` |
| Object depth is at most 31 | `MAX_DEPTH` |
| `keyPolicy: 'FAIL_IF_EXISTS'` on an existing key | `KEY_ALREADY_EXISTS` |

Codes follow [KVS error handling](https://developer.atlassian.com/platform/forge/storage-reference/kvs-errorhandling/)
and [Custom Entity Store error handling](https://developer.atlassian.com/platform/forge/storage-reference/entities-errorhandling/).
Limits follow [KVS and Custom Entity Store limits](https://developer.atlassian.com/platform/forge/limits-kvs-ce/).

### Queries

```typescript
import { WhereConditions } from 'forge-sim';

const page = await sim.kvs.query()
  .where('key', WhereConditions.beginsWith('board:'))
  .limit(10)
  .getMany();
// page: { results: Array<{ key, value }>, nextCursor?: string }

if (page.nextCursor) {
  const nextPage = await sim.kvs.query()
    .where('key', WhereConditions.beginsWith('board:'))
    .limit(10)
    .cursor(page.nextCursor)
    .getMany();
}
```

`WhereConditions` mirrors the `@forge/kvs` clause builder.
`sim.kvs.query().where('key', …)` accepts only
`WhereConditions.beginsWith(prefix)`, as in `@forge/kvs`. A clause with no
`condition` field, such as a bare string or `{ beginsWith: 'x' }`, throws an
error that points at the helper. `between(min, max)`, `equalTo(value)`,
`greaterThan(value)`, `greaterThanEqualTo(value)`, `lessThan(value)` and
`lessThanEqualTo(value)` are range conditions for an entity index query,
`entity(name).query().index(...).where(...)`. An entity index query does not
check its clause, so build it with the `WhereConditions` helpers.

A page holds 10 results unless `limit(n)` says otherwise, and `n` must be an
integer from 1 to 100. Out of range is `LIST_QUERY_LIMIT_EXCEEDED` for
`kvs.query()` and `COMPLEX_QUERY_PAGE_LIMIT_NOT_IN_RANGE` for entity queries.
Keys come back in code-unit order, the same order app code's `@forge/kvs`
queries see.

### Transactions

```typescript no-check
sim.kvs.transact(): TransactionBuilder

builder.set(key: string, value: any, entity?: { entityName: string; conditions?: Filter }, options?: { ttl }): TransactionBuilder
builder.delete(key: string, entity?: { entityName: string; conditions?: Filter }): TransactionBuilder
builder.check(key: string, entity: { entityName: string; conditions: Filter }): TransactionBuilder
builder.execute(): Promise<void>
```

A transaction applies all of its operations or none of them. It mirrors `kvs.transact()` in `@forge/kvs`. App code's transactions reach the same store and get the same checks.

```typescript run=docs-examples/api-examples.test.ts#kvs-transactions
await sim.kvs.transact()
  .set('key1', { count: 1 })
  .set('key2', { count: 2 })
  .delete('key3')
  .execute();
```

`set()` and `delete()` act on plain KVS keys. Given an `entity` argument, they act on that Custom Entity Store entity instead, and the `conditions` in it must hold for the entity's stored value. `check()` writes nothing. It adds a condition on another entity value that must hold for the transaction to commit. Every condition is checked before any write, and if one fails, `execute()` rejects with `CONDITION_FAILED` and nothing is applied.

Build `conditions` with `Filter` and `FilterConditions` from `@forge/kvs`. forge-sim does not export them.

```typescript
import { Filter, FilterConditions } from '@forge/kvs';

interface Order { status: string; total: number }

// Pay order-1 and empty cart-1, but only while order-1 is still open
// and order-2 has not been cancelled.
await sim.kvs.transact()
  .set('order-1', { status: 'paid', total: 10 }, {
    entityName: 'order',
    conditions: new Filter<Order>().and('status', FilterConditions.equalTo('open')),
  })
  .delete('cart-1')
  .check('order-2', {
    entityName: 'order',
    conditions: new Filter<Order>().and('status', FilterConditions.notEqualTo('cancelled')),
  })
  .execute();
```

Pass `ttl` in the fourth argument of `set()`, after the entity reference. As in the shipped `@forge/kvs` client, a `{ ttl }` passed third is read as an entity reference and the ttl is dropped.

A transaction holds at most 25 operations, counting sets, deletes and checks. It may use each key once, and its payload may be at most 4 MB. Breaking these limits rejects with `TRANSACTION_OPERATION_LIMIT_EXCEEDED`, `TRANSACTION_DUPLICATE_KEY` or `MAX_SIZE`. An undeclared entity name, or a key or value that a single write would reject, also fails the whole transaction before anything is applied. Forge documents the condition and limit failures without naming codes, so `CONDITION_FAILED`, `TRANSACTION_OPERATION_LIMIT_EXCEEDED` and `TRANSACTION_DUPLICATE_KEY` are the sim's own.

### Entity Store

```typescript
import { Sort } from 'forge-sim';   // in app code, import Sort from '@forge/kvs'

const employees = sim.kvs.entity('employee');   // schema comes from the manifest below

await employees.set('emp-1', { surname: 'Pat', department: 'Engineering', age: 30 });
// set() takes the same options as sim.kvs.set(): keyPolicy, returnValue, ttl
const emp = await employees.get('emp-1');
await employees.delete('emp-1');

// Indexed queries use an index and partition declared in the manifest entity schema.
// Use the Sort enum: @forge/kvs types .sort() against it, so the string 'ASC' fails type checking.
const result = await employees.query()
  .index('by-department', { partition: ['Engineering'] })
  .sort(Sort.ASC)
  .limit(25)
  .getMany();
```

#### Manifest schema (`app.storage.entities`)

Entities are declared in `manifest.yml` under `app.storage.entities`
([Atlassian's Custom Entities docs](https://developer.atlassian.com/platform/forge/runtime-reference/custom-entities/)).
A deploy registers every entity with `sim.kvs`, and entity calls are then
checked against the schema:

- an entity name that does not match a declared name exactly throws `ENTITY_NOT_FOUND`
- an attribute that is not declared, or a value of the wrong type, throws `VALIDATION_ERROR`
- a query must call `.index(name, { partition })` before anything else, or it throws `QUERY_INDEX_REQUIRED`
- `partition` must hold one value for each partition attribute the index declares, and none for an index without a partition, or the query throws `QUERY_PARTITION_INVALID`
- an index that is not declared throws `INDEX_NOT_FOUND`

```yaml
app:
  storage:
    entities:
      - name: employee                # required, unique per manifest
        attributes:                   # required — map of attribute name → type
          surname:
            type: string              # integer | float | string | boolean | any
          department:
            type: string
          age:
            type: integer
        indexes:                      # optional
          - surname                   # string shorthand: range key on that attribute
          - name: by-department       # object form
            partition:
              - department            # partition key attribute(s)
            range: [age]              # single range key attribute (must be a list)
```

A deploy fails when the schema breaks one of these rules:

- `name`: required and unique across the manifest. It uses only lowercase
  `a-z`, `0-9`, `:`, `-`, `_` and `.`, and is 3 to 60 characters long. It must
  not start with `_`, `.` or `-`, end with `.`, or contain two dots in a row.
- `attributes`: required map. Each attribute needs a `type` of `integer`,
  `float`, `string`, `boolean` or `any`.
- `indexes`: optional. Each entry takes one of two forms:
  - String shorthand: `- surname` declares an index named `surname` with that
    attribute as the range key.
  - Object form: `name` (required, unique), `range` (required, a one-element
    list such as `range: [age]`) and `partition` (optional, a list of one or
    more attribute names). A bare string such as `range: age` fails, and so
    does an empty or multi-element `range` list.
- A partition or range key must name an attribute declared in `attributes`.

### Secrets

```typescript no-check
sim.kvs.getSecret(key: string): Promise<any>
sim.kvs.setSecret(key: string, value: any, options?: SetOptions): Promise<void | SetResult>
sim.kvs.deleteSecret(key: string): Promise<void>
```

### Dump & Restore

```typescript no-check
sim.kvs.dump(): Record<string, any>               // Plain KVS as raw values
sim.kvs.dumpAll(): EntityStoreDump                 // Full state (KVS + entities + secrets)
sim.kvs.restore(data: Record<string, any>): void   // Restore plain KVS
sim.kvs.restoreAll(dump: EntityStoreDump): void     // Restore full state
sim.kvs.clear(): void                              // Clear runtime data (preserves schemas)
sim.kvs.clearAll(): void                           // Full clear including schemas
```

`restore()` and `restoreAll()` merge the dump into the current store, so keys written after the dump stay. Call `clear()` first for an exact restore.

### Latency Simulation

```typescript no-check
sim.kvs.setLatency(latency: boolean | number): void
```

Adds artificial latency to KVS calls. `true` yields a macrotask per call, a number adds a random delay of 0 to that many milliseconds, and `false`, the default, turns it off. `createSimulator({ storageLatency })` sets the starting value.

The delay applies to direct `sim.kvs.get()`, `set()` and `delete()` calls, the batch methods and `transact().execute()`, and to the batch and transaction calls app code makes through `@forge/kvs`. Secrets, entity calls, `query().getMany()`, `getMany()`, `deleteMany()`, and app code's own `@forge/kvs` get, set, delete, query and entity calls are not delayed.

In-memory KVS calls normally complete too fast for concurrent code paths to interleave, and latency opens read-modify-write windows between them. Pair it with `sim.queue.setMode('concurrent')` to expose race conditions in a consumer that calls `sim.kvs` directly. See [Hunting race conditions](../testing/README.md#hunting-race-conditions-concurrent-mode--kvs-latency) in the testing guide.

---

## `sim.sql` — Forge SQL

`sim.sql` runs an ephemeral MySQL 8.4 server. `query()` starts it on first use. A start takes several seconds, and the first one on a machine may download MySQL. [SQL Tests](../testing/README.md#sql-tests) says how to keep that wait out of your tests. `executeMultiStatement()` and `restoreFromFile()` need a running server, so call `await sim.sql.start()` or run a query before them.

```typescript no-check
sim.sql.start(): Promise<void>               // Optional before query(); needed before executeMultiStatement()
sim.sql.stop(): Promise<void>                // Stop MySQL server
sim.sql.isRunning: boolean                   // Check if server is running
sim.sql.port: number | null                  // MySQL port (for external tools)

sim.sql.query<T>(sql: string, params?: any[]): Promise<T[]>
sim.sql.executeMultiStatement(sql: string): Promise<void>    // For dumps/migrations

sim.sql.createFetchFunction(): FetchFunction  // fetch-like (path, options) function that answers @forge/sql requests
sim.sql.getConnectionConfig(): { host, port, user, database } | null   // null until the server has started

sim.sql.setInitSQLFilePath(path: string): void  // Replay a sql.dump on first start (throws SqlRestoreError on a failing statement)
sim.sql.restored: SqlRestoreSummary | null      // { file, statements, tables, views } once that replay ran
sim.sql.restoreFromFile(path: string): Promise<SqlRestoreSummary>  // Replay a dump into the running server
```

```typescript
// Example
await sim.sql.query('INSERT INTO users (name, active) VALUES (?, ?)', ['Alice', true]);
const rows = await sim.sql.query('SELECT * FROM users WHERE active = ?', [true]);
```

### Errors

A failing statement answers with Forge's error envelope. App code's `@forge/sql` throws a `ForgeSQLAPIError` with `code: 'SQL_EXECUTION_ERROR'`, `message: 'Unknown SQL execution error'`, a `suggestion`, and the MySQL error under `context.debug` (`{ code: 'ER_DUP_ENTRY', errno, sqlMessage, sqlState }`). The `error.code === errorCodes.SQL_EXECUTION_ERROR` branch and the `debug.code` check from the [error handling](https://developer.atlassian.com/platform/forge/storage-reference/sql-handling-errors/) docs work as on Forge.

`sim.sql.query()` throws a `ForgeSqlError` with the same `code`, `suggestion` and `debug`, and the MySQL message in `.message`. `ForgeSqlError` is not exported from `forge-sim`, so assert on `err.code` or on `err.name === 'ForgeSqlError'`. MCP `forge_sql_execute` and the Tools API's `POST /api/sql/query` route report the same fields.

The sim does not enforce Forge's query time limit, so a long query runs to completion. `QUERY_TIMED_OUT` appears only when the MySQL driver itself times out.

### Persistence

`forge-sim dev` saves SQL state to `<app>/.forge-sim/state/sql.dump` and replays it at boot, before it deploys. In a test, replay a dump with `sim.sql.setInitSQLFilePath(path)` before the server starts, or with `sim.sql.restoreFromFile(path)` on a running server.

A dump holds every base table (`SHOW CREATE TABLE`, then INSERTs) and then every view, in dependency order. Each statement ends at a line that ends in `;`, and a statement may span several lines. Values round-trip without loss: JSON columns keep their JSON text, so a scalar stays a scalar. BIGINT values are written as strings so no digit is rounded, temporal columns are written as literals, and a `DEFAULT CURRENT_TIMESTAMP` column keeps its stored value. The INSERTs leave out generated columns, which MySQL computes again. Procedures, functions and triggers are not saved.

The replay runs statement by statement over one connection with foreign-key checks off. A failing statement throws a `SqlRestoreError` naming the statement number, its text and the database error. In a replay set with `setInitSQLFilePath()`, the failure also stops the server.

---

## `sim.objectStore` — Object Store

Simulates `@forge/object-store`. Forge requires a `modules.objectStore`
entry in the manifest. The sim warns once when app code uses the object store
without one and carries on, and `sim.objectStore.*` works either way. An
ephemeral HTTP server backs the pre-signed upload and download URLs. The sim
enforces the 1 GB object limit, the 90-day maximum TTL and CRC32, CRC32C, SHA1
and SHA256 checksums.

```typescript no-check
// Backend API (mirrors @forge/object-store)
sim.objectStore.createUploadUrl(body: UploadUrlBody): Promise<{ url: string }>
sim.objectStore.createPublicUploadUrl(body: UploadUrlBody): Promise<{ url: string }>
sim.objectStore.createDownloadUrl(key: string, options?: { cdn?: boolean }): Promise<{ url: string } | undefined>  // key string, NOT a body object; absent key → undefined
sim.objectStore.createPublicDownloadUrl(key: string, options?: { cdn?: boolean }): Promise<{ url: string } | undefined>
sim.objectStore.createCDNUrl(key: string, options?: { ttlSeconds?: number }): Promise<{ url: string } | undefined>  // CDN bucket; ttlSeconds above 0, at most 29 days
sim.objectStore.get(key: string, options?: { cdn?: boolean }): Promise<ObjectReference | undefined>  // metadata
sim.objectStore.delete(key: string, options?: { cdn?: boolean }): Promise<void>

// Test setup & introspection (sim-only; @forge/object-store has no put() or download())
sim.objectStore.put(key, data, ttlSeconds?): Promise<void>           // deprecated, use seedObject()
sim.objectStore.download(key): Promise<Buffer | undefined>           // deprecated, use getObjectContent()
sim.objectStore.seedObject({ key, data, contentType?, cdn?, ttlSeconds? }): ObjectReference
sim.objectStore.listObjects(bucket?: 'default' | 'cdn'): ObjectMetadata[]
sim.objectStore.getObjectContent(key, options?): { buffer: Buffer; contentType: string } | undefined
sim.objectStore.dumpAll(): ObjectStoreDump
sim.objectStore.restoreAll(dump: ObjectStoreDump): void
sim.objectStore.reset(): void
```

```typescript no-check
// Example: seed a file, then exercise app code that reads it
sim.objectStore.seedObject({ key: 'reports/q3.csv', data: 'a,b\n1,2', contentType: 'text/csv' });
const meta = await sim.objectStore.get('reports/q3.csv');   // { key, checksum, size, ... }
```

---

## `sim.queue` — Async Events

Simulates `@forge/events` queues. A push delivers each event to the queue's consumer.

```typescript no-check
sim.queue.push(queueKey: string, events: QueueEvent | QueueEvent[]): Promise<QueuePushResult>   // { jobId }, the id getJob() takes
sim.queue.registerConsumer(queueKey: string, handler: Function, options?: { timeoutSeconds?: number }): void  // prefer sim.registerConsumer, which runs the handler as a consumer invocation
sim.queue.getEventLog(): Array<{ queueKey, jobId, event: { body, status, error?, eventId, retryCount, ... } }>
sim.queue.getJob(jobId: string): QueueJob | undefined   // { jobId, queueKey, events, stats: { success, inProgress, failed }, cancelled }
sim.queue.getStats(): Record<string, { consumers: number; jobs: number; events: number; succeeded: number; failed: number; retried: number }>
sim.queue.setMode(mode: 'sequential' | 'concurrent'): void
sim.queue.clear(): void                            // Clears jobs/events/stats; consumers stay registered
sim.queue.clearAll(): void                         // Full teardown incl. consumers (reset/deploy infrastructure)
```

`clear()` is safe in a `beforeEach`. It wipes jobs, events and stats and keeps
the consumer registrations a deploy made. After `clearAll()`, pushed events
have no consumers until the next deploy registers them.

```typescript
interface QueueEvent {
  body: Record<string, unknown>;
  delayInSeconds?: number;   // Accepted for API parity; not simulated (events process immediately)
  concurrency?: {
    key: string;             // Named semaphore, shared across queues (per Forge spec)
    limit: number;           // Max events processing under this key at once
  };
}
```

The default processing mode is `sequential`: `push()` runs consumers one at a time and resolves when all have finished. Switch to `concurrent` with `setMode()` or with `queueMode` in `createSimulator()` to process a push's events in parallel. See [Hunting race conditions](../testing/README.md#hunting-race-conditions-concurrent-mode--kvs-latency) in the testing guide.

A consumer is called with `(event, context)` and runs as the app. `event` is `{ body, queueName, jobId, eventId }`, plus `retryContext` on a retry. A consumer requests a retry by returning `new InvocationError(retryOptions)` from `@forge/events`, or a `QueueResponse` on which it called `.retry()`. The event is then delivered again with `event.retryContext`, up to 4 retries. The sim delivers it again at once and does not wait for `retryAfter`.

---

## `sim.resolver` — Resolver Registry

`deploy()` registers the app's resolver functions here, and a test can register its own.

```typescript no-check
sim.resolver.registerDispatch(functionKey: string, dispatch: ResolverDispatch, keys?: Iterable<string>): void
sim.resolver.define(functionKey: string, handler: Function): void
sim.resolver.invoke(functionKey: string, payload?: any, context?: Partial<ResolverContext>): Promise<any>  // context: one-shot override
sim.resolver.getDefinitions(): string[]
sim.resolver.getDispatchKeys(): string[]
sim.resolver.getHandler(functionKey: string): Function | undefined   // define()d handlers only
sim.resolver.setContext(overrides: Partial<ResolverContext>): void   // replaces the previous overrides
sim.resolver.clear(): void                         // sim.reset() calls this
```

A resolver function exports the closure that `@forge/resolver`'s `getDefinitions()` returns, and the platform calls it with the requested key. `registerDispatch()` registers that closure under its manifest function key. `invoke()` takes a definition key, the name passed to `resolver.define()`, and calls the handler or closure that defines it. `deploy()` registers every resolver function and records the keys each one defines, so `getDefinitions()` lists them and a `sim.invoke()` without `moduleKey` can tell which function owns a key. When two functions own a key, pass `moduleKey`. An app on [manual packaging](../testing/README.md#manual-packaging-prebuilt-apps) is not built by forge-sim, so its keys are not recorded. A test that builds a `Resolver` itself registers it the same way:

```typescript no-check
import Resolver from '@forge/resolver';
const resolver = new Resolver().define('hello', async (req) => `hi ${req.payload.name}`);
sim.resolver.registerDispatch('my-fn', resolver.getDefinitions());
await sim.invoke('hello', { name: 'x' });
```

`define()` registers one handler directly, outside any function, for tests that want no `Resolver` at all. `getHandler()` returns only handlers registered with `define()`. A deployed app's definitions are reached through `invoke()`. `setContext()` replaces the previous sticky overrides, so pass every field each time.

`clear()` removes every resolver definition and registered dispatch closure,
and the sticky `setContext()` overrides. `sim.reset()` calls it. For cleanup
between tests, call `sim.reset()` so wiring and state stay consistent.

---

## `sim.functions` — Function Registry

Holds every function handler the simulator knows, with its kind.

```typescript no-check
sim.functions.get(key: string): { key: string; type: ForgeFunctionType; handler: Function } | undefined
sim.functions.getHandler(key: string): Function | undefined
sim.functions.getType(key: string): ForgeFunctionType | undefined
sim.functions.has(key: string): boolean
sim.functions.keys(): string[]
sim.functions.keysOfType(type: ForgeFunctionType): string[]
sim.functions.register(key: string, handler: Function, type?: ForgeFunctionType): void   // what sim.registerFunction() calls
sim.functions.remove(key: string): boolean
sim.functions.clear(): void

type ForgeFunctionType =
  | 'resolver' | 'action' | 'workflow' | 'trigger' | 'consumer' | 'scheduledTrigger'
  | 'webTrigger' | 'preUninstall' | 'customFieldValue' | 'jqlFunction' | 'generic';
```

A deploy registers each handler it loads under its manifest function key, with the kind the manifest gives the function, or `'generic'` when no module binds it. [`sim.registerFunction()`](#resolvers--invocation) writes here too. `sim.invoke()` takes a function's kind from the manifest, and falls back to this registry for a key the manifest does not declare. [Functions](#functions-calling-convention-identity-and-time-limits) says what each kind means. `sim.reset()` empties the registry.

---

## `sim.productApi` — Product API

Answers `requestJira()`, `requestConfluence()`, `requestBitbucket()` and the `stargate` gateway calls, from mocks or from a connected site.

```typescript no-check
sim.productApi.mock(product: string, handler: ProductApiHandler): void
sim.productApi.mockRoutes(product: string, routes: Record<string, any>): void
sim.productApi.mockGraphQL(mocks: Record<string, any>): void
sim.productApi.request(product: string, path: string, opts?: ProductApiRequest): Promise<ProductApiResponse>
sim.productApi.requestGraph(query: string, variables?: object): Promise<ProductApiResponse>  // = request('stargate', '/graphql', …)

sim.productApi.getMockRoutes(product: string): string[]   // registered route keys, in registration order

sim.productApi.connectRealApis(account: AtlassianAccount): void
sim.productApi.disconnectRealApis(): void
sim.productApi.isRealMode: boolean
sim.productApi.connectedAccount: AtlassianAccount | null

sim.productApi.setCurrentUser(user: { accountId: string; displayName: string; emailAddress?: string; avatarUrl?: string } | null): void
sim.productApi.getCurrentUser(): { accountId: string; displayName: string; emailAddress?: string; avatarUrl?: string } | null
sim.productApi.clear(): void
```

`sim.mockProductApi()`, `sim.mockProductRoutes()` and `sim.mockGraphQL()` call `mock()`, `mockRoutes()` and `mockGraphQL()` here. Mocks answer ahead of a connected site, as [Product API Mocking](#product-api-mocking) describes.

`setCurrentUser()` sets the acting user. Jira's `GET /rest/api/3/myself` (or `/rest/api/2/myself`) and Confluence's current-user route then answer with that user, ahead of a connected site and ahead of a `mockProductApi()` handler. A `mockProductRoutes()` route that matches the path answers instead of the acting user. `null` removes the acting user.

Repeated `mockRoutes()` calls merge. Routes accumulate across calls for the same product, as if all were passed in one call, and re-registering the same `"METHOD /path"` key updates that route's response in place. Paths match by prefix and the longest matching prefix wins, so a `GET /rest/api/3/issue/` catch-all does not shadow a more specific `GET /rest/api/3/issue/PROJ-1`, whichever was registered first. Ties on length go to the route registered first.

To wipe mocks, use `sim.reset()` or `sim.productApi.clear()`. Both also disconnect a site connected with `loadAuthFromEnv()` or `connectRealApis()`, so connect again afterwards if the test needs the live site. `mock(product, handler)` replaces the product's handler.

A function handler receives the request path and options and returns the body. To build request paths in app or test code, import `route` from `@forge/api`, since forge-sim does not export one.

```typescript
sim.mockProductRoutes('jira', {
  'GET /rest/api/3/issue/': (path: string) =>
    ({ id: '10001', key: path.split('/').pop(), fields: { summary: 'Test' } }),
});
```

### `mockResponse()` — non-200 responses

A plain route value is the body of a 200 response. For another status, headers or an empty body, use `mockResponse()` from `forge-sim`:

```typescript no-check
mockResponse(status: number, body?: unknown, headers?: Record<string, string>): MockResponseTag
```

```typescript
import { mockResponse } from 'forge-sim';

sim.mockProductRoutes('jira', {
  'PUT /rest/api/3/issue/FAIL-1': mockResponse(500, { error: 'boom' }),
  'POST /rest/api/3/search/jql': mockResponse(429, { msg: 'slow down' }, { 'Retry-After': '60' }),
  'DELETE /rest/api/3/version/10001': mockResponse(204),
});
```

`requestJira()` does not throw on a non-2xx status. App code sees `res.ok === false` and `res.status`. A function handler can also return a `mockResponse(...)`. The return value is a plain tagged object, `{ __forgeSimMockResponse: true, status, body?, headers? }`, so it survives JSON serialization. Over MCP, write the literal directly, as [Mock arguments](../ai/mcp.md#mock-arguments) shows. [Error responses with `mockResponse()`](../testing/README.md#error-responses-with-mockresponse) in the testing guide has more examples.

---

## `sim.properties` — Entity Properties

An in-memory store for Jira issue properties and Confluence content and space properties.

```typescript no-check
sim.properties.getIssueProperty(issueId: string, propertyKey: string): any | undefined
sim.properties.setIssueProperty(issueId: string, propertyKey: string, value: any): void
sim.properties.deleteIssueProperty(issueId: string, propertyKey: string): boolean

sim.properties.getContentProperty(contentId: string, propertyKey: string): any | undefined
sim.properties.setContentProperty(contentId: string, propertyKey: string, value: any): void
sim.properties.deleteContentProperty(contentId: string, propertyKey: string): boolean

sim.properties.getSpaceProperty(spaceKey: string, propertyKey: string): any | undefined
sim.properties.setSpaceProperty(spaceKey: string, propertyKey: string, value: any): void
sim.properties.deleteSpaceProperty(spaceKey: string, propertyKey: string): boolean

sim.properties.dump(): Record<string, any>   // every property, keyed "jira:issue:<issue>:<key>", "confluence:content:<id>:<key>" or "confluence:space:<spaceKey>:<key>"
sim.properties.clear(): void
```

The store answers these product API routes before any mock or connected site sees them:

| Product | Route | Methods |
|---|---|---|
| `jira` | `/rest/api/2/issue/{issue}/properties/{key}`, and the same under `/rest/api/3/` | GET, PUT, DELETE |
| `jira` | `/rest/api/2/issue/{issue}/properties`, and the same under `/rest/api/3/` | GET, which lists the keys |
| `jira` | `/rest/api/2/issue/properties`, and the same under `/rest/api/3/` | POST with `{ entitiesIds, properties }`, which sets every property on every issue |
| `confluence` | `/rest/api/content/{id}/property/{key}` | GET, PUT, POST, DELETE |
| `confluence` | `/rest/api/space/{spaceKey}/property/{key}` | GET, PUT, POST, DELETE |

A GET for a property that is not set answers 404. A property is stored under the exact id the path names, so one written under `PROJ-1` is not found under the issue's numeric id.

`useIssueProperty()` from `@forge/react` calls the Jira routes, so it reads and writes this store. `useContentProperty()` and `useSpaceProperty()` call Confluence's `/wiki/api/v2/` property routes, which the store does not answer, so mock those routes with `sim.mockProductRoutes('confluence', …)`. The store's Confluence patterns have no `/wiki` prefix, so a request to `/wiki/rest/api/content/…` also goes past it to your mocks or the connected site.

---

## `sim.externalAuth` — Third-Party Auth

Manages OAuth providers defined in `manifest.yml` (`providers.auth.*`).

```typescript no-check
// Token management
sim.externalAuth.setToken(providerKey: string, token: ThirdPartyToken): void
sim.externalAuth.getToken(providerKey: string): ThirdPartyToken | undefined
sim.externalAuth.hasCredentials(providerKey: string, scopes?: string[]): boolean
sim.externalAuth.revokeToken(providerKey: string): void

// Provider info
sim.externalAuth.getProvider(key: string): ManifestAuthProvider | undefined
sim.externalAuth.listProviders(): ManifestAuthProvider[]

// OAuth flow (interactive, opens browser)
sim.externalAuth.interactiveOAuthFlow(providerKey: string): Promise<ThirdPartyToken | null>   // needs a client secret (setSecret); null if missing or cancelled

// Secrets
sim.externalAuth.setSecret(providerKey: string, clientSecret: string): void
sim.externalAuth.hasSecret(providerKey: string): boolean

// Hook for testing (intercept browser open)
sim.externalAuth.onAuthUrl: ((url: string) => void) | null
```

A mocked provider call still needs a stored token. Seed one with `sim.externalAuth.setToken('google', { provider: 'google', accessToken: 'test' })`. After that, `asUser().withProvider('google', 'google-apis').fetch('/me')` is answered by `sim.productApi.mockRoutes('google-apis', ...)`, and no HTTP request is sent. Mocks are keyed by the provider's remote key, which is the provider's first remote when `withProvider()` names none. Without a token, `@forge/api` throws "no credentials previously requested" before any mock is consulted.

---

## `sim.remotes` — Forge Remotes

Answers the calls app code makes to the remotes its manifest declares.

```typescript no-check
// What @forge/api invokeRemote(remoteKey, …) reaches
sim.remotes.invoke(remoteKey: string, options: { path: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<ProductApiResponse>

// What @forge/bridge requestRemote(remoteKey, …) reaches
sim.remotes.request(remoteKey: string, options: { path: string; method?: string; headers?: Record<string, string>; body?: string }): Promise<ProductApiResponse>

// What @forge/bridge invokeRemote(…) reaches: the endpoint comes from the calling module
sim.remotes.invokeFromBridge(options: { path: string; method?: string; headers?: Record<string, string>; body?: unknown; endpointKey?: string }): Promise<
  | { success: true; payload: { status: number; statusText: string; headers: Record<string, string>; body: unknown } }
  | { success: false; error: { status: number; statusText: string; headers: Record<string, string>; body: unknown } }
>
```

Every call goes to the product API mocks first, under the remote's key, so `sim.mockProductRoutes('<remoteKey>', …)` answers it. forge-sim sends an HTTP request to the remote's `baseUrl`, signed with a FIT from [`sim.fit`](#simfit--forge-invocation-tokens), only when nothing is mocked for that remote. A remote key the manifest does not declare gets a 404 response that lists the declared remotes. [Talking to your remote backend](../local-development/remotes.md) describes the headers, the FIT claims and how `invokeRemote()` from `@forge/bridge` picks its endpoint.

---

## `sim.fit` — Forge Invocation Tokens

Signs the Forge Invocation Token (FIT) that forge-sim puts in the `authorization` header of each HTTP request it sends to a remote.

```typescript no-check
sim.fit.init(appDir: string): Promise<void>      // load the key pair from <appDir>/.forge-sim/fit-keys/, or generate and save one
sim.fit.initInMemory(): Promise<void>            // generate a key pair held in memory only
sim.fit.sign(claims: FITClaims): Promise<string> // an RS256 JWT, issuer forge-sim, kid forge-sim-1, valid for 5 minutes
sim.fit.getJWKS(): { keys: JWK[] }               // the public key, as forge-sim dev serves it at /__forge/jwks.json
sim.fit.isInitialized: boolean
```

A deploy calls `init(appDir)` when the manifest declares remotes. Until a key exists, an HTTP request to a remote goes out with no `authorization` header and the sim logs an error. A test that uses `sim.loadManifest()` instead of `sim.deploy()` calls `initInMemory()` or `init(appDir)` itself. See [Key persistence](../local-development/remotes.md#key-persistence).

---

## `sim.llm` — Anthropic LLM

Answers the `@forge/llm` calls app code makes. It has two modes:

1. Mock: queued responses, returned in the order they were queued.
2. Proxy: when an Anthropic key is available, calls go to the Anthropic Messages API, translated between `@forge/llm`'s OpenAI-shaped format and Anthropic's.

A non-blank `ANTHROPIC_API_KEY` in the process environment always counts as available. The `forge-sim auth --llm` key counts only after `sim.loadAuthFromEnv()` has loaded it, or on a channel that connects, and `sim.unloadAuth()` drops it again. `sim.llm.setApiKey()` sets a key directly.

Queued mock responses are used before the proxy.

```typescript no-check
// Direct calls (the prompt shape @forge/llm sends)
sim.llm.chat(prompt: LlmPrompt): Promise<LlmResponse>
sim.llm.stream(prompt: LlmPrompt): Promise<LlmStreamResponse>
sim.llm.list(): Promise<ModelListResponse>

// Mock management
sim.llm.mockResponse(mock: MockLlmResponse): void          // queue one
sim.llm.mockResponses(...mocks: MockLlmResponse[]): void   // queue many (FIFO)

// Assertions & lifecycle
sim.llm.getHistory(): Array<{ prompt: LlmPrompt; response: LlmResponse }>
sim.llm.reset(): void                                      // clear queue + history

// API key (real-proxy mode)
sim.llm.setApiKey(key: string): void
sim.llm.getApiKey(): string | null                          // env wins over config
```

### MockLlmResponse shape

```typescript no-check
interface MockLlmResponse {
  content: string | ContentPart[];        // assistant text
  tool_calls?: LlmToolCall[];             // optional tool-use blocks
  finish_reason?: string;                  // defaults to 'tool_use' if tool_calls, else 'end_turn'
}
```

### Typical test pattern

```typescript
// Queue a multi-turn agent loop
sim.llm.mockResponses(
  { content: '', tool_calls: [{ id: 'c1', type: 'function', index: 0,
    function: { name: 'get_data', arguments: { query: 'issues' } } }] },
  { content: 'Here are your issues.' },
);

const result = await sim.invoke('summarize-issues', { /* ... */ });

// Assert on what was sent
const history = sim.llm.getHistory();
expect(history).toHaveLength(2);
expect(history[1].prompt.messages.at(-1)?.role).toBe('tool');
```

With no queued mock and no Anthropic key, a direct `sim.llm.chat()` throws `LlmApiError` with code `NO_API_KEY`. App code calling `@forge/llm` gets the package's own `ForgeLlmAPIError` instead, with `code: 'NO_API_KEY'` and `status: 401`. [Mocking @forge/llm](../testing/README.md#mocking-forgellm) in the testing guide has more patterns.

The [MCP server](../ai/mcp.md#tools) offers the same mock queue and history as `forge_llm_mock` and `forge_llm_history`.

---

## `sim.realtime` — Realtime

The channels behind `@forge/realtime` in app code and the realtime calls of `@forge/bridge`. In a test, publishing and delivery happen in the test process.

```typescript no-check
type RealtimePayload = string | Record<string, unknown>;

sim.realtime.publishGlobal(channel: string, payload: RealtimePayload, options?: { token?: string }): Promise<PublishResult>
sim.realtime.publish(channel: string, payload: RealtimePayload, options?: { token?: string; contextOverrides?: string[] }): Promise<PublishResult>
sim.realtime.subscribeGlobal(channel: string, callback: (payload: RealtimePayload) => void, options?: { token?: string; replaySeconds?: number }): { unsubscribe(): void }
sim.realtime.subscribe(channel: string, callback: (payload: RealtimePayload) => void, moduleKey: string | null, options?: { token?: string; contextOverrides?: string[]; replaySeconds?: number }, extension?: Record<string, unknown> | null): { unsubscribe(): void }
sim.realtime.signRealtimeToken(channel: string, claims: Record<string, unknown>, permissions?: Array<'subscribe' | 'publish'>): Promise<{ token: string | null; expiresAt: number | null; errors?: Array<{ message: string }> }>

sim.realtime.getEventLog(): Array<{ eventId: string; channel: string; channelKey: string; payload: RealtimePayload; timestamp: number; global: boolean }>
sim.realtime.getSubscriptions(): Array<{ channelKey: string; subscriberCount: number }>
sim.realtime.onPublish(listener: (event: { channel: string; channelKey: string; payload: RealtimePayload; global: boolean; eventId: string }) => void): () => void
sim.realtime.reset(): void

interface PublishResult {
  eventId: string | null;
  eventTimestamp: string | null;
  errors?: Array<{ message: string }>;   // present only on failure
}
```

To check what the app published, read `getEventLog()`. It records every accepted publish, including one that reached no subscriber, which returns `eventId: null`. A refused publish is left out of the log. Refused publishes include a scoped `publish()` made outside a module's resolver and a publish whose token or `contextOverrides` fail validation. To send an event to a rendered frontend that called `subscribeGlobal()`, call `publishGlobal()` from the test.

`publish()` sends on a channel scoped to a module. As on Forge, it works only inside a resolver invocation that comes from a module, such as a frontend `invoke()` or a `sim.invoke()` whose module the sim knows or can work out. Anywhere else, the test itself included, it delivers nothing, logs a warning and returns `{ eventId: null, eventTimestamp: null, errors: [{ message: 'Unauthorized request' }] }`. `subscribe()` needs a module key or non-empty `contextOverrides`, and throws `Unauthorized request` with neither.

`extension` is the placement the subscriber sits in, in the shape of a resolver's `req.context.extension`, such as `{ issue: { id: '10001' } }`. The board, issue, project, content, space, repository and pull request ids in it are part of the channel's identity. A module subscription is keyed on all of them, and a subscription with `contextOverrides` on the ones the overrides name. A publish reaches the subscriber only when the publishing resolver's `req.context.extension` carries the same ids. Without `extension`, a subscription with `contextOverrides: ['project']` misses a publish from a resolver that runs in a project.

With `replaySeconds`, a new subscriber first receives the events published on its channel in the last `replaySeconds` seconds.

`signRealtimeToken()` returns a token that is valid for one hour, with `expiresAt` in epoch seconds. Without `permissions`, the token allows both subscribing and publishing. A token's claims are part of the channel's identity, so a subscriber without the token never receives a publish made with it. `contextOverrides` are part of the identity too, and an empty array makes the channel global.

The methods ending in `FromBridge` and `resolveSubscriptionKey()` serve the frontend bridge. MCP `forge_realtime_publish` and `forge_realtime_state` reach the same channels.

---

## `sim.webTriggerUrls` — Web Trigger URLs

The URLs app code creates with `webTrigger.getUrl()` from `@forge/api`. It also answers `webTrigger.deleteUrl()` and `webTrigger.queryUrls()`.

```typescript no-check
sim.webTriggerUrls.getUrl(moduleKey: string, forceCreate?: boolean): Promise<string>
sim.webTriggerUrls.deleteUrl(url: string): Promise<void>
sim.webTriggerUrls.queryUrls(moduleKey?: string): Promise<Array<{ moduleKey: string; url: string }>>
sim.webTriggerUrls.resolveId(id: string): string | undefined   // the module key a URL id belongs to
sim.webTriggerUrls.dumpAll(): { urls: Array<{ id: string; moduleKey: string }> }
sim.webTriggerUrls.restoreAll(dump: { urls: Array<{ id: string; moduleKey: string }> }): void
sim.webTriggerUrls.reset(): void
```

`getUrl()` returns the module's existing URL unless `forceCreate` is true. A key that no `webtrigger` module declares throws `Internal error occurred: Failed to get web trigger URL.` A URL has the form `https://<uuid>.hello.atlassian-dev.net/x1/<id>`, or `https://<uuid>.webtrigger.atlassian.app/public/<id>` for a module with `urlFormat: v2`. The `<uuid>` is derived from the manifest's `app.id`, so it is the same on every run. Under `forge-sim dev` a URL points at the dev server instead, as `http://localhost:<port>/x1/<id>` or `/public/<id>`, so it can be called.

`sim.webTriggerUrls.deleteUrl()` reads the id only from an `/x1/` URL and throws for a v2 URL. App code's `webTrigger.deleteUrl()` accepts both forms.

A redeploy drops the URLs whose module the new manifest no longer declares. `forge-sim dev` saves the URL ids in `web-triggers.json` with the rest of the app's state, so they survive a restart. To call a web trigger in a test, use [`sim.fireWebTrigger()`](#triggers).

---

## `sim.ui` — UI Rendering

Renders UI Kit modules to ForgeDoc trees inside the simulator's process. Tests call it directly, and so do the MCP `forge_ui_render` tool, `forge-sim render` and the Tools API's `POST /api/ui/render`. A module open in a `forge-sim dev` browser tab renders in the browser, and `sim.ui` does not see it.

### Rendering

```typescript no-check
sim.ui.render(moduleKey: string, options?: RenderContextOptions): Promise<ForgeDoc | null>
sim.ui.refresh(moduleKey?: string): Promise<ForgeDoc | null>
sim.ui.getForgeDoc(moduleKey?: string): ForgeDoc | null
sim.ui.getRenderedModules(): string[]
sim.ui.waitForContent(moduleKey: string, text: string, timeout?: number | { timeoutMs?: number; timeout?: number }): Promise<ForgeDoc>
sim.ui.getContext(moduleKey?: string): ForgeContext | null
```

```typescript no-check
interface RenderContextOptions {
  context?: Partial<ForgeContext>;      // Raw context fields (merge semantics, see below)
  issueKey?: string;                    // Jira issue key — hydrates issue data into context
  projectKey?: string;                  // Jira project key — hydrates project data
  contentId?: string;                   // Confluence content ID — hydrates content data
  spaceKey?: string;                    // Confluence space key, no lookup (see below)
  extension?: Record<string, any>;      // Replace the FULL extension object (see below)
  macroConfig?: Record<string, unknown>; // One-shot useConfig() values (macro modules only)
}

interface ForgeDoc {
  type: string;                    // Component type (e.g. 'Button', 'Text', 'Fragment')
  props: Record<string, any>;      // Component props
  children: ForgeDoc[];            // Child nodes
  key: string;                     // React key
}
```

`context` and `extension` split the same way as in [`sim.invoke`](#resolvers--invocation):

- `context` merges. Canonical `ForgeContext` fields (`accountId`, `cloudId`, `locale`, `license`, `theme`, ...) go to the top level of the rendered context, and anything else is merged into `extension`. `context` rejects an `extension` key. Use the top-level option for it.
- `extension` replaces the extension object, which holds placement data such as `issue`, `project`, `content`, `space` and `config`. It keeps `type`, set to the module type unless you pass one, and gains any loose `context` fields it does not name. It also turns off the `issueKey`, `projectKey` and `contentId` lookups and the module-type defaults, so values stored with `setMacroConfig()`, `setFieldValue()` or `setHostState()` are not reported to that render. Put `config`, `fieldValue` or `gadgetConfiguration` in the extension yourself if the frame needs them.
- `issueKey`, `projectKey` and `contentId` hydrate placement data into `extension` through the product API, so mock routes apply. Only one is used: `issueKey`, else `contentId`, else `projectKey`. `issueKey` takes the project from the fetched issue, and falls back to the key prefix with a warning if the lookup fails.
- `spaceKey` makes no lookup. With `contentId`, it is the space key used when the content lookup returns none or fails. On its own, it sets the key of the default space placement for a module rendered in a space, and only when no `context` option is passed.
- `macroConfig` is a per-render `useConfig()` seed for `macro` modules, as if a previous config save had run. It does not persist, so use `sim.ui.setMacroConfig` for sticky values.

```typescript
// Hydrate issue placement from a (mocked) Jira issue
await sim.ui.render('issue-panel', { issueKey: 'PROJ-1', context: { accountId: 'alice' } });

// Or declare the placement shape exactly — no hydration
await sim.ui.render('issue-panel', {
  extension: { type: 'jira:issuePanel', issue: { id: '10042', key: 'PROJ-1' } },
});
```

A render reports a light theme unless you pass one. To render a module in dark mode, pass `theme` as a `context` field. `themeState(colorMode)`, exported from `forge-sim`, returns the theme a `forge-sim dev` page reports for that mode. [Theme and color mode](./module-contexts.md#theme-and-color-mode) says what the app reads and how to set the mode on the other channels.

```typescript
import { themeState } from 'forge-sim';

await sim.ui.render('issue-panel', { context: { theme: themeState('dark') } });
```

### Querying the ForgeDoc Tree

```typescript no-check
sim.ui.findByType(doc: ForgeDoc, type: string): ForgeDoc[]
sim.ui.findFirstByType(doc: ForgeDoc, type: string): ForgeDoc | null
sim.ui.findByTypeAndText(doc: ForgeDoc, type: string, text?: string, nth?: number): ForgeDoc
sim.ui.findByProps(doc: ForgeDoc, props: Record<string, any>): ForgeDoc[]
sim.ui.getTextContent(doc: ForgeDoc): string
sim.ui.listComponentTypes(doc: ForgeDoc): string[]
sim.ui.prettyPrint(doc: ForgeDoc): string
```

`findByTypeAndText` throws when no node of that type exists, or none contains the text. `nth` is 1-based and defaults to 1, the first match.

### Interaction

```typescript no-check
sim.ui.interact(node: ForgeDoc, eventName: string, ...args: any[]): any
sim.ui.interactWith(type: string, options?: {
  matchText?: string;
  nthMatch?: number;
  event?: string;       // Default: 'onClick'
  args?: any[];
}): Promise<{ result: any; updatedDoc: ForgeDoc | null }>
sim.ui.fillField(moduleKey: string, name: string, value: unknown): void
sim.ui.submitForm(moduleKey: string, values?: Record<string, unknown>): Promise<unknown>
```

`interactWith` acts on the most recently rendered doc of any module. With more than one module rendered, call `findByTypeAndText` on that module's doc and then `interact()`. `updatedDoc` is read as soon as the handler resolves, before the UI settles, so call `sim.ui.settle()` before asserting on async results.

`fillField` finds the field by `name` among Textfield, TextArea, Checkbox, CheckboxGroup, Radio, RadioGroup, Toggle, Select, DatePicker, TimePicker, UserPicker and Range, and calls its `onChange`. If no field has that name, it throws and lists the named fields. The value reaches `onChange` in these shapes:

- Textfield, TextArea, Checkbox, CheckboxGroup, Radio, RadioGroup and Toggle get a synthetic `{ target: { value, name, type } }` event. Checkbox and Toggle also get `checked` when the value is a boolean.
- Select resolves the value against its options and gets the `{ label, value }` option object react-select emits, or an array of them for `isMulti`.
- Range gets a number, and DatePicker and TimePicker get a string, as Atlaskit emits them.
- UserPicker gets a synthetic `{ target: { value, name } }` event, which differs from the user object a real selection emits.

`submitForm` finds the module's `<Form>` and fires its `onSubmit` with the synthetic event react-hook-form's `handleSubmit` wrapper expects. If `values` is provided, each field is filled with `fillField` first, and fields not in `values` keep their current state. It returns whatever the form's `onSubmit` returns. If validation blocks the submit, for example because a required field is empty, your handler is not called and the validation errors appear in the rendered tree:

```typescript no-check
await sim.ui.submitForm('settings-page');                          // submit current state
await sim.ui.submitForm('settings-page', { name: 'Pat', age: 5 }); // fill + submit
```

### Quiescence — settling async UI state

`sim.ui.render()` awaits only the first reconcile, and data fetched in a `useEffect` lands later. [Your first test](../testing/README.md#your-first-test) shows a render followed by `waitForContent()`. These helpers wait out the `invoke → setState → effect` chain, so a late effect cannot overwrite an interaction:

```typescript no-check
sim.ui.waitForContent(moduleKey: string, text: string, timeout?: number | { timeoutMs?: number; timeout?: number }): Promise<ForgeDoc>
sim.ui.settle(moduleKey?: string, options?: { quietMs?: number; timeoutMs?: number }): Promise<ForgeDoc | null>
```

- `waitForContent` waits for the text to appear and for the UI to settle, meaning renders have gone quiet and no invokes are pending, then checks the text again. The returned doc is the settled tree, so you can call `fillField` or `interact` on it straight away. The timeout defaults to 5000 ms. It takes a number of milliseconds, `{ timeoutMs }` or `{ timeout }`, and any other object throws. If the module has not been rendered yet, `waitForContent` renders it once with default options, so call `render()` first when you need render options.
- `settle` waits until no render commits for `quietMs` (default 50 ms) and no invokes are in flight, then returns the latest doc. Use it after a manual `render()` or after an interaction that starts async work. If the UI never goes quiet, for example because of interval re-renders or a hung resolver, it resolves at `timeoutMs` (default 5 s) with a warning.

To wait for invocations without naming a module, use [`sim.idle()`](#simidle-and-simpendinginvokes). `sim.stop()` waits for them too, so in-flight invokes finish before MySQL shuts down.

```typescript
// Example: full integration test
await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });
const doc = await sim.ui.waitForContent('issue-panel', 'PROJ-42');
expect(sim.ui.getTextContent(doc)).toContain('PROJ-42');

const btn = sim.ui.findByTypeAndText(doc, 'Button', 'Load Comments');
sim.ui.interact(btn, 'onClick');
```

### Events

```typescript no-check
sim.ui.waitForRender(): Promise<ForgeDoc>
sim.ui.onRender(listener: (doc: ForgeDoc) => void): () => void          // Any module
sim.ui.onModuleRender(moduleKey: string, listener: (doc) => void): () => void
sim.ui.onSubmit(listener: (moduleKey: string, payload: any) => void): () => void    // view.submit() from app code
sim.ui.onClose(listener: (moduleKey: string, payload: any) => void): () => void     // view.close()
sim.ui.onRefresh(listener: (moduleKey: string, payload: any) => void): () => void   // view.refresh()
sim.ui.getBridgeCalls(): BridgeCall[]

sim.ui.reset(): void
sim.ui.resetAll(): void
```

`reset()` clears rendered docs, render options, contexts, stored macro config, field values and gadget configuration, the bridge call log, and the `onSubmit`, `onClose` and `onRefresh` listeners. It keeps `onRender` and `onModuleRender` listeners. `resetAll()` does the same and also drops every `onRender` and `onModuleRender` listener. Both leave the simulator attached, and only `sim.stop()` detaches it.

### Macro Config

For a Confluence `macro` module with config, either inline (`config: true`) or as a sub-module (`config: { resource: '...' }`):

```typescript no-check
// Inspect the MacroConfig ForgeDoc tree (inline addConfig() registrations)
sim.ui.getMacroConfigDoc(moduleKey: string): ForgeDoc | null

// Read the saved config values (what useConfig() returns)
sim.ui.getMacroConfig(moduleKey: string): Record<string, unknown> | undefined

// Seed config values before render; useConfig() resolves to these unless the render passes `extension`
sim.ui.setMacroConfig(moduleKey: string, values: Record<string, unknown>): void

// Render a flat macro's addConfig() tree and get a handle to fill and save it
sim.ui.renderInlineConfig(moduleKey: string, options?: RenderContextOptions): Promise<InlineConfigHandle>
sim.ui.validateInlineConfigTree(doc: ForgeDoc | null): InlineConfigValidation
```

The handle from `renderInlineConfig()` has `doc`, `getFields()`, `validate()`, `save(values?)` and `cancel()`. `save()` stores the declared defaults plus the values you pass, and drops a key with no matching field, with a warning. `renderInlineConfig()` throws for a module that is not a macro, for a custom-config sub-module, and for a macro that produces no `addConfig()` tree.

To give config to one render only, without storing it, pass `macroConfig` in `RenderContextOptions`:

```typescript
await sim.ui.render('pet-card', { macroConfig: { name: 'Rex', age: 5 } });
```

When `sim.ui.waitForContent()` times out on a macro module that has no saved config, its error suggests calling `sim.ui.setMacroConfig()` before `render()`. The hint appears for any macro without saved config, and it matters only if the macro calls `useConfig()`.

For Jira custom fields (`jira:customField` and `jira:customFieldType`), these read and seed the value the host holds for the field:

```typescript no-check
// What an edit entry point's view.submit(value) stored for the issue — undefined if none
sim.ui.getFieldValue(fieldKey: string, issueKey?: string): unknown

// Seed it before a render; the next render of either entry point reports it as extension.fieldValue,
// unless the render passes `extension`
sim.ui.setFieldValue(fieldKey: string, value: unknown, issueKey?: string): void
```

`fieldKey` is the manifest module key, such as `priority-score`. A `--view` or `--edit` key names the same field. Without an `issueKey` the value belongs to renders that name no issue. An explicit `context: { fieldValue }` on the render wins over the stored value. [Custom Fields](module-contexts.md#custom-fields) in the module contexts reference describes the rest of the entry-point context.

Field values, macro config and gadget configuration live in one host-state store. Each value is keyed by manifest module key and a scope that depends on the module type: the issue key for a field, `''` for a macro and the gadget id for a dashboard gadget. The typed accessors above are built on these generic ones:

```typescript no-check
// The value a frame's view.submit() stored for a module and scope, as the module-type registry shapes it
sim.ui.getHostState(moduleKey: string, scope?: string): unknown
sim.ui.setHostState(moduleKey: string, scope: string, value: unknown): void
```

[Stored values](module-contexts.md#stored-values) lists, for each module type, which frame's submit writes the store, the extension key the value comes back under, and the order a render reads it in.

For Jira dashboard gadgets (`jira:dashboardGadget`), `refreshGadget()` presses the dashboard's refresh buttons:

```typescript no-check
// The gadget's own refresh button (manifest key or a frame's key)
await sim.ui.refreshGadget('stats')

// The dashboard's refresh button
await sim.ui.refreshGadget()
```

A gadget on Jira's default behaviour is reloaded, which means its rendered view frame is rendered again with the same options as before. Its own button reloads only that frame and sends no event. A gadget with `refreshable: false` in the manifest stays mounted, and its `events.on('JIRA_DASHBOARD_GADGET_REFRESH', ...)` listener is called instead. That gadget's own button sends `{ origin: 'gadget', gadgetId }` to every rendered gadget frame. The dashboard's button reloads the gadgets on default behaviour and sends `{ origin: 'dashboard' }` to every rendered gadget frame it did not reload. The call resolves once the frames it touched have gone quiet. A key that is not a gadget throws. See [Refreshing a gadget](module-contexts.md#refreshing-a-gadget).

---

## `sim.i18n` — Translations

Every deploy builds the `__LOCALES__` bundle from the manifest's `translations:` section, as `forge deploy` does. The bundle has one `<locale>.json` per listed resource, plus `i18n-info.json` with the translated module titles and the locale config. `@forge/api` in the backend and `@forge/bridge` in the frontend both read it. An app without `translations:` has no bundle, so `i18n.getTranslations()` rejects with `Failed to get i18n info config.` and a frontend `useTranslation()` falls back to keys.

A hand-written `__LOCALES__` directory (`src/__LOCALES__` or `__LOCALES__`) is never read. When the manifest has no `translations:` section, the first deploy warns about such a directory and shows the section to add.

```yaml
translations:
  resources:
    - key: en-US
      path: locales/en-US.json
    - key: fr-FR
      path: locales/fr-FR.json
  fallback:
    default: en-US
```

A deploy fails, as `forge deploy` does, when a listed file is missing or unparseable, or when the default locale lacks a value for an `i18n:` key a module uses. A module `title: { i18n: <key> }` is reported as the default locale's value after the deploy (`result.manifest.uiModules[].title`, with the key on `titleI18nKey`).

```typescript
// Try a locale without editing files: an override replaces that one locale
// for both the backend and the frontend; the bundle's other locales stay.
sim.i18n.setTranslations('en-US', { greeting: 'Hello (test)' });
sim.i18n.setConfig({ locales: ['en-US'], fallback: { default: 'en-US' } }); // replace the served config

sim.i18n.info;                              // the whole i18n-info.json, or null with no bundle and no override
await sim.i18n.getTranslationResource('fr-FR');
await sim.i18n.getTranslations('de-DE');    // follows the fallback rules
sim.i18n.hasTranslations;                   // a bundle or an override is loaded
```

Every deploy, every `setTranslations()` call and the start of every headless render clear the translation caches in `@forge/api` and `@forge/bridge`, so app code sees the current translations.

## Types

Key types exported from `'forge-sim'`:

```typescript no-check
// Core
export { ForgeSimulator, createSimulator, getSimulator, DeployError } from 'forge-sim';
export type { SimulationConfig, LoadAuthResult, UnloadAuthResult, InvokeOptions, DeployOptions, DeployResult } from 'forge-sim';

// Storage
export { UnifiedKVS, KVSQueryBuilder, EntityAPI, EntityQueryBuilder, TransactionBuilder, WhereConditions, Sort } from 'forge-sim';
export type { EntitySchema, IndexDefinition, EntityStoreDump, StoredEntry } from 'forge-sim';

// SQL
export { SimulatedForgeSQL, SqlRestoreError } from 'forge-sim';

// Queue
export { SimulatedQueue } from 'forge-sim';
export type { QueueEvent, QueuePushResult, QueueJobStats } from 'forge-sim';

// Resolver
export { SimulatedResolver } from 'forge-sim';
export type { ResolverContext, ResolverRequest } from 'forge-sim';

// Product API
export { SimulatedProductApi, mockResponse } from 'forge-sim';
export type { ProductApiHandler, ProductApiRequest, ProductApiResponse, MockResponseTag } from 'forge-sim';

// External Auth
export { ExternalAuthStore } from 'forge-sim';

// LLM
export { LlmApiError } from 'forge-sim';
export type { MockLlmResponse } from 'forge-sim';

// UI
export { SimulatorUI, themeState } from 'forge-sim';
export type { ForgeDoc, BridgeCall, ForgeContext, ForgeThemeState, ForgeColorMode, RenderContextOptions } from 'forge-sim';

// Manifest
export { parseManifest, parseManifestContent } from 'forge-sim';
export type { ForgeManifest, ParsedManifest, ManifestModule, ManifestTrigger } from 'forge-sim';

// Trigger Events (typed payloads for fireTrigger)
export type { TriggerPayloadByEvent, KnownTriggerEvent } from 'forge-sim';

// Dev Server
export { createDevServer } from 'forge-sim';
export type { DevServer, DevServerOptions } from 'forge-sim';

// Web Triggers
export { createWebTriggerHandler, getWebTriggerUrl } from 'forge-sim';
export type { WebTriggerConfig, WebTriggerRequestInit, WebTriggerResponse } from 'forge-sim';

// I18n
export { I18nStore } from 'forge-sim';
```
