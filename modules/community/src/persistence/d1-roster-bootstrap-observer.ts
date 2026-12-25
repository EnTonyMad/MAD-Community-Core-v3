import type { RosterImportTarget } from './d1-roster-import-writer.ts';
import type { RosterBootstrapTargetObservation, RosterBootstrapTargetObservationPort } from './roster-bootstrap-executor.ts';
import type { RosterBootstrapTargetIdentity } from './roster-bootstrap-planner.ts';

type D1ReadDatabase = Pick<D1Database, 'prepare'> & Partial<Pick<D1Database, 'batch'>>;

export type RosterBootstrapTargetReadGate = Readonly<{
  verify(input: Readonly<{ target: RosterImportTarget; purpose: 'roster-bootstrap-observation' }>): Promise<Readonly<{
    allowed: true;
    databaseName: string;
    databaseId: string;
    accessRevision: string;
    expiresAt: string;
    recoveryGateEvidenceRef: string;
  }> | Readonly<{ allowed: false }>>;
}>;

type D1Rows = Readonly<{ results: readonly unknown[] }>;

function rows(value: unknown): readonly Record<string, unknown>[] {
  if (!value || typeof value !== 'object' || (value as { success?: unknown }).success === false
    || !Array.isArray((value as D1Rows).results)) throw new Error('Target observation incomplete');
  const results = (value as D1Rows).results;
  if (!results.every(row => row && typeof row === 'object' && !Array.isArray(row))) throw new Error('Target observation incomplete');
  return results as readonly Record<string, unknown>[];
}

function count(value: unknown): number {
  const row = rows(value)[0];
  if (!row || typeof row.count !== 'number' || !Number.isSafeInteger(row.count) || row.count < 0) throw new Error('Target observation incomplete');
  return row.count;
}

function validInstant(value: string): boolean {
  const date = Date.parse(value);
  return Number.isFinite(date) && new Date(date).toISOString() === value;
}

/**
 * Read-only observation adapter. A trusted host gate proves the exact D1 identity,
 * read authorization and recovery checkpoint. Seven reads execute in one read-only
 * D1 batch; absent tables, clipped results, dangling provenance or gate failures throw.
 */
export class D1RosterBootstrapTargetObserver implements RosterBootstrapTargetObservationPort {
  private readonly db: D1ReadDatabase;
  private readonly gate: RosterBootstrapTargetReadGate;
  private readonly now: () => string;

  constructor(
    db: D1ReadDatabase,
    gate: RosterBootstrapTargetReadGate,
    now: () => string = () => new Date().toISOString(),
  ) { this.db = db; this.gate = gate; this.now = now; }

