/**
 * Module-type registry — types whose reference page lists extension data
 * the sim has no hydrator for: the Confluence context menu, the Jira Service
 * Management portal modules and the Bitbucket pull request modules. Each
 * gets a canned sample of every key its page lists, so app code reading
 * `extension.request.key` or `extension.pullRequest.id` finds the documented
 * shape; a caller's own keys win, one level into an object.
 *
 * Every page lists `location`, "the full URL of the host page where this
 * module is displayed", and none says what the URL looks like. The URLs
 * here are built from the site and the sample ids in the shape the product
 * uses today; treat them as samples, not as a contract.
 * docs/reference/module-types.md.
 */

import type { FrameInput, ModuleTypeDescriptor } from '../types.js';

const MODULES = 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/';
const DEFAULT_SITE = 'https://sim-site.atlassian.net';

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** A nested key the caller already set (`request.key`), else the sample. */
function given<T>(extension: Readonly<Record<string, unknown>>, object: string, key: string, sample: T): T {
  const holder = extension[object];
  const value = isObject(holder) ? holder[key] : undefined;
  return (value === undefined ? sample : value) as T;
}

// ── confluence:contextMenu ──────────────────────────────────────────────

/** What a render with no selection of its own is handed as `selectedText`. */
export const SAMPLE_SELECTED_TEXT = 'Sample selected text';

/**
 * § Extension context: `selectedText` ("the text selected on a page or a
 * blog for which context menu is opened"), `content.subtype` (string or
 * null) and `location`, on top of the content and space the placement
 * hydrates. The subtype is `null`, the documented value when there is none,
 * and is added only to a content the placement supplied.
 */
function describeContextMenu({ extension, siteUrl }: FrameInput): Record<string, unknown> {
  const site = siteUrl ?? DEFAULT_SITE;
  const content = isObject(extension.content) ? extension.content : undefined;
  const space = isObject(extension.space) ? extension.space : undefined;
  const location = content?.id !== undefined && space?.key !== undefined
    ? `${site}/wiki/spaces/${space.key}/pages/${content.id}`
    : `${site}/wiki`;
  return {
    selectedText: SAMPLE_SELECTED_TEXT,
    ...(content ? { content: { subtype: null } } : {}),
    location,
  };
}

export const contextMenuDescriptor: ModuleTypeDescriptor = {
  type: 'confluence:contextMenu',
  label: 'Context Menu',
  doc: `${MODULES}confluence-context-menu/`,
  placement: 'content',
  describe: describeContextMenu,
};

// ── Jira Service Management portal modules ──────────────────────────────

/** The one simulated service desk, request type and request. */
export const SIM_PORTAL_ID = 1;
export const SIM_REQUEST_TYPE_ID = 1;
export const SIM_REQUEST_KEY = 'SIM-1';

type PortalPage = 'help_center' | 'portal' | 'create_request' | 'view_request' | 'profile' | 'my_requests';
const PORTAL_PAGES: readonly PortalPage[] = ['help_center', 'portal', 'create_request', 'view_request', 'profile', 'my_requests'];

/** The customer portal URL of a page, for `location`. */
function portalLocation(site: string, page: PortalPage, portalId: unknown, typeId: unknown, requestKey: unknown): string {
  const base = `${site}/servicedesk/customer`;
  switch (page) {
    case 'help_center': return `${base}/portals`;
    case 'portal': return `${base}/portal/${portalId}`;
    case 'create_request': return `${base}/portal/${portalId}/create/${typeId}`;
    case 'view_request': return `${base}/portal/${portalId}/${requestKey}`;
    case 'profile': return `${base}/user/profile`;
    case 'my_requests': return `${base}/user/requests`;
  }
}

/**
 * The keys a portal page carries. The request modules' pages list them
 * outright. The header, subheader and footer pages list `page` (one of the
 * six values above) and say `portal.id`, `request.typeId` and `request.key`
 * are present "depending on the page where it is rendered" without saying
 * which page has which; the split below is the obvious reading (a portal
 * has an id, a create form also a request type, a request view also a key).
 */
