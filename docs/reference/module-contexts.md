# Module Contexts

What `useProductContext()` and `view.getContext()` return when your module runs in forge-sim.

You can supply the whole context yourself, let forge-sim fill it with sample data, or have it fetch data from a connected Atlassian site.


---

## Fully Mocked Contexts

For tests you usually want to control the entire context yourself. Pass both override options: `context` for the canonical top-level fields and `extension` for the module-specific data.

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
  // Extension → replaces the extension object. Skips hydration and the module type's defaults.
  extension: {
    issue: { key: 'PROJ-42', id: '10042', type: 'Bug' },
    project: { key: 'PROJ', id: '10000' },
    issueKey: 'PROJ-42',
    projectKey: 'PROJ',
  },
});
```

- `extension` replaces the extension object. The frame gets `{ type: '<moduleType>' }` with your `extension` merged over it. The `context` option's loose fields, explained in the next item, fill any keys your `extension` leaves unset. Nothing is hydrated, and the module type's defaults and [stored values](#stored-values) are skipped too. The frame gets no default macro `config`, no macro config saved with `sim.ui.setMacroConfig` or a config submit, no custom field keys or submitted `fieldValue`, and no gadget configuration. Put any of those keys in `extension` yourself. For a macro, the `macroConfig` option still applies.
- `context` merges. Its canonical fields, listed under [How context is built](#how-context-is-built-in-forge-sim), override the sim defaults and the canonical fields set with `sim.resolver.setContext()`. Its other fields are loose fields and go into `extension`. Where your `extension` sets the same key, the `extension` value is kept.
- Nesting `extension` inside `context` is rejected on every channel. TypeScript reports a compile error, and at runtime it throws a `TypeError`.
- These rules are for rendering with `sim.ui.render` and MCP `forge_ui_render`. On a render, `moduleKey` always comes from the render call and can't be overridden.
- `sim.invoke(fn, payload, { context, extension })` and MCP `forge_invoke` handle the options differently. Every `context` field is merged into the top level of the resolver's `req.context`. `extension` replaces `req.context.extension` as given, with no `type` added. `context: { moduleKey }` overrides the reported module key.
- `forge-sim dev` and `forge-sim render` take `--context` but have no `--extension` flag, so pass loose fields through `--context` there. They merge into `extension`, and the shortcut flags still hydrate. See [Setting context in `forge-sim dev`](#setting-context-in-forge-sim-dev).

---

## Hydrated Contexts (the shorthand keys)

The other approach is to pass a key and let forge-sim build the context around it. forge-sim looks the item up through the product API. A registered mock route answers first, and a [connected site](../local-development/atlassian-apis.md#mocks-and-the-connected-site) answers what no mock covers. When neither answers, or the answer is an error, the context is built from the key alone and a warning is logged.

```ts
await sim.ui.render('issue-panel', { issueKey: 'PROJ-42' });
await sim.ui.render('project-page', { projectKey: 'PROJ' });
await sim.ui.render('byline-item', { contentId: '12345', spaceKey: 'ENG' });
await sim.ui.render('space-page', { spaceKey: 'ENG' });
```

These are all the options. They have the same names in the test library and MCP `forge_ui_render`, and the matching `forge-sim dev` flag is noted where there is one:

- `issueKey` hydrates `extension.issue` and `extension.project`, plus the flat `issueKey`, `issueId`, `projectKey` and `projectId`. The fetch is `GET /rest/api/3/issue/<key>`. The fallback uses the key as given and takes the project key from its prefix. Dev flag: `--issue`.
- `projectKey` hydrates `extension.project` plus the flat `projectKey` and `projectId`. The fetch is `GET /rest/api/3/project/<key>`. Dev flag: `--project`.
- `contentId` hydrates `extension.content` and `extension.space`, plus the flat `contentId` and `spaceKey`. The fetch is `GET /rest/api/content/<id>?expand=space`. Dev flag: `--content`.
- `spaceKey` goes with `contentId`, and the fallback uses it for the space. On its own it sets the space only for space modules, and only when no `context` option is passed. See [Confluence space modules](#confluence-space-modules). It is never fetched by itself. Dev flag: `--space`.
- `context` is a raw context object. Canonical fields go to the top level and everything else into `extension`. On a Jira issue module, `context: { issueKey }` hydrates like the `issueKey` shortcut. An `extension` key inside `context` is rejected, so use the top-level `extension` option for that. Dev flag: `--context '<JSON>'`.
- `extension` replaces the whole extension object and skips hydration and the module type's defaults, as in [fully mocked contexts](#fully-mocked-contexts). Test library and MCP only.
- `macroConfig` sets a `macro` module's config for one render, and `useConfig()` returns it. It doesn't persist. For a config that lasts across renders, use `sim.ui.setMacroConfig(key, config)`. Test library and MCP only.

Only one shortcut hydrates per render. `issueKey` wins over `contentId`, which wins over `projectKey`, and `extension` overrides them all. In the test library and MCP the shortcuts apply to any module type, so `issueKey` on a non-issue module still hydrates issue fields into its extension. Under `forge-sim dev` each flag reaches only the modules that render on that kind of item. See [Setting context in `forge-sim dev`](#setting-context-in-forge-sim-dev).

---

## How Context Is Built in forge-sim

`sim.ui.render(moduleKey, options)`, MCP `forge_ui_render` and the [`forge-sim dev` flags](#setting-context-in-forge-sim-dev) build the `extension` object in the steps below. Which channel takes which option is noted [above](#hydrated-contexts-the-shorthand-keys). An `extension` override stops at step 1. Otherwise each of steps 2 to 4 adds to what the step before it built.

1. An `extension` override is used as given, merged over `{ type }`. Steps 2 to 4 are skipped, so nothing is hydrated and the module type's defaults and stored values are left out. A `context` option passed alongside still applies. Its canonical fields go to the top level, and its loose fields fill keys your `extension` leaves unset.
2. The placement is the issue, project, content or space the module renders on. A shortcut (`issueKey`, `contentId` or `projectKey`) is hydrated through the product API, as the groups below describe. A registered mock answers first, then a connected site. With neither, the context is built from the key alone. Without a shortcut, `context: { issueKey: 'PROJ-1' }` on a Jira issue module hydrates the same way. Without either, project and space modules get the canned `SIM` placement, but only when no `context` option is passed.
3. Fields of `context` that aren't canonical fill the keys the placement left unset. A hydrated key wins over a `context` key of the same name. The canonical fields go to the top level of the context. They are `accountId`, `cloudId`, `siteUrl`, `environmentId`, `environmentType`, `localId`, `locale`, `timezone`, `license`, `theme`, `surfaceColor`, `userAccess` and `permissions`. Each one replaces the default value whole, so `context: { theme: { colorMode: 'dark' } }` gives a `theme` that holds only `colorMode`.
4. The module type's defaults fill whatever is still unset, including a value stored for the frame, such as a saved macro config or a submitted field value. Custom fields, macros, dashboard gadgets, the Confluence context menu, and the JSM portal and Bitbucket pull request modules fill the keys their sections below list. Other types add nothing here, so without a placement or `context` fields they have bare `{ type }`.

Two more things set the top-level fields:

- When forge-sim is connected to your site, `accountId`, `cloudId` and `siteUrl` come from your account, and the shortcuts fetch from the site what no mock covers. [When stored credentials are used](../local-development/credentials.md#when-stored-credentials-are-used) says which channels connect and how to turn it on or off.
- Canonical fields set with `sim.resolver.setContext({ accountId: 'alice' })` apply to rendered contexts too, so the UI's `useProductContext()` and the resolvers it invokes see the same user. An explicit `context` option still wins over these sticky values.

```ts
// The same render on three channels:
await sim.ui.render('my-panel', { issueKey: 'PROJ-42' });          // test library
// forge_ui_render { moduleKey: "my-panel", issueKey: "PROJ-42" }  // MCP
// forge-sim dev --module my-panel --issue PROJ-42                 // dev server
```

---

## Common Context (All Modules)

Every module receives these top-level fields:


| Field             | Default                            | Notes                                                                                            |
| ----------------- | ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `accountId`       | `"sim-user-001"`                   | Your account ID when [connected](../local-development/credentials.md#when-stored-credentials-are-used). |
| `cloudId`         | `"sim-cloud-001"`                  | Your site's cloud ID when connected.                                                             |
| `siteUrl`         | `"https://sim-site.atlassian.net"` | `https://<your-site>` when connected.                                                            |
| `moduleKey`       | —                                 | The manifest module's key. A sub-module (`--view`, `--edit` or `--config`) reports the module it was split from. On a render it always comes from the render call and can't be overridden through `context`. |
| `environmentId`   | `"sim-env"`                        |                                                                                                  |
| `environmentType` | `"DEVELOPMENT"`                    | `DEVELOPMENT` unless overridden.                                                                 |
| `localId`         | `"forge-sim-<timestamp>"`          | A timestamp, taken each time a context is built. That is once per `sim.ui.render`, and on every `getContext` call under `forge-sim dev`. Don't use it as a stable per-instance key in forge-sim. Real Forge uses an ARI here. |
| `locale`          | `"en-US"`                          |                                                                                                  |
| `timezone`        | host machine's timezone            |                                                                                                  |
| `extension`       | `{ type: "<moduleType>" }`         | Module-specific data. See below.                                                                 |
| `theme`           | `{ colorMode: "light", light: "light", dark: "dark", spacing: "spacing" }` | The host's theme. Light in tests and over MCP. Under `forge-sim dev`, the page's color mode. See [Theme and color mode](#theme-and-color-mode). |
| `permissions`     | `{ scopes: [...], external: {...} }` | What the manifest grants: `permissions.scopes` as names only, whichever schema shape the manifest uses, and `permissions.external` as written. `usePermissions()` and `checkPermissions()` check against it, and the backend's `@forge/api` `permissions.*` reads the same manifest values. A `context: { permissions }` override changes only what the frontend sees, which models an installation that lags the manifest. The backend keeps reading the manifest. |

`license`, `surfaceColor` and `userAccess` are not set by default, so a module that reads `context.license` gets `undefined`, as an unlicensed development app does on Forge. They are canonical fields, so a `context` override puts them at the top level.

---

## Theme and color mode

`context.theme` tells your app whether the host is showing light or dark. `useTheme()` returns it, and `view.getContext()` includes it. Its `colorMode` is `light` or `dark`. forge-sim sets the other three keys to `light`, `dark` and `spacing` in both modes.

### In `forge-sim dev`

A dev page takes its color mode from the first of these that is set:

1. `?theme=dark` or `?theme=light` on the page URL.
2. The gear menu's color mode, when it is Light or Dark. Every dev page shares it.
3. The OS preference (`prefers-color-scheme`), when the gear is on Auto or you have never chosen a mode in it.

That mode is what the app is told, through `useTheme()` and `view.getContext().theme`. When the URL has no `?theme=` and a change to the gear or to the OS preference changes the mode, the app receives the `FORGE_CORE_THEME_CHANGED` event, so `useTheme()` and an `events.on` listener see the new mode without a reload. A `theme` passed through `--context` is replaced by the page's mode.

Add `?theme=` to the URL of the page that runs the module:

```
http://localhost:5173/module/<key>/?theme=dark
```

A module split into frames, such as a custom field or a macro with a config resource, opens on a combined page. That page loads each frame from its own URL and does not pass the query string on, so add `?theme=` to the frame's URL instead, for example `/module/<key>--view/?theme=dark`. A `?theme=` on the module index does not reach the module you open from it. In proxy mode, add it to the proxied page URL: `http://localhost:5173/?theme=dark`.

forge-sim draws a UI Kit module in the gear's color mode. `?theme=` changes what the app is told but does not change how a UI Kit page is drawn. The gear shows Light until you choose a mode, and Auto follows the OS preference. As a result, what the app is told and what the page shows can differ:

- With `?theme=dark` and the gear on Light, `useTheme()` reports `dark` on a page drawn light.
- With no mode chosen in the gear and the OS set to dark, the app is told `dark` and the page is drawn light. Choosing Light in the gear on the module's own page then sends no `FORGE_CORE_THEME_CHANGED`, because the page is already drawn light. `useTheme()` keeps reporting `dark` until you reload the page.

To see a UI Kit module drawn dark, choose Dark in the gear, or Auto with the OS set to dark, and leave `?theme=` off the URL so the app is told the same mode.

A Custom UI module draws itself. Read `?theme=` from `window.location.search`, which works the same way on Forge, or call `view.theme.enable()` from `@forge/bridge`. That call sets `<html data-color-mode>` to the page's mode and keeps it current. If the app uses Atlaskit components, it also needs [`setGlobalTheme()` at boot](../local-development/README.md#atlaskit-needs-setglobaltheme-at-boot).

### In tests and over MCP

A headless render has no page to take a mode from, so `theme` is light unless you set it. Pass it as a canonical `context` field:

```ts
await sim.ui.render('my-panel', {
  context: {
    theme: { colorMode: 'dark', light: 'light', dark: 'dark', spacing: 'spacing' },
  },
});
```

In a test, `themeState('dark')` from `forge-sim` returns this four-key object, so you can pass `context: { theme: themeState('dark') }` instead.

Over MCP, pass the same `context` object to `forge_ui_render`. From the CLI daemon, pass it to `forge-sim render <key>` with `--context`.

The `theme` you pass replaces the default whole. With all four keys, the app gets what a dark `forge-sim dev` page reports. `{ colorMode: 'dark' }` on its own gives a `theme` with only `colorMode`, which is enough for an app that reads nothing else.

To render every module dark, set the theme once with `sim.resolver.setContext({ theme: { ... } })`. `setContext` replaces all the sticky fields it held, so pass any others, such as `accountId`, in the same call.

A headless render produces a ForgeDoc tree and draws nothing, so the theme changes only what the app reads and what it renders in response.

---

## Hydrated Module Groups

### Jira issue modules

`jira:issuePanel`, `jira:issueContext`, `jira:issueGlance`, `jira:issueActivity` and `jira:issueAction` render on an issue.

Pass `issueKey` or `context: { issueKey }` to hydrate. The issue comes from a mock route or a connected site (`GET /rest/api/3/issue/<key>`). Otherwise the key is used as given and the project key is taken from its prefix, so `PROJ-1` gives `PROJ`.


| Field                    | Fetched             | Key-only fallback          |
| ------------------------ | ------------------- | -------------------------- |
| `extension.issue.key`    | ✅                  | ✅ (the key you passed)    |
| `extension.issue.id`     | ✅                  | —                         |
| `extension.issue.type`   | ✅ issue type name  | —                         |
| `extension.issue.typeId` | ✅                  | —                         |
| `extension.project.key`  | ✅                  | ✅ (extracted from prefix) |
| `extension.project.id`   | ✅                  | —                         |
| `extension.project.type` | ✅ project type key | —                         |

Flat fields are set beside the nested objects: `extension.issueKey`, `extension.issueId`, `extension.projectKey` and `extension.projectId`. `issueId` and `projectId` are set only when the issue was fetched.

Without `issueKey`, issue modules get bare `{ type }`. There is no default issue.

### Jira project modules

`jira:projectPage` and `jira:projectSettingsPage` render on a project.

Pass `projectKey` to hydrate. The project comes from a mock route or a connected site (`GET /rest/api/3/project/<key>`), and otherwise only the key is set. Hydration sets `extension.project.{ id, key, type }` plus the flat `extension.projectKey` and `extension.projectId`.

When a render passes no `extension`, no shortcut key and no `context` option, project modules default to:

```
extension.project = { key: 'SIM', id: '10001', type: 'software' }
extension.projectKey = 'SIM'
extension.projectId = '10001'
```

Any `context` option turns this default off, even one holding only canonical fields such as `locale`. Under `forge-sim dev`, so does `--context`.

### Confluence content modules

`confluence:contentAction`, `confluence:contentBylineItem`, `confluence:contextMenu` and `macro` render on Confluence content.

Pass `contentId`, optionally with `spaceKey` as a hint, to hydrate. The content comes from a mock route or a connected site (`GET /rest/api/content/<id>?expand=space`). Hydration sets `extension.content.{ id, type }` and `extension.space.{ key, id }`, plus the flat `extension.contentId` and `extension.spaceKey`. The key-only fallback has no `content.type` or `space.id`, and sets `space` only if you passed `spaceKey`.

Content modules have no default. Without `contentId` they get no `content` or `space`, and a `spaceKey` on its own adds nothing. Macros still get `config` and `macro` (see [Macros](#macros)), and a context menu gets the keys below.

A `confluence:contextMenu` frame also gets the keys its [reference page](https://developer.atlassian.com/platform/forge/manifest-reference/modules/confluence-context-menu/#extension-context) lists. `extension.selectedText` is `'Sample selected text'` unless you pass one. `extension.location` is `<site>/wiki/spaces/<space>/pages/<id>` when the frame has both a content id and a space key, and `<site>/wiki` otherwise. A frame with a `content` also gets `content.subtype: null`.

### Confluence space modules

`confluence:spacePage` and `confluence:spaceSettings` render in a space.

When a render passes no `extension`, no shortcut key and no `context` option, these default to:

```
extension.space = { key: 'SIM', id: '65536' }
extension.spaceKey = 'SIM'
```

When this default applies, passing `spaceKey` puts your key in place of `SIM`. The space is not fetched. Combined with a `context` option, `spaceKey` is ignored and the frame has no `space`, so pass the space inside `context` or `extension` instead.

### Everything else

These module types get the common context plus bare `extension: { type }`:

- Jira: `jira:globalPage`, `jira:adminPage`, `jira:personalSettingsPage`, the board, backlog, sprint and issue navigator actions, UI modifications, and commands
- Confluence: `confluence:globalPage`, `confluence:globalSettings`, `confluence:homepageFeed`, the attachment action, custom content and the page banner
- Dashboards widgets and filters, `global:fullPage` and `global:ui`
- The JSM modules outside the portal (queue page, organization panel, assets import type) and the Customer Service Management modules (CRM import, queue page, request detail)
- The Bitbucket modules outside a pull request, and the Compass modules
- Rovo actions
- Background scripts. They run in a hidden iframe beside a compatible host module, and the dev page relays events between the frames. Like other UI modules they can call `view.getContext()` and `useProductContext()`.

Forge sends no extra context to `jira:globalPage`, `jira:adminPage` or `confluence:globalPage` either. For the rest, Forge sends extension data that forge-sim doesn't model. Look up the shape your module expects in the [Atlassian module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/) and pass it as `extension`:

```ts
await sim.ui.render('my-queue-page', {
  extension: {
    project: { id: '10001', key: 'DESK' },
  },
});
```

---

## Custom Fields

A custom field (`jira:customField` or `jira:customFieldType`) is one manifest module with two entry points. forge-sim addresses them as two sub-modules, `<key>--view` and `<key>--edit`. Each renders with the context Jira hands that entry point ([module reference, "Extension data"](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-custom-field-type/#extension-data)):

| Key | Default | Notes |
| --- | --- | --- |
| `moduleKey` (top level) | `<key>` | The manifest module's key, in both entry points and in the resolver's `context.moduleKey`. The `--view` and `--edit` suffixes are forge-sim addressing keys and never reach the app. |
| `extension.entryPoint` | `view` or `edit` | Which entry point rendered. |
| `extension.fieldId` | `customfield_<n>` | Stable per field key: the same on every channel and across restarts. |
| `extension.fieldType` | `ari:cloud:ecosystem::extension/<app uuid>/<environmentId>/static/<key>` | The field type's ARI, as in Forge. `<app uuid>` is the last segment of the manifest's `app.id`, or `sim-app` if the manifest has none. The data type the manifest declares (`type: number`) is not in the context. |
| `extension.renderContext`, `extension.experience` | `issue-view` | `issue-view` when the entry point's `experience` list includes it or is empty. Otherwise, the first experience the list names. |
| `extension.fieldValue` | a sample of the data type (below) | A value the edit entry point submitted for the issue, when there is one. |
| `extension.issue`, `extension.project` | hydrated | From `issueKey`, `--issue` or `context: { issueKey }`, as for issue modules. Absent otherwise. |

Sample values by data type:

| Field type | Mock value                                               |
| ---------- | -------------------------------------------------------- |
| `number`   | `42`                                                     |
| `string`   | `"Sample value"`                                         |
| `user`     | `{ accountId: 'sim-user-001', displayName: 'Sim User' }` |
| `group`    | `{ groupId: 'sim-group-001', name: 'Sim Group' }`        |
| `date`     | today, `YYYY-MM-DD`                                      |
| `datetime` | now, ISO 8601                                            |
| `object`   | `{ key: 'value' }`                                       |
| (other)    | `"Sample value"`                                         |

Every key can be set through `context`, and an explicit value wins. For example, `sim.ui.render('priority-score--view', { issueKey: 'PROJ-1', context: { fieldValue: 87 } })` renders the field on a hydrated issue with that value.

The edit entry point's `view.submit(value)` stores the field's value for the issue the frame rendered on. The next render of either entry point for that issue reports it as `fieldValue`, headless, over MCP and under `forge-sim dev`. `sim.ui.getFieldValue(key, issueKey?)` and `sim.ui.setFieldValue(key, value, issueKey?)` read and seed the value ([programmatic API](./api.md#simui--ui-rendering)). `sim.ui.onSubmit()` still sees the submit, tagged with the sub-module key. [Stored values](#stored-values) gives the order a render reads the value in and how long it is kept.

Jira doesn't let users edit a `readOnly: true` field, so an `edit` resource on one is ignored with a parse warning and no `--edit` sub-module exists.

forge-sim does not model the `contextConfig` entry point, the bulk-edit `issues` and `projects` arrays, the transition and portal keys, or `edit.validation.expression`.

---

## Macros

Macros are Confluence content modules and hydrate as described above. When no config has been saved, `extension.config` is `{}`, so `useConfig()` resolves.

Every macro frame also carries the [macro editor's](https://developer.atlassian.com/platform/forge/manifest-reference/modules/macro/#extension-context-in-the-macro-editor) two flags. `extension.macro.isConfiguring` is `true` on a config resource's frame (`<key>--config`) and `false` on the macro's own. `extension.macro.isInserting` is always `false`, because forge-sim has no insert flow. For a bodied macro, pass `extension.macro.body` as `context: { macro: { body } }`, and the flags are filled in beside it.

Config can be seeded three ways:

- `sim.ui.render(key, { macroConfig: {...} })` or `forge_ui_render` with `macroConfig` sets it for one render.
- `sim.ui.setMacroConfig(key, {...})` sets it for every later render.
- Saving the config form stores it. A config resource's `view.submit({ config })` is stored headless, over MCP and under `forge-sim dev`. An inline config is saved with `renderInlineConfig().save(values)` in the test library, or with the Config tab's Save button under `forge-sim dev`. MCP has no way to save an inline config. Later renders return the saved values.

On a render, the one-shot `macroConfig` option wins, then an explicit `context: { config }`, then the saved config, then `{}`. With an `extension` override, the saved config and the `{}` default are skipped. forge-sim keeps one saved config per macro module, so every instance of the macro shares it. See [Stored values](#stored-values).

### Custom config (`config: { resource: '...' }`)

When a macro declares a `config.resource`, forge-sim parses it as a separate sub-module
and renders the macro page with View and Config tabs:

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

- The View tab renders `resource: main` like any other macro.
- The Config tab renders `resource: config-bundle`, typically a `<Form>` with named
  fields such as `<Textfield name="age" />`.
- Submitting the config form (`view.submit({ config })` or pressing the Save button) stores the
  inner `config` object as the macro's saved config, scoped to the macro's key, on every channel.
- `useConfig()` from `@forge/react` reads `extension.config` from the context. After a
  save, the View tab reloads so the hook returns the new values.

The module index lists these as a single row under the macro's base key. The combined page and each frame have their own URL:

- `/module/<key>/`: the combined View and Config page
- `/module/<key>--view/`: the view iframe, loaded by the combined page
- `/module/<key>--config/`: the config iframe, loaded by the combined page

### Inline config (`config: true` or `config: {}`)

A macro with inline config registers its config form at runtime with
`ForgeReconciler.addConfig(<Config />)`, from the same bundle as the main view.
forge-sim keeps both trees. The config tree is the one with `type: 'MacroConfig'`.
Under `forge-sim dev`, the macro's page draws View and Config tabs above the rendered
tree, in the same document as the app, so you can switch between the two trees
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

- The View tab shows the `App` tree.
- The Config tab shows the `Config` tree with a Save and Cancel bar beneath it, as
  the platform does. Save collects the named fields and stores them as the macro's
  saved config, in the same store as a config resource's submit. A `view.submit(payload)`
  from the config tree does the same. Then the View tab reloads so `useConfig()`
  returns the new values.
- The module index lists the macro as a single flat row. Both trees render in the one
  page at `/module/<key>/`, and its tab bar shows an "inline macro config" label beside
  the View and Config tabs.

---

## Dashboard Gadgets

A `jira:dashboardGadget` module's `resource` is its view and `edit.resource` its edit view. When there is an edit view, forge-sim addresses the two as `<key>--view` and `<key>--edit`, and they may name the same resource. Without one, the gadget keeps its flat key. Each frame gets what Jira hands a gadget ([module reference, "Extension context"](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/)):

| Key | Default | Notes |
| --- | --- | --- |
| `moduleKey` (top level) | `<key>` | The manifest module's key in both frames. |
| `extension.entryPoint` | `edit` on the edit frame, absent on the view | What the reference page's `context.extension.entryPoint === 'edit' ? <Edit/> : <View/>` branches on. |
| `extension.dashboard.id` | `'10000'` | One simulated dashboard. |
| `extension.gadget.id` | a five-digit string hashed from the key | Stable per gadget: the same on every channel and across restarts. |
| `extension.gadgetConfiguration` | `{}` | What the edit frame submitted for this gadget id, when there is something. |

Every key can be set through `context`, and an explicit value wins, as in `sim.ui.render('stats--view', { context: { gadgetConfiguration: { jql: 'project = PROJ' } } })`. A different `context: { gadget: { id } }` is a different gadget instance with its own configuration.

The edit frame's `view.submit({ ...fields, refresh: 15 })` stores the fields as the gadget's configuration. The next render of either frame reports them as `gadgetConfiguration`, headless, over MCP and under `forge-sim dev`. `sim.ui.getHostState('<key>', gadgetId)` and `sim.ui.setHostState('<key>', gadgetId, value)` read and seed it. `refresh` is stored with the rest. A `refresh` that is not a positive integer draws a warning, and no timer runs off it. A view frame's submit is not stored. `sim.ui.onSubmit()` still sees it. [Stored values](#stored-values) gives the order a render reads the configuration in.

### Refreshing a gadget

`await sim.ui.refreshGadget('<key>')` presses the gadget's own refresh button, and `await sim.ui.refreshGadget()` presses the dashboard's ([programmatic API](./api.md#simui--ui-rendering)). Under `forge-sim dev` the same two buttons, Refresh gadget and Refresh dashboard, are in the gear menu on the gadget's page. A Custom UI gadget without an edit view has no gear menu, and so neither button.

What a button does depends on whether the gadget's manifest sets `refreshable: false`:

| Button | Gadget on Jira's default behaviour | Gadget with `refreshable: false` |
| --- | --- | --- |
| The gadget's own | Its view frame is rendered again with a fresh context. No event is sent. | Stays mounted. Every rendered gadget frame receives `JIRA_DASHBOARD_GADGET_REFRESH` with `{ origin: 'gadget', gadgetId }`. |
| The dashboard's | Its view frame is rendered again. | Stays mounted and receives the event with `{ origin: 'dashboard' }`. |

The dashboard's button sends its event to every rendered gadget frame it does not render again, edit frames included. A frame that is rendered again is not also sent the event. An app receives the event through `events.on()`.

forge-sim does not model `extension.location` or the auto-refresh timer. A gadget with no configuration gets `gadgetConfiguration: {}`, and forge-sim does not model what Jira shows for one.

---

## Stored values

A custom field, a macro and a dashboard gadget each have a frame whose submit the product stores, and the next render of the module reads the value back. forge-sim keeps these values in one store, by manifest module key and by the instance the value belongs to:

| Module type | Stored by | Comes back as | One value per |
| --- | --- | --- | --- |
| Custom field | the edit frame's `view.submit(value)` | `extension.fieldValue` | issue the frame rendered on, or none |
| Macro | the config resource's `view.submit({ config })`, or an inline config's Save | `extension.config` | macro module |
| Dashboard gadget | the edit frame's `view.submit(fields)` | `extension.gadgetConfiguration` | gadget id |

Other submits, such as a view frame's or a modal's, are not stored. `sim.ui.onSubmit()` sees every submit.

On a render, a value you pass in the `context` option wins, then the stored value, then the type's default. The default is a sample of the data type for a field, and `{}` for a macro or a gadget. A value you pass replaces the stored one whole. A macro's `macroConfig` render option overrides all three for one render. The `extension` render option replaces the extension object and skips both the stored value and the default, so only the keys you pass, plus loose `context` fields, reach the frame. `macroConfig` still applies with it.

The same store serves the test library, MCP and `forge-sim dev`. These `sim.ui` methods read and seed it:

```typescript no-check
sim.ui.getFieldValue(fieldKey, issueKey?)   // a custom field's value for an issue
sim.ui.setFieldValue(fieldKey, value, issueKey?)
sim.ui.getMacroConfig(moduleKey)             // a macro's saved configuration
sim.ui.setMacroConfig(moduleKey, values)
sim.ui.getHostState(moduleKey, scope = '')   // the generic form, for any type
sim.ui.setHostState(moduleKey, scope, value) // a gadget's configuration: scope is its gadget id
```

The values are kept in memory. They are lost when forge-sim restarts. `sim.ui.reset()` clears them, and so does [`sim.reset()`](./api.md#simreset).

---

## Jira Service Management Portal Modules

The nine portal modules get a sample of every key their reference page lists. There is one service desk (`portal.id: 1`), one request type (`request.typeId: 1`) and one request (`request.key: 'SIM-1'`), and `location` is the matching customer portal URL on the site.

| Module | Extension |
| --- | --- |
| `portalRequestDetail`, `portalRequestDetailPanel`, `portalRequestViewAction` | `portal.id`, `request.typeId`, `request.key`, `location` |
| `portalRequestCreatePropertyPanel` | `portal.id`, `request.typeId`, `location` (the request does not exist yet) |
| `portalHeader`, `portalSubheader`, `portalFooter` | `page` (`'view_request'` by default) and the keys that page has, `location` |
| `portalProfilePanel` | `page: 'profile'`, `location` |
| `portalUserMenuAction` | `location` |

A header, subheader or footer renders on six pages (`help_center`, `portal`, `create_request`, `view_request`, `profile`, `my_requests`). Pass `context: { page: 'portal' }` to render it on another page. A portal page has `portal.id`, a create form also has `request.typeId`, a request view also has `request.key`, and the other three have none. The reference pages only say these keys are present "depending on the page", so that split is forge-sim's reading. `portalRequestDetail` gets no `request.property`.

Any key you pass wins, one level into an object: `context: { request: { key: 'DESK-42' } }` keeps the sample `typeId` beside your key and puts `DESK-42` in `location`.

## Bitbucket Pull Request Modules

`bitbucket:repoPullRequestAction`, `bitbucket:repoPullRequestCard` and `bitbucket:repoPullRequestOverviewPanel` get three sample keys:

- `repository.uuid` is `'{00000000-0000-4000-8000-000000000001}'`, wrapped in braces as Bitbucket's are.
- `pullRequest.id` is `1`, an integer.
- `location` is `https://bitbucket.org/sim-workspace/sim-repo/pull-requests/1`.

Pass your own with `context: { pullRequest: { id: 77 } }`.

The `location` values in this section and the one above are sample URLs in the shape the products use. The reference pages do not specify the format.

## Workflow Modules

`jira:workflowCondition`, `jira:workflowValidator` and `jira:workflowPostFunction` each have up to three UI entry points, for the create, edit and view steps of the workflow rule wizard. forge-sim splits them into sub-modules, so a manifest module with key `my-condition` becomes:

- `my-condition--create`: the configuration form shown when the rule is first added
- `my-condition--edit`: the configuration form shown when the rule is edited later
- `my-condition--view`: the read-only summary shown on the workflow diagram

Each sub-module renders on its own, with the common context and `extension.type` set to the parent module type. Forge also provides workflow and transition metadata, and in the edit and view steps the saved config. forge-sim doesn't model those. If your component reads them, pass them through `extension` or `context`.

A validator's or post function's `function` receives the saved config and the workflow event payload when you invoke it. A condition has no function. Forge evaluates its `expression`, which forge-sim does not do. See [the Forge docs on workflow rules](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-workflow-condition/) for the event shape.

---

## Non-UI Modules (no `useProductContext()`)

These modules run as functions. Each one receives its input and a `context` argument, and has no `useProductContext()`:


| Module Type                                                                                                                                           | What it gets instead                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Web triggers (`webtrigger`)                                                                                                                           | An HTTP request object, through the function signature `(request, context) => { statusCode, headers?, body? }`. See [Triggers](./api.md#triggers) in the programmatic API.          |
| Event triggers / consumers                                                                                                                            | The platform event payload (issue created, page updated, queue message, …) and a `context`. See [the trigger event templates registry](./implementation-matrix.md#platform-features). |
| Scheduled triggers                                                                                                                                    | `{ context: { cloudId, moduleKey }, contextToken }` and a `context`. The return value is ignored.                                                                                    |
| Pre-uninstall, custom field value, workflow and JQL functions                                                                                         | Driven through `sim.invoke()`.                                                                                                                                                       |
| Rovo actions (`action`)                                                                                                                               | Called with `(payload, context)` as the invoking user, who is `context.principal`. Inputs are checked as described below the table. |

Every kind in this table except Rovo actions runs as the app. The second `context`
argument is Forge's `{ installContext, license? }` with no `accountId`, and
`asUser()` and `authorize()` fail as they do on Forge. See
[Who a function runs as](./api.md#who-a-function-runs-as) in the programmatic API.

`sim.invoke()`, MCP `forge_invoke`, `forge-sim invoke` and the Tools API's [`POST /api/invoke`](../local-development/dev-tools.md#http-api) name the function to call by a key. For a resolver, the key is the name passed to `resolver.define()`. For any other function it is the function's key in the manifest. That covers the pre-uninstall, custom field value, workflow, JQL and Rovo action functions in this table.

A Rovo action's inputs are checked against its manifest `inputs`, for the required flag and the type. MCP `forge_invoke` and the Tools API's `POST /api/invoke` run that check before dispatching when you pass `actionKey`. `sim.invoke` takes no `actionKey` option. In the test library, call `sim.validateActionInputs(actionKey, payload)` before `sim.invoke(functionKey, payload)`. It returns a list of errors, empty when the payload is valid.

---

## Setting context in `forge-sim dev`

`forge-sim dev` builds each module's context from these flags, with the same builder `sim.ui.render()` uses. Pass any subset.

| Flag | What it sets | Which modules it reaches |
| --- | --- | --- |
| `--issue <KEY>` | The Jira issue: `extension.issue`, `extension.project` and the flat `issueKey`, `issueId`, `projectKey` and `projectId`. From a mock route or a connected site. Otherwise the project key is taken from the issue key's prefix, so `PROJ-1` gives `PROJ`. | Modules that render on an issue: issue panels, contexts, glances, activity, actions and custom fields |
| `--project <KEY>` | The Jira project: `extension.project` and the flat `projectKey` and `projectId`. From a mock route or a connected site when one answers. | Project pages and project settings pages |
| `--content <ID>` | The Confluence content: `extension.content`, `extension.space` and the flat `contentId` and `spaceKey`. From a mock route or a connected site. | Confluence content and space modules, macros among them |
| `--space <KEY>` | With `--content`, the space to use when the content can't be fetched or has none. Without `--content`, the space of a space module, when there is no `--context`. The space is never fetched. | Confluence content and space modules |
| `--context '<JSON>'` | Any raw context, in the shape `sim.ui.render(key, { context })` accepts. Canonical fields such as `accountId`, `locale` and `permissions` go to the top level and everything else into `extension`. | Every module |

One session can serve several modules, so each shortcut flag reaches only the modules in its row. A space page in a session started with `--issue PROJ-42` gets the default space and no issue, and a project page beside an issue panel gets the canned `SIM` project. A global page or a dashboard gadget renders on no item, so only `--context` reaches it.

At startup, dev warns about a flag that no module of the app can use. On an app with no issue module, `--issue PROJ-1` prints `--issue PROJ-1 has no effect: no module of this app renders on an issue.` When you pass no context flags and a flag would reach one of the app's modules, dev prints a hint naming the flags it could use.

`--context` turns off the canned placements, so a project page gets no `SIM` project and a space page gets no `SIM` space. `--project`, `--issue` and `--content` still hydrate alongside `--context`. On a module that renders on an issue, an `issueKey` in the JSON hydrates like `--issue`. An `extension` key in the JSON is rejected, and JSON that does not parse stops dev with `Invalid JSON for --context`.

`--space` without `--content` sets the space only on space modules, and only when there is no `--context`. To set a space together with `--context`, put it in the JSON, for example `--context '{"space":{"key":"ENG"}}'`. On content modules, macros included, `--space` is only a hint for `--content` and adds nothing by itself.

```bash
# Render a Jira issue panel as if viewing PROJ-42
forge-sim dev --module my-panel --issue PROJ-42

# Same panel in French
forge-sim dev --module my-panel --issue PROJ-42 \
  --context '{"locale":"fr-FR"}'

# A Confluence content byline, with ENG as the space if the content can't be fetched
forge-sim dev --module byline --content 12345 --space ENG
```

When the lookup for `--issue`, `--project` or `--content` gets no answer or an error, the module gets the context built from the key alone, and dev prints a warning that names the route to mock. Offline, with nothing mocked, `--issue PROJ-42` prints:

```
[forge-sim] ⚠️ Could not hydrate issue "PROJ-42" (Jira returned 501) — using minimal context. Mock it (GET /rest/api/3/issue/PROJ-42) or connect a real site with 'forge-sim auth'.
```

A hydrated placement is fetched once per session and reused for every `getContext` and `invoke`. It is fetched again after a redeploy triggered by a save, or after a [`.forge-sim/mocks.json`](../local-development/README.md#file-based-mocks-forge-simmocksjson) reload. A mock registered any other way mid-session, for an item already hydrated, takes effect at the next of those.

When `forge-sim dev` is connected to your site, `accountId`, `cloudId` and `siteUrl` come from your account. In an offline session they are the sim defaults: `sim-user-001`, `sim-cloud-001` and `https://sim-site.atlassian.net`. [Credentials](../local-development/credentials.md#forge-sim-dev) says when dev connects and how to keep it offline.

In an offline session, the acting user picked in the gear menu overrides an `accountId` passed through `--context`. That user is `sim-user-001` until you pick a seeded user there, which is how you act as someone else offline. In a connected session, a `--context` `accountId` holds until you pick a user in the gear menu.

The page sets `theme`, so a `theme` in `--context` is replaced. See [Theme and color mode](#theme-and-color-mode).

In the test library and over MCP, `sim.ui.render()` and `forge_ui_render` take the same options under the names in [Hydrated contexts](#hydrated-contexts-the-shorthand-keys), and also `extension` and `macroConfig`, which have no dev flag. A render names its module, so a shortcut applies to that module whatever it renders on. The CLI daemon's [`forge-sim render`](./cli.md#forge-sim-render) takes `--issue`, `--content`, `--space` and `--context` the same way, and has no `--project`.
