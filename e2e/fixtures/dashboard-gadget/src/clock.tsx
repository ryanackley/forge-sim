import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Stack, Text, useProductContext } from '@forge/react';
import { events } from '@forge/bridge';

// A gadget on Jira's default refresh: Jira reloads it, so the context it
// shows after a refresh is a fresh one.
const Clock = () => {
  const context = useProductContext();
  const [refreshes, setRefreshes] = useState<unknown[]>([]);
  useEffect(() => {
    const subscription = events.on('JIRA_DASHBOARD_GADGET_REFRESH', (payload) => {
      setRefreshes((seen) => [...seen, payload]);
    });
    return () => {
      subscription.then(({ unsubscribe }) => unsubscribe());
    };
  }, []);
  if (!context) return <Text>loading</Text>;
  const extension = context.extension as Record<string, any>;
  return (
    <Stack>
      <Text>{`moduleKey:${context.moduleKey}`}</Text>
      <Text>{`entryPoint:${String(extension.entryPoint)}`}</Text>
      <Text>{`config:${JSON.stringify(extension.gadgetConfiguration)}`}</Text>
      <Text>{`refreshes:${JSON.stringify(refreshes)}`}</Text>
    </Stack>
  );
};

ForgeReconciler.render(<Clock />);
