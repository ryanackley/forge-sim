/**
 * The module-type registry against the installed `@forge/manifest` schema.
 *
 * The schema is the upstream list of module types and of the entry points
 * each declares (`view` / `edit` / `config` / `create` / `contextConfig`
 * objects holding a `resource`). Every UI type it knows must be described by
 * the registry or listed as known-bare with a reason, every entry point a
 * described type declares must be modelled or listed as omitted, and nothing
 * in the registry may name a type the schema no longer has. A `@forge/manifest`
 * bump that adds a module type or an entry point fails here until the
 * registry says what the sim does with it. docs/reference/module-types.md.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  MODULE_TYPE_DESCRIPTORS,
  KNOWN_BARE_MODULE_TYPES,
  frameOrder,
  frameSuffix,
  type EntryPointName,
} from '../module-types/index.js';
import { CUSTOM_FIELD_MODULE_TYPES } from '../manifest.js';

const require = createRequire(import.meta.url);
const schema = JSON.parse(
  readFileSync(require.resolve('@forge/manifest/out/schema/manifest-schema.json'), 'utf8'),
);
const definitions: Record<string, any> = schema.definitions ?? {};

const ENTRY_POINTS: EntryPointName[] = ['view', 'edit', 'config', 'create', 'contextConfig'];

function deref(node: any): any {
  while (node && typeof node === 'object' && typeof node.$ref === 'string') {
    node = definitions[node.$ref.split('/').pop()!];
  }
  return node;
}

/** The property map of a schema node, through `$ref`, `allOf`, `oneOf` and `anyOf`. */
function propertiesOf(node: any): Record<string, any> {
  node = deref(node);
  const out: Record<string, any> = {};
  if (!node || typeof node !== 'object') return out;
  if (node.properties) Object.assign(out, node.properties);
  for (const combinator of ['allOf', 'oneOf', 'anyOf']) {
    for (const sub of node[combinator] ?? []) Object.assign(out, propertiesOf(sub));
  }
  return out;
}

interface SchemaModuleType {
  type: string;
  hasResource: boolean;
  entryPoints: EntryPointName[];
}

/**
 * Every non-Connect module type whose items carry a `resource`, at the top
 * level or inside an entry point: the types that render UI.
 */
function schemaUiTypes(): SchemaModuleType[] {
  const modules = propertiesOf(schema.properties.modules);
  const result: SchemaModuleType[] = [];
  for (const [type, node] of Object.entries(modules)) {
    if (type.startsWith('connect-')) continue;
    const resolved = deref(node);
    const item = propertiesOf(resolved?.items ?? resolved);
    const entryPoints = ENTRY_POINTS.filter((name) => {
      const ep = item[name];
      return ep && typeof ep === 'object' && 'resource' in propertiesOf(ep);
    });
    const hasResource = 'resource' in item;
    if (hasResource || entryPoints.length > 0) result.push({ type, hasResource, entryPoints });
  }
  return result;
}

const UI_TYPES = schemaUiTypes();
const BY_TYPE = new Map(UI_TYPES.map((t) => [t.type, t]));
const described = new Set(MODULE_TYPE_DESCRIPTORS.map((d) => d.type));
const bare = new Set(KNOWN_BARE_MODULE_TYPES.map((b) => b.type));

