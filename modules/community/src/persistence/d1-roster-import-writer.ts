import { preflightRosterCandidates } from '../roster-preflight.ts';

export type RosterImportBound =
  | Readonly<{ status: 'confirmed'; value: string; precision: 'instant' | 'day' | 'approximate'; evidenceRef: string }>
  | Readonly<{ status: 'unknown'; evidenceRef: string }>;
export type RosterImportEnd = RosterImportBound | Readonly<{ status: 'open'; evidenceRef: string }>;

export type RosterImportCandidate = Readonly<{
  sourceRecordRef: string;
  sourceRecordId: string;
  suppressionSourceIds?: readonly string[];
  suppressionSteamSubjects?: readonly string[];
  ownerRecordId?: string;
  sourceKind?: 'pinned-source' | 'owner-update' | 'unresolved';
  steamSourceEvidence?: Readonly<{ subject: string; evidenceRef: string }>;
  identityStatus: 'confirmed' | 'unknown' | 'conflicted';
  identityEvidenceRef: string;
  currentMembership: 'active' | 'former' | 'unknown';
  membershipEvidenceRef: string;
  role: string | null;
  roleEvidenceRef: string;
  nickname: string;
  nicknameEvidenceRef: string;
  nicknameConfirmedAt: string;
  periods: readonly Readonly<{
    periodRef: string;
    start: RosterImportBound;
    end: RosterImportEnd;
    evidenceRef: string;
    confirmedBy: string;
    confirmedAt: string;
  }>[];
  steam?: Readonly<{ subject: string; evidenceRef: string; confirmedBy: string; confirmedAt: string; accountLinkRef: string }>;
  mapping?: Readonly<{ sourceRecordId: string; personRef: string; evidenceRef: string; receiptRef: string; nicknamePeriodRef: string; confirmedBy: string }>;
}>;

export type RosterImportSuppression = Readonly<{
  suppressionRef: string;
  digestKind: 'legacy-source-id' | 'steam-id64';
  subjectDigest: string;
  sourceRef: string;
  evidenceRef: string;
  recordedBy: string;
  recordedAt: string;
}>;

export type RosterImportInput = Readonly<{
  sourceRef: string;
  sourceSnapshotRef: string;
  recordedAt: string;
  candidates: readonly RosterImportCandidate[];
  suppressions: readonly RosterImportSuppression[];
}>;

export type RosterImportSummary = Readonly<{
  mode: 'dry-run' | 'write';
  result: 'planned' | 'written' | 'held' | 'conflict' | 'unauthorized' | 'unavailable';
  eligible: number;
  held: number;
  suppressed: number;
  written: number;
}>;

export type RosterImportTarget = Readonly<{
  bindingName: string;
  databaseName: string;
  databaseId: string;
  isolated: boolean;
}>;

export type RosterImportAuthorizationPort = Readonly<{
  authorize(input: Readonly<{
    target: RosterImportTarget;
    sourceRef: string;
    candidateCount: number;
    accessRevision?: string;
    bootstrapContext?: Readonly<{
      planDigest: string;
      ownerDocumentDigest: string;
      sourceSnapshotDigest: string;
      targetObservationDigest: string;
    }>;
  }>): Promise<Readonly<{
    allowed: true;
    scope: 'current-roster-write';
    sourceRef: string;
    databaseName: string;
    databaseId: string;
    accessRevision: string;
    expiresAt: string;
    actorRef?: string;
    bootstrapContext?: Readonly<{
      planDigest: string;
      ownerDocumentDigest: string;
      sourceSnapshotDigest: string;
      targetObservationDigest: string;
    }>;
  }> | Readonly<{ allowed: false }>>;
}>;

type ImportDatabase = Pick<D1Database, 'prepare'> & Partial<Pick<D1Database, 'batch'>>;
type PlannedRow = Readonly<{ candidate: RosterImportCandidate; payloadDigest: string }>;
type Plan = Readonly<{ rows: readonly PlannedRow[]; held: number; suppressed: number }>;

