/**
 * Tests for I18nStore — serving a deployed i18n bundle (built from the
 * manifest's translations:, src/i18n-bundle.ts) to the real packages:
 * the info file and locales the frontend fetches, the directory the
 * backend reads off disk, fallback chains, dot-path keys, and the sim-only
 * override layer.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { I18nStore } from '../i18n-store.js';
import type { I18nBundle } from '../i18n-bundle.js';

// ── Test fixtures ───────────────────────────────────────────────────────

const EN_US = {
  greeting: 'Hello',
  farewell: 'Goodbye',
  nav: {
    home: 'Home',
    settings: 'Settings',
    nested: {
      deep: 'Deep value',
    },
  },
};

const FR_FR = {
  greeting: 'Bonjour',
  farewell: 'Au revoir',
  nav: {
    home: 'Accueil',
    settings: 'Paramètres',
    nested: {
      deep: 'Valeur profonde',
    },
  },
};

const JA_JP = {
  greeting: 'こんにちは',
  farewell: 'さようなら',
};

const CONFIG = {
  locales: ['en-US', 'fr-FR', 'ja-JP'],
  fallback: {
    default: 'en-US',
    'fr-FR': ['en-US'],
    'ja-JP': ['en-US'],
    'de-DE': ['en-US'],
  },
};

/** What buildI18nBundle produces for a manifest with the three locales and one i18n: title. */
function bundle(): I18nBundle {
  return {
    info: {
      translations: { 'nav.home': { 'en-US': 'Home', 'fr-FR': 'Accueil' } },
      config: CONFIG,
    },
    resources: new Map([
      ['en-US', EN_US],
      ['fr-FR', FR_FR],
      ['ja-JP', JA_JP],
    ]),
  };
}

// ── Tests ───────────────────────────────────────────────────────────────

