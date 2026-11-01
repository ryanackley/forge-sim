/**
 * Translations ship the way `forge deploy` ships them: the `__LOCALES__`
 * bundle is built from the manifest's `translations:` at deploy
 * (src/i18n-bundle.ts) and served to both real packages — `@forge/api`
 * reads it off disk under container.appCodeDir, `@forge/bridge` fetches it
 * page-relative. A hand-written `__LOCALES__` folder is never read: Forge
 * generates that folder and would not read one either.
 *
 * Fixture: src/__tests__/fixtures/i18n-app (locales/ + translations:, no
 * authored __LOCALES__ anywhere).
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { i18n as forgeApiI18n } from '@forge/api';
import { createSimulator, DeployError, parseManifest, type ForgeSimulator } from '../index.js';
import { linkNodeModules } from './helpers/scratch-app.js';

const I18N_APP = fileURLToPath(new URL('./fixtures/i18n-app', import.meta.url));
const SIMPLE_PANEL = fileURLToPath(new URL('./fixtures/simple-panel', import.meta.url));

function textNodes(doc: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    if (n?.type === 'String' && typeof n.props?.text === 'string') out.push(n.props.text);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(doc);
  return out;
}

/** A copy of the fixture in a temp dir, to be edited by one test. */
const scratchDirs: string[] = [];
function scratchCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), 'forge-sim-i18n-'));
  // Not the fixture's .forge-sim: its bundle cache records absolute paths.
  cpSync(I18N_APP, dir, { recursive: true, filter: (src) => !src.includes('.forge-sim') });
  linkNodeModules(dir);
  scratchDirs.push(dir);
  return dir;
}

let sim: ForgeSimulator;
beforeEach(() => {
  sim = createSimulator();
});
afterEach(async () => {
  await sim.stop();
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('manifest translations:', () => {
  it('is parsed as written, and an i18n title is its key until deploy resolves it', async () => {
    const manifest = await parseManifest(join(I18N_APP, 'manifest.yml'));
    expect(manifest.translations).toEqual({
      resources: [
        { key: 'en-US', path: 'locales/en-US.json' },
        { key: 'fr-FR', path: 'locales/fr-FR.json' },
      ],
      fallback: { default: 'en-US', 'de-DE': ['fr-FR'] },
    });
    const panel = manifest.uiModules.find((m) => m.key === 'i18n-panel')!;
    expect(panel.title).toBe('panel.title');
    expect(panel.titleI18nKey).toBe('panel.title');
    expect(manifest.warnings.filter((w) => w.level === 'error')).toEqual([]);
  });

  it('a deploy resolves the module title through the default locale', async () => {
    const result = await sim.deploy(I18N_APP);
    expect(result.manifest.uiModules.find((m) => m.key === 'i18n-panel')!.title).toBe('Greeting panel');
  });
});

describe('the backend reads the bundle built from the manifest', () => {
  it('createTranslationFunction / getTranslations in the deployed app translate from locales/', async () => {
    await sim.deploy(I18N_APP);
    expect(await sim.invoke('translate', { locale: 'fr-FR', key: 'greeting' })).toEqual({ value: 'Salut' });
    // fr-FR lacks farewell: the default locale answers.
    expect(await sim.invoke('translate', { locale: 'fr-FR', key: 'farewell' })).toEqual({ value: 'Goodbye' });
    // de-DE has no file; its fallback rule says fr-FR first.
    expect(await sim.invoke('translate', { locale: 'de-DE', key: 'greeting' })).toEqual({ value: 'Salut' });
    expect(await sim.invoke('translations', { locale: 'de-DE', options: { fallback: false } })).toEqual({
      locale: 'de-DE',
      translations: null,
    });
  });

  it('an app without translations: ships no bundle, so the real package fails as in Forge', async () => {
    await sim.deploy(SIMPLE_PANEL);
    expect(sim.i18n.hasTranslations).toBe(false);
    expect(sim.i18n.info).toBeNull();
    await expect(forgeApiI18n.getTranslations('en-US')).rejects.toThrow(/Failed to get i18n info config/);
  });

  it('a redeploy of an app without translations drops the previous bundle', async () => {
    await sim.deploy(I18N_APP);
    expect((await forgeApiI18n.getTranslations('fr-FR')).translations).toEqual({ 'panel.title': 'Panneau de salutation', greeting: 'Salut' });
    await sim.deploy(SIMPLE_PANEL);
    await expect(forgeApiI18n.getTranslations('fr-FR')).rejects.toThrow(/Failed to get i18n info config/);
  });
});

describe('the frontend fetches the same bundle', () => {
  it('useTranslation renders the deployed locale, in the view context locale', async () => {
    await sim.deploy(I18N_APP);
    const en = await sim.ui.waitForContent('i18n-panel', 'i18n:Hello', 15_000);
    expect(textNodes(en)).toContain('i18n:Hello');
    await sim.ui.render('i18n-panel', { context: { locale: 'fr-FR' } });
    const fr = await sim.ui.waitForContent('i18n-panel', 'i18n:Salut', 15_000);
    expect(textNodes(fr)).toContain('i18n:Salut');
  });

  it("serves i18n-info.json in the CLI's shape: module-title translations plus the config", async () => {
    await sim.deploy(I18N_APP);
    const res = await fetch('./__LOCALES__/i18n-info.json');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      translations: { 'panel.title': { 'en-US': 'Greeting panel', 'fr-FR': 'Panneau de salutation' } },
      config: { locales: ['en-US', 'fr-FR'], fallback: { default: 'en-US', 'de-DE': ['fr-FR'] } },
    });
    expect((await fetch('./__LOCALES__/fr-FR.json')).status).toBe(200);
    // Listed nowhere: the 404 a missing static file would be.
    expect((await fetch('./__LOCALES__/xx-XX.json')).status).toBe(404);
  });

  it('a later render sees changed translations (the pinned @forge/bridge cache is reset per render)', async () => {
    await sim.deploy(I18N_APP);
    await sim.ui.waitForContent('i18n-panel', 'i18n:Hello', 15_000);
    sim.i18n.setTranslations('en-US', { greeting: 'Changed' });
    await sim.ui.render('i18n-panel');
    const doc = await sim.ui.waitForContent('i18n-panel', 'i18n:Changed', 15_000);
    expect(textNodes(doc)).toContain('i18n:Changed');
  });
});

