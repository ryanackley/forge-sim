# Testing Forge Apps with forge-sim

forge-sim lets you write fast, deterministic tests for your Forge app (resolvers, triggers, queues, KVS, SQL, and product APIs) without a cloud deploy or an Atlassian site.

For the complete `sim.*` surface this guide draws on, see the [programmatic API reference](../reference/api.md).

## Table of Contents

- [Bundler Configuration](#bundler-configuration)
  - [Vitest](#vitest)
  - [Webpack / Jest](#webpack--jest)
  - [Plain Node (no bundler)](#plain-node-no-bundler)
  - [Why is this needed?](#why-is-this-needed)
- [Getting Started](#getting-started)
  - [Install](#install)
  - [Your First Test](#your-first-test)
  - [Anatomy of a Manifest](#anatomy-of-a-manifest)
- [Core Concepts](#core-concepts)
  - [createSimulator()](#createsimulator)
  - [getSimulator()](#getsimulator)
  - [sim.deploy()](#simdeploy)
  - [sim.invoke()](#siminvoke)
- [Testing Patterns](#testing-patterns)
  - [Resolver Tests](#resolver-tests)
  - [SQL Tests](#sql-tests)
  - [KVS Tests](#kvs-tests)
  - [Trigger Tests](#trigger-tests)
  - [Queue / Consumer Tests](#queue--consumer-tests)
  - [Product API Mocking](#product-api-mocking)
  - [Mocking @forge/llm](#mocking-forgellm)
  - [UIKit 2 Rendering](#uikit-2-rendering)
  - [Manual Packaging (prebuilt apps)](#manual-packaging-prebuilt-apps)
  - [View Events: submit, close, refresh](#view-events-submit-close-refresh)
- [Tips](#tips)
- [Debugging Tests](#debugging-tests)
- [Common Gotchas](#common-gotchas)

---

## Bundler Configuration

**Read this first because your tests won't work without it.**

Forge apps import packages like `@forge/api`, `@forge/resolver`, `@forge/kvs`, etc. In production, the Forge runtime injects a few globals those packages talk to. forge-sim installs the same globals, so the real packages run unmodified; your test runner needs no alias for any of them, only the setup file that installs the frontend seam early.

### Vitest

```ts
// vitest.config.ts
import { defineConfig } from 'vitest/config';

// No `@forge/*` alias: every package runs for real against the seams
// forge-sim installs. Aliasing one breaks module resolution.
export default defineConfig({
  test: {
    // Installs the frontend seam before any test file evaluates, so the
    // order of `import 'forge-sim'` vs `import '@forge/bridge'` in a test
    // file stops mattering (the real @forge/bridge captures
    // globalThis.__bridge at module evaluation and throws without it).
    setupFiles: ['forge-sim/setup'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
```

> **Note:** There is nothing to alias. forge-sim used to ship shims for the `@forge/*` packages; every one is gone, `@forge/resolver` last (if you're upgrading and see `Cannot find module 'forge-sim/shims/forge-resolver'`, delete that alias line).
>
> **Every backend `@forge/*` package runs for real** — `@forge/api`, `@forge/kvs`, `@forge/sql`, `@forge/llm`, `@forge/object-store`, `@forge/events` and the backend `@forge/realtime`. They ship CJS and
> route all their I/O through `global.__forge_fetch__`, which `createSimulator()`
> installs — so the REAL packages run unmodified against the simulator's
> storage. Aliasing them will break module resolution. (`@forge/kvs`,
> `@forge/llm` and `@forge/object-store` had shims until the backend seam
> migration; if you're upgrading, delete those lines.)
>
> **Every frontend package is absent for the same reason.** `@forge/bridge`,
> `@forge/react` (and their `/realtime`, `/router` subpaths) and the three
> product bridges all talk to `globalThis.__bridge`, which forge-sim installs
> on load, and the headless bridge host answers it. The real `@forge/bridge`
> captures the seam at module evaluation, so either import `forge-sim` before
> any of them in a test file, or — simpler — keep `setupFiles:
> ['forge-sim/setup']` from the config above and forget about import order.
> (All of these had shims until the frontend seam migration; delete those
> alias lines when upgrading.)
>
> **`@forge/resolver` needs no seam at all.** It holds its handler map in a
> closure and performs no I/O; the platform only ever calls the closure its
> `getDefinitions()` returns, and so does forge-sim. A test file that builds
> a `Resolver` itself hands that closure to the sim with
> `sim.resolver.registerDispatch('<function key>', resolver.getDefinitions())`;
> a deployed app needs nothing, the deployer registers its exports.

### Webpack / Jest

```js
// jest.config.js (or webpack.config.js resolve.alias)
// No @forge/* mapping or alias: the real packages run against the seams
// forge-sim installs. Jest needs ESM mode (below) and nothing else.
module.exports = {
  // Jest
  moduleNameMapper: {},
};
```

> **⚠️ forge-sim is ESM-only.** `require('forge-sim')` throws
> `ERR_PACKAGE_PATH_NOT_EXPORTED`; there is no CommonJS build. Use
> `import` (or dynamic `import()` from CJS code). For Jest specifically,
> run in ESM mode (`"type": "module"` in package.json, or
> `extensionsToTreatAsEsm` + `node --experimental-vm-modules`); a default
> CJS Jest config will fail to load forge-sim regardless of the mapper
> entries above. Vitest is ESM-native and needs nothing extra.

### Plain Node (no bundler)

If you're running tests with plain Node (no Vitest, no Jest, no bundler), `sim.deploy()` automatically registers loader hooks via `module.register()`. No configuration needed:

```bash
node my-test-script.js   # deploy() registers the shims automatically
```

### Why is this needed?

Your **app** never needs any of this: `sim.deploy()` and `sim.ui.render()` bundle it with esbuild first, the way `forge deploy` does, and the real `@forge/*` packages inside the bundle talk to the simulator through the globals it installs. The setup file exists for your **test file**, which a bundler-based runner (Vitest, Jest, webpack) resolves with its own pipeline: a test that imports `@forge/bridge` directly gets the real package, which captures `globalThis.__bridge` at module evaluation, so the seam has to be there first. Every `@forge/*` import in a test file should be left alone — the real package works against the installed seams (import `forge-sim` first, or keep the setup file, so they exist).

> **`@forge/sql` note:** There is no shim for `@forge/sql`. The real `@forge/sql` package communicates with the simulator through a runtime hook (`global.__forge_fetch__`), which forge-sim installs automatically when you call `createSimulator()`. No alias needed for SQL.

---

## Getting Started

### Install

```bash
npm install --save-dev forge-sim vitest
```

### Your First Test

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

`deploy()` reads your `manifest.yml`, imports your handlers, runs any scheduled triggers (like migrations), and wires everything up.

### Anatomy of a Manifest

forge-sim reads your standard, unmodified `manifest.yml`. The format is Atlassian's, and the authoritative documentation is the [Forge manifest reference](https://developer.atlassian.com/platform/forge/manifest-reference/). If you're new to Forge manifests, start there.

What *is* forge-sim's job is how each module type maps to the sim API that exercises it:

| Manifest module | Exercise with | Guide section |
|-----------------|---------------|---------------|
| UI modules (`jira:issuePanel`, macros, …) | `sim.ui.render('<key>')` / `sim.invoke('<resolver fn>', …)` | [UIKit 2 Rendering](#uikit-2-rendering) |
| `trigger` | `sim.fireTrigger('avi:jira:created:issue', payload)` | [Trigger Tests](#trigger-tests) |
| `scheduledTrigger` | `sim.fireScheduledTrigger('<key>')` (every scheduled trigger also fires once at `deploy()` — opt out with `fireScheduledTriggers: false`) | [Trigger Tests](#trigger-tests) |
| `consumer` | `sim.queue.push('<queue>', { body })` or `Queue.push()` in app code | [Queue / Consumer Tests](#queue--consumer-tests) |
| `webtrigger` | `sim.fireWebTrigger('<key>', request)` | [Trigger Tests](#trigger-tests) |

A few sim-specific notes:

- `app.id` can be any string locally — no registration needed.
- `permissions` are parsed but not enforced (no permission failures locally); keep them accurate so the app deploys cleanly to real Forge.
- `resources` pointing at JSX/TSX are compiled on the fly.

---

## Core Concepts

### createSimulator()

Creates a fresh simulator instance. Call once per test suite (or per test if you need isolation).

```ts
import { createSimulator } from 'forge-sim';

// Defaults — clean slate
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

Retrieves the active simulator instance from anywhere. Useful in shared test utilities:

```ts
import { getSimulator } from 'forge-sim';

// In a test helper
function seedTestData() {
  const sim = getSimulator();
  return sim.kvs.set('testKey', { value: 42 });
}
```

### sim.deploy()

Loads your manifest, imports handler modules, fires scheduled triggers, and returns a summary:

```ts
const result = await sim.deploy('./my-forge-app');

result.loadedFunctions;  // ['myResolver', 'migrationFn', 'onIssueFn']
result.loadedResources;  // ['main', 'admin-page']
result.errors;           // [{ functionKey, error }]; empty if all good
```

**If your app uses Forge SQL**, start the embedded MySQL before deploying (migrations often run on deploy):

```ts
await sim.sql.start();
await sim.deploy('./my-app');
```

> **CI note:** the first `sim.sql.start()` on a machine downloads the MySQL
> binary (a few hundred MB, cached in the OS temp dir under `mysqlmsn/binaries`): the
> one place a network connection is needed. Subsequent runs use the cache; on
> ephemeral CI runners, cache that directory to avoid re-downloading. Everything
> else runs fully offline. All simulator servers (MySQL included) bind to
> loopback only and never accept remote connections.

### sim.invoke()

Calls a resolver function, the same way the Forge UI bridge does:

```ts
const result = await sim.invoke('getItems', { page: 1 });
// result is whatever your resolver returns
```

The first argument is the function key defined in your Forge resolver (via `resolver.define('getItems', ...)`), not the manifest function key.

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

If your app uses `@forge/sql`, start the embedded database first:

```ts
let sim: ForgeSimulator;

beforeAll(async () => {
  sim = createSimulator();
  await sim.sql.start();           // Starts embedded MySQL
  await sim.deploy('./my-app');    // Runs migrations if your app has them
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

### KVS Tests

Read and write KVS directly for setup/assertions:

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

### Queue / Consumer Tests

Push to queues directly and verify consumer processing:

```ts
it('consumer processes queue jobs', async () => {
  // Push directly to a queue defined in your manifest
  await sim.queue.push('emailQueue', {
    body: { to: 'user@example.com', subject: 'Hello' },
  });

  // In forge-sim, consumers fire synchronously after push
  // Assert on whatever the consumer does (KVS write, SQL insert, etc.)
  const sent = await sim.kvs.get('email:sent:latest');
  expect(sent.to).toBe('user@example.com');
});
```

#### Hunting race conditions: concurrent mode + KVS latency

By default, consumers run **sequentially**: `push()` processes events one at a time and resolves after every consumer has finished. That is deliberate. Deterministic ordering surfaces fan-out bugs that real Forge's async queues would race-cover.

Real Forge processes queue events concurrently, though, so consumer code with read-modify-write patterns can hide race conditions the sequential default never triggers. forge-sim has a two-part rig for flushing these out:

1. **Concurrent mode**: pass `queueMode: 'concurrent'` to `createSimulator()`, or flip it at runtime with `sim.queue.setMode('concurrent')`. Events within a push are processed in parallel. Per-event `concurrency` keys are still honored as shared semaphores across queues, matching the Forge spec.
2. **KVS latency**: `sim.kvs.setLatency(true)` makes every KVS operation yield a macrotask before completing (pass a number for a random delay between 0 and that many milliseconds instead; `false` turns it off). Without this, in-memory KVS calls complete so fast that concurrent consumers rarely interleave. With it, read-modify-write windows actually open up.

```ts
it('counter consumer survives concurrent delivery', async () => {
  sim.queue.setMode('concurrent');
  sim.kvs.setLatency(true); // yield between KVS ops so interleavings happen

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

Even in concurrent mode, `push()` resolves only after all events in the job settle, so the test keeps a deterministic finish line: no sleeps, no polling.

Recommended split: keep the sequential default for functional tests, then add one focused concurrent + latency test per consumer that mutates shared state.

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

Calls to `mockProductRoutes()` **merge**: routes accumulate across calls as if
they'd all been passed in one call, and re-registering the same
`"METHOD /path"` key updates that route's response in place, so the mid-test
update above changes only the search route and leaves `GET /rest/api/3/myself`
intact. Paths match by prefix and the longest matching prefix wins, so a
catch-all never shadows a more specific route regardless of registration
order. Wipe everything with `sim.reset()`.

#### Error responses with `mockResponse()`

A bare object as a route value always means "200 OK with this body". To test
failure handling (rate limits, 404s, permission errors), wrap the route value
with `mockResponse(status, body?, headers?)`:

```ts
import { mockResponse } from 'forge-sim';

sim.mockProductRoutes('jira', {
  // Plain body → 200 OK (the common case, unchanged)
  'GET /rest/api/3/myself': { accountId: 'user-123' },

  // Explicit status / headers / empty body
  'PUT /rest/api/3/issue/FAIL-1': mockResponse(500, { error: 'boom' }),
  'POST /rest/api/3/search/jql': mockResponse(429, { msg: 'slow down' }, { 'Retry-After': '60' }),
  'DELETE /rest/api/3/version/10001': mockResponse(204),
});
```

Just like real Forge, `requestJira()` does **not** throw on non-2xx; your app
code sees `res.ok === false` and `res.status === 429`, so you're testing the
error path your resolver actually has (or is missing):

```ts
it('surfaces the rate limit to the caller', async () => {
  const result = await sim.invoke('searchIssues', { jql: 'x' });
  expect(result).toEqual({ error: 'Jira rate limited us, try again later' });
});
```

Function route values can return a `mockResponse(...)` too, so a route can
succeed on one call and fail on the next:

```ts
sim.mockProductRoutes('jira', {
  'PUT /rest/api/3/issue/:key': (path: string) =>
    path.endsWith('FAIL-1') ? mockResponse(500, { error: 'oops' }) : { ok: true },
});
```

`mockResponse()` returns a plain tagged object, so it survives JSON
serialization. Over the MCP boundary (where you can't import the factory),
construct the literal shape directly:

```json
{ "__forgeSimMockResponse": true, "status": 500, "body": { "error": "boom" } }
```

### Mocking @forge/llm

If your app calls `@forge/llm` to talk to Claude, mock the responses with `sim.llm.mockResponse()` so tests stay offline and burn zero tokens.

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { createSimulator, type ForgeSimulator } from 'forge-sim';

let sim: ForgeSimulator;

beforeEach(async () => {
  sim = createSimulator();
  await sim.deploy('./my-app');
});

it('summarizes an issue', async () => {
  // Queue an LLM response; consumed FIFO on the next chat() call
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

Responses are consumed FIFO: `mockResponses(a, b, c)` is equivalent to three separate `mockResponse()` calls.

#### Asserting on what your code asked the LLM

`sim.llm.getHistory()` returns the full `{ prompt, response }` list of calls the simulator has handled. Use it to assert on prompt content, tool calls, model choice, or that no call happened at all:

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

`sim.reset()` clears queued mocks and history along with everything else. For finer control:

```ts
sim.llm.reset();  // clears mocks + history, leaves the rest of the sim alone
```

#### Real API fallthrough

If no mock is queued **and** an Anthropic key is available, the simulator forwards the call to the real Anthropic API. An `ANTHROPIC_API_KEY` in the process env always counts; the `forge-sim auth --llm` key counts only after `sim.loadAuthFromEnv()` (or on a channel that connects, see [Credentials](../local-development/credentials.md#when-stored-credentials-are-used)). In CI you almost always want this to be impossible: either always queue a mock before every chat(), or unset the env var. When both are absent, `chat()` throws `LlmApiError(NO_API_KEY)` instead of silently doing nothing.

### UIKit 2 Rendering

forge-sim includes a headless UIKit renderer. Your app's JSX runs through the same `@forge/react` reconciler that Forge uses, producing a **ForgeDoc**, a JSON tree representing the rendered UI. You can inspect it, query it, simulate interactions, and assert on it. No browser needed.

#### Render and inspect

```ts
it('renders the issue panel', async () => {
  // Render a UI module from your manifest (by module key).
  // `issueKey` is a top-level option — it fetches the issue (mock or real)
  // and hydrates the module context (extension.issue, project, …).
  // Same for `projectKey`, `contentId`, `spaceKey`. Use the `context`
  // option only for raw context-field overrides (accountId, locale, …).
  await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });

  // Wait for async data to load (e.g., useEffect → invoke → re-render)
  const doc = await sim.ui.waitForContent('issue-panel', 'PROJ-42');

  // Extract all text from the rendered tree
  const text = sim.ui.getTextContent(doc);
  expect(text).toContain('PROJ-42');
  expect(text).toContain('Fix the bug');
});
```

#### Query the ForgeDoc tree

The ForgeDoc is a simple tree of `{ type, props, children }` nodes. Use the built-in query helpers:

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

  // Find by type; works for any UIKit component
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

// Or use the shorthand: find + interact + get updated doc in one call
it('shorthand: interactWith', async () => {
  await sim.ui.render('settings-page');
  await sim.ui.waitForContent('settings-page', 'Theme: light');

  const { updatedDoc } = await sim.ui.interactWith('Button', {
    matchText: 'Toggle',
    event: 'onClick',
  });

  expect(sim.ui.getTextContent(updatedDoc!)).toContain('Theme: dark');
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
| `render(moduleKey, options?)` | Render a UIKit module. Options: `{ issueKey?, projectKey?, contentId?, spaceKey?, context?, extension?, macroConfig? }` — see [module contexts](../reference/module-contexts.md) |
| `getForgeDoc(moduleKey?)` | Get the current ForgeDoc tree. Omit key for most recent render. |
| `waitForRender()` | Wait for the next render from any module. |
| `waitForContent(moduleKey, text)` | Wait until rendered text includes the given string **and** the UI settles (renders quiet + no pending invokes). The returned doc is safe to interact with immediately. |
| `settle(moduleKey?, options?)` | Wait until the UI stops re-rendering and no resolver invokes are in flight; returns the latest doc. Use after a manual `render()` before `fillField`/`interact`. |
| `fillField(moduleKey, name, value)` | Fire the onChange a user would: input event for Textfield/TextArea, `{ label, value }` option object for Select (arrays for `isMulti`). |
| `submitForm(moduleKey, values?)` | Fill fields by name (optional), then fire the `<Form>` onSubmit with a synthetic event. Validation applies as in production — a blocked submit leaves errors visible in the tree. Returns the onSubmit result. |
| `findByType(doc, type)` | Find all nodes of a component type (e.g., `'Button'`, `'Text'`). |
| `findByTypeAndText(doc, type, text?)` | Find a node by type and optional text content. |
| `getTextContent(doc)` | Extract all text from a ForgeDoc subtree. |
| `interact(node, event, ...args)` | Simulate an event (e.g., `'onClick'`) on a ForgeDoc node. |
| `interactWith(type, options?)` | Find + interact + return updated doc in one call. |
| `prettyPrint(doc)` | Pretty-print the tree for debugging. |
| `refresh(moduleKey)` | Re-render a module with its last context. |
| `getRenderedModules()` | List all module keys that have been rendered. |
| `reset()` | Clear the most recent render. |
| `resetAll()` | Clear all rendered modules. |
| `onSubmit(listener)` | Listen for `view.submit()` calls. Callback: `(moduleKey, payload) => void`. |
| `onClose(listener)` | Listen for `view.close()` calls. Callback: `(moduleKey, payload) => void`. |
| `onRefresh(listener)` | Listen for `view.refresh()` calls. Callback: `(moduleKey, payload) => void`. |

### Manual Packaging (prebuilt apps)

Apps using [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) (`app.package.bundler: manual@2026`) test exactly like source apps — deploy and go. The only extra step is the one real Forge also requires: **run your build first.** The simulator loads the packaged output as-is (that's the parity contract), so a missing or stale `dist/` fails the deploy with a "run your build" error.

```ts
// Run `tsc` / `vite build` before the test run (e.g. in package.json pretest).
const sim = createSimulator();
await sim.deploy('./my-manual-app');          // handlers load from app.package.path
await sim.invoke('getText', { from: 'test' }); // compiled CJS, __dirname data files, .wasm — all work
const doc = await sim.ui.waitForContent('home-page', 'Hello');  // prebuilt UIKit bundle renders headless
```

Notes:

- **No bundler aliases are needed for the app itself.** Prebuilt frontends have `@forge/react`/`@forge/bridge` inlined and talk to the simulator through the same `window.__bridge` seam real Forge provides; backend `require('@forge/*')` calls are intercepted at the CJS resolver. The [bundler configuration](#bundler-configuration) still applies to `@forge/*` imports in your *test files*.
- Default Vite builds work headless out of the box — the modulepreload polyfill and similar load-time DOM touches are handled. If your bundle does something more exotic with the DOM at module eval, the error names the global and suggests deferring DOM access (or testing via `forge-sim dev`).
- A bundle built against a different `@forge/react` major gets a one-time warning (the reconcile payload self-identifies its protocol version).
- Vitest caches modules by file path, so a rebuild **mid-test-run** won't be re-imported. Build once before the run; in `forge-sim dev` rebuilds are picked up live.

### View Events: submit, close, refresh

In real Forge, `view.submit()`, `view.close()`, and `view.refresh()` (from `@forge/bridge`) are handled by the host product (Jira, Confluence). In forge-sim's headless mode, these emit events you can listen for in tests.

This is particularly useful for **custom fields**, **workflow modules**, and any module with multiple views (edit → submit → view transition).

#### Custom field subviews

forge-sim's manifest parser splits custom fields into sub-module keys automatically:

- `jira:customFieldType` key `priority-score` → `priority-score--view` and `priority-score--edit`

The suffix is an addressing key only. Either sub-module renders with `context.moduleKey === 'priority-score'` and `extension.entryPoint` of `view` or `edit`, plus the `fieldId`, `fieldType` (ARI), `renderContext`, `experience` and `fieldValue` Jira hands the entry point (see [module contexts § Custom Fields](../reference/module-contexts.md#custom-fields)). Each sub-module renders independently with its own ForgeDoc:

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
  const doc = sim.ui.getForgeDoc('priority-score--edit')!;

  // Fill in the form and save
  const saveBtn = sim.ui.findByTypeAndText(doc, 'Button', 'Save');
  await sim.ui.interact(saveBtn, 'onClick');

  expect(submitted).toEqual({ value: 99 });
});
```

#### Full edit → view transition flow

forge-sim doesn't switch frames for you (that's the host product's job), but it does what the host does with the value: an edit entry point's `view.submit(value)` stores it for the issue the frame rendered on, and the next render of either entry point for that issue reports it as `extension.fieldValue`:

```ts
it('submit from edit updates the view', async () => {
  // 1. Render edit on an issue and save
  await sim.ui.render('priority-score--edit', { issueKey: 'PROJ-1' });
  const editDoc = sim.ui.getForgeDoc('priority-score--edit')!;
  await sim.ui.interact(
    sim.ui.findByTypeAndText(editDoc, 'Button', 'Save'),
    'onClick',
  );

  // 2. The submit stored the value, as Jira would
  expect(sim.ui.getFieldValue('priority-score', 'PROJ-1')).toBe(99);

  // 3. The view entry point for that issue renders it
  await sim.ui.render('priority-score--view', { issueKey: 'PROJ-1' });
  expect(sim.ui.getTextContent(sim.ui.getForgeDoc('priority-score--view')!))
    .toContain('99');
});
```

To start from a known value instead, seed it with `sim.ui.setFieldValue('priority-score', 10, 'PROJ-1')` before the render, or pass it for one render with `context: { fieldValue: 10 }` (an explicit context value wins over the stored one).

#### Close and refresh events

Same pattern for `view.close()` and `view.refresh()`:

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

**One simulator per `describe` block, and one live at a time.** Create in `beforeAll`, stop in `afterAll`. This keeps tests isolated while sharing the deploy overhead. The seams the real `@forge/*` packages call are process globals, so they belong to whichever simulator bound them last; constructing a second simulator while the first is still live warns (once per process), since the first one's app code now reaches the second. Vitest runs each file in its own worker, so files never share a simulator; inside a file, stop before you construct the next.

**Use `sim.sql.start()` only when needed.** It launches an embedded MySQL process. If your app doesn't use `@forge/sql`, skip it; tests will be faster.

**Mock product APIs before deploy.** If your app's scheduled triggers hit Jira/Confluence on startup, set up mocks first:

```ts
beforeAll(async () => {
  sim = createSimulator();
  sim.mockProductRoutes('jira', { /* ... */ });
  await sim.sql.start();
  await sim.deploy('./my-app');  // Safe — API calls during deploy hit mocks
});
```

**Assert on internals.** Unlike production Forge, you have direct access to KVS, SQL, and queues. Use them for assertions instead of only testing through resolvers:

```ts
// Instead of just checking the resolver response...
const result = await sim.invoke('deleteItem', { id: '123' });
expect(result.success).toBe(true);

// ...also verify the actual state
const item = await sim.kvs.get('item:123');
expect(item).toBeUndefined();
```

**`sim.stop()` cleans up everything.** It stops the MySQL process, restores the `process.env` keys a deploy injected, detaches the seams (a late call from the stopped simulator's app code rejects naming the stop), clears the bridge call log and resets the global simulator reference. Always call it in `afterAll`; a test that forgets leaves the next simulator inheriting the earlier app's variables.

---

## Debugging Tests

Breakpoints work in your test files **and** in your app source: forge-sim's loader transpiles `.ts`/`.tsx`/`.jsx` app modules with inline source maps, so you can step from a test straight into the resolver it invokes.

The zero-config way is VS Code's **JavaScript Debug Terminal** (Command Palette → "Debug: JavaScript Debug Terminal"). Open one, set breakpoints, run the tests in it:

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

The [Vitest VS Code extension](https://marketplace.visualstudio.com/items?itemName=vitest.explorer) also works; it adds per-test run/debug buttons in the editor gutter using the same attach mechanism.

Two notes:

- **Timeouts still count wall-clock time.** Sitting at a breakpoint past `testTimeout` fails the test when you resume. Bump the timeout in `vitest.config.ts` (or pass `--testTimeout=0`) for debug sessions.
- **Debugging the dev server instead of tests?** See [Local development § Debugging](../local-development/README.md#debugging).

---

## Common Gotchas

The things that have eaten the most debugging time. Check here first when a test does something weird.

### `useEffect` + `invoke()` returns the loading state

`sim.ui.render()` only awaits the **initial** reconcile. If your component fetches data in a `useEffect` and re-renders when it lands, the rendered tree from `render()` is the pre-fetch state (`<Text>Loading…</Text>` or similar). Fix: chase it with `sim.ui.waitForContent(moduleKey, expectedText)`, which waits for the text **and** for the UI to settle (renders quiet, zero pending invokes), so the doc it returns is safe to `fillField`/`interact` with immediately. If you rendered manually and don't have a text landmark, `await sim.ui.settle(moduleKey)` does the same settling without the text match. If the text never arrives, read the timeout error: it says when the UI's `invoke()` asked for a key the module's own resolver function does not define, which is the usual reason a panel stays on its loading state. Same applies to the MCP `forge_ui_render` tool; use `forge_ui_wait_for` to settle. See [renderer.md § Server-mode useEffect and async state](../reference/renderer.md#server-mode-useeffect-and-async-state).

### Scheduled triggers fire during `deploy()` — mock product APIs first

**Every** scheduled trigger fires once during `sim.deploy()`. This mirrors real Forge (each scheduled trigger starts ~5 minutes after deployment, and redeploys reset them all), and it's what runs migration triggers before your tests touch the database. Two consequences:

1. If a scheduled handler calls `requestJira()`, set up mocks **before** deploy:

```ts
sim = createSimulator();
sim.mockProductRoutes('jira', { /* … */ });   // ← before deploy
await sim.sql.start();
await sim.deploy('./my-app');                  // safe now
```

2. If a scheduled job has side effects you don't want on every deploy (daily digest, outbound webhook), opt out and fire it explicitly:

```ts
await sim.deploy('./my-app', { fireScheduledTriggers: false });
// …later, when the test wants it:
await sim.fireScheduledTrigger('daily-digest');
```

### `sim.sql.start()` order with migrations

If your app runs migrations from a scheduled trigger, `sim.sql.start()` must run **before** `sim.deploy()`: scheduled triggers fire during deploy, so otherwise the migration trigger fires against a non-existent database and fails. Always:

```ts
await sim.sql.start();
await sim.deploy('./my-app');
```

### Several `@forge/*` packages have no shim, and that's intentional

There is no shim alias for any backend package: `@forge/api`, `@forge/sql`, `@forge/kvs`, `@forge/llm`, `@forge/object-store`, `@forge/events` or the backend `@forge/realtime`. Nor for `@forge/bridge` or `@forge/bridge/realtime`: the real frontend package talks to `globalThis.__bridge`, which forge-sim installs on load (import `forge-sim` before `@forge/bridge` in a test file — the package captures the seam at module evaluation). Nor for `@forge/resolver`: it holds its handler map in a closure and performs no I/O, so there is no seam to answer and nothing to replace; the sim calls the closure `getDefinitions()` returns, as the platform does. The backend packages talk to the simulator through a runtime hook (`global.__forge_fetch__`) that `createSimulator()` installs automatically — your app runs the same Atlassian code it runs in production, pointed at the sim's backends. If you add any of them to your `vitest.config.ts` alias map, you'll get module-resolution errors. Just leave them out.

`@forge/api`, `@forge/kvs`, `@forge/llm`, `@forge/object-store`, `@forge/realtime` and `@forge/events` gained this status in the backend seam migration; all six previously had shims. If you're upgrading and see `Cannot find module 'forge-sim/shims/forge-kvs'` (or `-llm`, `-object-store`), delete that alias line.

**`api.storage` is gone.** Atlassian removed the legacy `storage` export from `@forge/api` in June 2026, so the real package has no `storage` and neither does forge-sim. Migrate to `@forge/kvs` (`kvs.get` / `kvs.set` / `kvs.delete` / `kvs.query()` are drop-in for the common cases).

The real `@forge/events` also validates **client-side**: queue keys must match `[a-zA-Z0-9-_]+`, a push must carry 1–50 events totalling under 200KB with object bodies, and `delayInSeconds` must be 0–900. Violations throw the real typed errors (`InvalidQueueNameError`, `NoEventsToPushError`, `TooManyEventsError`, `InvalidPushSettingsError`) — catchable by class, which the shim's look-alikes never were.

With the real `@forge/object-store` there is also no `put()`/`download()` — those were sim-only helpers that never existed upstream. Use `createUploadUrl` + HTTP `PUT` and `createDownloadUrl` + HTTP `GET`, exactly as in production (the sim serves the minted URLs over real HTTP). For seeding test data directly, `sim.objectStore.put()` remains available on the simulator API.

One behavior change comes with running the real `@forge/llm`: it validates prompts **client-side** before any request is made. A prompt with no `model`, no `messages`, or a `temperature` outside 0–1 now throws `PromptValidationError` — exactly as it would in production. The old shim accepted these, so a test that relied on that leniency was passing on behavior real Forge rejects.

### `sim.reset()` wipes mocks too

`sim.reset()` is total: KVS, SQL, queues, resolvers, logs, LLM mocks, the lot, including module wiring (consumer registrations, entity schemas), so you must re-`deploy()` after a reset. If your tests share a sim across `it()` blocks via `beforeAll`/`afterAll`, calling `reset()` between tests can wipe the mock product routes you set up in `beforeAll`. Either re-mock in `beforeEach`, or use targeted resets like `sim.llm.reset()` / `sim.kvs.clear()` / `sim.queue.clear()` that leave the rest alone.

The targeted `clear()` methods are safe `beforeEach` hygiene by design: they wipe runtime *data* but preserve module *wiring*. `sim.queue.clear()` keeps consumers registered; `sim.kvs.clear()` keeps entity schemas. Wiring only changes at `deploy()` and `reset()`.

### Function-prop equality across renders

ForgeDoc serializes function props as `{ __fn__: '<id>' }` tokens, and **each render produces fresh IDs**. Don't snapshot a tree expecting `onClick` IDs to be stable, and don't compare two ForgeDocs structurally if either has handlers. See [renderer.md § Function serialization](../reference/renderer.md#function-serialization-__id__).

Gotchas that live in the browser rather than the test runner (Atlaskit theming, `React.StrictMode`) are in [Local development § Common gotchas](../local-development/README.md#common-gotchas). MCP-specific gotchas (stale daemon after rebuild) are in [MCP server § Common gotchas](../ai/mcp.md#common-gotchas).

---

## Doc examples are tested

Every TypeScript code block in `README.md` and `docs/**/*.md` is typechecked against the live source API (`src/__tests__/docs-examples-typecheck.test.ts`), and yaml manifest blocks are parsed for unknown module types. New blocks are guarded automatically: a bare ` ```ts ` fence is checked by default.

Three fence flags control this (they go after the language token, and are invisible in rendered markdown):

| Fence | Meaning |
|-------|---------|
| ` ```ts ` | Typechecked (the default) |
| ` ```ts no-check ` | Skipped — for output shapes, type-signature listings, and pseudo-code |
| ` ```ts run=<file>#<region> ` | Must match a `// #region <name>` of a real test file that executes in the normal suite |

Fragment blocks (no imports) compile inside an ambient world where `sim`, `createSimulator`, `route`, `WhereConditions`, etc. are already declared, the context a reader carries between blocks. Blocks with imports must be copy-paste runnable as-is.

To make an example *executable*, add it as a `// #region` in a test under `src/__tests__/docs-examples/` (or in the fixture app at `src/__tests__/fixtures/docs-sample-app/`), then flag the doc block with `run=<file>#<region>`; the path resolves relative to `src/__tests__/`. `docs-examples-sync.test.ts` keeps the two in lockstep (whitespace-normalized), so the example in the docs is exactly the code that ran.
