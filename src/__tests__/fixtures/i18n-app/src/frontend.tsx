import React from 'react';
import ForgeReconciler, { Text, I18nProvider, useTranslation } from '@forge/react';

// Frontend i18n: the real @forge/bridge fetches ./__LOCALES__/*.json
// relative to the page, served from the bundle the deploy built.
const Greeting = () => {
  const { t, ready } = useTranslation();
  return <Text>{'i18n:' + (ready ? t('greeting') : 'loading')}</Text>;
};

ForgeReconciler.render(
  <I18nProvider>
    <Greeting />
  </I18nProvider>,
);
