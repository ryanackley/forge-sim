/**
 * Browser BridgeHost — answers `window.__bridge` inside an app iframe served
 * by `forge-sim dev`, for Custom UI and UI Kit alike.
 *
 * Transport: WebSocket RPC to the dev server. Environment: a real DOM, so
 * flags, history and navigation are drawn/performed here rather than being
 * inert as they are headless.
 *
 * Two server-pushed streams are consumed:
 *  - `realtime` events, filtered by the channel key the SERVER assigned when
 *    the app subscribed (see subscribeRealtime — the key algorithm stays on
 *    the server so this bundle needs no part of it).
 *  - cross-frame `forgeEvent` relays, which arrive by postMessage from the
 *    parent page rather than the socket.
 */

import type {
  BridgeFetchResponse,
  BridgeHost,
  BridgeNavigationLocation,
  BridgeRequestInit,
  BridgeSubscription,
} from '../../protocol/index.js';
import type { Transport } from './transport.js';
import { createFlagSurface } from './flags.js';
import { createBrowserHistory, createMemoryHistory } from './history.js';
import { createProductBridgeSurfaces } from '../product-surfaces.js';
import { resolveNavigationPath, resolveNavigationUrl } from '../navigation-urls.js';
import { createModalSurface } from './modal.js';
import { readHostColorMode, watchHostColorMode } from './theme.js';

export interface BrowserHostOptions {
  transport: Transport;
  /** Module key for this frame (parsed from the page URL). */
  getModuleKey(): string | undefined;
  /** Placement overrides from the page query string, if any. */
  getContextOptions(): unknown;
  /** Called with each ForgeDoc from @forge/react so the shell can render it. */
  onReconcile(doc: unknown, kind: 'view' | 'macroConfig'): void;
  /** Which reconcile tree a submit belongs to (UI Kit macro config). */
  getSubmitTree?(): string | undefined;
  /** True when this frame is itself a modal, so submit/close go to the opener. */
  isInModal?(): boolean;
  /**
   * 'browser' (default): view.createHistory() drives window.history — Custom
   * UI SPAs, whose routes the dev server serves under /module/<key>/.
   * 'memory': in-memory stack — UI Kit pages, where the module key lives in
   * the URL path and must not be navigated away.
   */
  historyMode?: 'browser' | 'memory';
}

function eventKey(event: string, isPublic: boolean): string {
  return isPublic ? `public:${event}` : event;
}

