import React from 'react';
import ForgeReconciler, { Text, useConfig, useProductContext } from '@forge/react';

// The macro's view: what Confluence hands it as its saved configuration.
const View = () => {
  const context = useProductContext();
  const config = useConfig();
  if (!context) return <Text>loading</Text>;
  return (
    <>
      <Text>{`moduleKey:${context.moduleKey}`}</Text>
      <Text>{`config:${JSON.stringify(config ?? null)}`}</Text>
    </>
  );
};

ForgeReconciler.render(<View />);
