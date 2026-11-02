/**
 * The host theme in the browser bridge.
 *
 * Real Forge reports the host's theme as context.theme and announces a
 * switch with FORGE_CORE_THEME_CHANGED (node_modules/@forge/react/out/hooks/
 * useTheme.js). Under `forge-sim dev` the page is the host: the frame reads
 * its color mode (src/bridge/hosts/browser/theme.ts — `?theme=`, then the
 * gear's stored mode, then the OS preference), sends it with every
 * getContext, and re-fetches the context on a change so its own
 * events.on('FORGE_CORE_THEME_CHANGED') listeners get the served theme.
 *
 * @vitest-environment jsdom
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { installBrowserBridge } from './helpers/browser-bridge-harness.js';
import { COLOR_MODE_STORAGE_KEY, readHostColorMode } from '../bridge/hosts/browser/theme.js';

function setSearch(search: string): void {
  window.history.replaceState({}, '', `/module/panel/${search}`);
}

const DARK = { colorMode: 'dark', light: 'light', dark: 'dark', spacing: 'spacing' };
const LIGHT = { colorMode: 'light', light: 'light', dark: 'dark', spacing: 'spacing' };

/** The gear in another frame wrote its key: a cross-frame `storage` event. */
function gearWrites(mode: string): void {
  window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, mode);
  window.dispatchEvent(new StorageEvent('storage', { key: COLOR_MODE_STORAGE_KEY, newValue: mode }));
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// Node 22+ ships a `localStorage` global of its own, which vitest's jsdom
// environment keeps in place of jsdom's; without --localstorage-file it is
// not a working Storage. The frame only ever calls getItem on it (and
// survives one that throws), so the test supplies a plain in-memory one.
const memory = new Map<string, string>();
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (memory.has(k) ? memory.get(k)! : null),
    setItem: (k: string, v: string) => { memory.set(k, String(v)); },
    removeItem: (k: string) => { memory.delete(k); },
    clear: () => memory.clear(),
    key: (i: number) => [...memory.keys()][i] ?? null,
    get length() { return memory.size; },
  },
});

beforeEach(() => {
  setSearch('');
  window.localStorage.clear();
  document.documentElement.removeAttribute('data-color-mode');
});

describe('readHostColorMode', () => {
  it('is light with no signal at all (jsdom has no OS preference)', () => {
    expect(readHostColorMode()).toBe('light');
  });

  it('follows ?theme= first, the Custom UI convention', () => {
    setSearch('?theme=dark');
    window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, 'light');
    expect(readHostColorMode()).toBe('dark');
  });

  it("follows the gear's stored mode next; 'auto' falls through to the OS", () => {
    window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, 'dark');
    expect(readHostColorMode()).toBe('dark');
    window.localStorage.setItem(COLOR_MODE_STORAGE_KEY, 'auto');
    expect(readHostColorMode()).toBe('light');
  });

  it("ignores <html data-color-mode>: that is the app's choice, not the host's", () => {
    document.documentElement.setAttribute('data-color-mode', 'dark');
    expect(readHostColorMode()).toBe('light');
  });
});

describe('getContext', () => {
  it('reports the host color mode with every call', async () => {
    setSearch('?theme=dark');
    const { callBridge, rpcs } = installBrowserBridge({ moduleKey: 'panel' });
    await callBridge('getContext');
    expect(rpcs[0]).toEqual({
      method: 'getContext',
      params: { moduleKey: 'panel', contextOptions: undefined, hostTheme: { colorMode: 'dark' } },
    });
  });
});

describe('view.theme.enable()', () => {
  it('applies the host color mode to <html data-color-mode> and keeps it current', async () => {
    const { callBridge } = installBrowserBridge({ moduleKey: 'panel' });
    expect(document.documentElement.getAttribute('data-color-mode')).toBeNull();

    await callBridge('enableTheming');
    expect(document.documentElement.getAttribute('data-color-mode')).toBe('light');

    gearWrites('dark');
    await tick();
    expect(document.documentElement.getAttribute('data-color-mode')).toBe('dark');
  });
});

describe('FORGE_CORE_THEME_CHANGED', () => {
  it('reaches events.on listeners with the theme the dev server now serves', async () => {
    const { callBridge, rpcs, replyTo } = installBrowserBridge({ moduleKey: 'panel' });
    replyTo('getContext', { theme: LIGHT });
    replyTo('getContext', { theme: DARK });
    const listener = vi.fn();
    await callBridge('on', { event: 'FORGE_CORE_THEME_CHANGED', callback: listener });
    await callBridge('getContext');

    gearWrites('dark');
    await tick();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ theme: DARK });
    expect(rpcs.filter((r) => r.method === 'getContext').map((r) => r.params.hostTheme)).toEqual([
      { colorMode: 'light' },
      { colorMode: 'dark' },
    ]);
  });

  it('is not emitted when the served theme did not change (a pinned theme override)', async () => {
    const { callBridge, replyTo } = installBrowserBridge({ moduleKey: 'panel' });
    replyTo('getContext', { theme: DARK });
    replyTo('getContext', { theme: DARK });
    const listener = vi.fn();
    await callBridge('on', { event: 'FORGE_CORE_THEME_CHANGED', callback: listener });
    await callBridge('getContext');

    gearWrites('dark');
    await tick();
    expect(listener).not.toHaveBeenCalled();
  });

  it('is a same-frame event: a storage write for another key is ignored', async () => {
    const { callBridge, rpcs } = installBrowserBridge({ moduleKey: 'panel' });
    const listener = vi.fn();
    await callBridge('on', { event: 'FORGE_CORE_THEME_CHANGED', callback: listener });

    window.dispatchEvent(new StorageEvent('storage', { key: 'forge-sim:width', newValue: 'x' }));
    await tick();
    expect(listener).not.toHaveBeenCalled();
    expect(rpcs.filter((r) => r.method === 'getContext')).toHaveLength(0);
  });
});
