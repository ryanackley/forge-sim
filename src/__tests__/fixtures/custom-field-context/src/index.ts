import Resolver from '@forge/resolver';

const resolver = new Resolver();

// What the resolver is told about the module that invoked it.
resolver.define('whoami', ({ context }) => ({ moduleKey: context.moduleKey }));

export const handler = resolver.getDefinitions();
