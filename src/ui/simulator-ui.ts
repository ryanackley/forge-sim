/**
 * SimulatorUI — first-class UI API on ForgeSimulator.
 *
 * Owns the bridge lifecycle and exposes ForgeDoc operations directly
 * on the simulator instance. No more importing bridge functions separately.
 *
 * Usage:
 *   const sim = createSimulator();
 *   await sim.deploy('./my-app');
 *   await sim.ui.render('issue-panel', { issueKey: 'PROJ-1' });
 *   const doc = sim.ui.getForgeDoc('issue-panel');
 *   const btn = sim.ui.findByTypeAndText(doc, 'Button', 'Edit');
 *   sim.ui.interact(btn, 'onClick');
 */

import type { ForgeDoc, BridgeCall } from './bridge.js';
import {
  installBridge,
  connectSimulator,
  getLatestForgeDoc,
  waitForRender,
  getBridgeCalls,
  resetBridge,
  onRender,
  onMacroConfigRender,
  resetAll,
  setForgeContext,
  getForgeContext,
  consumeRenderError,
  consumeMissingResolverError,
  setStubCurrentScript,
  dropModuleEventListeners,
  deliverHostEvent,
} from './bridge.js';
import { buildForgeContext, type ForgeContext, type RenderContextOptions } from '../context.js';
// What a frame's submit persists comes from the module-type registry
// (docs/reference/module-types.md § Host state).
import {
  contextModuleKey, HostStateStore, recordSubmit,
  GADGET_REFRESH_EVENT, gadgetId, planGadgetRefresh, type GadgetRefreshPlan,
} from '../module-types/index.js';
import {
  findByType,
  findFirstByType,
  findByProps,
  findByTypeAndText,
  getTextContent,
  simulateEvent,
  listComponentTypes,
  prettyPrint,
} from './doc-utils.js';
import {
  extractInlineConfigFields,
  validateInlineConfigTree,
  defaultsFromFields,
  type InlineConfigField,
  type InlineConfigHandle,
  type InlineConfigValidation,
} from './inline-config.js';
import type { ForgeSimulator } from '../simulator.js';
// setSimulator is auto-called in the ForgeSimulator constructor.
// We keep this import for the defensive re-wire in ensureBridge().
import { setSimulator } from '../shims/globals.js';
import { onViewEvent, resetViewEvents, type ViewEventType } from './view-events.js';
import { pathToFileURL } from 'node:url';
import { join as joinPath, dirname as dirnamePath, relative as relativePath } from 'node:path';
import { rm } from 'node:fs/promises';
import { bundleEntries, importEntry } from '../bundler.js';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Heuristic: is this arg likely a user-supplied data object rather than a
 * synthetic event? Used by `interact` to catch the P10 antipattern of calling
 * `interact(form, 'onSubmit', { name: 'Pat' })` (passing data where the real
 * Forge platform passes a SyntheticEvent).
 *
 * An event-like object has `preventDefault` (a function) — every SyntheticEvent
 * does. A plain data object doesn't. We deliberately don't check for `target`
 * because some test patterns synthesize partial events with target only.
 */
function isProbablyDataObject(arg: unknown): boolean {
  if (typeof arg !== 'object' || arg === null) return false;
  // Real synthetic events / our minimal stubs always have preventDefault.
  if (typeof (arg as { preventDefault?: unknown }).preventDefault === 'function') {
    return false;
  }
  // Has `target` (event-shaped) — treat as event, not data.
  if ('target' in arg) return false;
  // Otherwise, it's a plain object — almost certainly data.
  return true;
}

/** Shape of an option an @forge/react Select accepts / fires onChange with. */
type AKOption = { label: string; value: unknown };

/**
 * Collect the options available on a Select node. Real Forge `<Select>` accepts
 * either an `options={[{label, value}]}` prop or `<Option label value/>` children.
 * Either form should be reachable from `fillField`'s value lookup.
 */
function collectSelectOptions(selectNode: ForgeDoc): AKOption[] {
  const out: AKOption[] = [];
  const optionsProp = selectNode.props.options;
  if (Array.isArray(optionsProp)) {
    for (const opt of optionsProp) {
      if (opt && typeof opt === 'object' && 'value' in opt) {
        out.push({
          label: typeof (opt as { label?: unknown }).label === 'string'
            ? String((opt as { label: string }).label)
            : String((opt as { value: unknown }).value),
          value: (opt as { value: unknown }).value,
        });
      }
    }
  }
  for (const child of selectNode.children ?? []) {
    if (child.type === 'Option' && child.props && 'value' in child.props) {
      out.push({
        label: typeof child.props.label === 'string'
          ? String(child.props.label)
          : String(child.props.value),
        value: child.props.value,
      });
    }
  }
  return out;
}

/**
 * Resolve the caller's `fillField` value into the exact shape Select's
 * onChange receives in real Forge: `AKOption` (single) or `AKOption[]` (multi).
 *
 * Caller can pass:
 *   - a raw value (string, number, ...) — looked up in `options`
 *   - a partial option `{value}` — label filled in from `options`
 *   - a full option `{value, label}` — passed through (label kept as given)
 *   - `null` (single) or `[]` (multi) — clears the selection
 *
 * For isMulti: caller passes an array of any of the above shapes; we resolve
 * each. For single: caller passes one value.
 *
 * Throws with a clear "value not in options" error listing available values.
 */
function resolveSelectValue(
  value: unknown,
  options: AKOption[],
  fieldName: string,
  isMulti: boolean
): AKOption | AKOption[] | null {
  if (isMulti) {
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value)) {
      throw new Error(
        `Select[name="${fieldName}"] is isMulti — fillField expects an array, got ${typeof value}.`
      );
    }
    return value.map((v) => resolveSingleSelectValue(v, options, fieldName));
  }
  if (value === null || value === undefined) return null;
  return resolveSingleSelectValue(value, options, fieldName);
}

function resolveSingleSelectValue(
  value: unknown,
  options: AKOption[],
  fieldName: string
): AKOption {
  // If caller passed a fully-formed option object, use it verbatim — they
  // know what they want. Lets devs test with custom labels or values that
  // aren't in `options` (e.g. async-loaded options).
  if (value && typeof value === 'object' && 'value' in value && 'label' in value) {
    return {
      label: String((value as { label: unknown }).label),
      value: (value as { value: unknown }).value,
    };
  }
  // Partial option {value} — fill in label from the lookup.
  if (value && typeof value === 'object' && 'value' in value) {
    const raw = (value as { value: unknown }).value;
    const match = options.find((o) => o.value === raw);
    if (match) return match;
    throw selectOptionNotFound(raw, options, fieldName);
  }
  // Raw value — look up the matching option.
  const match = options.find((o) => o.value === value);
  if (match) return match;
  throw selectOptionNotFound(value, options, fieldName);
}

function selectOptionNotFound(value: unknown, options: AKOption[], fieldName: string): Error {
  const available = options.length === 0
    ? '(no options declared on this Select)'
    : options.map((o) => `${JSON.stringify(o.value)} (${o.label})`).join(', ');
  return new Error(
    `Select[name="${fieldName}"] has no option with value=${JSON.stringify(value)}. ` +
    `Available: ${available}. ` +
    `Pass a fully-formed { value, label } if you need an option not in the declared list.`
  );
}

export class SimulatorUI {
  private bridgeInstalled = false;

  /** Per-module ForgeDoc storage: moduleKey → ForgeDoc */
  private moduleDocs = new Map<string, ForgeDoc>();

  /**
   * Per-module MacroConfig ForgeDoc storage (from ForgeReconciler.addConfig).
   * Only populated for inline-config macros — the second tree emitted alongside
   * the main view tree.
   */
  private macroConfigDocs = new Map<string, ForgeDoc>();

  /** Which module is currently rendering (set before invoke, cleared after) */
  private activeModuleKey: string | null = null;
  /**
   * Async scope of the module currently being rendered. `render()` runs its
   * whole body inside this scope, and React's scheduler in Node is built on
   * `setImmediate` (which propagates AsyncLocalStorage), so the module's
   * mount effects, and every continuation they spawn (`await invoke(...)`
   * then `realtime.subscribe(...)`), stay attributed to THIS module even
   * after another module has rendered and moved `activeModuleKey` on.
   * `activeModuleKey` remains the fallback for callers outside any scope.
   * See the attribution race in realtime-render-path.adversarial.test.ts.
   *
   * We deliberately do NOT settle the passive-effect flush before render()
   * returns: the documented contract is that render() yields the INITIAL
   * reconcile (loading state) and effects land afterwards (see
   * wait-for-content.test.ts and the MCP ui_render docs). The scope still
   * holds because the mount effects are flushed from the same scheduler
   * task that committed this module, and that task must finish before
   * render()'s own continuation can run.
   */
  private renderScope = new AsyncLocalStorage<string>();

  /** Last render config per module (for refresh) */
  private moduleRenderConfig = new Map<string, RenderContextOptions>();

  /** Built Forge context per module (what useProductContext returns) */
  private moduleContexts = new Map<string, ForgeContext>();

