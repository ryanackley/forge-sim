/**
 * What a function receives as its invoke payload.
 *
 * On Forge the frontend and the function are separate processes: the payload
 * crosses between them as JSON, and the function gets a copy of its own. The
 * browser host already sends the payload over a socket as JSON; an in-process
 * invoke has to give the function the same thing, or a resolver that calls
 * `payload.due.toISOString()` passes here and throws on Forge.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimulator, type ForgeSimulator } from '../simulator.js';
import { linkNodeModules } from './helpers/scratch-app.js';

/** How a resolver sees each field: its constructor name, or the JSON type. */
const DESCRIBE = `(payload) => Object.fromEntries(
  Object.entries(payload ?? {}).map(([key, value]) => [
    key,
    value === null ? 'null' : typeof value === 'object' ? value.constructor.name : typeof value,
  ]),
)`;

describe('an invoke payload reaches the function as JSON', () => {
  let sim: ForgeSimulator;

  beforeEach(() => {
    sim = createSimulator();
  });

  afterEach(async () => {
    await sim.stop();
  });

  describe('sim.invoke()', () => {
    it('delivers what JSON carries, not the live values', async () => {
      let received: any;
      sim.resolver.define('types', ({ payload }: any) => {
        received = payload;
        return null;
      });

      await sim.invoke('types', {
        due: new Date(0),
        tags: new Map([['a', 1]]),
        missing: undefined,
        ratio: NaN,
        nested: { when: new Date(0) },
        list: [1, undefined],
      });

      expect(received).toEqual({
        due: '1970-01-01T00:00:00.000Z',
        tags: {},
        ratio: null,
        nested: { when: '1970-01-01T00:00:00.000Z' },
        list: [1, null],
      });
      expect('missing' in received).toBe(false);
    });

    it("gives the function its own copy, so it cannot change the caller's object", async () => {
      sim.resolver.define('mutate', ({ payload }: any) => {
        payload.items.push('added by the resolver');
        payload.seen = true;
        return payload.items.length;
      });
      const payload = { items: ['one'] };

      expect(await sim.invoke('mutate', payload)).toBe(2);
      expect(payload).toEqual({ items: ['one'] });
    });

    it('still hands a resolver an empty object when the caller sends no payload', async () => {
      let received: unknown = 'unset';
      sim.resolver.define('none', ({ payload }: any) => {
        received = payload;
        return null;
      });

      await sim.invoke('none');
      expect(received).toEqual({});
    });

    it('rejects a payload JSON cannot carry, naming the function', async () => {
      sim.resolver.define('loop', () => null);
      const payload: Record<string, unknown> = {};
      payload.self = payload;

      await expect(sim.invoke('loop', payload)).rejects.toThrow(/invoke\("loop"\).*JSON/s);
    });
  });

  describe('a rendered UI Kit module', () => {
    let appDir: string;

    beforeEach(async () => {
      appDir = await mkdtemp(join(tmpdir(), 'forge-sim-invoke-wire-'));
      await mkdir(join(appDir, 'src'), { recursive: true });
      await writeFile(join(appDir, 'package.json'), '{}', 'utf8');
      await writeFile(
        join(appDir, 'manifest.yml'),
        `
app:
  id: ari:cloud:ecosystem::app/11111111-2222-3333-4444-555555555555
  runtime:
    name: nodejs22.x
modules:
  jira:issuePanel:
    - key: panel
      title: Panel
      icon: https://example.com/icon.svg
      resource: main
      render: native
      resolver:
        function: resolver
  function:
    - key: resolver
      handler: index.handler
resources:
  - key: main
    path: src/frontend.jsx
permissions:
  scopes: []
`,
        'utf8',
      );
      await writeFile(
        join(appDir, 'src', 'index.js'),
        `import Resolver from '@forge/resolver';
const resolver = new Resolver();
const describe = ${DESCRIBE};
resolver.define('types', ({ payload }) => describe(payload));
export const handler = resolver.getDefinitions();
`,
        'utf8',
      );
      await writeFile(
        join(appDir, 'src', 'frontend.jsx'),
        `import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text } from '@forge/react';
import { invoke } from '@forge/bridge';
const App = () => {
  const [seen, setSeen] = useState('loading');
  useEffect(() => {
    invoke('types', { due: new Date(0), tags: new Map(), missing: undefined, ratio: NaN })
      .then((types) => setSeen(JSON.stringify(types)));
  }, []);
  return <Text>{seen}</Text>;
};
ForgeReconciler.render(<App />);
`,
        'utf8',
      );
      linkNodeModules(appDir);
    });

    afterEach(async () => {
      await rm(appDir, { recursive: true, force: true });
    });

    // The same four values a page under `forge-sim dev` delivers: the browser
    // host sends the payload over its socket as JSON.
    it('delivers what the browser host delivers', async () => {
      await sim.deploy(appDir);
      await sim.ui.render('panel');
      await sim.ui.waitForContent('panel', 'due');

      const text = sim.ui.getTextContent(sim.ui.getForgeDoc('panel')!);
      expect(JSON.parse(text)).toEqual({ due: 'string', tags: 'Object', ratio: 'null' });
    });
  });
});
