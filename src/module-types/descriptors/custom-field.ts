/**
 * Module-type registry — `jira:customField` and `jira:customFieldType`.
 *
 * A custom field is one manifest module with `view` and `edit` entry points,
 * addressed here as `<key>--view` / `<key>--edit`. Each frame is handed what
 * Jira describes to the entry point (reference page § Extension data):
 * `entryPoint`, `fieldId` (`customfield_<n>`), `fieldType` (the field type's
 * ARI), `fieldValue`, `renderContext` and `experience`, beside the issue and
 * project. The data type the manifest declares is not among them. An edit
 * frame's `view.submit(value)` is the host storing the field's value for the
 * issue it rendered on. docs/reference/module-types.md.
 */

import type { ManifestWarning } from '../../manifest.js';
import type { FrameInput, ModuleTypeDescriptor, RawManifestModule } from '../types.js';
import { appUuid } from '../keys.js';

const REFERENCE = 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-custom-field-type/#extension-data';

/** `customfield_<n>` for a field: the same on every channel and across restarts. */
export function customFieldId(manifestKey: string): string {
  // FNV-1a over the key, folded to five digits so it reads like Jira's ids.
  let h = 0x811c9dc5;
  for (let i = 0; i < manifestKey.length; i++) {
    h ^= manifestKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `customfield_${10000 + (h % 90000)}`;
}

/** The field type's ARI, what `extension.fieldType` carries in Forge. */
export function customFieldTypeAri(appId: string, environmentId: string, manifestKey: string): string {
  return `ari:cloud:ecosystem::extension/${appId}/${environmentId}/static/${manifestKey}`;
}

/** The issue a placement names, if any (`extension.issue.key`, else the loose `issueKey`). */
export function contextIssueKey(extension: Record<string, any> | null | undefined): string | undefined {
  const key = extension?.issue?.key ?? extension?.issueKey;
  return typeof key === 'string' && key.length > 0 ? key : undefined;
}

/** A sample value of the field's declared data type, for a field nothing was submitted to. */
export function sampleFieldValue(dataType?: string): unknown {
  switch (dataType) {
    case 'number': return 42;
    case 'string': return 'Sample value';
    case 'user': return { accountId: 'sim-user-001', displayName: 'Sim User' };
    case 'group': return { groupId: 'sim-group-001', name: 'Sim Group' };
    case 'date': return new Date().toISOString().split('T')[0]; // YYYY-MM-DD
    case 'datetime': return new Date().toISOString();
    case 'object': return { key: 'value' };
    default: return 'Sample value';
  }
}

/**
 * The sim renders in one place, the issue view, so the placement is
 * `issue-view` when the entry point lists it (or lists nothing), otherwise
 * the first experience it lists.
 */
function experiencePlacement(experiences: string[] | undefined): string {
  const list = experiences ?? [];
  return list.length === 0 || list.includes('issue-view') ? 'issue-view' : list[0];
}

function describeCustomField({ module, moduleKey, entryPoint, manifest, environmentId, stored }: FrameInput): Record<string, unknown> {
  const placement = experiencePlacement(module?.experience);
  return {
    entryPoint,
    fieldId: customFieldId(moduleKey),
    fieldType: customFieldTypeAri(appUuid(manifest), environmentId, moduleKey),
    renderContext: placement,
    experience: placement,
    fieldValue: stored !== undefined ? stored : sampleFieldValue(module?.fieldDataType),
  };
}

function readOnlyEditWarning(key: string): string {
  return `Custom field "${key}" is readOnly but declares an edit resource. ` +
    `Read-only fields aren't editable by users through the UI or the Edit issue REST API, ` +
    `so Jira never renders the edit entry point; "${key}--edit" is not registered. ` +
    `Remove \`edit:\` or set \`readOnly: false\`.`;
}

/**
 * Without an `experience` list Jira renders its built-in control instead of
 * the custom entry point, so a resource with no list draws a warning.
 */
function lintExperience(mod: RawManifestModule): ManifestWarning[] {
  const warnings: ManifestWarning[] = [];
  const noExperience = (entry: any) => !Array.isArray(entry?.experience) || entry.experience.length === 0;
  const viewResource = mod.view?.resource || mod.resource;
  const editResource = mod.edit?.resource;
  if (viewResource && noExperience(mod.view)) {
    warnings.push({
      level: 'warning',
      message: `Custom field "${mod.key}" has a view resource but no view.experience. ` +
        `In Jira, this field will render the built-in control instead of your custom view UI. ` +
        `Add view.experience (e.g. ["issue-view"]) to your manifest.`,
    });
  }
  if (editResource && mod.readOnly !== true && noExperience(mod.edit)) {
    warnings.push({
      level: 'warning',
      message: `Custom field "${mod.key}" has an edit resource but no edit.experience. ` +
        `In Jira, this field will render the built-in edit control instead of your custom edit UI. ` +
        `Add edit.experience (e.g. ["issue-view", "issue-create", "issue-transition"]) to your manifest.`,
    });
  }
  return warnings;
}

function customFieldDescriptor(type: string, doc: string, omitted?: ModuleTypeDescriptor['omittedEntryPoints']): ModuleTypeDescriptor {
  return {
    type,
    label: 'Custom Field',
    doc,
    placement: 'issue',
    entryPoints: [
      // A legacy top-level `resource` serves the view when `view.resource` is absent.
      { name: 'view', path: 'view', suffix: '--view', fallbackToModuleResource: true },
      {
        name: 'edit',
        path: 'edit',
        suffix: '--edit',
        // "Read-only fields ... aren't editable by users, neither through the
        // UI nor the Edit issue REST API" (reference page § Read-only fields).
        when: (mod) => (mod.readOnly === true ? readOnlyEditWarning(mod.key) : null),
      },
    ],
    ...(omitted ? { omittedEntryPoints: omitted } : {}),
    parse: (mod) => ({
      fieldDataType: mod.type,
      readOnly: mod.readOnly === true,
      valueFunctionKey: mod.value?.function || mod.view?.value?.function,
    }),
    lint: lintExperience,
    describe: describeCustomField,
    hostState: {
      key: 'fieldValue',
      writtenBy: 'edit',
      scope: (extension) => contextIssueKey(extension) ?? '',
      fromSubmit: (payload) => payload,
    },
  };
}

export const customFieldDescriptors: ModuleTypeDescriptor[] = [
  customFieldDescriptor(
    'jira:customField',
    'https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-custom-field/',
  ),
  customFieldDescriptor('jira:customFieldType', REFERENCE, {
    contextConfig: 'The field context configuration entry point (`configurationId`, `configuration`, `fieldContextId`, ' +
      'its `view.submit({ configuration, schema })`) is not modelled; see deferred-issues.md.',
  }),
];
