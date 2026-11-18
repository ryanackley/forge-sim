/**
 * Module-type registry — the parser side. A manifest module whose type
 * declares a main resource or entry points becomes one frame per resource
 * the manifest names: the module's own `resource` under the main role, each
 * nested entry point under its suffix. A module with no nested entry point
 * present keeps its flat shape (the key, no `viewMode`), which is how a
 * macro without `config.resource` or a gadget without `edit` looks today.
 * The parser (src/manifest.ts) pushes the frames and registers the module's
 * functions itself. docs/reference/module-types.md § Splitting.
 */

import type { ManifestUIModule, ManifestWarning } from '../manifest.js';
import type { EntryPointName, ModuleTypeDescriptor, RawManifestModule } from './types.js';
import { entryPointLabel, moduleTitle, moduleTitleI18nKey } from './keys.js';

export interface SplitResult {
  frames: ManifestUIModule[];
  warnings: ManifestWarning[];
}

/**
 * The `render` flag a frame carries: the one written beside the resource it
 * uses. An entry point that names its own resource is UI Kit only when it
 * says `render: native` itself ("UI Kit uses `render: native` on both the
 * macro and config", developer.atlassian.com/platform/forge/add-custom-configuration-to-a-macro/;
 * a custom field's Custom UI edit is `edit: { resource }` with no flag,
 * manifest-reference/modules/jira-custom-field/ § Edit mode); the module's
 * flag is not inherited. A frame served by the module's own resource carries
 * the module's.
 */
function renderOf(source: RawManifestModule | undefined): Pick<ManifestUIModule, 'render'> {
  return typeof source?.render === 'string' ? { render: source.render } : {};
}

function experienceOf(entry: RawManifestModule | undefined): string[] | undefined {
  return Array.isArray(entry?.experience) && entry.experience.length > 0
    ? entry.experience.filter((e: unknown): e is string => typeof e === 'string')
    : undefined;
}

/** Drop undefined values so a frame carries only the flags the module sets. */
function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function splitModule(
  descriptor: ModuleTypeDescriptor,
  moduleType: string,
  mod: RawManifestModule,
): SplitResult {
  const frames: ManifestUIModule[] = [];
  const warnings: ManifestWarning[] = [];
  const title = moduleTitle(mod);
  const titleI18nKey = moduleTitleI18nKey(mod);
  const resolverFunctionKey: string | undefined = mod.resolver?.function;
  const endpointKey: string | undefined = mod.resolver?.endpoint;
  const extras = defined(descriptor.parse?.(mod) ?? {});

  // Which nested entry points the manifest names a resource for.
  const present: Array<{ name: EntryPointName; suffix: string; entry: RawManifestModule | undefined; resource: string; ownResource: boolean }> = [];
  for (const spec of descriptor.entryPoints ?? []) {
    const entry = mod[spec.path];
    const nested = entry && typeof entry === 'object' ? entry : undefined;
    const resource: unknown = nested?.resource ?? (spec.fallbackToModuleResource ? mod.resource : undefined);
    if (typeof resource !== 'string' || resource.length === 0) continue;
    const refusal = spec.when?.(mod) ?? null;
    if (refusal) {
      warnings.push({ level: 'warning', message: refusal });
      continue;
    }
    present.push({ name: spec.name, suffix: spec.suffix, entry: nested, resource, ownResource: typeof nested?.resource === 'string' });
  }

  const frame = (
    key: string,
    role: EntryPointName | undefined,
    resourceKey: string,
    entry: RawManifestModule | undefined,
    renderSource: RawManifestModule | undefined,
  ): ManifestUIModule => {
    const icon = entry?.icon ?? mod.icon;
    const experience = experienceOf(entry);
    return {
      type: moduleType,
      key,
      ...(key !== mod.key ? { manifestKey: mod.key } : {}),
      title: role ? `${title} (${entryPointLabel(role)})` : title,
      ...(titleI18nKey ? { titleI18nKey } : {}),
      ...(role ? { viewMode: role } : {}),
      resolverFunctionKey,
      endpointKey,
      resourceKey,
      ...(icon !== undefined ? { icon } : {}),
      ...renderOf(renderSource),
      ...(experience ? { experience } : {}),
      ...extras,
    };
  };

  // The module's own resource: flat when nothing is split off, the main
  // frame otherwise.
  const main = descriptor.main;
  if (main && typeof mod.resource === 'string' && mod.resource.length > 0) {
    if (present.length === 0) {
      frames.push(frame(mod.key, undefined, mod.resource, undefined, mod));
    } else {
      frames.push(frame(main.suffix ? `${mod.key}${main.suffix}` : mod.key, main.role, mod.resource, undefined, mod));
    }
  }
  for (const ep of present) {
    frames.push(frame(`${mod.key}${ep.suffix}`, ep.name, ep.resource, ep.entry, ep.ownResource ? ep.entry : mod));
  }

  warnings.push(...(descriptor.lint?.(mod) ?? []));
  return { frames, warnings };
}
