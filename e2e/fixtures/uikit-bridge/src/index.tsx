import React, { useState, useEffect } from 'react';
import ForgeReconciler, { Text, Button, Stack, I18nProvider, useTranslation, useTheme, usePermissions } from '@forge/react';
import { invoke } from '@forge/bridge';

// Source-mode app running the REAL @forge/bridge: its i18n fetches
// ./__LOCALES__/*.json relative to this page, which the dev server answers
// from the bundle the deploy built from the manifest's translations:.
const Greeting = () => {
  const { t, ready } = useTranslation();
  return <Text>i18n:{ready ? t('greeting') : 'loading'}</Text>;
};

// The real hooks read context.theme (then FORGE_CORE_THEME_CHANGED) and
// context.permissions: the page's color mode and the manifest's scopes.
const DECLARED = { scopes: ['read:jira-work'] };
const HostState = () => {
  const theme = useTheme();
  const perm = usePermissions(DECLARED);
  return (
    <>
      <Text>{'theme:' + (theme ? theme.colorMode : 'null')}</Text>
      <Text>{'perm:' + (perm.isLoading ? 'loading' : String(perm.hasPermission))}</Text>
    </>
  );
};

const App = () => {
  const [jiraResult, setJiraResult] = useState('loading...');
  const [confResult, setConfResult] = useState('waiting...');
  const [echoResult, setEchoResult] = useState('waiting...');

  // Test requestJira on mount (via resolver that calls @forge/api)
  useEffect(() => {
    (async () => {
      try {
        const res = await invoke('getJiraData');
        setJiraResult(`jira:${JSON.stringify(res)}`);
      } catch (err: any) {
        setJiraResult(`jira-error:${err.message}`);
      }
    })();
  }, []);

  return (
    <Stack>
      <Text>jira-result:{jiraResult}</Text>
      <Text>conf-result:{confResult}</Text>
      <Text>echo-result:{echoResult}</Text>
      <Greeting />
      <HostState />
      <Button
        onClick={async () => {
          try {
            const res = await invoke('getConfluenceData');
            setConfResult(`confluence:${JSON.stringify(res)}`);
          } catch (err: any) {
            setConfResult(`confluence-error:${err.message}`);
          }
        }}
      >Test Confluence</Button>
      <Button
        onClick={async () => {
          try {
            const res = await invoke('echo', { message: 'hello from uikit' });
            setEchoResult(`echo:${JSON.stringify(res)}`);
          } catch (err: any) {
            setEchoResult(`echo-error:${err.message}`);
          }
        }}
      >Test Echo</Button>
    </Stack>
  );
};

ForgeReconciler.render(<I18nProvider><App /></I18nProvider>);
