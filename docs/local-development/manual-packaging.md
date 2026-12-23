# Manual packaging

An app on [manual packaging](https://developer.atlassian.com/platform/forge/manifest-reference/packaging/) ships its own build output. Its functions come from `app.package.path` when the manifest sets `app.package.bundler: manual@2026`, and each resource with `bundler: manual@2026` comes from its own directory. forge-sim loads that output as it is.

This page covers `forge-sim dev` on such an app, the two ways your backend build can package `@forge/*`, notes for each bundler, and two limits of headless rendering. For tests, see [Manual packaging in the testing guide](../testing/README.md#manual-packaging-prebuilt-apps).

## In `forge-sim dev`

`forge-sim dev` behaves like `forge tunnel` here. It loads your built output from `app.package.path` and the manual resource directories, so run your own compiler alongside it, usually in watch mode:

```bash
tsc --watch          # or: vite build --watch
# in another terminal
forge-sim dev
```

What to expect:

- Editing files under `app.package.path` hot-redeploys your functions, as editing your source does in an app that forge-sim bundles. Code loads as it is, so compiled CommonJS, `__dirname` data files and `.wasm` imports behave as they do in production. A `.wasm` import needs Node 22.19 or later, or 24.5 or later. On an older Node, start it with `--experimental-wasm-modules`.
- When a rebuild renames hashed bundles, as Vite does by default, forge-sim re-reads a prebuilt UI Kit module's entry HTML and reloads connected browsers onto the new bundle. A CSS-only rebuild that produces a new stylesheet hash also triggers the reload. The bundle's sibling assets, such as webpack or Parcel chunks, hashed CSS and images, are served from the resource directory under `/module/<key>/`. `<link rel="stylesheet">` and `<script type="importmap">` tags in your entry HTML are carried into the served page.
- The Tools UI type-error panel is off for manual-packaged apps, because the Forge CLI does not process manual-packaged code either. Your own compiler reports type errors.
- The module's `render: native` flag decides whether a prebuilt resource is UI Kit or Custom UI.
- Keep asset paths relative (`base: './'` in Vite). Forge serves resources from a nested path, where absolute URLs return 404. forge-sim warns when a UI Kit entry script `src` is absolute. It does not check Custom UI pages.
- Every `<script type="module">` in the entry HTML runs, in document order. Output split across several bundles works as it is, such as Parcel's layout of a shared bundle followed by the entry bundle.

## `@forge/*` in your backend build

Your build can inline the `@forge/*` packages into its output or mark them external, and forge-sim runs both layouts. Packages such as `@forge/kvs` and `@forge/api` reach the runtime through globals that Forge injects and forge-sim also provides, so an inlined copy behaves the same as one loaded from `node_modules`.

```bash
# dist is app.package.path, so a handler `index.handler` resolves to dist/index.js.

# Smallest package: inline everything, so the upload needs no node_modules
esbuild src/index.js --bundle --platform=node --outfile=dist/index.js

# Or keep @forge/* external. Then node_modules must ship inside the package,
# because Forge does not run npm install on a manually packaged app.
# Name the @forge/* packages your code imports:
esbuild src/index.js --bundle --platform=node --external:'@forge/*' --outfile=dist/index.js
npm install --omit=dev --prefix dist @forge/api @forge/resolver
```

Forge accepts both layouts. Forge uploads only `app.package.path`, so a `require` from inside it must resolve inside it, through its own `node_modules` or a link there. forge-sim applies the same rule. A `require` that resolves outside the package, such as to the `node_modules` at your app root, fails with "Cannot find module".

Whether your build inlines `@forge/resolver` or leaves it external, `invoke()` reaches your resolver definitions. If your root `package.json` sets `"type": "module"`, read the esbuild note under [Per-bundler notes](#per-bundler-notes) before you build with these commands.

## Prebuilt frontends

A frontend resource is always built output, so a prebuilt resource has `@forge/bridge` inlined, and a UI Kit one has `@forge/react` as well. forge-sim answers their calls. A few bridge features are not simulated and reject with an error that says so: runtime egress and remote permission management, Rovo chat, Teamwork Graph, user recommendations and `invokeService`.

## Per-bundler notes

- With webpack or Rspack and `"type": "module"` in `package.json`, webpack treats `.js` config and output as ESM. A backend built that way can emit `export` statements while your handler files still `require()` each other. Forge resolves handlers by Node's rules, so the mismatch shows up as "handler not found" or "Cannot use import statement outside a module", and nothing points at the bundler. Pick one module format per package and give the output a matching extension, such as `.cjs` for CommonJS output under `"type": "module"`.
- webpack's and Rspack's `publicPath: 'auto'` works with default builds. In headless renders it resolves against the bundle's own directory.
- Parcel takes its default output target from `main` in `package.json`. If your app's `main` points at a source file, or is missing, Parcel writes output somewhere unexpected, often over your sources. Set `targets` explicitly, or point `main` at the built file inside `app.package.path`.
- Parcel production builds emit unquoted HTML attributes. forge-sim reads the entry HTML with or without quotes.
- esbuild works with iife and esm output, code splitting, dynamic imports and minified rebuilds. With `"type": "module"` in your root `package.json`, esbuild follows Node's rules for ES modules, so a default import of a CommonJS package, such as `import Resolver from '@forge/resolver'`, receives the package's whole `module.exports`. Both commands in [`@forge/*` in your backend build](#forge-in-your-backend-build) then produce a bundle that fails to load with `import_resolver.default is not a constructor`. forge-sim also warns that `dist/index.js` loads as an ES module and suggests `--format=cjs`. That flag leaves the output as it is, because `--platform=node` already builds CommonJS. Remove `"type": "module"` from the root `package.json` to build with those commands.
- Rollup's `manualChunks` works. Frontend code that reads `process.env` needs `@rollup/plugin-replace`, because browsers have no `process`. Headless rendering does not catch this. See [Node-only globals](#node-only-globals).

## Headless rendering

`sim.ui.render()` and `sim.ui.waitForContent()` run frontend code in Node, where a Forge iframe runs it in a browser. Two differences follow from that.

### Parcel importmap-based dynamic imports

Parcel can emit a `<script type="importmap">` and resolve dynamic imports through it. In `forge-sim dev` the importmap is carried into the served page, and the browser honors it. Node ignores HTML importmaps, so in a headless render a dynamic import that goes through one fails to resolve. Test those modules with `forge-sim dev` in a browser, or configure Parcel to emit relative specifiers.

### Node-only globals

`process`, `Buffer` and, in prebuilt bundles, `node:*` imports resolve in `sim.ui.render()` but would fail in a Forge iframe. forge-sim does not warn about these. To catch them, run the module in a browser with `forge-sim dev`.