describe('setTranslations() layers over the bundle', () => {
  it('an override replaces one locale for both consumers and leaves the others to the bundle', async () => {
    await sim.deploy(I18N_APP);
    sim.i18n.setTranslations('en-US', { greeting: 'Override', panel: { title: 'Greeting panel' } });
    expect(await sim.invoke('translate', { locale: 'en-US', key: 'greeting' })).toEqual({ value: 'Override' });
    expect(await sim.invoke('translate', { locale: 'fr-FR', key: 'greeting' })).toEqual({ value: 'Salut' });
    expect((await (await fetch('./__LOCALES__/en-US.json')).json()).greeting).toBe('Override');
    expect((await (await fetch('./__LOCALES__/fr-FR.json')).json()).greeting).toBe('Salut');
  });

  it('an override for a locale the bundle lacks adds it to the served config', async () => {
    await sim.deploy(I18N_APP);
    sim.i18n.setTranslations('ja-JP', { greeting: 'こんにちは' });
    expect(sim.i18n.info!.config.locales).toEqual(['en-US', 'fr-FR', 'ja-JP']);
    expect(await sim.invoke('translate', { locale: 'ja-JP', key: 'greeting' })).toEqual({ value: 'こんにちは' });
  });
});

describe('what the CLI refuses, the deploy refuses', () => {
  it('a listed locale file that does not exist fails the deploy naming the path', async () => {
    const dir = scratchCopy();
    rmSync(join(dir, 'locales', 'fr-FR.json'));
    const err = await sim.deploy(dir).catch((e) => e);
    expect(err).toBeInstanceOf(DeployError);
    expect(err.message).toMatch(/locales\/fr-FR\.json/);
    expect(err.result.errors.some((e: any) => e.functionKey === 'translations')).toBe(true);
    expect(sim.getManifest()).toBeNull(); // nothing deployed
  });

  it('an i18n: key the default locale does not translate fails the deploy naming the key', async () => {
    const dir = scratchCopy();
    writeFileSync(join(dir, 'locales', 'en-US.json'), JSON.stringify({ greeting: 'Hello' }));
    const err = await sim.deploy(dir).catch((e) => e);
    expect(err).toBeInstanceOf(DeployError);
    expect(err.message).toMatch(/panel\.title/);
    expect(err.message).toMatch(/Default locale 'en-US' is missing translations/);
  });
});

describe('a hand-written __LOCALES__ folder', () => {
  it('is ignored with a warning naming the translations: section, and nothing is served from it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = scratchCopy();
    // Strip translations: from the manifest and author the folder the old
    // way instead: src/__LOCALES__ with an info file and a locale.
    const manifest = (await import('node:fs/promises')).readFile(join(dir, 'manifest.yml'), 'utf8');
    const stripped = (await manifest).replace(/translations:[\s\S]*?(?=\npermissions:)/, '').replace(/      title:\n        i18n: panel\.title/, '      title: Authored');
    writeFileSync(join(dir, 'manifest.yml'), stripped);
    mkdirSync(join(dir, 'src', '__LOCALES__'), { recursive: true });
    writeFileSync(join(dir, 'src', '__LOCALES__', 'i18n-info.json'), JSON.stringify({ config: { locales: ['en-US'], fallback: { default: 'en-US' } } }));
    writeFileSync(join(dir, 'src', '__LOCALES__', 'en-US.json'), JSON.stringify({ greeting: 'From the authored folder' }));

    await sim.deploy(dir);
    const warnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('__LOCALES__'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('src/__LOCALES__ ignored');
    expect(warnings[0]).toContain('translations:\n  resources:');

    expect(sim.i18n.hasTranslations).toBe(false);
    await expect(sim.invoke('translate', { locale: 'en-US', key: 'greeting' })).rejects.toThrow(/Failed to get i18n info config/);
    expect((await fetch('./__LOCALES__/i18n-info.json')).status).toBe(404);

    // Once per app dir: a redeploy (dev saves) does not repeat it.
    await sim.deploy(dir);
    expect(warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('__LOCALES__'))).toHaveLength(1);
  });
});
