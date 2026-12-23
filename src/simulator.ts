/**
 * ForgeSimulator — the main orchestrator.
 *
 * Ties together storage, queues, resolvers, product APIs, and manifest parsing
 * into a unified simulated Forge environment.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setSimulator, bindNewSimulator, unbindSimulator } from './shims/globals.js';
import { runWithInvocationRuntime, type InvocationRuntimeInfo } from './runtime/forge-runtime.js';
import { UnifiedKVS } from './kvs.js';
import { SimulatedQueue } from './queue.js';
import { SimulatedResolver, type InvokeRoute } from './resolver.js';
import { SimulatedProductApi } from './product-api.js';
import { SimulatedForgeSQL, type ForgeSQLOptions } from './forge-sql.js';
import { FunctionRegistry, functionTypeHasUser, type ForgeFunctionType } from './function-registry.js';
import { parseManifest, parseManifestContent, contextModuleKey, type ParsedManifest } from './manifest.js';
import {
  validateManifestContent,
  validateManifestFile,
  printManifestWarnings,
} from './manifest-validation.js';
import { withCapture, type ConsoleLine } from './console-capture.js';
import { SimulatorUI } from './ui/simulator-ui.js';
import { PropertyStore } from './property-store.js';
import { I18nStore } from './i18n-store.js';
import { ExternalAuthStore } from './external-auth-store.js';
import { FITProvider } from './fit-provider.js';
import { RemoteProxy } from './remote-proxy.js';
import { SimulatedLLM } from './llm.js';
import { SimulatedRealtime, type RealtimeInvocationContext } from './realtime.js';
import { SimulatedObjectStore } from './object-store.js';
import { WebTriggerUrlRegistry } from './web-trigger-urls.js';
import { executeWebTrigger, buildInProcessForgeRequest, type WebTriggerRequestInit, type WebTriggerResponse } from './web-trigger.js';
import { VariablesManager, type VariableInput, type VariableListEntry } from './variables.js';
import type { SimulationConfig, ResolverContext, InvokeOptions, ProductApiHandler, ProductApiRequest, ProductApiResponse } from './types.js';
import type { TriggerPayloadByEvent } from './trigger-event-types.js';
import type { ManifestAction } from './manifest.js';

// ── Forge Invocation Time Limits (seconds) ──────────────────────────────
// Per https://developer.atlassian.com/platform/forge/limits-invocation/
// ("Runtime seconds" rows) and the pre-uninstall module reference ("The
// invocation will have a timeout of 55 seconds").
const INVOCATION_LIMITS: Record<string, number> = {
  resolver: 25,         // user-led invocations
  trigger: 55,          // product event triggers
  scheduledTrigger: 55, // default; timeoutSeconds extends it up to 900
  consumer: 55,         // async event consumers; default, up to 900 with timeoutSeconds
  webTrigger: 55,       // "web trigger, action and rovo:agentConnector modules"
  action: 55,           // Rovo actions, same row as web triggers
  preUninstall: 55,     // pre-uninstall module reference
  workflow: 25,         // workflow validators, conditions and post functions are user-led
  customFieldValue: 25, // computed on a user's request
  jqlFunction: 25,      // evaluated on a user's search
  generic: 25,
  remote: 5,            // events delivered to a Forge Remote
};

/**
 * The runtime budget of an invocation, in seconds. `timeoutSeconds` on the
 * function module "applies only to the scheduled triggers module and the
 * consumer of an asynchronous event" (manifest reference, function module),
 * valid range 1 to 900; every other kind keeps the limit of its kind.
 */
/**
 * What a consumer delivery is attributed to: the consumer module's key and
 * function (what `getAppContext()` reports) and the function's
 * `timeoutSeconds` (its runtime budget). The deployer fills this from the
 * manifest; a programmatic registration may leave it empty.
 */
export interface ConsumerRegistration {
  functionKey?: string;
  moduleKey?: string;
  timeoutSeconds?: number;
}

/**
 * The first argument a trigger function receives for `eventName`.
 *
 * Forge's payload names its event as `eventType`: every product event's
 * payload table lists it, and so does a custom app event's
 * (https://developer.atlassian.com/platform/forge/events-reference/app-events/).
 * A handler subscribed to several events tells them apart by it, so a
 * payload fired with only the fields a test cares about still carries it.
 * The life cycle events are the exception: their documented payload has no
 * `eventType` (https://developer.atlassian.com/platform/forge/events-reference/life-cycle/).
 * `data` wins, so a caller can fire a payload exactly as it wrote it.
 */
export function triggerEventPayload(eventName: string, data: Record<string, unknown>): Record<string, unknown> {
  if (eventName.startsWith('avi:forge:')) return { ...data };
  return { eventType: eventName, ...data };
}

/**
 * An invoke payload as the function receives it.
 *
 * On Forge the caller and the function are separate processes, and the
 * payload crosses between them as JSON: a `Date` arrives as a string, a
 * `Map` as `{}`, `NaN` as `null`, an `undefined` field not at all, and the
 * function gets a copy it can change without touching the caller's object.
 * The browser host sends the payload over its socket as JSON already; this
 * gives an in-process invoke, from a test or from a headless render, the
 * same thing. An absent payload stays absent.
 */
export function wireInvokePayload(functionKey: string, payload: unknown): unknown {
  if (payload === undefined) return undefined;
  let text: string | undefined;
  try {
    text = JSON.stringify(payload);
  } catch (err) {
    throw new Error(
      `sim.invoke("${functionKey}"): the payload cannot be sent as JSON ` +
      `(${err instanceof Error ? err.message : String(err)}). ` +
      `On Forge an invoke payload reaches the function as JSON.`,
    );
  }
  return text === undefined ? undefined : JSON.parse(text);
}

export function invocationBudgetSeconds(type: string, timeoutSeconds?: number): number {
  const base = INVOCATION_LIMITS[type] ?? 25;
  if (timeoutSeconds === undefined || (type !== 'scheduledTrigger' && type !== 'consumer')) return base;
  return Math.min(900, Math.max(1, timeoutSeconds));
}

export class ForgeSimulator {
  readonly kvs: UnifiedKVS;
  readonly queue: SimulatedQueue;
  readonly resolver: SimulatedResolver;
  readonly productApi: SimulatedProductApi;
  readonly sql: SimulatedForgeSQL;
  readonly functions: FunctionRegistry;
  readonly properties: PropertyStore;
  readonly i18n: I18nStore;
  readonly externalAuth: ExternalAuthStore;
  readonly fit: FITProvider;
  readonly remotes: RemoteProxy;
  readonly llm: SimulatedLLM;
  readonly realtime: SimulatedRealtime;
  readonly objectStore: SimulatedObjectStore;
  /** Web trigger URL management — mirrors @forge/api webTrigger.getUrl/deleteUrl/queryUrls. */
  readonly webTriggerUrls: WebTriggerUrlRegistry;
  /** Environment variables — `forge variables` equivalent. Injected into process.env at deploy time. */
  readonly variables: VariablesManager;

  /** UI API — ForgeDoc access, tree traversal, interaction, bridge lifecycle. */
  readonly ui: SimulatorUI;

  /**
   * @deprecated Use sim.kvs instead — entity store is now unified into UnifiedKVS.
   * This getter exists for backward compatibility only.
   */
  get entityStore(): UnifiedKVS {
    return this.kvs;
  }

  private manifest: ParsedManifest | null = null;
  private logs: LogEntry[] = [];
  private consoleLogs: ConsoleLine[] = [];
  private logListeners: Array<(entry: LogEntry) => void> = [];

  /**
   * Number of resolver invocations currently in flight — every path funnels
   * through invoke() (direct sim.invoke calls, UI bridge invokes fired by
   * React effects, MCP forge_invoke). Drives sim.idle() and the drain in
   * sim.stop(), and lets sim.ui.settle() know the UI can't be quiescent yet.
   */
  private pendingInvokeCount = 0;

  /**
   * Module routing: maps moduleKey → { resolverFunctionKey?, endpointKey? }
   * Built by the deployer from manifest UI modules.
   */
  private moduleRouting = new Map<string, { resolverFunctionKey?: string; endpointKey?: string; moduleType?: string }>();

  /**
   * The currently active module key (set by dev-command when rendering a module).
   * Used by server-side shims that don't have URL context.
   */
  currentModuleKey: string | undefined;

  /**
   * Test knob paired with `currentModuleKey`: the placement data a direct
   * `@forge/bridge` call (no rendered module) should be attributed to. Scoped
   * realtime channels key on the product-context ids in here. Rendered
   * modules never need it; their context comes from `sim.ui.getContext()`.
   */
  currentExtension: Record<string, unknown> | undefined;

  /**
   * Resolver ownership: maps define()'d function key → manifest resolver function key (which module's resolver owns it)
   * Used to scope function lookups to the correct module's resolver. A key
   * can belong to several functions: two functions bound to one handler
   * (the same closure under two function keys), or two resolvers that both
   * define it.
   */
  private resolverOwnership = new Map<string, Set<string>>();

  /**
   * Ambient invocation context — what kind of invocation is currently
   * executing (resolver, trigger, consumer, ...) and, for resolver
   * invocations, which frontend module originated it. Propagates through
   * async continuations via AsyncLocalStorage, so shims (notably
   * @forge/realtime) can enforce Forge's invocation-context rules:
   * scoped realtime.publish() is only available from frontend invocation
   * context; everything else must use publishGlobal().
   */
  private invocationContextStorage = new AsyncLocalStorage<RealtimeInvocationContext>();

  /** The invocation context of the currently executing handler, or null outside any invocation. */
  getInvocationContext(): RealtimeInvocationContext | null {
    return this.invocationContextStorage.getStore() ?? null;
  }

