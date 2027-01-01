import { resolveConfirmedAccount, type ExternalAccount, type PersonId, type UtcInstant } from '../domain.ts';
import { currentNickname, currentRosterNickname } from '../nickname-history.ts';
import { D1NicknameHistoryStore } from './d1-nickname-history.ts';
import type { RosterDirectoryPort, RosterMemberRecord, RosterMembershipHistory } from '../roster-application.ts';
import type { MatchDateDto } from '../../../../packages/contracts/src/matches-http.ts';

const STEAM_ROLES = [
  'MAD DAD', 'President', 'Vice-President', 'Main Warden', 'Warden', 'Game Warden',
  'Ancient', 'Legend', 'Member', 'MAD Junior', 'Candidate', 'MAD VISA', 'Guest',
] as const;
type SteamRole = typeof STEAM_ROLES[number];
const ROLE_SET = new Set<string>(STEAM_ROLES);

type AccountLinkRow = {
  account_link_id: string;
  provider: string;
  subject: string;
  person_ref: string;
  status: string;
  evidence_ref: string | null;
  confirmed_by: string | null;
  valid_from: string | null;
  valid_until: string | null;
};

type RosterRow = {
  person_ref: string;
  revision: string;
  identity_status: string;
  membership_status: string;
  role_status: string;
  role_value: string | null;
};

type ReadResult<Row> = { results?: Row[]; success?: boolean };
type D1CommunityReadDatabase = Pick<D1Database, 'prepare'>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isD1Database(value: unknown): value is D1CommunityReadDatabase {
  return isRecord(value) && typeof value.prepare === 'function';
}

