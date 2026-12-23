/**
 * Tests for state persistence — save on shutdown, restore on startup.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSimulator, ForgeSimulator } from '../simulator.js';
import { saveState, loadState, hasPersistedState, getSQLDumpPath, clearState, claimStateLock, ownsStateLock, releaseStateLock } from '../persistence.js';
import { existsSync } from 'node:fs';

describe('Persistence', () => {
  let sim: ForgeSimulator;
  let stateDir: string;

  beforeEach(async () => {
    sim = createSimulator();
    stateDir = await mkdtemp(join(tmpdir(), 'forge-sim-persist-'));
  });

  afterEach(async () => {
    await rm(stateDir, { recursive: true, force: true });
  });

  // ── KVS Persistence ────────────────────────────────────────────────

  describe('KVS', () => {
    it('saves and restores KVS state', async () => {
      // Populate KVS
      await sim.kvs.set('key1', 'value1');
      await sim.kvs.set('key2', { nested: true, count: 42 });
      await sim.kvs.set('key3', [1, 2, 3]);

      // Save
      await saveState(sim, stateDir);

      // entities.json is the single source of truth — plain KVS lives in
      // dump.kvs[] alongside entities and secrets.
      const raw = await readFile(join(stateDir, 'entities.json'), 'utf-8');
      const saved = JSON.parse(raw);
      const byKey = Object.fromEntries(
        (saved.kvs ?? []).map((e: { key: string; value: unknown }) => [e.key, e.value]),
      );
      expect(byKey.key1).toBe('value1');
      expect(byKey.key2).toEqual({ nested: true, count: 42 });
      expect(byKey.key3).toEqual([1, 2, 3]);

      // Create fresh simulator and restore
      const sim2 = createSimulator();
      await loadState(sim2, stateDir);

      expect(await sim2.kvs.get('key1')).toBe('value1');
      expect(await sim2.kvs.get('key2')).toEqual({ nested: true, count: 42 });
      expect(await sim2.kvs.get('key3')).toEqual([1, 2, 3]);
    });

    it('writes the empty state, so a delete survives a restart', async () => {
      await sim.kvs.set('key1', 'value1');
      await saveState(sim, stateDir);

      // The next session deletes the key and exits: the file must say so.
      await sim.kvs.delete('key1');
      await saveState(sim, stateDir);
      const saved = JSON.parse(await readFile(join(stateDir, 'entities.json'), 'utf-8'));
      expect(saved.kvs).toEqual([]);

      const sim2 = createSimulator();
      expect(await loadState(sim2, stateDir)).toBe(true);
      expect(await sim2.kvs.get('key1')).toBeUndefined();
    });

    it('handles missing state dir gracefully', async () => {
      const result = await loadState(sim, join(stateDir, 'nonexistent'));
      expect(result).toBe(false);
    });

    it('merges into existing KVS state', async () => {
      await sim.kvs.set('existing', 'stays');
      await sim.kvs.set('overwrite', 'old');

      // Save a different sim's state
      const sim2 = createSimulator();
      await sim2.kvs.set('overwrite', 'new');
      await sim2.kvs.set('added', 'fresh');
      await saveState(sim2, stateDir);

      // Restore into sim (which has 'existing')
      await loadState(sim, stateDir);

      expect(await sim.kvs.get('existing')).toBe('stays');
      expect(await sim.kvs.get('overwrite')).toBe('new');
      expect(await sim.kvs.get('added')).toBe('fresh');
    });
  });

  // ── SQL Persistence ─────────────────────────────────────────────────

  describe('SQL', () => {
    it('saves and restores SQL tables and data', async () => {
      // Start SQL and create a table with data
      await sim.sql.start();
      await sim.sql.executeMultiStatement(`
        CREATE TABLE users (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          email VARCHAR(255)
        );
        INSERT INTO users (name, email) VALUES ('Alice', 'alice@test.com');
        INSERT INTO users (name, email) VALUES ('Bob', 'bob@test.com');
      `);

      // Save
      await saveState(sim, stateDir);

      // Verify dump file exists
      const dump = await readFile(join(stateDir, 'sql.dump'), 'utf-8');
      expect(dump).toContain('CREATE TABLE');
      expect(dump).toContain('users');

      // Create fresh simulator — set initSQLFilePath BEFORE start (like dev-command does)
      const sim2 = createSimulator();
      const sqlDumpPath = await getSQLDumpPath(stateDir);
      expect(sqlDumpPath).toBeDefined();
      sim2.sql.setInitSQLFilePath(sqlDumpPath!);
      await sim2.sql.start();

      // Query restored data — tables restored during MySQL boot
      const rows = await sim2.sql.query<{ id: number; name: string; email: string }>('SELECT * FROM users ORDER BY id');
      expect(rows).toHaveLength(2);
      expect(rows[0].name).toBe('Alice');
      expect(rows[1].name).toBe('Bob');

      await sim2.sql.stop();
    }, 60_000);

    it('dropping every table removes the dump, so they do not return', async () => {
      await sim.sql.start();
      await sim.sql.executeMultiStatement(`CREATE TABLE t (id INT PRIMARY KEY); INSERT INTO t VALUES (1);`);
      await saveState(sim, stateDir);
      expect(await getSQLDumpPath(stateDir)).toBeDefined();

      await sim.sql.executeMultiStatement(`DROP TABLE t;`);
      await saveState(sim, stateDir);
      expect(await getSQLDumpPath(stateDir)).toBeUndefined();
      await sim.sql.stop();
    }, 60_000);

    it('handles foreign key constraints on restore', async () => {
      await sim.sql.start();
      await sim.sql.executeMultiStatement(`
        CREATE TABLE departments (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(255) NOT NULL
        );
        CREATE TABLE employees (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          dept_id INT,
          FOREIGN KEY (dept_id) REFERENCES departments(id)
        );
        INSERT INTO departments (name) VALUES ('Engineering');
        INSERT INTO employees (name, dept_id) VALUES ('Alice', 1);
      `);

      // Save (dump will have DROP TABLE in arbitrary order)
      await saveState(sim, stateDir);

      // The dump carries no USE / foreign_key_checks wrapper: the restore
      // connection turns FK checks off itself, so the order of the tables
      // in the file does not matter.
      const dump = await readFile(join(stateDir, 'sql.dump'), 'utf-8');
      expect(dump).not.toContain('foreign_key_checks');
      expect(dump).not.toContain('USE forge_app');

      // Restore into fresh sim — should not fail on FK ordering
      const sim2 = createSimulator();
      const sqlDumpPath = await getSQLDumpPath(stateDir);
      sim2.sql.setInitSQLFilePath(sqlDumpPath!);
      await sim2.sql.start();

      const rows = await sim2.sql.query<{ name: string }>('SELECT e.name FROM employees e JOIN departments d ON e.dept_id = d.id');
      expect(rows).toHaveLength(1);
      expect(rows[0].name).toBe('Alice');

      await sim2.sql.stop();
    }, 60_000);

    it('restores JSON scalars, BIGINT and DEFAULT CURRENT_TIMESTAMP values losslessly', async () => {
      await sim.sql.start();
      await sim.sql.executeMultiStatement(`
        CREATE TABLE types_t (
          id INT PRIMARY KEY,
          j JSON,
          big BIGINT,
          stamped TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          doubled INT GENERATED ALWAYS AS (id * 2) STORED
        );
        INSERT INTO types_t (id, j, big, stamped) VALUES
          (1, '"scalar"', 9007199254740993, '2026-01-02 03:04:05'),
          (2, 'true', -9223372036854775808, '2026-01-02 03:04:06'),
          (3, 'null', 9223372036854775807, '2026-01-02 03:04:07'),
          (4, NULL, NULL, '2026-01-02 03:04:08'),
          (5, '{"a":[1,2]}', 42, '2026-01-02 03:04:09');
      `);
      await saveState(sim, stateDir);
      const dump = await readFile(join(stateDir, 'sql.dump'), 'utf-8');
      // Stored values, not re-derived ones: the timestamp column is in the
      // INSERT, the generated column is not.
      expect(dump).toMatch(/INSERT INTO `types_t` \(`id`, `j`, `big`, `stamped`\)/);
      expect(dump).toContain('9007199254740993');

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      const rows = await sim2.sql.query<{ id: number; j: unknown; big: unknown; stamped: unknown; doubled: number }>(
        'SELECT id, CAST(j AS CHAR) AS j, CAST(big AS CHAR) AS big, DATE_FORMAT(stamped, \'%Y-%m-%d %H:%i:%s\') AS stamped, doubled FROM types_t ORDER BY id',
      );
      expect(rows.map((r) => [r.id, r.j, r.big, r.stamped, r.doubled])).toEqual([
        [1, '"scalar"', '9007199254740993', '2026-01-02 03:04:05', 2],
        [2, 'true', '-9223372036854775808', '2026-01-02 03:04:06', 4],
        [3, 'null', '9223372036854775807', '2026-01-02 03:04:07', 6],
        [4, null, null, '2026-01-02 03:04:08', 8],
        [5, '{"a": [1, 2]}', '42', '2026-01-02 03:04:09', 10],
      ]);
      await sim2.sql.stop();
    }, 60_000);

    it('dumps and restores views after the tables they read, in dependency order', async () => {
      await sim.sql.start();
      await sim.sql.executeMultiStatement(`
        CREATE TABLE items (id INT PRIMARY KEY, name VARCHAR(20));
        INSERT INTO items VALUES (1, 'one'), (2, 'two');
        CREATE VIEW item_ids AS SELECT id FROM items;
      `);
      // A view over a view, named so that name order would put it first.
      await sim.sql.query('CREATE VIEW a_even_ids AS SELECT id FROM item_ids WHERE id % 2 = 0');
      await saveState(sim, stateDir);
      const dump = await readFile(join(stateDir, 'sql.dump'), 'utf-8');
      expect(dump).toContain('DROP VIEW IF EXISTS `item_ids`;');
      expect(dump.indexOf('CREATE TABLE `items`')).toBeLessThan(dump.indexOf('VIEW `item_ids`'));
      expect(dump.indexOf('VIEW `item_ids`')).toBeLessThan(dump.indexOf('VIEW `a_even_ids`'));

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      expect(sim2.sql.restored).toMatchObject({ tables: 1, views: 2 });
      expect(await sim2.sql.query('SELECT id FROM a_even_ids')).toEqual([{ id: 2 }]);
      await sim2.sql.stop();
    }, 60_000);

    it('a statement that fails on replay fails the restore, names the statement, and stops the server', async () => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(stateDir, 'sql.dump'), [
        '-- forge-sim SQL dump: one statement per line ending in `;`',
        'DROP TABLE IF EXISTS `a`;',
        'CREATE TABLE `a` (`id` int NOT NULL, PRIMARY KEY (`id`));',
        'INSERT INTO `a` (`id`) VALUES (1);',
        'INSERT INTO `nope` (`id`) VALUES (1);',
        'CREATE TABLE `b` (`id` int NOT NULL, PRIMARY KEY (`id`));',
        '',
      ].join('\n'));

      const sim2 = createSimulator();
      let error: any;
      try {
        await loadState(sim2, stateDir);
      } catch (err) {
        error = err;
      }
      expect(error?.name).toBe('SqlRestoreError');
      expect(error.message).toContain('statement 4 of 5');
      expect(error.message).toContain('sql.dump');
      expect(error.message).toContain("ER_NO_SUCH_TABLE: Table 'forge_app.nope' doesn't exist");
      expect(error.message).toContain('INSERT INTO `nope` (`id`) VALUES (1);');
      expect(error.statementIndex).toBe(3);
      expect(error.debug?.code).toBe('ER_NO_SUCH_TABLE');
      // Nothing half-restored is reachable.
      expect(sim2.sql.isRunning).toBe(false);
      expect(sim2.sql.restored).toBeNull();
    }, 60_000);

    it('replays a dump written before the header and wrapper changed', async () => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(stateDir, 'sql.dump'), [
        'USE forge_app;',
        'SET foreign_key_checks = 0;',
        'DROP TABLE IF EXISTS `old`;',
        'CREATE TABLE `old` (',
        '  `id` int NOT NULL,',
        '  PRIMARY KEY (`id`)',
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;',
        'INSERT INTO `old` (`id`) VALUES',
        '(1),',
        '(2);',
        'SET foreign_key_checks = 1;',
      ].join('\n'));
      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      expect(await sim2.sql.query('SELECT id FROM old ORDER BY id')).toEqual([{ id: 1 }, { id: 2 }]);
      await sim2.sql.stop();
    }, 60_000);

    afterAll(async () => {
      await sim.sql.stop();
    }, 30_000);
  });

  // ── Entity Store Persistence ────────────────────────────────────────

  describe('Entity Store', () => {
    it('saves and restores Custom Entities', async () => {
      // Populate entity store via handleRequest (simulates __forge_fetch__)
      await sim.entityStore.handleRequest('/api/v1/entity/set', {
        body: JSON.stringify({ entityName: 'Task', key: 'task-1', value: { title: 'Build tests', priority: 'high' } }),
      });
      await sim.entityStore.handleRequest('/api/v1/entity/set', {
        body: JSON.stringify({ entityName: 'Task', key: 'task-2', value: { title: 'Ship feature', priority: 'medium' } }),
      });
      await sim.entityStore.handleRequest('/api/v1/entity/set', {
        body: JSON.stringify({ entityName: 'User', key: 'user-1', value: { name: 'Ryan', role: 'admin' } }),
      });

      // Save
      await saveState(sim, stateDir);

      // Verify file exists
      const raw = await readFile(join(stateDir, 'entities.json'), 'utf-8');
      const saved = JSON.parse(raw);
      expect(saved.entities).toHaveLength(3);

      // Create fresh simulator and restore
      const sim2 = createSimulator();
      await loadState(sim2, stateDir);

      // Verify entities are restored
      const task1 = await sim2.entityStore.handleRequest('/api/v1/entity/get', {
        body: JSON.stringify({ entityName: 'Task', key: 'task-1' }),
      });
      const task1Data = await task1.json();
      expect(task1Data.value).toEqual({ title: 'Build tests', priority: 'high' });

      const user1 = await sim2.entityStore.handleRequest('/api/v1/entity/get', {
        body: JSON.stringify({ entityName: 'User', key: 'user-1' }),
      });
      const user1Data = await user1.json();
      expect(user1Data.value).toEqual({ name: 'Ryan', role: 'admin' });
    });

    it('saves and restores entity-store plain KVS', async () => {
      // Plain KVS through entity store (the __forge_fetch__ path)
      await sim.entityStore.handleRequest('/api/v1/set', {
        body: JSON.stringify({ key: 'config:theme', value: 'dark' }),
      });

      await saveState(sim, stateDir);

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);

      const resp = await sim2.entityStore.handleRequest('/api/v1/get', {
        body: JSON.stringify({ key: 'config:theme' }),
      });
      const data = await resp.json();
      expect(data.value).toBe('dark');
    });

    it('saves and restores secrets', async () => {
      await sim.entityStore.handleRequest('/api/v1/secret/set', {
        body: JSON.stringify({ key: 'api-key', value: 'sk-12345' }),
      });

      await saveState(sim, stateDir);

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);

      const resp = await sim2.entityStore.handleRequest('/api/v1/secret/get', {
        body: JSON.stringify({ key: 'api-key' }),
      });
      const data = await resp.json();
      expect(data.value).toBe('sk-12345');
    });

    it('writes an empty entity store', async () => {
      await saveState(sim, stateDir);
      const saved = JSON.parse(await readFile(join(stateDir, 'entities.json'), 'utf-8'));
      expect(saved.entities ?? []).toEqual([]);
      expect(await hasPersistedState(stateDir)).toBe(true);
    });

    it('hasPersistedState returns true when entities exist', async () => {
      await sim.entityStore.handleRequest('/api/v1/entity/set', {
        body: JSON.stringify({ entityName: 'Foo', key: 'bar', value: 'baz' }),
      });
      await saveState(sim, stateDir);
      expect(await hasPersistedState(stateDir)).toBe(true);
    });
  });

  // ── hasPersistedState ──────────────────────────────────────────────

  // ── Object Store ─────────────────────────────────────────────────────

  describe('Object Store', () => {
    it('is restored when it is the only state, and a delete survives a restart', async () => {
      await sim.objectStore.put('kept', Buffer.from('kept-data'));
      await sim.objectStore.put('gone', Buffer.from('gone-data'));
      await saveState(sim, stateDir);
      expect(await hasPersistedState(stateDir)).toBe(true);

      await sim.objectStore.delete('gone');
      await saveState(sim, stateDir);

      const sim2 = createSimulator();
      expect(await loadState(sim2, stateDir)).toBe(true);
      expect((await sim2.objectStore.download('kept'))?.toString()).toBe('kept-data');
      expect(await sim2.objectStore.get('gone')).toBeUndefined();
      sim2.objectStore.reset();
    });

    it('a pre-signed URL minted before a restart still answers after it', async () => {
      await sim.objectStore.put('blob', Buffer.from('blob-data'));
      const { url } = (await sim.objectStore.createDownloadUrl('blob'))!;
      const token = url.split('/__object-store/')[1];
      await saveState(sim, stateDir);
      sim.objectStore.reset(); // the old process is gone, its server with it

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      // The dev server keeps its origin across restarts; headless, reach the
      // restored token through sim2's own server.
      const fresh = (await sim2.objectStore.createDownloadUrl('blob'))!.url;
      const base = fresh.split('/__object-store/')[0];
      const res = await fetch(`${base}/__object-store/${token}`);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('blob-data');
      sim2.objectStore.reset();
    });
  });

  // ── Web trigger URLs ─────────────────────────────────────────────────

  describe('Web trigger URLs', () => {
    const MANIFEST = (hooks: string[]) => `
modules:
  webtrigger:
${hooks.map((k) => `    - key: ${k}\n      function: fn`).join('\n')}
  function:
    - key: fn
      handler: index.handler
app:
  id: ari:cloud:ecosystem::app/persist-hooks
  runtime:
    name: nodejs22.x
`;

    it('a URL is the same after a restart, and a deleted one stays deleted', async () => {
      await sim.loadManifest(MANIFEST(['hook', 'other']));
      const url = await sim.webTriggerUrls.getUrl('hook');
      const otherUrl = await sim.webTriggerUrls.getUrl('other');
      await sim.webTriggerUrls.deleteUrl(otherUrl);
      await saveState(sim, stateDir);

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      await sim2.loadManifest(MANIFEST(['hook', 'other']));
      expect(await sim2.webTriggerUrls.getUrl('hook')).toBe(url);
      expect(await sim2.webTriggerUrls.queryUrls()).toEqual([{ moduleKey: 'hook', url }]);
      // The stored URL is still the app's to delete.
      await sim2.webTriggerUrls.deleteUrl(url);
      expect(await sim2.webTriggerUrls.queryUrls()).toEqual([]);
    });

    it('the URL host derives from the app id, not from the process', async () => {
      await sim.loadManifest(MANIFEST(['hook']));
      const sim2 = createSimulator();
      await sim2.loadManifest(MANIFEST(['hook']));
      const host = (u: string) => new URL(u).host;
      expect(host(await sim.webTriggerUrls.getUrl('hook'))).toBe(host(await sim2.webTriggerUrls.getUrl('hook')));
      expect(host(await sim.webTriggerUrls.getUrl('hook'))).toMatch(/^[0-9a-f-]{36}\.hello\.atlassian-dev\.net$/);
    });

    it('a restored URL whose module left the manifest is dropped', async () => {
      await sim.loadManifest(MANIFEST(['hook', 'other']));
      await sim.webTriggerUrls.getUrl('other');
      await saveState(sim, stateDir);

      const sim2 = createSimulator();
      await loadState(sim2, stateDir);
      await sim2.loadManifest(MANIFEST(['hook']));
      expect(await sim2.webTriggerUrls.queryUrls()).toEqual([]);
    });
  });

  // ── clearState ───────────────────────────────────────────────────────

  describe('clearState', () => {
    it('removes every state file so nothing comes back on a later boot', async () => {
      await sim.kvs.set('k', 'v');
      await sim.objectStore.put('o', Buffer.from('x'));
      await saveState(sim, stateDir);
      expect(await hasPersistedState(stateDir)).toBe(true);

      clearState(stateDir);
      expect(existsSync(stateDir)).toBe(false);
      expect(await hasPersistedState(stateDir)).toBe(false);
      // A later boot claims the lock again; the directory comes back empty.
      claimStateLock(stateDir);
      expect(await hasPersistedState(stateDir)).toBe(false);
      releaseStateLock(stateDir);
    });
  });

  describe('hasPersistedState', () => {
    it('returns false for empty directory', async () => {
      expect(await hasPersistedState(stateDir)).toBe(false);
    });

    it('returns true when KVS state exists', async () => {
      await sim.kvs.set('test', 'data');
      await saveState(sim, stateDir);
      expect(await hasPersistedState(stateDir)).toBe(true);
    });

    it('returns false for nonexistent directory', async () => {
      expect(await hasPersistedState('/tmp/no-such-dir-12345')).toBe(false);
    });
  });

  // ── State-writer lock ──────────────────────────────────────────────

  describe('state lock', () => {
    it('claims the lock and reports ownership', () => {
      expect(ownsStateLock(stateDir)).toBe(false); // never claimed
      const previous = claimStateLock(stateDir);
      expect(previous).toBeNull();
      expect(ownsStateLock(stateDir)).toBe(true);
    });

    it('reports a live previous holder when stealing', async () => {
      // Simulate another live instance holding the lock (use our own pid
      // spoofed as a different one via a hand-written lock file, pointing at
      // a process guaranteed alive: pid 1).
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        join(stateDir, 'dev.lock'),
        JSON.stringify({ pid: 1, startedAt: new Date().toISOString() }),
      );
      const previous = claimStateLock(stateDir);
      expect(previous?.pid).toBe(1);
      expect(ownsStateLock(stateDir)).toBe(true);
    });

    it('does not report a dead previous holder', async () => {
      const { writeFile } = await import('node:fs/promises');
      // Pid 999999999 is far above macOS/Linux pid ranges — guaranteed dead.
      await writeFile(
        join(stateDir, 'dev.lock'),
        JSON.stringify({ pid: 999999999, startedAt: new Date().toISOString() }),
      );
      const previous = claimStateLock(stateDir);
      expect(previous).toBeNull();
      expect(ownsStateLock(stateDir)).toBe(true);
    });

    it('loses ownership when another instance claims the lock', async () => {
      claimStateLock(stateDir);
      expect(ownsStateLock(stateDir)).toBe(true);
      // A newer instance (different pid) steals the lock.
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        join(stateDir, 'dev.lock'),
        JSON.stringify({ pid: 1, startedAt: new Date().toISOString() }),
      );
      expect(ownsStateLock(stateDir)).toBe(false);
    });

    it('release removes the lock only when owned', async () => {
      claimStateLock(stateDir);
      releaseStateLock(stateDir);
      expect(ownsStateLock(stateDir)).toBe(false);
      await expect(access(join(stateDir, 'dev.lock'))).rejects.toThrow();

      // Foreign lock stays put on release.
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        join(stateDir, 'dev.lock'),
        JSON.stringify({ pid: 1, startedAt: new Date().toISOString() }),
      );
      releaseStateLock(stateDir);
      await expect(access(join(stateDir, 'dev.lock'))).resolves.toBeUndefined();
    });

    it('handles a corrupt lock file by claiming cleanly', async () => {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(join(stateDir, 'dev.lock'), 'not json{{{');
      expect(ownsStateLock(stateDir)).toBe(false);
      const previous = claimStateLock(stateDir);
      expect(previous).toBeNull();
      expect(ownsStateLock(stateDir)).toBe(true);
    });
  });
});