export function createBrowserHost(options: BrowserHostOptions): BridgeHost {
  const { transport, getModuleKey, getContextOptions, onReconcile } = options;
  const flags = createFlagSurface();
  const modals = createModalSurface();

  // channelKey (assigned by the server) → callbacks in this frame.
  const realtimeSubs = new Map<string, Set<(payload?: unknown) => unknown>>();
  transport.onPush((msg) => {
    if (msg?.type !== 'realtime') return;
    const subs = realtimeSubs.get(msg.channelKey);
    if (!subs) return;
    for (const cb of subs) {
      try { cb(msg.payload); } catch (err) { console.error('[forge-sim bridge] realtime callback error:', err); }
    }
  });

  // Cross-module events. The parent page brokers between sibling iframes, so
  // emit goes out by postMessage and arrives the same way.
  const eventListeners = new Map<string, Set<(payload?: unknown) => unknown>>();
  const dispatchLocal = (event: string, payload: unknown, isPublic: boolean) => {
    const subs = eventListeners.get(eventKey(event, isPublic));
    if (!subs) return;
    for (const cb of subs) {
      try { cb(payload); } catch (err) { console.error('[forge-sim bridge] event handler error:', err); }
    }
  };
  window.addEventListener('message', (e: MessageEvent) => {
    const data: any = e.data;
    if (!data || data.type !== 'forgeEvent') return;
    if (e.source === window) return; // our own emit, already dispatched locally
    dispatchLocal(data.eventName, data.payload, !!data.isPublic);
  });

  // Jira's dashboard refresh, pressed in the dev chrome. The server plans it
  // from the manifest (src/module-types/descriptors/gadget.ts): the view
  // frames of gadgets on default behaviour reload, and the gadget frames
  // that stay mounted get JIRA_DASHBOARD_GADGET_REFRESH from the host.
  transport.onPush((msg) => {
    if (msg?.type !== 'gadgetRefresh') return;
    const key = getModuleKey();
    if (!key) return;
    if (Array.isArray(msg.reload) && msg.reload.includes(key)) {
      window.location.reload();
    } else if (msg.event && Array.isArray(msg.audience) && msg.audience.includes(key)) {
      dispatchLocal('JIRA_DASHBOARD_GADGET_REFRESH', msg.event, false);
    }
  });

  // Host theme. context.theme is built by the dev server from the color
  // mode this frame reports with every getContext (theme.ts says where it
  // comes from). When that mode changes the context is fetched again and,
  // if its theme differs, the frame's own events.on('FORGE_CORE_THEME_CHANGED')
  // listeners get `{ theme }` — the event useTheme() subscribes to
  // (node_modules/@forge/react/out/hooks/useTheme.js) and the host's half
  // of view.theme.enable(): the attribute Atlaskit tokens key off follows
  // the host once an app has opted in.
  let servedTheme: unknown;
  let themingEnabled = false;
  const applyHostColorMode = () => {
    if (themingEnabled) document.documentElement.setAttribute('data-color-mode', readHostColorMode());
  };
  const fetchContext = async (): Promise<unknown> => {
    const ctx = await transport.rpc('getContext', {
      moduleKey: getModuleKey(),
      contextOptions: getContextOptions(),
      hostTheme: { colorMode: readHostColorMode() },
    });
    servedTheme = (ctx as { theme?: unknown } | null | undefined)?.theme;
    return ctx;
  };
  watchHostColorMode(async () => {
    applyHostColorMode();
    const before = JSON.stringify(servedTheme ?? null);
    try {
      await fetchContext();
    } catch (err) {
      console.warn('[forge-sim bridge] theme changed but getContext failed:', err);
      return;
    }
    if (JSON.stringify(servedTheme ?? null) === before) return;
    dispatchLocal('FORGE_CORE_THEME_CHANGED', { theme: servedTheme }, false);
  });

  async function fetchVia(method: string, params: Record<string, unknown>): Promise<BridgeFetchResponse> {
    const r = await transport.rpc(method, params);
    return {
      status: r.status,
      statusText: r.statusText,
      body: r.body,
      headers: r.headers ?? {},
      isAttachment: !!r.isAttachment,
    };
  }

  return {
    // ── Reconciler ─────────────────────────────────────────────────────
    async reconcile(forgeDoc, kind) { onReconcile(forgeDoc, kind); },
    async onError(error) { console.error('[forge-sim bridge] App error:', error); },

    // ── Resolver + HTTP ────────────────────────────────────────────────
    invoke: (functionKey, payload) => transport.rpc('invoke', {
      functionKey, payload, moduleKey: getModuleKey(), contextOptions: getContextOptions(),
    }),
    invokeRemote: (path, init: BridgeRequestInit) => transport.rpc('invokeRemote', {
      path, method: init.method, headers: init.headers, body: init.body, moduleKey: getModuleKey(),
    }),
    fetchProduct: (product, restPath, init) => fetchVia('fetchProduct', {
      product, restPath, fetchRequestInit: { method: init.method, headers: init.headers, body: init.body },
    }),
    fetchRemote: (remoteKey, path, init) => fetchVia('fetchRemote', {
      remoteKey, path, fetchRequestInit: { path, method: init.method, headers: init.headers, body: init.body },
    }),

    // ── View ───────────────────────────────────────────────────────────
    getContext: fetchContext,
    async submit(payload) {
      // Inside a modal the opener, not the dev server, owns the result.
      if (options.isInModal?.()) {
        window.parent.postMessage({ type: 'forge-sim-modal-submit', payload }, '*');
        return undefined;
      }
      // contextOptions name the placement (the --issue the frame rendered
      // on), so a custom field value is stored against the right issue.
      return transport.rpc('viewSubmit', {
        payload, moduleKey: getModuleKey(), submitTree: options.getSubmitTree?.(), contextOptions: getContextOptions(),
      });
    },
    async close(payload) {
      if (options.isInModal?.()) {
        window.parent.postMessage({ type: 'forge-sim-modal-close', payload }, '*');
        return undefined;
      }
      return transport.rpc('viewClose', { payload });
    },
    async refresh() { window.location.reload(); },
    async open() { /* view.open() has no host surface in dev */ },
    async onClose() { /* the opener drives close; nothing to register here */ },
    async createHistory() {
      return options.historyMode === 'memory' ? createMemoryHistory() : createBrowserHistory();
    },
    async enableTheming() {
      themingEnabled = true;
      applyHostColorMode();
    },
    async changeWindowTitle(title) { if (title) document.title = title; },
    async emitReadyEvent() { window.dispatchEvent(new CustomEvent('forge-sim:ready')); },

    // ── Router ─────────────────────────────────────────────────────────
    async navigate(location, tab) {
      const url = resolveNavigationPath(location);
      if (!url) return;
      if (tab === 'new-tab') window.open(url, '_blank');
      else window.location.href = url;
    },
    // Shared target table (navigation-urls.ts); the page's origin is the base.
    async getUrl(location) { return resolveNavigationUrl(location, window.location.origin); },
    async reload() { window.location.reload(); },

    // ── Flags / modal ──────────────────────────────────────────────────
    async showFlag(opts) { flags.show(opts); },
    async closeFlag(id) { return flags.close(id); },
    openModal: (opts) => modals.open(opts),

    // ── Cross-module events ────────────────────────────────────────────
    async emitEvent(event, payload, isPublic) {
      dispatchLocal(event, payload, isPublic);
      window.parent.postMessage({ type: 'forgeEvent', eventName: event, payload, isPublic }, '*');
    },
    async onEvent(event, callback, isPublic): Promise<BridgeSubscription> {
      if (typeof event !== 'string' || typeof callback !== 'function') {
        return { unsubscribe: () => {} };
      }
      const key = eventKey(event, isPublic);
      if (!eventListeners.has(key)) eventListeners.set(key, new Set());
      eventListeners.get(key)!.add(callback);
      return { unsubscribe: () => { eventListeners.get(key)?.delete(callback); } };
    },

    // ── Realtime ───────────────────────────────────────────────────────
    publishRealtime: (channel, payload, opts, global) => transport.rpc('realtimePublish', {
      channel, payload, options: opts, global,
      ...(global ? {} : { moduleKey: getModuleKey(), contextOptions: getContextOptions() }),
    }),
    async subscribeRealtime(channel, onEvent, opts, global): Promise<BridgeSubscription> {
      // The SERVER computes the channel key (same algorithm a backend
      // subscribe uses) and rejects a bad channel/token, so this bundle
      // carries none of that logic and dev/headless key identically.
      const { channelKey } = await transport.rpc('realtimeSubscribe', {
        channel, options: opts, global, moduleKey: getModuleKey(), contextOptions: getContextOptions(),
      });
      if (!realtimeSubs.has(channelKey)) realtimeSubs.set(channelKey, new Set());
      const cb = onEvent as (payload?: unknown) => unknown;
      realtimeSubs.get(channelKey)!.add(cb);
      return { unsubscribe: () => { realtimeSubs.get(channelKey)?.delete(cb); } };
    },

    // ── Telemetry / platform ───────────────────────────────────────────
    async trackObjectStoreAction() {},
    async getFrameId() { return `forge-sim-frame-${getModuleKey() ?? 'unknown'}`; },
    async initFeatureFlags() { return { feature_flags: {} }; },
    async isRovoEnabled() { return false; },
    // No consent banner is ever shown around a simulated app, so the host has
    // nothing published; null is the package's documented answer for that.
    async getCookieConsentPreferences() { return null; },
    async emitFrontendCustomMetric() {},

    // ── Product bridges ────────────────────────────────────────────────
    // A dev page is still just the app's iframe — there is no Jira issue
    // view, Confluence editor or dashboard around it — so the answers are
    // the headless ones.
    ...createProductBridgeSurfaces(),
  };
}
