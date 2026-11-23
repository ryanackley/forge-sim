/**
 * Forge Context — builds the full context object returned by
 * view.getContext() and useProductContext().
 *
 * Context shape matches Forge's FullContext type
 * (node_modules/@forge/bridge/out/types.d.ts): accountId, cloudId, siteUrl,
 * moduleKey, extension, environmentId, environmentType, localId, locale,
 * timezone, theme, permissions, license, etc. `theme` and `permissions` are
 * always set — the real `useTheme()` stays null and `usePermissions()` /
 * `checkPermissions()` answer "This feature is not available yet" without
 * them — while `license`, `surfaceColor` and `userAccess` stay absent, as
 * they are for an unlicensed app in a development environment.
 *
 * The extension object contains module-type-specific data:
 *   - jira:issuePanel → { type, issue: { key, id, type, typeId }, project: { key, id } }
 *   - confluence:contentBylineItem → { type, content: { id }, space: { key, id } }
 *   - jira:globalPage → { type }
 *   - macro → { type, content: { id }, space: { key } }
 *   - jira:customFieldType → { type, entryPoint, fieldId, fieldType, fieldValue,
 *     renderContext, experience, issue?, project? }
 *
 * Which placement a module type renders on and what its frames are handed
 * come from the module-type registry (src/module-types/,
 * docs/reference/module-types.md); this file owns the hydrators and the
 * merge order.
 *
 * `moduleKey` is the key the manifest gives the module. A sub-module the
 * parser splits out of one manifest module (`--view` / `--edit` / `--config`)
 * is addressed by its own key but reports the manifest module's, as the
 * platform does: Forge has one module with several entry points.
 */

import type { ForgeSimulator } from './simulator.js';
import {
  runtimePermissions,
  type ManifestUIModule,
  type ParsedManifest,
  type RuntimePermissions,
} from './manifest.js';
import {
  placementOf,
  describeFrameWithState,
  fillDefaults,
  contextFlagForPlacement,
} from './module-types/index.js';
// The custom field helpers kept their import path when they moved into the
// registry (src/module-types/descriptors/custom-field.ts).
export { customFieldId, customFieldTypeAri, contextIssueKey } from './module-types/index.js';

// ── Types ───────────────────────────────────────────────────────────────

export type ForgeColorMode = 'light' | 'dark';

/**
 * `context.theme`: the host's Atlaskit theme state, `Partial<ThemeState>`
 * upstream (node_modules/@forge/bridge/out/types.d.ts FullContext.theme).
 * The documented keys are `colorMode` ("Can be light or dark"), `light`,
 * `dark` and `spacing`:
 * https://developer.atlassian.com/platform/forge/custom-ui-bridge/view/#getcontext
 */
export interface ForgeThemeState {
  colorMode: ForgeColorMode;
  light?: string;
  dark?: string;
  spacing?: string;
  [key: string]: string | undefined;
}

/**
 * The theme state a host reports for a color mode. Theme ids are Atlaskit's
 * defaults (`themeStateDefaults` in @atlaskit/tokens: light → 'light',
 * dark → 'dark', spacing → 'spacing').
 */
export function themeState(colorMode: ForgeColorMode = 'light'): ForgeThemeState {
  return { colorMode, light: 'light', dark: 'dark', spacing: 'spacing' };
}

export interface ForgeContext {
  accountId: string;
  cloudId: string;
  siteUrl: string;
  moduleKey: string;
  environmentId: string;
  environmentType: 'DEVELOPMENT' | 'STAGING' | 'PRODUCTION';
  localId: string;
  locale: string;
  timezone: string;
  extension: Record<string, any>;
  license?: {
    active: boolean;
    type: string;
    billingPeriod?: string;
    isEvaluation?: boolean;
  };
  theme?: ForgeThemeState | null;
  surfaceColor?: string;
  userAccess?: { enabled: boolean; hasAccess: boolean };
  /**
   * What the app was granted, as `RuntimePermissions` upstream: the
   * manifest's scopes and `permissions.external` (see runtimePermissions()
   * in src/manifest.ts). Both fields are optional here only so an override
   * can model an installation that lags the manifest with a partial object.
   */
  permissions?: Partial<RuntimePermissions>;
}

