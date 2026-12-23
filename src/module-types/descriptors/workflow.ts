/**
 * Module-type registry — `jira:workflowCondition`, `jira:workflowValidator`,
 * `jira:workflowPostFunction`.
 *
 * A workflow rule has no resource of its own: up to three entry points,
 * `create`, `edit` and `view`, are the configuration forms the workflow
 * editor shows, addressed here as `<key>--create` / `--edit` / `--view`. The
 * rule's function is registered by the parser. docs/reference/module-types.md.
 */

import type { ModuleTypeDescriptor } from '../types.js';

function workflowDescriptor(type: string, label: string, slug: string): ModuleTypeDescriptor {
  return {
    type,
    label,
    doc: `https://developer.atlassian.com/platform/forge/manifest-reference/modules/${slug}/`,
    placement: 'none',
    entryPoints: [
      { name: 'create', path: 'create', suffix: '--create' },
      { name: 'edit', path: 'edit', suffix: '--edit' },
      { name: 'view', path: 'view', suffix: '--view' },
    ],
  };
}

export const workflowDescriptors: ModuleTypeDescriptor[] = [
  workflowDescriptor('jira:workflowCondition', 'Workflow Condition', 'jira-workflow-condition'),
  workflowDescriptor('jira:workflowValidator', 'Workflow Validator', 'jira-workflow-validator'),
  workflowDescriptor('jira:workflowPostFunction', 'Workflow PostFunction', 'jira-workflow-post-function'),
];
