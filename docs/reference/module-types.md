# Module Types

One descriptor per Forge module type, in `src/module-types/`, says what forge-sim does with a module of that type: what the parser splits out of it, which product object hydrates its context, what its frames are handed, and what a frame's `view.submit()` persists. The parser, the context builder, the headless UI host, the dev server and the dev command read the registry. None of them keeps a module-type rule of its own.

This page and the file headers under `src/module-types/` point at each other. When one changes, change the other.

---

## Why a registry

A Forge module type is a bundle of platform facts. A custom field is one manifest module with `view` and `edit` entry points, each handed `entryPoint`, `fieldId`, `fieldType`, `fieldValue`, `renderContext` and `experience` on top of the issue it renders on, and an edit frame's submit is Jira storing the value. A macro has a `config` entry point whose submit is Confluence storing the configuration. A dashboard gadget has an `edit` entry point and a `gadgetConfiguration`. Before the registry, each of those facts was a hand-written branch in the parser, a type set in the context builder, a private store in the dev server and a grouping pass in the dev command, and adding a module type meant touching all of them.

The registry follows the pattern the repo already uses for the bridge commands (`src/bridge/protocol/commands.ts`) and the backend seams (`src/runtime/seam-registry.ts`): one place for the facts, and a contract test that re-derives the upstream list from the installed package and fails CI on drift. Here the upstream list is the module catalogue in `@forge/manifest`'s schema.

What the registry does not buy is the values. The keys a frame is handed are prose on the Atlassian reference pages, not a type in any package, so every descriptor is hand-written from its `doc` page. The registry turns that into a ten-line descriptor with one citation instead of a change across ten files.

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

The types are in `src/module-types/types.ts`. Three fields are plain data, the rest are small pure functions. It is data with hooks, not a language.

### Field by field

**`type`** is the manifest module type and the registry key. Every consumer looks a module up by its type. The contract test matches the set of keys against the module types in the installed schema.

**`label`** is how the dev chrome and the docs name the family: the badge on a combined dev page, the row in the picker.

**`doc`** is the Atlassian reference page every key a frame gets is taken from. No code reads it. It is the citation the repo's rules require for behaviour taken from the docs.

**`placement`** names the hydration group and replaces the module-type sets the context builder used to keep. It decides three things: which canned default a render with no options gets (project types get the `SIM` project, space types the `SIM` space); whether a loose `issueKey` inside the `context` option smart-maps to the issue hydrator; and which `forge-sim dev` flag the startup hint suggests. The explicit shortcut keys (`issueKey`, `contentId`, `projectKey`, `spaceKey`) keep working on every type regardless of placement, as [module contexts](./module-contexts.md) promises. The hydrators themselves stay as code in `src/context.ts`, selected by placement name.

**`main`** describes the module's own top-level `resource`, when it is a frame. `role` is what the frame reports as its entry point. `suffix` is the addressing suffix the main frame takes once the module is split into several frames, or `null` to keep the manifest key for it. A macro's main resource is its view and becomes `<key>--view` when a config resource is present; a dashboard gadget's does the same when `edit.resource` is present. Custom fields and workflow rules have no main resource.

