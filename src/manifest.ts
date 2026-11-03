/**
 * Manifest parser for Forge apps.
 *
 * Reads manifest.yml and extracts module definitions, function mappings,
 * consumer/queue relationships, and scheduled triggers.
 */

import { parse as parseYaml } from 'yaml';
import { readFile } from 'fs/promises';
import { getHandlersDirectory } from '@forge/manifest';
import type { External, Resources } from '@forge/manifest';
import type {
  ForgeManifest,
  ManifestRemote,
  ManifestEndpoint,
  ManifestAuthProvider,
  ManifestEntityDef,
  ManifestEntityIndex,
} from './types.js';

export interface ManifestWarning {
  level: 'error' | 'warning' | 'info';
  message: string;
}

/**
 * The manifest's `translations:` section as written: the locale files the
 * app ships and the fallback rules. `forge deploy` builds the `__LOCALES__`
 * bundle from it, and so does the sim (src/i18n-bundle.ts).
 * https://developer.atlassian.com/platform/forge/manifest-reference/translations/
 */
export interface ManifestTranslations {
  /** Locale code → path of its JSON file, relative to the app root. */
  resources: Array<{ key: string; path: string }>;
  fallback: { [locale: string]: string[] | string } & { default: string };
}

export interface ParsedManifest {
  raw: ForgeManifest;
  /** `translations:` as written, or null when the app ships no locales. */
  translations: ManifestTranslations | null;
  functions: Map<string, ManifestFunction>;
  resources: Map<string, ManifestResource>;
  consumers: ManifestConsumer[];
  triggers: ManifestTrigger[];
  scheduledTriggers: ManifestScheduledTrigger[];
  uiModules: ManifestUIModule[];
  webTriggers: ManifestWebTrigger[];
  preUninstalls: ManifestPreUninstall[];
  permissions: string[];
  /**
   * Scope names declared with `allowImpersonation: true` (the map form of
   * `permissions.scopes`). Non-empty means `asUser(accountId)` offline
   * impersonation is declared, which is what lets a function without a user
   * context act as one:
   * https://developer.atlassian.com/platform/forge/manifest-reference/permissions/
   */
  impersonationScopes: string[];
  /**
   * `permissions.external` as written (egress allow-lists for fetch, and
   * the resource types a frontend may load), or `{}` when absent. Both real
   * packages hand it to apps unchanged: `@forge/api` as
   * `getAppContext().permissions.external`, `@forge/bridge` as
   * `view.getContext().permissions.external` — see runtimePermissions().
   */
  externalPermissions: External;
  remotes: Map<string, ManifestRemote>;
  endpoints: Map<string, ManifestEndpoint>;
  authProviders: Map<string, ManifestAuthProvider>;
  /** Validation warnings/errors found during parsing */
  warnings: ManifestWarning[];
  /** Command palette entries that reference existing module pages (not rendered separately) */
  commandPageTargets: Array<{ key: string; title: string; targetPage: string; shortcut?: string }>;
  /** Rovo action definitions (for tools UI invocation) */
  actions: ManifestAction[];
  /**
   * Custom Entity Store schemas parsed from app.storage.entities, keyed by
   * entity name. Auto-registered with sim.kvs at deploy time so type
   * validation and indexed queries match real Forge behavior.
   */
  entities: Map<string, ManifestEntityDef>;
  /**
   * Directory function handlers resolve from, relative to the app root:
   * app.package.path under manual packaging (bundler: manual@2026), else
   * 'src'. Computed with upstream @forge/manifest's getHandlersDirectory so
   * the rule can't drift from what `forge lint`/`forge deploy` use.
   */
  handlersDirectory: string;
}

/**
 * The app's granted permissions as the two real packages report them at
 * runtime: `RuntimePermissions` in `node_modules/@forge/bridge/out/types.d.ts`
 * ("the scopes and external permissions that the app has been granted, as
 * configured in the manifest.yml file"), and the `permissions` field of the
 * `appContext` the backend runtime global carries for `@forge/api`'s
 * `getAppContext()` / `permissions.hasScope()`. The sim has no installation
 * record separate from the manifest, so a deploy grants exactly what the
 * manifest declares; a render or invoke `context` override models an
 * installation that lags it.
 */
export interface RuntimePermissions {
  scopes: string[];
  external: External;
}

export function runtimePermissions(manifest: ParsedManifest | null | undefined): RuntimePermissions {
  return {
    scopes: [...(manifest?.permissions ?? [])],
    external: { ...(manifest?.externalPermissions ?? {}) },
  };
}

/** The module types whose `view` / `edit` entry points become `--view` / `--edit` sub-modules. */
export const CUSTOM_FIELD_MODULE_TYPES: ReadonlySet<string> = new Set(['jira:customField', 'jira:customFieldType']);

/**
 * The key `context.moduleKey` reports for an addressing key: the manifest
 * module's key when `key` names a sub-module the parser split out of it,
 * the key itself otherwise.
 */
export function contextModuleKey(manifest: ParsedManifest | null | undefined, key: string): string {
  const mod = manifest?.uiModules.find((m) => m.key === key);
  return mod?.manifestKey ?? key;
}

/**
 * `app.id` is `ari:cloud:ecosystem::app/<uuid>`; the bare uuid is what every
 * ARI the platform derives from the app starts from. Sim fallback without one.
 */
export function appUuid(manifest: ParsedManifest | null | undefined): string {
  const ari = (manifest?.raw.app as { id?: string } | undefined)?.id;
  return ari?.split('/').pop() || 'sim-app';
}

export interface ManifestAction {
  key: string;
  name: string;
  description: string;
  functionKey: string;
  actionVerb?: string;
  inputs: Record<string, { title: string; type: string; required: boolean; description?: string }>;
  /** If the action has a config UI resource */
  configResourceKey?: string;
}

/**
 * A top-level manifest resource — exactly upstream's shape. `path` is a source
 * file or directory (e.g. "src/frontend/index.tsx"); under manual packaging
 * (`bundler: manual@2026`) it's a prebuilt output directory, with `entry`
 * optionally naming multiple entry points (referenced by modules as
 * `resource: <key>/<entryKey>`).
 */
export type ManifestResource = Resources[number];

import type { ForgeFunctionType } from './function-registry.js';

export interface ManifestFunction {
  key: string;
  handler: string; // e.g. "index.handler" or "resolvers.handler"
  timeoutSeconds?: number;
  /**
   * The kind of the module that binds this function (first binding wins).
   * Decides the calling convention at deploy and who the function runs as
   * (`functionTypeHasUser` in function-registry.ts). Unset when no known
   * module references the function.
   */
  type?: ForgeFunctionType;
}

export interface ManifestPreUninstall {
  key: string;
  functionKey: string;
}

export interface ManifestConsumer {
  key: string;
  queue: string;
  functionKey: string;
  /**
   * Present when the consumer was declared with the deprecated @forge/events
   * 1.x shape (`resolver: { function, method }`). Names which Resolver
   * definition inside the function's export receives queue events. v1
   * handlers get the resolver calling convention ({ payload, context })
   * where payload is the event body. (Eval-4 F3.)
   */
  resolverMethod?: string;
}

export interface ManifestTrigger {
  key: string;
  functionKey: string;
  events: string[];
}

