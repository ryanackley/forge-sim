/**
 * Module-type registry — `macro`.
 *
 * A macro's own `resource` is its view. With `config.resource` the module
 * splits into `<key>--view` and `<key>--config`; with `config: true` (or an
 * object without a resource) the config form is inline, emitted by the same
 * bundle through `ForgeReconciler.addConfig`, and the module keeps its flat
 * key. Confluence hands the macro its saved configuration as
 * `extension.config`; a config frame's `view.submit({ config })` is the host
 * storing it. docs/reference/module-types.md.
 */

import type { ManifestWarning } from '../../manifest.js';
import type { ModuleTypeDescriptor, RawManifestModule } from '../types.js';

function hasInlineConfig(mod: RawManifestModule): boolean {
  const config = mod.config;
  return config === true || (!!config && typeof config === 'object' && !config.resource);
}

function lintInlineConfig(mod: RawManifestModule): ManifestWarning[] {
  if (!hasInlineConfig(mod)) return [];
  return [{
    level: 'info',
    message: `Macro "${mod.key}" uses inline config (config: ${mod.config === true ? 'true' : '{}'}). ` +
      `forge-sim captures the second ForgeDoc tree from ForgeReconciler.addConfig() and shows ` +
      `View/Config tabs inside the iframe. Submitting the config form stores the payload and ` +
      `re-renders the view so useConfig() returns the new values.`,
  }];
}

export const macroDescriptor: ModuleTypeDescriptor = {
  type: 'macro',
  label: 'Macro',
  doc: 'https://developer.atlassian.com/platform/forge/manifest-reference/modules/macro/',
  placement: 'content',
  main: { role: 'view', suffix: '--view' },
  entryPoints: [{ name: 'config', path: 'config', suffix: '--config' }],
  parse: (mod) => ({ inlineMacroConfig: hasInlineConfig(mod) || undefined }),
  lint: lintInlineConfig,
  describe: ({ stored, entryPoint }) => ({
    // The saved configuration, else `{}` so `useConfig()` resolves instead
    // of hanging on a macro nothing was saved for.
    config: stored !== undefined ? stored : {},
    // § Extension context in the macro editor: `macro.isConfiguring` is
    // "true if the currently rendered resource is the config resource, false
    // if it is the macro's default resource"; `macro.isInserting` is true
    // while a new macro is being inserted, and the sim has no insert flow,
    // so every frame is an existing macro being edited. `macro.body` (a
    // bodied macro's rich text) has no editor to come from here: pass it as
    // `context: { macro: { body } }` and the flags are filled in beside it.
    macro: { isConfiguring: entryPoint === 'config', isInserting: false },
  }),
  hostState: {
    key: 'config',
    // The macro config API: a config frame submits `{ config, body?,
    // keepEditing? }`, and the configuration is the inner `config` object.
    writtenBy: 'config',
    scope: () => '',
    fromSubmit: (payload) => {
      const wrapper = payload as { config?: unknown } | null | undefined;
      return wrapper && typeof wrapper === 'object' && wrapper.config && typeof wrapper.config === 'object'
        ? wrapper.config
        : {};
    },
  },
};