  /**
   * What frames submitted and the host holds: a custom field's value per
   * issue, a macro's saved config. One store for every module type, keyed by
   * manifest module key and scope; the context builder reads it back into
   * the frame's host-state key (docs/reference/module-types.md § Host state).
   */
  private hostState = new HostStateStore();

  /** Resolved resource file per module, so a refresh does not resolve again. Dropped by forgetResolvedResources(). */
  private resolvedResources = new Map<string, string>();
  /** Modules whose resolved resource is a manual-packaged (prebuilt) bundle. */
  private prebuiltResources = new Set<string>();
  /**
   * Prebuilt modules: ALL module scripts from the entry HTML in document
   * order (multi-entry builds list shared bundles before the entry — a
   * browser executes every one, so headless must import every one).
   */
  private prebuiltScriptPaths = new Map<string, string[]>();
  private prebuiltResourceDirs = new Map<string, string>();

  /** Render listeners scoped per module */
  private moduleListeners = new Map<string, Array<(doc: ForgeDoc) => void>>();

  /** View event listeners: submit/close/refresh */
  private viewEventListeners = new Map<ViewEventType, Array<(moduleKey: string, payload: any) => void>>();

  /** Unbind function for the global view event listener */
  private viewEventUnbind: (() => void) | null = null;

  /** Unbind function for the MacroConfig render listener */
  private macroConfigRenderUnbind: (() => void) | null = null;

  constructor(private sim: ForgeSimulator) {}

  // ── Bridge Lifecycle ──────────────────────────────────────────────────

  /**
   * Install the bridge and connect this simulator.
   * Called automatically by deploy() — you don't need to call this manually
   * unless you're setting up the bridge before deploying.
   */
  ensureBridge(): void {
    // Make sure shims can access the simulator (for @forge/kvs, @forge/api, etc.)
    setSimulator(this.sim as any);

    if (!this.bridgeInstalled) {
      installBridge();
      // Listen to every render and tag it with the active module key
      onRender((doc) => {
        // Scoped lookup: a late re-render (setState after an awaited
        // invoke) must file under the module that owns the effect, not
        // whichever module rendered most recently.
        const activeKey = this.getActiveModule();
        if (activeKey) {
          this.moduleDocs.set(activeKey, doc);
          // Fire module-scoped listeners
          const listeners = this.moduleListeners.get(activeKey);
          if (listeners) {
            for (const fn of listeners) {
              try { fn(doc); } catch {}
            }
          }
        }
      });
      // Listen for MacroConfig renders (ForgeReconciler.addConfig).
      // Tag to the same active module key — inline config lives on the
      // flat macro module, not a sub-module.
      this.macroConfigRenderUnbind = onMacroConfigRender((doc) => {
        const activeKey = this.getActiveModule();
        if (activeKey) {
          this.macroConfigDocs.set(activeKey, doc);
        }
      });
      // Listen for view.submit()/close()/refresh() from app code
      this.viewEventUnbind = onViewEvent((event, payload) => {
        const moduleKey = this.getActiveModule() ?? '(unknown)';
        if (event === 'submit') this.recordHostStateSubmit(moduleKey, payload);
        const listeners = this.viewEventListeners.get(event);
        if (listeners) {
          for (const fn of listeners) {
            try { fn(moduleKey, payload); } catch {}
          }
        }
      });

      this.bridgeInstalled = true;
    }
    connectSimulator(this.sim);
  }

  /**
   * Set the active module key (called before invoke so the reconcile
   * output gets tagged to the right module). Internal use.
   * @internal
   */
  setActiveModule(moduleKey: string | null): void {
    this.activeModuleKey = moduleKey;
  }

  /**
   * The most recently rendered UI module's key, or null if nothing has
   * been rendered. Used to attribute frontend-originated work (bridge
   * invokes, realtime channel scoping) to a module when no explicit
   * module key is available.
   */
  getActiveModule(): string | null {
    return this.renderScope.getStore() ?? this.activeModuleKey;
  }

  /**
   * Run `fn` with `moduleKey` as the active module for the duration of its
   * async continuation. Used by the bridge realtime shim: a subscriber
   * callback fires from a resolver publish, outside any render scope, and
   * the setState re-render it triggers must still be filed under the module
   * that subscribed, not whichever module rendered last. Propagates through
   * React's setImmediate scheduler the same way render() does.
   * @internal
   */
  runInModuleScope<T>(moduleKey: string | null, fn: () => T): T {
    if (moduleKey === null) return fn();
    return this.renderScope.run(moduleKey, fn);
  }

  // ── ForgeDoc Access ───────────────────────────────────────────────────

  /**
   * Get the ForgeDoc for a specific module, or the most recently rendered doc.
   *
   * @param moduleKey — UI module key from manifest (e.g. 'issue-panel').
   *   If omitted, returns the most recently rendered ForgeDoc (any module).
   */
  getForgeDoc(moduleKey?: string): ForgeDoc | null {
    if (moduleKey) {
      return this.moduleDocs.get(moduleKey) ?? null;
    }
    // No key specified — return the global latest (backward compat)
    return getLatestForgeDoc();
  }

  /** Get all rendered module keys. */
  getRenderedModules(): string[] {
    return [...this.moduleDocs.keys()];
  }

  /**
   * Get the Forge context for a module (what useProductContext() returns).
   * Returns null if the module hasn't been rendered.
   */
  getContext(moduleKey?: string): ForgeContext | null {
    if (moduleKey) {
      return this.moduleContexts.get(moduleKey) ?? null;
    }
    // Return current bridge context
    return getForgeContext();
  }

  /**
   * The value a custom field holds for an issue, as the host holds it after
   * an edit entry point's `view.submit(value)`. The next render of either
   * entry point for that issue reports it as `extension.fieldValue` (an
   * explicit `context: { fieldValue }` still wins). `fieldKey` is the
   * manifest module key; a `--view` / `--edit` key is accepted too. Without
   * an `issueKey` the value belongs to renders that name no issue.
   */
  setFieldValue(fieldKey: string, value: unknown, issueKey?: string): void {
    this.hostState.set(this.manifestKeyOf(fieldKey), issueKey ?? '', value);
  }

  /** The value setFieldValue() or a `view.submit()` stored for the field and issue, if any. */
  getFieldValue(fieldKey: string, issueKey?: string): unknown {
    return this.hostState.get(this.manifestKeyOf(fieldKey), issueKey ?? '');
  }

  /**
   * The host-state value stored for a module and scope: a field's value for
   * an issue, a macro's config (scope ''). What the registry's `describe`
   * reads back into the frame's context. `moduleKey` is the manifest module
   * key; a frame's addressing key is accepted too.
   */
  getHostState(moduleKey: string, scope = ''): unknown {
    return this.hostState.get(this.manifestKeyOf(moduleKey), scope);
  }

  /** Store a host-state value for a module and scope; see getHostState(). */
  setHostState(moduleKey: string, scope: string, value: unknown): void {
    this.hostState.set(this.manifestKeyOf(moduleKey), scope, value);
  }

  /** The manifest module key behind an addressing key (`--view`, `--edit`, `--config`). */
  private manifestKeyOf(key: string): string {
    return contextModuleKey(this.sim.getManifest(), key);
  }

  /**
   * A frame's `view.submit()` is the host storing a value when the module
   * type says that entry point writes host state (a custom field's edit
   * frame, a macro's config frame); the registry decides and shapes it.
   * Other submits (view frames, modals) are events only.
   */
  private recordHostStateSubmit(moduleKey: string, payload: unknown): void {
    const extension = this.moduleContexts.get(moduleKey)?.extension as Record<string, unknown> | undefined;
    this.recordFrameSubmit(moduleKey, payload, extension);
  }

  /**
   * Apply a frame's `view.submit()` to the host-state store, given the
   * extension the frame rendered with (its scope is read off it). Returns
   * what was stored, or undefined when the frame's submit is an event only.
   * The dev server calls this for a browser frame's submit.
   * @internal
   */
  recordFrameSubmit(
    moduleKey: string,
    payload: unknown,
    extension: Record<string, unknown> | undefined,
  ): { manifestKey: string; key: string; scope: string; value: unknown } | undefined {
    const mod = this.sim.getManifest()?.uiModules.find((m) => m.key === moduleKey);
    if (!mod) return undefined;
    const stored = recordSubmit(this.hostState, mod, payload, extension);
    if (stored?.warning) console.warn(`[forge-sim] "${moduleKey}" view.submit(): ${stored.warning}`);
    return stored;
  }

  // ── Dashboard gadget refresh ──────────────────────────────────────────

  /**
   * What a dashboard refresh does to the deployed gadgets: which view frames
   * Jira reloads and which frames get `JIRA_DASHBOARD_GADGET_REFRESH`.
   * `gadgetIdOf` supplies the id a gadget's frame rendered with.
   * @internal
   */
  planGadgetRefresh(moduleKey: string | undefined, gadgetIdOf: (manifestKey: string) => string | undefined): GadgetRefreshPlan {
    const manifest = this.sim.getManifest();
    if (moduleKey === undefined) return planGadgetRefresh(manifest);
    const manifestKey = this.manifestKeyOf(moduleKey);
    return planGadgetRefresh(manifest, { manifestKey, gadgetId: gadgetIdOf(manifestKey) ?? gadgetId(manifestKey) });
  }

