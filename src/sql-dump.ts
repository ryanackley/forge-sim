/**
 * Minimal MySQL logical dump — replaces the `mysqldump` npm package.
 *
 * Why not the npm package? It was last published in June 2022 and pins an
 * ancient `mysql2` with known CVEs. We papered over that with an npm
 * `overrides` entry, but overrides only apply at the ROOT of the installing
 * project — they do NOT propagate to consumers. Every `npm install forge-sim`
 * still surfaced 3 criticals (eval 3 finding #3). The only real fix is to
 * not depend on it at all.
 *
 * What this produces (base tables first, then views in dependency order):
 *   DROP TABLE IF EXISTS `t`;
 *   CREATE TABLE `t` (...);            ← verbatim from SHOW CREATE TABLE
 *   INSERT INTO `t` (`a`, `b`) VALUES (...), (...);   ← chunked
 *   DROP VIEW IF EXISTS `v`;
 *   CREATE ... VIEW `v` AS ...;        ← verbatim from SHOW CREATE VIEW
 *
 * File format: one statement per `;` at the end of a line. Every literal is
 * escaped by `mysql.escape`, which turns a raw newline into `\n`, so a line
 * ending in a bare `;` is always a statement boundary and the restore can
 * split the file with `splitDumpStatements` instead of parsing SQL. Lines
 * that start with `-- ` are comments. The restore replays the statements
 * one at a time over a connection (`SimulatedForgeSQL.restoreFromFile`) and
 * names the one that fails; the FK ordering problem is handled there by
 * turning foreign_key_checks off on that connection.
 *
 * Values are read so that they round-trip losslessly:
 * - Temporal columns with `dateStrings: true` — DATETIME/DATE/TIMESTAMP
 *   stay literals, no timezone math.
 * - JSON columns with `jsonStrings: true` — the column's own JSON text is
 *   emitted as a string literal, so a scalar (`"x"`, `42`, `true`, `null`)
 *   is restored as that scalar, not as the unquoted word MySQL would reject
 *   or a JSON null that was really a SQL NULL.
 * - BIGINT with `bigNumberStrings: true` — a value above 2^53 keeps every
 *   digit instead of being rounded through a JS number.
 * - Binary columns (BLOB/BINARY/BIT) come back as Buffers — emitted as
 *   X'<hex>' literals.
 * - Only real generated columns (`VIRTUAL GENERATED` / `STORED GENERATED`)
 *   are left out of the INSERTs. A `DEFAULT CURRENT_TIMESTAMP` column shows
 *   `DEFAULT_GENERATED` in SHOW COLUMNS; it is an ordinary column whose
 *   stored value must be written back, not re-stamped at restore.
 */

import mysql from 'mysql2/promise';

export interface SqlDumpConnection {
  host: string;
  port: number;
  user: string;
  password?: string;
  database: string;
}

/** Rows per INSERT statement — keeps statements well under packet limits. */
const INSERT_CHUNK_SIZE = 100;

/** The first line of every dump this module writes. */
export const DUMP_HEADER = '-- forge-sim SQL dump: one statement per line ending in `;`';

/** Escape a single cell value into a SQL literal. */
export function escapeSqlValue(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (Buffer.isBuffer(value)) {
    return value.length === 0 ? "''" : `X'${value.toString('hex')}'`;
  }
  // A JSON column read without `jsonStrings` arrives parsed; keep the text form.
  if (typeof value === 'object') return mysql.escape(JSON.stringify(value));
  return mysql.escape(value as string | number | boolean | Date);
}

/**
 * Split a dump back into its statements. The inverse of how `dumpDatabase`
 * writes the file: a statement ends at a line whose last character is `;`
 * (literals never contain a raw newline, see the module comment), and
 * comment-only or blank text between statements is dropped.
 */
export function splitDumpStatements(text: string): string[] {
  const statements: string[] = [];
  let current: string[] = [];
  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (current.length === 0 && (line.trim() === '' || line.startsWith('-- '))) continue;
    current.push(line);
    if (line.trimEnd().endsWith(';')) {
      statements.push(current.join('\n'));
      current = [];
    }
  }
  const tail = current.join('\n').trim();
  if (tail.length > 0) statements.push(tail);
  return statements;
}

/**
 * Dump schema + data for every base table, then every view, in the
 * database as executable SQL. Returns '' when the database has no tables
 * and no views.
 */
