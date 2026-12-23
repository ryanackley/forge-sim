import React from 'react';
import ForgeReconciler, { Button, Stack, Text, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';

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

// The edit entry point: the same context print, and submit buttons the way
// a CustomFieldEdit's onSubmit would call view.submit(value).
const Edit = () => {
  const context = useProductContext();
  if (!context) return <Text>loading</Text>;
  return (
    <Stack>
      <Placement context={context} />
      <Button onClick={() => view.submit(77)}>Save 77</Button>
      <Button onClick={() => view.submit(5)}>Save 5</Button>
    </Stack>
  );
};

ForgeReconciler.render(<Edit />);