export interface ManifestScheduledTrigger {
  key: string;
  functionKey: string;
  interval: string;
}

export interface ManifestWebTriggerOutput {
  key: string;
  statusCode: number;
  contentType?: string;
  body?: string;
}

export interface ManifestWebTrigger {
  key: string;
  functionKey: string;
  /** URL format: v1 → .../x1/<id> (default), v2 → .../public/<id> */
  urlFormat?: 'v1' | 'v2';
  /** Response mode — 'dynamic' (default) or 'static' with configured outputs */
  responseType?: 'static' | 'dynamic';
  /** Static response outputs (only when responseType === 'static') */
  outputs?: ManifestWebTriggerOutput[];
}

export interface ManifestUIModule {
  type: string; // e.g. "jira:issuePanel", "jira:globalPage"
  key: string;
  /**
   * The title as the product shows it. For `title: { i18n: <key> }` this is
   * the key until a deploy resolves it through the i18n bundle's default
   * locale (src/deployer.ts), the value Forge displays.
   */
  title?: string;
  /** The `i18n:` key behind `title`, when the manifest wrote one. */
  titleI18nKey?: string;
  resolverFunctionKey?: string;
  endpointKey?: string;
  resourceKey?: string;
  /**
   * Entry key within a multi-entry resource, when the module references one
   * with the slash syntax (`resource: <resource-key>/<entry-key>`). The file
   * is `resources.get(resourceKey).entry[entryKey]` inside the resource path.
   */
  entryKey?: string;
  /**
   * The module's `render` value ('native' marks UIKit 2). Load-bearing for
   * manual-packaged resources: a prebuilt bundle can't be sniffed for
   * @forge/react, so UI Kit vs Custom UI is decided by this manifest flag.
   */
  render?: string;
  /** Icon URL or resource reference (e.g. "resource:main;icons/icon.svg" or absolute URL) */
  icon?: string;
  /**
   * For a sub-module the parser splits out of one manifest module (a custom
   * field's `--view` / `--edit`, a macro's `--view` / `--config`): that
   * manifest module's key. `key` addresses the sub-module (render, the dev
   * URL, MCP); `manifestKey` is what the platform reports as
   * `context.moduleKey`, since Forge has one module with several entry
   * points. Unset when `key` already is the manifest key — contextModuleKey().
   */
  manifestKey?: string;
  /**
   * For jira:globalBackgroundScript, the experiences the script runs on; for
   * a custom field sub-module, the entry point's `experience` list.
   */
  experience?: string[];
  // ── Custom Field Properties ──
  /** For jira:customField / jira:customFieldType / macro sub-modules */
  viewMode?: 'view' | 'edit' | 'create' | 'config';
  /**
   * The field's data type as declared (`type:` — number, string, user, ...).
   * Sim-internal: it picks the default `fieldValue` and the dev page badge.
   * It is not `extension.fieldType`, which Forge fills with the field type's
   * ARI (customFieldTypeAri in src/context.ts).
   */
  fieldDataType?: string;
  /** The key of the value function (computes field value from issue data) */
  valueFunctionKey?: string;
  /** Whether the field is read-only */
  readOnly?: boolean;
  // ── Macro Properties ──
  /** For macro modules: true if the manifest uses simple/inline config (config: true or config: {} without resource) */
  inlineMacroConfig?: boolean;
}

/** Module types where `icon` is required per the Forge manifest schema */
export const ICON_REQUIRED_MODULES = new Set([
  'jira:issuePanel',
]);

// ── Background Script Support ───────────────────────────────────────────

/** Background script module types and the UI module contexts they auto-load with */
export const BACKGROUND_SCRIPT_TYPES = new Set([
  'jira:issueViewBackgroundScript',
  'jira:dashboardBackgroundScript',
  'jira:globalBackgroundScript',
  'confluence:backgroundScript',
]);

/** Maps background script types to the UI module types they run alongside */
export const BACKGROUND_SCRIPT_CONTEXTS: Record<string, string[]> = {
  'jira:issueViewBackgroundScript': [
    'jira:issuePanel', 'jira:issueContext', 'jira:issueGlance',
    'jira:issueActivity', 'jira:issueAction',
  ],
  'jira:dashboardBackgroundScript': [
    'jira:dashboardGadget',
  ],
  // Global background scripts use the `experience` field to scope
  // where they run. Without experience, they don't run anywhere.
  // The mapping here covers all possible experiences.
  'jira:globalBackgroundScript': [
    'jira:globalPage', 'jira:fullPage',
    'jira:issuePanel', 'jira:issueContext', 'jira:issueGlance',
    'jira:issueActivity', 'jira:issueAction',
    'jira:dashboardGadget',
    'jira:boardAction', 'jira:backlogAction',
  ],
  'confluence:backgroundScript': [
    'confluence:globalPage', 'confluence:spacePage', 'confluence:contentByLineItem',
    'confluence:contextMenu', 'confluence:contentAction', 'confluence:homepageFeed',
  ],
};

/**
 * Maps global background script `experience` values to the UI module types
 * they're compatible with. Used to scope globalBackgroundScript by experience.
 *
 * Per Forge docs: if no experience is specified, the script won't run anywhere.
 */
export const GLOBAL_BG_EXPERIENCE_MAP: Record<string, string[]> = {
  'issue-view': [
    'jira:issuePanel', 'jira:issueContext', 'jira:issueGlance',
    'jira:issueActivity', 'jira:issueAction',
  ],
  'dashboard': [
    'jira:dashboardGadget',
  ],
  'board': [
    'jira:boardAction', 'jira:backlogAction',
  ],
  'all': [
    // all means everywhere — matches any Jira module
    'jira:issuePanel', 'jira:issueContext', 'jira:issueGlance',
    'jira:issueActivity', 'jira:issueAction',
    'jira:globalPage', 'jira:fullPage',
    'jira:dashboardGadget',
    'jira:boardAction', 'jira:backlogAction',
    'jira:projectPage', 'jira:projectSettingsPage', 'jira:adminPage',
  ],
};

/**
 * Find background scripts compatible with a given UI module type.
 * Returns the ManifestUIModule entries for matching background scripts.
 *
 * For jira:globalBackgroundScript, respects the `experience` field:
 * - If experience includes 'all', matches any Jira module
 * - If experience includes specific values (issue-view, dashboard, board),
 *   only matches modules in those contexts
 * - If no experience is set, the script doesn't match anything
 *   (per Forge docs: "will not run anywhere on Jira")
 */
export function getCompatibleBackgroundScripts(
  moduleType: string,
  allModules: ManifestUIModule[],
): ManifestUIModule[] {
  const bgScripts: ManifestUIModule[] = [];

  for (const [bgType, defaultCompatibleTypes] of Object.entries(BACKGROUND_SCRIPT_CONTEXTS)) {
    const candidates = allModules.filter((m) => m.type === bgType);

    for (const bg of candidates) {
      // Global background scripts use experience-based scoping
      if (bgType === 'jira:globalBackgroundScript') {
        if (!bg.experience || bg.experience.length === 0) {
          // No experience = doesn't run anywhere
          continue;
        }
        // Build the set of compatible module types from experience values
        const compatibleFromExperience = new Set<string>();
        for (const exp of bg.experience) {
          const mapped = GLOBAL_BG_EXPERIENCE_MAP[exp];
          if (mapped) {
            for (const t of mapped) compatibleFromExperience.add(t);
          }
        }
        if (compatibleFromExperience.has(moduleType)) {
          bgScripts.push(bg);
        }
      } else {
        // Non-global background scripts use static context mapping
        if (defaultCompatibleTypes.includes(moduleType)) {
          bgScripts.push(bg);
        }
      }
    }
  }
  return bgScripts;
}