**`entryPoints`** lists the nested entry points in declaration order, and that order is the tab order on the combined dev page. For each one the parser reads the nested object at `path`, registers a frame keyed manifest key plus `suffix`, carries `resource`, `render` and `experience` from the nested object, and stamps the manifest key and the entry point name onto it. `when` returns a warning when the entry point must not be registered even though the manifest names a resource for it: the read-only custom field rule lives there. `fallbackToModuleResource` lets a legacy top-level `resource` serve the entry point when the nested object names none. A frame's `render` is the flag written beside the resource it uses: an entry point that names its own resource is UI Kit only when it says `render: native` itself, as Forge's pages show (`render: native` "on both the macro and config"; a custom field's Custom UI edit is `edit: { resource }` with no flag), and a frame served by the module's own resource carries the module's. The flag matters under manual packaging (`bundler: manual@2026`), where a prebuilt resource cannot be sniffed and `render` alone decides whether a frame runs as UI Kit or is served as a Custom UI page; the decision is per frame, so one resource can serve a UI Kit frame and a Custom UI one.

**`omittedEntryPoints`** names entry points the schema declares for the type that the sim does not model yet, each with a reason. The contract test requires every schema entry point of a described type to be in `entryPoints` or here.

**`parse`** copies the type-specific manifest flags the other hooks need onto every frame of the module: a field's data type and `readOnly`, a macro's inline-config marker, a gadget's `refreshable: false`. It is the only place the parser learns anything about a type beyond its entry points. Function registration (a field's value function, a workflow rule's function) stays in the parser, because function kinds are the function registry's business.

**`lint`** returns parse-time advisories about the module's entry points: a custom field resource with no `experience` list, a macro using inline config, a gadget in the UI Kit 1 `function:` shape.

**`describe`** fills the keys the platform hands a frame, for keys still unset. The context builder calls it last, after placement, loose context fields and canonical promotion, and applies the result with caller-wins semantics (`fillDefaults()` in `registry.ts`), so an explicit `context: { fieldValue: 87 }` still beats it. Where the extension and the result both hold an object under a key, the result fills the sub-keys the extension's object lacks, one level down: a hydrated `content` gains a context menu's `subtype`, and a caller's `macro: { body }` keeps the editor flags. The type's host-state key is exempt, since it is a value: a configuration the caller passed is never topped up from the stored one. It must be pure and deterministic: ids derive from the manifest key by hash, never from the clock. It returns only the keys it sets. Its input, `FrameInput`, carries the sub-module, the reported module key, the entry point, the manifest, the environment id, the site URL (for a `location`), the extension so far, and the stored host-state value for the frame's scope.

**`hostState`** says what a frame's `view.submit()` persists and how the next render reads it back. `key` is where the value reappears in the extension. `writtenBy` names the entry point whose submit is a store write; a submit from any other frame stays an event. `scope` turns the frame's extension into the instance the value belongs to: the issue key for a field, the gadget id for a gadget, `''` for a macro, since macro instances are not modelled. It is given the extension with the type's own `describe` defaults already in (`describeFrameWithState()` in `registry.ts`), so a scope key the type defaults itself, like a gadget's id, names the same instance on a render and on the submit that follows. `fromSubmit` maps the submitted payload to the stored value: identity for a field, the `config` unwrap for a macro's `view.submit({ config, body, keepEditing })`, the submitted fields for a gadget. `check` returns a warning about a payload the reference page documents limits for (a gadget's `refresh` must be a positive integer); the submit is stored either way and the host logs the warning.

### Known-bare types

`src/module-types/descriptors/known-bare.ts` lists the UI module types that render with `extension: { type }` only, each with a reason: the pages the platform hands nothing extra, the background scripts that share their host module's context, and the types whose documented extension data is not modelled yet (dashboards widgets, the JSM queue page, the Bitbucket modules outside a pull request, Compass modules, among others). A frame of a known-bare type gets what [Everything else](./module-contexts.md#everything-else) describes; inject the documented shape through the `extension` render option.

---

## Who reads it

| Consumer | What it takes from the registry |
| --- | --- |
| `src/manifest.ts` (parser) | `splitModule()` turns a module whose type has `main` or `entryPoints` into frames and warnings; the parser pushes them and registers the module's functions. Types without either go through the generic branch unchanged. |
| `src/context.ts` (context builder) | `placement` picks the hydrator, the canned default and the `context: { issueKey }` smart mapping; `describe` fills the frame's keys in step 4 of the merge order, reading the stored host-state value through `sim.ui.getHostState()`. `restampSubModuleContext()` re-describes a built context for another frame. |
| `src/ui/simulator-ui.ts` (headless host) | One `HostStateStore` for every kind. A frame's `view.submit()` goes through `recordSubmit()`, which consults `hostState`; `setFieldValue` / `getFieldValue` and `setMacroConfig` / `getMacroConfig` are typed wrappers over `setHostState` / `getHostState`. `refreshGadget()` runs the gadget descriptor's refresh plan. |
| `src/dev-server.ts` | `getContext` and `invoke` build the requested frame's context with `buildForgeContext`, as a headless render does, the stored host-state value included; `viewSubmit` writes the same store through `sim.ui.recordFrameSubmit()` and broadcasts `hostStateUpdate { moduleKey, key, value }` to the pages showing the module; `gadgetRefresh` pushes the refresh plan to every frame. |
| `src/dev-command.ts` | `computeModulePageGroups()` collapses a split module's frames into one combined page: the badge is `label`, the tab order is `frameOrder()`, and the Save button drives the frame `hostState.writtenBy` names. |
| `renderer/src/ForgeSimModulePage.tsx` | Takes `badge`, `submitMode` and `moduleType` as props and reloads the view on `hostStateUpdate`; only the colours live there. |