/**
 * Canonical top-level ForgeContext fields. When `options.context` is passed
 * to `buildForgeContext`, fields named in this set are promoted to the top
 * level of the returned ForgeContext (e.g. `context.accountId` → `ctx.accountId`,
 * NOT `ctx.extension.accountId`). Anything else in `options.context` ends up
 * in `extension` (matching legacy behavior, used for things like `issueKey`,
 * custom field state, etc.).
 *
 * `moduleKey` is excluded — it always comes from the render argument.
 * `extension` is excluded — it has its own dedicated option.
 */
const CANONICAL_CONTEXT_FIELDS = new Set<string>([
  'accountId',
  'cloudId',
  'siteUrl',
  'environmentId',
  'environmentType',
  'localId',
  'locale',
  'timezone',
  'license',
  'theme',
  'surfaceColor',
  'userAccess',
  'permissions',
]);

/**
 * Split `options.context` into (canonical top-level overrides, extension overrides).
 * Used in two places below: explicit `options.context` handling and the smart
 * issueKey hydration branch.
 */
function partitionContextOverrides(
  raw: Record<string, unknown> | undefined,
): { canonical: Partial<ForgeContext>; extensionFields: Record<string, unknown> } {
  const canonical: Partial<ForgeContext> = {};
  const extensionFields: Record<string, unknown> = {};
  if (!raw) return { canonical, extensionFields };
  for (const [key, value] of Object.entries(raw)) {
    if (CANONICAL_CONTEXT_FIELDS.has(key)) {
      (canonical as Record<string, unknown>)[key] = value;
    } else {
      extensionFields[key] = value;
    }
  }
  return { canonical, extensionFields };
}

/**
 * The shape accepted by the `context` option on render and invoke surfaces.
 *
 * Canonical ForgeContext fields are typed; anything else (loose fields like
 * `issueKey`, `fieldValue`, custom data) is allowed via the index signature
 * and merged into `extension`.
 *
 * `extension` is deliberately NOT allowed here (`extension?: never`):
 * `context` fields MERGE onto the built context, while extension data
 * REPLACES the whole extension object — mixing the two semantics in one bag
 * is how bugs happen. Pass placement data via the dedicated top-level
 * `extension` option instead. Enforced at runtime too (TypeError with a
 * fix-it hint) since JSON-sourced callers (MCP, CLI `--context`) bypass the
 * compiler.
 */
export type ContextOverride = Omit<Partial<ForgeContext>, 'extension'> & {
  extension?: never;
} & Record<string, unknown>;

export interface RenderContextOptions {
  /**
   * Raw context fields. Canonical ForgeContext fields (`accountId`, `cloudId`,
   * `siteUrl`, `locale`, `timezone`, `environmentId`, `environmentType`,
   * `localId`, `license`, `theme`, `surfaceColor`, `userAccess`, `permissions`)
   * are promoted to the top level of the rendered context — they appear at
   * `ctx.accountId`, NOT `ctx.extension.accountId`. Anything else is merged
   * into `extension`. The same partial-context shape is used by
   * `sim.invoke(fn, payload, { context })`; this is the parallel UI surface.
   *
   * `extension` is not allowed inside this object — use the top-level
   * `extension` option (replace semantics, suppresses hydration).
   */
  context?: ContextOverride;
  /** Jira issue key — fetches issue data to build context */
  issueKey?: string;
  /** Jira project key — fetches project data to build context */
  projectKey?: string;
  /** Confluence content ID — fetches content data to build context */
  contentId?: string;
  /** Confluence space key — fetches space data to build context */
  spaceKey?: string;
  /** Override the full extension object */
  extension?: Record<string, any>;
  /**
   * One-shot macro config injection. For `macro` modules only — surfaced
   * to the component via `useConfig()` as if a previous
   * `renderInlineConfig().save(values)` had set it. This is a per-render
   * override; it doesn't persist into the simulator's saved config
   * map. The MCP `forge_ui_render` tool has accepted this field since it
   * shipped — this in-process equivalent closes the API drift (F3 from
   * run #8). For sticky values across renders, use `sim.ui.setMacroConfig`.
   */
  macroConfig?: Record<string, unknown>;
}