  /**
   * Run fn inside an invocation context (all handler entry paths funnel
   * through this). `info` is the per-invocation slice of the
   * `global.__forge_runtime__` view — identity, time budget, trace ids —
   * carried on its own AsyncLocalStorage in src/runtime/forge-runtime.ts.
   */
  private runInInvocationContext<T>(
    ctx: RealtimeInvocationContext,
    info: InvocationRuntimeInfo,
    fn: () => T
  ): T {
    return this.invocationContextStorage.run(ctx, () => runWithInvocationRuntime(info, fn));
  }

  constructor(config?: SimulationConfig) {
    this.kvs = new UnifiedKVS();
    this.queue = new SimulatedQueue({
      mode: config?.queueMode ?? 'sequential',
      // A consumer is its own invocation, as the app: never the pusher's user.
      consumerContext: () => this.buildFunctionContext('consumer'),
    });
    // Resolver gets a callback so cold MCP invokes see the same default
    // context (notably accountId/cloudId/siteUrl) as the UI render path.
    // Fix for N3 — without this, cold invokes used sim-user-001 even when
    // a real Atlassian account was connected, while UI-mediated invokes
    // used the real ARI. The asymmetry confused tests that mixed surfaces.
    this.resolver = new SimulatedResolver(() => this.getDefaultContext());
    this.productApi = new SimulatedProductApi();
    this.sql = new SimulatedForgeSQL(config?.forgeSQL);
    this.functions = new FunctionRegistry();
    this.properties = new PropertyStore();
    this.i18n = new I18nStore();
    this.externalAuth = new ExternalAuthStore();
    this.fit = new FITProvider();
    this.remotes = new RemoteProxy(this.productApi, this.fit);
    this.remotes.onLog((level, message, detail) => this.log(level, message, detail));
    this.llm = new SimulatedLLM((level, message, detail) => this.log(level, message, detail));
    this.realtime = new SimulatedRealtime(
      (level, message, detail) => this.log(level, message, detail),
      () => {
        const ctx = this.getInvocationContext();
        if (!ctx) return null;
        // The merged resolver context (defaults + sticky + render overlay +
        // per-call) is only known once the handler is running, so read the
        // extension live rather than snapshotting it at invoke() time.
        return { ...ctx, extension: (this.resolver.getActiveContext()?.extension as Record<string, unknown> | undefined) ?? null };
      },
    );
    this.objectStore = new SimulatedObjectStore();
    this.webTriggerUrls = new WebTriggerUrlRegistry();
    this.variables = new VariablesManager((level, message, detail) => {
      this.log(level, message, detail);
      if (level === 'warn') console.warn(message);
    });
    this.ui = new SimulatorUI(this);

    // Register property store as fallback routes for product APIs
    this.productApi.registerPropertyStore(this.properties);

    if (config?.storageLatency !== undefined) {
      this.kvs.setLatency(config.storageLatency);
    }

    if (config?.context) {
      this.resolver.setContext(config.context);
    }

    if (config?.initialStorage) {
      for (const [key, value] of Object.entries(config.initialStorage)) {
        // Fire-and-forget (sync-safe in our impl), but set() now validates
        // keys/values like batchSet (eval-9 E9-1) — surface a rejected seed
        // loudly instead of leaving an unhandled rejection.
        this.kvs.set(key, value).catch((err) => {
          console.error(`[forge-sim] initialStorage seed rejected for key "${key}": ${err.message}`);
        });
      }
    }

    if (config?.productApis) {
      for (const [product, handler] of Object.entries(config.productApis)) {
        if (handler) this.productApi.mock(product, handler);
      }
    }

    // Auto-wire as the active global simulator (warns if another is live)
    bindNewSimulator(this);
  }

  // ── Manifest Loading ────────────────────────────────────────────────────

  async loadManifest(
    pathOrContent: string,
    options: { validate?: boolean } = {}
  ): Promise<ParsedManifest> {
    const isContent = pathOrContent.includes('\n') || pathOrContent.includes('modules:');
    if (isContent) {
      this.manifest = parseManifestContent(pathOrContent);
    } else {
      this.manifest = await parseManifest(pathOrContent);
    }

    // Run the official @forge/manifest validator (same one `forge lint` uses).
    // Inline-content mode filters file-existence errors (there is no app dir);
    // schema/shape errors still hard-fail. A manifest real Forge rejects must
    // not load here — core parity principle. Opt out with { validate: false }
    // (e.g. tests exercising forge-sim's own tolerance of odd shapes).
    if (options.validate !== false) {
      const validationWarnings = isContent
        ? await validateManifestContent(pathOrContent)
        : await validateManifestFile(pathOrContent);
      this.manifest.warnings.push(...validationWarnings);
      printManifestWarnings(this.manifest.warnings);
      const errorMessages = this.manifest.warnings
        .filter((w) => w.level === 'error')
        .map((w) => w.message);
      if (errorMessages.length > 0) {
        throw new Error(
          `Manifest validation failed (real Forge would reject this manifest):\n` +
            errorMessages.map((m) => `  - ${m}`).join('\n')
        );
      }
    }

    // No handler code is loaded on this path, so no definition has an owner.
    this.resolverOwnership.clear();
    // One wiring for every way a manifest reaches the sim (module routing,
    // web trigger modules, remotes, providers): the same as deploy()'s.
    this.loadManifestData(this.manifest);

    return this.manifest;
  }

  /**
   * The manifest's `providers.auth` become the runtime's external-auth
   * metadata, which is what the real `withProvider()` is built from on every
   * call (api/out/api/fetch.js:53-60: no entry, "Bad provider or missing
   * config"). Every way a manifest reaches the sim goes through here, so
   * `deploy()`, a redeploy, MCP and `forge-sim dev` all see the providers,
   * and a redeploy that drops a provider drops it here too. Stored tokens
   * are kept: a developer who authorized once stays authorized across
   * redeploys, as on Forge.
   */
  private wireAuthProviders(manifest: ParsedManifest): void {
    this.externalAuth.loadFromManifest(manifest.authProviders, manifest.remotes);
    for (const [key, provider] of manifest.authProviders) {
      this.log('info', `Found auth provider: "${key}" (${provider.name})`);
    }
  }

  getManifest(): ParsedManifest | null {
    return this.manifest;
  }

  /**
   * Set an already-parsed manifest (used by deployer).
   */
  /** The app directory from the last deploy() — used by sim.ui.render() to resolve resources. */
  private appDir: string | null = null;

  /** Get the deployed app directory. */
  getAppDir(): string | null {
    return this.appDir;
  }

  /**
   * Set the app directory (called by deployer). Translations are not read
   * from it: the i18n bundle is built from the manifest at deploy.
   */
  setAppDir(dir: string): void {
    this.appDir = dir;
    this.ui.forgetResolvedResources();
  }

  loadManifestData(manifest: ParsedManifest): void {
    this.manifest = manifest;
    this.moduleRouting.clear();
    // The file each module's resource resolved to came from the manifest
    // this one replaces.
    this.ui.forgetResolvedResources();
    // Do NOT clear resolverOwnership here. Ownership is populated from the
    // loaded handler code (deployer step 3), which this method never touches,
    // and deploy() calls loadManifestData AFTER registering ownership. Clearing
    // it here silently disabled validateResolverAccess and the ownership-based
    // step of resolveInvocationModuleKey for every deployed app (#11 follow-up,
    // 2026-10-02). Ownership lifecycle belongs to reset().

    for (const consumer of manifest.consumers) {
      this.log('info', `Registered consumer "${consumer.key}" for queue "${consumer.queue}"`);
    }
    for (const ui of manifest.uiModules) {
      this.log('info', `Found UI module: ${ui.type} "${ui.key}"`);
      this.registerModuleRoute(ui.key, {
        resolverFunctionKey: ui.resolverFunctionKey,
        endpointKey: ui.endpointKey,
        moduleType: ui.type,
      });
    }

    for (const wt of manifest.webTriggers) {
      this.log('info', `Found web trigger: "${wt.key}" → function "${wt.functionKey}"`);
    }
    this.webTriggerUrls.registerModules(
      manifest.webTriggers,
      (manifest.raw.app as { id?: string } | undefined)?.id,
    );

    // Wire up remotes with manifest data
    this.remotes.setManifest(manifest);
    if (manifest.remotes.size > 0) {
      for (const [key, remote] of manifest.remotes) {
        this.log('info', `Found remote: "${key}" → ${remote.baseUrl}`);
      }
    }
    if (manifest.endpoints.size > 0) {
      for (const [key, ep] of manifest.endpoints) {
        this.log('info', `Found endpoint: "${key}" → remote "${ep.remote}"`);
      }
    }

    this.wireAuthProviders(manifest);
  }

  /**
   * Deploy a Forge app directory into this simulator.
   * Reads the manifest, imports handler modules, and wires everything up.
   *
   * **Throws `DeployError` if the deploy has errors** (failed function
   * imports, error-level manifest validation problems, or — with
   * `{ typeCheck: true }` — TypeScript errors). Real `forge deploy` fails
   * hard on lint/build errors, so a broken deploy fails your test by
   * default instead of silently returning. Pass `{ throwOnError: false }`
   * to get the result back and inspect `result.errors` yourself.
   *
   * Type checking is opt-in for the in-process API (`{ typeCheck: true }`)
   * because it shells out to `tsc` and costs seconds per call — too slow
   * for a deploy in every `beforeEach`. Results land on `result.typeErrors`.
   *
   * By default each scheduled trigger fires once at deploy time (mirroring
   * real Forge, where triggers start ~5 minutes after deployment) — pass
   * `{ fireScheduledTriggers: false }` to skip that and fire them manually
   * via fireScheduledTrigger().
   */
  async deploy(appDir: string, options?: import('./deployer.js').DeployOptions): Promise<import('./deployer.js').DeployResult> {
    const { deploy } = await import('./deployer.js');
    return deploy(this, appDir, options);
  }

