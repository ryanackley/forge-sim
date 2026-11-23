/**
 * Module-type registry — the descriptors, the known-bare list and the
 * lookups the consumers call. Adding a module type means a descriptor file
 * under ./descriptors and a line here; the contract test
 * (src/__tests__/module-type-registry.test.ts) checks the result against the
 * installed `@forge/manifest` schema. docs/reference/module-types.md.
 */

import type { ManifestUIModule } from '../manifest.js';
import type {
  EntryPointName,
  FrameInput,
  HostStateSpec,
  KnownBareModuleType,
  ModuleTypeDescriptor,
  PlacementKind,
} from './types.js';
import { customFieldDescriptors } from './descriptors/custom-field.js';
import { macroDescriptor } from './descriptors/macro.js';
import { gadgetDescriptor } from './descriptors/gadget.js';
import { workflowDescriptors } from './descriptors/workflow.js';
import { placementDescriptors } from './descriptors/placements.js';
import { contextMenuDescriptor, jsmPortalDescriptors, bitbucketPullRequestDescriptors } from './descriptors/hosted.js';
import { knownBareModuleTypes } from './descriptors/known-bare.js';

export const MODULE_TYPE_DESCRIPTORS: readonly ModuleTypeDescriptor[] = Object.freeze([
  ...customFieldDescriptors,
  macroDescriptor,
  gadgetDescriptor,
  ...workflowDescriptors,
  ...placementDescriptors,
  contextMenuDescriptor,
  ...jsmPortalDescriptors,
  ...bitbucketPullRequestDescriptors,
]);

export const KNOWN_BARE_MODULE_TYPES: readonly KnownBareModuleType[] = Object.freeze(knownBareModuleTypes);

const BY_TYPE = new Map(MODULE_TYPE_DESCRIPTORS.map((d) => [d.type, d]));

/** The descriptor for a module type, if the registry describes it. */
export function moduleTypeDescriptor(type: string | undefined): ModuleTypeDescriptor | undefined {
  return type === undefined ? undefined : BY_TYPE.get(type);
}

/** Where a module type renders; `none` for types the registry does not place. */
export function placementOf(type: string | undefined): PlacementKind {
  return moduleTypeDescriptor(type)?.placement ?? 'none';
}

/** What a frame of this type persists on `view.submit()`, if anything. */
export function hostStateOf(type: string | undefined): HostStateSpec | undefined {
  return moduleTypeDescriptor(type)?.hostState;
}

/** Whether the parser splits this type's modules into frames (a main resource or entry points). */
export function splitsFrames(descriptor: ModuleTypeDescriptor): boolean {
  return descriptor.main !== undefined || (descriptor.entryPoints?.length ?? 0) > 0;
}

/**
 * The frames of a split module in display order: the main resource's role
 * first, then the entry points as declared. The dev page's tab order.
 */
export function frameOrder(descriptor: ModuleTypeDescriptor): EntryPointName[] {
  const order: EntryPointName[] = [];
  if (descriptor.main) order.push(descriptor.main.role);
  for (const ep of descriptor.entryPoints ?? []) {
    if (!order.includes(ep.name)) order.push(ep.name);
  }
  return order;
}

/** The suffix the registry gives a frame of this role, or null when the manifest key addresses it. */
export function frameSuffix(descriptor: ModuleTypeDescriptor, role: EntryPointName): string | null | undefined {
  if (descriptor.main?.role === role) return descriptor.main.suffix;
  return descriptor.entryPoints?.find((ep) => ep.name === role)?.suffix;
}

/**
 * Which entry point a sub-module is: its parsed `viewMode`, else the main
 * resource's role, else `view` (a key the manifest does not know).
 */
export function frameEntryPoint(descriptor: ModuleTypeDescriptor | undefined, module: ManifestUIModule | undefined): EntryPointName {
  return module?.viewMode ?? descriptor?.main?.role ?? 'view';
}

/**
 * The keys a frame's type says the platform hands it, for the caller to
 * merge under its own keys. `{}` for a type with no `describe`.
 */
export function describeFrame(
  type: string | undefined,
  input: Omit<FrameInput, 'entryPoint'> & { entryPoint?: EntryPointName },
): Record<string, unknown> {
  const descriptor = moduleTypeDescriptor(type);
  if (!descriptor?.describe) return {};
  return descriptor.describe({
    ...input,
    entryPoint: input.entryPoint ?? frameEntryPoint(descriptor, input.module),
  });
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Lay a type's defaults under the keys an extension already has. A key the
 * extension lacks takes the default. Where both hold an object, the default
 * fills the sub-keys the extension's object lacks, one level down: that is
 * how a hydrated `content` gains the `subtype` its type documents, and how a
 * caller's `macro: { body }` keeps the editor flags. Anything the extension
 * set wins. The type's host-state key is a value, not a structure: a
 * configuration or field value the caller passed stands whole, never topped
 * up from the stored one.
 */
export function fillDefaults(
  type: string | undefined,
  extension: Record<string, unknown>,
  defaults: Record<string, unknown>,
): void {
  const valueKey = hostStateOf(type)?.key;
  for (const [key, value] of Object.entries(defaults)) {
    const current = extension[key];
    if (current === undefined) {
      extension[key] = value;
    } else if (key !== valueKey && isPlainObject(current) && isPlainObject(value)) {
      const merged: Record<string, unknown> = { ...current };
      for (const [sub, subValue] of Object.entries(value)) {
        if (merged[sub] === undefined) merged[sub] = subValue;
      }
      extension[key] = merged;
    }
  }
}

/**
 * `describeFrame` with the host-state value read for the frame's scope.
 * The scope is computed from the extension as it stands once the type's own
 * defaults are in (caller keys still winning), so a scope key the type
 * defaults itself (a gadget's id) names the same instance on a render and
 * on the submit that follows it. `read` is the host's store; without one, or
 * for a type that persists nothing, this is `describeFrame`.
 */
export function describeFrameWithState(
  type: string | undefined,
  input: Omit<FrameInput, 'entryPoint' | 'stored'> & { entryPoint?: EntryPointName },
  read: ((scope: string) => unknown) | undefined,
): Record<string, unknown> {
  const defaults = describeFrame(type, input);
  const spec = hostStateOf(type);
  if (!spec || !read) return defaults;
  const settled: Record<string, unknown> = { ...input.extension };
  fillDefaults(type, settled, defaults);
  const stored = read(spec.scope(settled));
  return stored === undefined ? defaults : describeFrame(type, { ...input, stored });
}

/** The `forge-sim dev` flag that hydrates a placement, for the startup hint. */
export function contextFlagForPlacement(placement: PlacementKind): '--issue' | '--project' | '--content' | '--space' | null {
  switch (placement) {
    case 'issue': return '--issue';
    case 'project': return '--project';
    case 'content': return '--content';
    case 'space': return '--space';
    default: return null;
  }
}
