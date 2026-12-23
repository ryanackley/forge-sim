# Reference

These pages are shared by the local development, testing and AI guides.

## Lookup pages for using forge-sim

- [Programmatic API](./api.md): the reference for the test library. It covers `createSimulator()` and every `sim.*` method and option you call from tests and scripts.
- [CLI reference](./cli.md): `forge-sim dev` and its flags, the CLI daemon commands such as `deploy`, `invoke` and `render`, and `forge-sim auth`. The `forge-sim-mcp` options are in [MCP server](../ai/mcp.md).
- [Implementation matrix](./implementation-matrix.md): whether each `@forge/*` API, hook, bridge call and UI Kit component works in forge-sim, package by package, and the status of platform features such as bundling, authentication and egress.
- [Module support](./module-support.md): how far forge-sim supports each Forge module type, product by product.
- [Module contexts](./module-contexts.md): what `useProductContext()` returns for each module type, and how to set it from tests, the MCP server, the CLI daemon and `forge-sim dev`. Its [Theme and color mode](./module-contexts.md#theme-and-color-mode) section covers dark and light mode.
- [UI Kit renderer](./renderer.md): how a UI Kit module is shown, as a ForgeDoc tree in tests, the MCP server and the CLI daemon, and with Atlaskit components in `forge-sim dev`. It also lists the components the renderer covers and describes the ForgeDoc format.

## How forge-sim works (for contributors)

- [Architecture](./architecture.md): how forge-sim runs an app unmodified. It covers bundling and manual packaging, the globals the real `@forge/*` packages call on the backend and the frontend, the bridge protocol and its two hosts, and the dev server.
- [Module types](./module-types.md): the registry that holds every per-module-type rule. For each type it records the entry points the manifest parser splits out, the product object its context comes from, the context keys each frame receives and what `view.submit()` saves. It also covers the contract test that checks the registry against `@forge/manifest`'s schema.
- [Bundled `@forge/*` packages](./bundled-forge-packages.md): how Atlassian's `@forge/*` packages reach the Forge runtime, measured from the installed packages. The globals forge-sim installs in the runtime's place are built from these measurements.