  // ── Environment Variables ─────────────────────────────────────────────

  /**
   * Set environment variables (ephemeral — never written to disk).
   * Like real Forge (`forge variables set`), values reach process.env at
   * the next deploy; calls made after a deploy warn about the redeploy gate.
   * Value shapes: `'plain'` or `{ value: 'secret', encrypt: true }`
   * (encrypt masks the value in list surfaces only — the app still reads
   * cleartext from process.env, matching real Forge).
   */
  setVariables(vars: Record<string, VariableInput>): void {
    this.variables.setVariables(vars);
  }

  /** Remove an ephemeral variable. Takes effect at the next deploy. */
  unsetVariable(key: string): boolean {
    return this.variables.unsetVariable(key);
  }

  /** Merged view of all variable sources (host FORGE_USER_VAR_ < variables.json < ephemeral), encrypted values masked. */
  listVariables(): VariableListEntry[] {
    return this.variables.list();
  }

  // ── Module Routing ────────────────────────────────────────────────────────

  /**
   * Register a UI module's routing info (called by deployer).
   * Maps moduleKey → resolver function key or endpoint key.
   */
  registerModuleRoute(moduleKey: string, route: { resolverFunctionKey?: string; endpointKey?: string; moduleType?: string }): void {
    this.moduleRouting.set(moduleKey, route);
  }

  /**
   * Register resolver ownership: a define()'d function key belongs to a manifest resolver.
   */
  registerResolverOwnership(definedKey: string, resolverFunctionKey: string): void {
    let owners = this.resolverOwnership.get(definedKey);
    if (!owners) this.resolverOwnership.set(definedKey, (owners = new Set()));
    owners.add(resolverFunctionKey);
  }

  /**
   * The resolver functions a definition key is reachable through: the
   * manifest functions registered as its owners at deploy, plus any
   * registered closure whose tag carries it.
   */
  private functionsDefining(functionKey: string): Set<string> {
    const owners = new Set(this.resolverOwnership.get(functionKey) ?? []);
    for (const fn of this.resolver.definingFunctions(functionKey)) owners.add(fn);
    return owners;
  }

  /**
   * Get the module route for a given module key.
   */
  getModuleRoute(moduleKey: string): { resolverFunctionKey?: string; endpointKey?: string; moduleType?: string } | undefined {
    return this.moduleRouting.get(moduleKey);
  }

  /**
   * Get the module type (e.g., 'jira:issuePanel', 'confluence:globalPage') for a module key.
   */
  getModuleType(moduleKey: string): string | undefined {
    return this.moduleRouting.get(moduleKey)?.moduleType;
  }

  /**
   * Validate that a function key is reachable from a module.
   * If moduleKey is provided, checks that the function key belongs to that module's resolver.
   * Returns the function key if valid, throws if not.
   */
  validateResolverAccess(functionKey: string, moduleKey?: string): void {
    // A module-less sim.invoke() is the test's own call, not a bridge invoke:
    // there is no module whose resolver function to hold it to.
    if (!moduleKey) return;

    const route = this.moduleRouting.get(moduleKey);
    if (!route) {
      throw new Error(
        `Unknown module "${moduleKey}". Available modules: ${[...this.moduleRouting.keys()].join(', ') || 'none'}`
      );
    }

    if (route.endpointKey && !route.resolverFunctionKey) {
      throw new Error(
        `Module "${moduleKey}" is configured with endpoint "${route.endpointKey}", not a resolver. Use invokeRemote() instead of invoke().`
      );
    }

    if (!route.resolverFunctionKey) {
      throw new Error(
        `Module "${moduleKey}" has no resolver or endpoint configured.`
      );
    }

    // Check that the function key belongs to this module's resolver. A key
    // several resolver functions define is fine when this module's own
    // function is one of them.
    const owners = this.functionsDefining(functionKey);
    if (owners.size > 0 && !owners.has(route.resolverFunctionKey)) {
      const named = [...owners].map((k) => `"${k}"`).join(', ');
      throw new Error(
        `Function "${functionKey}" belongs to resolver${owners.size > 1 ? 's' : ''} ${named}, but module "${moduleKey}" uses resolver "${route.resolverFunctionKey}". ` +
        `In Forge, each module can only invoke functions defined in its own resolver.`
      );
    }
  }

  /**
   * Resolve which frontend module a resolver invocation belongs to, for
   * invocation-context purposes (realtime scoped-publish channel keys).
   *
   * Precedence:
   *   1. Explicit moduleKey from InvokeOptions (both bridge hosts pass the
   *      module that owns the frame).
   *   2. Unambiguous derivation: among the modules whose resolver function
   *      defines the key, the one being rendered, or the only one.
   *   3. The actively rendered UI module (in-process render path).
   *
   * Returns null when no module can be determined — a scoped
   * realtime.publish() from such an invocation returns Unauthorized,
   * matching Forge (publish requires frontend invocation context).
   */
  private resolveInvocationModuleKey(functionKey: string, explicitModuleKey?: string): string | null {
    if (explicitModuleKey) return explicitModuleKey;

    const active = this.ui.getActiveModule();
    const owners = this.functionsDefining(functionKey);
    if (owners.size > 0) {
      const modules = [...this.moduleRouting.entries()]
        .filter(([, r]) => r.resolverFunctionKey !== undefined && owners.has(r.resolverFunctionKey))
        .map(([k]) => k);
      if (active !== null && modules.includes(active)) return active;
      if (modules.length === 1) return modules[0];
    }

    return active;
  }

  /**
   * Validate and resolve the endpoint for a remote invoke from a module.
   * Returns the endpoint key. Throws if module has no endpoint.
   */
  resolveModuleEndpoint(moduleKey?: string): string | undefined {
    if (!moduleKey) {
      // No module context — fall back to single-endpoint auto-resolve
      const modulesWithEndpoints = [...this.moduleRouting.entries()].filter(([, r]) => r.endpointKey);
      if (modulesWithEndpoints.length === 1) {
        return modulesWithEndpoints[0][1].endpointKey;
      }
      return undefined;
    }

    const route = this.moduleRouting.get(moduleKey);
    if (!route) {
      throw new Error(
        `Unknown module "${moduleKey}". Available modules: ${[...this.moduleRouting.keys()].join(', ') || 'none'}`
      );
    }

    if (!route.endpointKey) {
      throw new Error(
        `Module "${moduleKey}" has no endpoint configured. invokeRemote() requires a resolver.endpoint in the manifest. ` +
        `Available modules with endpoints: ${[...this.moduleRouting.entries()].filter(([, r]) => r.endpointKey).map(([k]) => k).join(', ') || 'none'}`
      );
    }

    return route.endpointKey;
  }

  // ── Function Registration ────────────────────────────────────────────────

  /**
   * Register a function with its Forge type.
   * This is the primary way to register non-resolver functions (triggers, consumers, etc.).
   * Resolver-defined functions should use sim.resolver.define() instead.
   */
  registerFunction(key: string, handler: (...args: any[]) => any, type: ForgeFunctionType = 'generic'): void {
    this.functions.register(key, handler, type);
  }

  // ── Resolver Invocation ─────────────────────────────────────────────────

