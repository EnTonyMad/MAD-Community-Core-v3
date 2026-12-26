import { createHash, createPrivateKey, createPublicKey, randomBytes, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto';
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const CANONICAL_D1_TABLES = Object.freeze([
  'steam_sign_in_states',
  'access_sessions',
  'community_external_account_links',
  'community_roster_members',
  'match_read_state',
  'match_read_cursors',
  'match_import_receipts',
  'match_source_positions',
  'match_source_associations',
  'match_canonical_revisions',
  'match_canonical_records',
  'match_participations',
  'match_outbox',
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
  'community_processing_restrictions',
  'community_recovery_obligations',
  'community_membership_periods',
  'community_roster_import_receipts',
  'community_roster_import_suppressions',
]);

export const MANDATORY_AUTOMATION_CONTROLS = Object.freeze([
  'security_access_revocation_guard',
  'security_audit_logging_guard',
]);

export const REQUIRED_LEDGER_CATEGORIES = Object.freeze([
  'membershipRevocations',
  'technicalGrantRevocations',
  'mediaRemovals',
  'chronicleArchives',
  'achievementArchives',
  'automationPolicies',
  'processingRestrictions',
  'pendingExternalObligations',
  'rosterImportSuppressions',
]);

export const DEFAULT_MAX_LEDGER_AGE_MS = 15 * 60 * 1000;
const MAX_ALLOWED_LEDGER_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 60 * 1000;
const VALID_RESTRICTION_SCOPES = new Set(['public_display', 'external_publication', 'analytics_export', 'all_non_essential']);
const VALID_RESTRICTION_STATUSES = new Set(['active', 'lifted']);
const VALID_OBLIGATION_SYSTEMS = new Set(['discord', 'telegram', 'steam_session', 'external_integration']);
const VALID_OBLIGATION_ACTIONS = new Set(['revoke_access', 'delete_data', 'restrict_processing']);
const VALID_OBLIGATION_STATUSES = new Set(['pending', 'confirmed_completed']);
const LEADERSHIP_ROLES = new Set(['MAD DAD', 'President']);

export const F13_POLICY_TARGETS = Object.freeze({
  rtoTargetHours: 4,
  rpoTargetHours: 24,
  backupRetentionDays: 30,
  auditRetentionDays: 365,
  sessionMaxDays: 90,
});

function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function sha256File(filePath) {
  return sha256Hex(readFileSync(filePath));
}

function sqlStringLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function makeAuditId(prefix) {
  return `${prefix}-${randomBytes(8).toString('hex')}`;
}

/**
 * Deterministic canonical JSON serialization for cryptographic hashing and Ed25519 verification.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(item => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function digestCanonicalPayload(payload) {
  return sha256Hex(Buffer.from(canonicalJson(payload), 'utf8'));
}

export function keyFingerprintSha256(publicKeyPem) {
  const normalized = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  return sha256Hex(normalized);
}

/**
 * Out-of-band helper for signing a complete reconciliation ledger payload using Ed25519.
 */
export function signReconciliationLedger(payload, privateKeyPem) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Reconciliation ledger payload must be an object');
  }
  const key = createPrivateKey(privateKeyPem);
  const signature = cryptoSign(null, Buffer.from(canonicalJson(payload), 'utf8'), key).toString('base64');
  return Object.freeze({
    payload,
    signature,
    ledgerSha256: digestCanonicalPayload(payload),
  });
}

/**
 * Out-of-band helper for signing an independent trusted reconciliation authority attestation using Ed25519.
 */
export function signReconciliationAuthorityAttestation(payload, privateKeyPem) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new TypeError('Authority attestation payload must be an object');
  }
  const key = createPrivateKey(privateKeyPem);
  const signature = cryptoSign(null, Buffer.from(canonicalJson(payload), 'utf8'), key).toString('base64');
  return Object.freeze({
    payload,
    signature,
  });
}