function validInstant(value: string | null): value is string | null {
  if (value === null) return true;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isAccountLinkRow(value: unknown): value is AccountLinkRow {
  if (!isRecord(value)) return false;
  return typeof value.account_link_id === 'string' && value.account_link_id.length > 0
    && typeof value.provider === 'string' && value.provider.length > 0
    && typeof value.subject === 'string' && value.subject.length > 0
    && typeof value.person_ref === 'string' && value.person_ref.length > 0
    && (value.status === 'confirmed' || value.status === 'pending' || value.status === 'disputed')
    && (value.evidence_ref === null || typeof value.evidence_ref === 'string')
    && (value.confirmed_by === null || typeof value.confirmed_by === 'string')
    && (value.valid_from === null || typeof value.valid_from === 'string') && validInstant(value.valid_from as string | null)
    && (value.valid_until === null || typeof value.valid_until === 'string') && validInstant(value.valid_until as string | null)
    && (value.status !== 'confirmed' || (typeof value.evidence_ref === 'string' && value.evidence_ref.length > 0
      && typeof value.confirmed_by === 'string' && value.confirmed_by.length > 0));
}

function isRosterRow(value: unknown): value is RosterRow {
  if (!isRecord(value)) return false;
  return typeof value.person_ref === 'string' && value.person_ref.length > 0
    && typeof value.revision === 'string' && value.revision.length > 0
    && (value.identity_status === 'confirmed' || value.identity_status === 'unknown' || value.identity_status === 'conflicted')
    && (value.membership_status === 'active' || value.membership_status === 'former' || value.membership_status === 'unknown')
    && (value.role_status === 'confirmed' || value.role_status === 'unknown')
    && (value.role_status === 'confirmed'
      ? typeof value.role_value === 'string' && ROLE_SET.has(value.role_value)
      : value.role_value === null);
}

function rowIsActive(row: AccountLinkRow, at: string): boolean {
  return (row.valid_from === null || row.valid_from <= at) && (row.valid_until === null || at < row.valid_until);
}

async function revisionForRows(rows: readonly AccountLinkRow[]): Promise<string> {
  // ExternalAccount has no stored revision. Hash effective facts so any change to the
  // current confirmed association invalidates an issued session without adding a revision source.
  const canonical = JSON.stringify([...rows].sort((a, b) => a.account_link_id.localeCompare(b.account_link_id, 'en')).map(row => [
    row.account_link_id, row.provider, row.subject, row.person_ref, row.status,
    row.evidence_ref, row.confirmed_by, row.valid_from, row.valid_until,
  ]));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return `identity-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** Community-owned D1 adapters for the existing Steam identity and current-membership ports. */
export class D1SteamAccountLinkResolver {
  private readonly database: D1CommunityReadDatabase;

  constructor(database: D1Database) {
    if (!isD1Database(database)) throw new TypeError('Steam account link reads require D1');
    this.database = database;
  }

  async resolveConfirmed(input: { provider: 'steam'; subject: string; at: number }): Promise<
    { status: 'confirmed'; personRef: string; evidenceRef: string; identityRevision: string } | { status: 'unknown' | 'conflicted' }
  > {
    if (!input || input.provider !== 'steam' || !/^(0|[1-9][0-9]{0,19})$/.test(input.subject)
      || !Number.isSafeInteger(input.at) || input.at < 0) return { status: 'unknown' };
    try {
      const rows = await this.database.prepare(`
        SELECT account_link_id, provider, subject, person_ref, status, evidence_ref, confirmed_by, valid_from, valid_until
          FROM community_external_account_links
         WHERE provider = ? AND subject = ?
         ORDER BY account_link_id COLLATE BINARY ASC
      `).bind(input.provider, input.subject).all<unknown>() as ReadResult<unknown>;
      if (rows.success === false || !Array.isArray(rows.results)) return { status: 'unknown' };
      if (!rows.results.every(isAccountLinkRow)) return { status: 'conflicted' };
      const at = new Date(input.at).toISOString();
      const accounts: ExternalAccount[] = rows.results.map(row => ({
        provider: row.provider,
        subject: row.subject,
        personId: row.person_ref as PersonId,
        status: row.status as ExternalAccount['status'],
        evidenceRef: row.evidence_ref,
        confirmedBy: row.confirmed_by,
        validFrom: row.valid_from as UtcInstant | null,
        validUntil: row.valid_until as UtcInstant | null,
      }));
      const resolution = resolveConfirmedAccount('steam', input.subject, at as UtcInstant, accounts);
      if (resolution.status !== 'confirmed') return { status: resolution.status };
      const activeConfirmedRows = rows.results.filter(row => row.status === 'confirmed' && rowIsActive(row, at));
      if (!activeConfirmedRows.some(row => row.person_ref === resolution.personId)) return { status: 'conflicted' };
      const selected = activeConfirmedRows
        .filter(row => row.person_ref === resolution.personId && row.evidence_ref === resolution.evidenceRef)
        .sort((a, b) => a.account_link_id.localeCompare(b.account_link_id, 'en'))[0];
      if (!selected) return { status: 'conflicted' };
      return Object.freeze({
        status: 'confirmed',
        personRef: selected.person_ref,
        evidenceRef: resolution.evidenceRef,
        identityRevision: await revisionForRows(activeConfirmedRows),
      });
    } catch {
      return { status: 'unknown' };
    }
  }
}

/** Current roster snapshot is the sole source for current membership, organizational role, and revision. */
export class D1SteamMembershipReader {
  private readonly database: D1CommunityReadDatabase;

  constructor(database: D1Database) {
    if (!isD1Database(database)) throw new TypeError('Steam membership reads require D1');
    this.database = database;
  }

  async currentMembership(personRef: string): Promise<
    { status: 'active'; communityRevision: string; organizationalRole: { status: 'confirmed'; value: SteamRole } | { status: 'unknown' } | { status: 'conflicted' } }
    | { status: 'inactive' | 'unknown' | 'conflicted' }
  > {
    if (typeof personRef !== 'string' || personRef.length === 0) return { status: 'unknown' };
    try {
      const row = await this.database.prepare(`
        SELECT person_ref, revision, identity_status, membership_status, role_status, role_value
          FROM community_roster_members
         WHERE person_ref = ?
         LIMIT 1
      `).bind(personRef).first<unknown>();
      if (row === null) return { status: 'unknown' };
      if (!isRosterRow(row) || row.person_ref !== personRef) return { status: 'conflicted' };
      if (row.identity_status === 'conflicted') return { status: 'conflicted' };
      if (row.identity_status === 'unknown' || row.membership_status === 'unknown') return { status: 'unknown' };
      if (row.membership_status === 'former') return { status: 'inactive' };
      const organizationalRole = row.role_status === 'confirmed'
        ? Object.freeze({ status: 'confirmed' as const, value: row.role_value as SteamRole })
        : Object.freeze({ status: 'unknown' as const });
      return Object.freeze({ status: 'active', communityRevision: row.revision, organizationalRole });
    } catch {
      return { status: 'unknown' };
    }
  }
}

/** Cross-module opaque profile references are supplied by the matches repository port. */
export interface CommunityRosterProfileReferencePort {
  profileReferenceFor(personId: string): Promise<string>;
  resolveProfileReference(reference: string): Promise<string | null>;
}

/** Community-owned active membership directory; no display name is inferred from Steam or raw identity data. */
export class D1SteamRosterDirectory implements RosterDirectoryPort {
  private readonly database: D1CommunityReadDatabase;
  private readonly references: CommunityRosterProfileReferencePort;
  private readonly nicknameHistory: D1NicknameHistoryStore;
  private readonly now: () => number;

  constructor(database: D1Database, references: CommunityRosterProfileReferencePort, now: () => number = Date.now) {
    if (!isD1Database(database) || typeof references?.profileReferenceFor !== 'function'
      || typeof references?.resolveProfileReference !== 'function') {
      throw new TypeError('Roster directory requires the canonical Community D1 binding and opaque profile reference port');
    }
    this.database = database;
    this.references = references;
    this.nicknameHistory = new D1NicknameHistoryStore(database);
    this.now = now;
  }

  async listMembers(): Promise<{ revision: string; items: readonly RosterMemberRecord[] }> {
    const result = await this.database.prepare(`
      SELECT person_ref, revision, identity_status, membership_status, role_status, role_value
        FROM community_roster_members
       ORDER BY person_ref COLLATE BINARY ASC
    `).all<unknown>() as ReadResult<unknown>;
    if (result.success === false || !Array.isArray(result.results) || !result.results.every(isRosterRow)) {
      throw new Error('Canonical community roster snapshot is unavailable or malformed');
    }
    const rows = result.results;
    const historyByPerson = await this.nicknameHistory.readPeoplePeriods(rows.map(row => row.person_ref));
    const histories = rows.map(row => {
      const periods = historyByPerson.get(row.person_ref);
      if (!periods) throw new Error('Canonical nickname history is unavailable for a roster member');
      return periods;
    });
    const canonical = JSON.stringify(rows.map(row => [
      row.person_ref, row.revision, row.identity_status, row.membership_status, row.role_status, row.role_value,
    ]).map((row, index) => [row, histories[index]]));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    const revision = `community-roster-${[...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
    const items = await Promise.all(rows.map((row, index) => this.toMember(row, histories[index] ?? [])));
    return Object.freeze({ revision, items: Object.freeze(items) });
  }

  async getMember(personId: string): Promise<RosterMemberRecord | null> {
    if (typeof personId !== 'string' || personId.length === 0) return null;
    const row = await this.database.prepare(`
      SELECT person_ref, revision, identity_status, membership_status, role_status, role_value
        FROM community_roster_members WHERE person_ref = ? LIMIT 1
    `).bind(personId).first<unknown>();
    if (row === null) return null;
    if (!isRosterRow(row) || row.person_ref !== personId) throw new Error('Canonical community roster row is malformed');
    const periods = await this.nicknameHistory.readPersonPeriods(personId);
    return this.toMember(row, periods);
  }

  /** Community owns membership intervals. Never infer an interval from match participation. */
  async readMembershipHistory(personId: string): Promise<RosterMembershipHistory | undefined> {
    try {
      const result = await this.database.prepare(`
        SELECT start_status, starts_at, start_precision, end_status, ends_at, end_precision
          FROM community_membership_periods
         WHERE person_ref = ?
         ORDER BY starts_at IS NULL, starts_at COLLATE BINARY, membership_period_id COLLATE BINARY
      `).bind(personId).all<{
        start_status: string; starts_at: string | null; start_precision: string | null;
        end_status: string; ends_at: string | null; end_precision: string | null;
      }>() as ReadResult<{
        start_status: string; starts_at: string | null; start_precision: string | null;
        end_status: string; ends_at: string | null; end_precision: string | null;
      }>;
      if (result.success === false || !Array.isArray(result.results)) return undefined;
      const date = (status: string, value: string | null, precision: string | null): MatchDateDto => {
        if (status !== 'confirmed' || typeof value !== 'string') return { status: 'unknown' };
        if (precision === 'day' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
          const instant = new Date(`${value}T00:00:00.000Z`);
          if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value) return { status: 'confirmed', precision: 'day', day: value };
        }
        if (precision === 'instant' && validInstant(value)) return { status: 'confirmed', precision: 'date-time', instant: value };
        // Approximate or unknown dates cannot be promoted to exact facts.
        return { status: 'unknown' };
      };
      const periods = result.results.map(row => ({
        from: date(row.start_status, row.starts_at, row.start_precision),
        to: row.end_status === 'open' ? null : date(row.end_status === 'closed' ? 'confirmed' : 'unknown', row.ends_at, row.end_precision),
      }));
      return periods.some(period => period.from.status === 'confirmed' || period.to?.status === 'confirmed') ? periods : 'unknown';
    } catch {
      // A failed read is not an assertion that membership history is unknown.
      return undefined;
    }
  }

  profileReferenceFor(personId: string): Promise<string> {
    return this.references.profileReferenceFor(personId);
  }

  resolveProfileReference(reference: string): Promise<string | null> {
    return this.references.resolveProfileReference(reference);
  }

  private async toMember(row: RosterRow, periods: Awaited<ReturnType<D1NicknameHistoryStore['readPersonPeriods']>>): Promise<RosterMemberRecord> {
    const resolveNickname = row.membership_status === 'active' && row.identity_status === 'confirmed'
      ? currentRosterNickname : currentNickname;
    const nickname = resolveNickname(periods, row.person_ref, new Date(this.now()).toISOString());
    const periodDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(periods)));
    const periodRevision = [...new Uint8Array(periodDigest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
    return Object.freeze({
      personId: row.person_ref,
      revision: `${row.revision}:nickname-${periodRevision}`,
      identityStatus: row.identity_status as RosterMemberRecord['identityStatus'],
      membershipStatus: row.membership_status as RosterMemberRecord['membershipStatus'],
      nickname: nickname.status === 'confirmed'
        ? Object.freeze({ status: 'confirmed' as const, value: nickname.nickname })
        : Object.freeze({ status: 'unknown' as const }),
      role: row.role_status === 'confirmed'
        ? Object.freeze({ status: 'confirmed' as const, value: row.role_value! })
        : Object.freeze({ status: 'unknown' as const }),
    });
  }
}

/** Ready-to-inject Community ports; the same D1 binding must be used for the session store. */
export function createD1SteamCommunityReaders(database: D1Database): Readonly<{
  accountLinks: D1SteamAccountLinkResolver;
  memberships: D1SteamMembershipReader;
}> {
  return Object.freeze({
    accountLinks: new D1SteamAccountLinkResolver(database),
    memberships: new D1SteamMembershipReader(database),
  });
}
