# Testing Forge Apps with forge-sim

With forge-sim, a test deploys your Forge app into a simulated Forge runtime, calls its resolvers and triggers, renders its UI Kit modules and checks what it stored, with no cloud deploy and no Atlassian site.

For the complete `sim.*` surface this guide draws on, see the [programmatic API reference](../reference/api.md).

## Table of Contents

- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Install](#install)
  - [Your First Test](#your-first-test)
- [Test Runner Configuration](#test-runner-configuration)
  - [Vitest](#vitest)
  - [Jest](#jest)
  - [Plain Node](#plain-node)
- [Core Concepts](#core-concepts)
  - [createSimulator()](#createsimulator)
  - [getSimulator()](#getsimulator)
  - [sim.deploy()](#simdeploy)
  - [sim.invoke()](#siminvoke)
- [Testing Patterns](#testing-patterns)
  - [Resolver Tests](#resolver-tests)
  - [SQL Tests](#sql-tests)
  - [KVS Tests](#kvs-tests)
  - [Custom Entity Tests](#custom-entity-tests)
  - [Trigger Tests](#trigger-tests)
  - [Web Trigger Tests](#web-trigger-tests)
  - [Queue / Consumer Tests](#queue--consumer-tests)
  - [Product API Mocking](#product-api-mocking)
  - [UI Kit Rendering](#ui-kit-rendering)
  - [Mocking @forge/llm](#mocking-forgellm)
  - [Manual Packaging (prebuilt apps)](#manual-packaging-prebuilt-apps)
  - [View Events: submit, close, refresh](#view-events-submit-close-refresh)
- [Tips](#tips)
- [Debugging Tests](#debugging-tests)
- [Common Gotchas](#common-gotchas)
  - [Follow render() with waitForContent() when you load data in useEffect()](#follow-render-with-waitforcontent-when-you-load-data-in-useeffect)
  - [Scheduled triggers fire during deploy()](#scheduled-triggers-fire-during-deploy)
  - [The first @forge/sql call boots MySQL](#the-first-forgesql-call-boots-mysql)
  - [sim.reset() wipes mocks too](#simreset-wipes-mocks-too)
  - [Comparing ForgeDoc trees with functions](#comparing-forgedoc-trees-with-functions)
- [Upgrading from 0.x](#upgrading-from-0x)

---

## Getting Started

### Prerequisites

- Node 22.18 or later.
- Your app's own dependencies, installed with `npm install` in the app directory. That includes every `@forge/*` package the app imports, `@forge/resolver` among them. Each deploy bundles the app from its own `node_modules`, as `forge deploy` does. A package the backend imports but has not installed fails the deploy with `Could not resolve "<package>": the app must declare and install it (npm install)`. A UI Kit frontend is bundled when it is first rendered, not at deploy, so a missing package or a syntax error in a frontend file fails `sim.ui.render()` and leaves the deploy clean. Render each UI module in at least one test.
- forge-sim as a dev dependency of the app. The next step installs it.

### Install

In your app directory, add forge-sim and Vitest, which the examples in this guide use:

```bash
npm install --save-dev forge-sim vitest
```

### Your First Test

Save this as `test/quickstart.test.ts` in your app. It assumes a resolver named `createItem` that returns `{ success: true }`. Use one of yours.

```ts run=fixtures/docs-sample-app/test/quickstart.test.ts#first-test
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createSimulator, type ForgeSimulator } from 'forge-sim';
import { resolve } from 'node:path';

describe('My Forge App', () => {
  let sim: ForgeSimulator;

  beforeAll(async () => {
    sim = createSimulator();
    await sim.deploy(resolve(import.meta.dirname, '..'));
  });

  afterAll(async () => {
    await sim.stop();
  });

  it('creates a thing', async () => {
    const result = await sim.invoke('createItem', { title: 'Hello' });
    expect(result.success).toBe(true);
  });
});
```

The file sits one directory below the app root, so `resolve(import.meta.dirname, '..')` is the app root. `sim.deploy()` also takes a relative path, such as `'./my-app'` in later examples, and resolves it against the directory you start the test runner in.

Run it with `npx vitest run`.

Next, add a test to the same `describe` block that mocks a Jira call and renders a UI Kit module. It assumes an issue panel with the key `issue-panel`. The panel calls a resolver from a `useEffect`, the resolver fetches the issue from Jira, and the panel shows the issue's summary.

```ts
it('shows the issue summary', async () => {
  sim.mockProductRoutes('jira', {
    'GET /rest/api/3/issue/PROJ-1': {
      key: 'PROJ-1',
      fields: { summary: 'Fix the login page' },
    },
  });

  await sim.ui.render('issue-panel', { issueKey: 'PROJ-1' });
  const doc = await sim.ui.waitForContent('issue-panel', 'Fix the login page');
  expect(sim.ui.getTextContent(doc)).toContain('Fix the login page');
});
```

`issueKey` gives the panel an issue context. forge-sim fetches that issue through the same Jira mock, so the one route answers both the context lookup and the resolver.

`sim.ui.render()` resolves with the first render. A component that loads its data in a `useEffect` is still showing its loading state at that point. Follow every such render with `sim.ui.waitForContent(moduleKey, text)` and assert on the doc it returns. It waits up to 5 seconds until the rendered text includes `text` and the UI has stopped re-rendering, with no resolver calls in flight. If there is no text to wait for, use `await sim.ui.settle(moduleKey)`.

---

## Test Runner Configuration

Tests that drive the app through `sim.*`, including `sim.ui.render()`, need no setup file. forge-sim bundles your app and loads it after the simulator exists.

You need `forge-sim/setup` only when a test file itself imports `@forge/bridge`, `@forge/react` or a product bridge package such as `@forge/jira-bridge`, directly or through frontend source it imports. These packages look for the Forge bridge as soon as they load. Without the setup file, the test file fails as it loads, and `@forge/bridge` and `@forge/react` report "Unable to establish a connection with the Custom UI bridge". Add `forge-sim/setup` to the runner's setup files, as the sections below show, and forge-sim installs its headless bridge before any test file runs.

The setup file does not cover `@forge/llm`. A test file that imports `@forge/llm` itself must create the simulator first and then load the package with `await import('@forge/llm')`.

### Vitest

Vitest runs forge-sim tests with no configuration. Raise its timeouts if your app uses Forge SQL or is slow to deploy. Vitest's defaults are 5 seconds per test and 10 seconds per hook, and [MySQL can take longer than that to start](#sql-tests).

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

If a test file imports `@forge/bridge`, `@forge/react` or a product bridge package, add `setupFiles: ['forge-sim/setup']` to the `test` block.

### Jest

forge-sim is published as ES modules, so Jest has to run in ESM mode. Start it with Node's `--experimental-vm-modules` flag, as Jest's [ECMAScript Modules guide](https://jestjs.io/docs/ecmascript-modules) describes. In `package.json`:

```json
{
  "type": "module",
  "scripts": {
    "test": "node --experimental-vm-modules node_modules/jest/bin/jest.js"
  }
}
```

```js
// jest.config.js
export default {
  setupFiles: ['forge-sim/setup'], // only if a test file loads @forge/bridge, @forge/react or a product bridge package
  testTimeout: 60_000,
};
```

Keep the `testTimeout` line. It covers hooks as well as tests, and Jest's default of 5 seconds is shorter than a MySQL start.

Use Jest's default `node` test environment. In a project whose default is `jsdom`, put `/** @jest-environment node */` at the top of each forge-sim test file.

The examples in this guide are written for Vitest. Under Jest they need these changes:

- Import `describe`, `it`, `expect`, `beforeAll` and `afterAll` from `@jest/globals`.
- On Jest 29, replace `import.meta.dirname` with `dirname(fileURLToPath(import.meta.url))`.
- Call `await sim.stop()` in `afterAll`. With Forge SQL started, Jest does not exit without it.
- A test file that imports `@forge/bridge`, `@forge/react` or a product bridge package needs the `setupFiles` line. Importing `forge-sim` or `forge-sim/setup` first in the test file is not enough under Jest, which runs a file's CommonJS dependencies before its ES module imports.

TypeScript tests need a transform and `extensionsToTreatAsEsm`. With ts-jest:

```js
// jest.config.js
export default {
  extensionsToTreatAsEsm: ['.ts', '.tsx'],
  transform: { '^.+\\.tsx?$': ['ts-jest', { useESM: true }] },
  setupFiles: ['forge-sim/setup'],
  testTimeout: 60_000,
};
```

The same applies to babel-jest with `@babel/preset-typescript`, and to `@swc/jest`. Keep `extensionsToTreatAsEsm` and put that transform's own entry under `transform`.

A CommonJS project, one without `"type": "module"`, can keep its CommonJS tests. Start Jest with the same flag and load forge-sim inside `beforeAll` with `const { createSimulator } = await import('forge-sim')`. `require('forge-sim')` fails, and Jest reports it as "Cannot find module 'forge-sim'". A transform that rewrites `import()` to `require()` fails the same way. With `@swc/jest`, set `module: { type: 'commonjs', ignoreDynamic: true }`. With ts-jest, set `module: 'node16'`, `moduleResolution: 'node16'` and `isolatedModules: true` in its `tsconfig` option.

### Plain Node

A test script run with plain Node, without a test runner, needs no configuration. If the script imports `@forge/bridge`, `@forge/react` or a product bridge package, import `forge-sim/setup` or `forge-sim` before them.

```bash
node my-test-script.js
```

forge-sim is published as ES modules only. In a CommonJS script, `require('forge-sim')` fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`, so load it with `await import('forge-sim')`.

---

## Core Concepts

### createSimulator()

Creates a fresh simulator instance. Call it once per test suite, or once per test if you need isolation. Stop each simulator with `await sim.stop()` before you create the next.

```ts
import { createSimulator } from 'forge-sim';

// Defaults: empty storage, no mocks
const sim = createSimulator();

// With pre-seeded storage
const sim = createSimulator({
  initialStorage: {
    'config:theme': { mode: 'dark' },
  },
});

// With mock context (accountId, cloudId, etc.)
const sim = createSimulator({
  context: {
    accountId: 'user-123',
    cloudId: 'cloud-abc',
  },
});
```

### getSimulator()

Returns the active simulator instance from anywhere, which is useful in shared test helpers:

```ts
import { getSimulator } from 'forge-sim';

// In a test helper
function seedTestData() {
  const sim = getSimulator();
  return sim.kvs.set('testKey', { value: 42 });
}
```

### sim.deploy()

Reads your `manifest.yml`, loads your handlers, runs each scheduled trigger once and returns a summary. A migration that runs from a scheduled trigger has therefore run before your first test.

Each handler file is bundled on its own, as `forge deploy` does. Functions exported from the same file share that file's module-level state, and functions in different files share none.

```ts
const result = await sim.deploy('./my-forge-app');

result.loadedFunctions;  // ['myResolver', 'migrationFn', 'onIssueFn']
result.loadedResources;  // ['main', 'admin-page']
result.errors;           // [{ functionKey, error }], filled only with { throwOnError: false }
```

If the deploy finds errors, such as a handler that fails to load, a manifest Forge would reject or a scheduled trigger that throws, `deploy()` throws a `DeployError`. Its message lists the errors, and its `.result` holds the summary. Pass `{ throwOnError: false }` to get the summary back with `errors` filled in instead.

A deploy writes its build output to `.forge-sim/` in your app directory. Add `.forge-sim/` to your `.gitignore`. [The `.forge-sim/` directory](../local-development/README.md#the-forge-sim-directory) lists what goes there.

If your app uses Forge SQL, start MySQL before you deploy, as [SQL Tests](#sql-tests) shows.

A few `manifest.yml` fields behave differently locally:

- `app.id` does not need to be registered, but it must have the form of an app ARI, such as `ari:cloud:ecosystem::app/my-app`. Any id after `ari:cloud:ecosystem::app/` works, and a value without that prefix fails the deploy.
- `app.runtime.name` sets the Node version your app runs on in Forge. In a test, the app runs on the Node that runs your tests, and the deploy prints a `Runtime mismatch` warning when the major versions differ.
- `permissions` are not enforced on requests. A missing scope does not fail a product API call, and a missing `permissions.external` entry does not block `fetch()`. Keep them accurate for real Forge. Two things do read them. Impersonating another user with `asUser(accountId)` needs a scope declared with `allowImpersonation: true`, and `context.permissions` reports the scopes and external lists you declared.

### sim.invoke()

Calls a function by key. A resolver is called the way the Forge UI bridge calls it:

```ts
const result = await sim.invoke('getItems', { page: 1 });
// result is whatever your resolver returns
```

For a resolver, the first argument is the name passed to `resolver.define()`, such as `'getItems'` in `resolver.define('getItems', ...)`. For any other function it is the manifest function key.

Until the test renders a module, a direct invoke has no module context. The resolver's `req.context.extension` is unset, so a resolver that reads the issue or page it runs on finds nothing there. After a `sim.ui.render()`, a direct invoke gets the extension of the module rendered last, and keeps it until `sim.ui.reset()` or `sim.reset()`. To give the resolver the same values whatever ran before it, pass them as `extension` in the third argument:

```ts
const summary = await sim.invoke('getIssueSummary', {}, {
  extension: { issue: { key: 'PROJ-1' } },
});
```

The third argument also takes `moduleKey`, for a key that more than one resolver function defines, and `context`, which overrides fields such as `accountId` for one call. [Resolvers & Invocation](../reference/api.md#resolvers--invocation) in the programmatic API reference describes all three.

---

## Testing Patterns

### Resolver Tests

Test your resolver handlers through `sim.invoke()`:

```ts run=docs-examples/api-examples.test.ts#resolver-create-retrieve
it('creates and retrieves an item', async () => {
  const created = await sim.invoke('createItem', {
    title: 'Test Item',
    priority: 'high',
  });
  expect(created.success).toBe(true);
  expect(created.id).toBeDefined();

  const fetched = await sim.invoke('getItem', { id: created.id });
  expect(fetched.title).toBe('Test Item');
});

it('returns error for missing item', async () => {
  const result = await sim.invoke('getItem', { id: 'nonexistent' });
  expect(result.error).toBe('Not found');
});
```

### SQL Tests

If your app uses `@forge/sql`, forge-sim runs an embedded MySQL server for it. The server starts on the app's first query, including a query from a migration trigger that runs during deploy. Starting it takes several seconds, sometimes longer than Vitest's 10-second default hook timeout.

The first time MySQL starts on a machine, forge-sim also downloads a MySQL 8.4 binary of a few hundred MB, unless MySQL 8.4 is already installed. It caches the binary in the OS temp directory under `mysqlmsn/binaries`, and later runs use the cache. On CI runners that start from a clean machine, cache that directory to avoid downloading it on every run.

The startup wait lands inside whichever trigger, resolver or render queries first. It can push a `waitForContent()` past its 5-second limit, or make forge-sim log a time-limit error for that function. Start MySQL in `beforeAll`, before you deploy, to keep the wait out of your tests, and raise the runner's timeouts as [Test Runner Configuration](#test-runner-configuration) shows:

```ts
let sim: ForgeSimulator;

beforeAll(async () => {
  sim = createSimulator();
  await sim.sql.start();           // Starts embedded MySQL
  await sim.deploy('./my-app');    // Runs migrations if a scheduled trigger runs them
});

afterAll(async () => {
  await sim.stop();                // Stops MySQL + cleans up
});

it('queries data correctly', async () => {
  await sim.invoke('createRecord', { name: 'Alice', score: 95 });
  await sim.invoke('createRecord', { name: 'Bob', score: 87 });

  const result = await sim.invoke('getTopScorers', { limit: 10 });
  expect(result.records).toHaveLength(2);
  expect(result.records[0].name).toBe('Alice');
});

// You can also query SQL directly for assertions
it('schema has the right tables', async () => {
  const tables = await sim.sql.query('SHOW TABLES');
  const names = tables.map(r => Object.values(r)[0]);
  expect(names).toContain('users');
  expect(names).toContain('scores');
});
```

Call `sim.sql.start()` only if your app uses `@forge/sql`. Otherwise it starts MySQL for nothing, and your tests take longer to start.

The `migrationRunner` from `@forge/sql` is one instance per handler file, because [each handler file is bundled on its own](#simdeploy). Enqueue your migrations in the same file as the function that runs them.

### KVS Tests

Read and write KVS directly to set up data and to assert on it:

```ts
it('stores user preferences', async () => {
  await sim.invoke('savePreferences', {
    theme: 'dark',
    language: 'en',
  });

  // Assert directly against KVS
  const stored = await sim.kvs.get('prefs:user-123');
  expect(stored.theme).toBe('dark');
});

it('uses pre-seeded config', async () => {
  // Seed before invoking
  await sim.kvs.set('config:feature-flags', {
    newDashboard: true,
    betaSearch: false,
  });

  const result = await sim.invoke('getFeatureFlags');
  expect(result.newDashboard).toBe(true);
});
```

### Custom Entity Tests

Seed and read [Custom Entities](https://developer.atlassian.com/platform/forge/runtime-reference/custom-entities/) with `sim.kvs.entity(name)`. A deploy registers the entities your manifest declares under `app.storage.entities`, and the test's calls are checked against that schema the same way your app's are. This test assumes a `task` entity with a `by-project` index that has `projectId` as its partition and `priority` as its range, and a resolver `listTasks` that queries that index. The index returns the tasks in `priority` order:

```ts
it('lists the tasks in a project', async () => {
  const tasks = sim.kvs.entity('task');
  await tasks.set('task-1', { title: 'Write tests', projectId: 'P1', priority: 1 });
  await tasks.set('task-2', { title: 'Ship it', projectId: 'P1', priority: 2 });

  const result = await sim.invoke('listTasks', { projectId: 'P1' });
  expect(result.map((t: { title: string }) => t.title)).toEqual(['Write tests', 'Ship it']);
});
```

To check what your app wrote, read it back with `tasks.get(key)` or `tasks.query()`. The [entity store reference](../reference/api.md#entity-store) lists the calls and the schema errors they throw.

### Trigger Tests

Fire trigger events and assert on side effects:

```ts
it('handles issue created event', async () => {
  const results = await sim.fireTrigger('avi:jira:created:issue', {
    issue: {
      key: 'TEST-1',
      fields: { summary: 'Bug report', issuetype: { name: 'Bug' } },
    },
  });

  // fireTrigger returns an array, one result per matching handler
  expect(results).toHaveLength(1);

  // Check side effects (e.g., trigger stored something)
  const log = await sim.kvs.get('audit:TEST-1');
  expect(log).toBeDefined();
});
```

A handler that throws, or a trigger with no registered handler, does not make `fireTrigger` reject. Its entry in the array becomes `{ error: '<message>' }`, so `toHaveLength(1)` passes even when the handler failed. To check that it succeeded, assert `expect(results[0]?.error).toBeUndefined()`.

### Web Trigger Tests

`sim.fireWebTrigger(key, request?)` sends a request to a web trigger in-process and resolves with the response: `statusCode`, multi-value `headers` and a string `body`. Pass the `webtrigger` module's key, such as `github-webhook`, not its function key. An object `body` is sent as a JSON string. This test assumes a handler that parses the JSON body it received and returns it as `echo`:

```ts
it('echoes the webhook payload', async () => {
  const res = await sim.fireWebTrigger('github-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: { action: 'opened' },
  });

  expect(res.statusCode).toBe(200);
  expect(JSON.parse(res.body).echo).toEqual({ action: 'opened' });
});
```

A handler that throws, or returns a malformed response, becomes a 500 response, and the promise still resolves. `sim.invoke()` on a web trigger's function throws and points you to `fireWebTrigger()`.

### Queue / Consumer Tests

Push to queues directly and verify consumer processing:

```ts
it('consumer processes queue jobs', async () => {
  // Push directly to a queue defined in your manifest
  await sim.queue.push('emailQueue', {
    body: { to: 'user@example.com', subject: 'Hello' },
  });

  // push() resolves after the consumer has finished
  // Assert on whatever the consumer does (KVS write, SQL insert, etc.)
  const sent = await sim.kvs.get('email:sent:latest');
  expect(sent.to).toBe('user@example.com');
});
```

#### Hunting race conditions: concurrent mode + KVS latency

By default, `push()` processes events one at a time and resolves after every consumer has finished, so a test gives the same result on every run. Real Forge processes queue events concurrently. A consumer that reads a value, changes it and writes it back can lose updates there, and the sequential default will not show it.

Concurrent mode reproduces the problem. Pass `queueMode: 'concurrent'` to `createSimulator()`, or switch at runtime with `sim.queue.setMode('concurrent')`. The events in a push are then processed in parallel, and your app's KVS calls in concurrent consumers interleave. An event's `concurrency` key still limits how many events with that key run at once, across all queues, as the Forge spec describes.

You can also call `sim.kvs.setLatency(true)`. It delays batch operations (`batchGet`, `batchSet`, `batchDelete`) and transactions by one macrotask, including the ones your app makes through `@forge/kvs`. It also delays the test's own `sim.kvs.get()`, `set()` and `delete()` calls. It does not delay your app's single-key `get`, `set`, `delete` or `query` calls, or its entity and secret calls. Pass a number instead of `true` for a random delay between 0 and that many milliseconds, or `false` to turn it off.

```ts
it('counter consumer survives concurrent delivery', async () => {
  sim.queue.setMode('concurrent');

  await sim.queue.push('counterQueue', [
    { body: { amount: 1 } },
    { body: { amount: 1 } },
    { body: { amount: 1 } },
  ]);

  // A consumer doing get() -> add -> set() loses updates here.
  const total = await sim.kvs.get('counter');
  expect(total).toBe(3);
});
```

In concurrent mode, `push()` still resolves only after every event in the job has settled, so the test can assert as soon as it returns.

Keep the sequential default for functional tests, and add one focused concurrent test for each consumer that changes shared state.

### Product API Mocking

Mock Jira, Confluence, or Bitbucket API responses:

```ts
beforeAll(() => {
  sim.mockProductRoutes('jira', {
    'GET /rest/api/3/myself': {
      accountId: 'user-123',
      displayName: 'Test User',
    },
    'POST /rest/api/3/search/jql': {
      total: 5,
      issues: [
        { key: 'TEST-1', fields: { summary: 'Issue 1' } },
      ],
    },
  });
});

it('fetches current user from Jira', async () => {
  const result = await sim.invoke('getCurrentUser');
  expect(result.displayName).toBe('Test User');
});
```

A call that no mock answers gets an error response, and your app sees `res.ok === false`. A test reaches a real site only after `sim.loadAuthFromEnv()`, and from then on an unmocked call goes to the site. [Mocks and the connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) gives the status of an unmocked call and the order in which mocks and the site answer.

Update mocks mid-test to simulate changing conditions:

```ts
it('handles empty search results', async () => {
  sim.mockProductRoutes('jira', {
    'POST /rest/api/3/search/jql': { total: 0, issues: [] },
  });

  const result = await sim.invoke('searchIssues', { jql: 'project = EMPTY' });
  expect(result.issues).toHaveLength(0);
});
```

Calls to `mockProductRoutes()` merge. Routes accumulate across calls as if they had all been passed in one call, and registering the same `"METHOD /path"` key again replaces that route's response. The mid-test update above changes only the search route and leaves `GET /rest/api/3/myself` in place. A key without a method means `GET`. Paths match by prefix, and the longest matching prefix wins, whatever order the routes were registered in. `sim.reset()` clears all mocks along with the deployed app, so redeploy after it, as [the reset gotcha](#simreset-wipes-mocks-too) explains.

#### Error responses with `mockResponse()`

A bare object as a route value always means "200 OK with this body". To test failure handling, such as rate limits, 404s or permission errors, wrap the route value with `mockResponse(status, body?, headers?)`:

```ts
import { mockResponse } from 'forge-sim';

sim.mockProductRoutes('jira', {
  // Plain body: 200 OK
  'GET /rest/api/3/myself': { accountId: 'user-123' },

  // Explicit status / headers / empty body
  'PUT /rest/api/3/issue/FAIL-1': mockResponse(500, { error: 'boom' }),
  'POST /rest/api/3/search/jql': mockResponse(429, { msg: 'slow down' }, { 'Retry-After': '60' }),
  'DELETE /rest/api/3/version/10001': mockResponse(204),
});
```

The MCP server's `forge_mock_routes` takes the same responses as JSON objects, as [Mock arguments](../ai/mcp.md#mock-arguments) shows.

`requestJira()` does not throw on a non-2xx response. Your app code sees `res.ok === false` and `res.status === 429`, so the test runs your resolver's own error handling:

```ts
it('surfaces the rate limit to the caller', async () => {
  const result = await sim.invoke('searchIssues', { jql: 'x' });
  expect(result).toEqual({ error: 'Jira rate limited us, try again later' });
});
```

A route value can also be a function. It receives the request path and options and decides the response for each request, so it can return a `mockResponse(...)` for one issue and a plain body for another. Route keys match as literal path prefixes. A placeholder such as `:key` is not supported.

```ts
sim.mockProductRoutes('jira', {
  'PUT /rest/api/3/issue/': (path: string) =>
    path.endsWith('FAIL-1') ? mockResponse(500, { error: 'oops' }) : { ok: true },
});
```

#### Forge Remotes

Mock a [Forge Remote](../local-development/remotes.md) with `mockProductRoutes()`, using the remote's key from the manifest in place of the product name. The mock answers `invokeRemote()` from your backend, and `invokeRemote()` and `requestRemote()` from `@forge/bridge`. This test assumes a remote with the key `billing` and a resolver `getBillingStatus` that returns the JSON from `invokeRemote('billing', { path: '/status' })`:

```ts
it('reads the billing status from the remote', async () => {
  sim.mockProductRoutes('billing', {
    'GET /status': { plan: 'premium' },
  });

  const result = await sim.invoke('getBillingStatus');
  expect(result.plan).toBe('premium');
});
```

While nothing is mocked for a remote, a test's calls to it go to the remote's `baseUrl`. [What forge-sim sends](../local-development/remotes.md#what-forge-sim-sends) describes how calls to mocked and unmocked remotes are answered.

#### GraphQL

`sim.mockGraphQL()` answers your app's `requestGraph()` and `requestTeamworkGraph()` calls by operation name, such as `GetUser` in `query GetUser { ... }`. This test assumes a resolver `getUserName` that sends that query with `api.asApp().requestGraph()` and returns `data.me.user.name`:

```ts
it('shows the current user name', async () => {
  sim.mockGraphQL({
    GetUser: { data: { me: { user: { name: 'Ada' } } } },
  });

  const name = await sim.invoke('getUserName');
  expect(name).toBe('Ada');
});
```

A `'*'` key answers any operation that has no mock of its own, including anonymous ones. A value can also be a function, which receives the query text and the variables and returns the response body. With no site connected, an unmocked operation gets a 501 response whose message names the mock to add.

### UI Kit Rendering

forge-sim includes a headless UI Kit renderer. Your app's JSX runs through the `@forge/react` reconciler and produces a **ForgeDoc**, a tree of the rendered UI. You can query it, simulate interactions on it and assert on it without a browser. The module's resource can point at JSX or TSX source, and forge-sim bundles it when you render. `sim.ui.render()` renders UI Kit modules only. A Custom UI module makes it throw, and you test that module with `forge-sim dev` instead.

A headless render runs your UI code in Node. Node-only globals such as `process` and `Buffer` resolve there but fail in a Forge iframe, and forge-sim does not warn about them. Run the module in a browser with `forge-sim dev` to catch them. [Node-only globals](../local-development/manual-packaging.md#node-only-globals) has the details.

#### Render and inspect

`render()` takes a module key from your manifest. `issueKey` fetches that issue, from a mock or a connected site, and builds the module's context from it, such as `extension.issue` and `extension.project`. `projectKey`, `contentId` and `spaceKey` do the same for a project, Confluence content and a space. Use the `context` option only to override raw context fields such as `accountId` or `locale`. [Module contexts](../reference/module-contexts.md) lists what each module type receives.

```ts
it('renders the issue panel', async () => {
  await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });

  // Wait for async data to load (useEffect, then invoke, then a re-render)
  const doc = await sim.ui.waitForContent('issue-panel', 'PROJ-42');

  // Extract all text from the rendered tree
  const text = sim.ui.getTextContent(doc);
  expect(text).toContain('PROJ-42');
  expect(text).toContain('Fix the bug');
});
```

#### Query the ForgeDoc tree

The ForgeDoc is a tree of `{ type, props, children }` nodes. Query it with these helpers:

```ts
it('renders a button and a badge', async () => {
  await sim.ui.render('my-panel');
  const doc = sim.ui.getForgeDoc('my-panel')!;

  // Find all components by type
  const buttons = sim.ui.findByType(doc, 'Button');
  expect(buttons).toHaveLength(2);

  // Find a specific button by its text content
  const saveBtn = sim.ui.findByTypeAndText(doc, 'Button', 'Save');
  expect(saveBtn.props.appearance).toBe('primary');

  // Find by type; works for any UI Kit component
  const badges = sim.ui.findByType(doc, 'Badge');
  expect(badges[0].props.appearance).toBe('added');
});
```

#### Simulate interactions

Click buttons, change form values, and assert on the re-rendered UI:

```ts
it('toggles theme on button click', async () => {
  await sim.ui.render('settings-page');
  const doc = await sim.ui.waitForContent('settings-page', 'Theme: light');

  // Find the toggle button and click it
  const toggleBtn = sim.ui.findByTypeAndText(doc, 'Button', 'Toggle');
  sim.ui.interact(toggleBtn, 'onClick');

  // Wait for re-render after state change
  const updated = await sim.ui.waitForContent('settings-page', 'Theme: dark');
  expect(sim.ui.getTextContent(updated)).toContain('Theme: dark');
});

// Or use the shorthand: find + interact in one call, then wait for the re-render
it('shorthand: interactWith', async () => {
  await sim.ui.render('settings-page');
  await sim.ui.waitForContent('settings-page', 'Theme: light');

  await sim.ui.interactWith('Button', {
    matchText: 'Toggle',
    event: 'onClick',
  });

  const updated = await sim.ui.waitForContent('settings-page', 'Theme: dark');
  expect(sim.ui.getTextContent(updated)).toContain('Theme: dark');
});
```

#### Multiple modules, isolated trees

Each module gets its own ForgeDoc tree. Render multiple modules and assert independently:

```ts
it('renders two panels without cross-contamination', async () => {
  await sim.ui.render('issue-panel', { issueKey: 'TEST-1' });
  await sim.ui.render('admin-panel');

  await sim.ui.waitForContent('issue-panel', 'TEST-1');
  await sim.ui.waitForContent('admin-panel', 'Admin');

  const issueDoc = sim.ui.getForgeDoc('issue-panel')!;
  const adminDoc = sim.ui.getForgeDoc('admin-panel')!;

  // Content is isolated
  expect(sim.ui.getTextContent(issueDoc)).not.toContain('Admin');
  expect(sim.ui.getTextContent(adminDoc)).not.toContain('TEST-1');

  // But they share KVS
  await sim.kvs.set('shared-key', 'hello');
  const val = await sim.kvs.get('shared-key');
  expect(val).toBe('hello');
});
```

#### Debug with prettyPrint

When a test fails and you need to see the UI tree:

```ts
it('debug example', async () => {
  await sim.ui.render('my-panel');
  const doc = await sim.ui.waitForContent('my-panel', 'Ready');

  // Prints a readable tree to console
  console.log(sim.ui.prettyPrint(doc));
  // <Root>
  //   <Stack space="space.200">
  //     <Text>
  //       <String text="Ready" />
  //     </Text>
  //     <Button appearance="primary">
  //       <String text="Save" />
  //     </Button>
  //   </Stack>
  // </Root>
});
```

#### sim.ui API summary

| Method | Description |
|--------|-------------|
| `render(moduleKey, options?)` | Render a UI Kit module. Options: `{ issueKey?, projectKey?, contentId?, spaceKey?, context?, extension?, macroConfig? }`. See [module contexts](../reference/module-contexts.md). |
| `getForgeDoc(moduleKey?)` | Get the current ForgeDoc tree. Omit the key for the most recent render. |
| `waitForRender()` | Wait for the next render from any module. |
| `waitForContent(moduleKey, text, timeout?)` | Wait until the rendered text includes the given string and the UI has settled, with no re-renders and no invokes in flight. You can interact with the returned doc straight away. `timeout` is in milliseconds and defaults to 5000. |
| `settle(moduleKey?, options?)` | Wait until the UI stops re-rendering and no resolver invokes are in flight, then return the latest doc. Use it after a manual `render()`, before `fillField` or `interact`. |
| `fillField(moduleKey, name, value)` | Fire the onChange a user would: an input event for Textfield and TextArea, a `{ label, value }` option object for Select, or an array of them for `isMulti`. |
| `submitForm(moduleKey, values?)` | Fill fields by name if you pass `values`, then fire the `<Form>` onSubmit with a synthetic event. Form validation runs, and a blocked submit leaves its errors visible in the tree. Returns the onSubmit result. |
| `findByType(doc, type)` | Find all nodes of a component type (e.g., `'Button'`, `'Text'`). |
| `findByTypeAndText(doc, type, text?)` | Find a node by type and optional text content. |
| `getTextContent(doc)` | Extract all text from a ForgeDoc subtree. |
| `interact(node, event, ...args)` | Simulate an event (e.g., `'onClick'`) on a ForgeDoc node. |
| `interactWith(type, options?)` | Find a node by type in the most recently rendered doc of any module, fire the event, and return `{ result, updatedDoc }` once the handler's own promise resolves. Options: `matchText`, `nthMatch`, `event` (default `'onClick'`), `args`. It does not wait for the re-renders or resolver invokes the handler starts, so follow it with `waitForContent()` or `settle()`. With several modules rendered, use `findByTypeAndText` and `interact` on that module's doc. |
| `prettyPrint(doc)` | Pretty-print the tree for debugging. |
| `refresh(moduleKey)` | Re-render a module with its last context. |
| `getRenderedModules()` | List all module keys that have been rendered. |
| `reset()` | Clear every rendered module and its context, the stored host state (custom-field values, macro configs, gadget configurations) and the onSubmit, onClose and onRefresh listeners. |
| `resetAll()` | Everything `reset()` does, and also remove `onRender` and `onModuleRender` listeners. |
| `onSubmit(listener)` | Listen for `view.submit()` calls. Callback: `(moduleKey, payload) => void`. |
| `onClose(listener)` | Listen for `view.close()` calls. Callback: `(moduleKey, payload) => void`. |
| `onRefresh(listener)` | Listen for `view.refresh()` calls. Callback: `(moduleKey, payload) => void`. |

### Mocking @forge/llm

If your app calls `@forge/llm` to talk to Claude, mock the responses with `sim.llm.mockResponse()` so tests stay offline and spend no tokens.

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createSimulator, type ForgeSimulator } from 'forge-sim';

let sim: ForgeSimulator;

beforeEach(async () => {
  sim = createSimulator();
  await sim.deploy('./my-app');
});

afterEach(async () => {
  await sim.stop();
});

it('summarizes an issue', async () => {
  // Queue an LLM response. The next chat() or stream() call consumes it.
  sim.llm.mockResponse({ content: 'A 2-sentence summary of the issue.' });

  const result = await sim.invoke('summarizeIssue', { issueKey: 'PROJ-1' });
  expect(result.summary).toBe('A 2-sentence summary of the issue.');
});
```

#### Queueing multiple responses

For multi-turn agent flows or repeated calls, queue several mocks at once:

```ts
sim.llm.mockResponses(
  { content: 'First response' },
  { content: 'Second response' },
  { content: 'Third response' },
);
```

Responses are consumed in the order they were queued, by `chat()` and `stream()` calls alike. `mockResponses(a, b, c)` is equivalent to three separate `mockResponse()` calls. A `stream()` call receives its mocked response as a single chunk.

#### Asserting on what your code asked the LLM

`sim.llm.getHistory()` returns a `{ prompt, response }` entry for each call that got a response, mocked or real. Use it to assert on prompt content, tool calls, model choice, or that no call happened at all. A call that failed, for example with no mock and no key, is not recorded, so an empty history proves no call happened only if your app does not swallow LLM errors:

```ts
it('does not call the LLM when the cache is warm', async () => {
  // ... seed the cache ...
  await sim.invoke('summarizeIssue', { issueKey: 'PROJ-1' });

  expect(sim.llm.getHistory()).toHaveLength(0);
});

it('feeds the issue title into the prompt', async () => {
  sim.llm.mockResponse({ content: 'ok' });
  await sim.invoke('summarizeIssue', { issueKey: 'PROJ-1' });

  const calls = sim.llm.getHistory();
  expect(calls).toHaveLength(1);
  expect(JSON.stringify(calls[0].prompt.messages)).toContain('Fix login bug');
});
```

#### Tool calls

If your app uses Claude's tool-use API, mock the tool call directly:

```ts
sim.llm.mockResponse({
  content: 'I need to look that up.',
  tool_calls: [
    {
      id: 'call_1',
      type: 'function',
      index: 0,
      function: { name: 'searchIssues', arguments: { query: 'auth bugs' } },
    },
  ],
  finish_reason: 'tool_use',
});
```

#### Resetting between tests

`sim.reset()` clears queued mocks and history along with the rest of the simulator's state. To clear only the LLM mocks and history:

```ts
sim.llm.reset();  // clears mocks + history, leaves the rest of the sim alone
```

#### Real API fallthrough

If no mock is queued and an Anthropic key is available, the simulator sends the call to the real Anthropic API. An `ANTHROPIC_API_KEY` in the environment always counts. A key stored with `forge-sim auth --llm` counts only after `sim.loadAuthFromEnv()`, as [Test library](../local-development/credentials.md#test-library) in the credentials guide describes. In CI, unset the variable or queue a mock before every `chat()` call. With no mock and no key, the app's `chat()` call rejects with `@forge/llm`'s `ForgeLlmAPIError`, with `code: 'NO_API_KEY'` and `status: 401`.

### Manual Packaging (prebuilt apps)

Apps that use [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) are tested the same way as source apps. Functions are packaged with `app.package.bundler: manual@2026`, and each prebuilt UI Kit resource with `bundler: manual@2026` on the resource. [Manual packaging](../local-development/manual-packaging.md) covers how forge-sim loads these apps.

Run your build before the tests. If the build output is missing, the deploy fails. A missing handler file gives an error that tells you to run your build, and a missing or empty frontend output directory gives Forge's own manifest error, as `forge deploy` would. forge-sim cannot tell whether the output is out of date, so a stale build deploys and runs as it is.

```ts
// Run `tsc` / `vite build` before the test run (e.g. in package.json pretest).
const sim = createSimulator();
await sim.deploy('./my-manual-app');          // handlers load from app.package.path
await sim.invoke('getText', { from: 'test' }); // compiled CJS, __dirname data files and .wasm all work
const doc = await sim.ui.waitForContent('home-page', 'Hello');  // the prebuilt UI Kit bundle renders headless
```

Notes:

- Prebuilt frontends can have `@forge/react` and `@forge/bridge` inlined. Backend `require('@forge/*')` calls load the packages from your packaged output, so `app.package.path` must contain its dependencies, `@forge/*` included, in its own `node_modules` or inlined by your bundler. A require that resolves outside that directory fails with `Cannot find module`, as it would on Forge.
- A `.wasm` import needs Node 22.19 or later, or 24.5 or later. On an older Node, run the tests with `NODE_OPTIONS=--experimental-wasm-modules`.
- Default Vite builds render headless. forge-sim handles the modulepreload polyfill and similar DOM access while the bundle loads. If your bundle reads a browser global that Node lacks while it loads, the error names that global and suggests deferring DOM access or testing with `forge-sim dev`. Other load-time errors come through unchanged.
- A dynamic import that a Parcel build resolves through an HTML importmap fails to resolve in a headless render. [Parcel importmap-based dynamic imports](../local-development/manual-packaging.md#parcel-importmap-based-dynamic-imports) gives the workarounds.
- A prebuilt bundle gets a one-time warning when its `@forge/react` uses a different reconcile protocol version from the one forge-sim is verified against. That version is not the npm major. `@forge/react` 12.x, for example, uses protocol 11.
- Deploy again after a rebuild. A redeploy loads the handler files and the CommonJS modules they require afresh, and the next render reads the prebuilt frontend again, including the bundle file names in its entry HTML. A rebuild with no redeploy is only partly picked up: the handlers keep running the code they loaded, and a render keeps the bundle file names it read before, so it fails with `Cannot find module` when the rebuild renamed them. `forge-sim dev` picks up rebuilds live.

### View Events: submit, close, refresh

In Forge, the host product, such as Jira or Confluence, handles `view.submit()`, `view.close()` and `view.refresh()` from `@forge/bridge`. In a headless render, forge-sim emits them as events you can listen for in tests.

Listen for them when you test custom fields, workflow modules and other modules where an edit view submits a value and another view shows it.

#### Custom field subviews

forge-sim gives each entry point of a custom field its own module key. A `jira:customFieldType` with the key `priority-score` renders as `priority-score--view` and `priority-score--edit`.

The suffix exists only so a test can address each entry point. Either sub-module renders with `context.moduleKey === 'priority-score'` and an `extension.entryPoint` of `view` or `edit`. It also gets the `fieldId`, `fieldType` (ARI), `renderContext`, `experience` and `fieldValue` that Jira hands the entry point, as [Custom Fields](../reference/module-contexts.md#custom-fields) in the module contexts reference describes. Each sub-module renders independently with its own ForgeDoc:

```ts
it('renders view and edit sub-modules', async () => {
  await sim.ui.render('priority-score--view', { issueKey: 'PROJ-1' });
  const viewDoc = sim.ui.getForgeDoc('priority-score--view')!;
  expect(sim.ui.getTextContent(viewDoc)).toContain('42');

  await sim.ui.render('priority-score--edit', { issueKey: 'PROJ-1' });
  const editDoc = sim.ui.getForgeDoc('priority-score--edit')!;
  expect(sim.ui.getTextContent(editDoc)).toContain('Edit');

  // Both coexist: isolated ForgeDoc trees, shared KVS/SQL
  expect(sim.ui.getRenderedModules()).toEqual(
    expect.arrayContaining(['priority-score--view', 'priority-score--edit'])
  );
});
```

#### Capturing view.submit()

When your edit view calls `view.submit(payload)`, capture the payload with `onSubmit`:

```ts
it('edit view submits the new value', async () => {
  let submitted: any;
  sim.ui.onSubmit((moduleKey, payload) => {
    submitted = payload;
  });

  await sim.ui.render('priority-score--edit');
  const doc = (await sim.ui.settle('priority-score--edit'))!;

  // Fill in the form and save
  const saveBtn = sim.ui.findByTypeAndText(doc, 'Button', 'Save');
  await sim.ui.interact(saveBtn, 'onClick');

  expect(submitted).toBe(99);
});
```

#### Showing a submitted value in the view

Moving from the edit view back to the view is the host product's job, so your test does it by rendering the view. forge-sim does store the submitted value, as the host does. An edit entry point's `view.submit(value)` stores `value` exactly as passed, for the issue the edit entry point rendered on. The next render of either entry point for that issue reports it as `extension.fieldValue`:

```ts
it('submit from edit updates the view', async () => {
  // 1. Render edit on an issue and save
  await sim.ui.render('priority-score--edit', { issueKey: 'PROJ-1' });
  const editDoc = (await sim.ui.settle('priority-score--edit'))!;
  await sim.ui.interact(
    sim.ui.findByTypeAndText(editDoc, 'Button', 'Save'),
    'onClick',
  );

  // 2. The submit stored the value, as Jira would
  expect(sim.ui.getFieldValue('priority-score', 'PROJ-1')).toBe(99);

  // 3. The view entry point for that issue renders it
  await sim.ui.render('priority-score--view', { issueKey: 'PROJ-1' });
  const viewDoc = await sim.ui.waitForContent('priority-score--view', '99');
  expect(sim.ui.getTextContent(viewDoc)).toContain('99');
});
```

To start from a known value, seed it with `sim.ui.setFieldValue('priority-score', 10, 'PROJ-1')` before the render, or pass it for one render with `context: { fieldValue: 10 }`. A value passed in `context` wins over the stored one.

#### Close and refresh events

`view.close()` and `view.refresh()` work the same way:

```ts
sim.ui.onClose((moduleKey, payload) => {
  console.log(`${moduleKey} closed with`, payload);
});

sim.ui.onRefresh((moduleKey, payload) => {
  console.log(`${moduleKey} refreshed with`, payload);
});
```

Each listener returns an unbind function:

```ts
const unbind = sim.ui.onSubmit((moduleKey, payload) => {
  // ...
});
// ... later
unbind(); // stop listening
```

---

## Tips

Use one simulator per `describe` block. Create it in `beforeAll` and stop it in `afterAll`, before you create another. Only one simulator is active in a process at a time. Once a second one exists, app code deployed into the first talks to the second, and forge-sim prints a warning.

You can read KVS, SQL and queue state directly. Assert on it as well as on what the resolver returns:

```ts
// Check the resolver response...
const result = await sim.invoke('deleteItem', { id: '123' });
expect(result.success).toBe(true);

// ...and the state it left behind
const item = await sim.kvs.get('item:123');
expect(item).toBeUndefined();
```

`sim.stop()` shuts down MySQL and restores the environment variables a deploy set. A test that skips it leaves those variables in place for the next simulator.

In CI, cache the MySQL binary as [SQL Tests](#sql-tests) describes, and unset `ANTHROPIC_API_KEY` or queue an LLM mock before every `chat()` call, as [Real API fallthrough](#real-api-fallthrough) explains. A test run can reach the network without `sim.loadAuthFromEnv()`, for example through a `fetch()` to an external URL, an unmocked Forge Remote, or a `withProvider()` call with a token the test seeded. [What leaves your machine](../ai/README.md#what-leaves-your-machine) lists every case.

---

## Debugging Tests

Breakpoints work in your test files and in your app source. forge-sim bundles your app with source maps, so you can step from a test straight into the resolver it invokes.

The simplest way is VS Code's JavaScript Debug Terminal, which needs no launch configuration. Open one with "Debug: JavaScript Debug Terminal" from the Command Palette, set breakpoints, and run the tests in it:

```bash
npx vitest run                                  # whole suite
npx vitest run board.test.ts -t 'adds a card'   # one test
```

The debugger auto-attaches to vitest's worker processes, so this works with the default parallel pool.

For an F5 launch configuration, run vitest through Node directly and disable file parallelism so execution stays in one steppable process:

```json
{
  "name": "Debug vitest",
  "type": "node",
  "request": "launch",
  "program": "${workspaceFolder}/node_modules/vitest/vitest.mjs",
  "args": ["run", "--no-file-parallelism"],
  "cwd": "${workspaceFolder}",
  "console": "integratedTerminal",
  "skipFiles": ["<node_internals>/**"]
}
```

The [Vitest VS Code extension](https://marketplace.visualstudio.com/items?itemName=vitest.explorer) also works. It adds run and debug buttons beside each test in the editor gutter.

Timeouts keep counting while you sit at a breakpoint. If the test has run past `testTimeout` by the time you resume, it fails. For debug sessions, raise the timeout in `vitest.config.ts` or pass `--testTimeout=0`. A breakpoint inside `beforeAll` or `beforeEach` runs against `hookTimeout`, which `--hookTimeout=0` turns off. `sim.ui.waitForContent()` and `sim.ui.settle()` have their own 5-second limits. Pass a larger number of milliseconds as the third argument to `waitForContent()`, or `{ timeoutMs }` to `settle()`.

To debug the dev server, see [Debugging](../local-development/README.md#debugging) in the local development guide.

---

## Common Gotchas

### Follow `render()` with `waitForContent()` when you load data in useEffect()

`sim.ui.render()` resolves before a `useEffect` has loaded the component's data. Wait for the content you expect, as [Your First Test](#your-first-test) shows.

### Scheduled triggers fire during `deploy()`

Every scheduled trigger fires once during `sim.deploy()`, as it would within minutes of a Forge deploy. That is what runs migration triggers before your tests touch the database. It has two consequences:

1. If a scheduled handler calls `requestJira()`, set up mocks before deploy:

```ts
sim = createSimulator();
sim.mockProductRoutes('jira', { /* … */ });   // ← before deploy
await sim.sql.start();
await sim.deploy('./my-app');                  // safe now
```

2. If a scheduled job has side effects you don't want on every deploy, such as a daily digest or an outbound webhook, opt out and fire it explicitly:

```ts
await sim.deploy('./my-app', { fireScheduledTriggers: false });
// …later, when the test wants it:
await sim.fireScheduledTrigger('daily-digest');
```

### The first `@forge/sql` call boots MySQL

MySQL starts on the app's first `@forge/sql` call, and the wait lands inside whichever trigger, resolver or render queries first. [SQL Tests](#sql-tests) shows how to start it up front.

### `sim.reset()` wipes mocks too

`sim.reset()` clears the deployed app and its data, and with them every product API and LLM mock. Redeploy after a reset. [`sim.reset()`](../reference/api.md#simreset) in the programmatic API reference lists what a reset clears and what survives it.

If your tests share a simulator across `it()` blocks through `beforeAll` and `afterAll`, calling `reset()` between tests wipes the mock product routes you set up in `beforeAll`. Either set up the mocks and deploy again in `beforeEach`, or use targeted resets such as `sim.llm.reset()`, `sim.kvs.clear()` and `sim.queue.clear()`, which leave the rest alone.

The targeted `clear()` methods clear data and keep what the deploy registered, so they are safe in `beforeEach`. `sim.queue.clear()` keeps consumers registered, and `sim.kvs.clear()` keeps entity schemas.

### Comparing ForgeDoc trees with functions

In a test, function props in the ForgeDoc are the live handler functions, each tagged with a `__id__`. An inline handler is a new function, with a new `__id__`, on every render, so don't snapshot a tree expecting handlers such as `onClick` to stay the same across renders. See [Function props](../reference/renderer.md#function-props-__id__) in the renderer reference.

Gotchas that come from the browser, such as Atlaskit theming and `React.StrictMode`, are under [Common gotchas](../local-development/README.md#common-gotchas) in the local development guide. Gotchas specific to the MCP server, such as stale code after a rebuild, are under [Common gotchas](../ai/mcp.md#common-gotchas) in the MCP server guide.

---

## Upgrading from 0.x

> [!WARNING]
> **Test configuration changed in 1.0.** If you are upgrading from 0.x, change your test runner config before running your tests:
>
> 1. Delete every `@forge/*` entry from the alias map (`resolve.alias` in Vitest, `moduleNameMapper` in Jest). A test file or helper that imports a package with a leftover entry fails with a module-not-found error. Under Vitest it reads `Cannot find package '@forge/<name>'`.
> 2. If a test file loads `@forge/bridge` or `@forge/react`, add `forge-sim/setup` to the runner's setup files, as shown in [Test Runner Configuration](#test-runner-configuration).
>
> The `put()` and `download()` helpers on the object store are also gone from app code. Seed test data with `sim.objectStore.seedObject({ key, data, contentType? })`.