function verifyEd25519Envelope(envelope, publicKeyPem) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return false;
  if (!envelope.payload || typeof envelope.payload !== 'object' || Array.isArray(envelope.payload)) return false;
  if (typeof envelope.signature !== 'string' || !envelope.signature.trim()) return false;
  if (typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) return false;
  try {
    const publicKey = createPublicKey(publicKeyPem);
    return cryptoVerify(
      null,
      Buffer.from(canonicalJson(envelope.payload), 'utf8'),
      publicKey,
      Buffer.from(envelope.signature, 'base64'),
    );
  } catch {
    return false;
  }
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

    // Strict mandatory guard completeness check: missing rows ARE violations.
    let mandatoryGuardsMissing = [...MANDATORY_AUTOMATION_CONTROLS];
    let mandatoryGuardsViolated = [];
    if (tableSet.has('community_automation_controls')) {
      const rows = db.prepare(`
        SELECT control_key, enabled, mode FROM community_automation_controls
        WHERE control_key IN (${MANDATORY_AUTOMATION_CONTROLS.map(() => '?').join(', ')})
      `).all(...MANDATORY_AUTOMATION_CONTROLS);
      const byKey = new Map(rows.map(row => [row.control_key, row]));
      mandatoryGuardsMissing = [];
      for (const mandatoryKey of MANDATORY_AUTOMATION_CONTROLS) {
        const row = byKey.get(mandatoryKey);
        if (!row) {
          mandatoryGuardsMissing.push(mandatoryKey);
        } else if (row.enabled !== 1 || row.mode !== 'enforced') {
          mandatoryGuardsViolated.push(mandatoryKey);
        }
      }
    }

    let pendingRecoveryObligations = 0;
    if (tableSet.has('community_recovery_obligations')) {
      const pendingRow = db.prepare(`
        SELECT COUNT(*) AS count FROM community_recovery_obligations WHERE status = 'pending'
      `).get();
      pendingRecoveryObligations = Number(pendingRow?.count ?? 0);
    }

    const mandatoryGuardsEnforced = missingTables.length === 0
      && mandatoryGuardsMissing.length === 0
      && mandatoryGuardsViolated.length === 0
      && recoveryGateState === 'open';

    return {
      integrity,
      foreignKeyViolations: fkViolations.length,
      presentCanonicalTables: CANONICAL_D1_TABLES.length - missingTables.length,
      totalCanonicalTables: CANONICAL_D1_TABLES.length,
      missingTables,
      recoveryGateState,
      mandatoryGuardsEnforced,
      mandatoryGuardsMissing,
      mandatoryGuardsViolated,
      pendingRecoveryObligations,
      tableRowCounts,
    };
  } finally {
    db.close();
  }
}

