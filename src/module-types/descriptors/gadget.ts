/**
 * Module-type registry — `jira:dashboardGadget`.
 *
 * A gadget's own `resource` is its view. With `edit.resource` the module
 * splits into `<key>--view` and `<key>--edit`; without it the module keeps
 * its flat key. Jira hands a gadget frame `gadgetConfiguration`,
 * `dashboard.id` and `gadget.id` (reference page § Extension context), and
 * the edit frame `entryPoint: 'edit'` (§ Conditional rendering). An edit
 * frame's `view.submit(fields)` is the host storing the fields as the
 * gadget's configuration. Refreshing is the host's doing too: Jira reloads a
 * gadget on default behaviour and sends `JIRA_DASHBOARD_GADGET_REFRESH` on
 * behalf of one that set `refreshable: false` (§ Auto-refresh).
 * docs/reference/module-types.md.
 */

import type { ManifestUIModule, ManifestWarning, ParsedManifest } from '../../manifest.js';
import type { ModuleTypeDescriptor, RawManifestModule } from '../types.js';

export const GADGET_MODULE_TYPE = 'jira:dashboardGadget';

/** The event Jira sends Forge gadgets when a refresh is the app's to handle. */
export const GADGET_REFRESH_EVENT = 'JIRA_DASHBOARD_GADGET_REFRESH';

/** The one simulated dashboard every gadget sits on unless the caller names another. */
export const SIM_DASHBOARD_ID = '10000';

