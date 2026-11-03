import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Stack, Text, useProductContext } from '@forge/react';
import { invoke } from '@forge/bridge';

const Placement = ({ context }: { context: any }) => {
  const ext = context.extension ?? {};
  return (
    <>
      <Text>{`moduleKey:${context.moduleKey}`}</Text>
      <Text>{`entryPoint:${ext.entryPoint}`}</Text>
      <Text>{`fieldId:${ext.fieldId}`}</Text>
      <Text>{`fieldType:${ext.fieldType}`}</Text>
      <Text>{`renderContext:${ext.renderContext}`}</Text>
      <Text>{`experience:${ext.experience}`}</Text>
      <Text>{`fieldValue:${JSON.stringify(ext.fieldValue)}`}</Text>
      <Text>{`issue:${ext.issue?.key ?? 'none'}`}</Text>
    </>
  );
};

// The view entry point: prints the context the real hook delivers, and what
// the resolver sees as its moduleKey for the same placement.
const View = () => {
  const context = useProductContext();
  const [resolverModuleKey, setResolverModuleKey] = useState<string | null>(null);
  useEffect(() => {
    invoke('whoami').then((r: any) => setResolverModuleKey(String(r?.moduleKey)));
  }, []);
  if (!context) return <Text>loading</Text>;
  return (
    <Stack>
      <Placement context={context} />
      <Text>{`resolverModuleKey:${resolverModuleKey ?? 'pending'}`}</Text>
    </Stack>
  );
};

ForgeReconciler.render(<View />);
