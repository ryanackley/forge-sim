/**
 * Persistence layer for forge-sim.
 *
 * Saves simulator state on shutdown and restores on startup.
 * State is stored in the app's .forge-sim/state/ directory:
 *   - entities.json     — KVS + Custom Entities + Secrets, with timestamps
 *   - object-store.json — Object Store objects (blobs base64-encoded) and
 *                         unexpired pre-signed URL tokens
 *   - web-triggers.json — web trigger URL ids (the host derives from the app id)
 *   - sql.dump          — MySQL dump (hand-rolled via sql-dump.ts — pure JS, no binary needed)
 *
 * A save writes what the stores hold NOW, an empty store included: "Once
 * stored, data will persist until deleted or updated by your app"
 * (storage-reference/kvs), so a delete must survive a restart as surely as
 * a write. A database with no tables removes the dump, since every table
 * was dropped.
 *
 * SQL restore replays the dump statement by statement over a connection
 * as the server starts (`SimulatedForgeSQL.restoreFromFile`), so a failing
 * statement fails the boot with the statement and the database's error in
 * hand instead of leaving a silently partial schema. loadState starts the
 * SQL server when a dump exists, so the replay is done before deploy runs
 * the app's migrations.
 *
 * Usage:
 *   await saveState(sim, stateDir);   // on shutdown
 *   await loadState(sim, stateDir);   // on startup, BEFORE deploy
 */

import { readFile, access } from 'node:fs/promises';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { ForgeSimulator } from './simulator.js';
import { dumpDatabase } from './sql-dump.js';

const ENTITY_FILE = 'entities.json';
const OBJECT_STORE_FILE = 'object-store.json';
const WEB_TRIGGER_FILE = 'web-triggers.json';
const SQL_FILE = 'sql.dump';
const LOCK_FILE = 'dev.lock';
const STATE_FILES = [ENTITY_FILE, OBJECT_STORE_FILE, WEB_TRIGGER_FILE, SQL_FILE];

/**
 * State-writer lock.
 *
 * Multiple `forge-sim dev` instances against the same app dir each run their
 * own in-memory simulator but share ONE state directory. Without coordination,
 * every instance autosaves every 30s and the last writer wins — a stale
 * orphaned instance can silently clobber state written by the instance the
 * user is actually using.
 *
 * Policy: the NEWEST instance owns persistence. claimStateLock() always takes
 * the lock (stealing from any prior holder, alive or dead); before every save,
 * the caller checks ownsStateLock() and skips the write if another instance
 * has since claimed it. Orphans therefore stop persisting on their next
 * autosave tick instead of corrupting fresh state.
 */

interface StateLock {
  pid: number;
  startedAt: string;
}

/**
 * Claim the state-writer lock for this process.
 * Returns the previous holder's info if the lock was stolen from a live process.
 */
export function claimStateLock(stateDir: string): StateLock | null {
  mkdirSync(stateDir, { recursive: true });
  const lockPath = join(stateDir, LOCK_FILE);
  let previous: StateLock | null = null;
  try {
    const raw = readFileSync(lockPath, 'utf-8');
    const parsed = JSON.parse(raw) as StateLock;
    if (
      typeof parsed?.pid === 'number' &&
      parsed.pid !== process.pid &&
      isProcessAlive(parsed.pid)
    ) {
      previous = parsed;
    }
  } catch {
    // No lock or unreadable — nothing to report.
  }
  writeFileSync(
    lockPath,
    JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }, null, 2),
  );
  return previous;
}

/** True if this process still owns the state-writer lock. */
export function ownsStateLock(stateDir: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(join(stateDir, LOCK_FILE), 'utf-8')) as StateLock;
    return parsed?.pid === process.pid;
  } catch {
    // Lock file missing/corrupt — claim-on-boot is required, so treat as not owned.
    return false;
  }
}

/** Release the lock if (and only if) this process owns it. */
export function releaseStateLock(stateDir: string): void {
  try {
    if (ownsStateLock(stateDir)) rmSync(join(stateDir, LOCK_FILE), { force: true });
  } catch {
    // Best effort — a leftover lock is harmless (next boot steals it).
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // EPERM means it exists but we can't signal it — still alive.
    return err?.code === 'EPERM';
  }
}

