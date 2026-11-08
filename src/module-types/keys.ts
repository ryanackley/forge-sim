/**
 * Module-type registry — key and title helpers shared by the descriptors and
 * their consumers. docs/reference/module-types.md.
 */

import type { ParsedManifest } from '../manifest.js';
import type { EntryPointName, RawManifestModule } from './types.js';

/**
 * The key `context.moduleKey` reports for an addressing key: the manifest
 * module's key when `key` names a frame the parser split out of it, the key
 * itself otherwise.
 */
export function contextModuleKey(manifest: ParsedManifest | null | undefined, key: string): string {
  const mod = manifest?.uiModules.find((m) => m.key === key);
  return mod?.manifestKey ?? key;
}

/**
 * `app.id` is `ari:cloud:ecosystem::app/<uuid>`; the bare uuid is what every
 * ARI the platform derives from the app starts from. Sim fallback without one.
 */
export function appUuid(manifest: ParsedManifest | null | undefined): string {
  const ari = (manifest?.raw.app as { id?: string } | undefined)?.id;
  return ari?.split('/').pop() || 'sim-app';
}

/**
 * The title a module declares: `title` then `name`, each a string or an
 * `{ i18n }` reference, else the key.
 */
export function moduleTitle(mod: RawManifestModule): string {
  for (const field of ['title', 'name'] as const) {
    const value = mod[field];
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object' && typeof value.i18n === 'string') return value.i18n;
  }
  return mod.key;
}

/** The suffix a frame's title carries: `(View)`, `(Edit)`, `(Config)`, `(Create)`. */
export function entryPointLabel(name: EntryPointName): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}