// ── Module-type rules ───────────────────────────────────────────────────
//
// Placement, frame keys and host state per module type live in the registry
// (src/module-types/, docs/reference/module-types.md). The three helpers
// below are its only entry into this file.

/**
 * Which context-hydration CLI flag (if any) a module type benefits from.
 *
 * Publish-gate F5: with no context flags, an issue panel renders its own
 * "no issue context" empty state and nothing points the dev at `--issue`.
 * The dev command uses this to print a targeted startup hint.
 */
export function contextFlagForModuleType(
  moduleType: string,
): '--issue' | '--project' | '--content' | '--space' | null {
  return contextFlagForPlacement(placementOf(moduleType));
}

/**
 * The session-wide placement flags of `forge-sim dev`, narrowed to what one
 * module type can use. A render call names its module, so its shortcut keys
 * apply as given; a dev session's flags are typed once for every module the
 * app has, and an issue must not reach a Confluence space page or a
 * dashboard gadget because the developer passed `--issue` for the panel
 * beside it. `--issue` reaches the types that render on an issue,
 * `--project` the ones that render on a project, `--content` and `--space`
 * the ones that render on content or in a space. `context` is the explicit
 * override and reaches every module.
 */
export function renderOptionsForPlacement(
  options: RenderContextOptions | undefined,
  moduleType: string,
): RenderContextOptions {
  if (!options) return {};
  const placement = placementOf(moduleType);
  const confluence = placement === 'content' || placement === 'space';
  const { issueKey, projectKey, contentId, spaceKey, ...rest } = options;
  return {
    ...rest,
    ...(issueKey !== undefined && placement === 'issue' ? { issueKey } : {}),
    ...(projectKey !== undefined && placement === 'project' ? { projectKey } : {}),
    ...(contentId !== undefined && confluence ? { contentId } : {}),
    ...(spaceKey !== undefined && confluence ? { spaceKey } : {}),
  };
}

/**
 * The placement a module type always has, when the caller named none: the
 * `SIM` project for a type that renders on a project, the `SIM` space for
 * one that renders in a space.
 */
function defaultPlacement(moduleType: string, spaceKey?: string): Record<string, any> | null {
  const placement = placementOf(moduleType);
  if (placement === 'project') {
    return {
      type: moduleType,
      project: { key: 'SIM', id: '10001', type: 'software' },
      projectKey: 'SIM',
      projectId: '10001',
    };
  }
  if (placement === 'space') {
    return {
      type: moduleType,
      space: { key: spaceKey ?? 'SIM', id: '65536' },
      spaceKey: spaceKey ?? 'SIM',
    };
  }
  return null;
}

/**
 * Module-type defaults for the keys still unset: what the type's `describe`
 * says the platform hands this frame. `stored` reads the host-state value
 * for the frame's scope (a submitted field value, a saved macro config), when
 * a store is at hand. Keys the caller set win.
 */
function applyFrameDefaults(
  extension: Record<string, any>,
  moduleType: string,
  module: ManifestUIModule | undefined,
  moduleKey: string,
  manifest: ParsedManifest | null | undefined,
  environmentId: string,
  siteUrl: string,
  stored?: (scope: string) => unknown,
): void {
  fillDefaults(
    moduleType,
    extension,
    describeFrameWithState(moduleType, { module, moduleKey, manifest, environmentId, siteUrl, extension }, stored),
  );
}

