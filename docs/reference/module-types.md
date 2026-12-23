# Module Types

Each Forge module type has one descriptor in `src/module-types/`. It says what forge-sim does with a module of that type: what the parser splits out of it, which product object it renders on, what its frames are handed, and what a frame's `view.submit()` persists. The parser, the context builder, the headless UI host, the dev server and the dev command read the registry. Apart from the functions the parser registers by type and the macro-only `macroConfig` render option, none of them keeps a module-type rule of its own.

This page and the file headers under `src/module-types/` point at each other. When one changes, change the other.

---

## Why a registry

A Forge module type is a bundle of platform facts. A custom field is one manifest module with `view` and `edit` entry points. Each is handed `entryPoint`, `fieldId`, `fieldType`, `fieldValue`, `renderContext` and `experience` on top of the issue it renders on, and Jira stores what the edit frame submits as the value. A macro has a `config` entry point, and Confluence stores what it submits as the configuration. A dashboard gadget has an `edit` entry point and a `gadgetConfiguration`. The registry keeps each type's facts in one descriptor that every consumer reads.

The registry follows the pattern of the bridge command registry (`src/bridge/protocol/commands.ts`) and the backend seam registry (`src/runtime/seam-registry.ts`). The facts live in one place, and a contract test re-derives the upstream list from the installed package and fails CI when the two drift apart. Here the upstream list is the module catalogue in `@forge/manifest`'s schema.

The contract test cannot check the values. The keys a frame is handed are described only in prose on the Atlassian reference pages, so every descriptor is written by hand from its `doc` page.

---

## The shape

```typescript no-check
interface ModuleTypeDescriptor {
  type: string;                          // 'jira:customFieldType'
  label: string;                         // 'Custom Field'
  doc: string;                           // the Atlassian reference page
  placement: 'issue' | 'project' | 'content' | 'space' | 'none';
  main?: { role: EntryPointName; suffix: string | null };
  entryPoints?: Array<{
    name: EntryPointName;                // 'view' | 'edit' | 'config' | 'create' | 'contextConfig'
    path: string;                        // the manifest key holding `resource`
    suffix: string;                      // '--edit'
    when?: (mod) => string | null;       // a warning means "do not register"
    fallbackToModuleResource?: boolean;  // the module's own `resource` serves it
  }>;
  omittedEntryPoints?: Partial<Record<EntryPointName, string>>;
  parse?: (mod) => Partial<ManifestUIModule>;
  lint?: (mod) => ManifestWarning[];
  describe?: (frame: FrameInput) => Record<string, unknown>;
  hostState?: {
    key: string;                         // 'fieldValue' | 'config' | ...
    writtenBy: EntryPointName;           // 'edit' | 'config'
    scope: (extension) => string;        // the issue key, the gadget id, ''
    fromSubmit: (payload) => unknown;    // identity, or the `config` unwrap
    check?: (payload) => string | null;  // a warning about a payload the docs limit
  };
}
```

The types are in `src/module-types/types.ts`. `type`, `label`, `doc`, `placement`, `main` and `omittedEntryPoints` are plain data, and so is `entryPoints` apart from its optional `when`. `parse`, `lint` and `describe` are small pure functions, as are `when` and the `scope`, `fromSubmit` and `check` inside `hostState`.

### Field by field

**`type`** is the manifest module type and the registry key. Every consumer looks a module up by its type. The contract test matches the set of keys against the module types in the installed schema.

**`label`** is how the dev chrome and the docs name the family. It is the badge on a combined dev page and the row in the module index.

**`doc`** is the Atlassian reference page that every key a frame gets is taken from. No runtime code reads it, and the contract test only checks that it is a Forge page on developer.atlassian.com.

**`placement`** names what a module of the type renders on: an issue, a project, Confluence content, a space, or `none`. It decides four things. A render with no options gets a canned default from it, so project types get the `SIM` project and space types the `SIM` space. A loose `issueKey` inside the `context` option hydrates the issue only on issue-placed types. The `forge-sim dev` startup hint suggests the flag that matches it. Under `forge-sim dev`, it also decides which session flags reach the module (`renderOptionsForPlacement()` in `src/context.ts`), and so whether the startup warning calls a flag unused.

