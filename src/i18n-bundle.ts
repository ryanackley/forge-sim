/**
 * The i18n bundle — `__LOCALES__` — built from a manifest's `translations:`.
 *
 * Nobody authors `__LOCALES__` in a Forge app. `forge deploy` builds it from
 * the manifest (node_modules/@forge/cli-shared/out/service/
 * i18n-resource-bundling-service.js): every `translations.resources[]` file
 * is copied to `<key>.json`, and an `i18n-info.json` is generated that holds
 * the translated value of every `i18n:` module property per locale plus the
 * locale config. The bundler ships that folder beside the backend code
 * (@forge/bundler out/runtime.js) and beside every frontend resource. The
 * real packages then read it by that name (`I18N_BUNDLE_FOLDER_NAME` in
 * @forge/i18n): `@forge/api` off disk under the runtime's
 * `container.appCodeDir`, `@forge/bridge` with a page-relative `fetch()`.
 * An app with no `translations:` ships an empty bundle, so both packages
 * fail on their first call — and so do they here.
 *
 * This module is the sim's copy of the CLI step: `buildI18nBundle` turns
 * the parsed manifest into the bundle's contents, and src/i18n-store.ts
 * serves them to the frontend fetches and materializes them on disk for the
 * backend. A hand-written `__LOCALES__` directory in the app is never read:
 * `findAuthoredLocalesDirs` only exists so a deploy can say so.
 */

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import type { ParsedManifest, ManifestTranslations } from './manifest.js';

// @forge/i18n is CommonJS assembled with tslib's __exportStar; take it
// through require so the named exports are the package's own.
const forgeI18n: typeof import('@forge/i18n') = createRequire(import.meta.url)('@forge/i18n');

/** `__LOCALES__` — the folder name every real package hardcodes. */
export const I18N_BUNDLE_FOLDER_NAME: string = forgeI18n.I18N_BUNDLE_FOLDER_NAME;
/** `i18n-info.json` */
export const I18N_INFO_FILE_NAME: string = forgeI18n.I18N_INFO_FILE_NAME;

/** One locale's translation file: nested or flattened keys, string leaves. */
export interface TranslationResource {
  [key: string]: string | TranslationResource;
}

/** The `config` section of `i18n-info.json`. */
export interface I18nInfoConfig {
  locales: string[];
  fallback: { [locale: string]: string[] | string } & { default: string };
}

/**
 * The whole `i18n-info.json`, in the shape the CLI writes it: the
 * `translations` map is every `i18n:` key used by a module property, with
 * its value per locale (what the product shows as the module's title), and
 * `config` is what `@forge/api` and `@forge/bridge` read.
 */
export interface I18nInfo {
  translations: Record<string, Record<string, string>>;
  config: I18nInfoConfig;
}

/** What `forge deploy` would put in `__LOCALES__` for this manifest. */
export interface I18nBundle {
  info: I18nInfo;
  /** locale → the resource file's parsed content, one entry per `<locale>.json`. */
  resources: Map<string, TranslationResource>;
}

/** A `translations:` section the CLI would refuse to bundle. */
export class I18nBundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'I18nBundleError';
  }
}

/**
 * Build the bundle for a manifest, or null when it has no `translations:`
 * (the CLI's EMPTY_I18N_RESOURCE_BUNDLE). Resource paths resolve from the
 * app root, as the manifest reference documents them. Throws
 * `I18nBundleError` where the CLI fails the deploy: a resource file that
 * cannot be read or parsed, and an `i18n:` key the default locale does not
 * translate.
 */
export async function buildI18nBundle(appDir: string, manifest: ParsedManifest): Promise<I18nBundle | null> {
  const translations = manifest.translations;
  if (!translations) return null;

  const resources = new Map<string, TranslationResource>();
  for (const { key, path } of translations.resources) {
    const file = resolve(appDir, path);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (err) {
      throw new I18nBundleError(
        `translations resource "${key}" could not be read from ${path} ` +
        `(${(err as Error).message}). The path is relative to the app root, next to manifest.yml:\n` +
        `translations:\n  resources:\n    - key: ${key}\n      path: ${path}`,
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new I18nBundleError(
        `translations resource "${key}" (${path}) must be a JSON object of translation keys to strings.`,
      );
    }
    resources.set(key, parsed as TranslationResource);
  }

  // i18n-info.json's `translations`: the value of every module `i18n:` key
  // in every locale that has it (i18n-resource-bundling-service.js
  // createI18nInfo), and the CLI's refusal when the default locale lacks one.
  const i18nKeys: string[] = forgeI18n.extractI18nKeysFromModules(manifest.raw.modules ?? {});
  const lookup = Object.fromEntries(resources);
  const locales = [...resources.keys()].sort();
  const infoTranslations: Record<string, Record<string, string>> = {};
  for (const key of i18nKeys) {
    const entry: Record<string, string> = {};
    for (const locale of locales) {
      const value = forgeI18n.getTranslationValue(lookup, key, locale as Parameters<typeof forgeI18n.getTranslationValue>[2]);
      if (value) entry[locale] = value;
    }
    infoTranslations[key] = entry;
  }
  const defaultLocale = translations.fallback.default;
  const untranslated = i18nKeys.filter((key) => !infoTranslations[key][defaultLocale]);
  if (untranslated.length > 0) {
    throw new I18nBundleError(
      `Default locale '${defaultLocale}' is missing translations for some keys: ${untranslated.join(', ')}. ` +
      `Every i18n: key a module uses must have a value in the default locale's file.`,
    );
  }

  return {
    info: { translations: infoTranslations, config: { locales, fallback: translations.fallback } },
    resources,
  };
}

/**
 * Hand-written `__LOCALES__` directories at the places an app author might
 * put one (`src/__LOCALES__`, `__LOCALES__`), relative to the app root.
 * Forge never reads these — the CLI generates the folder — and neither does
 * the sim; a deploy warns about them (src/deployer.ts).
 */
export function findAuthoredLocalesDirs(appDir: string): string[] {
  return [join('src', I18N_BUNDLE_FOLDER_NAME), I18N_BUNDLE_FOLDER_NAME]
    .filter((rel) => existsSync(join(appDir, rel)));
}

/** The manifest snippet an app needs for its locales to ship. */
export function translationsManifestSnippet(locales: string[] = ['en-US']): string {
  const resources = locales.map((l) => `    - key: ${l}\n      path: locales/${l}.json`).join('\n');
  return `translations:\n  resources:\n${resources}\n  fallback:\n    default: ${locales[0]}`;
}

export type { ManifestTranslations };