Addressing keys are unchanged: a frame is rendered, served and named over MCP by its suffixed key (`priority-score--edit`), and reports the manifest key as `context.moduleKey`.

---

## Splitting

`splitModule(descriptor, type, rawModule)` in `src/module-types/split.ts`:

1. For each entry point in `entryPoints`, read `rawModule[path]`. An object with a string `resource` (or, with `fallbackToModuleResource`, the module's own `resource`) is present. If `when` returns a warning, record it and skip the entry point.
2. If the type has a `main` and the module has a `resource`: with no entry point present, emit the flat module (the key, no `viewMode`, no `manifestKey`); otherwise emit the main frame under `main.suffix`, or the manifest key when the suffix is `null`.
3. Emit one frame per present entry point, keyed manifest key plus suffix, with `manifestKey`, `viewMode`, `resource`, `render`, `experience`, `icon` (the entry point's, else the module's) and the `parse` flags.
4. Append the `lint` warnings.

Frame titles are the module's title plus ` (View)`, ` (Edit)`, ` (Config)`, ` (Create)`. A `title: { i18n }` keeps its translation key on every frame, and the deployer resolves it to the default locale's value with the suffix kept.

---

## Host state

`HostStateStore` (`src/module-types/host-state.ts`) holds what frames submitted and the host keeps, keyed by manifest module key and scope. `recordSubmit(store, module, payload, extension)` applies a frame's submit when its type's `hostState.writtenBy` is the frame's entry point, and returns what it stored.

The same store serves every channel. Headless, the UI host records every `view.submit()` through it. Under `forge-sim dev`, the dev server writes it from `viewSubmit` and reads it when a frame asks for its context. Over MCP, `forge_ui_render` goes through the headless host. The typed accessors on `sim.ui` remain:

```typescript no-check
sim.ui.getFieldValue(fieldKey, issueKey?)   // a custom field's value for an issue
sim.ui.setFieldValue(fieldKey, value, issueKey?)
sim.ui.getMacroConfig(moduleKey)             // a macro's saved configuration
sim.ui.setMacroConfig(moduleKey, values)
sim.ui.getHostState(moduleKey, scope = '')   // the generic form, for any type
sim.ui.setHostState(moduleKey, scope, value) // a gadget's configuration: scope is its gadget id
```

Precedence on a render is the same for every kind: an explicit key in the `context` option, then the stored value, then the type's default (a data-typed sample for a field, `{}` for a macro or a gadget). A macro's `macroConfig` render option is a one-shot override above all three. Values are not persisted across restarts; `sim.ui.reset()` clears them.

---

## A frame's context under `forge-sim dev`

The dev server builds a context for the module each `getContext` and each `invoke` names, with the builder a headless render uses (`buildForgeContext`): the type's placement and `describe` defaults, then the value a frame submitted for it, read from the same host-state store. Nothing is copied from another module's context, so one module's field id, sample value, entry point or issue never reaches another. The session's flags are narrowed per module type by `renderOptionsForPlacement()`: `--issue` reaches the types whose `placement` is `issue`, `--project` the `project` ones, `--content` and `--space` the `content` and `space` ones, and `--context` every module; see [module contexts](./module-contexts.md#cli-hydration-flags). A request naming a key the manifest does not have gets the context built at startup for the first module.

---

## The contract test

`src/__tests__/module-type-registry.test.ts` walks the installed `@forge/manifest` schema and asserts:

- every non-Connect module type whose items carry a `resource`, at the top level or inside an entry point, is described or known-bare;
- every entry point the schema declares for a described type is in `entryPoints` or `omittedEntryPoints`, and every declared entry point exists in the schema;
- a `main` is declared only when the schema has a top-level `resource`, and a top-level `resource` on a type with entry points is served by some frame;
- no descriptor or known-bare entry names a type the schema no longer has, and no type is in both lists;
- frame suffixes are unique per type, `hostState.writtenBy` names a frame, and every `doc` is an Atlassian page.

A `@forge/manifest` bump that adds a module type or an entry point fails here until the registry says what the sim does with it. `src/__tests__/module-types.test.ts` covers the behaviour through the consumers.

---

## Adding a module type

1. Read the type's reference page under the [module reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/). Note its entry points, its extension data table and what a submit from each entry point does.
2. Write a descriptor file under `src/module-types/descriptors/` and add it to `MODULE_TYPE_DESCRIPTORS` in `registry.ts`. Remove the type from `known-bare.ts` if it was there.
3. Every key `describe` writes must be on the `doc` page. Ids derive from the manifest key by hash (see `customFieldId`).
4. Run the contract test, then the type's own test under `src/__tests__/`, then the full suite.
5. Add the type's row to [module contexts](./module-contexts.md) and [module support](./module-support.md).

A host action a type needs beyond the registry is an explicit `sim.ui` method, since it is something a test does, not a fact about the type. What the action does to which frame is still the descriptor's to say: `sim.ui.refreshGadget()` and the dev server's `gadgetRefresh` both run `planGadgetRefresh()` from the gadget descriptor.

---

## Dashboard gadgets

`src/module-types/descriptors/gadget.ts`, from the [dashboard gadget reference](https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/).

| Fact | In the sim |
| --- | --- |
| Entry points | The module's `resource` is the view, `edit.resource` the edit view. With an edit view the frames are `<key>--view` and `<key>--edit`; without one the gadget keeps its flat key. Both may name the same resource. |
| `entryPoint` | `'edit'` on the edit frame, absent on the view. The page only shows `context.extension.entryPoint === 'edit'`; the dashboard widget page, the module's successor, says the key is "empty or omitted for the default view". |
| `dashboard.id`, `gadget.id` | One simulated dashboard (`SIM_DASHBOARD_ID`) and an id hashed from the manifest key (`gadgetId()`), both overridable through `context`. |
| `gadgetConfiguration` | `{}` until an edit frame submits. The edit frame's `view.submit(fields)` stores the fields, `refresh` included, under the frame's `gadget.id`. Whether Jira keeps `refresh` inside the configuration, and what an unconfigured gadget sees, the page does not say. |
| `refresh` | Flagged with a warning when it is not a positive integer. No timer runs off it. |
| `refreshable: false` | Read by `parse`; it decides what a refresh does. |

A refresh is planned by `planGadgetRefresh(manifest, initiator?)`:

| Button | Gadget on default behaviour | Gadget with `refreshable: false` |
| --- | --- | --- |
| The gadget's own | Its view frame is reloaded; no event | Stays mounted; every gadget frame gets `JIRA_DASHBOARD_GADGET_REFRESH` with `{ origin: 'gadget', gadgetId }` |
| The dashboard's | View frame reloaded | Gets the event with `{ origin: 'dashboard' }` |

A frame that is reloaded is not also sent the event. Headless, `sim.ui.refreshGadget(key?)` re-renders the reloaded frames and delivers the event to the listeners the other rendered gadget frames registered through `events.on()`, one frame at a time. Under `forge-sim dev`, the gear menu on a gadget's page has **Refresh gadget** and **Refresh dashboard**; the dev server pushes the plan to every frame and each frame's bridge reloads or dispatches the event. A Custom UI gadget without an edit view has no gear, so no button.
