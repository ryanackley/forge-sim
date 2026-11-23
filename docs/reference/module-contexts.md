# Module Contexts

What `useProductContext()` / `view.getContext()` return when your module runs in forge-sim.

You can either fully mock contexts, let forge-sim inject fake data, or pull data from a connected Atlassian site. 


---

## Fully Mocked Contexts

For tests you usually want to control the entire context yourself. Combine the two override options: `context` for the canonical top-level fields, `extension` for the module-specific data.

```ts
await sim.ui.render('my-panel', {
  // Canonical fields → promoted to the top level of the context
  context: {
    accountId: 'alice-001',
    cloudId: 'test-cloud',
    siteUrl: 'https://test.atlassian.net',
    locale: 'fr-FR',
    timezone: 'Europe/Paris',
    license: { active: true, type: 'PAID' },
  },
  // Extension → used exactly as given. Skips ALL hydration.
  extension: {
    issue: { key: 'PROJ-42', id: '10042', type: 'Bug' },
    project: { key: 'PROJ', id: '10000' },
    issueKey: 'PROJ-42',
    projectKey: 'PROJ',
  },
});
```

- Passing `extension` **replaces** the extension object: it's merged over `{ type: '<moduleType>' }` and used verbatim. Hydration is never attempted.
- `context` **merges**: canonical fields (see [the whitelist below](#how-context-is-built)) override the sim defaults and any sticky resolver context; loose fields fill extension gaps under your explicit `extension` keys.
- The two are deliberately separate options with different semantics: nesting `extension` inside `context` is **rejected** on every surface (compile error in TypeScript, `TypeError` at runtime).
- The only field you can't override is `moduleKey`; it always comes from the render call.
- Both options work the same on the test library (`sim.ui.render`, `sim.invoke(fn, payload, { context, extension })`) and MCP (`forge_ui_render`, `forge_invoke`). The CLI has `--context` but no `--extension` flag yet, so pass loose fields through `--context` there (they merge into `extension`, they just don't suppress shorthand-key hydration).

---

## Hydrated Contexts (the shorthand keys)

The other main approach: pass a key and let forge-sim build the context around it. With a [connected account](../local-development/credentials.md) the data is fetched live from your Atlassian site; without one, registered mock routes answer, and failing that the context is built offline from the key itself, no auth or network required.

```ts
await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });
await sim.ui.render('project-page', { projectKey: 'PROJ' });
await sim.ui.render('byline-item', { contentId: '12345', spaceKey: 'ENG' });
await sim.ui.render('space-page', { spaceKey: 'ENG' });
```

The complete set of options, with the same names in the test library, MCP `forge_ui_render`, and (where noted) `forge-sim dev` flags:

- **`issueKey`** — hydrates `extension.issue` and `extension.project`, plus flat `issueKey` / `issueId` / `projectKey` / `projectId`. Live fetch: `GET /rest/api/3/issue/<key>`. Offline: the key as-is, project key from the prefix. CLI: `--issue`.
- **`projectKey`** — hydrates `extension.project` plus flat `projectKey` / `projectId`. Live fetch: `GET /rest/api/3/project/<key>`. CLI: `--project`.
- **`contentId`** — hydrates `extension.content` and `extension.space`, plus flat `contentId` / `spaceKey`. Live fetch: `GET /rest/api/content/<id>?expand=space`. CLI: `--content`.
- **`spaceKey`** — a hint alongside `contentId` (seeds the space when offline), or standalone for space modules. Never fetched on its own. CLI: `--space`.
- **`context`** — raw context object. Canonical fields promoted to the top level, everything else merged into `extension`. `context: { issueKey }` on a Jira issue module behaves like the `issueKey` shortcut. A literal `extension` key inside `context` is rejected; use the top-level `extension` option. CLI: `--context '<JSON>'`.
- **`extension`** — full extension override; skips hydration entirely (the [fully mocked](#fully-mocked-contexts) path). Test library and MCP; no CLI flag yet, so pass loose fields via `--context` there.
- **`macroConfig`** — one-shot saved-config injection for `macro` modules, surfaced via `useConfig()`. Doesn't persist across renders; use `sim.ui.setMacroConfig(key, config)` for sticky values. Test library and MCP only.

Only one hydration shortcut applies per render (`issueKey` wins over `contentId`, which wins over `projectKey`), and `extension` beats them all. The shortcuts aren't gated by module type: `issueKey` on a non-issue module still hydrates issue fields into its extension.

---

## How Context Is Built in forge-sim

`sim.ui.render(moduleKey, options)`, `forge_ui_render` (MCP), and the [`forge-sim dev` flags](#cli-hydration-flags) resolve these options in the same order (surface availability per option is noted [above](#hydrated-contexts-the-shorthand-keys)). For the `extension` object, first match wins:

1. **`extension` override** — used as-is (merged over `{ type }`). No hydration. A `context` option passed alongside still applies: canonical fields are promoted to the top level, and loose context fields fill extension gaps under your explicit `extension` keys.
2. **`issueKey` / `contentId` / `projectKey`** — hydrated via the product API (see the groups below). Mock-first, offline-safe: mock routes answer if registered, a connected account is used if present, and otherwise the context is built from the key itself with no network call.
3. **`context`** — a raw object. Canonical top-level fields (`accountId`, `cloudId`, `siteUrl`, `environmentId`, `environmentType`, `localId`, `locale`, `timezone`, `license`, `theme`, `surfaceColor`, `userAccess`, `permissions`) are promoted to the top level of the context; everything else is merged into `extension`. A literal `extension` key here throws a `TypeError`; extension data goes through the top-level `extension` option. One smart mapping: `context: { issueKey: 'PROJ-1' }` on a Jira issue module behaves like the `issueKey` shortcut and hydrates.
4. **Module-type defaults** — project and space modules get canned defaults; custom fields get a mock field value; macros get an empty config; everything else gets bare `{ type }`. Which types get which comes from the [module-type registry](./module-types.md): a type's `placement` picks the canned default, its `describe` fills the frame's keys.

Two more layers on the top-level fields:

- **Connected account** — with [credentials configured](../local-development/credentials.md), `accountId`, `cloudId`, and `siteUrl` come from your real account instead of the sim defaults, and the hydration shortcuts fetch live data from your site.
- **Sticky resolver context** — canonical fields set via `sim.resolver.setContext({ accountId: 'alice' })` apply to rendered contexts too, so the UI's `useProductContext()` and the resolvers it invokes see the same user. An explicit `context` option still wins over sticky values.

```ts
// All equivalent surfaces:
await sim.ui.render('my-panel', { issueKey: 'PROJ-42' });          // test library
// forge_ui_render { moduleKey: "my-panel", issueKey: "PROJ-42" }  // MCP
// forge-sim dev --module my-panel --issue PROJ-42                 // dev server
```

---

## Common Context (All Modules)

Every module receives these top-level fields:


| Field             | Default                            | Notes                                                                                            |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `accountId`       | `"sim-user-001"`                   | Connected account's real account ID when[auth is set up](../local-development/credentials.md).   |
| `cloudId`         | `"sim-cloud-001"`                  | Connected account's real cloud ID when auth is set up.                                           |
| `siteUrl`         | `"https://sim-site.atlassian.net"` | `https://<your-site>` when auth is set up.                                                       |
| `moduleKey`       | —                                 | The manifest module's key: a sub-module (`--view` / `--edit` / `--config`) reports the module it was split from. Always set from the render call; can't be overridden via context. |
| `environmentId`   | `"sim-env"`                        |                                                                                                  |
| `environmentType` | `"DEVELOPMENT"`                    | Always`DEVELOPMENT` unless overridden.                                                           |
| `localId`         | `"forge-sim-<timestamp>"`          | Unique per render. Real Forge uses an ARI here; forge-sim uses a plain unique string.            |
| `locale`          | `"en-US"`                          |                                                                                                  |
| `timezone`        | host machine's timezone            |                                                                                                  |
| `extension`       | `{ type: "<moduleType>" }`         | Module-specific data — see below.                                                               |
| `theme`           | `{ colorMode: "light", light: "light", dark: "dark", spacing: "spacing" }` | The host's theme state. Headless it is light; under `forge-sim dev` it is whatever the page shows (`?theme=`, then the gear's color mode, then the OS preference), and a switch reaches a mounted `useTheme()` as the real `FORGE_CORE_THEME_CHANGED` event. |
| `permissions`     | `{ scopes: [...], external: {...} }` | What the manifest grants: `permissions.scopes` (names only, either schema shape) and `permissions.external` as written. This is what the real `usePermissions()` / `checkPermissions()` check against, and the same object the backend's `@forge/api` `permissions.*` reads. Override it to model an installation that lags the manifest. |

`license`, `surfaceColor`, and `userAccess` are **not set by default**. They're recognized as canonical fields, so if you pass them via a context override they land at the top level (not inside `extension`), but a module that reads `context.license` without supplying one gets `undefined`, same as an unlicensed dev app on the real platform.

---

## Hydrated Module Groups

### Jira issue modules

**Applies to:** `jira:issuePanel`, `jira:issueContext`, `jira:issueGlance`, `jira:issueActivity`, `jira:issueAction`

Pass `issueKey` (or `context: { issueKey }`) to hydrate. With a connected account the issue is fetched live (`GET /rest/api/3/issue/<key>`); without one, the key is used as-is and the project key is extracted from the issue key prefix (`PROJ-1` → `PROJ`).


| Field                    | Live API            | Offline fallback           |
| ------------------------ | ------------------- | -------------------------- |
| `extension.issue.key`    | ✅                  | ✅ (the key you passed)    |
| `extension.issue.id`     | ✅                  | —                         |
| `extension.issue.type`   | ✅ issue type name  | —                         |
| `extension.issue.typeId` | ✅                  | —                         |
| `extension.project.key`  | ✅                  | ✅ (extracted from prefix) |
| `extension.project.id`   | ✅                  | —                         |
| `extension.project.type` | ✅ project type key | —                         |

Convenience flat fields are set alongside the nested objects; many apps read these directly: `extension.issueKey`, `extension.issueId`, `extension.projectKey`, `extension.projectId` (the last two only when available).

Without `issueKey`, issue modules get bare `{ type }`; there is no auto-default issue.

### Jira project modules

**Applies to:** `jira:projectPage`, `jira:projectSettingsPage`

Pass `projectKey` to hydrate (`GET /rest/api/3/project/<key>` when connected; key-only fallback otherwise). Sets `extension.project.{ id, key, type }` plus flats `extension.projectKey` / `extension.projectId`.

With no options at all, project modules auto-default to:

```
extension.project = { key: 'SIM', id: '10001', type: 'software' }
extension.projectKey = 'SIM'
extension.projectId = '10001'
```

### Confluence content modules

**Applies to:** `confluence:contentAction`, `confluence:contentBylineItem`, `confluence:contextMenu`, `macro`

Pass `contentId` (optionally with `spaceKey` as a hint) to hydrate (`GET /rest/api/content/<id>?expand=space` when connected). Sets `extension.content.{ id, type }` and `extension.space.{ key, id }`, plus flats `extension.contentId` / `extension.spaceKey`. In the offline fallback, `content.type` and `space.id` are omitted, and `space` is only set if you passed `spaceKey`.

Content modules have **no auto-default**: without `contentId` they get no `content` or `space` (macros additionally get `config` and `macro`, see [Macros](#macros); a context menu gets the keys below).

A `confluence:contextMenu` frame also gets `extension.selectedText` (`'Sample selected text'` unless you pass one), `extension.location` (the page's URL, `<site>/wiki/spaces/<space>/pages/<id>`, or `<site>/wiki` with no content) and, on a hydrated content, `content.subtype: null`, as its [reference page](https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-context-menu/#extension-context) lists.

### Confluence space modules

**Applies to:** `confluence:spacePage`, `confluence:spaceSettings`, `confluence:spaceSidebar`

With no options, these auto-default to:

```
extension.space = { key: 'SIM', id: '65536' }
extension.spaceKey = 'SIM'
```

Passing `spaceKey` substitutes your key (no API fetch for space-only hydration).

### Everything else

`jira:globalPage`, `jira:adminPage`, `confluence:globalPage`, `confluence:globalSettings`, `confluence:homepageFeed`, dashboards widgets, the JSM modules outside the portal (queue page, organization panel), the Bitbucket modules outside a pull request, Compass modules, commands, Rovo actions: all get the common context plus bare `extension: { type }`.

That's correct for the global/admin pages (the real platform sends no extra context there either). For the rest, the real platform sends richer shapes that forge-sim doesn't fabricate; check the [Atlassian module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/) for the shape your module expects, then inject it:

```ts
await sim.ui.render('my-queue-page', {
  extension: {
    project: { id: '10001', key: 'DESK' },
  },
});
```

---

## Custom Fields

**Applies to:** `jira:customField`, `jira:customFieldType`

A custom field is one manifest module with two entry points. forge-sim addresses them as two sub-modules, `<key>--view` and `<key>--edit`, but the context either one renders with is what Jira hands the entry point ([module reference, "Extension data"](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-custom-field-type/#extension-data)):

| Key | Default | Notes |
| --- | --- | --- |
| `moduleKey` (top level) | `<key>` | The manifest module's key, in both entry points and in the resolver's `context.moduleKey`. The `--view` / `--edit` suffix is a forge-sim addressing key and never reaches the app. |
| `extension.entryPoint` | `view` or `edit` | Which entry point rendered. |
| `extension.fieldId` | `customfield_<n>` | Stable per field key: the same on every channel and across restarts. |
| `extension.fieldType` | `ari:cloud:ecosystem::extension/<app id>/<environmentId>/static/<key>` | The field type's ARI, as in Forge. The data type the manifest declares (`type: number`) is not in the context. |
| `extension.renderContext`, `extension.experience` | `issue-view` | When the entry point's `experience` list includes it, or lists nothing; otherwise the first experience it lists. |
| `extension.fieldValue` | a sample of the data type (below) | A value the edit entry point submitted for the issue, when there is one. |
| `extension.issue`, `extension.project` | hydrated | From `issueKey` / `--issue` / `context: { issueKey }`, as for issue modules; absent otherwise. |

Sample values by data type:

| Field type | Mock value                                               |
| ---------- | -------------------------------------------------------- |
| `number`   | `42`                                                     |
| `string`   | `"Sample value"`                                         |
| `user`     | `{ accountId: 'sim-user-001', displayName: 'Sim User' }` |
| `group`    | `{ groupId: 'sim-group-001', name: 'Sim Group' }`        |
| `date`     | today,`YYYY-MM-DD`                                       |
| `datetime` | now, ISO 8601                                            |
| `object`   | `{ key: 'value' }`                                       |
| (other)    | `"Sample value"`                                         |

Every key can be set through `context`, and an explicit value wins: `sim.ui.render('priority-score--view', { issueKey: 'PROJ-1', context: { fieldValue: 87 } })` is a hydrated issue with that value.

**Submitted values.** The edit entry point's `view.submit(value)` is the host storing the field's value for the issue the frame rendered on: the next render of either entry point for that issue reports it as `fieldValue`, headless, over MCP and under `forge-sim dev` alike. It is one store, shared with macro config, `sim.ui.getFieldValue(key, issueKey?)` / `sim.ui.setFieldValue(key, value, issueKey?)` ([API](api.md#simui--ui-rendering), [module types](./module-types.md#host-state)); `sim.ui.onSubmit()` still observes the submit, tagged with the sub-module key. Values are not persisted across restarts.

**Read-only fields.** A `readOnly: true` field is not editable by users in Jira, through the UI or the Edit issue API, so an `edit` resource on one is ignored with a parse warning and no `--edit` sub-module exists.

Not modelled: the `contextConfig` entry point, the bulk-edit `issues` / `projects` arrays, the transition and portal keys, and `edit.validation.expression` (see `deferred-issues.md`).

---

## Macros

Macros are Confluence content modules (hydration above), plus config handling: when no config has been saved, `extension.config` defaults to `{}` so `useConfig()` resolves instead of hanging.

Every macro frame also carries the [macro editor's](https://developer.atlassian.com/platform/forge/manifest-reference/modules/macro/#extension-context-in-the-macro-editor) two flags: `extension.macro.isConfiguring` is `true` on a config resource's frame (`<key>--config`) and `false` on the macro's own, and `extension.macro.isInserting` is always `false`, since forge-sim has no insert flow. A bodied macro's `extension.macro.body` has no editor to come from: pass it as `context: { macro: { body } }` and the flags are filled in beside it.

Config can be seeded three ways:

- `sim.ui.render(key, { macroConfig: {...} })` / `forge_ui_render` with `macroConfig` — one-shot, doesn't persist
- `sim.ui.setMacroConfig(key, {...})` — sticky across renders
- Submitting the config form (`view.submit({ config })` from a config resource, or `renderInlineConfig().save(values)` for inline config): the saved values persist and are returned on subsequent renders, headless, over MCP and under `forge-sim dev` alike

Precedence on a render: the one-shot `macroConfig` option, then an explicit `context: { config }`, then the saved config, then `{}`. The saved config lives in the same host-state store as custom field values (`sim.ui.getHostState('my-macro')`), scoped per macro module, not per macro instance; see [module types](./module-types.md#host-state).

### Custom config (`config: { resource: '...' }`)

When a macro declares a `config.resource`, forge-sim parses it as a separate sub-module
and renders the macro page with **View / Config tabs**:

```yaml
modules:
  macro:
    - key: pet-info
      title: Pet Info
      resource: main
      render: native
      config:
        resource: config-bundle
        render: native
```

- The **View** tab renders `resource: main` exactly like a normal macro.
- The **Config** tab renders `resource: config-bundle`, typically a `<Form>` with named
  fields (`<Textfield name="age" />`, etc.).
- Submitting the config form (`view.submit({ config })` or pressing the Save button) stores the
  inner `config` object as the macro's saved config, scoped to the macro's key, on every channel.
- `useConfig()` from `@forge/react` reads `extension.config` from the context. After a
  save, the View tab reloads so the hook returns the new values.

The picker groups these as a single row under the macro's base key. URLs:

- `/module/<key>/` — combined View + Config page
- `/module/<key>--view/` — view iframe (used internally by the combined page)
- `/module/<key>--config/` — config iframe (used internally by the combined page)

### Inline config (`config: true` or `config: {}`)

When a macro uses simple/inline config (registered at runtime via
`ForgeReconciler.addConfig(<Config />)` from the same bundle as the main view),
the Forge reconciler emits a **second** ForgeDoc tree (with `type: 'MacroConfig'`)
alongside the main view tree. forge-sim captures both, and the renderer shell
shows **in-iframe View / Config tabs** so you can switch between the two trees
without reloading the bundle:

```jsx
// src/frontend/index.jsx
import ForgeReconciler, { Label, Text, Textfield, useConfig } from '@forge/react';

const Config = () => (
  <>
    <Label>Pet age</Label>
    <Textfield name="age" />
  </>
);

const App = () => {
  const config = useConfig();
  return <Text>{config?.age ?? 'Not configured'}</Text>;
};

ForgeReconciler.render(<App />);
ForgeReconciler.addConfig(<Config />);
```

```yaml
# manifest.yml
modules:
  macro:
    - key: pet-info
      title: Pet Info
      resource: main
      render: native
      config: true   # or `config: {}`, inline form via addConfig()
```

- **View tab** shows the `App` tree.
- **Config tab** shows the `Config` tree. Submitting it (`view.submit(payload)` or
  the form's own submit handler) stores the payload and the View tab re-pulls so
  `useConfig()` returns the new values.
- The bridge tags inline-config submits with `submitTree: 'macroConfig'` so the
  dev-server can route them to the inline macro config store (rather than treating
  them as a generic viewSubmit).
- The picker shows the macro as a flat row with an "inline macro config" hint;
  no separate URLs for the trees; they live together at `/module/<key>/`.

---

## Dashboard Gadgets

**Applies to:** `jira:dashboardGadget`

A gadget's own `resource` is its view and `edit.resource` its edit view. With an edit view forge-sim addresses the two as `<key>--view` and `<key>--edit` (they may name the same resource); without one the gadget keeps its flat key. Each frame gets what Jira hands a gadget ([module reference, "Extension context"](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/)):

| Key | Default | Notes |
| --- | --- | --- |
| `moduleKey` (top level) | `<key>` | The manifest module's key in both frames. |
| `extension.entryPoint` | `edit` on the edit frame, absent on the view | What the reference page's `context.extension.entryPoint === 'edit' ? <Edit/> : <View/>` branches on. |
| `extension.dashboard.id` | `10000` | One simulated dashboard. |
| `extension.gadget.id` | five digits hashed from the key | Stable per gadget: the same on every channel and across restarts. |
| `extension.gadgetConfiguration` | `{}` | What the edit frame submitted for this gadget id, when there is something. |

Every key can be set through `context`, and an explicit value wins: `sim.ui.render('stats--view', { context: { gadgetConfiguration: { jql: 'project = PROJ' } } })`. A different `context: { gadget: { id } }` is a different gadget instance with its own configuration.

**Configuration.** The edit frame's `view.submit({ ...fields, refresh: 15 })` is the host storing the fields as the gadget's configuration: the next render of either frame reports them as `gadgetConfiguration`, headless, over MCP and under `forge-sim dev` alike. `sim.ui.getHostState('<key>', gadgetId)` / `sim.ui.setHostState('<key>', gadgetId, value)` read and seed it. `refresh` is stored with the rest; a value that is not a positive integer draws a warning, and no timer runs off it. A view frame's submit stays an event.

**Refresh.** `await sim.ui.refreshGadget('<key>')` presses the gadget's own refresh button and `await sim.ui.refreshGadget()` the dashboard's ([API](api.md#simui--ui-rendering)). A gadget on Jira's default behaviour is rendered again with a fresh context. A gadget whose manifest sets `refreshable: false` stays mounted and receives `JIRA_DASHBOARD_GADGET_REFRESH` through `events.on()`, with `{ origin: 'gadget', gadgetId }` or `{ origin: 'dashboard' }`; so does every other rendered gadget frame that was not reloaded. Under `forge-sim dev` the same two buttons are in the gear menu on the gadget's page. The rules are in [module types](./module-types.md#dashboard-gadgets).

Not modelled: `extension.location`, the auto-refresh timer, and what Jira shows an unconfigured gadget (the sim hands it `{}`); see `deferred-issues.md`.

---

## Jira Service Management Portal Modules

The nine portal modules get a sample of every key their reference page lists: one service desk (`portal.id: 1`), one request type (`request.typeId: 1`) and one request (`request.key: 'SIM-1'`), with `location` the matching customer portal URL on the site.

| Module | Extension |
| --- | --- |
| `portalRequestDetail`, `portalRequestDetailPanel`, `portalRequestViewAction` | `portal.id`, `request.typeId`, `request.key`, `location` |
| `portalRequestCreatePropertyPanel` | `portal.id`, `request.typeId`, `location` (the request does not exist yet) |
| `portalHeader`, `portalSubheader`, `portalFooter` | `page` (`'view_request'` by default) and the keys that page has, `location` |
| `portalProfilePanel` | `page: 'profile'`, `location` |
| `portalUserMenuAction` | `location` |

A header, subheader or footer renders on six pages (`help_center`, `portal`, `create_request`, `view_request`, `profile`, `my_requests`). Pass `context: { page: 'portal' }` to render it on another: a portal page has `portal.id`, a create form also `request.typeId`, a request view also `request.key`, and the other three have none. The reference pages only say these keys are present "depending on the page", so that split is forge-sim's reading. `request.property` on `portalRequestDetail` is not fabricated.

Any key you pass wins, one level into an object: `context: { request: { key: 'DESK-42' } }` keeps the sample `typeId` beside your key and puts `DESK-42` in `location`.

## Bitbucket Pull Request Modules

`bitbucket:repoPullRequestAction`, `bitbucket:repoPullRequestCard` and `bitbucket:repoPullRequestOverviewPanel` get `repository.uuid` (`'{00000000-0000-4000-8000-000000000001}'`, wrapped in braces as Bitbucket's are), `pullRequest.id` (`1`, an integer) and `location` (`https://bitbucket.org/sim-workspace/sim-repo/pull-requests/1`). Pass your own with `context: { pullRequest: { id: 77 } }`.

The `location` values in this section and the one above are sample URLs in the shape the products use; the reference pages do not specify the format.

## Workflow Modules

`jira:workflowCondition`, `jira:workflowValidator`, `jira:workflowPostFunction`: each has up to three UI sub-modules for the create/edit/view phases of the workflow rule wizard. forge-sim splits these on parse, so a manifest module with key `my-condition` becomes:

- `my-condition--create` — the configuration form shown when the rule is first added
- `my-condition--edit` — the configuration form shown when the rule is edited later
- `my-condition--view` — the read-only summary shown on the workflow diagram

Each sub-module renders independently with its own ForgeDoc tree, using the common context plus `extension.type` set to the parent module type. The real platform additionally provides workflow/transition metadata and (in edit/view) previously saved config. forge-sim doesn't fabricate those; inject them via `extension` or `context` overrides if your component reads them.

The function side (the `function` declared on the same module) receives the saved config and the workflow event payload at invocation time; see [the Forge docs on workflow rules](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-condition/) for the full event shape.

---

## Non-UI Modules (no `useProductContext()`)

Some modules don't render UI in the conventional sense. They appear in the manifest and forge-sim parses them, but they receive event payloads rather than `useProductContext()`:


| Module Type                                                                                                                                           | What it gets instead                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Background scripts (`jira:issueViewBackgroundScript`, `jira:dashboardBackgroundScript`, `jira:globalBackgroundScript`, `confluence:backgroundScript`) | Run inside a hidden iframe in the host page; broker`postMessage` to/from the experience. No `useProductContext()`; the host page provides whatever payload the script subscribes to. |
| Web triggers (`webtrigger`)                                                                                                                           | Receive an HTTP request object via the function signature`(request, context) => { statusCode, body? }`. See [api.md § Web Triggers](./api.md).                                      |
| Event triggers / consumers                                                                                                                            | Receive the platform event payload (issue created, page updated, queue message, …) and a `context`. See[the trigger event templates registry](./api.md).                            |
| Scheduled triggers                                                                                                                                    | Receive`{ context: { cloudId, moduleKey }, contextToken }` and a `context`; the return value is ignored (per Forge docs).                                                            |
| Pre-uninstall, custom field value, workflow and JQL functions                                                                                         | Driven through `sim.invoke()`; no `useProductContext()`.                                                                                                                             |

Every kind in this table runs as the app, not a user: the second `context`
argument is Forge's `{ installContext, license? }` with no `accountId`, and
`asUser()` / `authorize()` fail as they do on Forge. See
[api.md § Who a function runs as](./api.md#who-a-function-runs-as).
| Rovo actions (`action`)                                                                                                                               | Invoked as a function call with input validated against the manifest`inputSchema`; `sim.invoke(fn, payload, { actionKey })` throws on invalid payloads before dispatching.         |

---

## CLI Hydration Flags

`forge-sim dev` builds every module's context from these flags, with the same builder `sim.ui.render()` uses. Pass any subset; missing pieces default to canned sim values (`sim-user-001`, `https://sim-site.atlassian.net`, etc.).

The flags are typed once for a session that may serve several modules, so each one reaches only the module types that have that placement: `--issue` the modules that render on an issue (issue panels, glances, actions, custom fields), `--project` the project pages, `--content` and `--space` the Confluence content and space modules (macros among them). A space page opened in a session started with `--issue PROJ-42` has its space and no issue; a project page beside an issue panel has the canned `SIM` project; a module with no placement (a global page, a dashboard gadget) gets none. A flag no module of the app can use draws a warning at startup. `--context` is the explicit override and reaches every module. This narrowing is the dev session's only: `sim.ui.render(key, { issueKey })` names its module, and the shorthand keys apply there as [described above](#hydrated-contexts-the-shorthand-keys).

A hydrated placement is fetched once per session and reused for every `getContext` and `invoke` (against a connected site a hydration is a product API round trip of about 200 ms). It is fetched again after a save-triggered redeploy or a `.forge-sim/mocks.json` reload; a mock registered any other way mid-session, for an item already hydrated, takes effect at the next of those.


| Flag                 | Hydrates                                                                                                                                                             | Notes                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `--issue <KEY>`      | Jira issue context (issue.key, issue.id, issue.type, project.key, project.id, …)                                                                                    | Fetches the live issue if a real API account is connected; falls back to extracting the project key from the issue key (`PROJ-1` → `PROJ`). |
| `--project <KEY>`    | Jira project context (project.key, project.id, project.type)                                                                                                         | Fetches the live project when possible.                                                                                                      |
| `--content <ID>`     | Confluence content context (content.id, content.type, space.key, space.id)                                                                                           | Combine with`--space` to seed the space when no real API is available.                                                                       |
| `--space <KEY>`      | Confluence space context (space.key, space.id)                                                                                                                       | Standalone, or as a hint for`--content`.                                                                                                     |
| `--context '<JSON>'` | Arbitrary raw context — canonical fields (`accountId`, `cloudId`, `locale`, `permissions`, …) are promoted to the top level; everything else lands in `extension`. | The same shape`sim.invoke(fn, payload, { context })` and `sim.ui.render(key, { context })` accept.                                           |

```bash
# Render a Jira issue panel as if viewing PROJ-42
forge-sim dev --module my-panel --issue PROJ-42

# Same panel but with a custom user
forge-sim dev --module my-panel --issue PROJ-42 \
  --context '{"accountId":"alice-001","locale":"fr-FR"}'

# A Confluence content byline with explicit space override
forge-sim dev --module byline --content 12345 --space ENG
```

The MCP equivalent is `forge_ui_render`: same fields, same precedence. The MCP tool additionally accepts `extension` (full extension override, [fully mocked](#fully-mocked-contexts) path) and `macroConfig` for one-shot config injection on `macro` modules. The in-process `sim.ui.render(moduleKey, { extension, macroConfig })` shares that contract.