const roleValues = new Set([
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
  'Ancient', 'Legend', 'Member', 'MAD Junior', 'Candidate', 'MAD VISA', 'Guest',
]);
const sha256Pattern = /^[a-f0-9]{64}$/;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isIsoInstant(value: string): boolean {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!match || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return false;
  const day = new Date(`${match[1]}T00:00:00.000Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1]
    && Number.isFinite(Date.parse(value));
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

async function digest(value: string): Promise<string> {
  const result = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(result)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function boundValue(bound: RosterImportBound | RosterImportEnd): string | null {
  return bound.status === 'confirmed' ? bound.value : null;
}

function boundPrecision(bound: RosterImportBound | RosterImportEnd): string | null {
  return bound.status === 'confirmed' ? bound.precision : null;
}

function validBound(bound: RosterImportBound | RosterImportEnd): boolean {
  if (!bound.evidenceRef.trim()) return false;
  if (bound.status === 'open' || bound.status === 'unknown') return true;
  if (bound.precision === 'approximate') return /^\d{4}-\d{2}-\d{2}$/.test(bound.value)
    ? validDay(bound.value) : isIsoInstant(bound.value);
  if (bound.precision === 'day') {
    const parsed = new Date(`${bound.value}T00:00:00.000Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(bound.value) && Number.isFinite(parsed.getTime())
      && parsed.toISOString().slice(0, 10) === bound.value;
  }
  return isIsoInstant(bound.value);
}

function intervalSortValue(bound: RosterImportBound): number | null {
  if (bound.status !== 'confirmed' || bound.precision === 'approximate') return null;
  return bound.precision === 'day' ? Date.parse(`${bound.value}T00:00:00.000Z`) : Date.parse(bound.value);
}

function validDay(value: string): boolean {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(parsed.getTime())
    && parsed.toISOString().slice(0, 10) === value;
}

function validateCandidate(candidate: RosterImportCandidate): boolean {
  if (!candidate.sourceRecordRef.trim() || !candidate.sourceRecordId.trim()
    || (candidate.suppressionSourceIds !== undefined && (!Array.isArray(candidate.suppressionSourceIds)
      || !candidate.suppressionSourceIds.every(value => typeof value === 'string' && value.trim().length > 0)))
    || (candidate.suppressionSteamSubjects !== undefined && (!Array.isArray(candidate.suppressionSteamSubjects)
      || !candidate.suppressionSteamSubjects.every(value => typeof value === 'string' && value.trim().length > 0)))
    || candidate.identityStatus !== 'confirmed' || !candidate.identityEvidenceRef.trim()
    || !candidate.membershipEvidenceRef.trim() || !candidate.roleEvidenceRef.trim()
    || !candidate.role || !roleValues.has(candidate.role) || !candidate.nickname.trim()
    || candidate.nickname.length > 80 || !candidate.nicknameEvidenceRef.trim()
    || !isIsoInstant(candidate.nicknameConfirmedAt) || candidate.periods.length === 0) return false;
  if (candidate.steam && (!/^(0|[1-9][0-9]{0,19})$/.test(candidate.steam.subject)
    || !candidate.steam.evidenceRef.trim() || !candidate.steam.confirmedBy.trim()
    || !candidate.steam.accountLinkRef.trim() || !isIsoInstant(candidate.steam.confirmedAt))) return false;
  if (!candidate.mapping || candidate.mapping.sourceRecordId !== candidate.sourceRecordId
    || !candidate.mapping.personRef.trim() || !candidate.mapping.evidenceRef.trim()
    || !candidate.mapping.receiptRef.trim() || !candidate.mapping.nicknamePeriodRef.trim()
    || !candidate.mapping.confirmedBy.trim()) return false;
  if (candidate.periods.some(period => !period.periodRef.trim() || !period.evidenceRef.trim()
    || !period.confirmedBy.trim() || !isIsoInstant(period.confirmedAt)
    || !validBound(period.start) || !validBound(period.end))) return false;

  const sorted = [...candidate.periods].sort((a, b) => {
    const av = intervalSortValue(a.start), bv = intervalSortValue(b.start);
    if (av !== null && bv !== null) return av - bv || a.periodRef.localeCompare(b.periodRef, 'en');
    if (av !== null) return -1;
    if (bv !== null) return 1;
    return a.periodRef.localeCompare(b.periodRef, 'en');
  });
  if ((candidate.currentMembership === 'active') !== (sorted.at(-1)?.end.status === 'open')) return false;
  if (candidate.currentMembership === 'unknown') return false;
  if (sorted.length > 1 && sorted.some((period, index) => period.start.status === 'unknown'
    || (index < sorted.length - 1 && period.end.status !== 'confirmed')
    || (index === sorted.length - 1 && period.end.status !== (candidate.currentMembership === 'active' ? 'open' : 'confirmed')))) return false;
  if (sorted.length > 1 && sorted.some(period => (period.start.status === 'confirmed' && period.start.precision === 'approximate')
    || (period.end.status === 'confirmed' && period.end.precision === 'approximate'))) return false;
  if (sorted.length === 1 && ((sorted[0]!.start.status === 'confirmed' && sorted[0]!.start.precision === 'approximate')
    || (sorted[0]!.end.status === 'confirmed' && sorted[0]!.end.precision === 'approximate'))) return true;
  let previousEnd: number | null = null;
  for (const period of sorted) {
    if (period.start.status === 'unknown') continue;
    const start = intervalSortValue(period.start);
    const end = period.end.status === 'confirmed' ? intervalSortValue(period.end) : null;
    if (start === null || (period.end.status === 'confirmed' && (end === null || end <= start))) return false;
    if (previousEnd !== null && start < previousEnd) return false;
    if (period.end.status === 'open') {
      if (period !== sorted.at(-1)) return false;
    } else if (period.end.status === 'confirmed') previousEnd = end;
  }
  return true;
}