// ── Context Builder ─────────────────────────────────────────────────────

/**
 * Build a full ForgeContext for a given module.
 *
 * Top-level canonical field precedence (lowest → highest):
 *   defaults (from connected account) < sticky resolver context
 *     < options.context's canonical fields (if provided)
 *
 * This mirrors `sim.invoke()`'s resolver-side merge order, so the rendered
 * UI's `useProductContext()` and the resolver invokes it triggers see the
 * same view of the world. Sticky context promotion means a user who did
 * `sim.resolver.setContext({ accountId: 'alice' })` before render sees
 * `useProductContext().accountId === 'alice'` without having to repeat
 * themselves in the render options.
 *
 * Resolution order for extension data:
 *   1. Explicit `extension` override — replaces the extension object and
 *      suppresses hydration and the module-type defaults. `options.context`
 *      still applies: canonical fields promote to the top level, loose
 *      fields fill extension gaps (explicit extension keys win).
 *   2. Placement — an item key shortcut (`issueKey`, `contentId`,
 *      `projectKey`) hydrated via the product API, `context: { issueKey }`
 *      on an issue-placed module likewise, else a default placement for
 *      module types that always have one.
 *   3. Raw `context` object — non-canonical fields fill the gaps the
 *      placement left (a hydrated key wins), canonical fields promote to
 *      the top level.
 *   4. Module-type defaults for keys still unset: a custom field's
 *      placement keys and value, a macro's empty config.
 * Every branch reaches 3 and 4, so `{ issueKey, context: { fieldValue } }`
 * is one hydrated issue with that field value.
 *
 * `extension` nested inside `options.context` throws a TypeError — the two
 * options have different semantics (merge vs replace) and must stay separate.
 */