  /**
   * Invoke a resolver function, simulating the @forge/bridge invoke() call.
   * Uses the resolver's { payload, context } wrapping — the UI bridge pattern.
   *
   * The optional third arg is an `InvokeOptions` object:
   *   - `moduleKey` scopes resolver lookup for module-routed resolvers
   *     (validates the function key is accessible from that module — Forge parity).
   *   - `context` overrides request context for THIS invocation only.
   *     Merged onto base context (sticky `setContext()` + defaults). Mutating
   *     state happens only in setContext(); the override here is one-shot.
   *     `extension` is NOT allowed inside `context` — use the top-level option.
   *   - `extension` replaces `req.context.extension` wholesale for THIS
   *     invocation only (placement data has replace semantics, not merge).
   *
   * Example:
   *   await sim.invoke('castVote', payload, { context: { accountId: 'alice' } });
   *   await sim.invoke('getDataA', payload, { moduleKey: 'panel-a' });
   *   await sim.invoke('castVote', payload, {
   *     moduleKey: 'pulse-macro',
   *     context: { accountId: 'bob' },
   *     extension: { content: { id: '12345' } },
   *   });
   */
  async invoke(
    functionKey: string,
    payload?: any,
    options?: InvokeOptions
  ): Promise<any> {
    const { moduleKey, contextOverride } = parseInvokeOptions(options);
    payload = wireInvokePayload(functionKey, payload);

    // Web trigger handlers expect (request, context) — NOT the resolver
    // { payload, context } convention. Real Forge has no bridge-invoke path
    // to a web trigger function, so neither do we (eval B4). Check the
    // MANIFEST as well as the typed registry: if the handler failed to load
    // (or deploy registered nothing), the registry misses but the manifest
    // still knows the binding — without this the caller gets the generic
    // "No resolver defined" error with no webtrigger hint (eval-6 F13).
    const boundWebTriggerKey = this.manifest?.webTriggers.find(wt => wt.functionKey === functionKey)?.key;
    if (this.functions.getType(functionKey) === 'webTrigger' || boundWebTriggerKey) {
      throw new Error(
        `"${functionKey}" is a web trigger handler — it expects (request, context), ` +
        `not the resolver { payload, context } convention, so sim.invoke() would call it wrong. ` +
        `Use sim.fireWebTrigger("${boundWebTriggerKey ?? '<triggerKey>'}") (or the MCP tool forge_fire_web_trigger) instead.`
      );
    }

    this.log('invoke', `Invoking resolver: ${functionKey}${moduleKey ? ` (module: ${moduleKey})` : ''}`, payload);

    // Validate module → resolver access if module context is available
    this.validateResolverAccess(functionKey, moduleKey);

    // The module a bridge invoke comes from (named by the caller, or the one
    // being rendered) names the resolver function whose closure answers, as
    // the platform routes it: module → function → that function's closure.
    const routedModule = moduleKey ?? this.ui.getActiveModule() ?? undefined;
    const route: InvokeRoute | undefined = routedModule
      ? {
          moduleKey: routedModule,
          functionKey: this.moduleRouting.get(routedModule)?.resolverFunctionKey,
          explicit: moduleKey !== undefined,
        }
      : undefined;

    // The function's kind comes from the module that binds it in the
    // manifest (or the registry for programmatic registration). It decides
    // the time budget and, through functionTypeHasUser, whether the function
    // runs as the invoking user or as the app.
    const fnMeta = this.manifest?.functions.get(functionKey);
    const fnType: ForgeFunctionType = fnMeta?.type ?? this.functions.getType(functionKey) ?? 'resolver';
    const runsAsUser = functionTypeHasUser(fnType);

    // Invocation context for shims (realtime scoped-publish gate): only a
    // resolver is a frontend invocation context in Forge. A bare function
    // driven straight through sim.invoke() counts as one.
    const invocationCtx: RealtimeInvocationContext = {
      kind: fnType === 'generic' ? 'resolver' : fnType,
      moduleKey: this.resolveInvocationModuleKey(functionKey, moduleKey),
    };

    // A kind without a user gets Forge's documented Context, built per kind;
    // a per-call override still applies on top (the caller asked for it).
    const functionContext = runsAsUser
      ? undefined
      : { ...this.buildFunctionContext(fnType), ...(contextOverride ?? {}) };

    // `req.context.moduleKey` and `getAppContext().moduleKey` describe the
    // same invocation, so a resolved module key reaches both — as the
    // manifest names it: a sub-module (`--view` / `--edit` / `--config`)
    // routes under its own key, but the platform has one module there.
    const attributedModuleKey = invocationCtx.moduleKey ?? this.currentModuleKey;
    const reportedModuleKey = attributedModuleKey === undefined
      ? undefined
      : contextModuleKey(this.manifest, attributedModuleKey);
    const resolverOverride =
      reportedModuleKey !== undefined && contextOverride?.moduleKey === undefined
        ? { ...(contextOverride ?? {}), moduleKey: reportedModuleKey }
        : contextOverride;

    // Calling convention, from the function-arguments reference: every
    // function that is not a @forge/resolver definition receives two
    // arguments, (payload, context), with context in the documented Context
    // shape; only resolver definitions get one { payload, context } request.
    // The manifest kind decides which, so a Rovo action, workflow rule, JQL
    // function, custom-field value or pre-uninstall function written as the
    // module page shows it runs here as it does on Forge.
    const forgeConvention = fnType !== 'resolver' && fnType !== 'generic';
    let call: () => Promise<any>;
    if (!forgeConvention) {
      call = () => functionContext
        ? this.resolver.invokeWithContext(functionKey, payload, functionContext, route)
        : this.resolver.invoke(functionKey, payload, resolverOverride, route);
    } else {
      const handler = this.getFunction(functionKey);
      if (!handler) {
        throw new Error(
          `No function loaded for "${functionKey}" (a ${fnType} function in the manifest). Did the deploy succeed?`
        );
      }
      if (functionContext) {
        call = () => this.resolver.runWithContext(
          functionContext as ResolverContext,
          () => handler(payload ?? {}, functionContext),
        );
      } else {
        // A user kind called with Forge's convention (a Rovo action): the
        // invoking user is `context.principal`, and the runtime sees the
        // same user as a resolver would.
        const userContext = this.resolver.resolveContext(resolverOverride);
        const forgeContext: Record<string, unknown> = { installContext: userContext.installContext };
        if (userContext.accountId) forgeContext.principal = { accountId: userContext.accountId };
        if (userContext.license !== undefined) forgeContext.license = userContext.license;
        call = () => this.resolver.runWithContext(userContext, () => handler(payload ?? {}, forgeContext));
      }
    }

    const budgetSeconds = invocationBudgetSeconds(fnType, fnMeta?.timeoutSeconds);
    const startMs = Date.now();
    this.pendingInvokeCount++;
    try {
      const { result, console: captured } = await this.runInInvocationContext(
        invocationCtx,
        {
          invocationId: `sim-invocation-${randomUUID()}`,
          functionKey,
          moduleKey: reportedModuleKey ?? invocationCtx.moduleKey,
          moduleType: fnType,
          startMs,
          timeoutMs: budgetSeconds * 1000,
          // User kinds leave `context` unset: the resolver computes the
          // merged context (including the per-call override) and exposes it
          // via getActiveContext(). User-less kinds record theirs here, which
          // is what the runtime view reads (no accountId, so no aaid).
          ...(functionContext ? { context: functionContext } : {}),
        },
        () => withCapture(call)
      );
      this.consoleLogs.push(...captured);
      for (const line of captured) {
        this.log(`console.${line.level}`, line.message);
      }
      this.checkInvocationTime(functionKey, startMs, fnType, budgetSeconds);
      this.log('invoke', `Resolver "${functionKey}" returned`, result);
      return result;
    } catch (err) {
      if ((err as any).capturedConsole) {
        this.consoleLogs.push(...(err as any).capturedConsole);
      }
      this.checkInvocationTime(functionKey, startMs, fnType, budgetSeconds);
      if ((err as { name?: string })?.name === 'NEEDS_AUTHENTICATION_ERR') {
        // withProvider().requestCredentials() rejected, as it does on Forge,
        // where the platform catches this and replaces the app with a
        // consent button. The sim has no consent UI: say what to do instead.
        const serviceKey = (err as { serviceKey?: string }).serviceKey ?? 'the provider';
        this.log('warn',
          `Resolver "${functionKey}" requested credentials for "${serviceKey}". On Forge the user would ` +
          `see a consent button; here, authorize the provider out of band (forge-sim auth --provider ` +
          `${serviceKey}, the Tools UI Providers tab, or sim.externalAuth.setToken() in a test) and invoke again.`);
      }
      this.log('error', `Resolver "${functionKey}" failed: ${err}`);
      throw err;
    } finally {
      this.pendingInvokeCount--;
    }
  }

  /**
   * Number of resolver invocations currently in flight (direct sim.invoke,
   * UI bridge invokes from React effects, MCP forge_invoke — all paths).
   */
  get pendingInvokes(): number {
    return this.pendingInvokeCount;
  }

  /**
   * Resolve when no resolver invocations are in flight.
   *
   * "Idle" means the pending-invoke count has been zero continuously for
   * `quietMs` — the quiet window catches chained work (an invoke resolves,
   * a React effect schedules the next one a tick later).
   *
   * Throws if the simulator is still busy after `timeoutMs` — the error
   * names how many invocations are stuck, so a hung resolver (or an app
   * polling in a loop) is diagnosable instead of silently waiting forever.
   *
   * Typical use — drain before teardown so in-flight UI effects don't land
   * on stopped services:
   *
   *   afterAll(async () => {
   *     await sim.idle();   // optional: sim.stop() already drains
   *     await sim.stop();
   *   });
   */
  async idle(options?: { quietMs?: number; timeoutMs?: number }): Promise<void> {
    const quietMs = options?.quietMs ?? 25;
    const timeoutMs = options?.timeoutMs ?? 5000;
    const deadline = Date.now() + timeoutMs;
    let quietSince = this.pendingInvokeCount === 0 ? Date.now() : null;

    while (true) {
      const now = Date.now();
      if (this.pendingInvokeCount === 0) {
        if (quietSince === null) quietSince = now;
        if (now - quietSince >= quietMs) return;
      } else {
        quietSince = null;
      }
      if (now >= deadline) {
        throw new Error(
          `sim.idle() timed out after ${timeoutMs}ms — ` +
          `${this.pendingInvokeCount} resolver invocation(s) still in flight. ` +
          `A resolver may be hung, or the app may be re-invoking in a loop.`
        );
      }
      await new Promise((r) => setTimeout(r, 5));
    }
  }

  // ── Product API shortcuts ───────────────────────────────────────────────

  /**
   * Create an API client that mirrors @forge/api's interface.
   */
  createApiClient(mode: 'asUser' | 'asApp' = 'asUser') {
    const sim = this;
    return {
      requestJira: (path: string, options?: ProductApiRequest) =>
        sim.productApi.request('jira', path, options),
      requestConfluence: (path: string, options?: ProductApiRequest) =>
        sim.productApi.request('confluence', path, options),
      requestBitbucket: (path: string, options?: ProductApiRequest) =>
        sim.productApi.request('bitbucket', path, options),
    };
  }

  /**
   * Mock product API with simple route definitions.
   */
  mockProductApi(product: string, handler: ProductApiHandler): void {
    this.productApi.mock(product, handler);
  }

  mockProductRoutes(
    product: string,
    routes: Record<string, any>
  ): void {
    this.productApi.mockRoutes(product, routes);
  }

  /**
   * Mock GraphQL responses by operation name.
   * See SimulatedProductApi.mockGraphQL for details.
   */
  mockGraphQL(mocks: Record<string, any>): void {
    this.productApi.mockGraphQL(mocks);
  }

  // ── Queue shortcuts ─────────────────────────────────────────────────────

  /**
   * Register a consumer handler for a queue.
   *
   * The handler runs inside a 'consumer' invocation context — like real
   * Forge, queue consumers are async (non-frontend) invocations, so scoped
   * realtime.publish() is unavailable there (use publishGlobal()). The
   * `context` the queue delivers is the sim's consumer Context
   * (buildFunctionContext): the app's identity, never the pusher's user.
   */
  registerConsumer(
    queueKey: string,
    handler: (event: any, context: any) => Promise<any>,
    registration: ConsumerRegistration = {},
  ): void {
    const budgetSeconds = invocationBudgetSeconds('consumer', registration.timeoutSeconds);
    this.queue.registerConsumer(queueKey, (event: any, context: any) =>
      this.runInInvocationContext(
        { kind: 'consumer', moduleKey: registration.moduleKey ?? null },
        {
          invocationId: `sim-invocation-${randomUUID()}`,
          functionKey: registration.functionKey ?? null,
          // getAppContext().moduleKey is the consumer module's key, as on
          // Forge; a bare queue registration has only the queue to name.
          moduleKey: registration.moduleKey ?? queueKey,
          moduleType: 'consumer',
          startMs: Date.now(),
          timeoutMs: budgetSeconds * 1000,
          context,
        },
        () => handler(event, context)
      ),
      { timeoutSeconds: budgetSeconds },
    );
  }

