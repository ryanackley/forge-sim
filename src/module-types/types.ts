/**
 * Module-type registry — the types every descriptor is written against.
 *
 * One descriptor per Forge module type says what the parser splits out of a
 * manifest module, which placement hydrates it, what a frame's context
 * carries and what a submit from it persists. The consumers (the manifest
 * parser, the context builder, the headless UI host, the dev server and the
 * dev command) read the registry; none keeps a module-type rule of its own.
 *
 * What each field means and who reads it: docs/reference/module-types.md.
 * Keep that page and this file in step.
 */

import type { ManifestUIModule, ManifestWarning, ParsedManifest } from '../manifest.js';

/**
 * The entry points a manifest module can declare beside (or instead of) its
 * own `resource`. Each is a nested object holding its own `resource`.
 */
export type EntryPointName = 'view' | 'edit' | 'config' | 'create' | 'contextConfig';

/**
 * Which product object a module renders on. It selects the hydrator a
 * shortcut key runs, the canned default placement a render with no options
 * gets, and the `forge-sim dev` flag the startup hint suggests.
 */
export type PlacementKind = 'issue' | 'project' | 'content' | 'space' | 'none';

/** A module as the manifest YAML declares it, before parsing. */
export type RawManifestModule = Record<string, any>;

/** A nested entry point of a manifest module and how the sim addresses it. */
export interface EntryPointSpec {
  name: EntryPointName;
  /** The manifest key under the module holding this entry point's `resource`. */
  path: string;
  /** Appended to the manifest key to address the entry point's frame (`--edit`). */
  suffix: string;
  /**
   * Returns a warning when the entry point must not be registered even
   * though the manifest declares a resource for it; null registers it.
   */
  when?: (mod: RawManifestModule) => string | null;
  /**
   * When the nested object names no `resource`, the module's own `resource`
   * serves this entry point (a custom field's legacy top-level resource).
   */
  fallbackToModuleResource?: boolean;
}

/** The module's own top-level `resource`, when it is a frame of its own. */
export interface MainResourceSpec {
  /** What the frame reports as its entry point. */
  role: EntryPointName;
  /**
   * The addressing suffix the main frame takes once the module is split
   * into several frames; null keeps the manifest key for it.
   */
  suffix: string | null;
}

/** What `describe` is given about the frame it fills keys for. */
export interface FrameInput {
  /** The sub-module being rendered; undefined when the key is not in a manifest. */
  module: ManifestUIModule | undefined;
  /** The key the context reports: the manifest module's. */
  moduleKey: string;
  /** Which frame this is. */
  entryPoint: EntryPointName;
  manifest: ParsedManifest | null | undefined;
  environmentId: string;
  /** The site the frame is on (`https://<site>.atlassian.net`), for a host page URL. */
  siteUrl?: string;
  /** Placement and caller keys, already merged. Read only. */
  extension: Readonly<Record<string, unknown>>;
  /** The host-state value stored for this frame's scope, if any. */
  stored?: unknown;
}

/** What a frame's `view.submit()` persists and how the next render reads it. */
export interface HostStateSpec {
  /** The extension key the stored value reappears under. */
  key: string;
  /** The entry point whose submit is a store write; other submits stay events. */
  writtenBy: EntryPointName;
  /**
   * The instance a value belongs to, from the frame's extension (an issue
   * key, a gadget id). It is given the extension with the type's own
   * `describe` defaults already in, so a scope key the type defaults itself
   * names the same instance on a render and on the submit that follows.
   */
  scope: (extension: Record<string, unknown>) => string;
  /** The submitted payload to the stored value. */
  fromSubmit: (payload: unknown) => unknown;
  /**
   * A warning about a payload the platform documents limits for, or null.
   * The submit is stored either way; the host logs the warning.
   */
  check?: (payload: unknown) => string | null;
}

export interface ModuleTypeDescriptor {
  /** The manifest module type: the registry key. */
  type: string;
  /** How the dev chrome and the docs name the family ("Custom Field"). */
  label: string;
  /** The Atlassian reference page every key a frame gets is taken from. */
  doc: string;
  placement: PlacementKind;
  main?: MainResourceSpec;
  /** Declaration order is the dev page's tab order. */
  entryPoints?: EntryPointSpec[];
  /**
   * Entry points the schema declares for this type that the sim does not
   * model yet, each with the reason. The registry contract test requires
   * every schema entry point to be here or in `entryPoints`.
   */
  omittedEntryPoints?: Partial<Record<EntryPointName, string>>;
  /** Type-specific manifest flags copied onto every frame of the module. */
  parse?: (mod: RawManifestModule) => Partial<ManifestUIModule>;
  /** Parse-time advisories about the module's entry points. */
  lint?: (mod: RawManifestModule) => ManifestWarning[];
  /**
   * The keys the platform hands a frame, for keys the caller left unset.
   * Pure and deterministic; returns only the keys it sets.
   */
  describe?: (frame: FrameInput) => Record<string, unknown>;
  hostState?: HostStateSpec;
}

/** A module type that legitimately renders with `extension: { type }` only. */
export interface KnownBareModuleType {
  type: string;
  doc: string;
  reason: string;
}
