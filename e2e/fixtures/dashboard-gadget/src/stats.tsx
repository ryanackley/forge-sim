import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Stack, Text, useProductContext } from '@forge/react';
import { events, view } from '@forge/bridge';

// The view: what Jira hands a gadget, and every refresh event it receives
// (the manifest sets `refreshable: false`, so refreshing is the app's job).
const View = ({ extension }: { extension: Record<string, any> }) => {
  const [refreshes, setRefreshes] = useState<unknown[]>([]);
  useEffect(() => {
    const subscription = events.on('JIRA_DASHBOARD_GADGET_REFRESH', (payload) => {
      setRefreshes((seen) => [...seen, payload]);
    });
    return () => {
      subscription.then(({ unsubscribe }) => unsubscribe());
    };
  }, []);
  return (
    <Stack>
      <Text>mode:view</Text>
      <Text>{`entryPoint:${String(extension.entryPoint)}`}</Text>
      <Text>{`config:${JSON.stringify(extension.gadgetConfiguration)}`}</Text>
      <Text>{`ids:${extension.dashboard?.id}/${extension.gadget?.id}`}</Text>
      <Text>{`refreshes:${JSON.stringify(refreshes)}`}</Text>
    </Stack>
  );
};

// The edit view submits the configuration the way the reference page shows:
// the fields themselves, with the auto-refresh interval among them.
const Edit = ({ extension }: { extension: Record<string, any> }) => (
  <Stack>
    <Text>mode:edit</Text>
    <Text>{`entryPoint:${String(extension.entryPoint)}`}</Text>
    <Text>{`config:${JSON.stringify(extension.gadgetConfiguration)}`}</Text>
    <Button onClick={() => view.submit({ jql: 'project = X', refresh: 15 })}>Save</Button>
    <Button onClick={() => view.submit({ jql: 'project = Y', refresh: 0 })}>Save bad refresh</Button>
  </Stack>
);

const App = () => {
  const context = useProductContext();
  if (!context) return <Text>loading</Text>;
  const extension = context.extension as Record<string, any>;
  return (
    <>
      <Text>{`moduleKey:${context.moduleKey}`}</Text>
      {extension.entryPoint === 'edit' ? <Edit extension={extension} /> : <View extension={extension} />}
    </>
  );
};

ForgeReconciler.render(<App />);