async function planImport(
  input: RosterImportInput,
  existingSuppressionDigests: readonly Readonly<{ digestKind: string; subjectDigest: string }>[],
): Promise<Plan> {
  const suppressionSet = new Set<string>();
  for (const item of [...existingSuppressionDigests, ...input.suppressions]) {
    if (sha256Pattern.test(item.subjectDigest)) suppressionSet.add(`${item.digestKind}:${item.subjectDigest}`);
  }

  // Compute all suppression matches before reading source mappings or constructing canonical rows.
  const suppressionMatches = new Set<RosterImportCandidate>();
  for (const candidate of input.candidates) {
    const legacyDigests = await Promise.all([candidate.sourceRecordId, ...(candidate.suppressionSourceIds ?? [])].map(digest));
    const steamDigests = await Promise.all([...(candidate.suppressionSteamSubjects ?? []), ...(candidate.steam ? [candidate.steam.subject] : [])].map(digest));
    if (legacyDigests.some(value => suppressionSet.has(`legacy-source-id:${value}`))
      || steamDigests.some(value => suppressionSet.has(`steam-id64:${value}`))) {
      suppressionMatches.add(candidate);
    }
  }

  const remaining = input.candidates.filter(candidate => !suppressionMatches.has(candidate));
  const malformed = remaining.filter(candidate => !validateCandidate(candidate));
  const valid = remaining.filter(candidate => validateCandidate(candidate));
  const preflight = preflightRosterCandidates(valid.map(candidate => ({
    candidateKey: candidate.sourceRecordRef,
    personRef: candidate.mapping!.personRef,
    identityStatus: candidate.identityStatus,
    membershipStatus: candidate.currentMembership,
    steamSubjects: candidate.steam ? [candidate.steam.subject] : [],
    membershipPeriodEvidence: 'confirmed' as const,
    deletionSuppressionCheck: 'clear' as const,
  })));
  const decisions = new Map(preflight.rows.map(row => [row.candidateKey, row.decision]));
  const eligible = valid.filter(candidate => decisions.get(candidate.sourceRecordRef) === 'classified-no-write');
  const rows = await Promise.all(eligible.map(async candidate => ({
    candidate,
    payloadDigest: await digest(canonical({ sourceRef: input.sourceRef, sourceSnapshotRef: input.sourceSnapshotRef, candidate })),
  })));
  const duplicateRefs = input.candidates.length !== new Set(input.candidates.map(candidate => candidate.sourceRecordRef)).size;
  return Object.freeze({
    rows: duplicateRefs ? Object.freeze([]) : Object.freeze(rows),
    held: malformed.length + valid.length - eligible.length + (duplicateRefs ? input.candidates.length : 0),
    suppressed: suppressionMatches.size,
  });
}

