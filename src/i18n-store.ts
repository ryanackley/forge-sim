/**
 * I18nStore — serves the deployed app's i18n bundle to the real packages.
 *
 * The bundle is built from the manifest's `translations:` at deploy
 * (src/i18n-bundle.ts, the CLI's job in real Forge) and handed here with
 * `load()`. From there two consumers read it, each the way it would in
 * production:
 *
 *  - `@forge/bridge` fetches `./__LOCALES__/i18n-info.json` and
 *    `./__LOCALES__/<locale>.json` relative to the page. The dev server and
 *    the headless `fetch` patch answer those from `info` and
 *    `getTranslationResource()`.
 *  - `@forge/api` reads the same files OFF DISK under the runtime's
 *    `container.appCodeDir` (node_modules/@forge/api/out/api/i18n.js). The
 *    store materializes the bundle into a private directory and
 *    `i18nRootDir()` reports it as appCodeDir. With nothing loaded the
 *    directory has no `__LOCALES__`, so the package fails exactly as it does
 *    for an app deployed without `translations:`.
 *
 * `setTranslations()` / `setConfig()` are a sim-only layer on top of the
 * bundle for tests that want a locale without editing files: an override
 * wins over the bundle's copy of that locale, and an override for a locale
 * the bundle lacks adds it to the served config.
 *
 * Both real packages memoize translations in module-level singletons, so
 * every change here also resets those caches (`resetRuntimeCaches`), and a
 * headless render resets them again, since a browser page starts empty.
 */

