import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Stack, Text, usePermissions, useTheme } from '@forge/react';
import { checkPermissions } from '@forge/bridge';

// Each line is what the REAL packages answer from view.getContext():
// usePermissions / checkPermissions read context.permissions, useTheme reads
// context.theme and then FORGE_CORE_THEME_CHANGED. The requirement objects
// are module constants: the hook re-checks whenever its argument identity
// changes.
const DECLARED = {
  scopes: ['read:jira-work'],
  external: {
    fetch: { backend: ['https://api.example.com/v1/items'] },
    images: ['https://images.example.com/logo.png'],
  },
};
const UNDECLARED = {
  scopes: ['write:jira-work'],
  external: { fetch: { backend: ['https://other.example.net'] } },
};

type Result = ReturnType<typeof usePermissions>;
const fmt = (p: Result) =>
  p.isLoading ? 'loading' : p.error ? 'error:' + p.error.message : `${p.hasPermission}:${JSON.stringify(p.missingPermissions)}`;

const App = () => {
  const declared = usePermissions(DECLARED);
  const undeclared = usePermissions(UNDECLARED);
  const theme = useTheme();
  const [checked, setChecked] = useState('pending');

  useEffect(() => {
    checkPermissions({ scopes: ['storage:app'] }).then(
      (r) => setChecked(JSON.stringify(r)),
      (e) => setChecked('error:' + e.message),
    );
  }, []);

  return (
    <Stack>
      <Text>{'declared:' + fmt(declared)}</Text>
      <Text>{'undeclared:' + fmt(undeclared)}</Text>
      <Text>{'theme:' + (theme ? theme.colorMode : 'null')}</Text>
      <Text>{'check:' + checked}</Text>
    </Stack>
  );
};

ForgeReconciler.render(<App />);