  /**
   * Press a refresh button on the simulated dashboard. With a gadget's key
   * (the manifest key, or one of its frames') it is that gadget's own
   * button; without one it is the dashboard's.
   *
   * A gadget on Jira's default behaviour is reloaded: its rendered view
   * frame is rendered again with the options it was rendered with. A gadget
   * with `refreshable: false` in the manifest is left mounted and the event
   * goes out instead: `JIRA_DASHBOARD_GADGET_REFRESH` reaches every rendered
   * gadget frame that was not reloaded, with `{ origin: 'gadget', gadgetId }`
   * for a gadget's button and `{ origin: 'dashboard' }` for the dashboard's.
   * A gadget's own button on default behaviour sends no event.
   *
   * Resolves once every frame it touched has gone quiet, so the docs read
   * after it are the refreshed ones.
   *
   *   await sim.ui.refreshGadget('stats');   // the gadget's refresh button
   *   await sim.ui.refreshGadget();          // the dashboard's
   */
  async refreshGadget(moduleKey?: string): Promise<void> {
    const renderedGadgetId = (manifestKey: string): string | undefined => {
      for (const [key, ctx] of this.moduleContexts) {
        if (this.manifestKeyOf(key) !== manifestKey) continue;
        const id = (ctx.extension as { gadget?: { id?: unknown } } | undefined)?.gadget?.id;
        if (typeof id === 'string' || typeof id === 'number') return String(id);
      }
      return undefined;
    };
    const plan = this.planGadgetRefresh(moduleKey, renderedGadgetId);
    // One frame at a time, each left to go quiet before the next. Frames
    // share React's scheduler here, and a re-render that lands in a tick
    // another frame scheduled is filed under that frame's key.
    const quiet = () => this.settle(undefined, { warnOnTimeout: false });
    for (const key of plan.reload) {
      if (!this.moduleDocs.has(key)) continue;
      await this.refresh(key);
      await quiet();
    }
    if (plan.event) {
      for (const key of plan.audience) {
        if (!this.moduleDocs.has(key)) continue;
        const called = await deliverHostEvent(GADGET_REFRESH_EVENT, plan.event, (subscriber) => subscriber === key);
        if (called > 0) await quiet();
      }
    }
  }

  /** Wait for the next render (reconcile) from any module. Returns the new ForgeDoc. */
  waitForRender(): Promise<ForgeDoc> {
    return waitForRender();
  }

  /**
   * Register a persistent listener that fires on every render (any module).
   * Returns an unbind function.
   */
  onRender(listener: (doc: ForgeDoc) => void): () => void {
    return onRender(listener);
  }

