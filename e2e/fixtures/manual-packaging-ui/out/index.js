// Manual-packaged backend: plain CJS that requires the real @forge/resolver
// from out/node_modules, which the spec links before it starts the server.
// tsc-compiled app code reads the default export off the CJS namespace.
const Resolver = require('@forge/resolver').default;

const resolver = new Resolver();
resolver.define('getText', ({ payload }) => `from-manual-backend:${payload.from}`);

exports.handler = resolver.getDefinitions();
