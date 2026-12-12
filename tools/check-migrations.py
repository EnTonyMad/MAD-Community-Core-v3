#!/usr/bin/env python3
"""Apply immutable SQL migrations to a throwaway SQLite database and verify checksums."""
import hashlib
import pathlib
import sqlite3
import json
import os
import re
import subprocess

root = pathlib.Path(__file__).resolve().parents[1]
manifest = json.loads((root / 'migrations' / 'checksums.json').read_text())
if not isinstance(manifest, dict):
    raise SystemExit('Migration checksum manifest must be an object')
migrations = sorted((root / 'migrations').glob('*.sql'))
migration_names = {migration.name for migration in migrations}
if set(manifest) != migration_names:
    missing = sorted(migration_names - set(manifest))
    orphaned = sorted(set(manifest) - migration_names)
    raise SystemExit(f'Migration manifest/file mismatch: unmanifested={missing}, missing-files={orphaned}')
versions = {}
for migration in migrations:
    if not re.fullmatch(r'([0-9]{4})_[a-z0-9_]+\.sql', migration.name):
        raise SystemExit(f'Invalid immutable migration name: {migration.name}')
    version = migration.name[:4]
    if version in versions:
        raise SystemExit(f'Duplicate migration version {version}: {versions[version]}, {migration.name}')
    versions[version] = migration.name

base_sha = os.environ.get('MAD_MIGRATION_BASE_SHA')
if base_sha:
    base_manifest_raw = subprocess.run(['git', 'show', f'{base_sha}:migrations/checksums.json'], cwd=root, check=True, capture_output=True, text=True).stdout
    base_manifest = json.loads(base_manifest_raw)
    base_files_raw = subprocess.run(['git', 'ls-tree', '-r', '--name-only', base_sha, '--', 'migrations'], cwd=root, check=True, capture_output=True, text=True).stdout
    base_names = {pathlib.PurePosixPath(line).name for line in base_files_raw.splitlines() if line.endswith('.sql')}
    for old_name in base_names:
        if old_name not in migration_names:
            raise SystemExit(f'Existing migration was removed: {old_name}')
        if manifest.get(old_name) != base_manifest.get(old_name):
            raise SystemExit(f'Existing migration checksum entry was changed: {old_name}')
    for added in migration_names - base_names:
        if base_names and added[:4] <= max(name[:4] for name in base_names):
            raise SystemExit(f'New migration must append a higher version: {added}')

db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE schema_migrations(version TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)')
for migration in migrations:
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