  // ── Trigger Simulation ──────────────────────────────────────────────────

  /**
   * Look up a function handler — checks function registry first, then resolver.
   * This allows both the new registerFunction() path and the legacy resolver.define() path to work.
   */
  private getFunction(key: string): ((...args: any[]) => any) | undefined {
    return this.functions.getHandler(key) ?? this.resolver.getHandler(key);
  }

  /**
   * Build the default Forge context, consulting the connected Atlassian
   * account (if any) for accountId/cloudId/siteUrl. Single source of truth
   * shared by the resolver, trigger, and UI render paths so they don't
   * disagree on who the current user is.
   *
   * Falls back to the sim-* placeholders when no real account is connected.
   */
  getDefaultContext(): ResolverContext {
    const account = this.productApi.connectedAccount;
    const cloudId = account?.cloudId ?? 'sim-cloud-001';
    return {
      accountId: account?.accountId ?? 'sim-user-001',
      cloudId,
      siteUrl: account ? `https://${account.site}` : 'https://sim-site.atlassian.net',
      moduleKey: 'sim-module',
      // One site id per installation: the install ARI names the same cloudId
      // the context reports.
      installContext: `ari:cloud:jira::site/${cloudId}`,
    };
  }

  /**
   * The `context` argument for a function kind that runs without a user:
   * Forge's documented Context
   * (https://developer.atlassian.com/platform/forge/function-reference/arguments/),
   * which is `installContext` plus the optional `license`, and never a
   * `principal`, `accountId` or `cloudId`. Who a function runs as is decided
   * by its kind (function-registry.ts), so the sticky resolver context and
   * the last render's user do not reach here; only the installation-level
   * fields of `setContext()` (`installContext`, `license`) do.
   */
  buildFunctionContext(kind: ForgeFunctionType): Record<string, unknown> {
    if (functionTypeHasUser(kind)) {
      throw new Error(`buildFunctionContext: "${kind}" functions run as a user; their context comes from the resolver.`);
    }
    const sticky = this.resolver.getContextOverrides();
    const context: Record<string, unknown> = {
      installContext: sticky.installContext ?? this.getDefaultContext().installContext,
    };
    if (sticky.license !== undefined) context.license = sticky.license;
    return context;
  }

  /**
   * Fire a product event trigger (e.g., 'avi:jira:created:issue').
   *
   * Per Forge docs, trigger handlers receive TWO arguments: (event, context)
   * - event: event-specific payload ({ issue: {...} }, { sprint: {...} }, etc.)
   * - context: standard context object
   *
   * The payload names its event as `eventType`, as every product event and
   * custom app event does on Forge, unless `data` supplies one. The two life
   * cycle events (`avi:forge:installed:app`, `avi:forge:upgraded:app`) have
   * no such field, so they get none:
   * https://developer.atlassian.com/platform/forge/events-reference/life-cycle/
   *
   * Overload behavior:
   * - known documented trigger names get strong payload typing
   * - arbitrary strings still work for forward-compat and experimentation
   */
  async fireTrigger<K extends keyof TriggerPayloadByEvent>(eventName: K, data: TriggerPayloadByEvent[K]): Promise<any[]>;
  async fireTrigger(eventName: string, data?: Record<string, unknown>): Promise<any[]>;
  async fireTrigger(eventName: string, data: Record<string, unknown> = {}): Promise<any[]> {
    if (!this.manifest) {
      throw new Error('No manifest loaded. Call loadManifest() first.');
    }

    const matchingTriggers = this.manifest.triggers.filter(
      (t) => t.events.includes(eventName)
    );

    if (matchingTriggers.length === 0) {
      this.log('warn', `No triggers registered for event: ${eventName}`);
      return [];
    }

    const context = this.buildFunctionContext('trigger');
    const event = triggerEventPayload(eventName, data);

    // Eval-10 F10: real custom app-event deliveries carry per-subscriber
    // `context` (cloudId + the RECEIVING trigger's moduleKey + userAccess)
    // and a `contextToken` inside the event payload itself — unlike product
    // events, which only get context as the second handler argument.
    // https://developer.atlassian.com/platform/forge/events-reference/app-events/
    const isAppEvent = eventName.startsWith('avi:cloud:ecosystem::event/');

    const results: any[] = [];
    for (const trigger of matchingTriggers) {
      this.log('trigger', `Firing trigger "${trigger.key}" for event: ${eventName}`);

      const handler = this.getFunction(trigger.functionKey);
      if (!handler) {
        this.log('error', `No handler registered for trigger function: ${trigger.functionKey}`);
        results.push({ error: `No handler for ${trigger.functionKey}` });
        continue;
      }

      const deliveredEvent = isAppEvent
        ? {
            ...event,
            context: data.context ?? {
              cloudId: this.getDefaultContext().cloudId,
              moduleKey: trigger.key,
              userAccess: { enabled: false },
            },
            contextToken: data.contextToken ?? 'sim-context-token',
          }
        : event;

      const triggerStartMs = Date.now();
      try {
        const { result, console: captured } = await this.runInInvocationContext(
          { kind: 'trigger', moduleKey: null },
          {
            invocationId: `sim-invocation-${randomUUID()}`,
            functionKey: trigger.functionKey,
            moduleKey: trigger.key,
            moduleType: 'trigger',
            startMs: triggerStartMs,
            timeoutMs: INVOCATION_LIMITS.trigger * 1000,
            context,
          },
          () => withCapture(() => handler(deliveredEvent, context))
        );
        this.consoleLogs.push(...captured);
        for (const line of captured) {
          this.log(`console.${line.level}`, line.message);
        }
        this.checkInvocationTime(`trigger:${trigger.key}`, triggerStartMs, 'trigger');
        results.push(result);
      } catch (err) {
        if ((err as any).capturedConsole) {
          this.consoleLogs.push(...(err as any).capturedConsole);
        }
        this.checkInvocationTime(`trigger:${trigger.key}`, triggerStartMs, 'trigger');
        this.log('error', `Trigger "${trigger.key}" failed: ${err}`);
        results.push({ error: String(err) });
      }
    }
    return results;
  }

  /**
   * Fire a scheduled trigger.
   *
   * Per Forge docs, scheduled trigger handlers receive a SINGLE argument:
   *   { context: { cloudId, moduleKey }, contextToken }
   *
   * The handler's RETURN VALUE IS IGNORED — Atlassian's scheduled-trigger
   * doc: "If a function invoked from a scheduled trigger returns a value,
   * it is ignored." (An earlier version demanded the web-trigger
   * { statusCode } shape and reported 424 otherwise, which failed deploys
   * for handlers Atlassian's own example uses — adversarial 1019 F4.)
   *
   * The sim's result shape is its own report, not a platform response:
   * - handler completed → { statusCode: 204 }
   * - handler threw     → { statusCode: 500, error } (Forge logs the error
   *   and does not retry; here the error is surfaced to the caller)
   */
  async fireScheduledTrigger(triggerKey: string): Promise<{ statusCode: number; error?: string }> {
    if (!this.manifest) {
      throw new Error('No manifest loaded. Call loadManifest() first.');
    }

    const st = this.manifest.scheduledTriggers.find(t => t.key === triggerKey);
    if (!st) {
      throw new Error(`No scheduled trigger with key "${triggerKey}". Available: ${this.manifest.scheduledTriggers.map(t => t.key).join(', ')}`);
    }

    const handler = this.getFunction(st.functionKey);
    if (!handler) {
      throw new Error(`No handler registered for scheduled trigger function: ${st.functionKey}`);
    }

    this.log('scheduledTrigger', `Firing scheduled trigger: ${triggerKey} (${st.functionKey})`);

    // Scheduled triggers can have custom timeoutSeconds (up to 900s)
    const fnMeta = this.manifest.functions.get(st.functionKey);
    const customTimeout = invocationBudgetSeconds('scheduledTrigger', fnMeta?.timeoutSeconds);

    // Build the request object per Forge docs
    const request = {
      context: {
        cloudId: this.getDefaultContext().cloudId,
        moduleKey: triggerKey,
      },
      contextToken: 'sim-context-token',
    };

    // Scheduled triggers run without a user context.
    const context = this.buildFunctionContext('scheduledTrigger');

    const schedStartMs = Date.now();
    try {
      const { result, console: captured } = await this.runInInvocationContext(
        { kind: 'scheduledTrigger', moduleKey: null },
        {
          invocationId: `sim-invocation-${randomUUID()}`,
          functionKey: st.functionKey,
          moduleKey: triggerKey,
          moduleType: 'scheduledTrigger',
          startMs: schedStartMs,
          timeoutMs: (customTimeout ?? INVOCATION_LIMITS.scheduledTrigger) * 1000,
          context,
        },
        () => withCapture(() => handler(request, context))
      );
      this.consoleLogs.push(...captured);
      for (const line of captured) {
        this.log(`console.${line.level}`, line.message);
      }
      this.checkInvocationTime(`scheduledTrigger:${triggerKey}`, schedStartMs, 'scheduledTrigger', customTimeout);

      // Per Forge docs the return value is ignored — any completion is a
      // success. Mention non-undefined returns so apps written against the
      // old (wrong) { statusCode } contract learn the value does nothing.
      if (result !== undefined && result !== null) {
        this.log('scheduledTrigger',
          `Scheduled trigger "${triggerKey}" returned a value — ignored ` +
          `(per Forge: scheduled trigger return values are ignored)`
        );
      }
      this.log('scheduledTrigger', `Scheduled trigger "${triggerKey}" completed successfully`);
      return { statusCode: 204 };
    } catch (err) {
      if ((err as any).capturedConsole) {
        this.consoleLogs.push(...(err as any).capturedConsole);
      }
      this.log('error', `Scheduled trigger "${triggerKey}" threw: ${err}`);
      return { statusCode: 500, error: String(err) };
    }
  }

