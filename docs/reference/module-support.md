# Forge Module Support Matrix

This page lists Forge module types and how far forge-sim supports each one.

## Legend

| Level | Meaning |
|-------|---------|
| ✅ Full | Manifest parsed, UI rendered or function invocable, context hydrated |
| ⚠️ Partial | Parsed and usable, but some features are missing or the module-specific context is sample values (noted) |
| 🔇 Stub | Runs without crashing. The bridge answers the module's API inertly, but nothing is simulated |
| ❌ None | Not simulated. The module deploys, but forge-sim does not act on it. Any function it names loads, but nothing calls it the way the product would |

## Execution Patterns

Most Forge modules fall into one of these patterns. The platform modules `function`, `endpoint` and `preUninstall` fit none of them, and their rows under Platform Modules say how forge-sim handles them.

| Pattern | Description | How forge-sim handles it |
|---------|-------------|------------------------|
| **UI + Resolver** | Has `resource:`, `render: native`, and `resolver.function` or `resolver.endpoint`. `@forge/react` renders UI Kit components in the frontend. | ✅ The app is deployed, its UI produces a ForgeDoc tree, and the renderer draws it with Atlaskit |
| **UI + Custom UI** | Has `resource:` pointing to static HTML, JS and CSS, with no `render: native`. Runs in an iframe and calls the product through `@forge/bridge`. | ✅ Vite serves the resource directory, and forge-sim's bridge host answers `@forge/bridge` calls |
| **UI + Proxy** | Custom UI that your own dev server and bundler serve during development. Run it with `forge-sim dev --proxy <url>` | ✅ forge-sim reverse-proxies your dev server and injects the bridge script |
| **Function (trigger)** | `trigger` module with `function:` and `events:[]`. Called as `(event, context)` | ✅ Fired on demand from the test library, MCP or the CLI |
| **Function (consumer)** | `consumer` module with `function:` and `queue:`. Called as `(event, context)` | ✅ Wired to the simulated queue |
| **Function (scheduled)** | `scheduledTrigger` with `function:` and `interval:` (for example `interval: hour`). Called as `(request, context)` | ✅ Fired on demand from the test library, MCP or the CLI |
| **Function (web trigger)** | `webtrigger` with `function:`. Called as `(request, context)` and returns `{ statusCode, headers, body }` | ✅ HTTP endpoints at `/__trigger/<key>` under `forge-sim dev`, with request and response mapping |
| **Config-only** | A manifest declaration with no function or resource. It declares metadata for the Forge platform. | N/A. Nothing to simulate |
| **Host-driven** | Has a `function:` that only the host product calls, and forge-sim has no function kind for it. Merge checks, dynamic pipelines providers, Compass data providers and automation rules are in this group | ❌ The function loads, but forge-sim never calls it the way the product would. `sim.invoke()` reaches it only with the resolver `{ payload, context }` convention. Deploy prints a deprecated UI Kit 1 warning for the module, which does not apply to it. JQL, workflow, custom field value and pre-uninstall functions are outside this group. See their rows |
| **Nested UI** | Has entry points such as `view.resource`, `edit.resource` or `config.resource`, beside or instead of a top-level `resource:` | ✅ Custom fields, dashboard gadgets, macros and workflow rules split each entry point into its own `<key>--<entry>` sub-module. A Rovo action's `config.resource` renders under the action key. forge-sim ignores nested resources on other module types |

---

## Manual Packaging (`bundler: manual@2026`)

