import React from 'react';
import ForgeReconciler, { Button, Stack, Text, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';

// The config resource: submits the way the macro config API documents,
// `view.submit({ config, body?, keepEditing? })`.
const Config = () => {
  const context = useProductContext();
  if (!context) return <Text>loading</Text>;
  return (
    <Stack>
      <Text>{`moduleKey:${context.moduleKey}`}</Text>
      <Text>{`config:${JSON.stringify(context.extension?.config ?? null)}`}</Text>
      <Button onClick={() => view.submit({ config: { question: 'Lunch?', options: 2 }, keepEditing: false })}>Save A</Button>
      <Button onClick={() => view.submit({ config: { question: 'Dinner?' } })}>Save B</Button>
    </Stack>
  );
};

ForgeReconciler.render(<Config />);