/** A gadget's id on the simulated dashboard: the same on every channel and across restarts. */
export function gadgetId(manifestKey: string): string {
  // FNV-1a over the key, folded to five digits so it reads like Jira's ids.
  let h = 0x811c9dc5;
  for (let i = 0; i < manifestKey.length; i++) {
    h ^= manifestKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return String(10000 + (h % 90000));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * "The automatic refresh interval (in minutes) is configured by submitting a
 * `refresh` field as part of an edit view (the API accepts positive integers
 * for this field)." What Jira does with any other value is not documented,
 * so the submit is stored and the value flagged.
 */
function checkGadgetSubmit(payload: unknown): string | null {
  if (!isPlainObject(payload)) {
    return 'A dashboard gadget\'s edit view submits its configuration as an object ' +
      '(`view.submit({ ...fields, refresh: 15 })`); this submit carried ' +
      `${payload === null ? 'null' : Array.isArray(payload) ? 'an array' : typeof payload}, ` +
      'so the stored gadgetConfiguration is `{}`.';
  }
  const refresh = payload.refresh;
  if (refresh !== undefined && !(typeof refresh === 'number' && Number.isInteger(refresh) && refresh > 0)) {
    return `A dashboard gadget's \`refresh\` field is the auto-refresh interval in minutes and Jira accepts ` +
      `positive integers for it; this submit carried ${JSON.stringify(refresh)}.`;
  }
  return null;
}

/** The schema's other gadget shape: `function:` with no `resource:`, UI Kit 1. It has no frame. */
function lintLegacyShape(mod: RawManifestModule): ManifestWarning[] {
  if (!mod.function || mod.resource) return [];
  return [{
    level: 'warning',
    message: `Dashboard gadget "${mod.key}" uses "function:" without "resource:". ` +
      `This is the deprecated UI Kit 1 shape and forge-sim does not render it. ` +
      `UI Kit modules need "resource: <key>" and "render: native". ` +
      `See: https://developer.atlassian.com/platform/forge/ui-kit-2/`,
  }];
}

export const gadgetDescriptor: ModuleTypeDescriptor = {
  type: GADGET_MODULE_TYPE,
  label: 'Dashboard Gadget',
  doc: 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/jira-dashboard-gadget/',
  placement: 'none',
  main: { role: 'view', suffix: '--view' },
  entryPoints: [{ name: 'edit', path: 'edit', suffix: '--edit' }],
  // Only the override is a fact about the module; the default is Jira's.
  parse: (mod) => ({ refreshable: mod.refreshable === false ? false : undefined }),
  lint: lintLegacyShape,
  describe: ({ moduleKey, entryPoint, stored }) => ({
    // The reference page branches on `entryPoint === 'edit'` and lists no
    // value for the view; the dashboard widget page, its successor, says
    // the key is "empty or omitted for the default view". Omitted here.
    ...(entryPoint === 'edit' ? { entryPoint: 'edit' } : {}),
    dashboard: { id: SIM_DASHBOARD_ID },
    gadget: { id: gadgetId(moduleKey) },
    // Typed `object` with no unconfigured case documented: `{}` until an
    // edit frame submits.
    gadgetConfiguration: stored !== undefined ? stored : {},
  }),
  hostState: {
    key: 'gadgetConfiguration',
    writtenBy: 'edit',
    // One configuration per gadget on the dashboard: two ids, two instances.
    scope: (extension) => {
      const id = (extension.gadget as { id?: unknown } | undefined)?.id;
      return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
    },
    // The submitted fields are the configuration, `refresh` among them.
    fromSubmit: (payload) => (isPlainObject(payload) ? payload : {}),
    check: checkGadgetSubmit,
  },
};

/** What a refresh does: which frames Jira reloads and which get the event. */
export interface GadgetRefreshPlan {
  /** Addressing keys of the view frames Jira reloads itself (gadgets on default refresh behaviour). */
  reload: string[];
  /** The payload of `JIRA_DASHBOARD_GADGET_REFRESH`, or null when no event is sent. */
  event: { origin: 'dashboard' | 'gadget'; gadgetId?: string } | null;
  /** Addressing keys of the gadget frames the event goes to: every one Jira did not reload. */
  audience: string[];
}

const manifestKeyOf = (mod: ManifestUIModule): string => mod.manifestKey ?? mod.key;
const isViewFrame = (mod: ManifestUIModule): boolean => mod.viewMode === undefined || mod.viewMode === 'view';

/**
 * Plan a refresh. With `initiator` it is that gadget's own refresh button,
 * without it the dashboard's.
 *
 * A gadget on default behaviour is reloaded. One with `refreshable: false`
 * is left to the app: "When the user clicks the refresh button of any Forge
 * dashboard gadget that has overridden the default refresh behavior, the
 * `JIRA_DASHBOARD_GADGET_REFRESH` event will be triggered and all Forge
 * gadgets will receive it", with `origin` 'gadget' and the initiating
 * `gadgetId`, or `origin` 'dashboard' for the dashboard's button
 * (reference page § Overriding default gadget refresh behavior). A frame
 * that is being reloaded is not also sent the event.
 */
export function planGadgetRefresh(
  manifest: ParsedManifest | null | undefined,
  initiator?: { manifestKey: string; gadgetId: string },
): GadgetRefreshPlan {
  const frames = (manifest?.uiModules ?? []).filter((m) => m.type === GADGET_MODULE_TYPE);
  const reloadable = (m: ManifestUIModule) => isViewFrame(m) && m.refreshable !== false;

  if (!initiator) {
    const reload = frames.filter(reloadable).map((m) => m.key);
    return {
      reload,
      event: { origin: 'dashboard' },
      audience: frames.filter((m) => !reload.includes(m.key)).map((m) => m.key),
    };
  }

  const own = frames.filter((m) => manifestKeyOf(m) === initiator.manifestKey);
  if (own.length === 0) {
    throw new Error(
      `"${initiator.manifestKey}" is not a jira:dashboardGadget module` +
      (frames.length > 0
        ? `. Gadgets: ${[...new Set(frames.map(manifestKeyOf))].join(', ')}.`
        : '; the manifest declares none.'),
    );
  }
  if (own.some((m) => m.refreshable === false)) {
    return {
      reload: [],
      event: { origin: 'gadget', gadgetId: initiator.gadgetId },
      audience: frames.map((m) => m.key),
    };
  }
  return { reload: own.filter(reloadable).map((m) => m.key), event: null, audience: [] };
}