  /**
   * Fire a web trigger in-process, without an HTTP server (eval B4/B5).
   *
   * Builds the Forge request shape ({ method, path, headers,
   * queryParameters, body } — multi-value headers/query, string body),
   * invokes the handler with the (request, context) web trigger
   * convention, and returns the Forge-shaped response the HTTP caller
   * would see. Handler exceptions and malformed results become 500
   * *responses* (matching what a real webhook caller observes), never
   * thrown errors. Static-output triggers (response.type: static) resolve
   * their configured output.
   *
   * Example:
   *   const res = await sim.fireWebTrigger('github-webhook', {
   *     method: 'POST',
   *     headers: { 'content-type': 'application/json' },
   *     body: { action: 'opened' },   // objects are JSON-stringified
   *   });
   *   expect(res.statusCode).toBe(200);
   *
   * Throws only for setup problems: no manifest, unknown trigger key, or
   * a handler function that failed to load.
   */
  async fireWebTrigger(triggerKey: string, request?: WebTriggerRequestInit): Promise<WebTriggerResponse> {
    if (!this.manifest) {
      throw new Error('No manifest loaded. Call deploy() first.');
    }

    const trigger = this.manifest.webTriggers.find(wt => wt.key === triggerKey);
    if (!trigger) {
      const available = this.manifest.webTriggers.map(wt => wt.key);
      throw new Error(
        `No web trigger with key "${triggerKey}". ` +
        (available.length ? `Available: ${available.join(', ')}` : 'The manifest declares no webtrigger modules.'),
      );
    }

    const forgeRequest = buildInProcessForgeRequest(triggerKey, request);
    this.log('webTrigger', `Firing web trigger: ${triggerKey} (${trigger.functionKey}) ${forgeRequest.method} ${forgeRequest.path}`);

    const fnMeta = this.manifest.functions.get(trigger.functionKey);
    // Web triggers run without a user context.
    const context = this.buildFunctionContext('webTrigger');
    const startMs = Date.now();
    this.pendingInvokeCount++;
    try {
      const { result, console: captured } = await this.runInInvocationContext(
        { kind: 'webTrigger', moduleKey: null },
        {
          invocationId: `sim-invocation-${randomUUID()}`,
          functionKey: trigger.functionKey,
          moduleKey: triggerKey,
          moduleType: 'webTrigger',
          startMs,
          // timeoutSeconds does not apply to web triggers (function module reference).
          timeoutMs: INVOCATION_LIMITS.webTrigger * 1000,
          context,
        },
        () => withCapture(() => executeWebTrigger(this, trigger, forgeRequest, context))
      );
      this.consoleLogs.push(...captured);
      for (const line of captured) {
        this.log(`console.${line.level}`, line.message);
      }
      this.checkInvocationTime(`webTrigger:${triggerKey}`, startMs, 'webTrigger');
      this.log('webTrigger', `Web trigger "${triggerKey}" → ${result.statusCode}`);
      return result;
    } catch (err) {
      if ((err as any).capturedConsole) {
        this.consoleLogs.push(...(err as any).capturedConsole);
      }
      this.log('error', `Web trigger "${triggerKey}" failed: ${err}`);
      throw err;
    } finally {
      this.pendingInvokeCount--;
    }
  }

  // ── Logging ─────────────────────────────────────────────────────────────

  private log(level: string, message: string, data?: any): void {
    const entry: LogEntry = {
      timestamp: Date.now(),
      level,
      message,
      data,
    };
    this.logs.push(entry);
    for (const listener of this.logListeners) {
      try { listener(entry); } catch (err) {
        console.error('[forge-sim] Log listener threw:', err instanceof Error ? err.message : err);
      }
    }
  }

  /** Register a listener for real-time log events. Returns unsubscribe function. */
  onLog(listener: (entry: LogEntry) => void): () => void {
    this.logListeners.push(listener);
    return () => {
      this.logListeners = this.logListeners.filter(l => l !== listener);
    };
  }

  getLogs(): LogEntry[] {
    return [...this.logs];
  }

  getConsoleLogs(): ConsoleLine[] {
    return [...this.consoleLogs];
  }

  /**
   * Build the response payload for the MCP `forge_logs` tool (and any other
   * caller that wants the same JSON shape). Extracted as a pure function so
   * tests can lock down the contract without spinning up the MCP server.
   *
   * F4: the captured `console.*` lines used to be shown only as a count
   * (`consoleLinesTotal: N`) while the actual lines hid in the main `logs`
   * stream under the obscure `level=console.<kind>` prefix — agents had to
   * guess that filter. Now they live in their own top-level `console` array
   * so they're impossible to miss. The `logs` view still includes the
   * `console.*` entries (mirrored via `this.log()` from each capture site)
   * so existing filter-based discovery keeps working.
   */
  buildLogsResponse(options?: {
    /** Filter `logs` entries by exact level match or level prefix. */
    level?: string;
    /** Maximum entries to return for both `logs` and `console`. Default 100. */
    limit?: number;
  }): {
    totalEntries: number;
    showing: number;
    consoleLinesTotal: number;
    console: Array<{ time: string; level: string; message: string }>;
    logs: Array<{ time: string; level: string; message: string; data?: unknown }>;
  } {
    const { level, limit } = options ?? {};
    let logs = this.getLogs();
    if (level) {
      logs = logs.filter((l) => l.level === level || l.level.startsWith(level));
    }
    const maxEntries = limit ?? 100;
    const recentLogs = logs.slice(-maxEntries);
    const recentConsole = this.consoleLogs.slice(-maxEntries);

    return {
      totalEntries: logs.length,
      showing: recentLogs.length,
      consoleLinesTotal: this.consoleLogs.length,
      console: recentConsole.map((line) => ({
        time: new Date(line.timestamp).toISOString(),
        level: line.level,
        message: line.message,
      })),
      logs: recentLogs.map((l) => ({
        time: new Date(l.timestamp).toISOString(),
        level: l.level,
        message: l.message,
        ...(l.data !== undefined ? { data: l.data } : {}),
      })),
    };
  }

  clearLogs(): void {
    this.logs.length = 0;
    this.consoleLogs.length = 0;
  }

  // ── Invocation Timing ──────────────────────────────────────────────────

  /**
   * Check if an invocation exceeded its Forge time limit and log a warning.
   * Returns the elapsed time in ms.
   */
  private checkInvocationTime(
    label: string,
    startMs: number,
    type: string,
    customTimeoutSeconds?: number,
  ): number {
    const elapsedMs = Date.now() - startMs;
    const limitSeconds = customTimeoutSeconds ?? INVOCATION_LIMITS[type] ?? 25;
    const elapsedSeconds = elapsedMs / 1000;

    if (elapsedSeconds > limitSeconds) {
      this.log('error',
        `⏱️ TIMEOUT: "${label}" took ${elapsedSeconds.toFixed(1)}s — exceeds Forge ${type} limit of ${limitSeconds}s. ` +
        `In production, this invocation would be killed by the Forge runtime.`
      );
    } else if (elapsedSeconds > limitSeconds * 0.8) {
      this.log('warn',
        `⏱️ SLOW: "${label}" took ${elapsedSeconds.toFixed(1)}s — approaching Forge ${type} limit of ${limitSeconds}s (80% threshold).`
      );
    }

    return elapsedMs;
  }

  /**
   * Validate Rovo action inputs against the action's schema.
   * Returns an array of validation errors (empty = valid).
   */
  validateActionInputs(actionKey: string, payload: Record<string, any>): string[] {
    if (!this.manifest) return [];
    const action = this.manifest.actions.find(a => a.key === actionKey);
    if (!action) return [];

    const errors: string[] = [];
    for (const [name, schema] of Object.entries(action.inputs)) {
      const value = payload[name];

      // Check required
      if (schema.required && (value === undefined || value === null || value === '')) {
        errors.push(`Missing required input: "${name}" (${schema.title})`);
        continue;
      }

      if (value === undefined || value === null) continue;

      // Check type
      switch (schema.type) {
        case 'string':
          if (typeof value !== 'string') errors.push(`Input "${name}" should be string, got ${typeof value}`);
          break;
        case 'integer':
          if (typeof value !== 'number' || !Number.isInteger(value)) errors.push(`Input "${name}" should be integer, got ${typeof value === 'number' ? value : typeof value}`);
          break;
        case 'number':
          if (typeof value !== 'number') errors.push(`Input "${name}" should be number, got ${typeof value}`);
          break;
        case 'boolean':
          if (typeof value !== 'boolean') errors.push(`Input "${name}" should be boolean, got ${typeof value}`);
          break;
      }
    }

    return errors;
  }

  // ── Auth / Environment Connection ───────────────────────────────────────