  async observe(target: RosterImportTarget): Promise<RosterBootstrapTargetObservation> {
    const startedAt = this.now();
    if (!validInstant(startedAt) || !target.isolated || target.bindingName !== 'DB'
      || target.databaseName !== 'mad-30-data-isolated' || !target.databaseId || !this.db.batch) {
      throw new Error('Target observation unavailable');
    }
    const gate = await this.gate.verify({ target, purpose: 'roster-bootstrap-observation' });
    if (!gate.allowed || gate.databaseName !== target.databaseName || gate.databaseId !== target.databaseId
      || !gate.accessRevision || !gate.recoveryGateEvidenceRef?.trim() || !validInstant(gate.expiresAt)
      || Date.parse(gate.expiresAt) <= Date.parse(startedAt)) throw new Error('Target observation unauthorized');

    const statements = [
      this.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN
        ('community_roster_members','community_external_account_links','community_roster_import_receipts',
         'community_membership_periods','community_nickname_periods','community_roster_import_suppressions')`),
      this.db.prepare('SELECT person_ref AS personRef FROM community_roster_members ORDER BY person_ref'),
      this.db.prepare('SELECT COUNT(*) AS count FROM community_roster_members'),
      this.db.prepare('SELECT receipt_ref AS receiptRef, source_record_ref AS sourceRecordRef, person_ref AS personRef FROM community_roster_import_receipts ORDER BY receipt_ref'),
      this.db.prepare('SELECT COUNT(*) AS count FROM community_roster_import_receipts'),
      this.db.prepare(`SELECT subject AS steamSubject, person_ref AS personRef FROM community_external_account_links
        WHERE provider = 'steam' AND status = 'confirmed' ORDER BY subject, person_ref`),
      this.db.prepare(`SELECT COUNT(*) AS count FROM community_external_account_links WHERE provider = 'steam' AND status = 'confirmed'`),
    ];
    let result: unknown[];
    try { result = await this.db.batch(statements) as unknown[]; }
    catch { throw new Error('Target observation incomplete'); }
    if (!Array.isArray(result) || result.length !== statements.length) throw new Error('Target observation incomplete');
    const schema = rows(result[0]);
    if (new Set(schema.map(row => row.name)).size !== 6) throw new Error('Target schema incomplete');
    const members = rows(result[1]);
    const memberCount = count(result[2]);
    const receipts = rows(result[3]);
    const receiptCount = count(result[4]);
    const steamLinks = rows(result[5]);
    const steamCount = count(result[6]);
    if (members.length !== memberCount || receipts.length !== receiptCount || steamLinks.length !== steamCount) {
      throw new Error('Target observation incomplete');
    }
    const personRefs = new Set<string>();
    for (const row of members) {
      if (typeof row.personRef !== 'string' || !row.personRef.trim() || personRefs.has(row.personRef)) throw new Error('Target observation incomplete');
      personRefs.add(row.personRef);
    }
    const byPerson = new Map<string, { sources: Set<string>; steam: Set<string>; receipts: Set<string> }>();
    for (const personRef of personRefs) byPerson.set(personRef, { sources: new Set(), steam: new Set(), receipts: new Set() });
    for (const row of receipts) {
      if (typeof row.receiptRef !== 'string' || !row.receiptRef.trim() || typeof row.sourceRecordRef !== 'string' || !row.sourceRecordRef.trim() || typeof row.personRef !== 'string'
        || !byPerson.has(row.personRef)) throw new Error('Target observation incomplete');
      byPerson.get(row.personRef)!.sources.add(row.sourceRecordRef);
      byPerson.get(row.personRef)!.receipts.add(row.receiptRef);
    }
    for (const row of steamLinks) {
      if (typeof row.steamSubject !== 'string' || !row.steamSubject.trim() || typeof row.personRef !== 'string'
        || !byPerson.has(row.personRef)) throw new Error('Target observation incomplete');
      byPerson.get(row.personRef)!.steam.add(row.steamSubject);
    }
    const identities: RosterBootstrapTargetIdentity[] = [];
    for (const [personRef, links] of byPerson) {
      const sources = [...links.sources];
      const steam = [...links.steam];
      const receipts = [...links.receipts];
      if (!sources.length && !steam.length && !receipts.length) identities.push(Object.freeze({ sourceRecordId: '', personRef }));
      else {
        for (const sourceRecordRef of sources) identities.push(Object.freeze({ sourceRecordId: '', sourceRecordRef, personRef,
          ...(receipts.length === 1 ? { receiptRef: receipts[0] } : {}) }));
        for (const receiptRef of receipts) identities.push(Object.freeze({ sourceRecordId: '', receiptRef, personRef }));
        for (const steamSubject of steam) identities.push(Object.freeze({ sourceRecordId: '', steamSubject, personRef }));
      }
    }
    const observedAt = this.now();
    if (!validInstant(observedAt) || Date.parse(observedAt) < Date.parse(startedAt) || Date.parse(gate.expiresAt) <= Date.parse(observedAt)) {
      throw new Error('Target observation expired');
    }
    return Object.freeze({ observedAt, accessRevision: gate.accessRevision, complete: true,
      recoveryGateEvidenceRef: gate.recoveryGateEvidenceRef, identities: Object.freeze(identities) });
  }
}