/**
 * Canonical Forge module types, sourced from Atlassian's official module
 * list (forge-mcp `list-forge-modules`, 2025-10-15) plus sim-supported
 * extras (`endpoint`, `jira:globalBackgroundScript`, `jira:fullPage`).
 *
 * Unknown module types get a WARNING but still deploy — real Forge lint
 * rejects them, but hard-failing here would break forge-sim for everyone
 * whenever Atlassian ships a new module type. A future strict mode can
 * upgrade the warning to a hard reject. (Decided 2026-07-01.)
 */
export const KNOWN_MODULE_TYPES = new Set([
  // Platform (product-agnostic)
  'function', 'consumer', 'scheduledTrigger', 'trigger', 'webtrigger',
  'preUninstall', 'endpoint', 'action',
  // App Events (Preview) — declares publishable custom events (key + name +
  // allowedRecipients), no code. Required by real Forge for appEvents.publish;
  // the delivered payload's `name` comes from this module (eval-10 F10).
  'event',
  // Forge SQL — declares a provisioned database (key + engine), no code
  'sql',
  // Object Store — declares provisioned object storage (key), no code.
  // Real Forge requires this module when using @forge/object-store; the
  // shim warns when it's absent, so the parser must not counter-warn when
  // it's present (eval-4 F6 catch-22).
  'objectStore',
  // Teamwork Graph (EAP) — connector apps ingest data into the org graph
  'graph:connector',
  // Jira
  'jira:adminPage', 'jira:backlogAction', 'jira:boardAction',
  'jira:customField', 'jira:customFieldType', 'jira:dashboardBackgroundScript',
  'jira:dashboardGadget', 'jira:entityProperty', 'jira:globalPage',
  'jira:globalPermission', 'jira:issueAction', 'jira:issueActivity',
  'jira:issueContext', 'jira:issueGlance', 'jira:issueNavigatorAction',
  'jira:issuePanel', 'jira:issueViewBackgroundScript', 'jira:jqlFunction',
  'jira:personalSettingsPage', 'jira:projectPage', 'jira:projectPermission',
  'jira:projectSettingsPage', 'jira:sprintAction', 'jira:timeTrackingProvider',
  'jira:uiModifications', 'jira:workflowValidator', 'jira:workflowCondition',
  'jira:workflowPostFunction', 'jira:command',
  // Sim-supported Jira extras (not in the official list but in the wild)
  'jira:globalBackgroundScript', 'jira:fullPage',
  // Bitbucket
  'bitbucket:mergeCheck', 'bitbucket:dynamicPipelinesProvider',
  'bitbucket:repoCodeOverviewCard', 'bitbucket:repoCodeOverviewAction',
  'bitbucket:repoCodeOverviewPanel', 'bitbucket:repoPullRequestCard',
  'bitbucket:repoPullRequestAction', 'bitbucket:repoPullRequestOverviewPanel',
  'bitbucket:repoMainMenuPage', 'bitbucket:repoSettingsMenuPage',
  'bitbucket:workspaceSettingsMenuPage',
  // Compass
  'compass:adminPage', 'compass:componentPage', 'compass:dataProvider',
  'compass:globalPage', 'compass:teamPage',
  // Confluence
  'confluence:contentAction', 'confluence:contentBylineItem',
  'confluence:contextMenu', 'confluence:customContent',
  'confluence:globalPage', 'confluence:globalSettings',
  'confluence:homepageFeed', 'macro', 'confluence:pageBanner',
  'confluence:spacePage', 'confluence:spaceSettings',
  'confluence:backgroundScript',
  // Jira Service Management
  'jiraServiceManagement:assetsImportType',
  'jiraServiceManagement:organizationPanel',
  'jiraServiceManagement:portalFooter',
  'jiraServiceManagement:portalHeader',
  'jiraServiceManagement:portalProfilePanel',
  'jiraServiceManagement:portalRequestCreatePropertyPanel',
  'jiraServiceManagement:portalRequestDetail',
  'jiraServiceManagement:portalRequestDetailPanel',
  'jiraServiceManagement:portalRequestViewAction',
  'jiraServiceManagement:portalSubheader',
  'jiraServiceManagement:portalUserMenuAction',
  'jiraServiceManagement:queuePage',
  // Rovo
  'rovo:agent',
]);

/**
 * Parse a Forge manifest.yml file.
 */
export async function parseManifest(manifestPath: string): Promise<ParsedManifest> {
  const content = await readFile(manifestPath, 'utf-8');
  return parseManifestContent(content);
}

/**
 * Parse manifest content string (useful for testing without files).
 */
