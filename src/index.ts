/**
 * forge-sim — Simulated Forge runtime for AI-driven development and testing.
 */

export { ForgeSimulator, createSimulator } from './simulator.js';
export type { LoadAuthResult, UnloadAuthResult, LogEntry } from './simulator.js';
export type { ConsoleLine } from './console-capture.js';
export { SimulatedForgeSQL, SqlRestoreError } from './forge-sql.js';
export type { ForgeSQLOptions, SqlRestoreSummary } from './forge-sql.js';
/** @deprecated Use UnifiedKVS instead */
export { UnifiedKVS as SimulatedEntityStore } from './kvs.js';
export { FunctionRegistry } from './function-registry.js';
export type { ForgeFunctionType, RegisteredFunction } from './function-registry.js';
export { FITProvider } from './fit-provider.js';
export { RemoteProxy } from './remote-proxy.js';
export type { InvokeOptions } from './types.js';
export { UnifiedKVS, WhereConditions, Sort, KVSQueryBuilder, EntityAPI, EntityIndexQueryBuilder, EntityQueryBuilder, TransactionBuilder } from './kvs.js';
export type { EntitySchema, IndexDefinition, EntityStoreDump, StoredEntry } from './kvs.js';
/** @deprecated Use UnifiedKVS instead */
export { UnifiedKVS as SimulatedKVS } from './kvs.js';
export { SimulatedQueue, SimulatedQueueInstance } from './queue.js';
export { SimulatedResolver } from './resolver.js';
// NOTE: the string-returning `route` helper is intentionally no longer
// exported (0.2 breaking change) — real @forge/api rejects plain-string
// paths, so it only produced values that fail in production. Import `route`
// from '@forge/api' instead; forge-sim serves the real implementation.
export { SimulatedProductApi, mockResponse, MOCK_RESPONSE_MARKER } from './product-api.js';
export type { MockResponseTag } from './product-api.js';
export { parseManifest, parseManifestContent, runtimePermissions, contextModuleKey, appUuid, CUSTOM_FIELD_MODULE_TYPES } from './manifest.js';
export { deploy, DeployError } from './deployer.js';
export type { DeployOptions, DeployResult, DeployScheduledTriggerFire } from './deployer.js';
export type { TypeCheckError } from './type-checker.js';
export { setSimulator, getSimulator } from './shims/globals.js';
// Trigger event sample-payload registry.
// 141 canonical templates (Confluence + Jira + Jira Software + App Lifecycle).
// Public because skill run #14 had an agent hand-roll an `updated:issue`
// payload from memory — the templates existed internally and just weren't
// re-exported. Use `getTriggerEventTemplate('avi:jira:updated:issue').sample`
// to seed `sim.fireTrigger()` calls.
export {
  getTriggerEventTemplate,
  getTriggerEventTemplates,
  getTriggerEventTemplateMap,
  getConfluenceLabelVariantSamples,
} from './trigger-event-templates.js';
export type { TriggerEventTemplate } from './trigger-event-templates.js';

// Seeded fake-user roster for the dev-server "Acting as" switcher.
// Public so tests/agents pull the canonical roster instead of hand-rolling
// one that drifts from the dev server.
export {
  getSeededUsers,
  getSeededUserByAccountId,
  getDefaultSeededUser,
  DEFAULT_SEEDED_ACCOUNT_ID,
} from './seeded-users.js';
export type { SeededUser, SeededUserRole } from './seeded-users.js';

export type {
  TriggerPayloadByEvent,
  KnownTriggerEvent,
  ConfluenceTriggerPayloadByEvent,
  ConfluenceTriggerBase,
  ConfluenceContent,
  ConfluenceContentReference,
  ConfluenceSpace,
  ConfluenceUser,
  ConfluenceTask,
  ConfluenceLabel,
  ConfluenceTemplate,
  ConfluenceGroup,
  ConfluenceRelationEntityWrapper,
  JiraTriggerPayloadByEvent,
  JiraTriggerBase,
  JiraIssue,
  JiraIssueFields,
  JiraUser,
  JiraUserDetails,
  JiraProject,
  JiraComment,
  JiraChangelog,
  JiraChangelogItem,
  JiraWorklog,
  JiraVersion,
  JiraAttachment,
  JiraComponent,
  JiraFilter,
  JiraIssueTypeDefinition,
  JiraProperty,
  // App lifecycle types
  AppLifecycleTriggerPayloadByEvent,
  AppInstalledEvent,
  AppUpgradedEvent,
  ForgeAppInfo,
  ForgeEnvironmentInfo,
  ForgePermissions,
  // Jira Software types
  JiraSoftwareTriggerPayloadByEvent,
  JiraSwTriggerBase,
  JiraSwBoard,
  JiraSwBoardConfiguration,
  JiraSwSprint,
} from './trigger-event-types.js';

