/**
 * Tests for jira:customField and jira:customFieldType manifest parsing,
 * module picker grouping, and context enrichment.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  parseManifestContent,
  type ManifestUIModule,
} from '../manifest.js';
import {
  generateModulePickerHtml,
  computeModulePageGroups,
  generateModulePageEntry,
  detectModuleType,
  type DetectedModule,
} from '../dev-command.js';
import { buildDefaultContext, customFieldId } from '../context.js';

// ── Manifest Parsing ──────────────────────────────────────────────────

describe('jira:customField manifest parsing', () => {
  it('should extract view and edit sub-modules from custom field', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: story-points
      name: Story Points
      description: Track story points
      type: number
      resolver:
        function: resolver
      view:
        resource: sp-view
        render: native
      edit:
        resource: sp-edit
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: sp-view
    path: src/view.tsx
  - key: sp-edit
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);

    const modules = manifest.uiModules;
    expect(modules).toHaveLength(2);

    // View sub-module
    const view = modules.find((m) => m.key === 'story-points--view');
    expect(view).toBeDefined();
    expect(view!.type).toBe('jira:customField');
    expect(view!.viewMode).toBe('view');
    expect(view!.resourceKey).toBe('sp-view');
    expect(view!.fieldDataType).toBe('number');
    expect(view!.manifestKey).toBe('story-points');
    expect(view!.title).toBe('Story Points (View)');
    expect(view!.resolverFunctionKey).toBe('resolver');

    // Edit sub-module
    const edit = modules.find((m) => m.key === 'story-points--edit');
    expect(edit).toBeDefined();
    expect(edit!.type).toBe('jira:customField');
    expect(edit!.viewMode).toBe('edit');
    expect(edit!.resourceKey).toBe('sp-edit');
    expect(edit!.fieldDataType).toBe('number');
    expect(edit!.manifestKey).toBe('story-points');
    expect(edit!.title).toBe('Story Points (Edit)');
  });

  it('should handle view-only custom field (no edit)', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: computed-score
      name: Computed Score
      description: Auto-computed field
      type: number
      readOnly: true
      resolver:
        function: resolver
      view:
        resource: score-view
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: score-view
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    const modules = manifest.uiModules;
    expect(modules).toHaveLength(1);

    const view = modules[0];
    expect(view.key).toBe('computed-score--view');
    expect(view.viewMode).toBe('view');
    expect(view.readOnly).toBe(true);
    // No edit sub-module
    expect(modules.find((m) => m.key === 'computed-score--edit')).toBeUndefined();
  });

  it('a readOnly field with an edit resource gets no edit sub-module, with a warning', () => {
    // Read-only fields aren't editable by users through the UI or the Edit
    // issue REST API, so Jira never renders the edit entry point.
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: locked-score
      name: Locked Score
      description: Computed by the app
      type: number
      readOnly: true
      resolver:
        function: resolver
      view:
        resource: score-view
        render: native
        experience:
          - issue-view
      edit:
        resource: score-edit
        render: native
        experience:
          - issue-view
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: score-view
    path: src/view.tsx
  - key: score-edit
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);
    expect(manifest.uiModules.map((m) => m.key)).toEqual(['locked-score--view']);
    expect(manifest.uiModules[0].readOnly).toBe(true);
    const warning = manifest.warnings.find((w) => w.message.includes('"locked-score"') && w.message.includes('readOnly'));
    expect(warning?.level).toBe('warning');
    expect(warning?.message).toContain('"locked-score--edit" is not registered');
    // The ignored entry point draws no "no edit.experience" warning either.
    expect(manifest.warnings.find((w) => w.message.includes('edit.experience'))).toBeUndefined();
  });

  it('records each entry point\'s experience list on its sub-module', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: exp-field
      name: Exp Field
      description: Experiences
      type: string
      resolver:
        function: resolver
      view:
        resource: v
        render: native
        experience:
          - issue-view
          - portal-view
      edit:
        resource: e
        render: native
        experience:
          - issue-create
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: v
    path: src/view.tsx
  - key: e
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);
    expect(manifest.uiModules.find((m) => m.key === 'exp-field--view')!.experience).toEqual(['issue-view', 'portal-view']);
    expect(manifest.uiModules.find((m) => m.key === 'exp-field--edit')!.experience).toEqual(['issue-create']);
  });

  it('should extract value function key', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: auto-field
      name: Auto Field
      description: Field with value function
      type: string
      resolver:
        function: resolver
      view:
        resource: auto-view
        render: native
        value:
          function: compute-value
      value:
        function: compute-value-alt
  function:
    - key: resolver
      handler: index.handler
    - key: compute-value
      handler: value.handler
    - key: compute-value-alt
      handler: value-alt.handler
resources:
  - key: auto-view
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    const view = manifest.uiModules.find((m) => m.key === 'auto-field--view');
    expect(view).toBeDefined();
    // top-level value.function takes priority, fallback to view.value.function
    expect(view!.valueFunctionKey).toBe('compute-value-alt');
  });

  it('should handle jira:customFieldType the same way', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customFieldType:
    - key: my-field-type
      name: Custom Type
      description: A reusable field type
      type: string
      resolver:
        function: resolver
      view:
        resource: type-view
        render: native
      edit:
        resource: type-edit
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: type-view
    path: src/view.tsx
  - key: type-edit
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);

    const modules = manifest.uiModules;
    expect(modules).toHaveLength(2);
    expect(modules.find((m) => m.key === 'my-field-type--view')).toBeDefined();
    expect(modules.find((m) => m.key === 'my-field-type--edit')).toBeDefined();
    expect(modules[0].type).toBe('jira:customFieldType');
  });

  it('should handle custom field with i18n name', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: i18n-field
      name:
        i18n: field.name
      description: A field
      type: string
      resolver:
        function: resolver
      view:
        resource: field-view
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: field-view
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    const view = manifest.uiModules.find((m) => m.key === 'i18n-field--view');
    expect(view).toBeDefined();
    expect(view!.title).toBe('field.name (View)');
  });

  it('should skip custom field entries without a key', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - name: No Key Field
      description: Missing key
      type: string
      view:
        resource: nk-view
resources:
  - key: nk-view
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    expect(manifest.uiModules).toHaveLength(0);
  });

  it('should handle custom field with top-level resource (legacy)', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: legacy-field
      name: Legacy Field
      description: Uses top-level resource
      type: string
      resource: main
      resolver:
        function: resolver
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: main
    path: src/index.tsx
app:
  runtime:
    name: nodejs22.x
`);

    // Top-level resource falls through to view sub-module
    const view = manifest.uiModules.find((m) => m.key === 'legacy-field--view');
    expect(view).toBeDefined();
    expect(view!.resourceKey).toBe('main');
    expect(view!.viewMode).toBe('view');
  });

  it('should handle multiple custom fields in one manifest', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: field-a
      name: Field A
      description: First field
      type: number
      resolver:
        function: resolver
      view:
        resource: a-view
        render: native
      edit:
        resource: a-edit
        render: native
    - key: field-b
      name: Field B
      description: Second field
      type: string
      resolver:
        function: resolver
      view:
        resource: b-view
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: a-view
    path: src/a-view.tsx
  - key: a-edit
    path: src/a-edit.tsx
  - key: b-view
    path: src/b-view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    expect(manifest.uiModules).toHaveLength(3); // a-view, a-edit, b-view
    expect(manifest.uiModules.find((m) => m.key === 'field-a--view')).toBeDefined();
    expect(manifest.uiModules.find((m) => m.key === 'field-a--edit')).toBeDefined();
    expect(manifest.uiModules.find((m) => m.key === 'field-b--view')).toBeDefined();
  });

  it('should coexist with regular UI modules', () => {
    const manifest = parseManifestContent(`
modules:
  jira:issuePanel:
    - key: my-panel
      title: My Panel
      resource: main
      resolver:
        function: resolver
      render: native
  jira:customField:
    - key: my-field
      name: My Field
      description: A field
      type: number
      resolver:
        function: resolver
      view:
        resource: field-view
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: main
    path: src/index.tsx
  - key: field-view
    path: src/field-view.tsx
app:
  runtime:
    name: nodejs22.x
`);

    expect(manifest.uiModules).toHaveLength(2); // panel + field-view
    expect(manifest.uiModules.find((m) => m.key === 'my-panel')).toBeDefined();
    expect(manifest.uiModules.find((m) => m.key === 'my-field--view')).toBeDefined();
  });
});

// ── Module Picker ─────────────────────────────────────────────────────

describe('custom field module picker', () => {
  function makeMockDetected(mod: Partial<ManifestUIModule> & { key: string; type: string }, mode: 'uikit' | 'customui' = 'uikit'): DetectedModule {
    return {
      module: {
        key: mod.key,
        type: mod.type,
        title: mod.title,
        resourceKey: mod.resourceKey || 'main',
        viewMode: mod.viewMode,
        fieldDataType: mod.fieldDataType,
        readOnly: mod.readOnly,
      } as ManifestUIModule,
      resourcePath: '/fake/path',
      mode,
    };
  }

  it('should group view and edit into a single clickable row', () => {
    const modules: DetectedModule[] = [
      makeMockDetected({ key: 'points--view', type: 'jira:customField', title: 'Points (View)', viewMode: 'view', fieldDataType: 'number' }),
      makeMockDetected({ key: 'points--edit', type: 'jira:customField', title: 'Points (Edit)', viewMode: 'edit', fieldDataType: 'number' }),
    ];

    const html = generateModulePickerHtml(modules);

    // Should have "points" as the base key displayed
    expect(html).toContain('points');
    // Should link to combined page at /module/points/
    expect(html).toContain('href="/module/points/"');
    // Should have Custom Field badge
    expect(html).toContain('Custom Field');
    // Should have the field type badge
    expect(html).toContain('number');
    // Should show view + edit modes
    expect(html).toContain('view + edit');
    // Should show 1 module (grouped), not 2
    expect(html).toContain('1 UI module');
  });

  it('should show view-only field as single row', () => {
    const modules: DetectedModule[] = [
      makeMockDetected({ key: 'score--view', type: 'jira:customField', title: 'Score (View)', viewMode: 'view', fieldDataType: 'number' }),
    ];

    const html = generateModulePickerHtml(modules);
    expect(html).toContain('href="/module/score/"');
    expect(html).toContain('view');
    expect(html).not.toContain('view + edit');
  });

  it('should show regular modules alongside custom field modules', () => {
    const modules: DetectedModule[] = [
      makeMockDetected({ key: 'my-panel', type: 'jira:issuePanel', title: 'My Panel' }),
      makeMockDetected({ key: 'field--view', type: 'jira:customField', title: 'Field (View)', viewMode: 'view', fieldDataType: 'string' }),
      makeMockDetected({ key: 'field--edit', type: 'jira:customField', title: 'Field (Edit)', viewMode: 'edit', fieldDataType: 'string' }),
    ];

    const html = generateModulePickerHtml(modules);
    expect(html).toContain('my-panel');
    expect(html).toContain('Custom Field');
    expect(html).toContain('2 UI modules'); // 1 regular + 1 grouped custom field
  });
});

// ── Context ───────────────────────────────────────────────────────────
//
// What an entry point is handed, per the module reference's "Extension data"
// table: entryPoint, fieldId, fieldType (the field type's ARI), fieldValue
// (typed as the field's data type), renderContext, experience — and
// context.moduleKey is the manifest module's key, not the sub-module's.

describe('custom field context', () => {
  const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: points
      name: Points
      description: Story points
      type: number
      resolver:
        function: resolver
      view:
        resource: v
        render: native
        experience:
          - issue-view
      edit:
        resource: e
        render: native
        experience:
          - issue-create
          - issue-transition
    - key: owner
      name: Owner
      description: A user
      type: user
      view:
        resource: v
        render: native
    - key: team
      name: Team
      description: A group
      type: group
      view:
        resource: v
        render: native
    - key: due
      name: Due
      description: A date
      type: date
      view:
        resource: v
        render: native
    - key: seen
      name: Seen
      description: A datetime
      type: datetime
      view:
        resource: v
        render: native
    - key: data
      name: Data
      description: An object
      type: object
      view:
        resource: v
        render: native
    - key: label
      name: Label
      description: A string
      type: string
      view:
        resource: v
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: v
    path: src/view.tsx
  - key: e
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/cf-context-app
`);
  const ctxFor = (key: string, extra?: Record<string, any>) =>
    buildDefaultContext(key, 'jira:customField', null, extra, manifest);

  it('reports the manifest key and the placement Jira describes to the view entry point', () => {
    const ctx = ctxFor('points--view');
    expect(ctx.moduleKey).toBe('points');
    expect(ctx.extension).toEqual({
      type: 'jira:customField',
      entryPoint: 'view',
      fieldId: customFieldId('points'),
      fieldType: 'ari:cloud:ecosystem::extension/cf-context-app/sim-env/static/points',
      renderContext: 'issue-view',
      experience: 'issue-view',
      fieldValue: 42,
    });
  });

  it('the edit entry point names itself and places itself by its own experience list', () => {
    const ctx = ctxFor('points--edit');
    expect(ctx.moduleKey).toBe('points');
    expect(ctx.extension.entryPoint).toBe('edit');
    expect(ctx.extension.fieldId).toBe(customFieldId('points'));
    expect(ctx.extension.renderContext).toBe('issue-create');
    expect(ctx.extension.experience).toBe('issue-create');
  });

  it('fieldValue is a sample of the declared data type', () => {
    expect(ctxFor('points--view').extension.fieldValue).toBe(42);
    expect(ctxFor('label--view').extension.fieldValue).toBe('Sample value');
    expect(ctxFor('owner--view').extension.fieldValue).toEqual({ accountId: 'sim-user-001', displayName: 'Sim User' });
    expect(ctxFor('team--view').extension.fieldValue).toEqual({ groupId: 'sim-group-001', name: 'Sim Group' });
    expect(ctxFor('due--view').extension.fieldValue).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ctxFor('seen--view').extension.fieldValue).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(typeof ctxFor('data--view').extension.fieldValue).toBe('object');
  });

  it('never exposes the data type as fieldType', () => {
    expect(ctxFor('points--view').extension.fieldType).not.toBe('number');
    expect(ctxFor('label--view').extension.fieldType).toMatch(/^ari:cloud:ecosystem::extension\//);
  });

  it('keys the caller sets win; the rest are filled in', () => {
    const ctx = ctxFor('points--view', { fieldValue: 0, renderContext: 'issue-create' });
    expect(ctx.extension.fieldValue).toBe(0);
    expect(ctx.extension.renderContext).toBe('issue-create');
    expect(ctx.extension.entryPoint).toBe('view');
    expect(ctx.extension.fieldId).toBe(customFieldId('points'));
  });

  it('a key the manifest does not know still gets the placement keys', () => {
    const ctx = buildDefaultContext('field--view', 'jira:customField');
    expect(ctx.moduleKey).toBe('field--view');
    expect(ctx.extension.entryPoint).toBe('view');
    expect(ctx.extension.fieldId).toBe(customFieldId('field--view'));
    expect(ctx.extension.fieldType).toBe('ari:cloud:ecosystem::extension/sim-app/sim-env/static/field--view');
    expect(ctx.extension.fieldValue).toBe('Sample value');
  });

  it('should not add field keys for non-custom-field modules', () => {
    const ctx = buildDefaultContext('my-panel', 'jira:issuePanel');
    expect(ctx.extension).toEqual({ type: 'jira:issuePanel' });
  });

  it('treats jira:customFieldType the same way', () => {
    const typed = parseManifestContent(`
modules:
  jira:customFieldType:
    - key: score
      name: Score
      description: A score
      type: number
      view:
        resource: v
        render: native
resources:
  - key: v
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
  id: ari:cloud:ecosystem::app/cf-type-app
`);
    const ctx = buildDefaultContext('score--view', 'jira:customFieldType', null, undefined, typed);
    expect(ctx.moduleKey).toBe('score');
    expect(ctx.extension.fieldValue).toBe(42);
    expect(ctx.extension.fieldType).toBe('ari:cloud:ecosystem::extension/cf-type-app/sim-env/static/score');
  });
});

// ── Combined Custom Field Page ────────────────────────────────────────
//
// The combined custom-field page is now a top-level Atlaskit React document
// (ForgeSimModulePage), not hand-rolled HTML. The dev server groups the
// `--view`/`--edit` split modules into one ModulePageGroup and generates a
// Vite entry that mounts ForgeSimModulePage. These tests assert that grouping
// + entry contract; the parent-page UI is covered by module-page.test.tsx.

describe('custom field combined page', () => {
  function cfModule(key: string, title: string, fieldDataType: string): DetectedModule {
    return {
      module: {
        key,
        type: 'jira:customField',
        title,
        resourceKey: 'main',
        fieldDataType,
      } as ManifestUIModule,
      resourcePath: '/fake/path',
      mode: 'uikit',
    };
  }

  it('groups view and edit into a single custom-field page group', () => {
    const groups = computeModulePageGroups([
      cfModule('priority-score--view', 'Priority Score (View)', 'number'),
      cfModule('priority-score--edit', 'Priority Score (Edit)', 'number'),
    ]);

    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.baseKey).toBe('priority-score');
    expect(g.badge).toBe('Custom Field');
    expect(g.submitMode).toBe('edit');
    expect(g.title).toBe('Priority Score');
    expect(g.fieldDataType).toBe('number');
    expect(g.modes.map((m) => m.mode)).toEqual(['view', 'edit']);
    expect(g.modes.map((m) => m.label)).toEqual(['View', 'Edit']);
  });

  it('orders view before edit regardless of manifest order', () => {
    const groups = computeModulePageGroups([
      cfModule('f--edit', 'F (Edit)', 'string'),
      cfModule('f--view', 'F (View)', 'string'),
    ]);
    expect(groups[0].modes.map((m) => m.mode)).toEqual(['view', 'edit']);
  });

  it('supports a view-only custom-field group', () => {
    const groups = computeModulePageGroups([cfModule('computed--view', 'Computed (View)', 'number')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].modes.map((m) => m.mode)).toEqual(['view']);
  });

  it('supports an edit-only custom-field group', () => {
    const groups = computeModulePageGroups([cfModule('manual--edit', 'Manual (Edit)', 'string')]);
    expect(groups).toHaveLength(1);
    expect(groups[0].modes.map((m) => m.mode)).toEqual(['edit']);
  });

  it('generates an entry that mounts ForgeSimModulePage with the data type in props (the renderer\'s fieldType prop)', () => {
    const [group] = computeModulePageGroups([
      cfModule('priority-score--view', 'Priority Score (View)', 'number'),
      cfModule('priority-score--edit', 'Priority Score (Edit)', 'number'),
    ]);
    const entry = generateModulePageEntry(group, 5174, []);

    expect(entry).toContain('ForgeSimModulePage');
    // The WebSocket port rides in index.html's bridge config now
    // (generateIndexHtml → bridgeScriptTag); the entry only asserts the
    // bundle landed before mounting.
    expect(entry).toContain('window.__forgeSimBridge');
    expect(entry).toContain('"baseKey":"priority-score"');
    expect(entry).toContain('"badge":"Custom Field"');
    expect(entry).toContain('"submitMode":"edit"');
    expect(entry).toContain('"fieldType":"number"');
    // The parent realm never runs the dev app.
    expect(entry).not.toContain('ForgeSimShell');
  });

  it('threads parity warnings into the entry props', () => {
    const [group] = computeModulePageGroups([
      cfModule('test--view', 'Test (View)', 'string'),
      cfModule('test--edit', 'Test (Edit)', 'string'),
    ]);
    const entry = generateModulePageEntry(group, 5174, [
      'Custom field "test" has a view resource but no view.experience.',
    ]);
    expect(entry).toContain('no view.experience');
  });
});

// ── Experience Warnings ───────────────────────────────────────────────

describe('custom field experience warnings', () => {
  it('should warn when view has resource but no experience', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: no-exp
      name: No Experience
      description: Missing experience
      type: number
      resolver:
        function: resolver
      view:
        resource: v
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: v
    path: src/view.tsx
app:
  runtime:
    name: nodejs22.x
`);
    const viewWarning = manifest.warnings.find((w) => w.message.includes('"no-exp"') && w.message.includes('view.experience'));
    expect(viewWarning).toBeDefined();
    expect(viewWarning!.level).toBe('warning');
  });

  it('should warn when edit has resource but no experience', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: no-edit-exp
      name: No Edit Experience
      description: Missing edit experience
      type: number
      resolver:
        function: resolver
      view:
        resource: v
        render: native
        experience:
          - issue-view
      edit:
        resource: e
        render: native
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: v
    path: src/view.tsx
  - key: e
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);
    // View should NOT warn (has experience)
    const viewWarning = manifest.warnings.find((w) => w.message.includes('"no-edit-exp"') && w.message.includes('view.experience'));
    expect(viewWarning).toBeUndefined();
    // Edit SHOULD warn
    const editWarning = manifest.warnings.find((w) => w.message.includes('"no-edit-exp"') && w.message.includes('edit.experience'));
    expect(editWarning).toBeDefined();
  });

  it('should not warn when experience is provided', () => {
    const manifest = parseManifestContent(`
modules:
  jira:customField:
    - key: has-exp
      name: Has Experience
      description: Has experience
      type: number
      resolver:
        function: resolver
      view:
        resource: v
        render: native
        experience:
          - issue-view
      edit:
        resource: e
        render: native
        experience:
          - issue-view
          - issue-create
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: v
    path: src/view.tsx
  - key: e
    path: src/edit.tsx
app:
  runtime:
    name: nodejs22.x
`);
    const cfWarnings = manifest.warnings.filter((w) => w.message.includes('"has-exp"'));
    expect(cfWarnings).toHaveLength(0);
  });
});