export async function buildForgeContext(
  sim: ForgeSimulator,
  moduleKey: string,
  moduleType: string,
  options: RenderContextOptions = {},
  /**
   * Hydrated placements to reuse. `forge-sim dev` builds a context on every
   * `getContext` and every `invoke`, and against a connected site each
   * hydration is a product API round trip (about 200 ms measured), so the
   * dev server passes one map per session. Headless callers pass none: a
   * render hydrates once.
   */
  placementCache?: PlacementCache,
): Promise<ForgeContext> {
  // `context` merges, `extension` replaces — nesting one inside the other
  // silently mixes the two semantics, so reject it loudly. This is the single
  // runtime choke point for every JSON-sourced caller (MCP tools, CLI
  // --context) that the ContextOverride type can't reach.
  if (options.context && typeof options.context === 'object' && 'extension' in options.context) {
    throw new TypeError(
      `context.extension is not supported — the context option merges fields, but extension ` +
      `data replaces the whole extension object. Pass it via the dedicated top-level option ` +
      `instead: { context: {...}, extension: {...} }.`
    );
  }

  const account = sim.productApi.connectedAccount;
  const sticky = sim.resolver.getContextOverrides();
  const manifest = sim.getManifest();
  const uiModule = manifest?.uiModules.find((m) => m.key === moduleKey);

  // Base context — use real credentials if available
  const base: ForgeContext = {
    accountId: account?.accountId ?? 'sim-user-001',
    cloudId: account?.cloudId ?? 'sim-cloud-001',
    siteUrl: account ? `https://${account.site}` : 'https://sim-site.atlassian.net',
    // A sub-module reports the manifest module's key (see the file header).
    moduleKey: uiModule?.manifestKey ?? moduleKey,
    environmentId: 'sim-env',
    environmentType: 'DEVELOPMENT',
    localId: `forge-sim-${Date.now()}`,
    locale: 'en-US',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    extension: { type: moduleType },
    // Headless there is no host page to read a color mode from; the dev
    // server replaces this with the page's theme (src/dev-server.ts).
    theme: themeState('light'),
    permissions: runtimePermissions(sim.getManifest()),
  };

  // Layer sticky resolver context's canonical fields onto the base. The
  // options.context partitioning below will further override these if the
  // caller named the same field explicitly.
  const baseRecord = base as unknown as Record<string, unknown>;
  for (const field of CANONICAL_CONTEXT_FIELDS) {
    if (sticky[field] !== undefined) {
      baseRecord[field] = sticky[field];
    }
  }

  const { canonical, extensionFields } = partitionContextOverrides(options.context);

  // 1. Explicit extension override → replaces the extension object (over the
  //    bare { type } base) and suppresses hydration and the module-type
  //    defaults. Canonical fields from options.context still promote to the
  //    top level — `context` (merge) + `extension` (replace) together is the
  //    documented fully-mocked combo. Loose (non-canonical) context fields
  //    fill extension gaps, but keys the explicit extension names always win.
  if (options.extension) {
    base.extension = { type: moduleType, ...extensionFields, ...options.extension };
    Object.assign(base, canonical);
    return base;
  }

  // 2. Placement. An item key shortcut hydrates through the product API; so
  //    does `issueKey` inside `context` on a module that renders on an issue
  //    (it lives in extensionFields after partitioning — it's not canonical).
  //    Without either, module types that always have a placement get a
  //    default one. No branch returns early: steps 3 and 4 apply to all.
  const placementKind = placementOf(moduleType);
  let placement: Record<string, any> | null = null;
  const hydrated = (kind: string, id: string, hydrate: () => Promise<Record<string, any>>) =>
    cachedPlacement(placementCache, [account?.site ?? '', kind, moduleType, id].join('\u0000'), hydrate);
  if (options.issueKey) {
    const issueKey = options.issueKey;
    placement = await hydrated('issue', issueKey, () => hydrateJiraIssueContext(sim, moduleType, issueKey));
  } else if (options.contentId) {
    const contentId = options.contentId;
    placement = await hydrated('content', `${contentId}\u0000${options.spaceKey ?? ''}`,
      () => hydrateConfluenceContentContext(sim, moduleType, contentId, options.spaceKey));
  } else if (options.projectKey) {
    const projectKey = options.projectKey;
    placement = await hydrated('project', projectKey, () => hydrateJiraProjectContext(sim, moduleType, projectKey));
  } else if (typeof extensionFields.issueKey === 'string' && placementKind === 'issue') {
    const issueKey = extensionFields.issueKey;
    try {
      placement = await hydrated('issue', issueKey, () => hydrateJiraIssueContext(sim, moduleType, issueKey));
    } catch {
      // Fall through to the plain merge if the lookup itself throws.
    }
  } else if (!options.context) {
    placement = defaultPlacement(moduleType, options.spaceKey);
  }
  base.extension = placement ?? { type: moduleType };

  // 3. Loose context fields fill the gaps the placement left; a hydrated key
  //    wins. Canonical fields go to the top level.
  for (const [key, value] of Object.entries(extensionFields)) {
    if (!(key in base.extension)) {
      base.extension[key] = value;
    }
  }
  Object.assign(base, canonical);

  // 4. Module-type defaults, for keys still unset: what the registry says
  //    the platform hands this frame (a custom field's placement keys and
  //    value, a macro's config), with the value a frame submitted for this
  //    scope when the UI host stored one.
  applyFrameDefaults(
    base.extension, moduleType, uiModule, base.moduleKey, manifest, base.environmentId, base.siteUrl,
    (scope) => sim.ui?.getHostState?.(base.moduleKey, scope),
  );

  return base;
}

// ── Hydration helpers ───────────────────────────────────────────────────

/** Hydrated placements by site, kind, module type and item, for one dev session. */
export type PlacementCache = Map<string, Promise<Record<string, any>>>;

