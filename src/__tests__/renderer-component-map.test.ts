/**
 * The renderer's component map against the installed @forge/react.
 *
 * An app runs the real @forge/react, so every node type the package can
 * produce reaches the renderer. A node whose type has no entry in
 * COMPONENT_MAP (renderer/src/component-map.tsx) is drawn as the dashed
 * fallback box. This suite re-derives the node types from the installed
 * package, so a bump that adds one fails here until the map has an entry for
 * it or KNOWN_UNMAPPED says why it has none.
 *
 * The types are derived two ways, and both must be covered:
 *   - what the package exports from each of its entry points, and
 *   - the type strings in its compiled source, which include the types it
 *     produces without exporting them (a text node, the two roots, the rows
 *     and cells of a DynamicTable).
 *
 * The map is read the other way too: an entry for a type the package neither
 * exports nor produces has to be listed in NOT_IN_PACKAGE.
 *
 * A composite such as Comment or Popup sends an element or callback prop as a
 * child wrapper carrying the prop's name. The wrapper names are derived from
 * the source as well, and the map entry of each composite has to place every
 * one of them.
 *
 * The map's keys are read from the source with the TypeScript parser. The
 * renderer is a separate package with its own dependencies, and importing the
 * map would load Atlaskit into this suite.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const PACKAGE_DIR = join(REPO_ROOT, 'node_modules', '@forge', 'react');
const PACKAGE_OUT = join(PACKAGE_DIR, 'out');
const COMPONENT_MAP_FILE = join(REPO_ROOT, 'renderer', 'src', 'component-map.tsx');
const RENDERER_FILE = join(REPO_ROOT, 'renderer', 'src', 'ForgeDocRenderer.tsx');

// ── The lists a person maintains ────────────────────────────────────────

/**
 * PascalCase exports that are not strings and never become a node of their
 * own. Each one cites the file that shows it.
 */
const NOT_A_NODE_TYPE: Record<string, string> = {
  I18nProvider: 'a React context provider around its children (out/hooks/useTranslation.js)',
  Router: 'renders its children, or a SectionMessage with Text and Link when it has no history (out/router/components/Router.js)',
  Route: 'a React context provider around its children, or nothing (out/router/components/Route.js)',
};

/**
 * Types the package produces that the renderer has no entry for. Each is
 * drawn as the fallback box. An entry leaves this list when the map gains it.
 */
const GLOBAL_UI =
  'part of the global:ui layout, a module type the simulator does not model ' +
  '(src/module-types/descriptors/known-bare.ts); of that layout only Global has a map entry';
const KNOWN_UNMAPPED: Record<string, string> = {
  Main: GLOBAL_UI,
  Sidebar: GLOBAL_UI,
  LinkMenuItem: GLOBAL_UI,
  ExpandableMenuItem: GLOBAL_UI,
  FlyOutMenuItem: GLOBAL_UI,
  SearchableFlyoutMenuItems: GLOBAL_UI,
  CreateButton: GLOBAL_UI,
  CreateMenuItem: GLOBAL_UI,
  HelpLink: GLOBAL_UI,
  PersonalSettings: GLOBAL_UI,
  PersonalSettingsItem: GLOBAL_UI,
  ReorderableMenuItems: GLOBAL_UI,
  MenuSection: GLOBAL_UI,
  MenuSpacer: GLOBAL_UI,
  SidebarFooter: GLOBAL_UI,
};

/**
 * Types renderNode() in renderer/src/ForgeDocRenderer.tsx handles itself,
 * ahead of the map lookup. Checked against that file's source below.
 */
const HANDLED_BEFORE_THE_MAP: Record<string, string> = {
  Root: 'the root ForgeReconciler.render() creates (out/reconciler.js); its children are drawn with no wrapper',
  MacroConfig: 'the root ForgeReconciler.addConfig() creates (out/reconciler.js); its children are drawn with no wrapper',
};

/**
 * Map entries for types the installed package neither exports nor produces.
 * Its reconciler passes any type string through, so a hand-built element can
 * still carry one of these names.
 */
const UI_KIT_1 = 'a UI Kit 1 component (@forge/ui 1.x, out/components.js)';
const NOT_IN_PACKAGE: Record<string, string> = {
  App: 'the root of the hand-written sample documents (renderer/src/sample-docs.ts)',
  TextField: `${UI_KIT_1}; @forge/react exports Textfield, with a lowercase f, and an import of TextField is undefined`,
  InlineDialog: UI_KIT_1,
  Table: UI_KIT_1,
  Head: UI_KIT_1,
  Flag: 'a renderer-only entry around @atlaskit/flag; no @forge/react or UI Kit 1 component has this name',
};

// ── What the installed package exports ──────────────────────────────────

const PACKAGE_JSON = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8'));