function conflictMessage(error: unknown): boolean {
  return error instanceof Error && /roster import payload conflict|constraint failed|UNIQUE constraint failed/i.test(error.message);
}

/**
 * Explicit, offline roster import writer. Calling run() with no options is a pure dry-run.
 * Writes require a confirmed isolated target plus a separate scoped authorization port;
 * this adapter is intentionally not mounted on a public HTTP route.
 */
export class D1RosterImportWriter {
  private readonly db: ImportDatabase;
  private readonly authorize: RosterImportAuthorizationPort | undefined;

  constructor(db: D1Database, authorize?: RosterImportAuthorizationPort) {
    if (!isObject(db) || typeof db.prepare !== 'function') throw new TypeError('Roster import requires a D1 binding');
    this.db = db as ImportDatabase;
    this.authorize = authorize;
  }

  async run(input: RosterImportInput, options: Readonly<{ mode?: 'dry-run' }>
    | Readonly<{ mode: 'write'; target: RosterImportTarget; bootstrapContext?: Readonly<{
      planDigest: string; ownerDocumentDigest: string; sourceSnapshotDigest: string; targetObservationDigest: string;
    }> }> = {}): Promise<RosterImportSummary> {
    if (!input.sourceRef.trim() || !input.sourceSnapshotRef.trim() || !isIsoInstant(input.recordedAt)
      || input.suppressions.some(item => !item.suppressionRef.trim() || !sha256Pattern.test(item.subjectDigest)
        || !item.sourceRef.trim() || !item.evidenceRef.trim() || !item.recordedBy.trim() || !isIsoInstant(item.recordedAt))) {
      return summary(options.mode === 'write' ? 'write' : 'dry-run', 'held', 0, input.candidates.length, 0, 0);
    }
    if (options.mode !== 'write') {
      const plan = await planImport(input, []);
      return summary('dry-run', plan.held === 0 ? 'planned' : 'held', plan.rows.length, plan.held, plan.suppressed, 0);
    }
    const target = options.target;
    if (!this.authorize || !this.db.batch || target.bindingName !== 'DB'
      || target.databaseName !== 'mad-30-data-isolated' || !target.isolated
      || !target.databaseId.trim() || target.databaseId === 'local-only-placeholder') {
      return summary('write', 'unauthorized', 0, input.candidates.length, 0, 0);
    }
    try {
      const authorization = await this.authorize.authorize({ target, sourceRef: input.sourceRef,
        candidateCount: input.candidates.length, ...(options.bootstrapContext ? { bootstrapContext: options.bootstrapContext } : {}) });
      if (!authorization.allowed || authorization.scope !== 'current-roster-write'
        || authorization.sourceRef !== input.sourceRef || authorization.databaseName !== target.databaseName
        || authorization.databaseId !== target.databaseId || !authorization.accessRevision
        || !isIsoInstant(authorization.expiresAt) || Date.parse(authorization.expiresAt) <= Date.now()
        || (options.bootstrapContext && (!authorization.actorRef?.trim()
          || !authorization.bootstrapContext
          || authorization.bootstrapContext.planDigest !== options.bootstrapContext.planDigest
          || authorization.bootstrapContext.ownerDocumentDigest !== options.bootstrapContext.ownerDocumentDigest
          || authorization.bootstrapContext.sourceSnapshotDigest !== options.bootstrapContext.sourceSnapshotDigest
          || authorization.bootstrapContext.targetObservationDigest !== options.bootstrapContext.targetObservationDigest))) {
        return summary('write', 'unauthorized', 0, input.candidates.length, 0, 0);
      }
      const suppressionRead = await this.db.prepare(`
        SELECT digest_kind AS digestKind, subject_digest AS subjectDigest
          FROM community_roster_import_suppressions
      `).all<unknown>();
      if (!Array.isArray(suppressionRead.results) || !suppressionRead.results.every(row => isObject(row)
        && typeof row.digestKind === 'string' && typeof row.subjectDigest === 'string')) {
        return summary('write', 'unavailable', 0, input.candidates.length, 0, 0);
      }
      const plan = await planImport(input, suppressionRead.results as { digestKind: string; subjectDigest: string }[]);
      const statements: D1PreparedStatement[] = [];
      for (const suppression of input.suppressions) statements.push(this.db.prepare(`
        INSERT INTO community_roster_import_suppressions (
          suppression_ref, digest_kind, subject_digest, source_ref, evidence_ref, recorded_by, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(suppression_ref) DO NOTHING
      `).bind(suppression.suppressionRef, suppression.digestKind, suppression.subjectDigest,
        suppression.sourceRef, suppression.evidenceRef, suppression.recordedBy, suppression.recordedAt));

      const receiptStatementIndexes: number[] = [];
      for (const { candidate, payloadDigest } of plan.rows) {
        const mapping = candidate.mapping!;
        const legacyDigests = [...new Set(await Promise.all([candidate.sourceRecordId,
          ...(candidate.suppressionSourceIds ?? [])].map(digest)))];
        const steamDigests = [...new Set(await Promise.all([...(candidate.suppressionSteamSubjects ?? []),
          ...(candidate.steam ? [candidate.steam.subject] : [])].map(digest)))];
        const suppressionConditions = [
          ...legacyDigests.map(() => "(s.digest_kind = 'legacy-source-id' AND s.subject_digest = ?)"),
          ...steamDigests.map(() => "(s.digest_kind = 'steam-id64' AND s.subject_digest = ?)"),
        ];
        const suppressionBindings = [...legacyDigests, ...steamDigests];
        const suppressionGuard = `NOT EXISTS (
          SELECT 1 FROM community_roster_import_suppressions s
           WHERE ${suppressionConditions.join(' OR ')}
        )`;
        const where = `WHERE ${suppressionGuard}`;
        statements.push(this.db.prepare(`
          INSERT INTO community_roster_members (
            person_ref, revision, identity_status, membership_status, role_status, role_value
          ) SELECT ?, ?, 'confirmed', ?, 'confirmed', ? ${where}
          ON CONFLICT(person_ref) DO NOTHING
        `).bind(mapping.personRef, `roster-import:${payloadDigest}`, candidate.currentMembership, candidate.role, ...suppressionBindings));

        statements.push(this.db.prepare(`
          INSERT INTO community_nickname_periods (
            nickname_period_id, person_ref, nickname, status, source_kind, start_status, effective_from,
            effective_from_evidence_ref, end_status, effective_until, end_evidence_ref, evidence_ref,
            identity_link_evidence_ref, confirmed_by, confirmed_at
          ) SELECT ?, ?, ?, 'confirmed', 'roster-entry', 'confirmed', ?, ?, 'open', NULL, NULL, ?, ?, ?, ?
          WHERE ${suppressionGuard}
          ON CONFLICT(nickname_period_id) DO NOTHING
        `).bind(mapping.nicknamePeriodRef, mapping.personRef, candidate.nickname, candidate.nicknameConfirmedAt,
          candidate.nicknameEvidenceRef, candidate.nicknameEvidenceRef, mapping.evidenceRef,
          mapping.confirmedBy, candidate.nicknameConfirmedAt, ...suppressionBindings));

        if (candidate.steam) statements.push(this.db.prepare(`
          INSERT INTO community_external_account_links (
            account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
          ) SELECT ?, 'steam', ?, ?, 'confirmed', ?, ?, ?, NULL
          WHERE ${suppressionGuard}
            AND NOT EXISTS (
              SELECT 1 FROM community_external_account_links a
               WHERE a.provider = 'steam' AND a.subject = ? AND a.status = 'confirmed'
                 AND a.person_ref = ?
                 AND (a.valid_until IS NULL OR ? < a.valid_until)
            )
          ON CONFLICT(account_link_id) DO NOTHING
        `).bind(candidate.steam.accountLinkRef, candidate.steam.subject, mapping.personRef,
          candidate.steam.evidenceRef, candidate.steam.confirmedBy, candidate.steam.confirmedAt,
          ...suppressionBindings, candidate.steam.subject, mapping.personRef, candidate.steam.confirmedAt));

        for (const period of candidate.periods) {
          const periodDigest = await digest(canonical(period));
          statements.push(this.db.prepare(`
            INSERT INTO community_membership_periods (
              membership_period_id, person_ref, start_status, starts_at, start_precision, start_evidence_ref,
              end_status, ends_at, end_precision, end_evidence_ref, source_ref, evidence_ref,
              confirmed_by, confirmed_at, payload_digest
            ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${where}
            ON CONFLICT(membership_period_id) DO NOTHING
          `).bind(period.periodRef, mapping.personRef,
            period.start.status === 'confirmed' ? 'confirmed' : 'unknown', boundValue(period.start), boundPrecision(period.start), period.start.evidenceRef,
            period.end.status === 'open' ? 'open' : period.end.status === 'confirmed' ? 'closed' : 'unknown',
            boundValue(period.end), boundPrecision(period.end), period.end.evidenceRef,
            input.sourceRef, period.evidenceRef, period.confirmedBy, period.confirmedAt, periodDigest, ...suppressionBindings));
        }

        receiptStatementIndexes.push(statements.length);
        statements.push(this.db.prepare(`
          INSERT INTO community_roster_import_receipts (
            receipt_ref, source_ref, source_record_ref, person_ref, mapping_evidence_ref, identity_evidence_ref,
            membership_evidence_ref, role_evidence_ref, nickname_evidence_ref, payload_digest, recorded_at
          ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${where}
          ON CONFLICT(receipt_ref) DO NOTHING
        `).bind(mapping.receiptRef, input.sourceRef, candidate.sourceRecordRef, mapping.personRef,
          mapping.evidenceRef, candidate.identityEvidenceRef, candidate.membershipEvidenceRef,
          candidate.roleEvidenceRef, candidate.nicknameEvidenceRef, payloadDigest,
          input.recordedAt, ...suppressionBindings));
      }

      if (statements.length === 0) return summary('write', plan.rows.length ? 'written' : 'held', 0, plan.held, plan.suppressed, 0);
      if (plan.rows.length > 0) {
        const receiptRefs = plan.rows.map(row => row.candidate.mapping!.receiptRef);
        statements.push(this.db.prepare(`
          INSERT INTO community_roster_import_receipts (
            receipt_ref, source_ref, source_record_ref, person_ref, mapping_evidence_ref, identity_evidence_ref,
            membership_evidence_ref, role_evidence_ref, nickname_evidence_ref, payload_digest, recorded_at
          ) SELECT '', ?, '', '', '', '', '', '', '', ?, ?
          WHERE (SELECT COUNT(*) FROM community_roster_import_receipts
            WHERE receipt_ref IN (${receiptRefs.map(() => '?').join(',')})) != ?
        `).bind(input.sourceRef, '0'.repeat(64), input.recordedAt, ...receiptRefs, receiptRefs.length));
      }
      const batchResults = await this.db.batch(statements);
      const written = receiptStatementIndexes.reduce((sum, index) => sum + Number(batchResults[index]?.meta?.changes ?? 0), 0);
      return summary('write', plan.held ? 'held' : 'written', plan.rows.length, plan.held, plan.suppressed, written);
    } catch (error) {
      return summary('write', conflictMessage(error) ? 'conflict' : 'unavailable', 0, input.candidates.length, 0, 0);
    }
  }
}

function summary(
  mode: RosterImportSummary['mode'], result: RosterImportSummary['result'],
  eligible: number, held: number, suppressed: number, written: number,
): RosterImportSummary {
  return Object.freeze({ mode, result, eligible, held, suppressed, written });
}