import { join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import {
  I18N_BUNDLE_FOLDER_NAME,
  I18N_INFO_FILE_NAME,
  type I18nBundle,
  type I18nInfo,
  type I18nInfoConfig,
  type TranslationResource,
} from './i18n-bundle.js';

export type { I18nInfoConfig, TranslationResource, I18nInfo, I18nBundle };

/** Result of getTranslations() */
export interface GetTranslationsResult {
  locale: string;
  translations: TranslationResource | null;
}

/** The i18n modules of the real packages, wherever a copy has been loaded. */
const RUNTIME_I18N_MODULE_RE = /@forge[\\/](?:api[\\/]out[\\/]api[\\/]i18n\.js|bridge[\\/]out[\\/]i18n[\\/]index\.js)$/;

/**
 * Clear the translation caches of every loaded copy of the real packages'
 * i18n modules.
 *
 * `@forge/api`'s `TranslationsGetter` (api/out/api/i18n.js) and
 * `@forge/bridge`'s (bridge/out/i18n/index.js) are module-level singletons
 * that memoize the info config and each locale. Neither package exports its
 * `resetTranslationsCache` publicly, so the copies are reached by where they
 * live: the CommonJS module cache holds every copy Node has loaded — the
 * package forge-sim's own tests import, the app's own copy a manual package
 * `require()`s, and the `@forge/bridge` frontend bundles pin by absolute
 * path (src/bundler.ts) — and the copies esbuild inlined into a backend
 * bundle register themselves in a global set at bundle load (the one line
 * src/bundler.ts appends to the module).
 */
function resetRealI18nCaches(): void {
  const require = createRequire(import.meta.url);
  for (const file of Object.keys(require.cache)) {
    if (!RUNTIME_I18N_MODULE_RE.test(file)) continue;
    try { require.cache[file]?.exports?.resetTranslationsCache?.(); } catch { /* a copy mid-teardown */ }
  }
  const registry = (globalThis as any)[Symbol.for('forge-sim.i18n-cache-resets')] as Set<WeakRef<() => void>> | undefined;
  if (!registry) return;
  for (const ref of registry) {
    const reset = ref.deref();
    if (!reset) { registry.delete(ref); continue; }
    try { reset(); } catch { /* a bundle mid-teardown — nothing to keep fresh */ }
  }
}

export class I18nStore {
  /** The deployed app's bundle (null: the manifest has no `translations:`). */
  private bundle: I18nBundle | null = null;

  /** Sim-only overrides layered over the bundle. */
  private overrides = new Map<string, TranslationResource>();
  private overrideConfig: I18nInfoConfig | null = null;

  /** Private directory reported as `container.appCodeDir`; `__LOCALES__` lives inside. */
  private rootDir: string | null = null;
  /** Whether the directory reflects the current bundle + overrides. */
  private materialized = false;

  constructor() {
    // A fresh store means fresh translations: the packages' singleton getters
    // would otherwise serve the previous simulator's cached config and then
    // look for its locale files under this one's directory.
    resetRealI18nCaches();
  }

  // ── Setup ─────────────────────────────────────────────────────────────

  /**
   * Replace the bundle with the one built for the app being deployed, or
   * none. Overrides survive a redeploy; `clear()` drops them.
   */
  load(bundle: I18nBundle | null): void {
    this.bundle = bundle;
    this.changed();
  }

  /** Set one locale's translations programmatically (tests, CLI overrides). */
  setTranslations(locale: string, translations: TranslationResource): void {
    this.overrides.set(locale, translations);
    this.changed();
  }

  /** Replace the served config programmatically. */
  setConfig(config: I18nInfoConfig): void {
    this.overrideConfig = config;
    this.changed();
  }

  /**
   * Clear the real packages' translation caches. Called on every change here
   * and at the start of every headless render — a browser page starts with
   * an empty cache, so a render must too.
   */
  resetRuntimeCaches(): void {
    resetRealI18nCaches();
  }

  private changed(): void {
    this.materialized = false;
    resetRealI18nCaches();
  }

  // ── What the packages read ────────────────────────────────────────────

  /**
   * The whole `i18n-info.json` the app ships, or null when there is nothing
   * to ship (no `translations:` and no override): a 404 for the frontend,
   * and no file on disk for the backend.
   */
  get info(): I18nInfo | null {
    const config = this.configOrNull();
    if (!config) return null;
    return { translations: this.bundle?.info.translations ?? {}, config };
  }

  private configOrNull(): I18nInfoConfig | null {
    if (this.overrideConfig) return this.overrideConfig;
    const overrideLocales = [...this.overrides.keys()];
    if (this.bundle) {
      const locales = [...new Set([...this.bundle.info.config.locales, ...overrideLocales])];
      return { ...this.bundle.info.config, locales };
    }
    if (overrideLocales.length === 0) return null;
    return { locales: overrideLocales, fallback: { default: overrideLocales[0] } };
  }

  /** `I18nResourcesAccessor.getI18nInfoConfig` — what `@forge/i18n`'s getter calls. */
  async getI18nInfoConfig(): Promise<I18nInfoConfig> {
    const config = this.configOrNull();
    if (!config) {
      throw new Error(
        '[forge-sim] No translations: the deployed manifest has no `translations:` section ' +
        '(and sim.i18n.setTranslations() was not called), so the app ships no __LOCALES__ bundle.',
      );
    }
    return config;
  }

  /** `I18nResourcesAccessor.getTranslationResource` — one `<locale>.json`. */
  async getTranslationResource(locale: string): Promise<TranslationResource> {
    const resource = this.overrides.get(locale) ?? this.bundle?.resources.get(locale);
    if (!resource) {
      throw new Error(`[forge-sim] No translation resource for locale "${locale}": the app ships no __LOCALES__/${locale}.json`);
    }
    return resource;
  }

  /**
   * The directory to report as the runtime's `container.appCodeDir`, so the
   * real `@forge/api` finds `<appCodeDir>/__LOCALES__/i18n-info.json` and
   * `<locale>.json` on disk — a filesystem contract, not a network one
   * (api/out/api/i18n.js). The bundle plus overrides are written there once
   * per change; with nothing to serve the `__LOCALES__` folder is removed,
   * so the package raises its own "Failed to get i18n info config." as it
   * does for an app deployed without translations.
   *
   * Synchronous on purpose: read from the `__forge_runtime__` getter, which
   * cannot await, and the payload is a handful of small JSON files.
   */
  i18nRootDir(): string {
    if (!this.rootDir) {
      this.rootDir = mkdtempSync(join(tmpdir(), 'forge-sim-locales-'));
      this.materialized = false;
    }
    if (this.materialized) return this.rootDir;

    const bundleDir = join(this.rootDir, I18N_BUNDLE_FOLDER_NAME);
    rmSync(bundleDir, { recursive: true, force: true });
    const info = this.info;
    if (info) {
      mkdirSync(bundleDir, { recursive: true });
      writeFileSync(join(bundleDir, I18N_INFO_FILE_NAME), JSON.stringify(info), 'utf-8');
      for (const locale of info.config.locales) {
        const resource = this.overrides.get(locale) ?? this.bundle?.resources.get(locale);
        if (!resource) continue; // declared in an override config but never given content
        writeFileSync(join(bundleDir, `${locale}.json`), JSON.stringify(resource), 'utf-8');
      }
    }
    this.materialized = true;
    return this.rootDir;
  }

  // ── High-level API ────────────────────────────────────────────────────

  /**
   * Get translations for a locale, with optional fallback.
   * Mirrors @forge/bridge's i18n.getTranslations() behavior.
   */
  async getTranslations(
    locale: string,
    options: { fallback: boolean } = { fallback: true }
  ): Promise<GetTranslationsResult> {
    try {
      const translations = await this.getTranslationResource(locale);
      return { locale, translations };
    } catch {
      if (!options.fallback) {
        return { locale, translations: null };
      }
      const config = this.configOrNull();
      if (!config) return { locale, translations: null };

      // Try fallback chain
      const raw = config.fallback[locale];
      const fallbackLocales: string[] = Array.isArray(raw) ? raw : raw ? [raw] : [];
      for (const fb of fallbackLocales) {
        try {
          const translations = await this.getTranslationResource(fb);
          return { locale: fb, translations };
        } catch {
          continue;
        }
      }

      // Last resort: default fallback
      if (config.fallback.default && config.fallback.default !== locale) {
        try {
          const translations = await this.getTranslationResource(config.fallback.default);
          return { locale: config.fallback.default, translations };
        } catch {
          // Give up
        }
      }

      return { locale, translations: null };
    }
  }

  /**
   * Create a translation function for a locale.
   * Mirrors @forge/bridge's i18n.createTranslationFunction().
   */
  async createTranslationFunction(
    locale: string
  ): Promise<(key: string, defaultValue?: string) => string> {
    const result = await this.getTranslations(locale);
    const translations = result.translations;

    return (key: string, defaultValue?: string): string => {
      if (!translations) {
        return defaultValue ?? key;
      }

      // A flattened key wins over a nested one, as in @forge/i18n's
      // getTranslationValueFromContent; then "nav.home" → translations.nav.home
      const flat = translations[key];
      const value = typeof flat === 'string' ? flat : getNestedValue(translations, key);
      if (typeof value === 'string') {
        return value;
      }

      return defaultValue ?? key;
    };
  }

  // ── Utility ───────────────────────────────────────────────────────────

  /** Whether anything is served (a bundle or an override). */
  get hasTranslations(): boolean {
    return this.bundle !== null || this.overrides.size > 0;
  }

  /** List available locales */
  async getAvailableLocales(): Promise<string[]> {
    const config = await this.getI18nInfoConfig();
    return config.locales;
  }

  /** Drop the bundle and every override. */
  clear(): void {
    this.bundle = null;
    this.overrides.clear();
    this.overrideConfig = null;
    this.changed();
  }

  /** Remove the materialized directory. Called from `sim.stop()`. */
  dispose(): void {
    this.clear();
    if (this.rootDir && existsSync(this.rootDir)) {
      rmSync(this.rootDir, { recursive: true, force: true });
    }
    this.rootDir = null;
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Resolve a dot-path key against a nested translation object.
 * "nav.home" → obj.nav.home
 */
function getNestedValue(obj: TranslationResource, key: string): string | undefined {
  const parts = key.split('.');
  let current: any = obj;

  for (const part of parts) {
    if (current == null || typeof current !== 'object') {
      return undefined;
    }
    current = current[part];
  }

  return typeof current === 'string' ? current : undefined;
}