/** '.' -> '@forge/react', './global' -> '@forge/react/global'. */
const ENTRY_POINTS: string[] = Object.keys(PACKAGE_JSON.exports).map((subpath) =>
  subpath === '.' ? '@forge/react' : `@forge/react/${subpath.slice(2)}`,
);

/**
 * Load every entry point. @forge/react loads @forge/bridge, which reads
 * globalThis.__bridge while its modules evaluate
 * (node_modules/@forge/bridge/out/bridge.js, getCallBridge) and throws when
 * there is none. Nothing here sends a command, so a stand-in is enough, and
 * it is taken away again once the package has loaded.
 */
function loadEntryPoints(): Map<string, Record<string, unknown>> {
  const require = createRequire(join(REPO_ROOT, 'package.json'));
  const g = globalThis as { __bridge?: unknown };
  const hadBridge = '__bridge' in g;
  const previous = g.__bridge;
  if (!hadBridge) g.__bridge = { callBridge: () => undefined };
  try {
    return new Map(ENTRY_POINTS.map((entryPoint) => [entryPoint, require(entryPoint)]));
  } finally {
    if (hadBridge) g.__bridge = previous;
    else delete g.__bridge;
  }
}

const ENTRY_POINT_EXPORTS = loadEntryPoints();

/** type -> where it was found, for the failure message. */
type Found = Map<string, string>;

/**
 * A host component is a string export, and the string is its node type
 * (out/components/ui-kit-components.js: `exports.Badge = 'Badge'`). Any other
 * PascalCase export is taken to be a composite that produces a node named
 * after itself, as DynamicTable does, unless NOT_A_NODE_TYPE says otherwise.
 * Hooks and helpers start with a lowercase letter.
 */
function exportedTypes(): Found {
  const found: Found = new Map();
  for (const [entryPoint, exports] of ENTRY_POINT_EXPORTS) {
    for (const [name, value] of Object.entries(exports)) {
      if (typeof value === 'string') {
        if (/^[A-Z]/.test(value)) found.set(value, `${entryPoint} export ${name}`);
      } else if (/^[A-Z]/.test(name) && value != null && !(name in NOT_A_NODE_TYPE)) {
        found.set(name, `${entryPoint} export ${name}`);
      }
    }
  }
  return found;
}

/** String exports whose name is not their node type, as `name = 'value'`. */
function aliasedStringExports(): string[] {
  const aliased: string[] = [];
  for (const [entryPoint, exports] of ENTRY_POINT_EXPORTS) {
    for (const [name, value] of Object.entries(exports)) {
      if (typeof value === 'string' && value !== name) aliased.push(`${entryPoint}: ${name} = '${value}'`);
    }
  }
  return aliased;
}

/** PascalCase exports that are not strings: the names NOT_A_NODE_TYPE can hold. */
function nonStringPascalExports(): Set<string> {
  const names = new Set<string>();
  for (const exports of ENTRY_POINT_EXPORTS.values()) {
    for (const [name, value] of Object.entries(exports)) {
      if (/^[A-Z]/.test(name) && value != null && typeof value !== 'string') names.add(name);
    }
  }
  return names;
}

// ── What the installed package's source produces ────────────────────────

/**
 * The three ways the compiled package writes a node type:
 *   exports.Badge = 'Badge';                 a host component, exported or not
 *   const Row = 'Row';                       a primitive a composite renders
 *   createElement)({ type: 'String', ...     a node the reconciler creates
 */
const TYPE_PATTERNS: RegExp[] = [
  /^exports\.\w+ = '([A-Z]\w*)';$/gm,
  /^const \w+ = '([A-Z]\w*)';$/gm,
  /createElement\)\(\{ type: '([A-Z]\w*)'/g,
];

function producedTypes(): Found {
  const found: Found = new Map();
  for (const full of packageSourceFiles()) {
    const source = readFileSync(full, 'utf8');
    for (const pattern of TYPE_PATTERNS) {
      for (const match of source.matchAll(pattern)) {
        found.set(match[1], `out/${relative(PACKAGE_OUT, full)}`);
      }
    }
  }
  return found;
}

/** Every compiled file of the package, without its own tests. */
function packageSourceFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        if (entry !== '__test__') walk(full);
      } else if (entry.endsWith('.js')) {
        files.push(full);
      }
    }
  };
  walk(PACKAGE_OUT);
  return files;
}

/**
 * The named wrappers each composite sends, as node type -> prop names.
 *
 * A composite evaluates an element or callback prop inside the app and sends
 * the result as a ContentWrapper child that carries the prop's name
 * (out/components/utils/content-wrapper.js), as in out/components/comment.js:
 *
 *   jsxs)(CommentPrimitive, { ...rest, children: [jsx)(ContentWrapper, { name: "avatar", ...
 *
 * The wrapper is transparent in the map, so an entry that does not look for
 * a name draws that prop wherever its children happen to go, or not at all.
 */