export async function dumpDatabase(config: SqlDumpConnection): Promise<string> {
  const conn = await mysql.createConnection({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password ?? '',
    database: config.database,
    // Lossless reads: see the module comment.
    dateStrings: true,
    jsonStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
  });

  try {
    const [tableRows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT table_name AS name, table_type AS type FROM information_schema.tables
       WHERE table_schema = ? AND table_type IN ('BASE TABLE', 'VIEW')
       ORDER BY table_name`,
      [config.database],
    );
    const tables = tableRows
      .filter((r) => String(r.type ?? r.TYPE) === 'BASE TABLE')
      .map((r) => String(r.name ?? r.NAME));
    const views = tableRows
      .filter((r) => String(r.type ?? r.TYPE) === 'VIEW')
      .map((r) => String(r.name ?? r.NAME));

    const parts: string[] = [];

    for (const table of tables) {
      // ── Schema ─────────────────────────────────────────────────────────
      const [createRows] = await conn.query<mysql.RowDataPacket[]>(
        `SHOW CREATE TABLE \`${table}\``,
      );
      const createSql = createRows[0]?.['Create Table'];
      if (typeof createSql !== 'string') continue;
      parts.push(`DROP TABLE IF EXISTS \`${table}\`;`);
      parts.push(`${createSql};`);

      // ── Data ───────────────────────────────────────────────────────────
      // Skip generated columns — they can't be inserted into. Only the
      // VIRTUAL/STORED kinds; DEFAULT_GENERATED is a plain column with an
      // expression default (DEFAULT CURRENT_TIMESTAMP) and must be dumped.
      const [colRows] = await conn.query<mysql.RowDataPacket[]>(
        `SHOW COLUMNS FROM \`${table}\``,
      );
      const columns = colRows
        .filter((c) => !/\b(?:VIRTUAL|STORED) GENERATED\b/i.test(String(c.Extra ?? '')))
        .map((c) => String(c.Field));
      if (columns.length === 0) continue;

      const colList = columns.map((c) => `\`${c}\``).join(', ');
      const [dataRows] = await conn.query<mysql.RowDataPacket[]>(
        `SELECT ${colList} FROM \`${table}\``,
      );

      for (let i = 0; i < dataRows.length; i += INSERT_CHUNK_SIZE) {
        const chunk = dataRows.slice(i, i + INSERT_CHUNK_SIZE);
        const values = chunk
          .map((r) => `(${columns.map((c) => escapeSqlValue(r[c])).join(', ')})`)
          .join(',\n');
        parts.push(`INSERT INTO \`${table}\` (${colList}) VALUES\n${values};`);
      }
    }

    for (const view of await orderViews(conn, config.database, views)) {
      const [createRows] = await conn.query<mysql.RowDataPacket[]>(
        `SHOW CREATE VIEW \`${view}\``,
      );
      const createSql = createRows[0]?.['Create View'];
      if (typeof createSql !== 'string') continue;
      parts.push(`DROP VIEW IF EXISTS \`${view}\`;`);
      parts.push(`${createSql};`);
    }

    return parts.length === 0 ? '' : [DUMP_HEADER, ...parts].join('\n');
  } finally {
    await conn.end();
  }
}

/**
 * Views in dependency order: a view that selects from another view comes
 * after it. `information_schema.view_table_usage` lists what each view
 * reads; a cycle (impossible in MySQL) or a view over a dropped table just
 * falls through in name order.
 */
async function orderViews(
  conn: mysql.Connection,
  database: string,
  views: string[],
): Promise<string[]> {
  if (views.length < 2) return views;
  const [usageRows] = await conn.query<mysql.RowDataPacket[]>(
    `SELECT view_name AS v, table_name AS t FROM information_schema.view_table_usage
     WHERE view_schema = ? AND table_schema = ?`,
    [database, database],
  );
  const viewSet = new Set(views);
  const deps = new Map<string, Set<string>>(views.map((v) => [v, new Set()]));
  for (const row of usageRows) {
    const v = String(row.v ?? row.V);
    const t = String(row.t ?? row.T);
    if (viewSet.has(v) && viewSet.has(t) && v !== t) deps.get(v)!.add(t);
  }
  const ordered: string[] = [];
  const done = new Set<string>();
  let remaining = views.slice();
  while (remaining.length > 0) {
    const ready = remaining.filter((v) => [...deps.get(v)!].every((d) => done.has(d)));
    const batch = ready.length > 0 ? ready : remaining;
    for (const v of batch) { ordered.push(v); done.add(v); }
    remaining = remaining.filter((v) => !done.has(v));
  }
  return ordered;
}