export function parseManifestContent(content: string): ParsedManifest {
  const raw = (parseYaml(content) ?? {}) as ForgeManifest;
  const modules: NonNullable<ForgeManifest['modules']> = raw.modules ?? {};

  // Parse resources (top-level, not under modules). Conditional spreads keep
  // the historical minimal `{ key, path }` shape for resources that don't use
  // the manual-packaging / multi-entry fields (some tests deep-equal it).
  const resources = new Map<string, ManifestResource>();
  for (const res of (Array.isArray(raw.resources) ? raw.resources : []) as any[]) {
    resources.set(res.key, {
      key: res.key,
      path: res.path,
      ...(res.bundler !== undefined ? { bundler: res.bundler } : {}),
      ...(res.entry !== undefined ? { entry: res.entry } : {}),
      ...(res.tunnel !== undefined ? { tunnel: res.tunnel } : {}),
    });
  }

  const warnings: ManifestWarning[] = [];

  // Parse functions
  const functions = new Map<string, ManifestFunction>();
  for (const fn of (Array.isArray(modules.function) ? modules.function : []) as any[]) {
    functions.set(fn.key, {
      key: fn.key,
      handler: fn.handler,
      timeoutSeconds: fn.timeoutSeconds,
    });
  }
  // One kind per function, from the module that binds it; the first binding
  // wins. The kind decides the calling convention and who the function runs
  // as (function-registry.ts), so it has to come from the manifest, not from
  // which sim API happened to invoke the function.
  const stampFunctionType = (key: string | undefined, type: ForgeFunctionType): void => {
    if (!key) return;
    const fn = functions.get(key);
    if (fn && fn.type === undefined) fn.type = type;
  };

  // Parse consumers.
  // Two documented shapes (eval-4 F3 — the v1 shape used to parse to
  // functionKey: undefined, turning the consumer into a silent event sink):
  //   v2+ (@forge/events 2.x):  function: <functionKey>
  //   v1 (deprecated):          resolver: { function: <functionKey>, method: <resolverMethod> }
  const consumers: ManifestConsumer[] = [];
  for (const consumer of (Array.isArray(modules.consumer) ? modules.consumer : []) as any[]) {
    const v1 = consumer.resolver && typeof consumer.resolver === 'object'
      ? consumer.resolver as { function?: string; method?: string }
      : undefined;
    const entry: ManifestConsumer = {
      key: consumer.key,
      queue: consumer.queue,
      functionKey: consumer.function ?? v1?.function,
    };
    if (v1?.method !== undefined) entry.resolverMethod = v1.method;
    if (v1 && consumer.function === undefined) {
      warnings.push({
        level: 'warning',
        message: `Consumer "${consumer.key}" uses the deprecated @forge/events 1.x shape ` +
          `(resolver: { function, method }). Supported, but consider migrating to ` +
          `\`function: ${v1.function ?? '<functionKey>'}\` with a 2.x-style handler.`,
      });
    }
    consumers.push(entry);
  }

  // Parse triggers
  const triggers: ManifestTrigger[] = [];
  for (const trigger of (Array.isArray(modules.trigger) ? modules.trigger : []) as any[]) {
    triggers.push({
      key: trigger.key,
      functionKey: trigger.function,
      events: trigger.events ?? [],
    });
  }

  // Parse scheduled triggers
  const scheduledTriggers: ManifestScheduledTrigger[] = [];
  for (const st of (Array.isArray(modules.scheduledTrigger) ? modules.scheduledTrigger : []) as any[]) {
    scheduledTriggers.push({
      key: st.key,
      functionKey: st.function,
      interval: st.schedule?.interval ?? st.interval,
    });
  }

  // Parse pre-uninstall triggers: one function, no user
  // (https://developer.atlassian.com/platform/forge/manifest-reference/modules/pre-uninstall-trigger/)
  const preUninstalls: ManifestPreUninstall[] = [];
  for (const pu of (Array.isArray(modules.preUninstall) ? modules.preUninstall : []) as any[]) {
    preUninstalls.push({ key: pu.key, functionKey: pu.function });
  }

  // Parse web triggers
  const webTriggers: ManifestWebTrigger[] = [];
  for (const wt of (Array.isArray(modules.webtrigger) ? modules.webtrigger : []) as any[]) {
    // Conditionally spread optional fields so triggers without them keep the
    // exact minimal shape ({ key, functionKey }) — some tests deep-equal it.
    const responseType = wt.response?.type as 'static' | 'dynamic' | undefined;
    const rawOutputs = Array.isArray(wt.response?.outputs) ? wt.response.outputs : undefined;
    webTriggers.push({
      key: wt.key,
      functionKey: wt.function,
      ...(wt.urlFormat ? { urlFormat: wt.urlFormat } : {}),
      ...(responseType ? { responseType } : {}),
      ...(rawOutputs
        ? {
            outputs: rawOutputs.map((o: any) => ({
              key: o.key,
              statusCode: o.statusCode,
              ...(o.contentType ? { contentType: o.contentType } : {}),
              ...(o.body !== undefined ? { body: o.body } : {}),
            })),
          }
        : {}),
    });
  }

  // Parse UI modules (any module with a resolver or resource)
  const uiModules: ManifestUIModule[] = [];

  // Warn on unknown module types — deploy anyway (see KNOWN_MODULE_TYPES).
  for (const moduleType of Object.keys(modules)) {
    if (!KNOWN_MODULE_TYPES.has(moduleType)) {
      warnings.push({
        level: 'warning',
        message: `Unknown module type '${moduleType}' — not validated, deploying anyway. ` +
          `Real Forge lint may reject this manifest.`,
      });
    }
  }
  // Non-UI module types that should never be treated as UI modules
  // (they appear at the top level of modules: but don't render UI)
  const nonUIModuleTypes = new Set([
    'function', 'endpoint', 'consumer', 'scheduledTrigger',
    'trigger', 'webtrigger', 'preUninstall', 'remote', 'sql', 'objectStore',
  ]);

  // Module types with nested resource patterns (view.resource / edit.resource)
  const CUSTOM_FIELD_TYPES = CUSTOM_FIELD_MODULE_TYPES;

  // Track command modules that reference existing pages (for dedup)
  const commandPageTargets: Array<{ key: string; title: string; targetPage: string; shortcut?: string }> = [];

  // Rovo actions
  const actions: ManifestAction[] = [];

  for (const [moduleType, moduleDefs] of Object.entries(modules)) {
    if (nonUIModuleTypes.has(moduleType)) continue;
    if (!Array.isArray(moduleDefs)) continue;

    // ── Command palette modules ──────────────────────────────────────
    if (moduleType === 'jira:command') {
      for (const mod of moduleDefs as any[]) {
        if (!mod.key || !mod.target) continue;
        const title = typeof mod.title === 'string' ? mod.title : mod.title?.i18n || mod.key;

        if (mod.target.resource) {
          // Dedicated resource → treat as a UI module
          uiModules.push({
            type: moduleType,
            key: mod.key,
            title,
            resolverFunctionKey: mod.resolver?.function,
            endpointKey: mod.resolver?.endpoint,
            resourceKey: mod.target.resource,
            icon: mod.icon,
          });
        } else if (mod.target.page) {
          // References an existing module's page → log, don't add to picker
          commandPageTargets.push({
            key: mod.key,
            title,
            targetPage: mod.target.page,
            shortcut: mod.shortcut,
          });
        }

        // Register resolver function if present
        if (mod.resolver?.function) {
          const fnKey = mod.resolver.function;
          if (!functions.has(fnKey)) {
            functions.set(fnKey, { key: fnKey, handler: fnKey });
          }
        }
      }
      continue;
    }

    // ── Rovo actions ─────────────────────────────────────────────────
    if (moduleType === 'action') {
      for (const mod of moduleDefs as any[]) {
        if (!mod.key || !mod.function) continue;
        const name = mod.name || mod.key;
        const description = mod.description || '';
        const functionKey = mod.function;

        // Parse inputs schema
        const inputs: Record<string, { title: string; type: string; required: boolean; description?: string }> = {};
        if (mod.inputs && typeof mod.inputs === 'object') {
          for (const [inputName, inputDef] of Object.entries(mod.inputs as Record<string, any>)) {
            inputs[inputName] = {
              title: inputDef.title || inputName,
              type: inputDef.type || 'string',
              required: inputDef.required === true || inputDef.required === 'true',
              description: inputDef.description,
            };
          }
        }

        // Register the action function
        if (!functions.has(functionKey)) {
          functions.set(functionKey, { key: functionKey, handler: functionKey });
        }
        stampFunctionType(functionKey, 'action');

        // Track as an action
        actions.push({
          key: mod.key,
          name,
          description,
          functionKey,
          actionVerb: mod.actionVerb,
          inputs,
          configResourceKey: mod.config?.resource,
        });

        // If it has a config UI resource, add as UI module
        if (mod.config?.resource) {
          uiModules.push({
            type: moduleType,
            key: mod.key,
            title: `${name} (Config)`,
            resolverFunctionKey: mod.resolver?.function,
            endpointKey: mod.resolver?.endpoint,
            resourceKey: mod.config.resource,
            icon: mod.icon,
          });
        }

        // Register resolver if present
        if (mod.resolver?.function && !functions.has(mod.resolver.function)) {
          functions.set(mod.resolver.function, { key: mod.resolver.function, handler: mod.resolver.function });
        }
      }
      continue;
    }

    // ── JQL functions: function-only, no UI. Not the UIKit 1 `function:`
    // shape, so they must not draw that warning below.
    if (moduleType === 'jira:jqlFunction') {
      for (const mod of moduleDefs as any[]) {
        stampFunctionType(mod?.function, 'jqlFunction');
      }
      continue;
    }

    // ── Workflow modules: create/edit/view config UIs + function invocation ──
    const WORKFLOW_TYPES = new Set(['jira:workflowCondition', 'jira:workflowValidator', 'jira:workflowPostFunction']);
    if (WORKFLOW_TYPES.has(moduleType)) {
      for (const mod of moduleDefs as any[]) {
        if (!mod.key) continue;
        const baseName = typeof mod.name === 'string' ? mod.name : mod.name?.i18n || mod.key;
        const resolverFunctionKey = mod.resolver?.function;
        const endpointKey = mod.resolver?.endpoint;

        // Extract create/edit/view resources as sub-modules
        const viewModes = [
          { mode: 'create', resource: mod.create?.resource },
          { mode: 'edit', resource: mod.edit?.resource },
          { mode: 'view', resource: mod.view?.resource },
        ] as const;

        let hasAnyResource = false;
        for (const { mode, resource } of viewModes) {
          if (!resource) continue;
          hasAnyResource = true;
          uiModules.push({
            type: moduleType,
            key: `${mod.key}--${mode}`,
            title: `${baseName} (${mode.charAt(0).toUpperCase() + mode.slice(1)})`,
            resolverFunctionKey,
            endpointKey,
            resourceKey: resource,
            viewMode: mode,
          });
        }

        // If no resources at all, skip UI — it's function/expression only
        // Still register the function for invocation

        // Register the direct function (workflowPostFunction has top-level `function`)
        if (mod.function) {
          const fnKey = mod.function;
          if (!functions.has(fnKey)) {
            functions.set(fnKey, { key: fnKey, handler: fnKey });
          }
          stampFunctionType(fnKey, 'workflow');
        }

        // Register resolver function if present
        if (resolverFunctionKey && !functions.has(resolverFunctionKey)) {
          functions.set(resolverFunctionKey, { key: resolverFunctionKey, handler: resolverFunctionKey });
        }

        // Store expression and errorMessage metadata on the module for invocation context
        if (!hasAnyResource) {
          // No UI resources — but we still want this function to be invocable
          // Log it so devs know it's registered
          const exprInfo = mod.expression ? ` (expression: ${mod.expression.substring(0, 50)}...)` : '';
          console.log(`  ℹ️  Workflow ${moduleType.split(':')[1]} "${mod.key}" — no config UI, function-only${exprInfo}`);
        }
      }
      continue;
    }

    // ── Custom field modules: extract view/edit as separate sub-modules ──
    if (CUSTOM_FIELD_TYPES.has(moduleType)) {
      for (const mod of moduleDefs as any[]) {
        if (!mod.key) continue;
        const baseName = mod.name
          ? (typeof mod.name === 'string' ? mod.name : mod.name.i18n || mod.key)
          : mod.key;
        const resolver = mod.resolver?.function || mod.resolver?.endpoint;
        const resolverFunctionKey = mod.resolver?.function;
        const endpointKey = mod.resolver?.endpoint;
        const valueFnKey = mod.value?.function || mod.view?.value?.function;
        const readOnly = mod.readOnly === true;
        const experienceList = (entry: any): string[] | undefined =>
          Array.isArray(entry?.experience) && entry.experience.length > 0
            ? entry.experience.filter((e: unknown): e is string => typeof e === 'string')
            : undefined;

        // View sub-module
        const viewResource = mod.view?.resource || mod.resource;
        if (viewResource) {
          uiModules.push({
            type: moduleType,
            key: `${mod.key}--view`,
            manifestKey: mod.key,
            title: `${baseName} (View)`,
            resolverFunctionKey,
            endpointKey,
            resourceKey: viewResource,
            viewMode: 'view',
            fieldDataType: mod.type,
            experience: experienceList(mod.view),
            valueFunctionKey: valueFnKey,
            readOnly,
          });
        }

        // Edit sub-module (optional — not all custom fields have edit UI).
        // A read-only field has none in Jira: "Read-only fields ... aren't
        // editable by users, neither through the UI nor the Edit issue REST
        // API" (manifest-reference/modules/jira-custom-field/ § Read-only
        // fields), so its edit entry point is never rendered and the sim
        // registers no sub-module for it.
        const editResource = mod.edit?.resource;
        if (editResource && readOnly) {
          warnings.push({
            level: 'warning',
            message: `Custom field "${mod.key}" is readOnly but declares an edit resource. ` +
              `Read-only fields aren't editable by users through the UI or the Edit issue REST API, ` +
              `so Jira never renders the edit entry point; "${mod.key}--edit" is not registered. ` +
              `Remove \`edit:\` or set \`readOnly: false\`.`,
          });
        } else if (editResource) {
          uiModules.push({
            type: moduleType,
            key: `${mod.key}--edit`,
            manifestKey: mod.key,
            title: `${baseName} (Edit)`,
            resolverFunctionKey,
            endpointKey,
            resourceKey: editResource,
            viewMode: 'edit',
            fieldDataType: mod.type,
            experience: experienceList(mod.edit),
            readOnly,
          });
        }

        // The value function runs without a user ("asUser isn't supported")
        if (valueFnKey) {
          if (!functions.has(valueFnKey)) {
            functions.set(valueFnKey, { key: valueFnKey, handler: valueFnKey });
          }
          stampFunctionType(valueFnKey, 'customFieldValue');
        }

        // Warn about missing experience — without it, Jira renders the
        // built-in control instead of the custom view/edit UI
        const viewExperience = mod.view?.experience;
        const editExperience = mod.edit?.experience;
        if (viewResource && (!Array.isArray(viewExperience) || viewExperience.length === 0)) {
          warnings.push({
            level: 'warning',
            message: `Custom field "${mod.key}" has a view resource but no view.experience. ` +
              `In Jira, this field will render the built-in control instead of your custom view UI. ` +
              `Add view.experience (e.g. ["issue-view"]) to your manifest.`,
          });
        }
        if (editResource && !readOnly && (!Array.isArray(editExperience) || editExperience.length === 0)) {
          warnings.push({
            level: 'warning',
            message: `Custom field "${mod.key}" has an edit resource but no edit.experience. ` +
              `In Jira, this field will render the built-in edit control instead of your custom edit UI. ` +
              `Add edit.experience (e.g. ["issue-view", "issue-create", "issue-transition"]) to your manifest.`,
          });
        }
      }
      continue;
    }

    // ── Macro modules: extract optional config sub-module ──
    // Macros without config keep their flat module shape (key = mod.key).
    // Macros with `config.resource` split into --view + --config sub-modules,
    // mirroring the custom field view/edit pattern.
    if (moduleType === 'macro') {
      for (const mod of moduleDefs as any[]) {
        if (!mod.key) continue;
        const baseTitle = typeof mod.title === 'string'
          ? mod.title
          : (mod.title?.i18n || mod.key);
        const resolverFunctionKey = mod.resolver?.function;
        const endpointKey = mod.resolver?.endpoint;

        const configField = mod.config;
        const configResource = configField && typeof configField === 'object' ? configField.resource : undefined;
        const hasInlineConfig = configField === true ||
          (configField && typeof configField === 'object' && !configResource);

        // `render` must survive this hand-built branch: for manual-packaged
        // resources it is the ONLY UI Kit vs Custom UI signal (bundles can't
        // be sniffed), and dropping it made every prebuilt UI Kit macro serve
        // as a blank Custom UI iframe (adversarial 1019 F2).
        const render = typeof mod.render === 'string' ? { render: mod.render } : {};

        if (configResource && mod.resource) {
          // Custom config: split into --view + --config sub-modules
          uiModules.push({
            type: moduleType,
            key: `${mod.key}--view`,
            manifestKey: mod.key,
            title: `${baseTitle} (View)`,
            resolverFunctionKey,
            endpointKey,
            resourceKey: mod.resource,
            viewMode: 'view',
            icon: mod.icon,
            ...render,
          });
          uiModules.push({
            type: moduleType,
            key: `${mod.key}--config`,
            manifestKey: mod.key,
            title: `${baseTitle} (Config)`,
            resolverFunctionKey,
            endpointKey,
            resourceKey: configResource,
            viewMode: 'config',
            icon: (configField && typeof configField === 'object' ? configField.icon : undefined) || mod.icon,
            ...render,
          });
        } else if (mod.resource) {
          // No config or inline config — keep the flat shape for backward compat
          uiModules.push({
            type: moduleType,
            key: mod.key,
            title: baseTitle,
            resolverFunctionKey,
            endpointKey,
            resourceKey: mod.resource,
            icon: mod.icon,
            inlineMacroConfig: hasInlineConfig || undefined,
            ...render,
          });
        }

        if (hasInlineConfig) {
          warnings.push({
            level: 'info',
            message: `Macro "${mod.key}" uses inline config (config: ${configField === true ? 'true' : '{}'}). ` +
              `forge-sim captures the second ForgeDoc tree from ForgeReconciler.addConfig() and shows ` +
              `View/Config tabs inside the iframe. Submitting the config form stores the payload and ` +
              `re-renders the view so useConfig() returns the new values.`,
          });
        }

        // Register resolver function if present
        if (resolverFunctionKey && !functions.has(resolverFunctionKey)) {
          functions.set(resolverFunctionKey, { key: resolverFunctionKey, handler: resolverFunctionKey });
        }
      }
      continue;
    }

    for (const mod of moduleDefs as any[]) {
      // A UI module must have a resource key (Custom UI or UIKit entry)
      // or a render property — skip anything that doesn't look like UI
      if (!mod.resource && !mod.render && !mod.function) continue;
      // Warn about UIKit 1 style: module has function but no resource
      if (mod.function && !mod.resource) {
        console.warn(
          `[forge-sim] Warning: module "${mod.key}" (${moduleType}) uses "function:" without "resource:". ` +
          `This is the deprecated UIKit 1 pattern. UIKit 2 modules should have "resource: <key>" and "render: native". ` +
          `See: https://developer.atlassian.com/platform/forge/ui-kit-2/`
        );
      }

      const titleI18nKey = typeof mod.title?.i18n === 'string' ? mod.title.i18n : undefined;
      const uiModule: ManifestUIModule = {
        type: moduleType,
        key: mod.key,
        title: typeof mod.title === 'string' ? mod.title : titleI18nKey,
        ...(titleI18nKey ? { titleI18nKey } : {}),
        resolverFunctionKey: mod.resolver?.function,
        endpointKey: mod.resolver?.endpoint,
        resourceKey: mod.resource,
        ...(typeof mod.render === 'string' ? { render: mod.render } : {}),
      };
      // Parse icon
      if (mod.icon) {
        uiModule.icon = mod.icon;
      }
      // Parse experience field for global background scripts
      if (Array.isArray(mod.experience) && mod.experience.length > 0) {
        uiModule.experience = mod.experience;
      }
      uiModules.push(uiModule);
    }
  }

  // Multi-entry resource references use the slash syntax
  // (`resource: <resource-key>/<entry-key>`). Resource keys themselves can't
  // contain '/' (schema pattern ^[a-zA-Z0-9_-]+$), so a slash always marks an
  // entry reference. Split here, after every module branch above, so all of
  // them get it uniformly.
  for (const mod of uiModules) {
    const ref = mod.resourceKey;
    if (ref === undefined) continue;
    const slash = ref.indexOf('/');
    if (slash === -1) continue;
    mod.resourceKey = ref.slice(0, slash);
    mod.entryKey = ref.slice(slash + 1);
  }
  for (const action of actions) {
    const ref = action.configResourceKey;
    if (ref !== undefined && ref.includes('/')) {
      // Entry selection for action config UIs rides on the uiModules entry
      // above; the action record only needs the resource lookup key.
      action.configResourceKey = ref.slice(0, ref.indexOf('/'));
    }
  }

  // Parse remotes
  const remotes = new Map<string, ManifestRemote>();
  for (const remote of (Array.isArray(raw.remotes) ? raw.remotes : []) as any[]) {
    if (remote.key && remote.baseUrl) {
      const parsed: ManifestRemote = { key: remote.key, baseUrl: remote.baseUrl };
      if (remote.operations) parsed.operations = remote.operations;
      if (remote.auth) parsed.auth = remote.auth;
      remotes.set(remote.key, parsed);
    }
  }

  // Parse endpoints
  const endpoints = new Map<string, ManifestEndpoint>();
  for (const ep of (Array.isArray(modules.endpoint) ? modules.endpoint : []) as any[]) {
    if (ep.key && ep.remote) {
      const parsed: ManifestEndpoint = { key: ep.key, remote: ep.remote };
      if (ep.route) parsed.route = ep.route;
      if (ep.auth) parsed.auth = ep.auth;
      endpoints.set(ep.key, parsed);
    }
  }

  // Parse auth providers
  const authProviders = new Map<string, ManifestAuthProvider>();
  for (const provider of (Array.isArray(raw.providers?.auth) ? raw.providers.auth : []) as ManifestAuthProvider[]) {
    if (provider.key) {
      authProviders.set(provider.key, provider);
    }
  }

  // Parse app.storage.entities (Custom Entity Store schemas).
  // These are auto-registered with sim.kvs at deploy time so entity.set
  // validates attribute types and entity.query().index() uses partition/range
  // filters — matching real Forge behavior. Without this, an app that works
  // in forge-sim can fail in production (silent full-table scans, wrong types
  // accepted, etc.).
  const entities = new Map<string, ManifestEntityDef>();
  const VALID_ENTITY_TYPES = new Set(['integer', 'float', 'string', 'boolean', 'any']);
  const rawEntities = raw.app?.storage?.entities;
  if (rawEntities !== undefined && !Array.isArray(rawEntities)) {
    warnings.push({
      level: 'error',
      message: 'app.storage.entities must be an array.',
    });
  } else if (Array.isArray(rawEntities)) {
    for (const [idx, rawEntity] of rawEntities.entries()) {
      if (!rawEntity || typeof rawEntity !== 'object') {
        warnings.push({
          level: 'error',
          message: `app.storage.entities[${idx}] must be an object with name/attributes/indexes.`,
        });
        continue;
      }
      const name = (rawEntity as ManifestEntityDef).name;
      if (typeof name !== 'string' || !name) {
        warnings.push({
          level: 'error',
          message: `app.storage.entities[${idx}] is missing a "name" string.`,
        });
        continue;
      }
      if (entities.has(name)) {
        warnings.push({
          level: 'error',
          message: `app.storage.entities: duplicate entity name "${name}". ` +
            'Each entity must have a unique name within the manifest.',
        });
        continue;
      }

      const rawAttrs = (rawEntity as any).attributes;
      const attributes: Record<string, { type: string }> = {};
      if (!rawAttrs || typeof rawAttrs !== 'object') {
        warnings.push({
          level: 'error',
          message: `Entity "${name}" is missing the "attributes" map.`,
        });
        continue;
      }
      for (const [attrName, attrDef] of Object.entries(rawAttrs)) {
        const t = (attrDef as { type?: string })?.type;
        if (typeof t !== 'string' || !t) {
          warnings.push({
            level: 'error',
            message: `Entity "${name}" attribute "${attrName}" is missing a "type" string.`,
          });
          continue;
        }
        if (!VALID_ENTITY_TYPES.has(t)) {
          warnings.push({
            level: 'warning',
            message: `Entity "${name}" attribute "${attrName}" uses an unknown type "${t}". ` +
              `Valid types: ${[...VALID_ENTITY_TYPES].join(', ')}. ` +
              'forge-sim will accept any value for this attribute, but real Forge may reject it.',
          });
        }
        attributes[attrName] = { type: t };
      }

      const rawIndexes = (rawEntity as any).indexes;
      const indexes: ManifestEntityIndex[] = [];
      if (rawIndexes !== undefined && !Array.isArray(rawIndexes)) {
        warnings.push({
          level: 'error',
          message: `Entity "${name}" indexes must be an array (got ${typeof rawIndexes}).`,
        });
      } else if (Array.isArray(rawIndexes)) {
        const seenIndexNames = new Set<string>();
        for (const [iIdx, rawIndex] of rawIndexes.entries()) {
          // String shorthand — official docs example:
          //   indexes:
          //     - surname
          // creates a simple index named after the attribute, ranged on it.
          if (typeof rawIndex === 'string' && rawIndex) {
            if (seenIndexNames.has(rawIndex)) {
              warnings.push({
                level: 'error',
                message: `Entity "${name}" has duplicate index name "${rawIndex}".`,
              });
              continue;
            }
            seenIndexNames.add(rawIndex);
            if (!(rawIndex in attributes)) {
              warnings.push({
                level: 'warning',
                message: `Entity "${name}" index "${rawIndex}" refers to attribute "${rawIndex}" ` +
                  'but no such attribute is declared. Real Forge will reject this manifest.',
              });
            }
            indexes.push({ name: rawIndex, partition: [], range: rawIndex });
            continue;
          }
          if (!rawIndex || typeof rawIndex !== 'object') {
            warnings.push({
              level: 'error',
              message: `Entity "${name}" indexes[${iIdx}] must be an object or an attribute-name string.`,
            });
            continue;
          }
          const indexName = (rawIndex as ManifestEntityIndex).name;
          if (typeof indexName !== 'string' || !indexName) {
            warnings.push({
              level: 'error',
              message: `Entity "${name}" indexes[${iIdx}] is missing a "name" string.`,
            });
            continue;
          }
          if (seenIndexNames.has(indexName)) {
            warnings.push({
              level: 'error',
              message: `Entity "${name}" has duplicate index name "${indexName}".`,
            });
            continue;
          }
          seenIndexNames.add(indexName);
          const partition = (rawIndex as any).partition;
          if (partition !== undefined && !Array.isArray(partition)) {
            warnings.push({
              level: 'error',
              message: `Entity "${name}" index "${indexName}" partition must be an array of attribute names.`,
            });
            continue;
          }
          // Warn on partition attrs that don't exist in the attributes map
          if (Array.isArray(partition)) {
            for (const attrName of partition) {
              if (typeof attrName === 'string' && !(attrName in attributes)) {
                warnings.push({
                  level: 'warning',
                  message: `Entity "${name}" index "${indexName}" partitions on "${attrName}" ` +
                    'but no such attribute is declared. Real Forge will reject this manifest.',
                });
              }
            }
          }
          // `range` accepts two YAML shapes:
          //   range: <attr>          # scalar (canonical)
          //   range: [<attr>]        # list-of-one (matches the official docs YAML example;
          //                          #  Atlassian's docs sometimes show this even though
          //                          #  the surrounding prose says "only one attribute")
          // Real Forge accepts both. Anything else — non-string, empty array, multi-element
          // array — is a hard error.
          const rawRange = (rawIndex as any).range;
          let range: string | undefined;
          if (rawRange === undefined) {
            range = undefined;
          } else if (typeof rawRange === 'string') {
            range = rawRange;
          } else if (Array.isArray(rawRange)) {
            if (rawRange.length === 0) {
              warnings.push({
                level: 'error',
                message: `Entity "${name}" index "${indexName}" range is an empty array. ` +
                  'Specify a single attribute as a string (range: <attr>) or a list-of-one.',
              });
              continue;
            }
            if (rawRange.length > 1) {
              warnings.push({
                level: 'error',
                message: `Entity "${name}" index "${indexName}" range may only have one attribute, ` +
                  `got ${rawRange.length}: ${JSON.stringify(rawRange)}. ` +
                  'Real Forge rejects multi-attribute range keys.',
              });
              continue;
            }
            if (typeof rawRange[0] !== 'string') {
              warnings.push({
                level: 'error',
                message: `Entity "${name}" index "${indexName}" range must be an attribute name (string), ` +
                  `got ${typeof rawRange[0]}.`,
              });
              continue;
            }
            range = rawRange[0];
          } else {
            warnings.push({
              level: 'error',
              message: `Entity "${name}" index "${indexName}" range must be an attribute name (string) ` +
                `or a list-of-one. Got ${typeof rawRange}.`,
            });
            continue;
          }
          if (range !== undefined && !(range in attributes)) {
            warnings.push({
              level: 'warning',
              message: `Entity "${name}" index "${indexName}" ranges on "${range}" ` +
                'but no such attribute is declared. Real Forge will reject this manifest.',
            });
          }
          indexes.push({
            name: indexName,
            partition: Array.isArray(partition) ? partition.filter((p): p is string => typeof p === 'string') : [],
            range,
          });
        }
      }

      entities.set(name, { name, attributes, indexes });
    }
  }

  // ── Manifest Validation ──────────────────────────────────────────────
  const VALID_RUNTIME_NAMES = ['nodejs24.x', 'nodejs22.x', 'nodejs20.x'];

  // app.runtime is required (legacy sandbox runtime is deprecated)
  if (!raw.app?.runtime) {
    warnings.push({
      level: 'error',
      message: 'Missing required field: app.runtime. Add a runtime section to your manifest:\n' +
        '  app:\n    runtime:\n      name: nodejs22.x\n' +
        'Valid values: ' + VALID_RUNTIME_NAMES.join(', '),
    });
  } else if (!raw.app.runtime.name) {
    warnings.push({
      level: 'error',
      message: 'Missing required field: app.runtime.name. ' +
        'Valid values: ' + VALID_RUNTIME_NAMES.join(', '),
    });
  } else if (!VALID_RUNTIME_NAMES.includes(raw.app.runtime.name)) {
    warnings.push({
      level: 'warning',
      message: `Unknown runtime name: "${raw.app.runtime.name}". ` +
        'Known values: ' + VALID_RUNTIME_NAMES.join(', '),
    });
  }

  // Validate runtime.architecture if present
  if (raw.app?.runtime?.architecture && !['arm64', 'x86_64'].includes(raw.app.runtime.architecture)) {
    warnings.push({
      level: 'warning',
      message: `Unknown runtime architecture: "${raw.app.runtime.architecture}". ` +
        'Valid values: arm64, x86_64',
    });
  }

  // Validate runtime.memoryMB if present
  if (raw.app?.runtime?.memoryMB != null) {
    const mem = raw.app.runtime.memoryMB;
    if (mem < 128 || mem > 1024) {
      warnings.push({
        level: 'warning',
        message: `runtime.memoryMB (${mem}) is outside the valid range of 128-1024 MB.`,
      });
    }
  }

  // Validate icon on modules that require it
  for (const mod of uiModules) {
    if (ICON_REQUIRED_MODULES.has(mod.type) && !mod.icon) {
      warnings.push({
        level: 'error',
        message: `Module "${mod.key}" (${mod.type}) is missing the required "icon" property. ` +
          'Use an absolute URL or a resource reference:\n' +
          '  icon: https://example.com/icon.svg\n' +
          '  icon: resource:<resource-key>;icons/icon.svg',
      });
    }
  }

  // Manual packaging (app.package). The @forge/manifest 13.6 schema still
  // accepts bundler: typescript, but Atlassian removed the TypeScript bundler
  // when manual packaging hit Preview (schema 13.7 dropped it from the enum),
  // so a manifest using it is rejected by the current platform. Erroring here
  // keeps parity without waiting on the package bump.
  if (raw.app?.package?.bundler === 'typescript') {
    warnings.push({
      level: 'error',
      message: `app.package.bundler "typescript" was removed from Forge ` +
        `(the TypeScript bundler EAP ended when manual packaging reached Preview). ` +
        `Compile your code yourself and use manual packaging instead:\n` +
        `  app:\n    package:\n      bundler: manual@2026\n      path: dist\n` +
        `See https://developer.atlassian.com/platform/forge/manifest-reference/packaging/`,
    });
  }

  // Check for runtime version mismatch with local Node
  if (raw.app?.runtime?.name && VALID_RUNTIME_NAMES.includes(raw.app.runtime.name)) {
    const manifestMajor = parseInt(raw.app.runtime.name.replace('nodejs', '').replace('.x', ''), 10);
    const localMajor = parseInt(process.versions.node.split('.')[0], 10);
    if (!isNaN(manifestMajor) && !isNaN(localMajor) && manifestMajor !== localMajor) {
      warnings.push({
        level: 'warning',
        message: `Runtime mismatch: manifest specifies ${raw.app.runtime.name} but local Node is v${process.versions.node}. ` +
          `Your app will run on Node ${manifestMajor} in Forge — behavior may differ locally.`,
      });
    }
  }

  // Log command palette entries that reference existing pages
  for (const cmd of commandPageTargets) {
    const shortcutInfo = cmd.shortcut ? ` (shortcut: ${cmd.shortcut})` : '';
    console.log(`  ℹ️  Command "${cmd.key}" → opens module "${cmd.targetPage}"${shortcutInfo}`);
  }

  for (const t of triggers) stampFunctionType(t.functionKey, 'trigger');
  for (const st of scheduledTriggers) stampFunctionType(st.functionKey, 'scheduledTrigger');
  for (const wt of webTriggers) stampFunctionType(wt.functionKey, 'webTrigger');
  for (const c of consumers) stampFunctionType(c.functionKey, 'consumer');
  for (const pu of preUninstalls) stampFunctionType(pu.functionKey, 'preUninstall');
  for (const m of uiModules) stampFunctionType(m.resolverFunctionKey, 'resolver');

  // `translations:` — kept as written; the upstream validator (manifest-
  // validation.ts) checks locale codes, duplicate keys, fallback targets,
  // that every file parses and that the default locale translates every
  // `i18n:` key a module uses. The two checks here are the ones whose fix is
  // a snippet: no resources, and no default locale to fall back to.
  let translations: ManifestTranslations | null = null;
  const rawTranslations = (raw as { translations?: unknown }).translations;
  if (rawTranslations && typeof rawTranslations === 'object') {
    const t = rawTranslations as { resources?: unknown; fallback?: unknown };
    const resources = (Array.isArray(t.resources) ? t.resources : [])
      .filter((r): r is { key: string; path: string } =>
        !!r && typeof r === 'object' && typeof (r as any).key === 'string' && typeof (r as any).path === 'string')
      .map((r) => ({ key: r.key, path: r.path }));
    const fallback = (t.fallback && typeof t.fallback === 'object' ? t.fallback : {}) as ManifestTranslations['fallback'];
    if (resources.length === 0) {
      warnings.push({
        level: 'error',
        message:
          'translations.resources must list at least one locale file. Add:\n' +
          'translations:\n  resources:\n    - key: en-US\n      path: locales/en-US.json\n  fallback:\n    default: en-US',
      });
    }
    if (typeof fallback.default !== 'string') {
      warnings.push({
        level: 'error',
        message:
          'translations.fallback.default is required: the locale used when a translation is missing. Add:\n' +
          `translations:\n  fallback:\n    default: ${resources[0]?.key ?? 'en-US'}`,
      });
    }
    translations = { resources, fallback };
  }

  const scopeMap = !Array.isArray(raw.permissions?.scopes) && raw.permissions?.scopes && typeof raw.permissions.scopes === 'object'
    ? (raw.permissions.scopes as Record<string, { allowImpersonation?: boolean } | null | undefined>)
    : undefined;

  return {
    raw,
    functions,
    resources,
    consumers,
    triggers,
    scheduledTriggers,
    uiModules,
    webTriggers,
    preUninstalls,
    // Scopes come in two schema shapes: the classic string array, and a map
    // of scope name → { allowImpersonation } (RFC-149 user impersonation).
    // Either way the scope names are what the sim consumes.
    permissions: Array.isArray(raw.permissions?.scopes)
      ? raw.permissions.scopes.filter((s): s is string => typeof s === 'string')
      : scopeMap
        ? Object.keys(scopeMap)
        : [],
    impersonationScopes: scopeMap
      ? Object.entries(scopeMap).filter(([, v]) => v?.allowImpersonation === true).map(([k]) => k)
      : [],
    externalPermissions:
      raw.permissions?.external && typeof raw.permissions.external === 'object' && !Array.isArray(raw.permissions.external)
        ? raw.permissions.external
        : {},
    remotes,
    endpoints,
    authProviders,
    warnings,
    commandPageTargets,
    actions,
    entities,
    // Tolerates partial manifests: getHandlersDirectory only reads
    // app?.package and falls back to 'src'.
    handlersDirectory: getHandlersDirectory(raw),
    translations,
  };
}