  /**
   * Load auth credentials from environment variables and/or .forge-sim config files.
   * **Must be called after deploy()** — uses the deployed app directory for .forge-sim lookups.
   *
   * This is the ONLY way the in-process library connects: `createSimulator()`
   * and `deploy()` never load credentials on their own. The channels decide
   * when to call it (src/auth/connect-policy.ts): `forge-sim dev` by default
   * (`--offline` to skip), the MCP server and the CLI daemon only when asked
   * (`--connect` / FORGE_SIM_CONNECT=1). Mocks win over whatever it connects.
   *
   * ENV vars take priority over .forge-sim files.
   *
   * **Atlassian credentials (ENV):**
   *   FORGE_SIM_SITE, FORGE_SIM_EMAIL, FORGE_SIM_PAT — builds a PAT account
   *   FORGE_SIM_CLOUD_ID, FORGE_SIM_ACCOUNT_ID — optional overrides
   *
   * **Atlassian credentials (.forge-sim fallback):**
   *   Loads from loadCredentials(appDir) → getDefaultAccount()
   *
   * **Third-party provider tokens (ENV):**
   *   FORGE_SIM_PROVIDER_<KEY>_TOKEN — KEY is provider key uppercased, hyphens→underscores
   *
   * **Third-party tokens (.forge-sim fallback):**
   *   Loads from credential store thirdParty tokens for the default account
   *
   * **Provider secrets (.forge-sim only):**
   *   Always tries loadProviderSecrets(appDir)
   */
  async loadAuthFromEnv(): Promise<LoadAuthResult> {
    if (!this.appDir) {
      throw new Error('loadAuthFromEnv() requires deploy() to be called first');
    }
    const appDir = this.appDir;
    const result: LoadAuthResult = { atlassian: { connected: false }, providers: [] };
    // Record what this call loads, so unloadAuth() can take back exactly
    // that (and nothing set some other way). Cumulative across calls.
    const loaded = (this.loadedAuth ??= {
      account: null, tokens: new Map(), secrets: new Map(), llmKey: null,
    });
    const setToken = (providerKey: string, token: import('./auth/credentials.js').ThirdPartyToken) => {
      this.externalAuth.setToken(providerKey, token);
      loaded.tokens.set(providerKey, token);
    };

    // Track which provider keys got tokens from env vars (so we skip them in fallback)
    const envProviderKeys = new Set<string>();

    // ── 1. Atlassian credentials ──────────────────────────────────────────

    const envSite = process.env.FORGE_SIM_SITE;
    const envEmail = process.env.FORGE_SIM_EMAIL;
    const envPat = process.env.FORGE_SIM_PAT;

    if (envSite && envEmail && envPat) {
      // Build PAT account from env vars
      const account: import('./auth/credentials.js').AtlassianAccount = {
        id: 'env-pat',
        name: envEmail.split('@')[0],
        email: envEmail,
        site: envSite,
        cloudId: process.env.FORGE_SIM_CLOUD_ID ?? 'env-cloud-id',
        accountId: process.env.FORGE_SIM_ACCOUNT_ID ?? 'env-user',
        authType: 'pat',
        accessToken: envPat,
        refreshToken: '',
        expiresAt: 0,
        scopes: [],
        default: true,
      };

      this.productApi.connectRealApis(account);
      loaded.account = account;
      result.atlassian = { connected: true, site: envSite, authType: 'pat' };
      this.log('info', `Connected to Atlassian via PAT (env): ${envSite}`);
    } else {
      // .forge-sim fallback
      try {
        const { loadCredentials, getDefaultAccount } = await import('./auth/credentials.js');
        const store = await loadCredentials(appDir);
        const account = getDefaultAccount(store);

        if (account) {
          this.productApi.connectRealApis(account);
          loaded.account = account;

          result.atlassian = { connected: true, site: account.site, authType: account.authType };
          this.log('info', `Connected to Atlassian via PAT (.forge-sim): ${account.site}`);

          // Load third-party OAuth tokens for this account from credential store
          const thirdPartyTokens = store.thirdParty[account.id];
          if (thirdPartyTokens) {
            for (const [providerKey, token] of Object.entries(thirdPartyTokens)) {
              // Only set if not already set by env var
              if (!envProviderKeys.has(providerKey)) {
                setToken(providerKey, token);
                result.providers.push(providerKey);
                this.log('info', `Loaded 3p token (.forge-sim): ${providerKey}`);
              }
            }
          }
        }
      } catch {}
    }

    // ── 2. Third-party provider tokens (ENV) ─────────────────────────────

    const providerEnvPrefix = 'FORGE_SIM_PROVIDER_';
    const providerEnvSuffix = '_TOKEN';
    for (const [envKey, envValue] of Object.entries(process.env)) {
      if (envKey.startsWith(providerEnvPrefix) && envKey.endsWith(providerEnvSuffix) && envValue) {
        // Extract provider key: FORGE_SIM_PROVIDER_GOOGLE_APIS_TOKEN → GOOGLE_APIS → google-apis
        const rawKey = envKey.slice(providerEnvPrefix.length, -providerEnvSuffix.length);
        const providerKey = rawKey.toLowerCase().replace(/_/g, '-');
        setToken(providerKey, { provider: providerKey, accessToken: envValue });
        envProviderKeys.add(providerKey);
        if (!result.providers.includes(providerKey)) {
          result.providers.push(providerKey);
        }
        this.log('info', `Loaded 3p token (env): ${providerKey}`);
      }
    }

    // ── 3. Third-party tokens (.forge-sim fallback for non-env providers) ─

    // If we connected via env PAT (no credential store account), try loading 3p tokens from store too
    if (envSite && envEmail && envPat) {
      try {
        const { loadCredentials, getDefaultAccount } = await import('./auth/credentials.js');
        const store = await loadCredentials(appDir);
        const account = getDefaultAccount(store);
        if (account) {
          const thirdPartyTokens = store.thirdParty[account.id];
          if (thirdPartyTokens) {
            for (const [providerKey, token] of Object.entries(thirdPartyTokens)) {
              if (!envProviderKeys.has(providerKey)) {
                setToken(providerKey, token);
                if (!result.providers.includes(providerKey)) {
                  result.providers.push(providerKey);
                }
                this.log('info', `Loaded 3p token (.forge-sim): ${providerKey}`);
              }
            }
          }
        }
      } catch {}
    }

    // ── 4. Provider secrets (.forge-sim only) ─────────────────────────────

    try {
      const { loadProviderSecrets } = await import('./external-auth-store.js');
      const secrets = await loadProviderSecrets(appDir);
      this.externalAuth.loadSecrets(secrets);
      for (const [key, val] of Object.entries(secrets)) {
        if (val.clientSecret) loaded.secrets.set(key, val.clientSecret);
      }
      const secretCount = Object.keys(secrets).length;
      if (secretCount > 0) {
        result.providerSecrets = secretCount;
        this.log('info', `Loaded ${secretCount} provider secret${secretCount > 1 ? 's' : ''}`);
      }
    } catch {}

    // ── 5. LLM API key (Anthropic for @forge/llm) ──────────────────────

    try {
      const { getAnthropicApiKey } = await import('./auth/config.js');
      const llmKey = await getAnthropicApiKey();
      if (llmKey) {
        const source = process.env.ANTHROPIC_API_KEY?.trim() ? 'env' : 'config';
        // An env key is read at call time (SimulatedLLM.getApiKey) whether
        // or not this runs, so only the `auth --llm` config key is loaded
        // here — and only it is recorded, so unloadAuth() never reports
        // taking back a key that keeps working.
        if (source === 'config') {
          this.llm.setApiKey(llmKey);
          loaded.llmKey = llmKey;
        }
        result.llm = { configured: true, source };
        this.log('info', `Loaded Anthropic API key (${source})`);
      }
    } catch {}

    return result;
  }

  /** What loadAuthFromEnv() loaded, for unloadAuth(). Null when nothing was. */
  private loadedAuth: {
    account: import('./auth/credentials.js').AtlassianAccount | null;
    tokens: Map<string, import('./auth/credentials.js').ThirdPartyToken>;
    secrets: Map<string, string>;
    llmKey: string | null;
  } | null = null;

  /**
   * Take back what `loadAuthFromEnv()` loaded: disconnect the Atlassian
   * account and drop the provider tokens, provider client secrets and
   * Anthropic config key it set — including a provider token DERIVED from
   * one of them: a loaded token that was refreshed since, or a token an
   * OAuth flow exchanged with a loaded client secret. Anything else is left
   * alone: a value set some other way (a test's own `externalAuth.setToken()`
   * after the load), and an `ANTHROPIC_API_KEY` in the process env, which
   * applies at call time and is not forge-sim's to unload. A value the load
   * overwrote is removed, not restored. Returns what was dropped.
   *
   * Recording is cumulative across `loadAuthFromEnv()` calls and cleared
   * here. `reset()` does not do this (it keeps provider tokens and the LLM
   * key); the daemon and dev Tools API call it on every `/api/reset` and
   * before every `/api/deploy` (a connecting one reloads after deploying),
   * and MCP `forge_deploy` before deploying, so nothing an earlier connect
   * loaded outlives a deploy or reset that did not ask for it.
   */
  unloadAuth(): UnloadAuthResult {
    const dropped: UnloadAuthResult = { providers: [], providerSecrets: 0, llm: false };
    const loaded = this.loadedAuth;
    this.loadedAuth = null;
    if (!loaded) return dropped;

    if (loaded.account && this.productApi.connectedAccount === loaded.account) {
      this.productApi.disconnectRealApis();
      dropped.atlassian = loaded.account.site;
    }
    for (const key of new Set([...loaded.tokens.keys(), ...loaded.secrets.keys()])) {
      const current = this.externalAuth.getToken(key);
      if (!current) continue;
      const origin = this.externalAuth.tokenOrigin(current);
      const fromLoad = 'exchangedWith' in origin
        ? origin.exchangedWith === loaded.secrets.get(key)
        : origin === loaded.tokens.get(key);
      if (fromLoad) {
        this.externalAuth.revokeToken(key);
        dropped.providers.push(key);
      }
    }
    for (const [key, secret] of loaded.secrets) {
      if (this.externalAuth.getSecret(key) === secret) {
        this.externalAuth.removeSecret(key);
        dropped.providerSecrets++;
      }
    }
    if (loaded.llmKey !== null && this.llm.getConfigApiKey() === loaded.llmKey) {
      this.llm.clearApiKey();
      dropped.llm = true;
    }
    if (dropped.atlassian || dropped.providers.length > 0 || dropped.providerSecrets > 0 || dropped.llm) {
      this.log('info', 'Unloaded stored credentials', dropped);
    }
    return dropped;
  }