export function backupD1Database(sourcePath, destinationPath, manifestPath = `${destinationPath}.manifest.json`, options = {}) {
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

  const createdAtMs = Number.isSafeInteger(options?.now) ? options.now : Date.now();
  const checksumsUrl = new URL('../migrations/checksums.json', import.meta.url);
  const migrationsDigest = createHash('sha256').update(readFileSync(checksumsUrl)).digest('hex');
  const manifest = {
    schemaVersion: 'mad-d1-backup-v3',
    createdAt: new Date(createdAtMs).toISOString(),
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
  const backupCreatedAtMs = typeof manifest.createdAt === 'string' ? Date.parse(manifest.createdAt) : Number.NaN;
  if (!Number.isFinite(backupCreatedAtMs)) {
    return { status: 'failed', reason: 'manifest_missing_created_at' };
  }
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
  return { status: 'verified', sha256: actualSha, backupCreatedAt: manifest.createdAt, backupCreatedAtMs, inspection };
}

/**
 * FG-05 / DP-07 / ML-19 Safe Restore:
 * - Unconditionally revokes ALL stored sessions and OpenID states (cannot be disabled).
 * - Unconditionally places the restored database into `locked_pending_reconciliation`
 *   recording exact backup SHA-256 and backup timestamp so internal access stays closed
 *   until a verified post-backup ledger and independent trusted authority confirm safety.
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

  const stagingDirectory = mkdtempSync(join(dirname(targetPath), `.${basename(targetPath)}.restore-`));
  const stagingPath = join(stagingDirectory, 'database.sqlite');
  try {
    copyFileSync(backupPath, stagingPath);
    if (sha256File(stagingPath) !== verification.sha256) {
      throw new Error('Staged restore bytes do not match the verified backup');
    }
    let revokedSessions = 0;
    let clearedSignInStates = 0;
    const restoredDb = new DatabaseSync(stagingPath);
    try {
      restoredDb.exec('BEGIN IMMEDIATE');
      try {
        // Mandatory AUTH-03 / DP-07 session invalidation (non-disableable).
        revokedSessions = Number(restoredDb.prepare('DELETE FROM access_sessions').run().changes);
        clearedSignInStates = Number(restoredDb.prepare('DELETE FROM steam_sign_in_states').run().changes);
        // Mandatory FG-05 / DP-07 closed recovery mode until reconciliation confirms safety.
        restoredDb.prepare(`
          INSERT INTO community_recovery_gate (
            gate_id, state, restored_from_sha256, backup_created_at,
            reconciled_by_ref, reconciled_at, reconciled_ledger_sha256, authority_key_fingerprint, updated_at
          )
          VALUES ('primary', 'locked_pending_reconciliation', ?, ?, NULL, NULL, NULL, NULL, ?)
          ON CONFLICT(gate_id) DO UPDATE SET
            state = 'locked_pending_reconciliation',
            restored_from_sha256 = excluded.restored_from_sha256,
            backup_created_at = excluded.backup_created_at,
            reconciled_by_ref = NULL,
            reconciled_at = NULL,
            reconciled_ledger_sha256 = NULL,
            authority_key_fingerprint = NULL,
            updated_at = excluded.updated_at
        `).run(verification.sha256, verification.backupCreatedAtMs, now);
        restoredDb.exec('COMMIT');
      } catch (error) {
        restoredDb.exec('ROLLBACK');
        throw error;
      }
      // Close the database into a single self-contained file before it can be published.
      restoredDb.exec('PRAGMA journal_mode = DELETE');
    } finally {
      restoredDb.close();
    }

    const postRestore = inspectD1Database(stagingPath);
    if (postRestore.integrity !== 'ok' || postRestore.foreignKeyViolations !== 0
      || postRestore.missingTables.length > 0 || postRestore.recoveryGateState !== 'locked_pending_reconciliation'
      || postRestore.tableRowCounts.access_sessions !== 0 || postRestore.tableRowCounts.steam_sign_in_states !== 0) {
      throw new Error('Post-restore verification failed');
    }
    // Hard-link creation is atomic and exclusive: it never overwrites a concurrently-created target.
    linkSync(stagingPath, targetPath);
    return {
      status: 'restored_locked_pending_reconciliation',
      verifiedBackupSha256: verification.sha256,
      backupCreatedAt: verification.backupCreatedAt,
      revokedSessions,
      clearedSignInStates,
      recoveryGateState: postRestore.recoveryGateState,
      inspection: postRestore,
    };
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
  }
}

function validateAndParseLedger(ledger, { expectedBackupSha256, expectedBackupCreatedAtMs, trustedLedgerPublicKeyPem, now, maxLedgerAgeMs }) {
  if (typeof trustedLedgerPublicKeyPem !== 'string' || !trustedLedgerPublicKeyPem.trim()) {
    throw new Error('blocker_missing_trusted_ledger_authority');
  }
  if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)
    || !ledger.payload || typeof ledger.payload !== 'object' || Array.isArray(ledger.payload)
    || typeof ledger.signature !== 'string' || !ledger.signature.trim()) {
    throw new Error('reconciliation_ledger_missing_or_unsigned');
  }
  if (!verifyEd25519Envelope(ledger, trustedLedgerPublicKeyPem)) {
    throw new Error('reconciliation_ledger_signature_invalid');
  }

  const p = ledger.payload;
  if (p.schemaVersion !== 'mad-reconciliation-ledger-v1') {
    throw new Error('reconciliation_ledger_invalid_schema');
  }
  if (typeof p.sourceId !== 'string' || !p.sourceId.trim()) {
    throw new Error('reconciliation_ledger_missing_source');
  }
  if (p.completenessAttested !== true) {
    throw new Error('reconciliation_ledger_incomplete');
  }
  if (typeof p.backupSha256 !== 'string' || p.backupSha256 !== expectedBackupSha256) {
    throw new Error('reconciliation_ledger_backup_mismatch');
  }

  const backupCreatedAtMs = typeof p.backupCreatedAt === 'string' ? Date.parse(p.backupCreatedAt) : Number.NaN;
  if (!Number.isFinite(backupCreatedAtMs)) {
    throw new Error('reconciliation_ledger_invalid_backup_timestamp');
  }
  if (Number.isSafeInteger(expectedBackupCreatedAtMs) && backupCreatedAtMs !== expectedBackupCreatedAtMs) {
    throw new Error('reconciliation_ledger_backup_timestamp_mismatch');
  }

  const coverageFromMs = typeof p.coverageFrom === 'string' ? Date.parse(p.coverageFrom) : Number.NaN;
  const coverageThroughMs = typeof p.coverageThrough === 'string' ? Date.parse(p.coverageThrough) : Number.NaN;
  if (!Number.isFinite(coverageFromMs) || !Number.isFinite(coverageThroughMs)) {
    throw new Error('reconciliation_ledger_invalid_coverage_window');
  }
  if (coverageFromMs > backupCreatedAtMs) {
    throw new Error('reconciliation_ledger_coverage_gap');
  }
  if (coverageThroughMs < backupCreatedAtMs) {
    throw new Error('reconciliation_ledger_predates_backup');
  }
  if (coverageThroughMs > now + MAX_CLOCK_SKEW_MS) {
    throw new Error('reconciliation_ledger_future_timestamp');
  }
  if ((now - coverageThroughMs) > maxLedgerAgeMs) {
    throw new Error('reconciliation_ledger_stale');
  }

  if (!p.entries || typeof p.entries !== 'object' || Array.isArray(p.entries)) {
    throw new Error('reconciliation_ledger_missing_entries');
  }
  for (const category of REQUIRED_LEDGER_CATEGORIES) {
    if (!Array.isArray(p.entries[category])) {
      throw new Error(`reconciliation_ledger_missing_category:${category}`);
    }
  }

  return {
    ledgerSha256: digestCanonicalPayload(p),
    sourceId: p.sourceId.trim(),
    coverageThroughMs,
    entries: p.entries,
  };
}

function validateIndependentAuthority({
  authorityAttestation,
  trustedAuthorityPublicKeyPem,
  expectedBackupSha256,
  expectedLedgerSha256,
  confirmedByRef,
  now,
}) {
  if (typeof trustedAuthorityPublicKeyPem !== 'string' || !trustedAuthorityPublicKeyPem.trim()) {
    throw new Error('blocker_missing_trusted_reconciliation_authority');
  }
  if (!authorityAttestation || typeof authorityAttestation !== 'object' || Array.isArray(authorityAttestation)
    || !authorityAttestation.payload || typeof authorityAttestation.payload !== 'object' || Array.isArray(authorityAttestation.payload)
    || typeof authorityAttestation.signature !== 'string' || !authorityAttestation.signature.trim()) {
    throw new Error('blocker_missing_authority_attestation');
  }
  if (!verifyEd25519Envelope(authorityAttestation, trustedAuthorityPublicKeyPem)) {
    throw new Error('authority_attestation_signature_invalid');
  }

  const a = authorityAttestation.payload;
  if (a.schemaVersion !== 'mad-reconciliation-authority-v1') {
    throw new Error('authority_attestation_invalid_schema');
  }
  if (a.backupSha256 !== expectedBackupSha256) {
    throw new Error('authority_attestation_backup_mismatch');
  }
  if (a.ledgerSha256 !== expectedLedgerSha256) {
    throw new Error('authority_attestation_ledger_mismatch');
  }
  if (a.confirmedByRef !== confirmedByRef) {
    throw new Error('authority_attestation_confirmer_mismatch');
  }
  if (a.membershipStatus !== 'active' || !LEADERSHIP_ROLES.has(a.confirmedRole)) {
    throw new Error('authority_confirmer_not_active_leadership');
  }

  const issuedAtMs = typeof a.issuedAt === 'string' ? Date.parse(a.issuedAt) : Number.NaN;
  const expiresAtMs = typeof a.expiresAt === 'string' ? Date.parse(a.expiresAt) : Number.NaN;
  if (!Number.isFinite(issuedAtMs) || !Number.isFinite(expiresAtMs) || expiresAtMs <= issuedAtMs) {
    throw new Error('authority_attestation_invalid_validity_window');
  }
  if (issuedAtMs > now + MAX_CLOCK_SKEW_MS) {
    throw new Error('authority_attestation_not_yet_valid');
  }
  if (now > expiresAtMs || (expiresAtMs - issuedAtMs) > MAX_ALLOWED_LEDGER_AGE_MS) {
    throw new Error('authority_attestation_expired');
  }

  return {
    authorityKeyFingerprint: keyFingerprintSha256(trustedAuthorityPublicKeyPem),
    confirmedRole: a.confirmedRole,
  };
}

/**
 * FG-05 / DP-07 / ML-19 Reconciliation Gate:
 * - Requires a cryptographically signed, complete, fresh, backup-bound reconciliation ledger
 *   verified against an out-of-band trusted ledger public key (empty/partial/stale ledgers rejected).
 * - Requires an independent out-of-band trusted reconciliation authority attestation proving
 *   current active leadership of `confirmedByRef` bound to the exact backup and ledger SHA-256
 *   (restored DB alone is NEVER sufficient proof of current authority).
 * - Replays membership revocations, standalone technical grant revocations, lawful media removals,
 *   chronicle/achievement archives, automation policy updates, processing restrictions, and
 *   pending/completed external obligations atomically.
 * - Verifies complete presence and enforcement of ALL mandatory MAC-06 guards (missing row = error).
 * - Keeps `community_recovery_gate` locked if any mandatory recovery obligation remains `pending`.
 */
export function reconcileRestoredD1Database(
  targetPath,
  {
    ledger,
    authorityAttestation,
    confirmedByRef,
    trustedLedgerPublicKeyPem,
    trustedAuthorityPublicKeyPem,
    now = Date.now(),
    maxLedgerAgeMs = DEFAULT_MAX_LEDGER_AGE_MS,
  } = {},
) {
  if (!targetPath || !existsSync(targetPath)) {
    throw new Error(`Restored database does not exist: ${targetPath}`);
  }
  if (typeof confirmedByRef !== 'string' || !confirmedByRef.trim()) {
    throw new Error('reconciliation_confirmer_required');
  }
  if (!Number.isSafeInteger(now) || now < 0) {
    throw new Error('invalid_reconciliation_timestamp');
  }
  if (!Number.isSafeInteger(maxLedgerAgeMs) || maxLedgerAgeMs <= 0 || maxLedgerAgeMs > MAX_ALLOWED_LEDGER_AGE_MS) {
    throw new Error('invalid_max_ledger_age_ms');
  }

  const db = new DatabaseSync(targetPath);
  let appliedRevocations = 0;
  let appliedTechnicalGrantRevocations = 0;
  let appliedMediaRemovals = 0;
  let appliedChronicleArchives = 0;
  let appliedAchievementArchives = 0;
  let appliedPolicies = 0;
  let appliedProcessingRestrictions = 0;
  let appliedObligations = 0;
  let appliedRosterImportSuppressions = 0;
  let pendingSuppressionErasures = 0;
  let unresolvedObligations = [];
  let verifiedLedgerSha256 = '';
  let authorityKeyFingerprint = '';

  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const gate = db.prepare(`
        SELECT state, restored_from_sha256, backup_created_at
        FROM community_recovery_gate WHERE gate_id = 'primary'
      `).get();
      if (!gate || gate.state !== 'locked_pending_reconciliation') {
        throw new Error('recovery_gate_not_locked');
      }
      if (typeof gate.restored_from_sha256 !== 'string' || !gate.restored_from_sha256) {
        throw new Error('recovery_gate_missing_backup_sha256');
      }

      // Verify signed complete ledger bound to this exact restored backup BEFORE mutating state.
      const parsedLedger = validateAndParseLedger(ledger, {
        expectedBackupSha256: gate.restored_from_sha256,
        expectedBackupCreatedAtMs: gate.backup_created_at,
        trustedLedgerPublicKeyPem,
        now,
        maxLedgerAgeMs,
      });
      verifiedLedgerSha256 = parsedLedger.ledgerSha256;

      // Verify independent out-of-band reconciliation authority bound to backup + ledger + active confirmer.
      const verifiedAuthority = validateIndependentAuthority({
        authorityAttestation,
        trustedAuthorityPublicKeyPem,
        expectedBackupSha256: gate.restored_from_sha256,
        expectedLedgerSha256: verifiedLedgerSha256,
        confirmedByRef,
        now,
      });
      authorityKeyFingerprint = verifiedAuthority.authorityKeyFingerprint;

      const {
        membershipRevocations,
        technicalGrantRevocations,
        mediaRemovals,
        chronicleArchives,
        achievementArchives,
        automationPolicies,
        processingRestrictions,
        pendingExternalObligations,
        rosterImportSuppressions,
      } = parsedLedger.entries;

      // Ensure sessions remain cleared prior to opening access.
      db.prepare('DELETE FROM access_sessions').run();
      db.prepare('DELETE FROM steam_sign_in_states').run();

      // 1. Replay post-backup membership revocations (ML-19 / FG-05: 0 resurrected privileges).
      for (const entry of membershipRevocations) {
        if (!entry || typeof entry.personRef !== 'string' || !entry.personRef.trim()) {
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

      // 2. Replay standalone technical grant revocations (e.g. revoking site_administrator for an active member).
      for (const entry of technicalGrantRevocations) {
        if (!entry || typeof entry.personRef !== 'string' || !entry.personRef.trim()
          || typeof entry.grantKey !== 'string' || !entry.grantKey.trim()) {
          throw new Error('invalid_technical_grant_revocation_entry');
        }
        const changed = Number(db.prepare(`
          DELETE FROM community_technical_grants
          WHERE person_ref = ? AND grant_key = ?
        `).run(entry.personRef, entry.grantKey).changes);
        appliedTechnicalGrantRevocations += changed;
        if (changed > 0) {
          db.prepare(`
            INSERT INTO community_admin_audit (
              audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
            ) VALUES (?, 'technical_grant', ?, 'reconcile_revoke_grant', ?, ?, 'revoked', ?, ?)
          `).run(
            makeAuditId('recaudit'),
            entry.personRef,
            confirmedByRef,
            `${entry.grantKey}:active`,
            typeof entry.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : 'FG-05 reconciled technical grant revocation',
            now,
          );
        }
      }

      // 3. Defense-in-depth: confirmer MUST ALSO remain active MAD DAD/President in the reconciled DB
      //    (independent out-of-band authority AND reconciled DB must both agree!).
      const confirmer = db.prepare(`
        SELECT person_ref, role_value FROM community_roster_members
        WHERE person_ref = ? AND identity_status = 'confirmed' AND membership_status = 'active'
          AND role_status = 'confirmed' AND role_value IN ('MAD DAD', 'President')
      `).get(confirmedByRef);
      if (!confirmer) {
        throw new Error('reconciliation_confirmer_not_authorized');
      }

      // 4. Replay post-backup lawful deletions / redactions (DP-06 / DP-07 / FG-05: 0 resurrected deleted data).
      for (const entry of mediaRemovals) {
        if (!entry || typeof entry.mediaId !== 'string' || !entry.mediaId.trim()) {
          throw new Error('invalid_media_removal_entry');
        }
        const reason = typeof entry.reason === 'string' && entry.reason.trim() ? entry.reason.trim() : 'DP-06/FG-05 reconciled removal';
        appliedMediaRemovals += Number(db.prepare(`
          UPDATE community_media_items
          SET moderation_status = 'removed', source_url = NULL, description = '[removed]',
              moderated_by = ?, moderated_at = ?, moderation_reason = ?, revision = revision + 1
          WHERE media_id = ?
        `).run(confirmedByRef, new Date(now).toISOString(), reason, entry.mediaId).changes);
      }

      for (const entry of chronicleArchives) {
        if (!entry || typeof entry.entryId !== 'string' || !entry.entryId.trim()) {
          throw new Error('invalid_chronicle_archive_entry');
        }
        appliedChronicleArchives += Number(db.prepare(`
          UPDATE community_chronicle_entries
          SET status = 'archived', revision = revision + 1, updated_by_ref = ?, updated_at = ?
          WHERE entry_id = ?
        `).run(confirmedByRef, now, entry.entryId).changes);
      }

      for (const entry of achievementArchives) {
        if (!entry || typeof entry.achievementId !== 'string' || !entry.achievementId.trim()) {
          throw new Error('invalid_achievement_archive_entry');
        }
        appliedAchievementArchives += Number(db.prepare(`
          UPDATE community_achievements
          SET status = 'archived', revision = revision + 1, updated_by_ref = ?, updated_at = ?
          WHERE achievement_id = ?
        `).run(confirmedByRef, now, entry.achievementId).changes);
      }

      // 5. Replay post-backup automation policy changes (MAC-06 mandatory guards cannot be disabled).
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

      // 6. Replay DP-06/DP-07 processing restrictions so restrictions are never lost on restore.
      for (const entry of processingRestrictions) {
        if (!entry || typeof entry.restrictionId !== 'string' || !entry.restrictionId.trim()
          || typeof entry.subjectRef !== 'string' || !entry.subjectRef.trim()
          || !VALID_RESTRICTION_SCOPES.has(entry.scope)
          || !VALID_RESTRICTION_STATUSES.has(entry.status)
          || typeof entry.reason !== 'string' || !entry.reason.trim()) {
          throw new Error('invalid_processing_restriction_entry');
        }
        db.prepare(`
          INSERT INTO community_processing_restrictions (
            restriction_id, subject_ref, scope, status, reason, recorded_by_ref, recorded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(restriction_id) DO UPDATE SET
            subject_ref = excluded.subject_ref,
            scope = excluded.scope,
            status = excluded.status,
            reason = excluded.reason,
            recorded_by_ref = excluded.recorded_by_ref,
            recorded_at = excluded.recorded_at
        `).run(entry.restrictionId.trim(), entry.subjectRef.trim(), entry.scope, entry.status, entry.reason.trim(), confirmedByRef, now);
        appliedProcessingRestrictions += 1;
      }

      // 7. Replay CR-02 / DP-07 / FG-05 pending & completed external obligations.
      for (const entry of pendingExternalObligations) {
        if (!entry || typeof entry.obligationId !== 'string' || !entry.obligationId.trim()
          || typeof entry.subjectRef !== 'string' || !entry.subjectRef.trim()
          || !VALID_OBLIGATION_SYSTEMS.has(entry.targetSystem)
          || !VALID_OBLIGATION_ACTIONS.has(entry.action)
          || !VALID_OBLIGATION_STATUSES.has(entry.status)
          || typeof entry.reason !== 'string' || !entry.reason.trim()) {
          throw new Error('invalid_external_obligation_entry');
        }
        const completedAt = entry.status === 'confirmed_completed' ? now : null;
        db.prepare(`
          INSERT INTO community_recovery_obligations (
            obligation_id, subject_ref, target_system, action, status, reason, recorded_by_ref, recorded_at, completed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(obligation_id) DO UPDATE SET
            subject_ref = excluded.subject_ref,
            target_system = excluded.target_system,
            action = excluded.action,
            status = excluded.status,
            reason = excluded.reason,
            recorded_by_ref = excluded.recorded_by_ref,
            recorded_at = excluded.recorded_at,
            completed_at = excluded.completed_at
        `).run(entry.obligationId.trim(), entry.subjectRef.trim(), entry.targetSystem, entry.action, entry.status, entry.reason.trim(), confirmedByRef, now, completedAt);
        appliedObligations += 1;
      }

      // Replay digest-only suppressions so later roster imports cannot restore deleted identities.
      // A suppression is not proof that the restored backup has erased its personal data;
      // keep the recovery gate locked until an existing erasure policy can prove that fact.
      const backupCreatedAtMs = Number(gate.backup_created_at);
      for (const entry of rosterImportSuppressions) {
        if (!entry || typeof entry.suppressionRef !== 'string' || !entry.suppressionRef.trim()
          || !['legacy-source-id', 'steam-id64'].includes(entry.digestKind)
          || typeof entry.subjectDigest !== 'string' || !/^[a-f0-9]{64}$/.test(entry.subjectDigest)
          || typeof entry.sourceRef !== 'string' || !entry.sourceRef.trim()
          || typeof entry.evidenceRef !== 'string' || !entry.evidenceRef.trim()
          || typeof entry.recordedBy !== 'string' || !entry.recordedBy.trim()
          || typeof entry.recordedAt !== 'string' || !Number.isFinite(Date.parse(entry.recordedAt))
          || Date.parse(entry.recordedAt) <= backupCreatedAtMs
          || Date.parse(entry.recordedAt) > parsedLedger.coverageThroughMs) {
          throw new Error('invalid_roster_import_suppression_entry');
        }
        const normalized = {
          suppressionRef: entry.suppressionRef.trim(), digestKind: entry.digestKind,
          subjectDigest: entry.subjectDigest, sourceRef: entry.sourceRef.trim(),
          evidenceRef: entry.evidenceRef.trim(), recordedBy: entry.recordedBy.trim(),
          recordedAt: entry.recordedAt,
        };
        const existing = db.prepare(`
          SELECT suppression_ref, digest_kind, subject_digest, source_ref, evidence_ref, recorded_by, recorded_at
          FROM community_roster_import_suppressions
          WHERE suppression_ref = ? OR (digest_kind = ? AND subject_digest = ?)
        `).all(normalized.suppressionRef, normalized.digestKind, normalized.subjectDigest);
        if (existing.length > 0) {
          const exact = existing.length === 1
            && existing[0].suppression_ref === normalized.suppressionRef
            && existing[0].digest_kind === normalized.digestKind
            && existing[0].subject_digest === normalized.subjectDigest
            && existing[0].source_ref === normalized.sourceRef
            && existing[0].evidence_ref === normalized.evidenceRef
            && existing[0].recorded_by === normalized.recordedBy
            && existing[0].recorded_at === normalized.recordedAt;
          if (!exact) throw new Error('roster_import_suppression_conflict');
          continue;
        }
        db.prepare(`
          INSERT INTO community_roster_import_suppressions (
            suppression_ref, digest_kind, subject_digest, source_ref, evidence_ref, recorded_by, recorded_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(normalized.suppressionRef, normalized.digestKind, normalized.subjectDigest,
          normalized.sourceRef, normalized.evidenceRef, normalized.recordedBy, normalized.recordedAt);
        appliedRosterImportSuppressions += 1;
      }
      pendingSuppressionErasures = db.prepare(`
        SELECT recorded_at FROM community_roster_import_suppressions
      `).all().filter(row => {
        const recordedAtMs = Date.parse(row.recorded_at);
        return !Number.isFinite(recordedAtMs) || recordedAtMs > backupCreatedAtMs;
      }).length;

      // 8. Strict completeness check on ALL mandatory MAC-06 controls (absence IS a violation!).
      for (const mandatoryKey of MANDATORY_AUTOMATION_CONTROLS) {
        const row = db.prepare(`
          SELECT control_key, enabled, mode FROM community_automation_controls
          WHERE control_key = ?
        `).get(mandatoryKey);
        if (!row) {
          throw new Error(`mandatory_guard_missing:${mandatoryKey}`);
        }
        if (row.enabled !== 1 || row.mode !== 'enforced') {
          throw new Error(`mandatory_guard_violated:${mandatoryKey}`);
        }
      }

      // 9. Check whether any mandatory recovery obligation remains pending.
      //    If pending obligations remain, persist all reconciled records but KEEP the recovery gate LOCKED!
      unresolvedObligations = db.prepare(`
        SELECT obligation_id, subject_ref, target_system, action, reason
        FROM community_recovery_obligations
        WHERE status = 'pending'
        ORDER BY recorded_at ASC
      `).all();

      const nextGateState = unresolvedObligations.length === 0 && pendingSuppressionErasures === 0
        ? 'open' : 'locked_pending_reconciliation';
      db.prepare(`
        UPDATE community_recovery_gate
        SET state = ?,
            reconciled_by_ref = ?,
            reconciled_at = ?,
            reconciled_ledger_sha256 = ?,
            authority_key_fingerprint = ?,
            updated_at = ?
        WHERE gate_id = 'primary'
      `).run(nextGateState, confirmedByRef, now, verifiedLedgerSha256, authorityKeyFingerprint, now);

      db.prepare(`
        INSERT INTO community_admin_audit (
          audit_id, category, target_key, action, actor_ref, previous_state, next_state, reason, recorded_at
        ) VALUES (?, 'automation_control', 'community_recovery_gate', ?, ?, 'locked_pending_reconciliation', ?, ?, ?)
      `).run(
        makeAuditId('recaudit'),
        nextGateState === 'open' ? 'reconcile_restore'
          : unresolvedObligations.length > 0 ? 'reconcile_restore_pending_obligations'
            : 'reconcile_restore_pending_suppression_erasure',
        confirmedByRef,
        nextGateState,
        `FG-05/DP-07 source=${parsedLedger.sourceId} ledger=${verifiedLedgerSha256.slice(0, 12)} auth=${authorityKeyFingerprint.slice(0, 12)} revocations=${appliedRevocations} grantRevocations=${appliedTechnicalGrantRevocations} media=${appliedMediaRemovals} chronicle=${appliedChronicleArchives} achievements=${appliedAchievementArchives} policies=${appliedPolicies} restrictions=${appliedProcessingRestrictions} obligations=${appliedObligations} pendingObligations=${unresolvedObligations.length} rosterSuppressions=${appliedRosterImportSuppressions} pendingSuppressionErasures=${pendingSuppressionErasures}`,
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
  if (inspection.integrity !== 'ok' || inspection.foreignKeyViolations !== 0) {
    throw new Error('Post-reconciliation integrity check failed');
  }
  if (unresolvedObligations.length > 0) {
    return {
      status: 'locked_pending_obligations',
      ledgerSha256: verifiedLedgerSha256,
      authorityKeyFingerprint,
      appliedRevocations,
      appliedTechnicalGrantRevocations,
      appliedMediaRemovals,
      appliedChronicleArchives,
      appliedAchievementArchives,
      appliedPolicies,
      appliedProcessingRestrictions,
      appliedObligations,
      appliedRosterImportSuppressions,
      pendingSuppressionErasures,
      unresolvedObligations,
      inspection,
    };
  }
  if (pendingSuppressionErasures > 0) {
    return {
      status: 'locked_pending_suppression_erasure',
      ledgerSha256: verifiedLedgerSha256,
      authorityKeyFingerprint,
      appliedRevocations,
      appliedTechnicalGrantRevocations,
      appliedMediaRemovals,
      appliedChronicleArchives,
      appliedAchievementArchives,
      appliedPolicies,
      appliedProcessingRestrictions,
      appliedObligations,
      appliedRosterImportSuppressions,
      pendingSuppressionErasures,
      unresolvedObligations: [],
      inspection,
    };
  }
  if (inspection.recoveryGateState !== 'open' || !inspection.mandatoryGuardsEnforced) {
    throw new Error('Post-reconciliation verification failed');
  }

  return {
    status: 'reconciled_open',
    ledgerSha256: verifiedLedgerSha256,
    authorityKeyFingerprint,
    appliedRevocations,
    appliedTechnicalGrantRevocations,
    appliedMediaRemovals,
    appliedChronicleArchives,
    appliedAchievementArchives,
    appliedPolicies,
    appliedProcessingRestrictions,
    appliedObligations,
    appliedRosterImportSuppressions,
    pendingSuppressionErasures,
    unresolvedObligations: [],
    inspection,
  };
}

function readKeyFromEnv(pemEnv, fileEnv) {
  if (process.env[pemEnv]?.trim()) return process.env[pemEnv];
  if (process.env[fileEnv]?.trim()) return readFileSync(process.env[fileEnv], 'utf8');
  return '';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , command, arg1, arg2, arg3, arg4] = process.argv;
  if (command === 'backup' && arg1 && arg2) {
    console.log(JSON.stringify(backupD1Database(arg1, arg2, arg3), null, 2));
  } else if (command === 'verify' && arg1) {
    const result = verifyD1Backup(arg1, arg2);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== 'verified') process.exitCode = 1;
  } else if (command === 'restore' && arg1 && arg2) {
    console.log(JSON.stringify(restoreD1Backup(arg1, arg2, arg3 ? { manifestPath: arg3 } : {}), null, 2));
  } else if (command === 'reconcile' && arg1 && arg2 && arg3 && arg4) {
    const ledger = JSON.parse(readFileSync(arg2, 'utf8'));
    const authorityAttestation = JSON.parse(readFileSync(arg3, 'utf8'));
    const trustedLedgerPublicKeyPem = readKeyFromEnv('MAD_TRUSTED_LEDGER_PUBLIC_KEY_PEM', 'MAD_TRUSTED_LEDGER_PUBLIC_KEY_FILE');
    const trustedAuthorityPublicKeyPem = readKeyFromEnv('MAD_TRUSTED_AUTHORITY_PUBLIC_KEY_PEM', 'MAD_TRUSTED_AUTHORITY_PUBLIC_KEY_FILE');
    console.log(JSON.stringify(reconcileRestoredD1Database(arg1, {
      ledger,
      authorityAttestation,
      confirmedByRef: arg4,
      trustedLedgerPublicKeyPem,
      trustedAuthorityPublicKeyPem,
    }), null, 2));
  } else {
    throw new Error(
      'Usage:\n'
      + '  node tools/d1-operational-recovery.mjs backup <source.sqlite> <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs verify <backup.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs restore <backup.sqlite> <target.sqlite> [manifest.json]\n'
      + '  node tools/d1-operational-recovery.mjs reconcile <restored.sqlite> <signed-ledger.json> <authority-attestation.json> <confirmedByRef>',
    );
  }
}
