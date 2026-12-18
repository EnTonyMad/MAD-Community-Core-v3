import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const CANONICAL_D1_TABLES = Object.freeze([
  'steam_sign_in_states',
  'access_sessions',
  'community_external_account_links',
  'community_roster_members',
  'match_read_state',
  'match_read_cursors',
  'match_canonical_records',
  'match_participations',
  'match_opaque_references',
  'community_lobby_play_intents',
  'community_nickname_periods',
  'community_charter_revisions',
  'community_media_items',
  'community_media_audit',
  'community_assembly_threads',
  'community_assembly_replies',
  'community_chronicle_entries',
  'community_chronicle_audit',
  'community_technical_grants',
  'community_automation_controls',
  'community_admin_audit',
  'community_lobby_invitations',
  'community_achievements',
  'community_achievements_audit',
]);

export const F13_POLICY_TARGETS = Object.freeze({
  rtoTargetHours: 4,
  rpoTargetHours: 24,
  backupRetentionDays: 30,
  auditRetentionDays: 365,
  sessionMaxDays: 90,
});

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function sqlStringLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

export function inspectD1Database(dbPath) {
  if (!existsSync(dbPath)) throw new Error(`Database file does not exist: ${dbPath}`);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrityRow = db.prepare('PRAGMA integrity_check').get();
    const integrity = integrityRow?.integrity_check ?? 'unknown';
    const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map(r => r.name);
    const tableSet = new Set(tables);
    const missingTables = CANONICAL_D1_TABLES.filter(name => !tableSet.has(name));
    const tableRowCounts = {};
    for (const table of CANONICAL_D1_TABLES) {
      if (tableSet.has(table)) {
        const countRow = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
        tableRowCounts[table] = Number(countRow?.count ?? 0);
      }
    }
    return {
      integrity,
      foreignKeyViolations: fkViolations.length,
      presentCanonicalTables: CANONICAL_D1_TABLES.length - missingTables.length,
      totalCanonicalTables: CANONICAL_D1_TABLES.length,
      missingTables,
      tableRowCounts,
    };
  } finally {
    db.close();
  }
}

export function backupD1Database(sourcePath, destinationPath, manifestPath = `${destinationPath}.manifest.json`) {
  if (!sourcePath || !destinationPath || sourcePath === destinationPath) {
    throw new TypeError('Provide distinct source and destination SQLite paths');
  }
  if (!existsSync(sourcePath)) throw new Error(`Source database does not exist: ${sourcePath}`);
  if (existsSync(destinationPath)) throw new Error(`Destination backup already exists: ${destinationPath}`);
  if (existsSync(manifestPath)) throw new Error(`Manifest already exists: ${manifestPath}`);

  const sourceDb = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    sourceDb.exec(`VACUUM INTO ${sqlStringLiteral(destinationPath)}`);
  } finally {
    sourceDb.close();
  }

  const inspection = inspectD1Database(destinationPath);
  if (inspection.integrity !== 'ok' || inspection.foreignKeyViolations !== 0) {
    throw new Error(`Backup integrity check failed: integrity=${inspection.integrity}, fk=${inspection.foreignKeyViolations}`);
  }
  if (inspection.missingTables.length > 0) {
    throw new Error(`Backup schema incomplete; missing tables: ${inspection.missingTables.join(', ')}`);
  }

  const checksumsUrl = new URL('../migrations/checksums.json', import.meta.url);
  const migrationsDigest = createHash('sha256').update(readFileSync(checksumsUrl)).digest('hex');
  const manifest = {
    schemaVersion: 'mad-d1-backup-v1',
    createdAt: new Date().toISOString(),
    backupSha256: sha256File(destinationPath),
    migrationsChecksumsSha256: migrationsDigest,
    policyTargets: F13_POLICY_TARGETS,
    ...inspection,
  };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

export function verifyD1Backup(backupPath, manifestPath = `${backupPath}.manifest.json`) {
  if (!existsSync(backupPath)) return { status: 'failed', reason: 'backup_missing' };
  if (!existsSync(manifestPath)) return { status: 'failed', reason: 'manifest_missing' };

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const actualSha = sha256File(backupPath);
  if (actualSha !== manifest.backupSha256) {
    return { status: 'failed', reason: 'sha256_mismatch', expected: manifest.backupSha256, actual: actualSha };
  }

  const inspection = inspectD1Database(backupPath);
  if (inspection.integrity !== 'ok') return { status: 'failed', reason: `integrity_${inspection.integrity}` };
  if (inspection.foreignKeyViolations !== 0) return { status: 'failed', reason: 'foreign_key_violations' };
  if (inspection.missingTables.length > 0) return { status: 'failed', reason: 'missing_tables', missingTables: inspection.missingTables };

  for (const table of CANONICAL_D1_TABLES) {
    if (inspection.tableRowCounts[table] !== manifest.tableRowCounts?.[table]) {
      return { status: 'failed', reason: `row_count_mismatch:${table}` };
    }
  }
  return { status: 'verified', sha256: actualSha, inspection };
}

export function restoreD1Backup(
  backupPath,
  targetPath,
  { manifestPath = `${backupPath}.manifest.json`, revokeSessions = true } = {},
) {
  if (!backupPath || !targetPath || backupPath === targetPath) {
    throw new TypeError('Provide distinct backup and target SQLite paths');
  }
  if (existsSync(targetPath)) throw new Error(`Restore target already exists: ${targetPath}`);

  const verification = verifyD1Backup(backupPath, manifestPath);
  if (verification.status !== 'verified') {
    throw new Error(`Refusing to restore unverified backup: ${verification.reason}`);
  }

  copyFileSync(backupPath, targetPath);

  let revokedSessions = 0;
  let clearedSignInStates = 0;
  if (revokeSessions) {
    // AUTH-03 / DP-07 safe recovery: restoring a backup must never resurrect revoked sessions.
    const restoredDb = new DatabaseSync(targetPath);
    try {
      revokedSessions = Number(restoredDb.prepare('DELETE FROM access_sessions').run().changes);
      clearedSignInStates = Number(restoredDb.prepare('DELETE FROM steam_sign_in_states').run().changes);
    } finally {
      restoredDb.close();
    }
  }

  const postRestore = inspectD1Database(targetPath);
  if (postRestore.integrity !== 'ok' || postRestore.foreignKeyViolations !== 0 || postRestore.missingTables.length > 0) {
    throw new Error('Post-restore verification failed');
  }
  return {
    status: 'restored',
    verifiedBackupSha256: verification.sha256,
    revokedSessions,
    clearedSignInStates,
    inspection: postRestore,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, arg1, arg2, arg3] = process.argv;
  if (command === 'backup' && arg1 && arg2) {
    console.log(JSON.stringify(backupD1Database(arg1, arg2, arg3), null, 2));
  } else if (command === 'verify' && arg1) {
    const result = verifyD1Backup(arg1, arg2);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'verified') process.exitCode = 1;
  } else if (command === 'restore' && arg1 && arg2) {
    console.log(JSON.stringify(restoreD1Backup(arg1, arg2, arg3 ? { manifestPath: arg3 } : {}), null, 2));
  } else {
    throw new Error(
      'Usage:\n'
      + '  node tools/d1-operational-recovery.mjs backup <source.sqlite> <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs verify <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs restore <backup.sqlite> <target.sqlite> [manifest.json]',
    );
  }
}