describe('module-type registry ↔ @forge/manifest schema', () => {
  it('the schema scan finds the UI module types', () => {
    expect(UI_TYPES.length).toBeGreaterThan(50);
    expect(BY_TYPE.get('jira:customFieldType')).toEqual({
      type: 'jira:customFieldType', hasResource: true, entryPoints: ['view', 'edit', 'contextConfig'],
    });
    expect(BY_TYPE.get('jira:dashboardGadget')?.entryPoints).toEqual(['edit']);
    expect(BY_TYPE.get('jira:workflowCondition')?.hasResource).toBe(false);
  });

  it('every UI module type in the schema is described or known-bare, with a reason', () => {
    const unaccounted = UI_TYPES.map((t) => t.type).filter((t) => !described.has(t) && !bare.has(t));
    expect(unaccounted, 'add a descriptor under src/module-types/descriptors/ or a known-bare entry').toEqual([]);
    for (const entry of KNOWN_BARE_MODULE_TYPES) {
      expect(entry.reason.length, entry.type).toBeGreaterThan(20);
      expect(entry.doc).toMatch(/^https:\/\/developer\.atlassian\.com\//);
    }
  });

  it('nothing in the registry names a type the schema does not have, and no type is in both lists', () => {
    for (const d of MODULE_TYPE_DESCRIPTORS) expect(BY_TYPE.has(d.type), `${d.type} is not a schema UI type`).toBe(true);
    for (const b of KNOWN_BARE_MODULE_TYPES) expect(BY_TYPE.has(b.type), `${b.type} is not a schema UI type`).toBe(true);
    for (const d of MODULE_TYPE_DESCRIPTORS) expect(bare.has(d.type), `${d.type} is described and known-bare`).toBe(false);
    expect(new Set(MODULE_TYPE_DESCRIPTORS.map((d) => d.type)).size).toBe(MODULE_TYPE_DESCRIPTORS.length);
    expect(new Set(KNOWN_BARE_MODULE_TYPES.map((b) => b.type)).size).toBe(KNOWN_BARE_MODULE_TYPES.length);
  });

  it('every entry point a described type declares in the schema is modelled or omitted with a reason', () => {
    for (const d of MODULE_TYPE_DESCRIPTORS) {
      const upstream = BY_TYPE.get(d.type)!;
      const modelled = new Set((d.entryPoints ?? []).map((ep) => ep.name));
      for (const name of upstream.entryPoints) {
        const omitted = d.omittedEntryPoints?.[name];
        expect(
          modelled.has(name) || typeof omitted === 'string',
          `${d.type}: schema entry point "${name}" is neither in entryPoints nor omittedEntryPoints`,
        ).toBe(true);
      }
      for (const ep of d.entryPoints ?? []) {
        expect(upstream.entryPoints, `${d.type}: entry point "${ep.name}" is not in the schema`).toContain(ep.name);
        expect(ep.path).toBe(ep.name);
      }
    }
  });

  it('a main resource is declared exactly when the schema has a top-level resource a frame uses', () => {
    for (const d of MODULE_TYPE_DESCRIPTORS) {
      const upstream = BY_TYPE.get(d.type)!;
      if (d.main) {
        expect(upstream.hasResource, `${d.type} declares main but the schema has no resource`).toBe(true);
      }
      if (upstream.hasResource && (d.entryPoints?.length ?? 0) > 0 && !d.main) {
        // A top-level resource with no main frame must be the fallback of an entry point.
        expect(
          d.entryPoints!.some((ep) => ep.fallbackToModuleResource),
          `${d.type}: the schema's top-level resource is served by no frame`,
        ).toBe(true);
      }
    }
  });

  it('descriptors are internally consistent', () => {
    for (const d of MODULE_TYPE_DESCRIPTORS) {
      expect(d.doc).toMatch(/^https:\/\/developer\.atlassian\.com\/platform\/forge\//);
      expect(d.label.length).toBeGreaterThan(0);
      const suffixes = (d.entryPoints ?? []).map((ep) => ep.suffix).concat(d.main?.suffix ? [d.main.suffix] : []);
      expect(new Set(suffixes).size, `${d.type}: duplicate frame suffix`).toBe(suffixes.length);
      if (d.hostState) {
        expect(frameOrder(d), `${d.type}: hostState.writtenBy names no frame`).toContain(d.hostState.writtenBy);
        expect(frameSuffix(d, d.hostState.writtenBy)).not.toBeUndefined();
      }
    }
  });

  it('the parser\'s custom field set is the registry\'s', () => {
    const fromRegistry = MODULE_TYPE_DESCRIPTORS.filter((d) => d.label === 'Custom Field').map((d) => d.type).sort();
    expect([...CUSTOM_FIELD_MODULE_TYPES].sort()).toEqual(fromRegistry);
  });
});