Apps that use [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) work with every pattern above and need no forge-sim-specific setup. forge-sim loads the packaged code as it is. [Manual packaging](../local-development/manual-packaging.md) covers running such an app, and the [architecture doc](./architecture.md#manual-packaging-no-bundling-at-all) explains how.

| Manifest shape | Level | Notes |
|---------------|-------|-------|
| `app.package.bundler: manual@2026` and `path` | ✅ Full | Handlers resolve only inside the package path. CommonJS output, `__dirname` data reads and `.wasm` imports work. A `.wasm` import needs Node 22.19 or later, or 24.5 or later. On an older Node, start it with `--experimental-wasm-modules`. `.mjs` handlers are rejected, as Forge lint rejects them |
| `app.package.extraFiles` | ⚠️ Partial | The globs are validated and must match. They have no runtime effect, because the files are already on disk in forge-sim |
| `app.package.bundler: typescript` | Deploy error | Forge rejects it too. The error message shows the `manual@2026` migration |
| Resource `bundler: manual@2026` (single entry, `index.html`) | ✅ Full | UI Kit (`render: native`) renders the prebuilt bundle headless and in dev mode. Custom UI serves the directory |
| Resource `entry:` map and `resource: <key>/<entry>` references | ✅ Full | Works with manual HTML entries and with `.jsx` source entries |
| Frontend rebuilds in dev mode | ✅ Full | Renamed hashed bundles are re-resolved from the entry HTML on change |
| Bundled `@forge/react` version skew | ⚠️ Warn | The reconcile protocol major is checked at runtime. A deploy-time advisory reads the app's package.json |

---

## Platform Modules (Product-Agnostic)

| Module Key | Pattern | Level | Notes |
|------------|---------|-------|-------|
| `function` | — | ✅ Full | Loaded, registered and invocable |
| `consumer` | Function (consumer) | ✅ Full | Wired to queues. Called as `(event, context)` |
| `trigger` | Function (trigger) | ✅ Full | Registered by event name. Fire it with `sim.fireTrigger(event, payload)`, the MCP tool `forge_fire_trigger` or `forge-sim trigger <event>` |
| `scheduledTrigger` | Function (scheduled) | ✅ Full | Called as `(request, context)`. `request` is `{ context: { cloudId, moduleKey }, contextToken }`. `context` is `{ installContext }`, plus `license` when one is set. There is no user. Fires once on every deploy: `sim.deploy()`, MCP, the CLI, the first deploy of `forge-sim dev` and a deploy through its [Tools API](../local-development/dev-tools.md#http-api), but not a dev reload. Pass `{ fireScheduledTriggers: false }` to `sim.deploy()` to skip that. MCP, the CLI and `forge-sim dev` have no option to skip it. Fire one on demand with `sim.fireScheduledTrigger(key)`, the MCP tool `forge_fire_scheduled_trigger` or `forge-sim scheduled <key>` |
| `webtrigger` | Function (web trigger) | ✅ Full | Under `forge-sim dev`, served over HTTP at the URL `webTrigger.getUrl()` returns (`/x1/<id>`, or `/public/<id>` for v2) and at `/__trigger/<key>`. Headers and query parameters arrive as multi-value maps, and CORS is supported. Headless, fire it with `sim.fireWebTrigger(key)`, the MCP tool `forge_fire_web_trigger` or `forge-sim webtrigger <key>`. |
| `endpoint` | — | ✅ Full | Parsed, used for Forge Remotes endpoint resolution |
| `preUninstall` | — | ⚠️ Partial | forge-sim has no uninstall step, so call the function with `sim.invoke()`. It gets `(payload, context)`, runs as the app with no user, and has a 55 s budget |

The declaration modules `sql`, `objectStore` and `event` have no function or resource, and forge-sim accepts them. A published app event takes its `name` from its `event` module. Object Store calls draw a warning when the manifest has no `objectStore` module.

---

## Jira Modules

### Standard UI Modules

These all follow the UI + Resolver or UI + Custom UI pattern. They have `resource:`, optional `resolver:`, and render in the browser.

The five issue modules get the issue context shown below when you name an issue, with the `issueKey` render option or `forge-sim dev --issue KEY`. forge-sim reads the issue through the product API, so it needs a mock route for it or a connected site. Without either, the context is only `issue: { key }, project: { key }`. Rendered with no issue key, these modules get `extension: { type }` only.

| Module Key | Level | Context | Notes |
|------------|-------|---------|-------|
| `jira:issuePanel` | ✅ Full | `issue: { key, id, type, typeId }, project: { key, id }` | Hydrated from the issue you name |
| `jira:issueActivity` | ✅ Full | Issue context | Same as issuePanel |
| `jira:issueContext` | ✅ Full | Issue context | Same as issuePanel |
| `jira:issueGlance` | ✅ Full | Issue context | Same as issuePanel |
| `jira:issueAction` | ✅ Full | Issue context | Jira shows it in a modal. forge-sim renders it as a panel. |
| `jira:globalPage` | ✅ Full | `{ type }` | Full-page module. `view.createHistory()` works for routing. |
| `jira:projectPage` | ✅ Full | `project: { key, id }` | Project-scoped page |
| `jira:adminPage` | ✅ Full | `{ type }` | Admin settings page |
| `jira:projectSettingsPage` | ✅ Full | `project: { key, id }` | Same project context as `jira:projectPage`. No settings-specific subfields. |
| `jira:personalSettingsPage` | ⚠️ Partial | `{ type }` | Parsed as UI module. No user-settings-specific context. (Preview) |
| `jira:dashboardGadget` | ✅ Full | `gadgetConfiguration`, `dashboard.id`, `gadget.id`; `entryPoint: 'edit'` on the edit view | With `edit.resource`, the gadget is split into `<key>--view` and `<key>--edit`. What the edit view passes to `view.submit()` becomes the configuration. `sim.ui.refreshGadget()` reloads the gadget, or sends `JIRA_DASHBOARD_GADGET_REFRESH` when the gadget has `refreshable: false`. There is no auto-refresh timer and no `location`. See [module contexts](./module-contexts.md#dashboard-gadgets). |
| `jira:issueNavigatorAction` | ⚠️ Partial | `{ type }` | Parsed as UI module. No issue-navigator-specific context. (Preview) |
| `jira:backlogAction` | ⚠️ Partial | `{ type }` | Parsed as UI module. No backlog-specific context. (Preview) |
| `jira:boardAction` | ⚠️ Partial | `{ type }` | Parsed as UI module. No board-specific context. (Preview) |
| `jira:sprintAction` | ⚠️ Partial | `{ type }` | Parsed as UI module. No sprint-specific context. (Preview) |
| `jira:command` | ⚠️ Partial | `{ type }` | Command palette item. A command with `target.resource` is parsed as a UI module. A command with `target.page` is not rendered. The deploy log names the module it opens. The command palette itself is not simulated. (Preview) |

### Background Scripts

| Module Key | Level | Notes |
|------------|-------|-------|
| `jira:issueViewBackgroundScript` | ✅ Full | Has no row of its own in the module index. It appears as a checkbox, ticked by default, on the row of each compatible UI module. Opening that module with the checkbox ticked loads the script in a hidden iframe beside it. A background script with no compatible UI module in the app is listed as plain text under "Background Scripts (no matching UI module)". Events between the frames are relayed by postMessage through the host page. Compatible with: issuePanel, issueContext, issueGlance, issueActivity, issueAction. |
| `jira:dashboardBackgroundScript` | ✅ Full | Same pattern. Compatible with: dashboardGadget. The module index offers the checkbox only for gadgets without an `edit` entry point. A gadget with `edit.resource` is listed as a combined View/Edit row with no checkbox, so the module index cannot load the background script with it. |
| `jira:globalBackgroundScript` | ✅ Full | Same pattern. Where it attaches depends on its `experience` list, which needs at least one value. `issue-view` covers the issue panel, context, glance, activity and action modules. `dashboard` covers dashboard gadgets. `board` covers board and backlog actions. `all` covers those plus the global, project, project settings and admin pages. (Preview) |

### Custom Fields

| Module Key | Level | Notes |
|------------|-------|-------|
| `jira:customField` | ✅ Full | The `view.resource` and `edit.resource` entry points become two sub-modules, `<key>--view` and `<key>--edit`. The module index shows them as one row, marked `view + edit`, which opens a combined page with View and Edit tabs. Each renders with the context Jira hands that entry point: `moduleKey` (the manifest key), `extension.entryPoint`, a stable `fieldId`, the field type's ARI as `fieldType`, `renderContext` and `experience` from the entry point's list, and a `fieldValue` of the declared data type (number, string, user, group, date, datetime or object). The value an edit frame passes to `view.submit(value)` is stored per field and issue. The next render of either entry point reports it, and `sim.ui.getFieldValue` returns it. A `readOnly: true` field gets no edit sub-module, and an `edit` resource on it draws a warning. The value function is registered as a custom-field value function. Call it with `sim.invoke(functionKey, payload)` or `forge_invoke`. It receives `(payload, context)` and runs as the app with no user. Rendering the field does not call it. Formatter expressions, `edit.validation.expression` and search suggestions are not evaluated, so a value that a validation expression would reject in production saves normally in forge-sim. To get the same behaviour in both, validate in the app with `CustomFieldEdit`. The bulk-edit, transition and portal keys are not modelled. |
| `jira:customFieldType` | ✅ Full | Same treatment as `jira:customField`, including sub-modules, entry-point context, the submitted-value store and the value function. Schema validation is not enforced locally. The `contextConfig` entry point is not modelled. |

### Data / Logic Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `jira:jqlFunction` | ⚠️ Partial | Declared with `function:` (or `endpoint:` for a remote), plus `name`, `arguments`, `types` and `operators`. forge-sim registers the `function:`, so you can call it with `sim.invoke(functionKey, payload)` or `forge_invoke`. It is called as `(payload, context)`, runs as the app with no user, and has a 25 s budget. No JQL search ever calls it, so you pass the payload yourself. |
| `jira:entityProperty` | ❌ None | Declares the entity properties Jira indexes for JQL. It has no function or resource, so there is nothing to simulate. |
| `jira:globalPermission` | ❌ None | Declares `name`, `description`, `anonymousAllowed` and optional `defaultGrants`. It has no function or resource, so there is nothing to simulate. |
| `jira:projectPermission` | ❌ None | Declares `name`, `description` and optional `category`. It has no function or resource, so there is nothing to simulate. |
| `jira:timeTrackingProvider` | ❌ None | Replaces Jira's native time tracking. Declared with `name` and `adminPage`. It has no resource or function of its own, and forge-sim does not simulate it. (Preview) |

### Workflow Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `jira:workflowValidator` | ⚠️ Partial | The create, edit and view config UIs render. A validator declared with `function` is invocable. One declared with `expression` is not evaluated. No workflow transition is simulated, so the function runs without a simulated transition context. |
| `jira:workflowCondition` | ⚠️ Partial | The create, edit and view config UIs render. The condition's `expression` is not evaluated, and there is no function to invoke. (Preview) |
| `jira:workflowPostFunction` | ⚠️ Partial | Same as workflowValidator. (Preview) |

### UI Modifications

| Module Key | Level | Notes |
|------------|-------|-------|
| `jira:uiModifications` | 🔇 Stub | Declared with `resource`, and optionally `resolver` and `render: native`. forge-sim renders the resource as a UI module with `extension: { type }` only. The bridge answers `uiModificationsApi` from `@forge/jira-bridge` inertly. `onInit` runs against an empty form, and `onChange` never fires. Not planned. Open an issue if you need it. |

---

## Confluence Modules

### Standard UI Modules

The content modules `confluence:contentAction`, `confluence:contentBylineItem`, `confluence:contextMenu` and `macro` get content and space context when you name a content item, with the `contentId` render option or `forge-sim dev --content ID`. forge-sim reads the content through the product API, so it needs a mock route for it or a connected site. Without either, the context is only `content: { id }`, plus `space: { key }` when you also pass a space key. With no content id, they get `extension: { type }`, plus the context menu's sample keys and the macro's `config` and `macro` keys.

| Module Key | Level | Context | Notes |
|------------|-------|---------|-------|
| `confluence:globalPage` | ✅ Full | `{ type }` | Full-page Confluence module |
| `confluence:spacePage` | ✅ Full | `space: { key, id }` | Space-scoped page. The space is `SIM` unless you pass `spaceKey` or `--space`. A `context` option or `--context` turns this default off, and `spaceKey` and `--space` are then ignored. See [Confluence space modules](./module-contexts.md#confluence-space-modules). |
| `confluence:contentAction` | ✅ Full | `content: { id, type }, space: { key, id }` | More actions menu on pages and blog posts |
| `confluence:contentBylineItem` | ✅ Full | `content: { id, type }, space: { key, id }` | Content byline metadata |
| `confluence:contextMenu` | ✅ Full | `content: { id, type, subtype }, space: { key, id }, selectedText, location` | Text selection context menu. `content` and `space` are hydrated. `selectedText` and `location` are samples unless you pass them, and `content.subtype` is always `null`. |
| `macro` | ✅ Full | `content: { id, type }, space: { key, id }, config, macro` | Confluence macro. With `config: { resource: '...' }`, the module is split into view and config sub-modules, which the dev page shows as View and Config tabs. With `config: true` or `config: {}` and a form registered through `ForgeReconciler.addConfig(<Config />)`, the view and the config form are View and Config tabs in the app's own page. Either way, the submitted config is stored under the macro key, and `useConfig()` reads it from `extension.config`. |
| `confluence:spaceSettings` | ✅ Full | `space: { key, id }` | Same space context as `confluence:spacePage`. No settings-specific fields. |
| `confluence:globalSettings` | ⚠️ Partial | `{ type }` | Parsed as UI module. No global-settings-specific context. |
| `confluence:homepageFeed` | ⚠️ Partial | `{ type }` | Parsed as UI module. No homepage-specific context. |
| `confluence:pageBanner` | ⚠️ Partial | `{ type }` | Parsed as UI module. |
| `confluence:customContent` | ⚠️ Partial | `{ type }` | Parsed as UI module if it has `resource:`. Custom content type definition. |
| `confluence:attachmentAction` | ⚠️ Partial | `{ type }` | Parsed as UI module. Deploys with an "Unknown module type" warning. |

### Background Scripts

| Module Key | Level | Notes |
|------------|-------|-------|
| `confluence:backgroundScript` | ✅ Full | Same iframe and events pattern as Jira background scripts. Compatible with: globalPage, spacePage, contextMenu, contentAction, homepageFeed. A content byline item does not get the background script. |

---

## Bitbucket Modules

The Bitbucket UI modules follow the standard UI patterns. The pull request modules get a sample `repository.uuid`, `pullRequest.id` and `location`, described in [module contexts](./module-contexts.md#bitbucket-pull-request-modules). The others have no Bitbucket-specific context.

| Module Key | Level | Notes |
|------------|-------|-------|
| `bitbucket:repoCodeOverviewCard` | ⚠️ Partial | Parsed as UI module. No repo context. |
| `bitbucket:repoCodeOverviewAction` | ⚠️ Partial | Parsed as UI module. Bitbucket shows it in a modal. |
| `bitbucket:repoCodeOverviewPanel` | ⚠️ Partial | Parsed as UI module. |
| `bitbucket:repoPullRequestCard` | ⚠️ Partial | Parsed as UI module. Sample `repository.uuid`, `pullRequest.id` and `location`. |
| `bitbucket:repoPullRequestAction` | ⚠️ Partial | Parsed as UI module. Sample `repository.uuid`, `pullRequest.id` and `location`. |
| `bitbucket:repoPullRequestOverviewPanel` | ⚠️ Partial | Parsed as UI module. Sample `repository.uuid`, `pullRequest.id` and `location`. |
| `bitbucket:repoMainMenuPage` | ⚠️ Partial | Parsed as UI module. Full page. |
| `bitbucket:repoSettingsMenuPage` | ⚠️ Partial | Parsed as UI module. Settings page. |
| `bitbucket:workspaceSettingsMenuPage` | ⚠️ Partial | Parsed as UI module. |
| `bitbucket:projectSettingsMenuPage` | ⚠️ Partial | Parsed as UI module. Deploys with an "Unknown module type" warning. |
| `bitbucket:repoCodeFileViewer` | ⚠️ Partial | Parsed as UI module. Deploys with an "Unknown module type" warning. |
| `bitbucket:workspaceGlobalPage` | ⚠️ Partial | Parsed as UI module. Deploys with an "Unknown module type" warning. |
| `bitbucket:workspacePersonalSettingsPage` | ⚠️ Partial | Parsed as UI module. Deploys with an "Unknown module type" warning. |
| `bitbucket:mergeCheck` | ❌ None | Host-driven function, called during a pull request merge to pass or fail it. See the [Host-driven pattern](#execution-patterns). |
| `bitbucket:dynamicPipelinesProvider` | ❌ None | Host-driven function that generates pipeline YAML at runtime. See the [Host-driven pattern](#execution-patterns). |

---

## Compass Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `compass:adminPage` | ⚠️ Partial | Parsed as UI module. Standard admin page pattern. |
| `compass:componentPage` | ⚠️ Partial | Parsed as UI module. No component context. |
| `compass:globalPage` | ⚠️ Partial | Parsed as UI module. |
| `compass:teamPage` | ⚠️ Partial | Parsed as UI module. No team context. |
| `compass:dataProvider` | ❌ None | Host-driven function that pushes metrics and events to Compass. See the [Host-driven pattern](#execution-patterns). |

---

## Jira Service Management Modules

The JSM modules follow the standard UI patterns. The portal modules get a sample of the extension keys their reference pages list, described in [module contexts](./module-contexts.md#jira-service-management-portal-modules). The portal around them is not rendered.

| Module Key | Level | Notes |
|------------|-------|-------|
| `jiraServiceManagement:assetsImportType` | ⚠️ Partial | Modal for configuring asset imports. Parsed as UI module when it has a `resource`. The import functions `startImport`, `stopImport`, `importStatus` and `onDeleteImport` are never called. |
| `jiraServiceManagement:organizationPanel` | ⚠️ Partial | Parsed as UI module. No org context. |
| `jiraServiceManagement:portalFooter` | ⚠️ Partial | Parsed as UI module. Sample `page` (`'view_request'` unless you pass one), `portal.id`, `request.typeId`, `request.key` and `location`. The `page` decides which of the portal and request keys are present. |
| `jiraServiceManagement:portalHeader` | ⚠️ Partial | Parsed as UI module. Sample `page` (`'view_request'` unless you pass one), `portal.id`, `request.typeId`, `request.key` and `location`. The `page` decides which of the portal and request keys are present. |
| `jiraServiceManagement:portalProfilePanel` | ⚠️ Partial | Parsed as UI module. Sample `page` and `location`. |
| `jiraServiceManagement:portalRequestCreatePropertyPanel` | ⚠️ Partial | Parsed as UI module. Sample `portal.id`, `request.typeId` and `location`. There is no `request.key`, since the request does not exist yet. Saving data as request properties is not simulated. |
| `jiraServiceManagement:portalRequestDetail` | ⚠️ Partial | Parsed as UI module. Sample `portal.id`, `request.typeId`, `request.key` and `location`. There is no `request.property`. |
| `jiraServiceManagement:portalRequestDetailPanel` | ⚠️ Partial | Parsed as UI module. Side panel. Sample `portal.id`, `request.typeId`, `request.key` and `location`. |
| `jiraServiceManagement:portalRequestViewAction` | ⚠️ Partial | Parsed as UI module. Sample `portal.id`, `request.typeId`, `request.key` and `location`. |
| `jiraServiceManagement:portalSubheader` | ⚠️ Partial | Parsed as UI module. Sample `page` (`'view_request'` unless you pass one), `portal.id`, `request.typeId`, `request.key` and `location`. The `page` decides which of the portal and request keys are present. |
| `jiraServiceManagement:portalUserMenuAction` | ⚠️ Partial | Parsed as UI module. Sample `location`. |
| `jiraServiceManagement:queuePage` | ⚠️ Partial | Parsed as UI module. Queue management page. |

---

## Rovo Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `rovo:agent` | ❌ None | Defines an AI agent with a prompt, conversation starters and action references. It has no function. Simulating it would need an LLM integration. |
| `action` | ✅ Full | Call the function with `sim.invoke(functionKey, payload)` or the MCP `forge_invoke` tool, where `functionKey` is the action's function. Passing `actionKey` to `forge_invoke` checks the payload's required fields and basic types against the manifest's `inputs`. `sim.invoke()` does not validate, and outputs are never checked. A `config` resource renders as a plain module, with no action context. |

---

## Automation Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `automation:condition` | ❌ None | Jira and Confluence automation rule condition. Host-driven function. See the [Host-driven pattern](#execution-patterns). Deploy also prints an "Unknown module type" warning. |
| `automation:action` | ❌ None | Automation rule action. Host-driven function. See the [Host-driven pattern](#execution-patterns). Deploy also prints an "Unknown module type" warning. |
| `automation:i18n` | ❌ None | Carries translation files for automation rules in its `resource`. forge-sim does not use them. Deploy prints an "Unknown module type" warning and lists the module as a UI module, which it is not. |

---

## Teamwork Graph Modules

| Module Key | Level | Notes |
|------------|-------|-------|
| `graph:connector` | ❌ None | Has no top-level function or resource. It names its functions in `datasource.onConnectionChange` (required), `datasource.formConfiguration.validateConnection` and `orchestration.taskRunner`. forge-sim accepts the module, but nothing calls those functions the way Teamwork Graph would. `sim.invoke()` reaches them only with the resolver `{ payload, context }` convention. |

---

## Other UI Modules

Each of these module types deploys with an "Unknown module type" warning. Those with a `resource` are parsed as UI modules and rendered with `extension: { type }` only.

| Module Key | Level | Notes |
|------------|-------|-------|
| `global:fullPage` | ⚠️ Partial | Parsed as UI module. |
| `global:ui` | ⚠️ Partial | Parsed as UI module. |
| `dashboards:widget` | ⚠️ Partial | Parsed as UI module. The `edit` entry point is not modelled. |
| `dashboards:filter` | ⚠️ Partial | Parsed as UI module when it has a top-level `resource`. The `edit` entry point is not modelled. |
| `dashboards:backgroundScript` | ⚠️ Partial | Parsed as UI module, not as a background script. |
| `customerServiceManagement:crmImport` | ⚠️ Partial | Parsed as UI module. |
| `customerServiceManagement:queuePage` | ⚠️ Partial | Parsed as UI module. |
| `customerServiceManagement:requestDetail` | ⚠️ Partial | Parsed as UI module. |

---

## Module Types Without Handling

forge-sim has no handling for the module types below, and they are not counted in the summary. Each deploys with an "Unknown module type" warning. One that names a top-level `function` also draws the UI Kit 1 warning described under the [Host-driven pattern](#execution-patterns), and nothing calls the function. A `fifoConsumer` is not wired to the queue. An `llm` module is not read, and `@forge/llm` works without it.

`apiRoute`, `preSuspend`, `fifoConsumer`, `workflow`, `migration`, `migration:dataResidency`, `connectToForgeMigration`, `remote`, `llm`, `confluence:contentProperty`, `jira:entityPropertySet`, `jira:actionValidator`, `bitbucket:deploymentCheck`, `automation:trigger`, `automation:branch`, `automation:attributeResolver`, `automation:template`, `automation:actionProvider`, `rovo:agentConnector`, `rovo:skill`, `rovo:mcp`, `graph:smartLink`, and the `devops:` providers (`buildInfoProvider`, `deploymentInfoProvider`, `designInfoProvider`, `featureFlagInfoProvider`, `developmentInfoProvider`, `securityInfoProvider`, `remoteLinkInfoProvider`).

---

## Summary by Level

| Level | Count | Modules |
|-------|-------|---------|
| ✅ Full | 30 | `function`, `consumer`, `trigger`, `scheduledTrigger`, `webtrigger`, `endpoint`, `action`, `jira:issuePanel`, `jira:issueActivity`, `jira:issueContext`, `jira:issueGlance`, `jira:issueAction`, `jira:globalPage`, `jira:projectPage`, `jira:projectSettingsPage`, `jira:adminPage`, `jira:dashboardGadget`, `jira:issueViewBackgroundScript`, `jira:dashboardBackgroundScript`, `jira:globalBackgroundScript`, `jira:customField`, `jira:customFieldType`, `confluence:globalPage`, `confluence:spacePage`, `confluence:contentAction`, `confluence:contentBylineItem`, `confluence:contextMenu`, `confluence:spaceSettings`, `confluence:backgroundScript`, `macro` |
| ⚠️ Partial | 53 | `preUninstall`, `jira:jqlFunction`, the Jira workflow modules, the Jira and Confluence UI modules marked Partial above, all Bitbucket UI, all Compass UI, all JSM UI, and all the Other UI Modules |
| 🔇 Stub | 1 | `jira:uiModifications` |
| ❌ None | 12 | `jira:entityProperty`, `jira:globalPermission`, `jira:projectPermission`, `jira:timeTrackingProvider`, `bitbucket:mergeCheck`, `bitbucket:dynamicPipelinesProvider`, `compass:dataProvider`, `rovo:agent`, `automation:condition`, `automation:action`, `automation:i18n`, `graph:connector` |

## Key Gaps (Ordered by Impact)

1. JQL searches never call a JQL function, so you call it with `sim.invoke()` and pass the payload yourself.
2. Bitbucket, Compass and JSM modules get little product context. The JSM portal and Bitbucket pull request modules get sample context. The JSM queue page, organization panel and assets import type, the other Bitbucket modules and the Compass modules render with `extension: { type }`.
3. `rovo:agent` is not simulated, since that would need an LLM integration. Rovo `action` modules are supported.
4. Merge checks and the other host-driven functions load, but nothing calls them the way the product would.