function wrapperNames(): Map<string, { names: string[]; file: string }> {
  const found = new Map<string, { names: string[]; file: string }>();
  for (const full of packageSourceFiles()) {
    const source = readFileSync(full, 'utf8');
    const names = [...source.matchAll(/ContentWrapper, \{ name: "(\w+)"/g)].map((match) => match[1]);
    const file = `out/${relative(PACKAGE_OUT, full)}`;
    if (names.length === 0) {
      // A file that loads the wrapper and never names one writes its
      // wrappers in a way the pattern above no longer matches.
      if (/require\("[^"]*content-wrapper"\)/.test(source)) {
        throw new Error(`${file} loads ContentWrapper, and this test found no named wrapper in it`);
      }
      continue;
    }
    // The element the wrappers are children of, and the type its name stands for.
    const parents = [...source.matchAll(/jsxs?\)\((\w+), \{[^\n]*?ContentWrapper, \{ name: "/g)].map((match) => match[1]);
    if (parents.length !== 1) {
      throw new Error(`${file}: expected one element with named wrappers, found ${parents.length}`);
    }
    const type = source.match(new RegExp(`^const ${parents[0]} = '([A-Z]\\w*)';$`, 'm'))?.[1];
    if (!type) throw new Error(`${file}: cannot tell which node type ${parents[0]} is`);
    found.set(type, { names, file });
  }
  return found;
}

// ── What the renderer handles ───────────────────────────────────────────

/** The COMPONENT_MAP object literal, read from the source: key -> the entry's text. */
function mapEntries(): Map<string, string> {
  const source = ts.createSourceFile(
    COMPONENT_MAP_FILE,
    readFileSync(COMPONENT_MAP_FILE, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  let literal: ts.ObjectLiteralExpression | undefined;
  source.forEachChild((node) => {
    if (!ts.isVariableStatement(node)) return;
    for (const declaration of node.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === 'COMPONENT_MAP' &&
        declaration.initializer &&
        ts.isObjectLiteralExpression(declaration.initializer)
      ) {
        literal = declaration.initializer;
      }
    }
  });
  if (!literal) throw new Error(`No COMPONENT_MAP object literal in ${COMPONENT_MAP_FILE}`);

  const entries = new Map<string, string>();
  for (const property of literal.properties) {
    const name = property.name;
    // A spread or a computed key cannot be read from the source. Fail here
    // so the map is never taken to be smaller than it is.
    if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) {
      throw new Error(
        `COMPONENT_MAP has a member this test cannot read: ${property.getText(source).slice(0, 60)}`,
      );
    }
    entries.set(name.text, property.getText(source));
  }
  return entries;
}

/** The types renderNode() compares doc.type with, ahead of the map lookup. */
function typesHandledBeforeTheMap(): Set<string> {
  const source = readFileSync(RENDERER_FILE, 'utf8');
  return new Set([...source.matchAll(/doc\.type === '(\w+)'/g)].map((match) => match[1]));
}

const EXPORTED = exportedTypes();
const PRODUCED = producedTypes();
/** Every node type the package can hand the renderer. */
const PACKAGE_TYPES: Found = new Map([...PRODUCED, ...EXPORTED]);
const MAP_ENTRIES = mapEntries();
const MAPPED = new Set(MAP_ENTRIES.keys());
const WRAPPER_NAMES = wrapperNames();
const HANDLED_FIRST = typesHandledBeforeTheMap();

describe('the renderer covers the installed @forge/react', () => {
  it('reads real type lists off the package and the renderer', () => {
    // Guards the derivations: if one of them came back short, the coverage
    // check below would pass on what was left.
    expect(ENTRY_POINTS).toContain('@forge/react');
    expect(EXPORTED.size).toBeGreaterThan(80);
    for (const type of ['Text', 'Button', 'Textfield', 'DynamicTable', 'Global', 'CustomFieldEdit']) {
      expect([...EXPORTED.keys()], `exported: ${type}`).toContain(type);
    }
    for (const type of ['String', 'Root', 'MacroConfig', 'Row', 'Cell', 'ContentWrapper', 'DynamicTable', 'Badge']) {
      expect([...PRODUCED.keys()], `in the source: ${type}`).toContain(type);
    }
    expect(MAPPED.size).toBeGreaterThan(80);
    expect([...MAPPED]).toContain('Text');
    expect(WRAPPER_NAMES.get('Comment')?.names).toEqual(['avatar', 'content']);
    expect(WRAPPER_NAMES.get('DynamicTable')?.names).toEqual(['head', 'rows']);
  });

  it('finds every exported host component in the source scan too', () => {
    // The two derivations overlap on string exports. A string export the
    // scan misses means the package writes its types in a way TYPE_PATTERNS
    // no longer matches, and the unexported types would go unseen with it.
    const missed = [...EXPORTED]
      .filter(([type, from]) => typeof exportValue(from) === 'string' && !PRODUCED.has(type))
      .map(([type, from]) => `${type} (${from})`);
    expect(missed, 'TYPE_PATTERNS no longer matches how the package writes these').toEqual([]);
  });

  it('exports every host component under its own node type', () => {
    // The map is keyed by node type and an app imports by export name. An
    // alias such as TextField = 'Textfield' would make an import work that
    // the docs say is undefined.
    expect(aliasedStringExports()).toEqual([]);
  });

  it('has a renderer for every type the package can produce, or says why not', () => {
    const missing = [...PACKAGE_TYPES]
      .filter(([type]) => !MAPPED.has(type) && !HANDLED_FIRST.has(type) && !(type in KNOWN_UNMAPPED))
      .map(([type, from]) => `${type}, from ${from}`)
      .sort();
    expect(
      missing,
      'These node types have no entry in COMPONENT_MAP, so the renderer draws the fallback box for them. ' +
        'Add a renderer to renderer/src/component-map.tsx, or an entry with a reason to KNOWN_UNMAPPED.',
    ).toEqual([]);
  });

  it('places every named wrapper a composite sends', () => {
    // The entry has to mention the name as a string: that is how it tells
    // one wrapper from the other (`child.props?.name === 'avatar'`).
    const unplaced: string[] = [];
    for (const [type, { names, file }] of WRAPPER_NAMES) {
      const entry = MAP_ENTRIES.get(type);
      if (entry === undefined) continue; // the coverage check above reports a missing entry
      for (const name of names) {
        if (!new RegExp(`['"]${name}['"]`).test(entry)) unplaced.push(`${type}: "${name}" (${file})`);
      }
    }
    expect(
      unplaced,
      'These map entries never look for a wrapper the package sends under this name, ' +
        'so the prop it carries is drawn in the wrong place or not at all.',
    ).toEqual([]);
  });

  it('lists nothing in KNOWN_UNMAPPED that is mapped or gone from the package', () => {
    const nowMapped = Object.keys(KNOWN_UNMAPPED).filter((type) => MAPPED.has(type));
    const gone = Object.keys(KNOWN_UNMAPPED).filter((type) => !PACKAGE_TYPES.has(type));
    expect(nowMapped, 'COMPONENT_MAP has these now: remove them from KNOWN_UNMAPPED').toEqual([]);
    expect(gone, '@forge/react no longer has these: remove them from KNOWN_UNMAPPED').toEqual([]);
  });

  it('lists nothing in NOT_A_NODE_TYPE that the package no longer exports', () => {
    const exported = nonStringPascalExports();
    const stale = Object.keys(NOT_A_NODE_TYPE).filter((name) => !exported.has(name));
    expect(stale, 'remove these from NOT_A_NODE_TYPE').toEqual([]);
  });

  it('lists in HANDLED_BEFORE_THE_MAP exactly the types renderNode() handles itself', () => {
    expect(Object.keys(HANDLED_BEFORE_THE_MAP).sort()).toEqual([...HANDLED_FIRST].sort());
    const notProduced = [...HANDLED_FIRST].filter((type) => !PACKAGE_TYPES.has(type));
    expect(notProduced, '@forge/react no longer produces these').toEqual([]);
  });

  it('accounts for every map entry the package neither exports nor produces', () => {
    const unexplained = [...MAPPED].filter((type) => !PACKAGE_TYPES.has(type) && !(type in NOT_IN_PACKAGE)).sort();
    expect(
      unexplained,
      'COMPONENT_MAP has entries for types the installed @forge/react does not have. ' +
        'Add each to NOT_IN_PACKAGE with where the type comes from, or delete the entry.',
    ).toEqual([]);
  });

  it('lists nothing in NOT_IN_PACKAGE that the package has or the map lacks', () => {
    const inPackage = Object.keys(NOT_IN_PACKAGE).filter((type) => PACKAGE_TYPES.has(type));
    const notInMap = Object.keys(NOT_IN_PACKAGE).filter((type) => !MAPPED.has(type));
    expect(inPackage, '@forge/react has these now: remove them from NOT_IN_PACKAGE').toEqual([]);
    expect(notInMap, 'COMPONENT_MAP has no such entry: remove them from NOT_IN_PACKAGE').toEqual([]);
  });
});

/** The value behind a "<entry point> export <name>" label. */
function exportValue(from: string): unknown {
  const [entryPoint, name] = from.split(' export ');
  return ENTRY_POINT_EXPORTS.get(entryPoint)?.[name];
}
