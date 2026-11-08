/**
 * Module-type registry — the module types that only need a placement: the
 * issue, project, content or space they render on, hydrated from the product
 * API or defaulted. They have one resource, no entry points and no host
 * state. docs/reference/module-types.md.
 */

import type { ModuleTypeDescriptor, PlacementKind } from '../types.js';

const MODULES = 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/';

function placed(type: string, label: string, slug: string, placement: PlacementKind): ModuleTypeDescriptor {
  return { type, label, doc: `${MODULES}${slug}/`, placement };
}

export const placementDescriptors: ModuleTypeDescriptor[] = [
  // Jira issue view: `extension.issue` and `extension.project`.
  placed('jira:issuePanel', 'Issue Panel', 'jira-issue-panel', 'issue'),
  placed('jira:issueActivity', 'Issue Activity', 'jira-issue-activity', 'issue'),
  placed('jira:issueContext', 'Issue Context', 'jira-issue-context', 'issue'),
  placed('jira:issueGlance', 'Issue Glance', 'jira-issue-glance', 'issue'),
  placed('jira:issueAction', 'Issue Action', 'jira-issue-action', 'issue'),
  // Jira project pages: `extension.project`.
  placed('jira:projectPage', 'Project Page', 'jira-project-page', 'project'),
  placed('jira:projectSettingsPage', 'Project Settings Page', 'jira-project-settings-page', 'project'),
  // Confluence content: `extension.content` and `extension.space`.
  placed('confluence:contentAction', 'Content Action', 'confluence-content-action', 'content'),
  placed('confluence:contentBylineItem', 'Content Byline Item', 'confluence-content-byline-item', 'content'),
  placed('confluence:contextMenu', 'Context Menu', 'confluence-context-menu', 'content'),
  // Confluence space: `extension.space`.
  placed('confluence:spacePage', 'Space Page', 'confluence-space-page', 'space'),
  placed('confluence:spaceSettings', 'Space Settings', 'confluence-space-settings', 'space'),
];