function portalKeys(
  { extension, siteUrl }: FrameInput,
  page: PortalPage,
  options: { reportPage: boolean },
): Record<string, unknown> {
  const site = siteUrl ?? DEFAULT_SITE;
  const hasPortal = page === 'portal' || page === 'create_request' || page === 'view_request';
  const hasType = page === 'create_request' || page === 'view_request';
  const hasKey = page === 'view_request';
  const portalId = given(extension, 'portal', 'id', SIM_PORTAL_ID);
  const typeId = given(extension, 'request', 'typeId', SIM_REQUEST_TYPE_ID);
  const requestKey = given(extension, 'request', 'key', SIM_REQUEST_KEY);
  const request = { ...(hasType ? { typeId: SIM_REQUEST_TYPE_ID } : {}), ...(hasKey ? { key: SIM_REQUEST_KEY } : {}) };
  return {
    ...(options.reportPage ? { page } : {}),
    ...(hasPortal ? { portal: { id: SIM_PORTAL_ID } } : {}),
    ...(hasType ? { request } : {}),
    location: portalLocation(site, page, portalId, typeId, requestKey),
  };
}

function portal(
  name: string,
  label: string,
  slug: string,
  describe: (input: FrameInput) => Record<string, unknown>,
): ModuleTypeDescriptor {
  return {
    type: `jiraServiceManagement:${name}`,
    label,
    doc: `${MODULES}jira-service-management-${slug}/`,
    placement: 'none',
    describe,
  };
}

/** `type`, `portal.id`, `request.key`, `request.typeId`, `location`. */
const onRequest = (input: FrameInput) => portalKeys(input, 'view_request', { reportPage: false });
/** `type`, `portal.id`, `request.typeId`, `location`: the request does not exist yet. */
const onCreate = (input: FrameInput) => portalKeys(input, 'create_request', { reportPage: false });
/** `page` and the keys that page has; a caller's `page` picks them, a request view by default. */
const onAnyPage = (input: FrameInput) => {
  const asked = input.extension.page;
  const page = PORTAL_PAGES.includes(asked as PortalPage) ? (asked as PortalPage) : 'view_request';
  return portalKeys(input, page, { reportPage: true });
};

export const jsmPortalDescriptors: ModuleTypeDescriptor[] = [
  portal('portalRequestDetail', 'Portal Request Detail', 'portal-request-detail', onRequest),
  portal('portalRequestDetailPanel', 'Portal Request Detail Panel', 'portal-request-detail-panel', onRequest),
  portal('portalRequestViewAction', 'Portal Request View Action', 'portal-request-view-action', onRequest),
  portal('portalRequestCreatePropertyPanel', 'Portal Request Create Property Panel', 'portal-request-create-property-panel', onCreate),
  portal('portalHeader', 'Portal Header', 'portal-header', onAnyPage),
  portal('portalSubheader', 'Portal Subheader', 'portal-subheader', onAnyPage),
  portal('portalFooter', 'Portal Footer', 'portal-footer', onAnyPage),
  // `type`, `page` ("the page where the module is rendered"), `location`.
  portal('portalProfilePanel', 'Portal Profile Panel', 'portal-profile-panel',
    (input) => portalKeys(input, 'profile', { reportPage: true })),
  // `type` and `location` only.
  portal('portalUserMenuAction', 'Portal User Menu Action', 'portal-user-menu-action',
    (input) => portalKeys(input, 'help_center', { reportPage: false })),
];

// ── Bitbucket pull request modules ──────────────────────────────────────

/** "The repository UUID which will be wrapped in `{}`." */
export const SIM_REPOSITORY_UUID = '{00000000-0000-4000-8000-000000000001}';
export const SIM_PULL_REQUEST_ID = 1;

/** `type`, `repository.uuid`, `pullRequest.id` ("integer"), `location`. */
function describePullRequest({ extension }: FrameInput): Record<string, unknown> {
  const id = given(extension, 'pullRequest', 'id', SIM_PULL_REQUEST_ID);
  return {
    repository: { uuid: SIM_REPOSITORY_UUID },
    pullRequest: { id: SIM_PULL_REQUEST_ID },
    // Bitbucket is not on the Jira site; the workspace and repository slugs are the sim's.
    location: `https://bitbucket.org/sim-workspace/sim-repo/pull-requests/${id}`,
  };
}

function pullRequest(name: string, label: string, slug: string): ModuleTypeDescriptor {
  return {
    type: `bitbucket:${name}`,
    label,
    doc: `${MODULES}bitbucket-repository-pull-request-${slug}/`,
    placement: 'none',
    describe: describePullRequest,
  };
}

export const bitbucketPullRequestDescriptors: ModuleTypeDescriptor[] = [
  pullRequest('repoPullRequestAction', 'Pull Request Action', 'action'),
  pullRequest('repoPullRequestCard', 'Pull Request Card', 'card'),
  pullRequest('repoPullRequestOverviewPanel', 'Pull Request Overview Panel', 'overview-panel'),
];