/**
 * Save simulator state to disk.
 * Wraps the SQL dump with USE + SET foreign_key_checks for safe restore.
 *
 * Succeeds silently by default — the periodic autosave should not spam the
 * dev-server terminal. Errors are always logged. Pass `{ verbose: true }`
 * (e.g. on shutdown) to log a one-line summary of what was persisted.
 */
export async function saveState(
  sim: ForgeSimulator,
  stateDir: string,
  opts: { verbose?: boolean } = {},
): Promise<void> {
  const { verbose = false } = opts;

  // Use sync writes — this runs during SIGINT cleanup and async writes
  // can get lost if process.exit() fires before the event loop drains
  mkdirSync(stateDir, { recursive: true });

  // ── Persistent KVS state (plain KVS + Custom Entities + Secrets) ─────
  const dump = sim.kvs.dumpAll();
  const kvsCount = dump.kvs?.length ?? 0;
  const entityCount = dump.entities?.length ?? 0;
  const secretCount = dump.secrets?.length ?? 0;

  try {
    writeFileSync(join(stateDir, ENTITY_FILE), JSON.stringify(dump, null, 2));
    if (verbose) {
      const parts: string[] = [];
      if (kvsCount > 0) parts.push(`${kvsCount} KVS`);
      if (entityCount > 0) parts.push(`${entityCount} entities`);
      if (secretCount > 0) parts.push(`${secretCount} secrets`);
      console.log(`  💾 Saved ${parts.length ? parts.join(', ') : 'KVS state (empty)'}`);
    }
  } catch (err: any) {
    console.error(`  ⚠️  Failed to save KVS state: ${err.message}`);
  }

  // ── Object Store ─────────────────────────────────────────────────────
  const osDump = sim.objectStore.dumpAll();
  try {
    writeFileSync(join(stateDir, OBJECT_STORE_FILE), JSON.stringify(osDump, null, 2));
    if (verbose && osDump.objects.length > 0) console.log(`  💾 Saved ${osDump.objects.length} objects`);
  } catch (err: any) {
    console.error(`  ⚠️  Failed to save object store state: ${err.message}`);
  }

  // ── Web trigger URLs ─────────────────────────────────────────────────
  const wtDump = sim.webTriggerUrls.dumpAll();
  try {
    writeFileSync(join(stateDir, WEB_TRIGGER_FILE), JSON.stringify(wtDump, null, 2));
    if (verbose && wtDump.urls.length > 0) console.log(`  💾 Saved ${wtDump.urls.length} web trigger URLs`);
  } catch (err: any) {
    console.error(`  ⚠️  Failed to save web trigger URLs: ${err.message}`);
  }

  // ── SQL ──────────────────────────────────────────────────────────────
  // A database that never started this session was never touched: the
  // dump on disk is still its state.
  const connConfig = sim.sql.getConnectionConfig();
  if (sim.sql.isRunning && connConfig) {
    try {
      const rawDump = await dumpDatabase({
        host: connConfig.host,
        port: connConfig.port,
        user: connConfig.user,
        database: connConfig.database,
      });

      if (rawDump.trim().length > 0) {
        writeFileSync(join(stateDir, SQL_FILE), rawDump);
        if (verbose) console.log(`  💾 Saved SQL dump (${describeSqlObjects(rawDump)})`);
      } else {
        // Every table was dropped: a stale dump would bring them back.
        rmSync(join(stateDir, SQL_FILE), { force: true });
        if (verbose) console.log(`  💾 Saved SQL state (no tables)`);
      }
    } catch (err: any) {
      console.error(`  ⚠️  Failed to save SQL state: ${err.message}`);
    }
  }
}

/**
 * Restore simulator state from disk (KVS + entities + secrets, objects and
 * pre-signed tokens, web trigger URL ids). Returns true when a state file
 * was read, whether or not it held anything.
 *
 * Call it BEFORE deploy: a deploy fires the scheduled triggers, and on Forge
 * those run against the installation's stored data, not an empty store.
 * When a `sql.dump` exists the SQL server is started here and the dump
 * replayed into it; a statement that fails throws a `SqlRestoreError`
 * (the server is stopped again), so a boot never continues on a partial
 * schema.
 */
