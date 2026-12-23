/**
 * The URLs the `forge-sim dev` banner prints must be ones the dev server
 * answers. Vite reports its local URL with a trailing slash and the fallback
 * has none, so the banner joins through devServerUrl().
 */
import { describe, it, expect } from 'vitest';
import { devServerUrl } from '../dev-command.js';

describe('devServerUrl', () => {
  // Both forms `localUrl` takes in src/dev-command.ts: Vite's resolvedUrls
  // entry, and the fallback when Vite reports none.
  const BASES = ['http://127.0.0.1:5173/', 'http://localhost:5173'];

  it.each(BASES)('joins %s and a path with one slash', (base) => {
    expect(devServerUrl(base, '__forge/jwks.json')).toMatch(/^http:\/\/[^/]+:5173\/__forge\/jwks\.json$/);
    expect(devServerUrl(base, '/__tools/')).toMatch(/^http:\/\/[^/]+:5173\/__tools\/$/);
    expect(devServerUrl(base, 'module/panel/')).toMatch(/^http:\/\/[^/]+:5173\/module\/panel\/$/);
  });

  it.each(BASES)('gives a URL whose request path the dev middleware matches (%s)', (base) => {
    // The middleware parses the request target the way it is sent: for
    // `http://host//__forge/jwks.json` that target is `//__forge/jwks.json`,
    // which `new URL(target, 'http://localhost')` reads as host `__forge`.
    const printed = devServerUrl(base, '__forge/jwks.json');
    const requestTarget = printed.replace(/^http:\/\/[^/]+/, '');
    expect(new URL(requestTarget, 'http://localhost').pathname).toBe('/__forge/jwks.json');
  });
});
