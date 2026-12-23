# Forge Platform Implementation Matrix

The status of each Forge API, hook, UI Kit component and platform feature in forge-sim. Module types have their own page, [Module support](./module-support.md).

<!-- BEGIN:STATS -->
**2,832 tests** across **152** test files
(2,666 core / 145 files
+ 166 renderer / 7 files)

**41 MCP tools** + **4 resources**
<!-- END:STATS -->

### Legend

| Symbol | Meaning |
|--------|---------|
| ✅ | Implemented |
| ⚠️ | Partially implemented or stubbed |
| ❌ | Not implemented. An API marked ❌ fails when called, or its package does not export it. A platform limit or check marked ❌ is not enforced. In [Packages forge-sim does not simulate](#packages-forge-sim-does-not-simulate), ❌ marks a package that runs as shipped and is not simulated |
| 🔇 | Accepted without error, but does nothing |

---

## Manifest: manual packaging (`app.package`)

With [Forge manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/), forge-sim loads handlers and UI resources from your prebuilt output as they are. [Module support](module-support.md#manual-packaging-bundler-manual2026) covers the behavior case by case, and [Architecture](architecture.md#manual-packaging-no-bundling-at-all) explains how it works.

| Surface | Status | Tests | Notes |
|---------|--------|-------|-------|
| `app.package` (bundler/path/extraFiles) | ✅ | `manual-packaging-manifest.test.ts` | Validated by the real `@forge/manifest` schema |
| Handler resolution from `path`, as-is execution | ✅ | `manual-packaging-deploy.test.ts` | Covers CommonJS, `__dirname` data files, nested directories and redeploys |
| CJS `require('@forge/*')` | ✅ | `manual-packaging-deploy.test.ts` | Loads the real package from the `node_modules` inside `app.package.path`, the only directory Forge uploads. A require that resolves outside it fails with `MODULE_NOT_FOUND`. |
| `.wasm` imports from unbundled handlers | ✅ | `manual-packaging-deploy.test.ts` | Node loads them itself, in `forge-sim dev`, the MCP server, the CLI daemon and your own test run. A `.wasm` import needs Node 22.19 or later, or 24.5 or later. On an older Node, start it with `--experimental-wasm-modules`. |
| Prebuilt UI Kit resources (headless + dev) | ✅ | `manual-packaging-ui.test.ts` | Default `vite build` output renders headless too |
| Multi-entry resources (`entry:` + slash refs) | ✅ | `manual-packaging-ui.test.ts` | Manual (HTML) and source (`.jsx`) flavors |

---

## @forge/api

The main backend API package, imported by resolvers, triggers and consumers.

### Fetch & Product APIs

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `requestJira(route, options)` | ✅ | `shims.test.ts`, `simulator.test.ts`, `my-issues-e2e.test.ts` | Answered by a mock route, or proxied to the connected site |
| `requestConfluence(route, options)` | ✅ | `shims.test.ts` | Same as Jira |
| `requestBitbucket(route, options)` | ✅ | — | Same as Jira |
| `asApp().requestJira()` | ✅ | `shims.test.ts` | |
| `asUser().requestJira()` | ✅ | `shims.test.ts`, `invocation-identity.test.ts` | Needs an invoking user. Functions that run as the app (triggers, scheduled and web triggers, consumers, pre-uninstall, custom field value, workflow and JQL functions) get a 401 `NEEDS_AUTHENTICATION_ERR` (`NeedsAuthenticationError`) |
| `asUser(accountId).requestJira()` | ✅ | `invocation-identity.test.ts` | Offline impersonation. Needs a scope declared with `allowImpersonation: true`. A mock route receives the account as `options.accountId` |
| `asApp().requestConfluence()` | ✅ | `shims.test.ts` | |
| `asApp().requestBitbucket()` | ✅ | — | |
| `asApp().requestGraph()` | ✅ | `stargate-one-backend.test.ts` | Answered the same way as `sim.productApi.requestGraph()`. `sim.mockGraphQL()` operation mocks answer first, then a `stargate` `POST /graphql` route mock, then the connected site's gateway |
| `asUser().requestGraph()` | ✅ | `stargate-one-backend.test.ts` | Same as `asApp()`, with the user rules of `asUser().requestJira()` |
| `asUser().requestTeamworkGraph()` | ✅ | `stargate-one-backend.test.ts` | `stargate` `POST /graphql/twg`. Operation mocks match the body's `operationName`. Same user rules as `asUser().requestJira()`. `asApp()` has no `requestTeamworkGraph` |
| `asApp().requestAtlassian()` | ✅ | `shims.test.ts` (privacy), `stargate-one-backend.test.ts` | Mock it as a `stargate` route with `sim.mockProductRoutes('stargate', { 'GET /…': … })`. Without a mock, the connected site's gateway answers. With neither, the call gets a 501 whose message says how to mock it or connect a site on each channel |
| `asUser().requestAtlassian()` | ✅ | — | Same as `asApp()`, with the user rules of `asUser().requestJira()` |
| `asApp().requestConnectedData()` / `asUser().requestConnectedData()` | ✅ | `stargate-one-backend.test.ts` | A `stargate` route under `/connected-data/` |
| `asApp().withContext(ari).requestJira()` | ✅ | `stargate-one-backend.test.ts` | Also on `asUser()`, and with `requestConfluence` and `requestBitbucket`. Routed to the product the ARI names (Jira, Confluence or Bitbucket). Other ARIs throw a not-implemented error |
| `asUser().withProvider(provider, remote)` | ✅ | `external-auth.test.ts` | Returns the `ExternalAuthFetchMethods` below |
| `.withProvider().hasCredentials(scopes?)` | ✅ | `external-auth.test.ts` | Checks token existence, expiry, and scopes |
| `.withProvider().requestCredentials(scopes?)` | ✅ | `external-auth.test.ts` | Real package. Always rejects with `NeedsAuthenticationError`. Authorize locally with `forge-sim auth` or the Tools UI instead |
| `.withProvider().fetch(url, options)` | ✅ | `external-auth.test.ts` | Needs a stored credential first: authorize with `forge-sim auth` or the Tools UI, or call `sim.externalAuth.setToken()` in a test. Without one, the real package throws before sending anything. With one, mock routes answer first, then real HTTP. The token goes where the provider's `bearerMethod` says, an `Authorization` header by default |
| `.withProvider().getAccount()` | ✅ | `external-auth.test.ts` | Returns an `ExternalAuthAccount` from the stored token |
| `.withProvider().listAccounts()` | ✅ | `external-auth.test.ts` | Lists linked accounts. The sim holds at most one per provider |
| `.withProvider().asAccount(id)` | ✅ | `external-auth.test.ts` | Returns account-scoped methods |
| `.withProvider().listCredentials()` | ❌ | — | The real package throws "not implemented" |
| `fetch(url, options)` | ✅ | — | Real package. Takes a Route or a string and calls the global `fetch`. Egress is not checked against `permissions.external.fetch` |
| `` route`...` `` | ✅ | `shims.test.ts` | Real package. Query-position values are URL-encoded. Path-position values are inserted as they are, and a value containing `..`, `/`, `\`, `?` or `#` throws ("path manipulation"). Nest a trusted path with `assumeTrustedRoute()` |
| `routeFromAbsolute()` | ✅ | `shims.test.ts` | Real package. Takes an absolute URL and keeps only its path and query |
| `assumeTrustedRoute()` | ✅ | `shims.test.ts` | Real package. Marks a path as trusted so it can be embedded in `route` |

### Storage (legacy)

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `storage` | ❌ | `shims.test.ts` | `@forge/api` 8.x does not export it. An app that bundles an older `@forge/api` gets an error telling it to migrate to `@forge/kvs` |

### Other APIs

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `authorize()` | ✅ | `authorize.test.ts` | Real package. Returns the `onJira`, `onJiraProject`, `onJiraIssue` and `onConfluenceContent` builders, which check permissions as the invoking user. Throws at once when there is no invoking user, as in triggers, consumers and other functions that run as the app. A mocked `POST /rest/api/3/permissions/check` or `POST /rest/api/content/{id}/permission/check` answers first. Without a mock, a connected site answers. With neither, every check resolves `true` and `onJira` grants everything requested |
| `invokeRemote(remoteKey, { path, method?, headers?, body? })` | ✅ | `remotes.test.ts` | Real HTTP with FIT auth while nothing is mocked for that remote. Once any route is mocked, the mocks answer and an unmatched path gets 404 |
| `invokeService(key, options)` | ❌ | `seam-fetch.test.ts` | Throws not-implemented. Container services are an Atlassian developer preview (#19) |
| `webTrigger.getUrl(key)` | ✅ | `web-trigger.test.ts`, `persistence.test.ts` | With the dev server running, returns a local URL that the dev server serves (`http://localhost:<port>/x1/<id>`). Headless, returns a Forge-shaped URL built from the app id. Nothing serves it, so fire the trigger with `sim.fireWebTrigger(key)`. `deleteUrl` and `queryUrls` run the real package against forge-sim's URL registry. `deleteUrl` accepts both v1 (`/x1/<id>`) and v2 (`/public/<id>`) URLs. URLs stay the same across `forge-sim dev` restarts. |
| `getAppContext()` | ✅ | `shims.test.ts` | Returns the app id and module key from the manifest and the cloud id from the connected account. ARIs use Atlassian's format. `invocationRemainingTimeInMillis()` counts down the running invocation's time limit, which is the per-type limit or the function's `timeoutSeconds`. Outside an invocation it returns 25000. |
| `__getRuntime()` | ✅ | `forge-runtime.test.ts` | Real package, internal. Returns the `global.__forge_runtime__` object forge-sim installs |
| `bindInvocationContext(fn)` | ✅ | — | Real package, internal. Binds `fn` to the current invocation's context |
| `privacy.reportPersonalData(accounts)` | ✅ | `shims.test.ts` | Sends `POST /app/report-accounts` to the `stargate` gateway, in batches of 90 accounts. Mock it with `sim.mockProductRoutes('stargate', { 'POST /app/report-accounts': … })` |
| `permissions.hasPermission(requirements)` | ✅ | `shims.test.ts`, `context-permissions-theme.test.ts` | Real package. Answers from the manifest's scopes and `permissions.external`, the same permissions the frontend context carries |
| `permissions.hasScope(scope)` | ✅ | `shims.test.ts`, `context-permissions-theme.test.ts` | Real package. An undeclared scope is refused |
| `permissions.canFetchFrom(type, url)` | ✅ | `shims.test.ts`, `context-permissions-theme.test.ts` | Real package. Matches against the manifest's `external.fetch` lists with `@forge/egress` |
| `permissions.canLoadResource(type, url)` | ✅ | `shims.test.ts` | Real package. Matches against the manifest's `external.<type>` lists with `@forge/egress` |
| `i18n.getTranslations(locale, options)` | ✅ | `shims.test.ts`, `i18n-manifest.test.ts` | Real package. Reads the `__LOCALES__` bundle that the deploy builds from the manifest's `translations:`, including changes made through `sim.i18n` |
| `i18n.createTranslationFunction(locale)` | ✅ | `shims.test.ts` | Real package, same bundle. Dot-path keys and fallback chains work |
| `i18n.resetTranslationsCache()` | ❌ | `shims.test.ts` | Not on the public `i18n` namespace. forge-sim resets the package's cache itself on every deploy and on `sim.i18n.setTranslations()` |
| `createRequestStargateAsApp()` | ✅ | — | Real package, internal and deprecated. Returns `__requestAtlassianAsApp`, the app's `stargate` gateway fetcher |
| `__fetchProduct()` | ✅ | `forge-sql.test.ts` | Real package, internal. The request factory behind `requestJira`, `requestConfluence` and `@forge/sql` |

### Error Classes

| Export | Status | Notes |
|--------|--------|-------|
| `FetchError` | ✅ | |
| `HttpError` | ✅ | |
| `NotAllowedError` | ✅ | |
| `ExternalEndpointNotAllowedError` | ✅ | |
| `ProductEndpointNotAllowedError` | ✅ | |
| `RequestProductNotAllowedError` | ✅ | |
| `NeedsAuthenticationError` | ✅ | |
| `InvalidWorkspaceRequestedError` | ✅ | |
| `ProxyRequestError` | ✅ | |
| `FUNCTION_ERR` | ✅ | |
| `isExpectedError()` | ✅ | |
| `isForgePlatformError()` | ✅ | |
| `isHostedCodeError()` | ✅ | |

### Re-exports from @forge/storage

| Export | Status | Notes |
|--------|--------|-------|
| `WhereConditions`, `FilterConditions`, `SortOrder`, `startsWith` | ❌ | `@forge/api` 8.x does not export them. Import `WhereConditions`, `FilterConditions` and `Sort` from `@forge/kvs` |

---

## @forge/kvs

The primary key-value storage package.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `kvs.get(key)` | ✅ | `kvs.test.ts`, `shims.test.ts` | |
| `kvs.get(key, { metadataFields })` | ✅ | `kvs-write-parity.test.ts` | |
| `kvs.set(key, value)` | ✅ | `kvs.test.ts`, `shims.test.ts` | |
| `kvs.set(key, value, { ttl, keyPolicy, returnValue })` | ✅ | `kvs-write-parity.test.ts` | |
| `kvs.delete(key)` | ✅ | `kvs.test.ts` | |
| `kvs.batchGet(items)` / `kvs.batchSet(items)` / `kvs.batchDelete(items)` | ✅ | `kvs.test.ts`, `kvs-write-parity.test.ts` | `kvs` has no `getMany`. `sim.kvs.getMany()` is a simulator helper for test code |
| `kvs.query().where().getMany()` | ✅ | `kvs.test.ts`, `shims.test.ts` | `where('key', WhereConditions.beginsWith(prefix))`. Key queries cannot be sorted. Sort an Entity Store index query instead |
| `kvs.query().where().cursor().getMany()` | ✅ | `kvs.test.ts` | Cursor-based pagination |
| `kvs.query().where().limit().getMany()` | ✅ | `kvs.test.ts` | |
| `kvs.query().where().getOne()` | ✅ | `kvs.test.ts` | |
| `kvs.transact().set().delete().execute()` | ✅ | `kvs.test.ts`, `shims.test.ts` | Atomic batch operations |
| `kvs.transact().check(key, { entityName, conditions })` | ✅ | `kvs-transactions.test.ts` | A failing check rolls back the whole transaction |
| `kvs.getSecret(key)` | ✅ | `shims.test.ts` | Separate secrets store |
| `kvs.setSecret(key, value)` | ✅ | `shims.test.ts` | |
| `kvs.deleteSecret(key)` | ✅ | `shims.test.ts` | |
| Entity Store: `kvs.entity(name).set()` | ✅ | `entity-store.test.ts`, `entity-store-e2e.test.ts` | |
| Entity Store: `kvs.entity(name).get()` | ✅ | `entity-store.test.ts` | |
| Entity Store: `kvs.entity(name).delete()` | ✅ | `entity-store.test.ts` | |
| Entity Store: `kvs.entity(name).query()` | ✅ | `entity-store.test.ts` | Indexed queries, filters, sort, pagination |
| `WhereConditions` | ✅ | `kvs.test.ts` | |
| `FilterConditions` | ✅ | `kvs.test.ts` | |
| `Filter` | ✅ | `forge-kvs-package.test.ts` | |
| `ForgeKvsError` | ✅ | | |
| `ForgeKvsAPIError` | ✅ | | |
| `MetadataField` | ✅ | | |
| `Sort` | ✅ | | |

---

## @forge/sql

Relational storage, backed by MySQL running locally.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `sql.prepare(query).bindParams(...).execute()` | ✅ | `forge-sql.test.ts`, `forge-sql-e2e.test.ts` | Parameterized queries |
| Error envelope (`SQL_EXECUTION_ERROR` + `debug`, `QUERY_TIMED_OUT`) | ✅ | `sql-error-envelope.test.ts` | `ForgeSQLAPIError`, with the native MySQL error under `context.debug`. Code that branches on `errorCodes` works. `SQL_POLICY_VIOLATION` is never raised, because the query policy is not enforced |
| `sql.prepare(query).execute()` | ✅ | `forge-sql.test.ts` | |
| `sql.executeRaw(query)` | ✅ | `forge-sql-e2e.test.ts` | |
| `sql.executeDDL(query)` | ✅ | — | |
| `migrationRunner.enqueue(name, statement).run()` | ✅ | `forge-sql-e2e.test.ts`, `deploy-e2e.test.ts` | Runs against the local MySQL. `run()` is idempotent, and `list()` reports the applied migrations |
| DDL (CREATE TABLE, ALTER, INDEX) | ✅ | `forge-sql-e2e.test.ts` | MySQL 8.4, run by mysql-memory-server |
| JOINs, aggregation, subqueries | ✅ | `deploy-e2e.test.ts` | AVG, COUNT, SUM, CASE WHEN, etc. |
| Foreign keys, constraints | ⚠️ | `persistence.test.ts`, `sql-error-envelope.test.ts` | Parsed but not enforced, as on TiDB, so a `DELETE` does not cascade |
| Connection pooling / limits | ❌ | — | No simulation of Forge's connection limits |

---

## @forge/events

Async events and queue processing.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `new Queue({ key })` | ✅ | `shims.test.ts`, `queue.test.ts` | |
| `queue.push(events)` | ✅ | `shims.test.ts`, `queue.test.ts`, `retro-board-e2e.test.ts` | Single and batch push |
| `queue.push({ body, delayInSeconds })` | ⚠️ | `forge-events-package.test.ts` | The real package rejects values outside 0–900 with `InvalidPushSettingsError`. The sim delivers the event at once and does not wait out the delay |
| `queue.push({ body, concurrency: { key, limit } })` | ✅ | `concurrency.test.ts` | Limits apply only when the simulator runs in concurrent mode: `createSimulator({ queueMode: 'concurrent' })` or `sim.queue.setMode('concurrent')`. In the default sequential mode, each push runs its events one after another and `concurrency` is ignored |
| `queue.getJob(jobId)` | ✅ | `queue.test.ts` | |
| `InvocationError` | ✅ | — | A consumer returns it, rather than throwing it, to request a retry. The sim re-delivers the event with `retryContext`, up to 4 retries. Re-delivery is immediate: the sim does not wait out `retryAfter` |
| `QueueResponse` | ✅ | — | `queueResponse.retry()` also requests a retry |
| `event.retryContext` | ✅ | — | `{ retryCount, retryReason, retryData }`, set on retry deliveries only |
| `InvocationErrorCode` | ✅ | — | The package's `FUNCTION_*` values |
| `JobProgress` | ✅ | | |
| `InvalidQueueNameError` | ✅ | `shims.test.ts` | |
| `InvalidPushSettingsError` | ✅ | `forge-events-package.test.ts` | |
| `InvocationLimitReachedError` | ✅ | | |
| `TooManyEventsError` | ✅ | | |
| `PayloadTooBigError` | ✅ | | |
| `NoEventsToPushError` | ✅ | | |
| `RateLimitError` | ✅ | | |
| `PartialSuccessError` | ✅ | | |
| `InternalServerError` | ✅ | | |
| `JobDoesNotExistError` | ✅ | | |
| `appEvents.publish(events)` | ✅ | `shims.test.ts` | Fires the app's own triggers for the event, with the payload shape the platform generates |

---

## @forge/llm

Queued mocks answer first. Without one, the call goes to the Anthropic Messages API when an Anthropic key is available. The key comes from `ANTHROPIC_API_KEY` in the process environment, or from `forge-sim auth --llm` once the channel has connected. A test connects with `sim.loadAuthFromEnv()`, and [When stored credentials are used](../local-development/credentials.md#when-stored-credentials-are-used) says when each other channel connects.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `chat(prompt)` | ✅ | `llm.test.ts` | Mock queue first, then the Anthropic API. OpenAI-shaped messages are translated to and from Anthropic's format. |
| `stream(prompt)` | ✅ | `llm.test.ts` | Returns the whole response as a single chunk of an async iterable. |
| `list()` | ✅ | `llm.test.ts` | Returns the static list of supported Claude models. |
| Tool calls (`tools[]`, `tool_choice`, `tool_calls` in response) | ✅ | `llm.test.ts` | Translated to and from Anthropic's `tool_use` and `tool_result`, so an agent loop works. |
| System messages | ✅ | `llm.test.ts` | Translated to Anthropic's top-level `system` param. |
| `ForgeLlmError` / `PromptValidationError` | ✅ | `forge-llm-package.test.ts`, `llm.test.ts` | With no mock queued and no API key, `chat()` rejects with a `ForgeLlmError` whose `code` is `NO_API_KEY` and `status` is 401. Test code that calls `sim.llm.chat()` directly gets the sim's own `LlmApiError`, with the same `code`. |
| Streaming SSE | ⚠️ | — | One chunk, as for `stream()`. Enough for tests, too coarse for work on a streaming UI. |

Test code controls the mocks through `sim.llm`:

| `sim.llm` method | Status | Notes |
|-----|--------|-------|
| `mockResponse(mock)` | ✅ | Queue one FIFO mock. |
| `mockResponses(...mocks)` | ✅ | Queue several mocks, passed as separate arguments. |
| `getHistory()` | ✅ | Returns `[{ prompt, response }]` for assertions. |
| `reset()` | ✅ | Clears the queue and the history. |
| `setApiKey(key)` / `getApiKey()` | ✅ | A non-empty `process.env.ANTHROPIC_API_KEY` takes precedence over the key set here. |

The MCP tools are `forge_llm_mock` and `forge_llm_history`. See [mcp.md](../ai/mcp.md#tools).

---

## @forge/object-store

Backend file storage. The real `@forge/object-store` runs, and forge-sim
answers its requests. Pre-signed URLs point at the dev server, or at a local
HTTP server started on first use, so app code can `fetch()` them. Default and
CDN buckets, TTL, checksums and HTTP Range requests are supported.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `objectStore.createUploadUrl(body)` | ✅ | `object-store.test.ts` | Pre-signed PUT URL. The upload is checked against the declared checksum. `checksumType` must be `SHA1`, `SHA256`, `CRC32` or `CRC32C`, in uppercase. Anything else is rejected with `INVALID_CHECKSUM_TYPE` |
| `objectStore.createDownloadUrl(key, options?)` | ✅ | `object-store.test.ts` | Pre-signed GET URL. Supports HTTP Range requests with 206 responses. A non-string key throws a `TypeError`. The URL stays valid until it expires, even across a `forge-sim dev` restart |
| `objectStore.createPublicUploadUrl(body)` | ✅ | `object-store.test.ts` | Same as `createUploadUrl` in the sim. The CDN bucket is chosen by `cdn: true` in the body, not by this method |
| `objectStore.createPublicDownloadUrl(key, options?)` | ✅ | `object-store.test.ts` | Same as `createDownloadUrl` in the sim. The CDN bucket is chosen by `cdn: true` in the options, not by this method |
| `objectStore.createCDNUrl(key, options?)` | ✅ | `object-store.test.ts` | Download URL for an object in the CDN bucket, one uploaded with `cdn: true`. `ttlSeconds` sets how long the URL stays valid. It must be above 0 and at most 29 days, and defaults to 1 hour. CDN caching is not simulated |
| `objectStore.get(key, options?)` | ✅ | `object-store.test.ts` | Returns `ObjectReference` metadata or `undefined` |
| `objectStore.delete(key, options?)` | ✅ | `object-store.test.ts` | Deleting an absent key succeeds |
| `errorCodes` | ✅ | — | `UNKNOWN_ERROR`, `APP_NOT_ENABLED`, `RATE_LIMIT_EXCEEDED` |
| `sim.objectStore.put(key, data, ttl?)` / `sim.objectStore.download(key)` | ⚠️ | `object-store.test.ts` | Simulator helpers for test setup, marked `@deprecated`. App code cannot call them, because `@forge/object-store` has no `put` or `download` |

The MCP tools are `forge_objectstore_put`, `forge_objectstore_get`, `forge_objectstore_list`, `forge_objectstore_delete` and `forge_objectstore_create_download_url`.

---

## @forge/resolver

Resolver function registration.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `new Resolver().define(key, handler)` | ✅ | `resolver-functions.test.ts`, `shims.test.ts`, `deployer.test.ts` | Real package. `define()` chains. A duplicate key or a non-function callback throws at deploy |
| `resolver.getDefinitions()` / `makeResolver()` | ✅ | `resolver-functions.test.ts`, `bundled-resolver.test.ts` | forge-sim calls the closure it returns, as the platform does. Results are JSON-sanitised |
| Multi-function resolvers | ✅ | `resolver-functions.test.ts`, `deploy-e2e.test.ts` | A module invokes its own function's closure. A key that two functions define needs `moduleKey` |

---

## @forge/react

UI Kit components and hooks. The reconciler produces ForgeDoc.

### Core

| Export | Status | Tests | Notes |
|--------|--------|-------|-------|
| `ForgeReconciler` (default export) | ✅ | `simulator-ui.test.ts`, `ui-integration.test.ts` | Real package |
| `xcss()` | ✅ | — | Style objects |

### Hooks

| Hook | Status | Tests | Notes |
|------|--------|-------|-------|
| `useProductContext()` | ✅ | — | Real package |
| `useConfig()` | ✅ | `macro-config.test.ts`, `macro-inline-config.test.ts`, `macro-config-bridge.test.ts` | Real package. Reads `extension.config` from the context. Under `forge-sim dev` that holds the config the macro last saved, from a custom config resource or from inline config. |
| `useTheme()` | ✅ | `context-permissions-theme.test.ts`, `browser-bridge-theme.test.ts`, e2e `bridge-features.spec.ts` | Real package. Reads `context.theme`, which is light in a headless render and the page's color mode under `forge-sim dev`. It updates on `FORGE_CORE_THEME_CHANGED`, which the dev page sends when that mode changes. [Theme and color mode](./module-contexts.md#theme-and-color-mode) says how the mode is chosen |
| `usePermissions()` | ✅ | `context-permissions-theme.test.ts`, e2e `bridge-features.spec.ts` | Real package. Reads `context.permissions`, which every context fills from the manifest's scopes and `permissions.external` (see `module-contexts.md`). Undeclared scopes and egress hosts come back as `missingPermissions` |
| `useIssueProperty(key, init)` | ✅ | — | Real package. forge-sim answers its `requestJira` property calls from a local property store, also while a site is connected. Tests seed and read the store through [`sim.properties`](./api.md#simproperties--entity-properties) |
| `useContentProperty(key, init)` | ⚠️ | — | Real package. Its `requestConfluence` calls go to Confluence's `/wiki/api/v2/pages/{id}/properties` routes, which the local property store does not answer. Mock those routes or connect a site. With neither, the hook's request fails. See [`sim.properties`](./api.md#simproperties--entity-properties) |
| `useSpaceProperty(key, init)` | ⚠️ | — | Real package. Its `requestConfluence` calls go to Confluence's `/wiki/api/v2/spaces/{id}/properties` routes, which the local property store does not answer. Mock those routes or connect a site. With neither, the hook's request fails. See [`sim.properties`](./api.md#simproperties--entity-properties) |
| `useTranslation()` | ✅ | `i18n-manifest.test.ts`, `bridge-features.spec.ts`, `manual-packaging.spec.ts` (e2e) | Real package. It fetches `./__LOCALES__/*.json` relative to the page. That is the bundle built from the manifest's `translations:`, served by the dev server, or by a patched `fetch` in a headless render |
| `I18nProvider` | ✅ | — | Real package. See `useTranslation()` |
| `useForm()` | ✅ | — | Real package, which wraps react-hook-form |
| `useObjectStore()` | ✅ | `object-store-bridge.test.ts` | Real package. Uses the bridge `objectStore.*` calls listed under @forge/bridge |
| `replaceUnsupportedDocumentNodes()` | ✅ | — | Real package. A pure ADF transform, so it needs nothing from the host |

### UI Kit Components (from ui-kit-components.d.ts)

| Component | Status | Tests | Notes |
|-----------|--------|-------|-------|
| `Badge` | ✅ | `ui-integration.test.ts` | |
| `BarChart` | ✅ | — | |
| `Bleed` | ✅ | — | In renderer mapping |
| `Box` | ✅ | `ui-integration.test.ts` | |
| `Breadcrumbs` | ✅ | — | In renderer mapping |
| `BreadcrumbsItem` | ✅ | — | In renderer mapping |
| `Button` | ✅ | `ui-integration.test.ts`, `simulator-ui.test.ts` | |
| `ButtonGroup` | ✅ | — | |
| `Calendar` | ✅ | — | |
| `Checkbox` | ✅ | — | |
| `CheckboxGroup` | ✅ | — | |
| `ChromelessEditor` | ✅ | — | Real `@atlaskit/editor-core` (ComposableEditor, appearance=chromeless) |
| `Code` | ✅ | — | |
| `CodeBlock` | ✅ | — | |
| `CommentEditor` | ✅ | — | Real `@atlaskit/editor-core` (ComposableEditor, appearance=comment) with Save and Cancel buttons |
| `DatePicker` | ✅ | — | |
| `DonutChart` | ✅ | — | |
| `EmptyState` | ✅ | — | |
| `ErrorMessage` | ✅ | — | In renderer mapping |
| `FileCard` | ✅ | — | In renderer mapping |
| `FilePicker` | ✅ | — | In renderer mapping |
| `Form` | ✅ | — | |
| `FormFooter` | ✅ | — | In renderer mapping |
| `FormHeader` | ✅ | — | In renderer mapping |
| `FormSection` | ✅ | — | In renderer mapping |
| `Frame` | ⚠️ | — | Renders an empty sandboxed iframe. The `resource` prop is not served, so the Frame's content does not load |
| `Heading` | ✅ | — | |
| `HelperMessage` | ✅ | — | In renderer mapping |
| `HorizontalBarChart` | ✅ | — | |
| `HorizontalStackBarChart` | ✅ | — | |
| `Icon` | ✅ | — | |
| `Image` | ✅ | — | |
| `Inline` | ✅ | — | |
| `Label` | ✅ | — | In renderer mapping |
| `LineChart` | ✅ | — | |
| `Link` | ✅ | — | |
| `LinkButton` | ✅ | — | In renderer mapping |
| `List` | ✅ | — | In renderer mapping |
| `ListItem` | ✅ | — | In renderer mapping |
| `LoadingButton` | ✅ | — | In renderer mapping |
| `Lozenge` | ✅ | — | |
| `Modal` | ✅ | — | |
| `ModalBody` | ✅ | — | |
| `ModalFooter` | ✅ | — | |
| `ModalHeader` | ✅ | — | |
| `ModalTitle` | ✅ | — | |
| `ModalTransition` | ✅ | — | |
| `Pagination` | ✅ | — | In renderer mapping |
| `PieChart` | ✅ | — | |
| `Pressable` | ✅ | — | In renderer mapping |
| `ProgressBar` | ✅ | — | |
| `ProgressTracker` | ✅ | — | In renderer mapping |
| `Radio` | ✅ | — | |
| `RadioGroup` | ✅ | — | |
| `Range` | ✅ | — | |
| `RequiredAsterisk` | ✅ | — | In renderer mapping |
| `SectionMessage` | ✅ | `ui-integration.test.ts` | |
| `SectionMessageAction` | ✅ | — | In renderer mapping |
| `Select` | ✅ | — | |
| `Spinner` | ✅ | — | |
| `Stack` | ✅ | `ui-integration.test.ts` | |
| `StackBarChart` | ✅ | — | |
| `Tab` | ✅ | — | |
| `TabList` | ✅ | — | |
| `TabPanel` | ✅ | — | |
| `Tabs` | ✅ | — | |
| `Tag` | ✅ | — | |
| `TagGroup` | ✅ | — | |
| `Text` | ✅ | `ui-integration.test.ts` | |
| `TextArea` | ✅ | — | |
| `Textfield` | ✅ | — | Lowercase f, as in `@forge/react`. An import of `TextField` is undefined, so that common mistake fails in your tests. |
| `Tile` | ✅ | — | In renderer mapping |
| `AtlassianTile` | ✅ | — | In renderer mapping |
| `AtlassianIcon` | ✅ | — | In renderer mapping |
| `TimePicker` | ✅ | — | In renderer mapping |
| `Toggle` | ✅ | — | |
| `Tooltip` | ⚠️ | — | Its portal flickers under React.StrictMode, which only `forge-sim dev --strict-mode` turns on. |
| `User` | ✅ | — | Renders an avatar and an account id badge |
| `UserGroup` | ✅ | — | Renders grouped user avatars |
| `UserPicker` | ✅ | — | |
| `ValidMessage` | ✅ | — | In renderer mapping |

### Other Components

| Component | Status | Tests | Notes |
|-----------|--------|-------|-------|
| `DynamicTable` | ✅ | — | |
| `InlineEdit` | ✅ | — | Rendered with `@atlaskit/inline-edit` |
| `Popup` | ⚠️ | — | Rendered with `@atlaskit/popup`. The app owns `isOpen`, and its own `trigger` is the anchor. The portal flickers only under `forge-sim dev --strict-mode`, as `Tooltip`'s does. |
| `Comment` | ✅ | — | A styled block with the avatar, author, time, content and action links |
| `AdfRenderer` | ✅ | — | Rendered with `@atlaskit/renderer` (`ReactRenderer`) |
| `Global` | ⚠️ | — | Imported from `@forge/react/global`. Renders a main area beside an empty sidebar placeholder. `Sidebar`, `Main` and the menu-item components are not mapped and render as unknown-component placeholders |
| `Em` | ✅ | — | Renders `<em>` |
| `Strike` | ✅ | — | Renders `<s>` |
| `Strong` | ✅ | — | Renders `<strong>` |
| `Table` / `Head` / `Row` / `Cell` | ❌ | — | Not exported by `@forge/react` 12.x. The renderer can draw these ForgeDoc types, but an app cannot create them through `@forge/react` |
| `InlineDialog` | ❌ | — | Not exported by `@forge/react` 12.x. The renderer can draw this ForgeDoc type, but an app cannot create it through `@forge/react` |
| `Flag` | ❌ | — | Not exported by `@forge/react` 12.x. The renderer can draw this ForgeDoc type, but an app cannot create it through `@forge/react` |

### Types Only (no runtime needed)

| Export | Status | Notes |
|--------|--------|-------|
| `XCSSObject` | ✅ | Type |
| `DocNode` | ✅ | Type |
| `Event` | ✅ | Type |
| All `*Props` types | ✅ | Types from @atlaskit/forge-react-types |

---

## @forge/bridge

`@forge/bridge` is the frontend API for Custom UI and UI Kit apps. The real package runs, both in a headless render and under `forge-sim dev`. forge-sim answers its bridge commands with a headless host, or with a browser host in the dev server's pages, and each status below is how those hosts answer. The package's own checks still apply, such as the required flag `id` and `getUrl` target.

The package runs only in the frontend. When a bundled backend function imports `@forge/bridge`, `@forge/react` or a product bridge, the deploy warns and names the file. Manual-packaged handlers are not checked. In a headless render forge-sim also hosts the frontend in the same process, so a bridge call from a backend function would succeed here. On Forge the first call throws "Unable to establish a connection with the Custom UI bridge".

### Core

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `invoke(functionKey, payload)` | ✅ | `custom-ui-e2e.test.ts` | Calls the module's resolver function. The key is the name passed to `resolver.define()` |
| `requestJira(path, options)` | ✅ | `custom-ui-e2e.test.ts` | Routed through the bridge to the product API |
| `requestConfluence(path, options)` | ✅ | — | |
| `requestBitbucket(path, options)` | ✅ | — | |
| `requestRemote(remoteKey, options)` | ✅ | `remotes.test.ts` | A direct fetch with FIT auth while nothing is mocked for that remote. Once any route is mocked, the mocks answer and an unmatched path gets 404 |

### View

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `view.getContext()` | ✅ | `custom-ui-e2e.test.ts`, `dev-server-theme-permissions.test.ts` | Returns accountId, cloudId, locale, timezone, `theme` (the host's), `permissions` (the manifest's grants) and extension data. `license` is present only when overridden. Issue, project and Confluence content placements are filled in through the product API |
| `view.submit(payload)` | ✅ | `browser-bridge-modal.test.ts`, `custom-field-context.test.ts`, `dev-server-custom-field.test.ts` | In a modal, the payload goes to the opener, which closes the overlay and calls the modal's `onClose`. Outside a modal under `forge-sim dev`, it goes to the dev server. The dev server stores it when the frame saves host state: a custom field or dashboard gadget edit frame, or a macro config frame. Otherwise it only logs it. Headless, it reaches `sim.ui.onSubmit()` listeners and is stored from the same frames. A custom field's value is stored for that field and issue, and the next render of either entry point reports it as `extension.fieldValue` (`sim.ui.getFieldValue()` reads it). |
| `view.close(payload)` | ✅ | `browser-bridge-modal.test.ts` | In a modal, the opener closes it and calls the modal's `onClose`. Outside a modal under `forge-sim dev`, the dev server logs it. Headless, it reaches `sim.ui.onClose()` listeners |
| `view.onClose(callback)` | 🔇 | — | Accepted, but the callback is never called. To react to a modal closing, pass `onClose` to `new Modal()` in the frame that opens it |
| `view.open()` | 🔇 | — | No-op |
| `view.refresh(payload)` | ✅ | — | Under `forge-sim dev`, reloads the page to re-render the module. Headless, notifies `sim.ui.onRefresh()` listeners without re-rendering |
| `view.createHistory()` | ✅ | `create-history.test.ts` | Under `forge-sim dev`, a Custom UI page gets a history v5 object over the browser's `pushState`, `replaceState` and `popstate`, so back and forward work. UI Kit pages and headless renders get an in-memory history, because a UI Kit page's URL carries the module key. Compatible with react-router. Available in full-page modules such as globalPage, projectPage, adminPage and spacePage |
| `view.theme.enable()` | ✅ | `bridge-features.test.ts`, `browser-bridge-theme.test.ts` | Sets `data-color-mode` on the document root to the host color mode and keeps it current as that mode changes (headless: no-op) |
| `view.changeWindowTitle(title)` | ✅ | `bridge-features.test.ts` | Sets `document.title` (headless: no-op) |
| `view.emitReadyEvent()` | ✅ | `bridge-features.test.ts` | Dispatches a `forge-sim:ready` custom event (headless: no-op) |
| `view.createAdfRendererIframeProps()` | ❌ | — | ADF rendering setup |

### Modal

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `new Modal(options)` | ✅ | `browser-bridge-modal.test.ts` | Honours resource, onClose, context, closeOnEscape, closeOnOverlayClick and title. Sizes small, medium and large set the width, and every other size renders at medium width. `icon` is ignored |
| `modal.open()` | ✅ | `browser-bridge-modal.test.ts` | Under `forge-sim dev`, draws an Atlaskit-style overlay with an iframe to `/module/<resource>/?_modal=true&context=<b64>`. Headless, it rejects with "Unable to open modal.". To test the modal's content headless, render the modal's module by its key |

### Router

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `router.navigate(location)` | ✅ | `bridge-features.test.ts` | Under `forge-sim dev`, maps the target to a product-style path on the dev server, such as `/browse/KEY`, and navigates there (headless: no-op) |
| `router.open(location)` | ✅ | `bridge-features.test.ts` | Same as `navigate`, in a new tab (headless: no-op) |
| `router.getUrl(location)` | ✅ | `bridge-features.test.ts` | Maps a navigation target (issue, content, space, dashboard and others) to an absolute URL |
| `router.reload()` | ✅ | — | Calls `window.location.reload()` (headless: no-op) |
| `NavigationTarget` | ✅ | — | The constant is exported |

### Events (cross-module communication)

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `events.emit(event, payload)` | ✅ | — | Dispatches to listeners in the same frame. Headless, listeners live in an in-memory registry. Under `forge-sim dev`, the event is also posted to the parent window. A module page relays events to and from the background-script modules ticked in the module index. A modal's events reach the frame that opened it. The view and edit frames of a combined page do not receive each other's events |
| `events.on(event, callback)` | ✅ | — | Registers a listener and returns an unsubscribe handle |
| `events.emitPublic(event, payload)` | ✅ | `bridge-features.test.ts` | Same as `emit`, on a separate `public:` channel |
| `events.onPublic(event, callback)` | ✅ | `bridge-features.test.ts` | Subscribes on the `public:` channel. Returns an unsubscribe handle |

### Realtime (pub/sub)

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `realtime.publish(channel, payload)` | ✅ | `realtime.test.ts` | Scoped channel pub/sub. MCP: `forge_realtime_publish` |
| `realtime.subscribe(channel, callback)` | ✅ | `realtime.test.ts` | Returns an unsubscribe handle |
| `realtime.publishGlobal(channel, payload)` | ✅ | `realtime.test.ts` | Cross-experience global channel |
| `realtime.subscribeGlobal(channel, callback)` | ✅ | `realtime.test.ts` | Returns an unsubscribe handle |

### Object Store (file storage)

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `objectStore.upload(params)` | ✅ | `object-store-bridge.test.ts` | Upload from Custom UI or UI Kit. The app's resolver creates pre-signed PUT URLs, and each blob is matched to its URL by checksum |
| `objectStore.download(params)` | ✅ | `object-store-bridge.test.ts` | Pre-signed GET round trip. The result has one entry for each URL the app's resolver returned. `createDownloadUrl` returns `undefined` for an absent key, so the resolver decides whether to include it |
| `objectStore.getMetadata(params)` | ✅ | `object-store-bridge.test.ts` | Per-key metadata objects |
| `objectStore.delete(params)` | ✅ | `object-store-bridge.test.ts` | Removes objects from the store |

### Other

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `showFlag(options)` | ✅ | `bridge-features.test.ts`, `manual-packaging.spec.ts` | Under `forge-sim dev`, shows a toast. Toasts stack, dismiss themselves, show actions and close by id with `closeFlag`. The real package requires an `id`. Headless, the call is recorded and nothing is drawn |
| `rovo.open(payload)` | ❌ | `bridge-protocol.test.ts` | Rejects. forge-sim does not render the Rovo sidebar |
| `panel.open(options)`, `panel.close()` | ❌ | `bridge-headless-host.test.ts` | Reject with the package's `Unable to open panel.` and `Unable to close panel.`. forge-sim does not render the product side panel, which Atlassian's package describes as not yet available |
| `rovo.isEnabled()` | ✅ | — | Returns `false`, as on a site without Rovo |
| `getCookieConsentPreferences()` | ✅ | `bridge-features.test.ts`, `bridge-protocol.test.ts` | Returns `null`, the package's answer when the host has published no preferences. forge-sim shows no consent banner |
| `i18n.getTranslations(locale, options)` | ✅ | e2e (see `useTranslation`) | Real package. Fetches the same `__LOCALES__` bundle as `useTranslation()` |
| `i18n.createTranslationFunction(locale)` | ✅ | e2e (see `useTranslation`) | Real package. Same bundle |
| `i18n.resetTranslationsCache()` | ✅ | `i18n-manifest.test.ts` | Real package. The next `t()` refetches `__LOCALES__`. forge-sim calls it itself on every deploy, `setTranslations()` and headless render |
| `permissions` (egress/remote admin) | ❌ | — | Shape `{ egress: get/set/deleteDomain/deleteGroup, remote: get/set }`. Every method throws not-implemented |
| `FeatureFlags` class | ✅ | `bridge-headless-host.test.ts`, `bridge-features.test.ts` | Real package (`initialize`, `checkFlag`, `shutdown`). The host answers an empty flag set, so every flag evaluates to its `defaultValue`: forge-sim has no flag backend |
| `checkPermissions(required, runtime?)` | ✅ | `context-permissions-theme.test.ts` | Real package. Checks both scope and external (egress URL) requirements, against `context.permissions` when no runtime permissions are passed |
| `createPermissionUtils(runtime)` | ✅ | — | Real package. `canFetchFrom` and `canLoadResource` match with `@forge/egress` |
| `makeInvoke()` | ✅ | — | A typed factory over `invoke` |
| `requestTeamworkGraph(query, vars?)` | ❌ | — | Throws not-implemented. Planned (#47) |
| `fetchUserRecommendations(input)` | ❌ | — | Throws not-implemented |
| `frontendCustomMetrics.counter(name)` | 🔇 | — | Real package. `incr` and `incrBy` validate their input, and the metrics are not collected |
| `invokeRemote({ path, method, headers?, body? })` | ✅ | `remotes.test.ts`, `bridge-invoke-routing.test.ts` | Calls the calling module's `resolver.endpoint`, so it takes no remote key. Real HTTP with the endpoint's route prefix and FIT auth while nothing is mocked for the endpoint's remote. Once any route is mocked, the mocks answer and an unmatched path gets 404 |
| `invokeService(input)` | ❌ | `bridge-protocol.test.ts` | Takes a single `InvokeEndpointInput`. Throws not-implemented. Container services are an Atlassian developer preview (#19) |

---

## @forge/jira-bridge

Bridge APIs for the Jira host UI. There is no Jira page around the app, so each call gets an answer that changes nothing. This is the same in a headless render and under `forge-sim dev`. App code runs the real package, and the answers have the shapes it expects, so the app keeps running.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `new ViewIssueModal(opts).open()` | 🔇 | `product-bridges-package.test.ts` | Logs and resolves. The modal closes itself, so an awaited `onClose` does not hang. The real package throws in the constructor without `context.issueKey` |
| `new CreateIssueModal(opts).open()` | 🔇 | `product-bridges-package.test.ts` | Logs and resolves. `onClose` receives `{ payload: [] }`, since no issue was created |
| `refreshIssueView()` | 🔇 | `bridge-protocol.test.ts` | Logs and resolves. The package index does not re-export it in 0.40.x, so it is reachable only by deep import |
| `workflowRules.onConfigure(fn)` | 🔇 | `product-bridges-package.test.ts` | Registers the callback. Only the host would call it, so it never fires |
| `uiModificationsApi.onInit(cb, registerCb)` | 🔇 | `product-bridges-package.test.ts` | Runs the app callbacks against an empty form as soon as the host answers, which is what the real package does. Changes they submit are dropped |
| `uiModificationsApi.onChange(cb, registerCb)` | 🔇 | `product-bridges-package.test.ts` | Subscribes. Only the host would fire the callback, so it never fires |
| `uiModificationsApi.onError(cb)` | 🔇 | — | Real package. Returns without registering the callback, because forge-sim has no form errors to report. The callback is never called |
| `customFieldApi.getFieldData(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the callback. Only the host pushes field data, so it never fires |
| `REQUEST_TYPE_CF_TYPE` | ✅ | — | Real package's constant: `"com.atlassian.servicedesk:vp-origin"` |

---

## @forge/confluence-bridge

Bridge APIs for the Confluence editor, macros and bylines. Each call gets the smallest answer the real package accepts. Both content getters throw on a falsy answer, so the empty document is `{ data: '' }`.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `getEditorContent()` | 🔇 | `product-bridges-package.test.ts` | Returns `{ data: '' }`. There is no Confluence editor in the sim |
| `getMacroContent()` | 🔇 | `product-bridges-package.test.ts` | Returns `{ data: '' }` |
| `updateMacro(content)` | 🔇 | `product-bridges-package.test.ts` | Returns `true` (no-op) |
| `setMacroViewportHeight(height)` | 🔇 | `product-bridges-package.test.ts` | Returns `true` (no-op). The real package rejects a height of zero or less |
| `updateBylineProperties(payload)` | 🔇 | `product-bridges-package.test.ts` | Sent as an `emit` of the `FORGE_CONTENT_PROPERTY_UPDATED` event |

---

## @forge/dashboards-bridge

Bridge APIs for Jira dashboard widgets and filters. Each call gets an answer that changes nothing. Only a dashboard would call the callbacks these methods register, so they never fire. `widgetEdit.onSave`, `widgetEdit.onProductSave` and `widgetEdit.onSaveError` first call `view.getContext()`, so they also exercise the normal context path. The other calls go straight to their bridge command.

| API | Status | Tests | Notes |
|-----|--------|-------|-------|
| `widgetEdit.onSave(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the save callback |
| `widgetEdit.onProductSave(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the product-save callback |
| `widgetEdit.onSaveError(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the error callback |
| `widgetEdit.updateConfig(config)` | 🔇 | `product-bridges-package.test.ts` | On Forge, pushes the config to the host. Here it only logs the call |
| `widget.setPreviewConfig(config)` | 🔇 | `product-bridges-package.test.ts` | On Forge, pushes the preview config to the host. Here it only logs the call |
| `filter.onSave(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the filter-save callback |
| `filter.onProductSave(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the product-save callback |
| `filter.updateOverrides(filterId, override)` | 🔇 | `product-bridges-package.test.ts` | Returns the override as sent, because the method is declared to return a `FilterOverride` and there is no dashboard to apply it to |
| `filter.onDropdownClose(cb)` | 🔇 | `product-bridges-package.test.ts` | Registers the dropdown-close callback |
| `filter.closeDropdown()` | 🔇 | `product-bridges-package.test.ts` | Logs the call and does nothing else |

---

## Packages forge-sim does not simulate

When backend function code imports one of these packages directly, the deploy bundles it from the app's own `node_modules`, runs it as shipped, and warns that it is not simulated. A missing package is a deploy error that names `npm install`. A type-only import is erased at build time and draws no warning.

| Package | Status | Notes |
|---------|--------|-------|
| `@forge/auth` | ❌ | `authorizeJiraWithFetch`, `authorizeConfluenceWithFetch`. |
| `@forge/i18n` | ✅ | Runs as shipped inside `@forge/api` and `@forge/bridge`, and forge-sim uses it to build the `__LOCALES__` bundle from the manifest's `translations:`. A direct import from function code still draws the deploy warning. |
| `@forge/egress` | ❌ | Egress matching rules. Apps rarely import it directly. |
| `@forge/manifest` | ❌ | Manifest types. A type-only import works. |
| `@forge/storage` | ❌ | `@forge/api` 8.x does not re-export it. A direct import bundles the real package, which has no `storage` export. If an app sends its requests through `@forge/api`, calls to the legacy entity-storage endpoint are refused with an error that points to `@forge/kvs`. |

---

## Manifest Modules

Module types are covered in [Module support](./module-support.md), and the context each one receives in [Module contexts](./module-contexts.md).

---

## Platform Features

Features beyond individual APIs.

| Feature | Status | Tests | Notes |
|---------|--------|-------|-------|
| Manifest-driven deploy | ✅ | `deployer.test.ts`, `deploy-e2e.test.ts` | Reads manifest.yml and wires up everything it declares |
| App bundling (esbuild, like `forge deploy`) | ✅ | `deploy-bundle.test.ts`, `forge-react-package.test.ts` | Each deploy bundles the backend with every dependency inlined. Each headless frontend render is bundled too. Bundles are cached by content |
| Module loader hooks | ✅ | `loader-hooks.test.ts` | Used only for code forge-sim does not bundle, such as manual-packaged apps. They warn about an `@forge/*` import the sim does not simulate, transpile a stray .tsx file and keep a `require` from inside the package from resolving outside it |
| Function contracts (calling conventions) | ✅ | `function-contracts.test.ts`, `invocation-identity.test.ts` | Resolvers are called with `{ payload, context }`. Every other kind is called with `(payload, context)`: triggers, consumers, scheduled and web triggers, actions (with `principal`), and workflow, JQL, custom field value and pre-uninstall functions. Consumers get their function's `timeoutSeconds` and report their module and function in `getAppContext()` |
| Product API mock + real proxy | ✅ | `product-api-proxy.test.ts` | Mocked routes answer ahead of the connected site. [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) says what answers each call |
| Atlassian account authentication | ✅ | `credentials.test.ts` | An Atlassian API token, sent with Basic auth. Atlassian OAuth (3LO) is not supported. Third-party OAuth goes through `withProvider` in `@forge/api`. See [Connect your site](../local-development/atlassian-apis.md#connect-your-site-api-token) |
| Persistent state (KVS) | ✅ | `persistence.test.ts` | `forge-sim dev` only. Saved every 30 seconds and on exit, and restored at start |
| Persistent state (SQL) | ✅ | `persistence.test.ts`, `persistence-okr.test.ts` | `forge-sim dev` only. Tables and views are dumped and replayed statement by statement. A failing statement fails the boot |
| Persistent state (Entities) | ✅ | `persistence.test.ts` | `forge-sim dev` only, saved with KVS |
| Concurrent queue processing | ✅ | `concurrency.test.ts` | Concurrency keys and parallel execution, in concurrent queue mode |
| Multi-module UI isolation | ✅ | `dual-panel.test.ts` | Separate ForgeDoc trees per module |
| UI Kit → Atlaskit rendering | ✅ | — | The renderer maps UI Kit components to Atlaskit (see [renderer.md](./renderer.md)) |
| Custom UI serving | ✅ | `custom-ui-e2e.test.ts` | Vite serves the resource directory |
| Dev server (HMR + WebSocket) | ✅ | — | `forge-sim dev` |
| Dev server proxy mode | ✅ | `proxy-server.test.ts` | `forge-sim dev --proxy <url>`: a reverse proxy that injects the bridge and passes WebSockets through |
| CLI daemon | ✅ | — | Holds one simulator between CLI commands. [Daemon lifecycle](./cli.md#daemon-lifecycle) says when it starts and exits |
| MCP server (stdio) | ✅ | `mcp-server.test.ts` | The stats block at the top of this page counts its tools and resources. See [MCP server](../ai/mcp.md) |
| Egress filtering | ❌ | — | No enforcement of `permissions.external` |
| Content Security Policy | ❌ | — | No CSP enforcement |
| App installation lifecycle | ⚠️ | `app-lifecycle-trigger-event-templates.test.ts`, `invocation-identity.test.ts` | Nothing is installed or upgraded, so lifecycle events never fire on their own. Fire a trigger on `avi:forge:installed:app` or `avi:forge:upgraded:app` by hand with `sim.fireTrigger()`, which has typed sample payloads for both. Run a `preUninstall` function with `sim.invoke()` |
| Scoped permissions enforcement | ❌ | — | Product API calls are not checked against `permissions.scopes`. At runtime, the one scope rule enforced is that `asUser(accountId)` impersonation needs a scope declared with `allowImpersonation: true`. At deploy, the manifest validator rejects unknown scope names and some modules that lack a scope they require |
| Rate limiting simulation | ❌ | — | No simulation of Forge rate limits |
| Invocation time limits | ✅ | — | Per-function-type timeout warnings matching Forge's limits (25s resolver, 55s trigger, etc.) |
| Trigger event templates | ✅ | — | 143 templates with typed payloads (`TriggerPayloadByEvent`): 76 Confluence, 56 Jira, 9 Jira Software and 2 app lifecycle |
| Memory limits | ❌ | — | The function memory limit, default or set with `runtime.memoryMB`, is not enforced |
| Forge Remotes | ✅ | `remotes.test.ts` | Manifest parsing, endpoint resolution, mock routing, real HTTP with FIT JWT auth, JWKS endpoint. See [remotes.md](../local-development/remotes.md) |
| Forge Environments | ⚠️ | — | The frontend context's `environmentType` is `DEVELOPMENT` unless a render overrides it. A resolver's `req.context` has an `environmentType` only when the invoke passes one. Backend `getAppContext()` always reports `DEVELOPMENT` |

---

## Summary

Each count is the number of rows with that status in the section, sub-tables
included. ✅ counts as implemented, ⚠️ and 🔇 as partial or stub, and ❌ as not
implemented. The manual packaging section and the packages forge-sim does not
simulate are not counted. Module types are counted on
[Module support](./module-support.md#summary-by-level).

| Category | Implemented | Partial/Stub | Not Implemented | Total |
|----------|-------------|-------------|-----------------|-------|
| @forge/api | 54 | 0 | 5 | 59 |
| @forge/kvs | 26 | 0 | 0 | 26 |
| @forge/sql | 8 | 1 | 1 | 10 |
| @forge/events | 20 | 1 | 0 | 21 |
| @forge/llm | 11 | 1 | 0 | 12 |
| @forge/object-store | 8 | 1 | 0 | 9 |
| @forge/resolver | 3 | 0 | 0 | 3 |
| @forge/react | 102 | 6 | 3 | 111 |
| @forge/bridge | 43 | 3 | 6 | 52 |
| @forge/jira-bridge | 1 | 8 | 0 | 9 |
| @forge/confluence-bridge | 0 | 5 | 0 | 5 |
| @forge/dashboards-bridge | 0 | 10 | 0 | 10 |
| Platform features | 20 | 2 | 5 | 27 |
| **Total** | **296** | **38** | **20** | **354** |

Coverage: 84% implemented, 11% partial or stubbed, 6% not implemented.
