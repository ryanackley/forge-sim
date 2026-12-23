/**
 * Module-type registry — the host-state store: what a frame's `view.submit()`
 * persists (a custom field's value, a macro's config, a gadget's
 * configuration) and the next render of
 * the module reads back. One store for every kind, keyed by the manifest
 * module key and the instance scope the type's `hostState.scope` computes.
 * Written by the headless UI host and the dev server through recordSubmit(),
 * read by the context builder through `describe`.
 * docs/reference/module-types.md § Host state.
 */

import type { ManifestUIModule } from '../manifest.js';
import { hostStateOf } from './registry.js';

export class HostStateStore {
  private values = new Map<string, unknown>();

  get(manifestKey: string, scope = ''): unknown {
    return this.values.get(slot(manifestKey, scope));
  }

  set(manifestKey: string, scope: string, value: unknown): void {
    this.values.set(slot(manifestKey, scope), value);
  }

  clear(): void {
    this.values.clear();
  }
}

function slot(manifestKey: string, scope: string): string {
  return `${manifestKey}\u0000${scope}`;
}

/**
 * Apply a frame's `view.submit()` to the store when the module type says the
 * frame's entry point writes host state. Returns the stored value (with the
 * type's warning about the payload, if it has one), or undefined when the
 * submit is an event and nothing was stored.
 */
export function recordSubmit(
  store: HostStateStore,
  module: ManifestUIModule,
  payload: unknown,
  extension: Record<string, unknown> | undefined,
): { manifestKey: string; key: string; scope: string; value: unknown; warning?: string } | undefined {
  const spec = hostStateOf(module.type);
  if (!spec || module.viewMode !== spec.writtenBy) return undefined;
  const manifestKey = module.manifestKey ?? module.key;
  const scope = spec.scope(extension ?? {});
  const value = spec.fromSubmit(payload);
  store.set(manifestKey, scope, value);
  const warning = spec.check?.(payload) ?? undefined;
  return { manifestKey, key: spec.key, scope, value, ...(warning ? { warning } : {}) };
}