/** One hydration per key; every reader gets its own copy to stamp keys onto. */
async function cachedPlacement(
  cache: PlacementCache | undefined,
  key: string,
  hydrate: () => Promise<Record<string, any>>,
): Promise<Record<string, any>> {
  if (!cache) return hydrate();
  let pending = cache.get(key);
  if (!pending) {
    pending = hydrate();
    cache.set(key, pending);
    pending.catch(() => cache.delete(key));
  }
  return structuredClone(await pending);
}

/**
 * Log a context-hydration fallback (publish-gate F8). `--issue GATE-1`
 * pointing at a nonexistent issue used to fall back to minimal context
 * with no log line at all — the module just rendered with a bare
 * `{ issueKey }` and the dev had nothing to go on. One warn per failed
 * lookup, with the mock-route hint that fixes it.
 */
function warnHydrationFallback(
  kind: 'issue' | 'content' | 'project',
  key: string,
  detail: string,
  mockHint: string,
): void {
  console.warn(
    `[forge-sim] ⚠️ Could not hydrate ${kind} "${key}" (${detail}) — using minimal context. ` +
    `Mock it (${mockHint}) or connect a real site with 'forge-sim auth'.`,
  );
}

async function hydrateJiraIssueContext(
  sim: ForgeSimulator,
  moduleType: string,
  issueKey: string,
): Promise<Record<string, any>> {
  const extension: Record<string, any> = { type: moduleType };

  try {
    const response = await sim.productApi.request(
      'jira',
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,issuetype,project`,
      { method: 'GET' },
    );

    if (response.ok) {
      const issue = JSON.parse(await response.text());
      extension.issue = {
        key: issue.key ?? issueKey,
        id: issue.id,
        type: issue.fields?.issuetype?.name,
        typeId: issue.fields?.issuetype?.id,
      };
      extension.project = {
        id: issue.fields?.project?.id,
        key: issue.fields?.project?.key,
        type: issue.fields?.project?.projectTypeKey,
      };
      // Convenience fields (many apps read these directly)
      extension.issueKey = extension.issue.key;
      extension.issueId = extension.issue.id;
      extension.projectKey = extension.project.key;
      extension.projectId = extension.project.id;
    } else {
      // API call failed — use the key as-is with project key extracted
      warnHydrationFallback('issue', issueKey, `Jira returned ${response.status}`,
        `GET /rest/api/3/issue/${issueKey}`);
      extension.issueKey = issueKey;
      extension.issue = { key: issueKey };
      const projectKey = issueKey.split('-')[0];
      if (projectKey) {
        extension.projectKey = projectKey;
        extension.project = { key: projectKey };
      }
    }
  } catch (err) {
    // No real API available — use the key as-is with minimal context
    warnHydrationFallback('issue', issueKey,
      `product API unavailable: ${err instanceof Error ? err.message : String(err)}`,
      `GET /rest/api/3/issue/${issueKey}`);
    extension.issueKey = issueKey;
    extension.issue = { key: issueKey };
    const projectKey = issueKey.split('-')[0];
    if (projectKey) {
      extension.projectKey = projectKey;
      extension.project = { key: projectKey };
    }
  }

  return extension;
}

async function hydrateConfluenceContentContext(
  sim: ForgeSimulator,
  moduleType: string,
  contentId: string,
  spaceKey?: string,
): Promise<Record<string, any>> {
  const extension: Record<string, any> = { type: moduleType };

  try {
    const response = await sim.productApi.request(
      'confluence',
      `/rest/api/content/${encodeURIComponent(contentId)}?expand=space`,
      { method: 'GET' },
    );

    if (response.ok) {
      const content = JSON.parse(await response.text());
      extension.content = {
        id: content.id ?? contentId,
        type: content.type,
      };
      extension.space = {
        key: content.space?.key ?? spaceKey,
        id: content.space?.id,
      };
      // Convenience fields
      extension.contentId = extension.content.id;
      extension.spaceKey = extension.space.key;
    } else {
      warnHydrationFallback('content', contentId, `Confluence returned ${response.status}`,
        `GET /rest/api/content/${contentId}`);
      extension.contentId = contentId;
      extension.content = { id: contentId };
      if (spaceKey) {
        extension.spaceKey = spaceKey;
        extension.space = { key: spaceKey };
      }
    }
  } catch (err) {
    warnHydrationFallback('content', contentId,
      `product API unavailable: ${err instanceof Error ? err.message : String(err)}`,
      `GET /rest/api/content/${contentId}`);
    extension.contentId = contentId;
    extension.content = { id: contentId };
    if (spaceKey) {
      extension.spaceKey = spaceKey;
      extension.space = { key: spaceKey };
    }
  }

  return extension;
}

async function hydrateJiraProjectContext(
  sim: ForgeSimulator,
  moduleType: string,
  projectKey: string,
): Promise<Record<string, any>> {
  const extension: Record<string, any> = { type: moduleType };

  try {
    const response = await sim.productApi.request(
      'jira',
      `/rest/api/3/project/${encodeURIComponent(projectKey)}`,
      { method: 'GET' },
    );

    if (response.ok) {
      const project = JSON.parse(await response.text());
      extension.project = {
        id: project.id,
        key: project.key ?? projectKey,
        type: project.projectTypeKey,
      };
      extension.projectKey = extension.project.key;
      extension.projectId = extension.project.id;
    } else {
      warnHydrationFallback('project', projectKey, `Jira returned ${response.status}`,
        `GET /rest/api/3/project/${projectKey}`);
      extension.project = { key: projectKey };
      extension.projectKey = projectKey;
    }
  } catch (err) {
    warnHydrationFallback('project', projectKey,
      `product API unavailable: ${err instanceof Error ? err.message : String(err)}`,
      `GET /rest/api/3/project/${projectKey}`);
    extension.project = { key: projectKey };
    extension.projectKey = projectKey;
  }

  return extension;
}

/**
 * Build a minimal context from whatever we have.
 * Used when no render options are provided — returns defaults.
 */
export function buildDefaultContext(
  moduleKey: string,
  moduleType?: string,
  account?: { accountId: string; cloudId: string; site: string } | null,
  extraExtension?: Record<string, any>,
  /**
   * The deployed manifest: `permissions`, and the module behind `moduleKey`
   * (a sub-module's manifest key, a custom field's data type and
   * experiences). None → nothing granted, and the key is taken as given.
   */
  manifest?: ParsedManifest | null,
): ForgeContext {
  const uiModule = manifest?.uiModules.find((m) => m.key === moduleKey);
  const reportedModuleKey = uiModule?.manifestKey ?? moduleKey;
  const environmentId = 'sim-env';
  const siteUrl = account ? `https://${account.site}` : 'https://sim-site.atlassian.net';
  // The same canned placement buildForgeContext gives a render with no
  // options, so the two builders agree on a project or space module.
  const extension: Record<string, any> = moduleType
    ? ((extraExtension ? null : defaultPlacement(moduleType)) ?? { type: moduleType })
    : {};
  if (extraExtension) {
    Object.assign(extension, extraExtension);
  }

  // Module-type defaults for the keys the caller left unset, as
  // buildForgeContext fills them, with no store to read submitted values
  // from (the dev server restamps those in when serving getContext).
  if (moduleType) {
    applyFrameDefaults(extension, moduleType, uiModule, reportedModuleKey, manifest, environmentId, siteUrl);
  }

  return {
    accountId: account?.accountId ?? 'sim-user-001',
    cloudId: account?.cloudId ?? 'sim-cloud-001',
    siteUrl,
    moduleKey: reportedModuleKey,
    environmentId,
    environmentType: 'DEVELOPMENT',
    localId: `forge-sim-${Date.now()}`,
    locale: 'en-US',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    extension,
    theme: themeState('light'),
    permissions: runtimePermissions(manifest),
  };
}
