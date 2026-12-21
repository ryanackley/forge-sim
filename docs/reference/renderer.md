# UI Kit renderer

The renderer draws a Forge UI Kit app in the browser with Atlaskit components, the design system Jira and Confluence use. A module looks close to how it would in the product, though the two are not identical.

## Architecture

forge-sim runs a UI Kit app in one of two modes. Both use the same simulator backend. Only browser mode uses the renderer.

### Headless mode (tests, MCP, CLI)

```
Node (forge-sim)
├── @forge/react reconciler → produces ForgeDoc
├── Resolvers, KVS, SQL, Product APIs
└── sim.ui in tests, MCP tools and CLI commands read the ForgeDoc
```

The reconciler runs in Node.js and produces a UI tree called a ForgeDoc. Nothing is drawn, and you read the tree as data or text. In tests, `sim.ui.render()` renders a module and returns its tree, and `sim.ui.prettyPrint(doc)` prints it. Over MCP, `forge_ui_render` renders a module and shows its tree, and `forge_ui_state` shows the latest one. From the CLI, `forge-sim render <moduleKey>` and `forge-sim ui` do the same through the CLI daemon. To see the UI drawn, use browser mode.

### Browser mode (`forge-sim dev`)

```
Browser
├── @forge/react runs HERE (debuggable in Chrome DevTools)
├── Event handlers, useState, useEffect — all client-side
├── window.__bridge ← /__forge/bridge.js (forge-sim's browser bridge host)

forge-sim (Node)
├── Resolvers, KVS, SQL, Product APIs
└── Answers the bridge host's WebSocket RPCs
```

`forge-sim dev` uses this mode. App code runs in the browser, and the renderer draws each ForgeDoc it produces with Atlaskit components. You can set breakpoints in event handlers with Chrome DevTools, use React DevTools, and watch state change as you interact. Bridge calls such as `invoke()`, `requestJira()` and `view.getContext()` go through `window.__bridge`, the same global Forge gives a page. forge-sim's bridge host installs it and relays the calls to forge-sim over WebSocket.

The page's gear menu sets the color mode the components are drawn in. How the mode is chosen, and what your app sees, is in [Theme and color mode](./module-contexts.md#theme-and-color-mode).

## The browser bridge

Every page `forge-sim dev` serves loads `/__forge/bridge.js` ahead of all app code. That includes UI Kit pages, Custom UI pages and pages proxied with `--proxy`. The script installs `window.__bridge`, which `@forge/bridge` and `@forge/react` call. It sends resolver and product API calls to forge-sim over WebSocket, and handles flags, modals, history, navigation and cross-module events in the page.

Headless renders in tests, the MCP server and the CLI daemon handle the same commands, except `Modal.open()`. A headless render has no page to draw the modal on, so the call rejects with the real package's error, "Unable to open modal." A command forge-sim does not simulate, such as opening the Rovo chat panel, throws an error saying it is not supported.

`@forge/bridge` reads `window.__bridge` as soon as its modules load, so the bridge script has to run before any app script.

Translations come from the manifest's `translations:` section. Each deploy builds them into a `__LOCALES__` bundle, as `forge deploy` does, and the dev server answers the page-relative `__LOCALES__/` requests that `@forge/bridge` makes for them. In headless tests, `sim.i18n.setTranslations` adds a locale, or replaces one, on top of the bundle. A missing locale, or an app with no `translations:` section, gets a 404, and `@forge/bridge` raises its own error.

If the app's own dev server has to serve the page, add two scripts to the page's `<head>`, ahead of every app script. Use plain script tags, without `async`, `defer` or `type="module"`, so they run first:

```html
<script>window.__FORGE_SIM_BRIDGE_CONFIG__={"wsPort":5174,"defaultModuleKey":"<module-key>"};</script>
<script src="http://localhost:5173/__forge/bridge.js"></script>
```

The first script gives the bridge the WebSocket port of a running `forge-sim dev` and the key of the module the page belongs to. Set the module key, because the page's URL does not carry it. The pages `forge-sim dev` serves carry it in their `/module/<key>/` path. The second script loads the bridge from `forge-sim dev`. In a Vite app, a plugin can add both. Copy `node_modules/forge-sim/renderer/src/bridge/vite-plugin-forge-sim.ts` into the app, import `forgeSimPlugin` from that copy, and pass it `{ forgeSimUrl, wsPort, moduleKey }`.

Prefer `forge-sim dev --proxy <url>`, which adds the same scripts server-side with no app config.

## Component Coverage

Most UI Kit components render with their Atlaskit equivalents. These are the exceptions:

- Charts are drawn with recharts.
- Comment, FileCard, FilePicker, List and ListItem are styled HTML elements, and so are the legacy Table, Head, Row, Cell, Em, Strong and Strike.
- AtlassianTile and AtlassianIcon show simple colored placeholders.
- `Frame` does not load its `resource`, so it shows an empty frame.
- `Global` renders its children in a placeholder layout with an empty sidebar. The other `@forge/react/global` components, such as Main, Sidebar and the menu items, are not mapped. Like any type the renderer does not know, each one shows as a dashed box labelled with its type name.

A test, `src/__tests__/renderer-component-map.test.ts`, compares the renderer's component map with the node types the installed `@forge/react` exports and produces. It runs with `npm test`. When a new version of the package adds a component, the test fails until the component has a renderer or is listed there as unmapped.