The hydrators are code in `src/context.ts`. The shortcut key the caller passes picks which one runs, on any module type, as [module contexts](./module-contexts.md#hydrated-contexts-the-shorthand-keys) describes. The keys are checked in the order `issueKey`, `contentId`, `projectKey`. `spaceKey` supplies the space for a `contentId` when the content lookup returns no space or fails, and names the default space of a space-placed type. Otherwise it is ignored.

**`main`** describes the module's own top-level `resource`, when it is a frame. `role` is what the frame reports as its entry point. `suffix` is the addressing suffix the main frame takes once the module is split into several frames, or `null` to keep the manifest key for it. A macro's main resource is its view, and becomes `<key>--view` when a config resource is present. A dashboard gadget's does the same when `edit.resource` is present. Custom fields and workflow rules have no main resource.

**`entryPoints`** lists the nested entry points in declaration order, which is also the tab order on the combined dev page. For each one, the parser reads the nested object at `path` and registers a frame keyed by the manifest key plus `suffix`. The frame carries `resource`, `render` and `experience` from the nested object, with the manifest key and the entry point name stamped onto it. `when` returns a warning when the entry point must not be registered even though the manifest names a resource for it. The read-only custom field rule lives there. `fallbackToModuleResource` lets a legacy top-level `resource` serve the entry point when the nested object names none.

A frame's `render` is the flag written beside the resource it uses. An entry point that names its own resource is UI Kit only when it says `render: native` itself, as Forge's module pages show. A frame served by the module's own resource carries the module's flag. The flag matters under manual packaging (`bundler: manual@2026`). There the resource is prebuilt, so the sim cannot tell from its source what it is, and `render` alone decides whether a frame runs as UI Kit or is served as a Custom UI page. The decision is per frame, so one resource can serve a UI Kit frame and a Custom UI one.

**`omittedEntryPoints`** names entry points the schema declares for the type that the sim does not model yet, each with a reason. The contract test requires every schema entry point of a described type to be in `entryPoints` or here.

**`parse`** copies the type-specific manifest flags that the other hooks need onto every frame of the module. Examples are a field's data type and `readOnly`, a macro's inline-config marker and a gadget's `refreshable: false`. Apart from the entry points, it is the only place the parser learns anything about a type. The parser registers a module's functions itself, such as a field's value function or a workflow rule's function, because function kinds belong to the function registry.

**`lint`** returns parse-time advisories about the module's entry points: a custom field resource with no `experience` list, a macro using inline config, a gadget in the UI Kit 1 `function:` shape.

**`describe`** fills the keys the platform hands a frame, for keys still unset. The context builder calls it last, after it has hydrated the placement, filled in the loose `context` fields and moved the canonical fields to the top level. It applies the result with `fillDefaults()` in `registry.ts`, where the caller's keys win, so an explicit `context: { fieldValue: 87 }` still beats it. Where the extension and the result both hold an object under a key, the result fills the sub-keys the extension's object lacks, one level down. That is how a hydrated `content` gains a context menu's `subtype`, and how a caller's `macro: { body }` keeps the editor flags. The type's host-state key is exempt from this. A configuration or field value the caller passed is used whole and is not topped up from the stored one.

`describe` must be pure and deterministic. Ids are a hash of the manifest key, so they are the same on every render. One value breaks the rule. The sample `fieldValue` of a `date` or `datetime` custom field with nothing stored is the current date or time. `describe` returns only the keys it sets. Its input, `FrameInput`, carries the sub-module, the reported module key, the entry point, the manifest, the environment id, the site URL for a `location`, the extension so far, and the stored host-state value for the frame's scope.

**`hostState`** says what a frame's `view.submit()` persists and how the next render reads it back. `key` is where the value reappears in the extension. `writtenBy` names the entry point whose submit is a store write. A submit from any other frame stays an event. `scope` turns the frame's extension into the instance the value belongs to: the issue key for a field, the gadget id for a gadget, and `''` for a macro, since macro instances are not modelled. `scope` is given the extension with the type's own `describe` defaults already in (`describeFrameWithState()` in `registry.ts`). That way a scope key the type sets itself, like a gadget's id, names the same instance on a render and on the submit that follows. `fromSubmit` maps the submitted payload to the stored value: identity for a field, the `config` unwrap for a macro's `view.submit({ config, body, keepEditing })`, and the submitted fields for a gadget. `check` returns a warning about a payload whose limits the reference page documents, such as a gadget's `refresh`, which must be a positive integer. The submit is stored either way, and the host logs the warning.

### Known-bare types

`src/module-types/descriptors/known-bare.ts` lists the UI module types that render with `extension: { type }` only, each with a reason. They are the pages the platform hands nothing extra, the background scripts that share their host module's context, and the types whose documented extension data is not modelled yet. Among the last group are Dashboards widgets, the JSM queue page, the Bitbucket modules outside a pull request and the Compass modules. A frame of a known-bare type gets what [Everything else](./module-contexts.md#everything-else) describes. To give it the documented shape, pass that shape through the `extension` render option.

---

## Who reads it

| Consumer | What it takes from the registry |
| --- | --- |
| `src/manifest.ts` (parser) | `splitModule()` turns a module whose type has `main` or `entryPoints` into frames and warnings. The parser pushes them and registers the module's functions. Types without either go through the generic branch unchanged. |
| `src/context.ts` (context builder) | `placement` picks the canned default and whether `context: { issueKey }` hydrates an issue. Through `renderOptionsForPlacement()`, it also decides which `forge-sim dev` session flags reach the module. `describe` fills the frame's keys in step 4 of the [merge order](./module-contexts.md#how-context-is-built-in-forge-sim), reading the stored host-state value through `sim.ui.getHostState()`. |
| `src/ui/simulator-ui.ts` (headless host) | One `HostStateStore` for every kind. A frame's `view.submit()` goes through `recordSubmit()`, which consults `hostState`. `setFieldValue`, `getFieldValue`, `setMacroConfig` and `getMacroConfig` are typed wrappers over `setHostState` and `getHostState`. `refreshGadget()` runs the gadget descriptor's refresh plan. |
| `src/dev-server.ts` | `getContext` and `invoke` build the requested frame's context with `buildForgeContext`, as a headless render does, the stored host-state value included. `viewSubmit` writes the same store through `sim.ui.recordFrameSubmit()` and broadcasts `hostStateUpdate { moduleKey, key, value }` to the pages showing the module. `gadgetRefresh` pushes the refresh plan to every frame. |
| `src/dev-command.ts` | `computeModulePageGroups()` collapses a split module's frames into one combined page: the badge is `label`, the tab order is `frameOrder()`, and the Save button drives the frame `hostState.writtenBy` names. |
| `renderer/src/ForgeSimModulePage.tsx` | Takes `badge`, `submitMode` and `moduleType` as props and reloads the view on `hostStateUpdate`. Only the colours live there. |

A frame is rendered, served and named over MCP by its suffixed key (`priority-score--edit`), and reports the manifest key as `context.moduleKey`.

---

## Splitting

`splitModule(descriptor, type, rawModule)` in `src/module-types/split.ts`:

1. For each entry point in `entryPoints`, read `rawModule[path]`. The entry point is present when that value is an object with a string `resource`. With `fallbackToModuleResource`, a string `resource` on the module itself also makes it present. If `when` returns a warning, record it and skip the entry point.
2. If the type has a `main` and the module has a `resource`, emit the module's own frame. With no entry point present, that is the flat module: the key, with no `viewMode` and no `manifestKey`. Otherwise it is the main frame under `main.suffix`, or under the manifest key when the suffix is `null`.
3. Emit one frame per present entry point, keyed manifest key plus suffix, with `manifestKey`, `viewMode`, `resource`, `render`, `experience`, `icon` (the entry point's, else the module's) and the `parse` flags.
4. Append the `lint` warnings.

Frame titles are the module's title plus ` (View)`, ` (Edit)`, ` (Config)`, ` (Create)`. A `title: { i18n }` keeps its translation key on every frame, and the deployer resolves it to the default locale's value with the suffix kept.

---

## Host state

`HostStateStore` (`src/module-types/host-state.ts`) holds what frames submitted and the host keeps, keyed by manifest module key and scope. `recordSubmit(store, module, payload, extension)` applies a frame's submit when its type's `hostState.writtenBy` is the frame's entry point, and returns what it stored.

The same store serves every channel. Headless, the UI host records every `view.submit()` through it. Under `forge-sim dev`, the dev server writes it from `viewSubmit` and reads it when a frame asks for its context. Over MCP, `forge_ui_render` goes through the headless host. The `sim.ui` accessors are typed wrappers over `getHostState` and `setHostState`.

The order a render reads a value in, the accessors and how long a value is kept are user-facing, and [Stored values](./module-contexts.md#stored-values) on the module contexts page describes them. A new type with `hostState` follows that order when its `describe` returns the `stored` value under the `hostState` key and the type's default when nothing is stored, as the custom field, macro and gadget descriptors do. `fillDefaults()` then lets a key the caller passed win. Add the type's row to the table on that page.

---

## A frame's context under `forge-sim dev`

For each `getContext` and each `invoke`, the dev server builds a context for the module the request names. It uses `buildForgeContext`, the builder a headless render uses. The context gets the type's placement and `describe` defaults, then the value a frame submitted for the module, read from the same host-state store. Each module's context is built on its own, so one module's field id, sample value, entry point or issue never reaches another. `renderOptionsForPlacement()` narrows the session's flags per module type. `--issue` reaches the types whose `placement` is `issue`, `--project` the `project` ones, `--content` and `--space` the `content` and `space` ones, and `--context` every module. See [Setting context in `forge-sim dev`](./module-contexts.md#setting-context-in-forge-sim-dev). A request naming a key the manifest does not have gets the context built at startup for the module `--module` names, or for the first module when the flag is not given.

---

## The contract test

`src/__tests__/module-type-registry.test.ts` walks the installed `@forge/manifest` schema and asserts:

- every non-Connect module type whose items carry a `resource`, at the top level or inside an entry point, is described or known-bare;
- every entry point the schema declares for a described type is in `entryPoints` or `omittedEntryPoints`, and every declared entry point exists in the schema;
- a `main` is declared only when the schema has a top-level `resource`, and a top-level `resource` on a type with entry points is served by some frame;
- no descriptor or known-bare entry names a type the schema does not have, and no type is in both lists;
- frame suffixes are unique per type, `hostState.writtenBy` names a frame, and every `doc` is an Atlassian page.

A `@forge/manifest` bump that adds a module type or an entry point fails here until the registry says what the sim does with it. `src/__tests__/module-types.test.ts` covers the behaviour through the consumers.

---

## Adding a module type

1. Read the type's reference page under the [module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/). Note its entry points, its extension data table and what a submit from each entry point does.
2. Write a descriptor file under `src/module-types/descriptors/` and add it to `MODULE_TYPE_DESCRIPTORS` in `registry.ts`. Remove the type from `known-bare.ts` if it was there. A new custom field type (label `'Custom Field'`) also goes in `CUSTOM_FIELD_MODULE_TYPES` in `src/manifest.ts`, which the contract test compares with the registry.
3. Every key `describe` writes must be on the `doc` page. Derive ids by hashing the manifest key, as `customFieldId` does.
4. For a type with `entryPoints`, add a module of that type to the `MANIFEST` fixture in `src/__tests__/manual-packaging-entry-points.test.ts`, and each frame it produces to that file's `FRAMES` list. That suite fails until the fixture names every entry point the registry models and the parser produces exactly the `FRAMES` keys.
5. Run the contract test, then the type's own test under `src/__tests__/`, then the full suite.
6. Add the type's row to [module contexts](./module-contexts.md) and [module support](./module-support.md).

A host action a type needs beyond the registry is an explicit `sim.ui` method, because it is something a test does rather than a fact about the type. The descriptor still decides what the action does to which frame. `sim.ui.refreshGadget()` and the dev server's `gadgetRefresh` both run `planGadgetRefresh()` from the gadget descriptor.

---

## Dashboard gadgets

`src/module-types/descriptors/gadget.ts`, from the [dashboard gadget reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/).

| Fact | In the sim |
| --- | --- |
| Entry points | The module's `resource` is the view, `edit.resource` the edit view. With an edit view the frames are `<key>--view` and `<key>--edit`. Without one the gadget keeps its flat key. Both may name the same resource. |
| `entryPoint` | `'edit'` on the edit frame, absent on the view. The gadget page only shows `context.extension.entryPoint === 'edit'`. The page of its successor, the dashboard widget, says the key is "empty or omitted for the default view". |
| `dashboard.id`, `gadget.id` | One simulated dashboard (`SIM_DASHBOARD_ID`) and an id hashed from the manifest key (`gadgetId()`), both overridable through `context`. |
| `gadgetConfiguration` | `{}` until an edit frame submits. The edit frame's `view.submit(fields)` stores the fields, `refresh` included, under the frame's `gadget.id`. The page does not say whether Jira keeps `refresh` inside the configuration, or what an unconfigured gadget sees. |
| `refresh` | Flagged with a warning when it is not a positive integer. No timer runs off it. |
| `refreshable: false` | Read by `parse`. It decides what a refresh does. |

`planGadgetRefresh(manifest, initiator?)` plans a refresh. With an `initiator` it is that gadget's own button, and without one the dashboard's. The plan names the view frames to reload, the event to send (`{ origin: 'gadget', gadgetId }`, `{ origin: 'dashboard' }` or none) and the frames that receive it. A frame the plan reloads is left out of the event's audience. What each button does to each kind of gadget is a user-facing rule, and [Refreshing a gadget](./module-contexts.md#refreshing-a-gadget) on the module contexts page has the table.

Headless, `sim.ui.refreshGadget(key?)` re-renders the reloaded frames and delivers the event to the listeners the other rendered gadget frames registered through `events.on()`, one frame at a time. Under `forge-sim dev`, the gear menu's two refresh buttons send `gadgetRefresh`. The dev server pushes the plan to every frame, and each frame's bridge reloads or dispatches the event.
