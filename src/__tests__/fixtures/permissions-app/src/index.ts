import Resolver from '@forge/resolver';
import { permissions } from '@forge/api';

// The backend half: the real @forge/api answers from the runtime global's
// appContext.permissions, the same object the frontend context carries.
const resolver = new Resolver();

resolver.define('backendPermissions', async () => ({
  declared: permissions.hasScope('read:jira-work'),
  undeclared: permissions.hasScope('write:jira-work'),
  canFetch: permissions.canFetchFrom('backend', 'https://api.example.com/v1/items'),
  cannotFetch: permissions.canFetchFrom('backend', 'https://other.example.net'),
}));

export const handler = resolver.getDefinitions();
