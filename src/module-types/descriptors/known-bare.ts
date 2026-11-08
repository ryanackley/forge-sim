/**
 * Module-type registry — the UI module types that render with
 * `extension: { type }` only, each with the reason. The registry contract
 * test (src/__tests__/module-type-registry.test.ts) requires every module
 * type in the installed manifest schema that carries a resource to be either
 * described or listed here, so a new upstream type fails CI instead of
 * arriving as a silent bare context. docs/reference/module-types.md.
 */

import type { KnownBareModuleType } from '../types.js';

const MODULES = 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/';

/** `jira:issueNavigatorAction` → `.../jira-issue-navigator-action/`. */
function page(type: string): string {
  const [product, name] = type.split(':');
  const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
  return `${MODULES}${kebab(product)}-${kebab(name)}/`;
}

const NO_EXTRA_DATA = 'The reference page lists no extension data beyond `type`.';
const UNMODELLED = 'The extension data the reference page documents is not modelled; the frame gets `{ type }`. ' +
  'Inject it through the `extension` render option.';
const BACKGROUND_SCRIPT = 'A background script runs beside a host module and shares its context ' +
  '(BACKGROUND_SCRIPT_CONTEXTS in src/manifest.ts).';

const bare = (type: string, reason: string, doc = page(type)): KnownBareModuleType => ({ type, doc, reason });

export const knownBareModuleTypes: KnownBareModuleType[] = [
  // Pages the platform hands nothing beyond the common context.
  bare('jira:globalPage', NO_EXTRA_DATA),
  bare('jira:adminPage', NO_EXTRA_DATA),
  bare('jira:personalSettingsPage', UNMODELLED),
  bare('jira:fullPage', UNMODELLED),
  bare('confluence:globalPage', NO_EXTRA_DATA),
  bare('confluence:globalSettings', UNMODELLED),
  bare('confluence:homepageFeed', UNMODELLED),
  bare('confluence:fullPage', UNMODELLED),
  bare('global:fullPage', UNMODELLED, MODULES),
  bare('global:ui', UNMODELLED, MODULES),

  // Entry points the sim does not model yet.
  bare('jira:dashboardGadget',
    'The `edit` entry point, `gadgetConfiguration`, `dashboard.id` and `gadget.id` are not modelled yet; ' +
    'the frame gets `{ type }`.'),
  bare('dashboards:widget', 'The `edit` entry point and the widget context are not modelled; see deferred-issues.md.', MODULES),
  bare('dashboards:filter', 'The `edit` entry point and the filter context are not modelled; see deferred-issues.md.', MODULES),
  bare('action', 'A Rovo action\'s `config` entry point is registered by the parser (src/manifest.ts) and ' +
    'rendered as a plain module; its context is not modelled.', `${MODULES}action/`),

  // Background scripts.
  bare('jira:issueViewBackgroundScript', BACKGROUND_SCRIPT),
  bare('jira:dashboardBackgroundScript', BACKGROUND_SCRIPT),
  bare('jira:globalBackgroundScript', BACKGROUND_SCRIPT),
  bare('confluence:backgroundScript', BACKGROUND_SCRIPT),
  bare('dashboards:backgroundScript', BACKGROUND_SCRIPT, MODULES),

  // Documented extension data not modelled (see docs/reference/module-contexts.md § Everything else).
  bare('jira:boardAction', UNMODELLED),
  bare('jira:backlogAction', UNMODELLED),
  bare('jira:sprintAction', UNMODELLED),
  bare('jira:issueNavigatorAction', UNMODELLED),
  bare('jira:uiModifications', UNMODELLED),
  bare('confluence:attachmentAction', UNMODELLED),
  bare('confluence:customContent', UNMODELLED),
  bare('confluence:pageBanner', UNMODELLED),
  bare('jiraServiceManagement:assetsImportType', UNMODELLED),
  bare('jiraServiceManagement:organizationPanel', UNMODELLED),
  bare('jiraServiceManagement:portalFooter', UNMODELLED),
  bare('jiraServiceManagement:portalHeader', UNMODELLED),
  bare('jiraServiceManagement:portalProfilePanel', UNMODELLED),
  bare('jiraServiceManagement:portalRequestCreatePropertyPanel', UNMODELLED),
  bare('jiraServiceManagement:portalRequestDetail', UNMODELLED),
  bare('jiraServiceManagement:portalRequestDetailPanel', UNMODELLED),
  bare('jiraServiceManagement:portalRequestViewAction', UNMODELLED),
  bare('jiraServiceManagement:portalSubheader', UNMODELLED),
  bare('jiraServiceManagement:portalUserMenuAction', UNMODELLED),
  bare('jiraServiceManagement:queuePage', UNMODELLED),
  bare('customerServiceManagement:crmImport', UNMODELLED, MODULES),
  bare('customerServiceManagement:queuePage', UNMODELLED, MODULES),
  bare('customerServiceManagement:requestDetail', UNMODELLED, MODULES),
  bare('bitbucket:projectSettingsMenuPage', UNMODELLED, MODULES),
  bare('bitbucket:repoCodeFileViewer', UNMODELLED, MODULES),
  bare('bitbucket:repoCodeOverviewAction', UNMODELLED, MODULES),
  bare('bitbucket:repoCodeOverviewCard', UNMODELLED, MODULES),
  bare('bitbucket:repoCodeOverviewPanel', UNMODELLED, MODULES),
  bare('bitbucket:repoMainMenuPage', UNMODELLED, MODULES),
  bare('bitbucket:repoPullRequestAction', UNMODELLED, MODULES),
  bare('bitbucket:repoPullRequestCard', UNMODELLED, MODULES),
  bare('bitbucket:repoPullRequestOverviewPanel', UNMODELLED, MODULES),
  bare('bitbucket:repoSettingsMenuPage', UNMODELLED, MODULES),
  bare('bitbucket:workspaceGlobalPage', UNMODELLED, MODULES),
  bare('bitbucket:workspacePersonalSettingsPage', UNMODELLED, MODULES),
  bare('bitbucket:workspaceSettingsMenuPage', UNMODELLED, MODULES),
  bare('compass:adminPage', UNMODELLED, MODULES),
  bare('compass:componentPage', UNMODELLED, MODULES),
  bare('compass:globalPage', UNMODELLED, MODULES),
  bare('compass:teamPage', UNMODELLED, MODULES),

  // Not a UI frame: the resource holds translation files.
  bare('automation:i18n', 'Carries translation resources, not a UI frame.', MODULES),
];