describe('I18nStore', () => {
  let store: I18nStore;

  beforeEach(() => {
    store = new I18nStore();
  });

  afterEach(() => {
    store.dispose();
  });

  // ── What the frontend fetches ───────────────────────────────────────

  describe('info', () => {
    it("is the whole i18n-info.json in the CLI's shape once a bundle is loaded", () => {
      store.load(bundle());
      expect(store.info).toEqual({
        translations: { 'nav.home': { 'en-US': 'Home', 'fr-FR': 'Accueil' } },
        config: CONFIG,
      });
    });

    it('is null with nothing loaded: the app ships no bundle', async () => {
      expect(store.info).toBeNull();
      await expect(store.getI18nInfoConfig()).rejects.toThrow(/no `translations:` section/);
    });

    it('is the override config when one is set', async () => {
      store.load(bundle());
      store.setConfig({ locales: ['en-US'], fallback: { default: 'en-US' } });
      expect(await store.getI18nInfoConfig()).toEqual({ locales: ['en-US'], fallback: { default: 'en-US' } });
    });

    it('is synthesized from the override locales when only overrides exist', async () => {
      store.setTranslations('fr-FR', FR_FR);
      store.setTranslations('en-US', EN_US);
      expect(await store.getI18nInfoConfig()).toEqual({
        locales: ['fr-FR', 'en-US'],
        fallback: { default: 'fr-FR' },
      });
      expect(store.info!.translations).toEqual({});
    });

    it('adds an override locale the bundle lacks to the served config', async () => {
      store.load(bundle());
      store.setTranslations('de-DE', { greeting: 'Hallo' });
      expect((await store.getI18nInfoConfig()).locales).toEqual(['en-US', 'fr-FR', 'ja-JP', 'de-DE']);
    });
  });

  describe('getTranslationResource', () => {
    it('serves a locale from the bundle', async () => {
      store.load(bundle());
      expect(await store.getTranslationResource('en-US')).toEqual(EN_US);
      expect((await store.getTranslationResource('fr-FR')).nav).toEqual(FR_FR.nav);
    });

    it('throws for a locale the bundle does not ship', async () => {
      store.load(bundle());
      await expect(store.getTranslationResource('xx-XX')).rejects.toThrow(/No translation resource for locale "xx-XX"/);
    });

    it('throws for every locale with nothing loaded', async () => {
      await expect(store.getTranslationResource('en-US')).rejects.toThrow(/ships no __LOCALES__/);
    });

    it('an override wins over the bundle for its locale only', async () => {
      store.load(bundle());
      store.setTranslations('en-US', { greeting: 'Override' });
      expect(await store.getTranslationResource('en-US')).toEqual({ greeting: 'Override' });
      expect(await store.getTranslationResource('fr-FR')).toEqual(FR_FR);
    });
  });

  // ── What the backend reads off disk ─────────────────────────────────

  describe('i18nRootDir', () => {
    it('materializes the bundle as <root>/__LOCALES__ with the info file and one JSON per locale', () => {
      store.load(bundle());
      const dir = join(store.i18nRootDir(), '__LOCALES__');
      expect(JSON.parse(readFileSync(join(dir, 'i18n-info.json'), 'utf8'))).toEqual(store.info);
      expect(JSON.parse(readFileSync(join(dir, 'fr-FR.json'), 'utf8'))).toEqual(FR_FR);
      expect(JSON.parse(readFileSync(join(dir, 'ja-JP.json'), 'utf8'))).toEqual(JA_JP);
    });

    it('has no __LOCALES__ folder with nothing loaded, and removes it when the bundle goes', () => {
      const root = store.i18nRootDir();
      expect(existsSync(root)).toBe(true);
      expect(existsSync(join(root, '__LOCALES__'))).toBe(false);

      store.load(bundle());
      expect(existsSync(join(store.i18nRootDir(), '__LOCALES__', 'en-US.json'))).toBe(true);

      store.load(null);
      expect(store.i18nRootDir()).toBe(root);
      expect(existsSync(join(root, '__LOCALES__'))).toBe(false);
    });

    it('rewrites the files when an override changes, not on every read', () => {
      store.load(bundle());
      const file = join(store.i18nRootDir(), '__LOCALES__', 'en-US.json');
      expect(JSON.parse(readFileSync(file, 'utf8')).greeting).toBe('Hello');
      store.setTranslations('en-US', { greeting: 'Changed' });
      expect(JSON.parse(readFileSync(join(store.i18nRootDir(), '__LOCALES__', 'en-US.json'), 'utf8')).greeting).toBe('Changed');
    });

    it('dispose() removes the directory', () => {
      store.load(bundle());
      const root = store.i18nRootDir();
      store.dispose();
      expect(existsSync(root)).toBe(false);
    });
  });

  // ── High-level helpers ──────────────────────────────────────────────

  describe('getTranslations', () => {
    beforeEach(() => store.load(bundle()));

    it('returns translations for a valid locale', async () => {
      expect(await store.getTranslations('fr-FR')).toEqual({ locale: 'fr-FR', translations: FR_FR });
    });

    it('falls back when locale is missing and fallback=true', async () => {
      expect(await store.getTranslations('de-DE')).toEqual({ locale: 'en-US', translations: EN_US });
    });

    it('returns null translations when locale missing and fallback=false', async () => {
      expect(await store.getTranslations('de-DE', { fallback: false })).toEqual({ locale: 'de-DE', translations: null });
    });

    it('falls back to the default locale as a last resort', async () => {
      expect(await store.getTranslations('xx-XX')).toEqual({ locale: 'en-US', translations: EN_US });
    });

    it('works with overrides only (no bundle)', async () => {
      store.load(null);
      store.setTranslations('en-US', { greeting: 'Hi' });
      expect(await store.getTranslations('en-US')).toEqual({ locale: 'en-US', translations: { greeting: 'Hi' } });
      expect(await store.getTranslations('fr-FR')).toEqual({ locale: 'en-US', translations: { greeting: 'Hi' } });
    });

    it('returns null translations with nothing loaded at all', async () => {
      store.load(null);
      expect(await store.getTranslations('en-US')).toEqual({ locale: 'en-US', translations: null });
    });
  });

  describe('createTranslationFunction', () => {
    beforeEach(() => store.load(bundle()));

    it('translates simple keys', async () => {
      const t = await store.createTranslationFunction('en-US');
      expect(t('greeting')).toBe('Hello');
    });

    it('resolves dot-path keys, a flattened key first', async () => {
      store.setTranslations('fr-FR', { ...FR_FR, 'nav.home': 'Flat' });
      const en = await store.createTranslationFunction('en-US');
      expect(en('nav.nested.deep')).toBe('Deep value');
      const fr = await store.createTranslationFunction('fr-FR');
      expect(fr('nav.home')).toBe('Flat');
    });

    it('returns defaultValue, then the key, for a missing key', async () => {
      const t = await store.createTranslationFunction('en-US');
      expect(t('missing', 'Default')).toBe('Default');
      expect(t('missing')).toBe('missing');
    });

    it('returns an identity function when nothing is loaded', async () => {
      store.load(null);
      const t = await store.createTranslationFunction('en-US');
      expect(t('greeting')).toBe('greeting');
      expect(t('greeting', 'Fallback')).toBe('Fallback');
    });
  });

  // ── Lifecycle ───────────────────────────────────────────────────────

  describe('clear / hasTranslations / getAvailableLocales', () => {
    it('hasTranslations reflects a bundle or an override', () => {
      expect(store.hasTranslations).toBe(false);
      store.load(bundle());
      expect(store.hasTranslations).toBe(true);
      store.clear();
      expect(store.hasTranslations).toBe(false);
      store.setTranslations('en-US', EN_US);
      expect(store.hasTranslations).toBe(true);
    });

    it('clear() drops the bundle, the overrides and the override config', async () => {
      store.load(bundle());
      store.setTranslations('de-DE', { greeting: 'Hallo' });
      store.setConfig({ locales: ['de-DE'], fallback: { default: 'de-DE' } });
      store.clear();
      expect(store.info).toBeNull();
      await expect(store.getTranslationResource('de-DE')).rejects.toThrow();
    });

    it('getAvailableLocales lists the served config', async () => {
      store.load(bundle());
      expect(await store.getAvailableLocales()).toEqual(['en-US', 'fr-FR', 'ja-JP']);
    });
  });
});
