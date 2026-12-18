import { createHash, randomBytes } from 'node:crypto';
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
  'community_recovery_gate',
]);

export const MANDATORY_AUTOMATION_CONTROLS = Object.freeze([
  'security_access_revocation_guard',
  'security_audit_logging_guard',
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

function makeAuditId(prefix) {
  return `${prefix}-${randomBytes(8).toString('hex')}`;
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
    let recoveryGateState = 'missing';
    if (tableSet.has('community_recovery_gate')) {
      const gateRow = db.prepare(`SELECT state FROM community_recovery_gate WHERE gate_id = 'primary'`).get();
      recoveryGateState = gateRow?.state ?? 'missing';
    }
    let mandatoryGuardsViolated = [];
    if (tableSet.has('community_automation_controls')) {
      const rows = db.prepare(`
        SELECT control_key, enabled, mode FROM community_automation_controls
        WHERE control_key IN (${MANDATORY_AUTOMATION_CONTROLS.map(() => '?').join(', ')})
      `).all(...MANDATORY_AUTOMATION_CONTROLS);
      mandatoryGuardsViolated = rows
        .filter(row => row.enabled !== 1 || row.mode !== 'enforced')
        .map(row => row.control_key);
    }
    return {
      integrity,
      foreignKeyViolations: fkViolations.length,
      presentCanonicalTables: CANONICAL_D1_TABLES.length - missingTables.length,
      totalCanonicalTables: CANONICAL_D1_TABLES.length,
      missingTables,
      recoveryGateState,
      mandatoryGuardsEnforced: missingTables.length === 0 && mandatoryGuardsViolated.length === 0 && recoveryGateState === 'open',
      mandatoryGuardsViolated,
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
    schemaVersion: 'mad-d1-backup-v2',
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

/**
 * FG-05 / DP-07 / ML-19 Safe Restore:
 * - Unconditionally revokes ALL stored sessions and OpenID states (cannot be disabled).
 * - Unconditionally places the restored database into `locked_pending_reconciliation`
 *   so internal access stays closed until post-backup revocations, deletions, and policies
 *   are reconciled and confirmed via `reconcileRestoredD1Database`.
 */
export function restoreD1Backup(backupPath, targetPath, options = {}) {
  if (!backupPath || !targetPath || backupPath === targetPath) {
    throw new TypeError('Provide distinct backup and target SQLite paths');
  }
  if (options && 'revokeSessions' in options && options.revokeSessions !== true) {
    throw new Error('mandatory_session_revocation_cannot_be_disabled');
  }
  if (existsSync(targetPath)) throw new Error(`Restore target already exists: ${targetPath}`);

  const manifestPath = options?.manifestPath ?? `${backupPath}.manifest.json`;
  const now = Number.isSafeInteger(options?.now) ? options.now : Date.now();

  const verification = verifyD1Backup(backupPath, manifestPath);
  if (verification.status !== 'verified') {
    throw new Error(`Refusing to restore unverified backup: ${verification.reason}`);
  }

  copyFileSync(backupPath, targetPath);

  let revokedSessions = 0;
  let clearedSignInStates = 0;
  const restoredDb = new DatabaseSync(targetPath);
  try {
    restoredDb.exec('BEGIN IMMEDIATE');
    try {
      // Mandatory AUTH-03 / DP-07 session invalidation (non-disableable).
      revokedSessions = Number(restoredDb.prepare('DELETE FROM access_sessions').run().changes);
      clearedSignInStates = Number(restoredDb.prepare('DELETE FROM steam_sign_in_states').run().changes);
      // Mandatory FG-05 / DP-07 closed recovery mode until reconciliation confirms safety.
      restoredDb.prepare(`
        INSERT INTO community_recovery_gate (gate_id, state, restored_from_sha256, reconciled_by_ref, reconciled_at, updated_at)
        VALUES ('primary', 'locked_pending_reconciliation', ?, NULL, NULL, ?)
        ON CONFLICT(gate_id) DO UPDATE SET
          state = 'locked_pending_reconciliation',
          restored_from_sha256 = excluded.restored_from_sha256,
          reconciled_by_ref = NULL,
          reconciled_at = NULL,
          updated_at = excluded.updated_at
      `).run(verification.sha256, now);
      restoredDb.exec('COMMIT');
    } catch (error) {
      restoredDb.exec('ROLLBACK');
      throw error;
    }
  } finally {
    restoredDb.close();
  }

  const postRestore = inspectD1Database(targetPath);
  if (postRestore.integrity !== 'ok' || postRestore.foreignKeyViolations !== 0
    || postRestore.missingTables.length > 0 || postRestore.recoveryGateState !== 'locked_pending_reconciliation') {
    throw new Error('Post-restore verification failed');
  }
  return {
    status: 'restored_locked_pending_reconciliation',
    verifiedBackupSha256: verification.sha256,
    revokedSessions,
    clearedSignInStates,
    recoveryGateState: postRestore.recoveryGateState,
    inspection: postRestore,
  };
}

/**
 * FG-05 / DP-07 / ML-19 Reconciliation Gate:
 * Replays post-backup critical revocations, lawful deletions, and policy updates atomically,
 * verifies active leadership authority of `confirmedByRef`, ensures mandatory MAC-06 guards
 * remain enforced and sessions remain cleared, and only then unlocks internal access.
 */
export function reconcileRestoredD1Database(targetPath, { ledger, confirmedByRef, now = Date.now() } = {}) {
  if (!targetPath || !existsSync(targetPath)) {
    throw new Error(`Restored database does not exist: ${targetPath}`);
  }
  if (typeof confirmedByRef !== 'string' || !confirmedByRef.trim()) {
    throw new Error('reconciliation_confirmer_required');
  }
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) {
    throw new Error('reconciliation_ledger_required');
  }

  const membershipRevocations = Array.isArray(ledger.membershipRevocations) ? ledger.membershipRevocations : [];
  const mediaRemovals = Array.isArray(ledger.mediaRemovals) ? ledger.mediaRemovals : [];
  const chronicleArchives = Array.isArray(ledger.chronicleArchives) ? ledger.chronicleArchives : [];
  const achievementArchives = Array.isArray(ledger.achievementArchives) ? ledger.achievementArchives : [];
  const automationPolicies = Array.isArray(ledger.automationPolicies) ? ledger.automationPolicies : [];

  const db = new DatabaseSync(targetPath);
  let appliedRevocations = 0;
  let appliedMediaRemovals = 0;
  let appliedChronicleArchives = 0;
  let appliedAchievementArchives = 0;
  let appliedPolicies = 0;

  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const gate = db.prepare(`SELECT state, restored_from_sha256 FROM community_recovery_gate WHERE gate_id = 'primary'`).get();
      if (!gate || gate.state !== 'locked_pending_reconciliation') {
        throw new Error('recovery_gate_not_locked');
      }

      // Ensure sessions remain cleared prior to opening access.
      db.prepare('DELETE FROM access_sessions').run();
      db.prepare('DELETE FROM steam_sign_in_states').run();

      // 1. Replay post-backup membership revocations (ML-19 / FG-05: 0 resurrected privileges).
      for (const entry of membershipRevocations) {
        if (!entry || typeof entry.personRef !== 'string' || !entry.personRef) {
          throw new Error('invalid_membership_revocation_entry');
        }
        const nextRevision = typeof entry.revision === 'string' && entry.revision.trim()
          ? entry.revision.trim()
          : `revoked-reconciled-${now}`;
        appliedRevocations += Number(db.prepare(`
          UPDATE community_roster_members
          SET membership_status = 'former', revision = ?
          WHERE person_ref = ?
        `).run(nextRevision, entry.personRef).changes);
        db.prepare(`DELETE FROM community_technical_grants WHERE person_ref = ?`).run(entry.personRef);
        db.prepare(`DELETE FROM community_lobby_play_intents WHERE person_ref = ?`).run(entry.personRef);
        db.prepare(`
          UPDATE community_lobby_invitations
          SET status = 'cancelled', revision = revision + 1, responded_at = ?
          WHERE (sender_person_ref = ? OR recipient_person_ref = ?) AND status = 'pending'
        `).run(now, entry.personRef, entry.personRef);
      }

      // 2. Verify confirmer is STILL an active confirmed MAD DAD or President AFTER replaying revocations.
      const confirmer = db.prepare(`
        SELECT person_ref, role_value FROM community_roster_members
        WHERE person_ref = ? AND identity_status = 'confirmed' AND membership_status = 'active'
          AND role_status = 'confirmed' AND role_value IN ('MAD DAD', 'President')
      `).get(confirmedByRef);
      if (!confirmer) {
        throw new Error('reconciliation_confirmer_not_authorized');
      }

      // 3. Replay post-backup lawful deletions / redactions (DP-06 / DP-07 / FG-05: 0 resurrected deleted data).
      for (const entry of mediaRemovals) {
        if (!entry || typeof entry.mediaId !== 'string' || !entry.mediaId) {
          throw new Error('invalid_media_removal_entry');
        }
        const reason = typeof entry.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : 'DP-06/FG-05 reconciled removal';
        const changed = Number(db.prepare(`
          UPDATE community_media_items
          SET moderation_status = 'removed', source_url = NULL, description = '[removed]',
              moderated_by = ?, moderated_at = ?, moderation_reason = ?, revision = revision + 1
          WHERE media_id = ?
        `).run(confirmedByRef, new Date(now).toISOString(), reason, entry.mediaId).changes);
        appliedMediaRemovals += changed;
      }

      for (const entry of chronicleArchives) {
        if (!entry || typeof entry.entryId !== 'string' || !entry.entryId) {
          throw new Error('invalid_chronicle_archive_entry');
        }
        const changed = Number(db.prepare(`
          UPDATE community_chronicle_entries
          SET status = 'archived', revision = revision + 1, updated_by_ref = ?, updated_at = ?
          WHERE entry_id = ?
        `).run(confirmedByRef, now, entry.entryId).changes);
        appliedChronicleArchives += changed;
      }

      for (const entry of achievementArchives) {
        if (!entry || typeof entry.achievementId !== 'string' || !entry.achievementId) {
          throw new Error('invalid_achievement_archive_entry');
        }
        const changed = Number(db.prepare(`
          UPDATE community_achievements
          SET status = 'archived', revision = revision + 1, updated_by_ref = ?, updated_at = ?
          WHERE achievement_id = ?
        `).run(confirmedByRef, now, entry.achievementId).changes);
        appliedAchievementArchives += changed;
      }

      // 4. Replay post-backup automation policy changes (MAC-06 mandatory guards cannot be disabled).
      for (const policy of automationPolicies) {
        if (!policy || typeof policy.controlKey !== 'string' || typeof policy.enabled !== 'boolean' || typeof policy.mode !== 'string') {
          throw new Error('invalid_automation_policy_entry');
        }
        if (MANDATORY_AUTOMATION_CONTROLS.includes(policy.controlKey) && (!policy.enabled || policy.mode !== 'enforced')) {
          throw new Error(`cannot_disable_mandatory_guard:${policy.controlKey}`);
        }
        const existing = db.prepare(`SELECT enabled, mode, revision FROM community_automation_controls WHERE control_key = ?`).get(policy.controlKey);
        if (existing) {
          db.prepare(`
            UPDATE community_automation_controls
            SET enabled = ?, mode = ?, revision = revision + 1, previous_enabled = ?, previous_mode = ?, updated_by_ref = ?, updated_at = ?
            WHERE control_key = ?
          `).run(policy.enabled ? 1 : 0, policy.mode, existing.enabled, existing.mode, confirmedByRef, now, policy.controlKey);
        } else {
          db.prepare(`
            INSERT INTO community_automation_controls (control_key, enabled, mode, revision, previous_enabled, previous_mode, updated_by_ref, updated_at)
            VALUES (?, ?, ?, 2, NULL, NULL, ?, ?)
          `).run(policy.controlKey, policy.enabled ? 1 : 0, policy.mode, confirmedByRef, now);
        }
        appliedPolicies += 1;
      }

      // 5. Enforce mandatory MAC-06 controls in DB and verify no violated mandatory guard remains.
      for (const mandatoryKey of MANDATORY_AUTOMATION_CONTROLS) {
        const violated = db.prepare(`
          SELECT control_key FROM community_automation_controls
          WHERE control_key = ? AND (enabled <> 1 OR mode <> 'enforced')
        `).get(mandatoryKey);
        if (violated) {
          throw new Error(`mandatory_guard_violated:${mandatoryKey}`);
        }
      }

      // 6. Unlock recovery gate and record immutable audit log entry.
      db.prepare(`
        UPDATE community_recovery_gate
        SET state = 'open', reconciled_by_ref = ?, reconciled_at = ?, updated_at = ?
        WHERE gate_id = 'primary'
      `).run(confirmedByRef, now, now);

      db.prepare(`
        INSERT INTO community_admin_audit (
          audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
        ) VALUES (?, 'automation_control', 'community_recovery_gate', 'reconcile_restore', ?, 'locked_pending_reconciliation', 'open', ?, ?)
      `).run(
        makeAuditId('recaudit'),
        confirmedByRef,
        `FG-05/DP-07 reconciled: revocations=${appliedRevocations}, media=${appliedMediaRemovals}, chronicle=${appliedChronicleArchives}, achievements=${appliedAchievementArchives}, policies=${appliedPolicies}`,
        now,
      );

      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }

  const inspection = inspectD1Database(targetPath);
  if (inspection.integrity !== 'ok' || inspection.foreignKeyViolations !== 0
    || inspection.recoveryGateState !== 'open' || !inspection.mandatoryGuardsEnforced) {
    throw new Error('Post-reconciliation verification failed');
  }

  return {
    status: 'reconciled_open',
    appliedRevocations,
    appliedMediaRemovals,
    appliedChronicleArchives,
    appliedAchievementArchives,
    appliedPolicies,
    inspection,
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
  } else if (command === 'reconcile' && arg1 && arg2 && arg3) {
    const ledger = JSON.parse(readFileSync(arg2, 'utf8'));
    console.log(JSON.stringify(reconcileRestoredD1Database(arg1, { ledger, confirmedByRef: arg3 }), null, 2));
  } else {
    throw new Error(
      'Usage:\n'
      + '  node tools/d1-operational-recovery.mjs backup <source.sqlite> <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs verify <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs restore <backup.sqlite> <target.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs reconcile <restored.sqlite> <ledger.json> <confirmedByRef>',
    );
  }
}
