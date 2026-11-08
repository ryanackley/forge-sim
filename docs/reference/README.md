# Reference

Lookup material shared across local development, testing, and AI-driven use.

- [Architecture](./architecture.md) — how forge-sim intercepts `@forge/*` imports and bridges the frontend and backend.
- [Bundled `@forge/*` packages](./bundled-forge-packages.md) — findings on why backends that inline `@forge/*` are unsupported, and what happens if they do.
- [CLI reference](./cli.md) — every command and flag (`dev`, `auth`, daemon, MCP).
- [Programmatic API](./api.md) — the `sim.*` surface used from tests and scripts.
- [UIKit renderer](./renderer.md) — ForgeDoc → Atlaskit, color modes, component coverage.
- [Implementation matrix](./implementation-matrix.md) — Forge API → forge-sim status, surface by surface.
- [Module support](./module-support.md) — per-module-type support level.
- [Module contexts](./module-contexts.md) — what forge-sim hydrates into `useProductContext()`, and how to inject the rest.
- [Module types](./module-types.md) — the registry behind every per-module-type rule: entry points the parser splits, placement, the keys a frame is handed, what a submit persists, and the contract test against `@forge/manifest`'s schema
