import { DatabaseSync } from 'node:sqlite';

export function openStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS monitors (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL,
      url TEXT NOT NULL, created_at INTEGER NOT NULL, next_check INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'pending', successes INTEGER NOT NULL DEFAULT 0,
      failures INTEGER NOT NULL DEFAULT 0, checked_at INTEGER, http_code INTEGER, latency INTEGER, error TEXT
    );
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY, monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
      opened_at INTEGER NOT NULL, closed_at INTEGER, evidence TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_open_incident ON incidents(monitor_id) WHERE closed_at IS NULL;
    CREATE INDEX IF NOT EXISTS next_monitor_check ON monitors(next_check);
  `);
  return db;
}

export function recordCheck(db, id, result, now) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const monitor = db.prepare('SELECT state, successes, failures FROM monitors WHERE id = ?').get(id);
    if (monitor) {
      const successes = result.ok ? monitor.successes + 1 : 0;
      const failures = result.ok ? 0 : monitor.failures + 1;
      let state = monitor.state;
      if (successes >= 2) state = 'healthy';
      if (failures >= 2) state = 'down';
      if (state === 'down' && monitor.state !== 'down') {
        db.prepare('INSERT INTO incidents(monitor_id, opened_at, evidence) VALUES (?, ?, ?)')
          .run(id, now, result.error ?? 'HTTP ' + result.code);
      }
      if (state === 'healthy' && monitor.state === 'down') {
        db.prepare('UPDATE incidents SET closed_at = ? WHERE monitor_id = ? AND closed_at IS NULL').run(now, id);
      }
      db.prepare(`UPDATE monitors SET state = ?, successes = ?, failures = ?, checked_at = ?,
        http_code = ?, latency = ?, error = ?, next_check = ? WHERE id = ?`)
        .run(state, successes, failures, now, result.code, result.latency, result.error, now + 30_000, id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