| Category | Components |
|----------|-----------|
| **Layout** | Box, Stack, Inline, Bleed, Pressable, Text, Heading, Frame |
| **Buttons** | Button, ButtonGroup, LinkButton, LoadingButton |
| **Form** | Form, FormHeader, FormFooter, FormSection, Textfield, TextArea, Select, Checkbox, CheckboxGroup, Radio, RadioGroup, Toggle, Range, DatePicker, TimePicker, Calendar, UserPicker, InlineEdit |
| **Form Helpers** | Label, ErrorMessage, HelperMessage, ValidMessage, RequiredAsterisk |
| **Display** | Badge, Lozenge, Spinner, ProgressBar, ProgressTracker, SectionMessage, SectionMessageAction, EmptyState, Code, CodeBlock, Tooltip, Tag, TagGroup, Link, Image, Icon, Popup, Comment |
| **Navigation** | Breadcrumbs, BreadcrumbsItem, Pagination |
| **User** | User, UserGroup |
| **Table** | DynamicTable |
| **Tabs** | Tabs, Tab, TabList, TabPanel |
| **Modal** | Modal, ModalHeader, ModalTitle, ModalBody, ModalFooter, ModalTransition |
| **List** | List, ListItem |
| **Tiles** | Tile, AtlassianTile, AtlassianIcon |
| **File** | FileCard, FilePicker |
| **Editors** | ChromelessEditor, CommentEditor (`@atlaskit/editor-core`), AdfRenderer (`@atlaskit/renderer`) |
| **Charts** | BarChart, StackBarChart, HorizontalBarChart, HorizontalStackBarChart, LineChart, PieChart, DonutChart |
| **Custom Field** | CustomFieldEdit |
| **Legacy** | Em, Strong, Strike, Flag, InlineDialog, Table, Head, Row, Cell |

Of the Legacy types, `@forge/react` marks Em, Strong and Strike as deprecated UI Kit 1 components and does not export Flag, InlineDialog, Table, Head, Row or Cell.

## ForgeDoc

A ForgeDoc is the UI tree that `@forge/react`'s reconciler sends to its host with the `reconcile` bridge command. forge-sim captures it, and the renderer draws it.

```
App JSX → @forge/react reconciler → ForgeDoc → ForgeDocRenderer → Atlaskit components
```

Each ForgeDoc node has:
- `type`: the component name, such as `"Button"`, `"Text"` or `"Stack"`
- `props`: the component's props. Function props are live functions, each tagged with an `__id__`, as described below.
- `children`: child nodes
- `key`: a unique id the reconciler generates for each node, unrelated to any JSX `key` you pass

The `Root` node also carries `forgeReactMajorVersion`.

`sim.ui.prettyPrint(doc)` prints a readable tree. It leaves out function props and object-valued props:

```
<Root>
  <Stack space="space.200">
    <Text>
      <String text="Hello World" />
    </Text>
    <Button appearance="primary">
      <String text="Click Me" />
    </Button>
  </Stack>
</Root>
```

### Function props (`__id__`)

The reconciler tags each function prop with a random `__id__` and leaves the function in place, so a ForgeDoc holds live functions.

In tests, `sim.ui.interact(node, 'onClick', ...args)` calls the node's `onClick` function directly. It runs in the closure where it was created, so `useState` setters, captured variables and refs behave normally. Pass `interact` a node from a doc that `getForgeDoc`, `waitForContent` or `settle` returned. A copy that has been through JSON has lost its functions, and `interact` throws on it.

In browser mode, `@forge/react` runs in the page and the renderer calls the same live functions. A function prop is turned into a string only when your own code calls `createDevServer().broadcast(doc)` to send a Node-rendered doc over the dev server's WebSocket. Each function is then sent as the string `"__fn__:<id>"`, and when a `uiEvent` message comes back with that id, the dev server runs the original function.

Practical consequences:
- `__id__` values are random. An inline handler gets a new one on every render, and a memoized handler keeps its id. Don't snapshot or assert on them.
- If a function prop you expected is missing from the ForgeDoc, for example `onClick` is `undefined`, the usual cause is that the JSX did not pass it.

### `useEffect` and async state in headless mode

In headless mode, a render waits for the first reconcile only. Take a component that loads its data in an effect:

```jsx
const App = () => {
  const [data, setData] = useState(null);
  useEffect(() => { invoke('getData').then(setData); }, []);
  return data ? <Text>{data}</Text> : <Text>Loading…</Text>;
};
```

`sim.ui.render('my-module')` resolves with the loading tree, because the effect's `invoke()` has not resolved yet, so the component has not re-rendered with the data. The MCP `forge_ui_render` tool and `forge-sim render` return the same first render. Wait for the content before you read the tree:

```ts
// In-process tests — substring match on the rendered tree
await sim.ui.render('my-module');
const doc = await sim.ui.waitForContent('my-module', 'Hello world');
```

```ts no-check
// MCP — same idea, scoped to the module
await mcp.forge_ui_wait_for({ moduleKey: 'my-module', text: 'Hello world' });
```

The CLI has no wait command, so run `forge-sim ui` after `forge-sim render` to print the latest tree. [Your First Test](../testing/README.md#your-first-test) says what `waitForContent()` waits for and what to use when there is no text to wait for.

In browser mode (`forge-sim dev`), effects run in the browser as they do in Forge, and the page redraws when the data arrives.