export async function loadState(sim: ForgeSimulator, stateDir: string): Promise<boolean> {
  let restored = false;

  // ── Persistent KVS state (entities.json) ─────────────────────────────
  const entityPath = join(stateDir, ENTITY_FILE);
  try {
    await access(entityPath);
    const raw = await readFile(entityPath, 'utf-8');
    const dump = JSON.parse(raw);
    const kvsCount = dump.kvs?.length ?? 0;
    const entityCount = dump.entities?.length ?? 0;
    const secretCount = dump.secrets?.length ?? 0;

    sim.kvs.restoreAll(dump);
    restored = true;
    const parts: string[] = [];
    if (kvsCount > 0) parts.push(`${kvsCount} KVS`);
    if (entityCount > 0) parts.push(`${entityCount} entities`);
    if (secretCount > 0) parts.push(`${secretCount} secrets`);
    if (parts.length > 0) console.log(`  📂 Restored ${parts.join(', ')}`);
  } catch {
    // No entities.json — fresh install, nothing to restore.
  }

  // ── Object Store (object-store.json) ─────────────────────────────────
  const osPath = join(stateDir, OBJECT_STORE_FILE);
  try {
    await access(osPath);
    const raw = await readFile(osPath, 'utf-8');
    const dump = JSON.parse(raw);
    sim.objectStore.restoreAll(dump);
    restored = true;
    if (dump.objects?.length > 0) console.log(`  📂 Restored ${dump.objects.length} objects`);
  } catch {
    // No object-store.json — nothing to restore.
  }

  // ── Web trigger URLs (web-triggers.json) ─────────────────────────────
  const wtPath = join(stateDir, WEB_TRIGGER_FILE);
  try {
    await access(wtPath);
    const raw = await readFile(wtPath, 'utf-8');
    const dump = JSON.parse(raw);
    sim.webTriggerUrls.restoreAll(dump);
    restored = true;
    if (dump.urls?.length > 0) console.log(`  📂 Restored ${dump.urls.length} web trigger URLs`);
  } catch {
    // No web-triggers.json — nothing to restore.
  }

  // ── SQL (sql.dump) ───────────────────────────────────────────────────
  const sqlPath = await getSQLDumpPath(stateDir);
  if (sqlPath) {
    sim.sql.setInitSQLFilePath(sqlPath);
    await sim.sql.start();
    restored = true;
    const summary = sim.sql.restored;
    if (summary) {
      const parts = [`${summary.tables} table${summary.tables === 1 ? '' : 's'}`];
      if (summary.views > 0) parts.push(`${summary.views} view${summary.views === 1 ? '' : 's'}`);
      console.log(`  📂 Restored SQL state (${parts.join(', ')})`);
    }
  }

  return restored;
}

function describeSqlObjects(dump: string): string {
  const tables = (dump.match(/^CREATE TABLE\b/gim) || []).length;
  const views = (dump.match(/^CREATE\b.*\bVIEW\b/gim) || []).length;
  const parts = [`${tables} table${tables === 1 ? '' : 's'}`];
  if (views > 0) parts.push(`${views} view${views === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/**
 * Remove every persisted state file (`forge-sim dev --clean`). The whole
 * directory goes, so nothing from before the clean can come back on a
 * later boot; the writer lock is re-claimed by the caller afterwards.
 */
export function clearState(stateDir: string): void {
  rmSync(stateDir, { recursive: true, force: true });
}

/**
 * Get the SQL dump file path if it exists.
 */
export async function getSQLDumpPath(stateDir: string): Promise<string | undefined> {
  const sqlPath = join(stateDir, SQL_FILE);
  try {
    await access(sqlPath);
    return sqlPath;
  } catch {
    return undefined;
  }
}

/**
 * Check if persisted state exists.
 */
export async function hasPersistedState(stateDir: string): Promise<boolean> {
  for (const file of STATE_FILES) {
    try {
      await access(join(stateDir, file));
      return true;
    } catch {
      // continue
    }
  }
  return false;
}