  /**
   * Register a listener scoped to a specific module.
   * Returns an unbind function.
   */
  onModuleRender(moduleKey: string, listener: (doc: ForgeDoc) => void): () => void {
    if (!this.moduleListeners.has(moduleKey)) {
      this.moduleListeners.set(moduleKey, []);
    }
    this.moduleListeners.get(moduleKey)!.push(listener);
    return () => {
      const arr = this.moduleListeners.get(moduleKey);
      if (arr) {
        const idx = arr.indexOf(listener);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  /**
   * Wait until a module's ForgeDoc contains the expected text.
   * Useful for async frontends that show "Loading..." then fetch data.
   *
   *   await sim.ui.render('issue-panel', { issueKey: 'PROJ-1' });
   *   const doc = await sim.ui.waitForContent('issue-panel', 'PROJ-1');
   *
   * If the module has never been rendered, this method auto-renders it once
   * with default options before waiting. This is a convenience for the common
   * "set state, then assert" pattern:
   *
   *   sim.ui.setMacroConfig('pet-card', { name: 'Rex' });
   *   const doc = await sim.ui.waitForContent('pet-card', 'Rex');  // ← no manual render needed
   *
   * Once a module has been rendered (by you or by auto-render), waitForContent
   * becomes pure observation — it will NOT re-render, so it's safe to use for
   * waiting on async state changes (useEffect, in-flight invokes, etc.).
   *
   * **Settles before resolving.** After the text appears, waitForContent
   * waits for render quiescence (no re-renders, no invokes in flight — see
   * `settle()`) and returns the latest doc. This makes it safe to interact
   * immediately: effects scheduled by the matched render (e.g.
   * `useEffect(() => setValue(...), [dep])`) have flushed, so a subsequent
   * `fillField`/`interact` can't be clobbered by a late effect — matching
   * what's physically possible in a real browser.
   *
   * If you need non-default render options (e.g. context overrides), call
   * sim.ui.render() explicitly first.
   *
   * **Text matching scope (convenience method, not exhaustive).** Uses
   * `getTextContent`, which walks `<String>` child nodes plus a curated list
   * of visible-text props (Tag.text, FormHeader.title, EmptyState.header,
   * etc. — see `VISIBLE_TEXT_PROPS` in doc-utils.ts). For composite/nested
   * data (Select option labels, Comment.author objects, DynamicTable cells)
   * drop down to `sim.ui.findByType(doc, ...)` and assert on the props
   * directly:
   *
   *   const select = sim.ui.findFirstByType(doc, 'Select')!;
   *   expect(select.props.options.map(o => o.label)).toContain('Bug');
   */
  async waitForContent(
    moduleKey: string,
    text: string,
    timeout: number | { timeoutMs?: number; timeout?: number } = 5000,
  ): Promise<ForgeDoc> {
    // Both shapes are accepted on purpose: `settle()` and `sim.idle()` take
    // `{ timeoutMs }`, so callers (agents especially — two independent
    // adversarial runs did it) reach for that shape here too. This is a
    // sim-only test helper, not a Forge parity surface, so converge on what
    // callers write instead of gatekeeping one calling convention.
    //
    // Validation still matters for everything else, because unvalidated
    // garbage fails SILENTLY in both directions: a stray object made
    // `Date.now() + obj` NaN (every deadline check false → gave up in ~0ms
    // reporting "after [object Object]ms"), and a numeric STRING
    // concatenated into a ~1.7e15 deadline (hung until the test runner's own
    // timeout, losing this method's diagnostic entirely).
    const timeoutMs = normalizeWaitTimeout(timeout, moduleKey);
    // Auto-render if this module has never been rendered. Idempotent: once
    // a doc exists in moduleDocs, repeat calls skip this branch entirely.
    if (!this.moduleDocs.has(moduleKey)) {
      await this.render(moduleKey);
    }

    const deadline = Date.now() + timeoutMs;

    while (true) {
      // Find a doc containing the text: the current module doc if it already
      // matches, otherwise wait for the next matching render (or time out).
      let candidate = this.getForgeDoc(moduleKey);
      if (!candidate || !getTextContent(candidate).includes(text)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw this.buildWaitForContentTimeout(moduleKey, text, timeoutMs);
        }
        candidate = await this.waitForMatchingRender(moduleKey, text, remaining);
        if (!candidate) {
          throw this.buildWaitForContentTimeout(moduleKey, text, timeoutMs);
        }
      }

      // The text is on screen — but effects scheduled by that same render
      // commit (useEffect → setState/invoke chains) haven't necessarily
      // flushed yet. In a real browser those flush long before a human could
      // read the text and act on it; resolving here would let a headless
      // driver interact "faster than physics" and get its state update
      // clobbered by a still-pending effect (B3, sprint-pulse eval). Settle
      // to render-quiescence first, then re-verify the text on the latest doc.
      const settleBudget = Math.min(Math.max(deadline - Date.now(), 0), 1000);
      const settled = await this.settle(moduleKey, {
        timeoutMs: settleBudget,
        warnOnTimeout: false,
      });

      if (settled && getTextContent(settled).includes(text)) {
        return settled;
      }
      if (!settled) {
        // Module-key tagging missed (candidate came from the global render
        // listener) — nothing newer to offer, return the matched doc as-is.
        return candidate;
      }
      // The settling renders removed the text (a pending effect replaced the
      // matched state). Loop and wait for a match that survives quiescence.
    }
  }

  /**
   * Wait until the UI stops re-rendering — no render commits for `quietMs`
   * AND no resolver invocations in flight. Returns the latest ForgeDoc for
   * the module (or the global latest when `moduleKey` is omitted).
   *
   * Use this before interacting when you rendered manually and didn't go
   * through `waitForContent` (which settles for you):
   *
   *   await sim.ui.render('my-panel', { issueKey: 'PROJ-1' });
   *   const doc = await sim.ui.settle('my-panel');
   *   sim.ui.fillField('my-panel', 'threshold', '55');
   *
   * Why this exists: React effects scheduled by a render commit flush a tick
   * later. Firing onChange between the commit and the effect flush simulates
   * an interaction no human could perform in a real browser — and a pending
   * `useEffect(() => setValue(...), [dep])` will clobber the state you just
   * set, silently. Settling makes the impossible ordering impossible here too.
   *
   * If the UI never goes quiet (e.g. the app re-renders on an interval
   * shorter than `quietMs`, or an invoke is hung), resolves anyway at
   * `timeoutMs` with the current doc and logs a warning.
   */
  async settle(
    moduleKey?: string,
    options?: { quietMs?: number; timeoutMs?: number; warnOnTimeout?: boolean }
  ): Promise<ForgeDoc | null> {
    const quietMs = options?.quietMs ?? 50;
    const timeoutMs = options?.timeoutMs ?? 5000;
    const warnOnTimeout = options?.warnOnTimeout ?? true;
    const deadline = Date.now() + timeoutMs;

    let lastActivity = Date.now();
    const bump = () => { lastActivity = Date.now(); };
    const unbind = moduleKey
      ? this.onModuleRender(moduleKey, bump)
      : onRender(bump);

    try {
      while (true) {
        const now = Date.now();
        const quietFor = now - lastActivity;
        if (quietFor >= quietMs && this.sim.pendingInvokes === 0) {
          break;
        }
        if (now >= deadline) {
          if (warnOnTimeout) {
            console.warn(
              `[forge-sim] sim.ui.settle(${moduleKey ? `"${moduleKey}"` : ''}) ` +
              `did not reach quiescence within ${timeoutMs}ms ` +
              `(pending invokes: ${this.sim.pendingInvokes}) — returning the current doc. ` +
              `The app may re-render continuously or a resolver may be hung.`
            );
          }
          break;
        }
        const wait = Math.min(
          Math.max(quietMs - quietFor, 5),
          Math.max(deadline - now, 1),
        );
        await new Promise((r) => setTimeout(r, wait));
      }
    } finally {
      unbind();
    }

    return this.getForgeDoc(moduleKey);
  }

  /**
   * Wait for the next render of `moduleKey` whose text contains `text`.
   * Also listens globally in case module-key tagging missed the render.
   * Resolves null on timeout. @internal
   */
  private waitForMatchingRender(
    moduleKey: string,
    text: string,
    timeoutMs: number,
  ): Promise<ForgeDoc | null> {
    return new Promise<ForgeDoc | null>((resolve) => {
      let unbind = () => {};
      let unbindGlobal = () => {};
      const timer = setTimeout(() => {
        unbind();
        unbindGlobal();
        resolve(null);
      }, timeoutMs);
      const finish = (doc: ForgeDoc) => {
        clearTimeout(timer);
        unbind();
        unbindGlobal();
        resolve(doc);
      };
      unbind = this.onModuleRender(moduleKey, (doc) => {
        if (getTextContent(doc).includes(text)) finish(doc);
      });
      unbindGlobal = onRender((doc) => {
        if (getTextContent(doc).includes(text)) finish(doc);
      });
    });
  }

  /** Build the waitForContent timeout error with contextual hints. @internal */
  private buildWaitForContentTimeout(moduleKey: string, text: string, timeoutMs: number): Error {
    const doc = this.getForgeDoc(moduleKey);
    const currentText = doc ? getTextContent(doc) : '(no doc)';

    // Build a helpful hint when we can detect a likely cause.
    const hints: string[] = [];

    // Hint 0 (highest priority): the UI invoked a key its module's resolver
    // does not define (or the module has no resolver), so its promise never
    // settled and the module is stuck on its loading state. Without this the
    // user just sees "timed out waiting for X / current content: Loading..."
    // and has to guess.
    const missingResolver = consumeMissingResolverError();
    if (missingResolver) {
      hints.push(
        `${missingResolver.message}\n      ` +
        `The UI called invoke() for a key the simulator could not route to this module's ` +
        `resolver, so it never resolved and the module stayed on its loading state. In Forge ` +
        `a module reaches only the function its manifest \`resolver.function\` names. Check ` +
        `the key spelling and which function the module names; if your backend bundles ` +
        `@forge/resolver, check that the manifest function actually exports getDefinitions().`
      );
    }

    // Hint 1: macro module with no saved config — likely missed setMacroConfig.
    // The app runs the real @forge/react, which exposes no hook for "this
    // bundle called useConfig()", so the hint cannot be gated on that any
    // more (N10 used to wrap the shim's useConfig). It is hedged instead.
    try {
      const manifest = this.sim.getManifest();
      const uiModule = manifest?.uiModules.find(m => m.key === moduleKey);
      if (uiModule?.type === 'macro') {
        const baseKey = uiModule.manifestKey ?? uiModule.key;
        const savedConfig = this.getMacroConfig(baseKey);
        if (!savedConfig || Object.keys(savedConfig).length === 0) {
          hints.push(
            `Module "${moduleKey}" is a macro and no config has been seeded. ` +
            `Did you forget sim.ui.setMacroConfig("${baseKey}", {...}) before render()? ` +
            `(Only relevant if the macro calls useConfig(), which returns {} until then.)`
          );
        }
      }
    } catch {
      // Best-effort hint — never let hint logic itself fail the test.
    }

    // Hint 2: doc exists but text is missing — guide toward debug output
    // and the escape-hatch path for composite/nested-data text that the
    // VISIBLE_TEXT_PROPS allowlist doesn't cover (Select.options[].label,
    // Comment.author.text-as-object, DynamicTable cells, etc.)
    // Always offered when a doc exists — the specific hints above are
    // guesses, this one is the thing that actually settles it.
    if (doc) {
      hints.push(
        `The module rendered, but its text content does not include "${text}". ` +
        `Inspect the tree with sim.ui.getForgeDoc("${moduleKey}") to see what's ` +
        `there. waitForContent is a convenience method — it walks <String> nodes ` +
        `and a curated set of visible-text props (Tag.text, FormHeader.title, etc.). ` +
        `For composite props (Select.options[].label, Comment.author.text), use ` +
        `sim.ui.findByType(doc, "Select") and assert on .props.options directly.`
      );
    }

    const hintBlock = hints.length ? `\n\nHint: ${hints.join('\n      ')}` : '';
    return new Error(
      `Timed out waiting for "${text}" in module "${moduleKey}" after ${timeoutMs}ms.\n` +
      `Current content: "${currentText}"${hintBlock}`
    );
  }

  /** Get all bridge calls made so far (for debugging/assertions). */
  getBridgeCalls(): BridgeCall[] {
    return getBridgeCalls();
  }

  // ── View Event Listeners ──────────────────────────────────────────────

  /**
   * Listen for view.submit() calls from app code.
   * Callback receives the module key and the payload passed to submit().
   *
   *   sim.ui.onSubmit((moduleKey, payload) => {
   *     expect(moduleKey).toBe('my-field--edit');
   *     expect(payload).toEqual({ value: 42 });
   *   });
   */
  onSubmit(listener: (moduleKey: string, payload: any) => void): () => void {
    return this.addViewEventListener('submit', listener);
  }

  /**
   * Listen for view.close() calls from app code.
   */
  onClose(listener: (moduleKey: string, payload: any) => void): () => void {
    return this.addViewEventListener('close', listener);
  }

  /**
   * Listen for view.refresh() calls from app code.
   */
  onRefresh(listener: (moduleKey: string, payload: any) => void): () => void {
    return this.addViewEventListener('refresh', listener);
  }

  private addViewEventListener(
    event: ViewEventType,
    listener: (moduleKey: string, payload: any) => void,
  ): () => void {
    if (!this.viewEventListeners.has(event)) {
      this.viewEventListeners.set(event, []);
    }
    this.viewEventListeners.get(event)!.push(listener);
    return () => {
      const arr = this.viewEventListeners.get(event);
      if (arr) {
        const idx = arr.indexOf(listener);
        if (idx >= 0) arr.splice(idx, 1);
      }
    };
  }

  // ── Module Rendering ───────────────────────────────────────────────────

  /**
   * Render a UI module by its manifest key.
   *
   * Loads the module's frontend resource (the file that calls
   * ForgeReconciler.render()), which triggers React reconciliation
   * and produces a ForgeDoc. The frontend's invoke() calls are routed
   * to the module's resolver via the bridge.
   *
   *   // Item key shortcut — hydrates full context via product API
   *   await sim.ui.render('my-panel', { issueKey: 'PROJ-42' });
   *
   *   // Confluence content
   *   await sim.ui.render('my-macro', { contentId: '12345' });
   *
   *   // Raw context-field overrides (accountId, locale, …) — merged, with
   *   // canonical fields promoted to the top level. See docs/reference/module-contexts.md.
   *   await sim.ui.render('my-panel', { issueKey: 'PROJ-1', context: { accountId: 'user-9' } });
   *
   *   const doc = sim.ui.getForgeDoc('my-panel');
   */
  async render(moduleKey: string, options?: RenderContextOptions): Promise<ForgeDoc | null> {
    return this.renderScope.run(moduleKey, () => this.renderInScope(moduleKey, options));
  }

  private async renderInScope(moduleKey: string, options?: RenderContextOptions): Promise<ForgeDoc | null> {
    const manifest = this.sim.getManifest();
    if (!manifest) {
      throw new Error('No manifest loaded. Deploy an app first.');
    }

    const appDir = this.sim.getAppDir();
    if (!appDir) {
      throw new Error('No app directory set. Deploy an app first.');
    }

    const uiModule = manifest.uiModules.find(m => m.key === moduleKey);
    if (!uiModule) {
      const available = manifest.uiModules.map(m => m.key).join(', ');
      throw new Error(`No UI module with key "${moduleKey}". Available: ${available || 'none'}`);
    }

    if (!uiModule.resourceKey) {
      throw new Error(`UI module "${moduleKey}" has no resource defined in the manifest.`);
    }

    const resource = manifest.resources.get(uiModule.resourceKey);
    if (!resource) {
      throw new Error(
        `UI module "${moduleKey}" references resource "${uiModule.resourceKey}" ` +
        `but it's not defined in manifest resources.`
      );
    }

    // Resolve the resource reference to a concrete entry (cache for refresh).
    // One shared resolver covers plain resources, entry maps, and manual
    // packaging — see resolveUiResourceEntry in deployer.ts. A prebuilt
    // (manual-packaged) UI Kit entry imports through the exact same flow as
    // source below: the bundle's inlined @forge/bridge finds the SAME
    // window.__bridge that installBridge() provides for the shims, so
    // reconcile capture, invoke routing, and function props all behave
    // identically — only the imported file differs.
    let resourcePath = this.resolvedResources.get(moduleKey);
    let prebuilt = this.prebuiltResources.has(moduleKey);
    if (!resourcePath) {
      const { resolveUiResourceEntry } = await import('../deployer.js');
      const resolved = await resolveUiResourceEntry(appDir, resource, uiModule);
      if (!resolved) {
        throw new Error(`Resource file not found: "${resource.path}" (resolved from ${appDir})`);
      }
      resourcePath = resolved.filePath;
      prebuilt = resolved.kind === 'uikit-prebuilt';

      // Check if this is a Custom UI module (directory with index.html)
      // Custom UI modules use @forge/bridge in the browser, not @forge/react.
      // sim.ui.render() only works with UIKit modules.
      if (!prebuilt) {
        const { statSync, existsSync: existsSyncCheck } = await import('node:fs');
        const { join } = await import('node:path');
        try {
          const stat = statSync(resourcePath);
          if (stat.isDirectory()) {
            const hasIndexHtml = existsSyncCheck(join(resourcePath, 'index.html'));
            throw new Error(
              `UI module "${moduleKey}" is a Custom UI module` +
              `${hasIndexHtml ? ' (has index.html)' : ''} — ` +
              `sim.ui.render() only works with UIKit modules that use @forge/react. ` +
              `Custom UI modules run in an iframe with @forge/bridge and need ` +
              `\`forge-sim dev\` for browser-based rendering.`
            );
          }
        } catch (e) {
          if (e instanceof Error && e.message.includes('Custom UI module')) throw e;
          // stat failed — let it continue and fail naturally
        }
      }

      this.resolvedResources.set(moduleKey, resourcePath);
      if (prebuilt) {
        this.prebuiltResources.add(moduleKey);
        this.prebuiltScriptPaths.set(moduleKey, resolved.filePaths ?? [resourcePath]);
        if (resolved.resourceDir) this.prebuiltResourceDirs.set(moduleKey, resolved.resourceDir);
      }
    }

    this.ensureBridge();
    this.setActiveModule(moduleKey);
    // Rendering a frame again is a reload: the subscriptions its previous
    // tree made through events.on() are gone, as a reloaded iframe's are.
    dropModuleEventListeners(moduleKey);
    // Stash options so `refresh()` can replay them — but strip `macroConfig`,
    // which is a one-shot per-render override and would defeat its own
    // semantics if it persisted into refresh.
    const { macroConfig: _oneShotMacroConfig, ...persistedOptions } = options ?? {};
    this.moduleRenderConfig.set(moduleKey, persistedOptions);

    // When the caller passes `macroConfig` as a per-render override, force a
    // fresh render — the bundle's React tree was built against the previous
    // forgeContext.config and won't re-read it without invalidation. Without
    // this, vitest's path-based bundle cache turns the second render into a
    // silent no-op and the new macroConfig appears to "not take" (F3 from
    // skill run #8).
    if (options?.macroConfig !== undefined) {
      this.moduleDocs.delete(moduleKey);
    }

    // Build the full Forge context for this module
    const forgeContext = await buildForgeContext(
      this.sim, moduleKey, uiModule.type, options ?? {},
    );

    // One-shot macro config: `options.macroConfig` replaces the saved config
    // for this render only. The saved config itself (setMacroConfig, an
    // inline save, a config frame's submit) reaches the context through the
    // registry's `describe` inside buildForgeContext, under any explicit
    // `context: { config }`.
    if (uiModule.type === 'macro' && options?.macroConfig !== undefined) {
      forgeContext.extension = { ...forgeContext.extension, config: options.macroConfig };
    }

    this.moduleContexts.set(moduleKey, forgeContext);
    setForgeContext(forgeContext);

    // Apply the render's view as a per-render resolver context overlay
    // — sits between user-set sticky `setContext()` and per-call invoke
    // overrides in the merge order. Resolvers invoked by the rendered UI
    // (during render and from React effects spawned by it) see this view;
    // resolvers invoked outside any render see only the user's sticky.
    //
    // Crucially this does NOT mutate sticky `contextOverrides`, so a user
    // who set `setContext({ accountId: 'alice' })` before calling render
    // still has 'alice' after the render. Parallel to
    // `sim.invoke('fn', payload, { context })`, which is also one-shot
    // non-mutating. Replaced (not merged) by the next render() call,
    // cleared by `sim.reset()`.
    //
    // Extension data is nested under `extension` — the resolver reads
    // `context.extension.project.key` etc., matching real Forge's
    // req.context shape exactly. (0.1.1 eval HIGH-1: an earlier version
    // spread the extension fields at the top level of the context, which
    // both broke the canonical `context.extension.*` pattern AND invented
    // top-level fields like `context.project` that real Forge never
    // delivers — a double parity violation.)
    this.sim.resolver.setRenderContext({
      accountId: forgeContext.accountId,
      cloudId: forgeContext.cloudId,
      siteUrl: forgeContext.siteUrl,
      moduleKey: forgeContext.moduleKey,
      ...(forgeContext.extension ? { extension: forgeContext.extension } : {}),
    });

    try {
      // Set up a render listener BEFORE the import, so we don't miss the
      // reconcile if it fires synchronously during evaluation.
      //
      // The waiter can REJECT (UIK-003 raw HTML hard fail). It isn't always
      // awaited (cached-bundle paths skip the race below), so capture the
      // error instead of letting an unhandled rejection escape — the
      // consumeRenderError() check after the import turns it into a throw.
      let renderError: Error | null = null;
      const renderPromise = waitForRender().catch((e: Error) => {
        renderError = e;
        return null as unknown as ForgeDoc;
      });

      // Import the frontend module — this triggers ForgeReconciler.render()
      // which produces a ForgeDoc via the bridge.
      //
      // SOURCE entries are bundled first (src/bundler.ts, platform browser):
      // @forge/react, @forge/bridge, react and everything else inlined, the
      // way the resource would be built for Forge, into a fresh per-render
      // directory. The fresh file is a URL no module cache has seen — Node's
      // or vite-node's — so a 2nd+ render of the same module is a REAL
      // re-evaluation (top-level ForgeReconciler.render() runs again), which
      // is what retired the N9 capture-and-replay workaround. The file is
      // removed as soon as the import resolves: the module is in memory, and
      // its sourcemap is inline, so nothing reads it again.
      //
      // PREBUILT (manual-packaged) bundles: copy the resource's .js graph
      // into a fresh per-render directory and import THAT. Two problems, one
      // move: (1) a page load is a full re-evaluation in a browser, and a
      // fresh path is the only cache-bust every loader honours — the old
      // `?t=` query was stripped by vite-node for externalized files (an app
      // in os.tmpdir()), so a second render was a silent cache hit that never
      // reconciled and timed out; (2) browsers load entry scripts as
      // <script type="module"> — always ESM — while Node infers .js format
      // from the nearest package.json, so the copy ships its own
      // `{"type":"module"}`, replacing the loader-hook ESM marker. The whole
      // graph comes along because chunks are imported relative to the entry
      // (Vite assets/, Rollup chunks/). The directory is NOT removed after
      // import — lazy chunks (iframe-resizer) may load mid-render —
      // sweepStaleBundles reclaims render-* dirs. Parcel's multi-entry HTML
      // lists shared bundles before the entry bundle — a browser executes
      // every module script in document order, so headless imports every one
      // in order too (adversarial B2).
      // A browser page starts with empty translation caches. The real
      // @forge/bridge the bundle pins is one module instance for the whole
      // process (src/bundler.ts, PINNED_FRONTEND), so its memoized
      // i18n-info/locales would otherwise outlive this render — a redeploy,
      // a new simulator or sim.i18n.setTranslations() would never be seen.
      this.sim.i18n.resetRuntimeCaches();

      if (prebuilt) {
        const scriptPaths = this.prebuiltScriptPaths.get(moduleKey) ?? [resourcePath];
        const srcDir = this.prebuiltResourceDirs.get(moduleKey) ?? dirnamePath(resourcePath);
        const renderDir = joinPath(appDir, '.forge-sim', 'bundles', `render-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        const { readdir, mkdir: mkdirP, readFile: readFileP, writeFile: writeFileP } = await import('node:fs/promises');
        await mkdirP(renderDir, { recursive: true });
        await writeFileP(joinPath(renderDir, 'package.json'), '{ "type": "module" }');
        for (const rel of await readdir(srcDir, { recursive: true })) {
          if (!/\.(js|mjs|cjs)$/.test(rel)) continue;
          const dest = joinPath(renderDir, rel);
          await mkdirP(dirnamePath(dest), { recursive: true });
          // read + write, not cp — see bundleEntries' cache-hit note on
          // vite-node's pathological handling of cp() output.
          await writeFileP(dest, await readFileP(joinPath(srcDir, rel)));
        }
        for (const scriptPath of scriptPaths) {
          const copied = joinPath(renderDir, relativePath(srcDir, scriptPath));
          try {
            // Browser parity for bundler runtimes that derive publicPath from
            // document.currentScript.src at module eval (adversarial A) — the
            // ORIGINAL script URL, so assets resolve against the real
            // resource dir, not the copy. Only touches our headless stub;
            // cleared in finally like a browser clears it when script
            // evaluation ends.
            setStubCurrentScript(pathToFileURL(scriptPath).href);
            await import(pathToFileURL(copied).href);
          } catch (importErr: any) {
            // Prebuilt bundles sometimes touch browser globals at module-eval
            // time (CSS injection helpers, polyfills beyond the stubbed
            // document). The raw ReferenceError points into minified code and
            // says nothing about the cause — translate it.
            const m = importErr instanceof ReferenceError
              ? /^(\w+) is not defined/.exec(importErr.message)
              : null;
            if (m) {
              throw new Error(
                `Prebuilt bundle for module "${moduleKey}" accessed the browser global ` +
                `"${m[1]}" while loading (headless rendering runs in Node, which doesn't have it). ` +
                `Configure your bundler to defer DOM access until render, or test this module via ` +
                `\`forge-sim dev\` in a real browser. Original error: ${importErr.message}`,
                { cause: importErr },
              );
            }
            throw importErr;
          } finally {
            setStubCurrentScript(null);
          }
        }
      } else {
        const outDir = joinPath(appDir, '.forge-sim', 'bundles', `render-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        const bundle = await bundleEntries({ appDir, entryPoints: [resourcePath], platform: 'browser', outDir });
        try {
          setStubCurrentScript(bundle.url);
          await importEntry(bundle, resourcePath);
        } finally {
          setStubCurrentScript(null);
          // Not awaited: the window between "module evaluated" and "first
          // reconcile observed" below is what callers see as the initial
          // render (a loading state before effects land), and an fs round
          // trip here would let effects resolve inside it.
          void rm(outDir, { recursive: true, force: true }).catch(() => {});
        }
      }

      // Wait for the reconcile pulse the import triggers — with a timeout
      // safety net in case React's reconciler bails out on a tree it
      // considers unchanged (e.g. refresh of an identical UI), in which
      // case `reconcile` may never fire and we'd otherwise hang. An
      // already-rendered module gets the same treatment: the fresh bundle
      // above guarantees a fresh mount (effects re-run, data re-fetched),
      // never a silent no-op handing back the previous doc.
      await Promise.race([
        renderPromise,
        new Promise<void>(resolve => setTimeout(resolve, 100)),
      ]);

      // UIK-003 hard fail: if the reconcile was rejected (raw HTML host
      // elements), surface it as a throw from render() — the doc was never
      // published, so returning null here would just be a confusing hang
      // for the caller. Covers both the awaited-waiter path (renderError)
      // and paths where the waiter wasn't racing (consumeRenderError).
      const rawHtmlError = renderError ?? consumeRenderError();
      if (rawHtmlError) {
        throw rawHtmlError;
      }

    } finally {
      // NOTE: We intentionally leave both activeModuleKey AND context set.
      // React effects (useEffect) fire async invoke() calls that trigger
      // re-renders AFTER this function returns. Those calls need:
      //   1. activeModuleKey — to tag the ForgeDoc to the right module
      //   2. context — so the resolver receives the correct context
      // Both are overwritten on the next render() call, or cleared on reset().
    }

    return this.getForgeDoc(moduleKey);
  }

  // ── Inline Macro Config ───────────────────────────────────────────────

  /**
   * Render a macro's inline config tree (`ForgeReconciler.addConfig(<Config />)`)
   * and return a stateful handle that mirrors the platform's Save/Cancel chrome.
   *
   * Inline macro config is platform-managed in real Forge — the user does NOT
   * write a Save button. The platform harvests named form fields when the user
   * clicks its rendered Save, and stores them as a key/value map. This API
   * mirrors that:
   *
   *   const cfg = await sim.ui.renderInlineConfig('cool-macro');
   *   cfg.getFields();              // [{ name: 'age', type: 'TextField', ... }]
   *   await cfg.save({ age: 5 });   // stores values, available to view
   *
   *   await sim.ui.render('cool-macro');
   *   // The macro's view sees `useConfig()` → { age: 5 }
   *
   * The macro's main view tree (`ForgeReconciler.render(<App />)`) is also
   * loaded as a side effect — `sim.ui.getForgeDoc(moduleKey)` returns it.
   *
   * @throws if the module is not a macro, or has no `addConfig()` tree
   */
  async renderInlineConfig(
    moduleKey: string,
    options?: RenderContextOptions,
  ): Promise<InlineConfigHandle> {
    const manifest = this.sim.getManifest();
    if (!manifest) {
      throw new Error('No manifest loaded. Deploy an app first.');
    }
    const uiModule = manifest.uiModules.find(m => m.key === moduleKey);
    if (!uiModule) {
      throw new Error(`No UI module with key "${moduleKey}".`);
    }
    if (uiModule.type !== 'macro') {
      throw new Error(
        `renderInlineConfig() requires a macro module. "${moduleKey}" is "${uiModule.type}".`
      );
    }
    if ((uiModule as any).viewMode !== undefined) {
      // This is a custom-config sub-module ('--view' or '--config'). Inline
      // config is for the flat macro shape (config: true / config: {} without resource).
      throw new Error(
        `"${moduleKey}" is a custom-config sub-module. ` +
        `Inline config requires the flat macro key. ` +
        `For custom-config, render the sub-module directly: ` +
        `sim.ui.render('${moduleKey.replace(/--(?:view|config)$/, '--config')}')`
      );
    }

    // Clear any stale config doc from a prior render — we want this call to
    // wait for a fresh emit, not return a cached one.
    this.macroConfigDocs.delete(moduleKey);

    // Render the macro module — this loads the bundle, which calls both
    // ForgeReconciler.render() AND ForgeReconciler.addConfig() if defined.
    await this.render(moduleKey, options);

    // The MacroConfig render fires asynchronously (addConfig runs after render).
    // Give it a moment to land if it hasn't yet.
    if (!this.macroConfigDocs.has(moduleKey)) {
      const { waitForMacroConfigRender } = await import('./bridge.js');
      // The waiter can reject (UIK-003 raw HTML). If the timeout wins the
      // race first, a later rejection must not escape as an unhandled
      // rejection — capture it and rethrow synchronously when raced.
      let configRenderError: Error | null = null;
      await Promise.race([
        waitForMacroConfigRender().catch((e: Error) => { configRenderError = e; }),
        new Promise<void>(resolve => setTimeout(resolve, 100)),
      ]);
      if (configRenderError) throw configRenderError;
    }

    const doc = this.macroConfigDocs.get(moduleKey);
    if (!doc) {
      const inline = (uiModule as any).inlineMacroConfig === true;
      throw new Error(
        `Macro "${moduleKey}" did not produce a MacroConfig tree. ` +
        (inline
          ? 'Manifest declares inline config (config: true) but the app did not call ForgeReconciler.addConfig(<Config />).'
          : 'Manifest does not declare inline config — set `config: true` and call ForgeReconciler.addConfig(<Config />) in the bundle.')
      );
    }

    return this.makeInlineConfigHandle(moduleKey, doc);
  }

  /**
   * Get the current MacroConfig ForgeDoc for a macro (the inline config tree).
   * Returns null if the macro hasn't been rendered or doesn't use addConfig().
   */
  getMacroConfigDoc(moduleKey: string): ForgeDoc | null {
    return this.macroConfigDocs.get(moduleKey) ?? null;
  }

  /**
   * Get the saved config values for a macro (whatever the most recent
   * cfg.save() / setMacroConfig() persisted). Returns undefined if nothing
   * has been saved yet.
   */
  getMacroConfig(moduleKey: string): Record<string, unknown> | undefined {
    return this.hostState.get(this.manifestKeyOf(moduleKey), '') as Record<string, unknown> | undefined;
  }

  /**
   * Fast-path bypass: directly seed the saved config for a macro without
   * exercising the form. Useful for tests that only care about the view's
   * behavior given a specific config.
   *
   *   sim.ui.setMacroConfig('cool-macro', { age: 5 });
   *   await sim.ui.render('cool-macro');
   *   // view sees useConfig() → { age: 5 }
   */
  setMacroConfig(moduleKey: string, values: Record<string, unknown>): void {
    this.hostState.set(this.manifestKeyOf(moduleKey), '', { ...values });
  }

  /**
   * Validate a MacroConfig ForgeDoc against the allowed component subset.
   * Returns the violations without throwing — callers decide what to do.
   */
  validateInlineConfigTree(doc: ForgeDoc | null): InlineConfigValidation {
    return validateInlineConfigTree(doc);
  }

  private makeInlineConfigHandle(moduleKey: string, doc: ForgeDoc): InlineConfigHandle {
    const ui = this;
    const baseKey = ui.manifestKeyOf(moduleKey);
    return {
      get doc() { return ui.macroConfigDocs.get(moduleKey) ?? doc; },
      moduleKey,
      getFields() {
        return extractInlineConfigFields(ui.macroConfigDocs.get(moduleKey) ?? doc);
      },
      validate() {
        return validateInlineConfigTree(ui.macroConfigDocs.get(moduleKey) ?? doc);
      },
      async save(values?: Record<string, unknown>) {
        const fields = extractInlineConfigFields(ui.macroConfigDocs.get(moduleKey) ?? doc);
        const fieldNames = new Set(fields.map(f => f.name));
        // Start from declared defaults (mimics platform: clicking Save with
        // no edits persists whatever the form currently shows).
        const merged: Record<string, unknown> = defaultsFromFields(fields);
        if (values) {
          for (const [k, v] of Object.entries(values)) {
            if (!fieldNames.has(k)) {
              // Real Forge would drop unknown keys silently. Surface a warn so
              // tests can tell when they're testing something the platform won't
              // actually accept.
              console.warn(
                `[forge-sim] Macro "${moduleKey}": value for "${k}" has no matching ` +
                `<X name="${k}" />. Real Forge ignores unknown keys.`
              );
              continue;
            }
            merged[k] = v;
          }
        }
        ui.hostState.set(baseKey, '', merged);
      },
      cancel() {
        // No-op for headless: any stored config is preserved (same as the
        // platform Cancel button — it only discards in-progress edits).
      },
    };
  }

  /**
   * Refresh a UI module — clears its ForgeDoc and re-renders.
   * Like a tab refresh in the browser: unmount + remount from scratch.
   *
   * If no module key given and only one module is rendered, refreshes that one.
   */
  async refresh(moduleKey?: string): Promise<ForgeDoc | null> {
    const key = moduleKey ?? this.resolveOnlyModule();
    const config = this.moduleRenderConfig.get(key);
    this.moduleDocs.delete(key);
    return this.render(key, config);
  }

  /** Resolve module key when there's exactly one rendered module. */
  private resolveOnlyModule(): string {
    if (this.moduleDocs.size === 1) {
      return this.moduleDocs.keys().next().value!;
    }
    if (this.moduleDocs.size === 0) {
      throw new Error('No modules rendered. Call render(moduleKey) first.');
    }
    const keys = [...this.moduleDocs.keys()].join(', ');
    throw new Error(`Multiple modules rendered (${keys}). Specify which one to refresh.`);
  }

  // ── Tree Traversal ────────────────────────────────────────────────────

  /** Find all nodes matching a component type. */
  findByType(doc: ForgeDoc, type: string): ForgeDoc[] {
    return findByType(doc, type);
  }

  /** Find the first node matching a component type, or null. */
  findFirstByType(doc: ForgeDoc, type: string): ForgeDoc | null {
    return findFirstByType(doc, type);
  }

  /** Find nodes whose props match all given key/value pairs. */
  findByProps(doc: ForgeDoc, props: Record<string, any>): ForgeDoc[] {
    return findByProps(doc, props);
  }

  /**
   * Find a component by type and optional text content.
   * Throws if no match found (for clear test assertion errors).
   */
  findByTypeAndText(doc: ForgeDoc, type: string, matchText?: string, nthMatch?: number): ForgeDoc {
    return findByTypeAndText(doc, type, matchText, nthMatch);
  }

  /** Extract all text content from a subtree. */
  getTextContent(doc: ForgeDoc): string {
    return getTextContent(doc);
  }

  /** List all unique component types in a tree. */
  listComponentTypes(doc: ForgeDoc): string[] {
    return listComponentTypes(doc);
  }

  /** Pretty-print a ForgeDoc tree (for debugging/logging). */
  prettyPrint(doc: ForgeDoc): string {
    return prettyPrint(doc);
  }

  // ── Interaction ───────────────────────────────────────────────────────

  /**
   * Simulate an event on a ForgeDoc node.
   * Returns the handler's return value (may be a Promise for async handlers).
   *
   * For form fields with onChange, this auto-injects `target.type` and
   * `target.name` if you pass an event-shaped first arg without them — that's
   * what makes useForm + register() work in headless mode. See
   * `simulateEvent` in doc-utils.ts for the gory details.
   */
  interact(node: ForgeDoc, eventName: string, ...args: any[]): any {
    // P10 guard: catch the "passed data as the event" antipattern on Form.onSubmit.
    // Real Forge Form.onSubmit receives a synthetic event from the platform —
    // user data is provided by react-hook-form's handleSubmit wrapper. If a test
    // passes a data object directly, RHF treats it as the event and the user's
    // submit handler never runs (silent failure that's hard to debug).
    if (
      eventName === 'onSubmit' &&
      node.type === 'Form' &&
      args.length > 0 &&
      isProbablyDataObject(args[0])
    ) {
      throw new Error(
        `sim.ui.interact(form, 'onSubmit', data) — Form.onSubmit expects a synthetic event, not a data object.\n` +
        `\n` +
        `  • To submit with values:  await sim.ui.submitForm('${this.activeModuleKey ?? '<moduleKey>'}', { /* values */ })\n` +
        `  • To submit current state: await sim.ui.submitForm('${this.activeModuleKey ?? '<moduleKey>'}')\n` +
        `\n` +
        `Both helpers also fire the right preventDefault/stopPropagation that handleSubmit needs.`
      );
    }
    return simulateEvent(node, eventName, ...args);
  }

  /**
   * Find a form field by its `name` prop and fire onChange with the right
   * shape for the field's component type.
   *
   *   await sim.ui.fillField('macro', 'name', 'Pat');
   *   await sim.ui.fillField('macro', 'age', 5);
   *   await sim.ui.fillField('macro', 'role', 'admin');           // Select: raw value
   *   await sim.ui.fillField('macro', 'role', { value: 'admin' }); // Select: partial option
   *   await sim.ui.fillField('macro', 'tags', ['a', 'b']);         // Select isMulti
   *
   * Most fields receive a synthetic-event-shaped onChange (Textfield, TextArea,
   * Checkbox, Toggle, etc.) — the target.type/name injection in `simulateEvent`
   * makes useForm + register() work as expected.
   *
   * Select is a special case: real Forge <Select> is backed by react-select,
   * which fires `onChange(option)` with `AKOption | AKOption[]` — NOT an event.
   * For Select, fillField looks up the matching option from the Select's
   * `options` prop (or `Option` children) and fires onChange with that option
   * object, matching production behavior. (F2)
   *
   * Range, DatePicker, and TimePicker are raw-value cases too: real Atlaskit
   * fires `onChange(value: number)` for Range and `onChange(value: string)`
   * for DatePicker/TimePicker — no event object. fillField fires the raw
   * value so handlers see the same shape sim and prod. (eval-10 F1)
   *
   * Searches Textfield, TextArea, Checkbox, Toggle, Select, RadioGroup,
   * DatePicker, TimePicker, UserPicker, Range, CheckboxGroup. Throws if
   * no field with that name is found.
   *
   * **Settle before filling.** If the module just rendered, reach it through
   * `await sim.ui.waitForContent(...)` (which settles pending effects) or
   * `await sim.ui.settle(moduleKey)` first. Firing onChange while a render's
   * effects are still flushing simulates typing faster than a browser could
   * paint — a pending `useEffect(() => setValue(...), [dep])` will clobber
   * the value you just set.
   */
  fillField(moduleKey: string, name: string, value: unknown): void {
    const doc = this.getForgeDoc(moduleKey);
    if (!doc) {
      throw new Error(
        `No rendered ForgeDoc for module "${moduleKey}". ` +
        `Call await sim.ui.render("${moduleKey}") first.`
      );
    }

    // Walk the tree looking for a form field with matching name.
    const FIELD_TYPES = new Set([
      'Textfield', 'TextArea', 'Checkbox', 'CheckboxGroup', 'Radio', 'RadioGroup',
      'Toggle', 'Select', 'DatePicker', 'TimePicker', 'UserPicker', 'Range',
    ]);
    let field: ForgeDoc | null = null;
    function walk(node: ForgeDoc): void {
      if (field) return;
      if (FIELD_TYPES.has(node.type) && node.props.name === name) {
        field = node;
        return;
      }
      for (const child of node.children ?? []) walk(child);
    }
    walk(doc);

    if (!field) {
      const allNamedFields: string[] = [];
      function collect(node: ForgeDoc): void {
        if (FIELD_TYPES.has(node.type) && typeof node.props.name === 'string') {
          allNamedFields.push(`${node.type}[name="${node.props.name}"]`);
        }
        for (const child of node.children ?? []) collect(child);
      }
      collect(doc);
      throw new Error(
        `No form field with name="${name}" in module "${moduleKey}". ` +
        `Available fields: ${allNamedFields.join(', ') || '(none)'}`
      );
    }

    const fieldNode = field as ForgeDoc;

    // ── Select: option-object firing (F2) ────────────────────────────────
    // Real Forge Select is react-select, which calls onChange(option) — NOT
    // an event. Look up the option from `options` prop or `Option` children
    // and fire that exact shape so RHF stores the same value sim and prod.
    if (fieldNode.type === 'Select') {
      const options = collectSelectOptions(fieldNode);
      const isMulti = fieldNode.props.isMulti === true;
      const selected = resolveSelectValue(value, options, name, isMulti);
      simulateEvent(fieldNode, 'onChange', selected);
      return;
    }

    // ── Range / DatePicker / TimePicker: raw-value firing (eval-10 F1) ───
    // Real Atlaskit fires raw values for these, not events:
    //   <Range>      → onChange(value: number)
    //   <DatePicker> → onChange(value: string)   ('' on clear)
    //   <TimePicker> → onChange(value: string)
    // The renderer passes onChange straight through to Atlaskit, so firing a
    // synthetic {target: {value}} event here was a parity violation — the
    // same class of bug as Select pre-F2: sim-only handler code (reading
    // e.target.value) would break in production, and production-correct
    // handlers (reading the raw value) got an object in sim.
    if (fieldNode.type === 'Range') {
      simulateEvent(fieldNode, 'onChange', Number(value));
      return;
    }
    if (fieldNode.type === 'DatePicker' || fieldNode.type === 'TimePicker') {
      simulateEvent(fieldNode, 'onChange', value == null ? '' : String(value));
      return;
    }

    // Build the synthetic event. simulateEvent will inject target.type/name
    // if missing — but for Checkbox/Toggle we also need `checked` to mirror
    // the native event shape. Best-effort: include both for booleans.
    const isCheckable = fieldNode.type === 'Checkbox' || fieldNode.type === 'Toggle';
    const target: Record<string, unknown> = { value, name };
    if (isCheckable && typeof value === 'boolean') {
      target.checked = value;
    }
    simulateEvent(fieldNode, 'onChange', { target });
  }

  /**
   * Find a Form node and fire its onSubmit with a minimal synthetic event
   * (preventDefault + stopPropagation), which is what react-hook-form's
   * handleSubmit() wrapper needs to suppress the platform's default.
   *
   * If `values` is provided, fills each field via `fillField` first — then
   * submits. Fields not in `values` keep their current state (defaults from
   * useForm({defaultValues}) or whatever previous fillField calls set).
   *
   *   await sim.ui.submitForm('macro');                       // submit current state
   *   await sim.ui.submitForm('macro', { name: 'Pat', age: 5 });  // fill + submit
   *
   * Returns whatever the form's onSubmit returns (often a Promise).
   *
   * If validation blocks the submit (required fields missing, etc.),
   * react-hook-form's handleSubmit returns without calling the user's
   * handler — same as production. Inspect the rendered tree afterward to
   * see validation error messages.
   */
  async submitForm(moduleKey: string, values?: Record<string, unknown>): Promise<unknown> {
    if (values) {
      for (const [name, value] of Object.entries(values)) {
        this.fillField(moduleKey, name, value);
      }
      // Let any state-update re-renders flush before we trigger submit.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    const doc = this.getForgeDoc(moduleKey);
    if (!doc) {
      throw new Error(
        `No rendered ForgeDoc for module "${moduleKey}". ` +
        `Call await sim.ui.render("${moduleKey}") first.`
      );
    }

    const form = findFirstByType(doc, 'Form');
    if (!form) {
      throw new Error(
        `No <Form> in module "${moduleKey}". submitForm requires a Form node ` +
        `(typically wired up via useForm + handleSubmit).`
      );
    }
    if (typeof form.props.onSubmit !== 'function') {
      throw new Error(
        `<Form> in module "${moduleKey}" has no onSubmit handler.`
      );
    }

    const event = {
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    const result = form.props.onSubmit(event);
    return result instanceof Promise ? await result : result;
  }

  /**
   * High-level: find a component and interact with it in one call.
   * Returns { result, updatedDoc } after the interaction.
   */
  async interactWith(
    componentType: string,
    options?: { matchText?: string; nthMatch?: number; event?: string; args?: any[] }
  ): Promise<{ result: any; updatedDoc: ForgeDoc | null }> {
    const doc = this.getForgeDoc();
    if (!doc) throw new Error('No UI rendered. Deploy and invoke a UI function first.');

    const node = findByTypeAndText(doc, componentType, options?.matchText, options?.nthMatch);
    const eventName = options?.event ?? 'onClick';
    const result = simulateEvent(node, eventName, ...(options?.args ?? []));

    // Await if async
    const finalResult = result instanceof Promise ? await result : result;

    return {
      result: finalResult,
      updatedDoc: this.getForgeDoc(),
    };
  }

  // ── Reset ─────────────────────────────────────────────────────────────

  /**
   * Forget which file each module's resource resolved to.
   *
   * A resolution belongs to one manifest in one app directory. Whatever
   * replaces either calls this (a deploy with or without `reset`, a
   * `loadManifest()`, a reset), so the next render resolves again: a
   * manifest that now names another file, another app deployed under the
   * same module key, or a prebuilt frontend rebuilt under new bundle file
   * names is what gets drawn. Rendered documents and the rest of the UI
   * state are not touched.
   */
  forgetResolvedResources(): void {
    this.resolvedResources.clear();
    this.prebuiltResources.clear();
    this.prebuiltScriptPaths.clear();
    this.prebuiltResourceDirs.clear();
  }

  /** Reset UI state (ForgeDoc, bridge calls, module docs). Does NOT disconnect simulator. */
  reset(): void {
    resetBridge();
    this.moduleDocs.clear();
    this.macroConfigDocs.clear();
    this.moduleRenderConfig.clear();
    this.moduleContexts.clear();
    this.hostState.clear();
    this.forgetResolvedResources();
    this.viewEventListeners.clear();
    this.activeModuleKey = null;
    // Clear the per-render resolver context overlay — UI is gone, so post-
    // render effects (and any subsequent cold sim.invoke) should drop back
    // to defaults+sticky.
    this.sim.resolver.setRenderContext(null);
  }

  /** Full reset — disconnects simulator too. */
  resetAll(): void {
    resetAll();
    resetViewEvents();
    this.moduleDocs.clear();
    this.macroConfigDocs.clear();
    this.moduleRenderConfig.clear();
    this.moduleContexts.clear();
    this.hostState.clear();
    this.forgetResolvedResources();
    this.moduleListeners.clear();
    this.viewEventListeners.clear();
    if (this.viewEventUnbind) {
      this.viewEventUnbind();
      this.viewEventUnbind = null;
    }
    if (this.macroConfigRenderUnbind) {
      this.macroConfigRenderUnbind();
      this.macroConfigRenderUnbind = null;
    }
    this.activeModuleKey = null;
    this.bridgeInstalled = false;
    // Per-render overlay clears with the UI (matches `reset()` above).
    this.sim.resolver.setRenderContext(null);
  }
}

/**
 * Resolve waitForContent's timeout argument: a bare number of milliseconds,
 * or the `{ timeoutMs }` options shape its sibling helpers (`settle`,
 * `sim.idle`) use — plus the common `timeout` alias. Anything else throws a
 * TypeError naming the problem, because the unvalidated failure modes are
 * silent (see the call site).
 */
function normalizeWaitTimeout(
  timeout: number | { timeoutMs?: number; timeout?: number },
  moduleKey: string,
): number {
  let value: unknown = timeout;
  if (typeof timeout === 'object' && timeout !== null) {
    if ('timeoutMs' in timeout) value = timeout.timeoutMs;
    else if ('timeout' in timeout) value = (timeout as { timeout?: number }).timeout;
    else {
      // An options object with NEITHER key is a typo ({ timeouts: 5 },
      // { quietMs: 5 }) — silently defaulting to 5000ms would hide it.
      throw new TypeError(
        `sim.ui.waitForContent("${moduleKey}", ...): unrecognized options object ` +
        `${JSON.stringify(timeout)}. Pass a number of milliseconds or { timeoutMs: <number> }.`
      );
    }
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new TypeError(
      `sim.ui.waitForContent("${moduleKey}", ...) expects a timeout in MILLISECONDS ` +
      `(a number, or { timeoutMs: <number> }), got ${
        typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
      }.`
    );
  }
  return value;
}
