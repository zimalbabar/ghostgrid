import sqlite3
import logging
import time
from contextlib import contextmanager

logger = logging.getLogger(__name__)


def now_ms():
    return time.time_ns() // 1_000_000


class Store:
    def __init__(self, path):
        self.path = path
        with self.connect() as db:
            db.executescript("""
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
            """)

            db.execute("BEGIN IMMEDIATE")
            columns = {row["name"] for row in db.execute("PRAGMA table_info(monitors)")}
            if "google_check_name" not in columns:
                db.execute("ALTER TABLE monitors ADD COLUMN google_check_name TEXT")

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def record_check(self, monitor_id, result):
        now = now_ms()
        incident_event = None
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            monitor = db.execute("SELECT * FROM monitors WHERE id = ?", (monitor_id,)).fetchone()
            if monitor is None:
                return
            successes = monitor["successes"] + 1 if result["ok"] else 0
            failures = 0 if result["ok"] else monitor["failures"] + 1
            state = monitor["state"]
            if successes >= 2:
                state = "healthy"
            if failures >= 2:
                state = "down"
            if state == "down" and monitor["state"] != "down":
                db.execute("INSERT INTO incidents(monitor_id, opened_at, evidence) VALUES (?, ?, ?)",
                           (monitor_id, now, result["error"] or f'HTTP {result["code"]}'))
                incident_id = db.execute("SELECT last_insert_rowid()").fetchone()[0]
                incident_event = (incident_id, True)
            if state == "healthy" and monitor["state"] == "down":
                incident = db.execute("SELECT id FROM incidents WHERE monitor_id = ? AND closed_at IS NULL",
                                      (monitor_id,)).fetchone()
                db.execute("UPDATE incidents SET closed_at = ? WHERE monitor_id = ? AND closed_at IS NULL",
                           (now, monitor_id))
                if incident:
                    incident_event = (incident["id"], False)
            db.execute("""UPDATE monitors SET state = ?, successes = ?, failures = ?, checked_at = ?,
                          http_code = ?, latency = ?, error = ?, next_check = ? WHERE id = ?""",
                       (state, successes, failures, now, result["code"], result["latency"],
                        result["error"], now + 30_000, monitor_id))
        if incident_event:
            incident_id, opened = incident_event
            try:
                with self.connect() as db:
                    incident = db.execute("""SELECT i.id, i.monitor_id, m.account_id, m.name,
                                             i.opened_at, i.closed_at, i.evidence
                                             FROM incidents i JOIN monitors m ON m.id = i.monitor_id
                                             WHERE i.id = ?""", (incident_id,)).fetchone()
                from .google_services import save_incident

                if incident:
                    save_incident(dict(incident), opened)
            except Exception as error:
                logger.warning("Firebase incident sync failed (%s)", type(error).__name__)