// UI rendering (SimulatorUI is the primary API — access via sim.ui.*)
export { SimulatorUI } from './ui/index.js';
export type { ForgeDoc, BridgeCall } from './ui/index.js';
export { buildForgeContext, buildDefaultContext, themeState, customFieldId, customFieldTypeAri, contextIssueKey } from './context.js';
export type { ForgeContext, ForgeThemeState, ForgeColorMode, RenderContextOptions, ContextOverride } from './context.js';
// The module-type registry: one descriptor per Forge module type
// (docs/reference/module-types.md).
export {
  MODULE_TYPE_DESCRIPTORS,
  KNOWN_BARE_MODULE_TYPES,
  moduleTypeDescriptor,
  placementOf,
  hostStateOf,
  describeFrame,
  frameOrder,
  splitModule,
  HostStateStore,
  recordSubmit,
  sampleFieldValue,
} from './module-types/index.js';
export type {
  ModuleTypeDescriptor,
  EntryPointName,
  PlacementKind,
  EntryPointSpec,
  MainResourceSpec,
  FrameInput,
  HostStateSpec,
  KnownBareModuleType,
} from './module-types/index.js';

// Backward-compat UI exports (deprecated — prefer sim.ui.*)
export {
  installBridge,
  connectSimulator,
  getLatestForgeDoc,
  waitForRender,
  getBridgeCalls,
  resetBridge,
  resetAll,
  onRender,
  findByType,
  findFirstByType,
  findByProps,
  getTextContent,
  simulateEvent,
  listComponentTypes,
  findByTypeAndText,
  prettyPrint,
} from './ui/index.js';

export type {
  ForgeManifest,
  ManifestModule,
  ResolverRequest,
  ResolverContext,
  StorageEntry,
  StorageQueryResult,
  QueueEvent,
  QueuePushResult,
  QueueJobStats,
  ProductApiRequest,
  ProductApiResponse,
  ProductApiHandler,
  TriggerEvent,
  FunctionHandler,
  SimulationConfig,
} from './types.js';

// Dev server (live preview)
export { createDevServer, type DevServer, type DevServerOptions, type DevEvent } from './dev-server.js';
export { createWebTriggerHandler, getWebTriggerUrl, executeWebTrigger, buildInProcessForgeRequest, type WebTriggerConfig, type WebTriggerRequestInit, type WebTriggerResponse } from './web-trigger.js';
export { WebTriggerUrlRegistry, type WebTriggerUrlRecord } from './web-trigger-urls.js';
export { VariablesManager, FORGE_USER_VAR_PREFIX, VARIABLES_FILE } from './variables.js';
export type { ForgeVariable, VariableInput, VariableListEntry } from './variables.js';

export type {
  ParsedManifest,
  ManifestFunction,
  ManifestConsumer,
  ManifestTrigger,
  ManifestScheduledTrigger,
  ManifestWebTrigger,
  ManifestWebTriggerOutput,
  ManifestUIModule,
  RuntimePermissions,
} from './manifest.js';

export { I18nStore } from './i18n-store.js';
export { ExternalAuthStore, loadProviderSecrets, saveProviderSecrets } from './external-auth-store.js';
export type { I18nInfoConfig, TranslationResource, GetTranslationsResult, I18nInfo, I18nBundle } from './i18n-store.js';
export { I18nBundleError, buildI18nBundle } from './i18n-bundle.js';
export { SimulatedLLM, LlmApiError } from './llm.js';
export type { LlmPrompt, LlmResponse, LlmStreamResponse, LlmMessage, LlmChoice, LlmTool, LlmToolCall, ModelListResponse, ModelInfo, MockLlmResponse } from './llm.js';
export { SimulatedRealtime } from './realtime.js';
export type { RealtimePayload, PublishOptions, PublishResult, RealtimeError, InvocationKind, RealtimeInvocationContext, SubscriptionOptions, Subscription, RealtimeCallback, TokenResult, PublishListener } from './realtime.js';
export { SimulatedObjectStore, ObjectStoreError, computeChecksum } from './object-store.js';
export type { UploadUrlBody, PresignedUrlResponse, ObjectReference, ObjectStoreOptions, CDNUrlOptions, ChecksumType, ObjectStoreDump } from './object-store.js';
