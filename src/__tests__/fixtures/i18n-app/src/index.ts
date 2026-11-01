import Resolver from '@forge/resolver';
import { i18n } from '@forge/api';

// Backend i18n: the real @forge/api reads <appCodeDir>/__LOCALES__ off disk.
const resolver = new Resolver();

resolver.define('translate', async ({ payload }) => {
  const t = await i18n.createTranslationFunction(payload.locale);
  return { value: t(payload.key, payload.defaultValue) };
});

resolver.define('translations', async ({ payload }) => {
  return i18n.getTranslations(payload.locale, payload.options);
});

export const handler = resolver.getDefinitions();
