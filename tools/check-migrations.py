#!/usr/bin/env python3
"""Apply immutable SQL migrations to a throwaway SQLite database and verify checksums."""
import hashlib
import pathlib
import sqlite3
import json

root = pathlib.Path(__file__).resolve().parents[1]
manifest = json.loads((root / 'migrations' / 'checksums.json').read_text())
db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)')
for migration in sorted((root / 'migrations').glob('*.sql')):
    sql = migration.read_text()
    checksum = hashlib.sha256(sql.encode()).hexdigest()
    version = migration.name[:4]
    if manifest.get(migration.name) != checksum:
        raise SystemExit(f'Immutable migration checksum mismatch: {migration.name}')
    previous = db.execute('SELECT checksum FROM schema_migrations WHERE version=?', (version,)).fetchone()
    if previous:
        if previous[0] != checksum:
            raise SystemExit(f'Checksum mismatch for applied migration {migration.name}')
        continue
    db.executescript(sql)
    db.execute('INSERT INTO schema_migrations(version, checksum) VALUES (?, ?)', (version, checksum))
    # Replaying is a no-op because the version/checksum ledger is checked before execution.
    stored = db.execute('SELECT checksum FROM schema_migrations WHERE version=?', (version,)).fetchone()
    if not stored or stored[0] != checksum:
        raise SystemExit(f'Migration ledger verification failed: {migration.name}')
db.commit()
tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
assert 'event_receipts' in tables
print(f'Migration checks passed: {len(list((root / "migrations").glob("*.sql")))} immutable migration(s), isolated in-memory SQLite.')
