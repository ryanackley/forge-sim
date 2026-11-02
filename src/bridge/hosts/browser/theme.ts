/**
 * The host theme for this frame.
 *
 * Real Forge tells an app which theme to render two ways: `?theme=light|dark`
 * on a Custom UI iframe URL, and `theme` on the context `view.getContext()`
 * returns (FullContext.theme in node_modules/@forge/bridge/out/types.d.ts),
 * followed by a `FORGE_CORE_THEME_CHANGED` event when the user switches
 * (node_modules/@forge/react/out/hooks/useTheme.js). Under `forge-sim dev`
 * the page is the host, and its color mode comes from, in order:
 *
 *   1. `?theme=light|dark` on the page URL — the Custom UI convention
 *      (docs/reference/cli.md, "Theme");
 *   2. the gear's color mode, which the renderer keeps in localStorage under
 *      COLOR_MODE_STORAGE_KEY (renderer/src/chrome/prefs.ts) and which every
 *      dev page of the origin shares; 'auto' resolves like 3;
 *   3. the OS preference (`prefers-color-scheme`).
 *
 * `<html data-color-mode>` is deliberately NOT a source: Atlaskit sets it
 * from whatever the APP passed to setGlobalTheme, and an app's own choice is
 * not the host's. It is only watched as a hint to re-read the sources, since
 * the gear flips it in the frame it lives in.
 */

export type HostColorMode = 'light' | 'dark';

/** The key the renderer's gear writes; keep in sync with renderer/src/chrome/prefs.ts. */
export const COLOR_MODE_STORAGE_KEY = 'forge-sim:colorMode';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function osPrefersDark(win: Window): boolean {
  try {
    return typeof win.matchMedia === 'function' && win.matchMedia(DARK_QUERY).matches;
  } catch {
    return false;
  }
}

function gearColorMode(win: Window): 'light' | 'dark' | 'auto' | null {
  try {
    const raw = win.localStorage.getItem(COLOR_MODE_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' || raw === 'auto' ? raw : null;
  } catch {
    return null;
  }
}

/** The color mode the page is showing, by the precedence above. */
export function readHostColorMode(win: Window = window): HostColorMode {
  const fromUrl = new URLSearchParams(win.location.search).get('theme');
  if (fromUrl === 'light' || fromUrl === 'dark') return fromUrl;
  const gear = gearColorMode(win);
  if (gear === 'light' || gear === 'dark') return gear;
  return osPrefersDark(win) ? 'dark' : 'light';
}

/**
 * Call `onChange` with the new mode whenever readHostColorMode() would
 * answer differently: the gear wrote its key (a `storage` event in every
 * OTHER frame of the origin), Atlaskit flipped `<html data-color-mode>` in
 * this frame (the gear lives here), or the OS preference changed.
 */
export function watchHostColorMode(
  onChange: (mode: HostColorMode) => void,
  win: Window = window,
): () => void {
  let current = readHostColorMode(win);
  const check = () => {
    const next = readHostColorMode(win);
    if (next === current) return;
    current = next;
    onChange(next);
  };
  const cleanups: Array<() => void> = [];

  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === COLOR_MODE_STORAGE_KEY) check();
  };
  win.addEventListener('storage', onStorage);
  cleanups.push(() => win.removeEventListener('storage', onStorage));

  const root = win.document?.documentElement;
  if (root && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(check);
    observer.observe(root, { attributes: true, attributeFilter: ['data-color-mode'] });
    cleanups.push(() => observer.disconnect());
  }

  try {
    if (typeof win.matchMedia === 'function') {
      const mq = win.matchMedia(DARK_QUERY);
      if (typeof mq.addEventListener === 'function') {
        mq.addEventListener('change', check);
        cleanups.push(() => mq.removeEventListener('change', check));
      } else if (typeof mq.addListener === 'function') {
        mq.addListener(check);
        cleanups.push(() => mq.removeListener(check));
      }
    }
  } catch {
    /* no media queries in this environment */
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