  // ── Full Reset ──────────────────────────────────────────────────────────

  /**
   * Clear all simulator state — KVS, queues, resolvers, manifest, logs,
   * UI bridge, realtime, and SQL tables. The MySQL server itself stays
   * running (restarting it would cost seconds per reset); only its tables
   * are dropped, leaving an empty schema.
   *
   * Async because clearing SQL requires a query roundtrip. If SQL was
   * never started, the SQL portion is a no-op.
   *
   * Call `stop()` (separately) to actually shut down the MySQL server.
   */
  async reset(): Promise<void> {
    // Tear down UI bridge first — swallows stale React effects that fire after reset
    this.ui.reset();
    // Full teardown variants: reset() is one of only two places (with
    // deploy) allowed to touch module WIRING — consumer registrations and
    // entity schemas — not just runtime data. The plain clear() methods
    // preserve wiring so user-land state hygiene can't silently unwire the
    // app (eval-9 E9-5).
    this.kvs.clearAll();
    this.queue.clearAll();
    this.resolver.clear();
    this.functions.clear();
    this.productApi.clear();
    this.properties.clear();
    this.i18n.clear();
    this.remotes.setManifest(null);
    this.llm.reset();
    this.moduleRouting.clear();
    this.resolverOwnership.clear();
    this.realtime.reset();
    this.objectStore.reset();
    this.webTriggerUrls.reset();
    // Restores process.env; ephemeral vars deliberately SURVIVE reset —
    // real Forge variables are environment-scoped, not deployment-scoped,
    // and MCP forge_deploy defaults to reset:true which would otherwise
    // clobber pre-deploy forge_variables_set calls.
    this.variables.reset();
    this.manifest = null;
    this.logs.length = 0;
    this.consoleLogs.length = 0;
    // SQL: drop every view, table and routine but keep the server running.
    await this.sql.reset();
  }

  /**
   * Stop all background services (MySQL server, etc.).
   * Call this when you're done with the simulator.
   *
   * Drains in-flight resolver invocations first (bounded). Without the
   * drain, a fire-and-forget UI effect (useEffect → invoke → @forge/sql)
   * still running at teardown lands on a stopped MySQL and surfaces as an
   * unhandled ForgeSQLError ("connection is in closed state") that the test
   * runner can't attribute to anything. If invocations are still stuck
   * after the drain window, stop() warns and proceeds.
   *
   * Then releases what this simulator put in the process: the environment
   * variables a deploy injected into process.env go back to their prior
   * values, and if this is the bound simulator the seams are detached, so
   * a late call from its app code fails naming the stop, the bridge call
   * log is cleared, and getSimulator() throws until the next simulator is
   * constructed. A simulator another one has superseded releases only its
   * own variables.
   */
  async stop(): Promise<void> {
    try {
      await this.idle({ timeoutMs: 3000 });
    } catch (err) {
      console.warn(
        `[forge-sim] sim.stop(): ${err instanceof Error ? err.message : err} ` +
        `— stopping anyway; late failures from those invocations may surface as unhandled errors.`
      );
    }
    this.objectStore.stop();
    await this.sql.stop();
    this.variables.reset();
    this.i18n.dispose();
    unbindSimulator(this);
  }
}

export interface LogEntry {
  timestamp: number;
  level: string;
  message: string;
  data?: any;
}

/** What `sim.unloadAuth()` dropped. */
export interface UnloadAuthResult {
  /** Site of the Atlassian account it disconnected, if one was connected. */
  atlassian?: string;
  /** Provider keys whose loaded token it removed (or a token refreshed from it, or exchanged with a loaded client secret). */
  providers: string[];
  /** Number of provider client secrets it removed. */
  providerSecrets: number;
  /** Whether it cleared the `forge-sim auth --llm` config key. */
  llm: boolean;
}

export interface LoadAuthResult {
  atlassian: {
    connected: boolean;
    site?: string;
    authType?: string;
  };
  /** Provider keys that had tokens loaded (from env or .forge-sim). */
  providers: string[];
  /**
   * Number of provider client secrets loaded from
   * `<app>/.forge-sim/providers.json`. Present only when at least one was.
   */
  providerSecrets?: number;
  /** LLM (Anthropic) API key status. */
  llm?: {
    configured: boolean;
    source: 'env' | 'config';
  };
}

/**
 * Validate and unpack the InvokeOptions third arg of sim.invoke().
 *
 * Pre-release we reject anything that isn't a plain options object — common
 * mistakes get a TypeError pointing at the intended shape rather than a
 * confusing downstream "Unknown module '[object Object]'" failure.
 *
 * Accepts:
 *   - undefined / null  (no options)
 *   - { moduleKey?: string, context?: Partial<ResolverContext>, extension?: Record<string, unknown> }
 *
 * Rejects (with a fix-it hint):
 *   - strings, numbers, booleans, arrays
 *   - objects with unknown top-level keys (e.g. raw `{ accountId: 'x' }`)
 *   - `extension` nested inside `context` (merge vs replace semantics — the
 *     dedicated top-level option is the only way to pass placement data)
 */
function parseInvokeOptions(
  options: InvokeOptions | undefined
): { moduleKey: string | undefined; contextOverride: Partial<ResolverContext> | undefined } {
  if (options === undefined || options === null) {
    return { moduleKey: undefined, contextOverride: undefined };
  }

  if (typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError(
      `sim.invoke() third arg must be an InvokeOptions object ` +
      `({ moduleKey?, context?, extension? }) or omitted. Got: ${typeof options}` +
      (typeof options === 'string'
        ? `. To scope to a module, use { moduleKey: "${options}" }.`
        : '')
    );
  }

  const known = new Set(['moduleKey', 'context', 'extension']);
  const unknownKeys = Object.keys(options).filter((k) => !known.has(k));

  if (unknownKeys.length > 0) {
    // Detect the most common mistake: passing a bare context shape like
    // { accountId: 'alice' } instead of { context: { accountId: 'alice' } }.
    const looksLikeContext = unknownKeys.some((k) =>
      ['accountId', 'cloudId', 'siteUrl', 'installContext', 'principal', 'license', 'localId'].includes(k)
    );
    const hint = looksLikeContext
      ? ` Did you mean { context: { ${unknownKeys.map((k) => `${k}: ...`).join(', ')} } }?`
      : '';
    throw new TypeError(
      `sim.invoke() options object has unknown key(s): ${unknownKeys.map((k) => `"${k}"`).join(', ')}. ` +
      `Valid keys: moduleKey, context, extension.${hint}`
    );
  }

  const { moduleKey, context, extension } = options;

  if (moduleKey !== undefined && typeof moduleKey !== 'string') {
    throw new TypeError(
      `sim.invoke() options.moduleKey must be a string, got: ${typeof moduleKey}`
    );
  }

  if (context !== undefined && (typeof context !== 'object' || context === null || Array.isArray(context))) {
    throw new TypeError(
      `sim.invoke() options.context must be an object (Partial<ResolverContext>), got: ${typeof context}`
    );
  }

  // Same rule as buildForgeContext: `context` merges, `extension` replaces.
  // Nesting one inside the other mixes the semantics — reject with a fix-it.
  if (context && 'extension' in context) {
    throw new TypeError(
      `context.extension is not supported — the context option merges fields, but extension ` +
      `data replaces the whole extension object. Pass it via the dedicated top-level option ` +
      `instead: { context: {...}, extension: {...} }.`
    );
  }

  if (extension !== undefined && (typeof extension !== 'object' || extension === null || Array.isArray(extension))) {
    throw new TypeError(
      `sim.invoke() options.extension must be an object, got: ${Array.isArray(extension) ? 'array' : typeof extension}`
    );
  }

  const contextOverride =
    extension !== undefined ? { ...context, extension } : context;

  return { moduleKey, contextOverride };
}

/**
 * Create (or replace) the global simulator singleton.
 * This is the preferred way to initialize forge-sim.
 *
 * @param config - Optional simulation configuration
 * @returns The new ForgeSimulator instance (also accessible via getSimulator())
 */
export function createSimulator(config?: SimulationConfig): ForgeSimulator {
  return new ForgeSimulator(config);
}

// Re-export everything for convenience
export { UnifiedKVS, WhereConditions, KVSQueryBuilder } from './kvs.js';
/** @deprecated Use UnifiedKVS instead */
export { UnifiedKVS as SimulatedKVS } from './kvs.js';
export { SimulatedQueue } from './queue.js';
export { SimulatedResolver } from './resolver.js';
export { SimulatedProductApi } from './product-api.js';
export { parseManifest, parseManifestContent } from './manifest.js';
export { setSimulator };
export { getSimulator } from './shims/globals.js';
export type { ParsedManifest } from './manifest.js';
export type { ConsoleLine } from './console-capture.js';
export { SimulatedForgeSQL, SqlRestoreError } from './forge-sql.js';
export type { ForgeSQLOptions, SqlRestoreSummary } from './forge-sql.js';
/** @deprecated Use UnifiedKVS instead */
export { UnifiedKVS as SimulatedEntityStore } from './kvs.js';
export type { EntitySchema, IndexDefinition, StoredEntry } from './kvs.js';
export { FunctionRegistry } from './function-registry.js';
export type { ForgeFunctionType, RegisteredFunction } from './function-registry.js';
export { FITProvider } from './fit-provider.js';
export { RemoteProxy } from './remote-proxy.js';
export type { ResolverContext, ResolverRequest, InvokeOptions } from './types.js';
