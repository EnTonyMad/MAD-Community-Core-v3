import type { RosterListResponseDto, RosterMemberDto, RosterProfileResponseDto } from '../../../packages/contracts/src/roster-http.js';

export type RosterReadContext = { principalId: string; sessionId: string };
export type RosterReadField = 'memberProfile' | 'currentMadNickname' | 'organizationRole' | 'profileNickname' | 'profileRole' | 'membershipHistory' | 'matchHistory' | 'profileStatistics';
export type RosterReadDecision =
  | { allowed: true; accessRevision: string; fields: readonly RosterReadField[] }
  | { allowed: false; accessRevision: string };

export type RosterMemberRecord = {
  personId: string;
  revision: string;
  identityStatus: 'confirmed' | 'unknown' | 'conflicted';
  membershipStatus: 'active' | 'former' | 'unknown';
  nickname: { status: 'confirmed'; value: string } | { status: 'unknown' };
  role: { status: 'confirmed'; value: string } | { status: 'unknown' };
};

export interface RosterReadAccessPort {
  authorizeRoster(context: RosterReadContext): Promise<RosterReadDecision>;
  authorizeProfile(context: RosterReadContext, personId: string): Promise<RosterReadDecision>;
}

export type RosterMembershipHistory = NonNullable<RosterProfileResponseDto['membershipHistory']>;

export interface RosterDirectoryPort {
  listMembers(): Promise<{ revision: string; items: readonly RosterMemberRecord[] }>;
  getMember(personId: string): Promise<RosterMemberRecord | null>;
  /** Canonical Community periods, when supplied by the directory; separate from match snapshots. */
  readMembershipHistory?(personId: string): Promise<RosterMembershipHistory | undefined>;
  profileReferenceFor(personId: string): Promise<string>;
  resolveProfileReference(reference: string): Promise<string | null>;
}

export type RosterProfilePeriod = 'all' | 'current-month' | 'current-year' | 'custom';
export type RosterProfileRange = { period: RosterProfilePeriod; scope?: 'all' | 'historical' | 'strict'; scopeProvided?: boolean; projection?: 'analytics'; from?: string; to?: string; now?: string; conditional?: { ifNoneMatch: string | null; personId: string; accessRevision: string; fields: readonly RosterReadField[]; memberRevision: string } };
export type RosterAggregateProfile = {
  status: 'found';
  fields: Omit<RosterProfileResponseDto, 'projectionContext'>;
  etag?: string;
} | { status: 'unchanged'; etag: string } | { status: 'not-found' | 'invalid-period' | 'internal-error' };
export interface RosterMatchProfileReader {
  profile(context: RosterReadContext, profileRef: string, range: RosterProfileRange): Promise<RosterAggregateProfile>;
}

export type RosterListResult =
  | { status: 'ok'; value: RosterListResponseDto }
  | { status: 'restricted' | 'internal-error' };
export type RosterProfileResult =
  | { status: 'found'; value: RosterProfileResponseDto; etag?: string }
  | { status: 'unchanged'; etag: string }
  | { status: 'not-found' | 'invalid-period' | 'internal-error' };

const supportedFields: readonly RosterReadField[] = ['memberProfile', 'currentMadNickname', 'organizationRole', 'profileNickname', 'profileRole', 'membershipHistory', 'matchHistory', 'profileStatistics'];
function fieldsOf(decision: RosterReadDecision): readonly RosterReadField[] | null {
  if (!decision.allowed || !decision.accessRevision || !Array.isArray(decision.fields)) return null;
  const fields = [...new Set(decision.fields.filter((field): field is RosterReadField => supportedFields.includes(field)))].sort();
  return fields.length ? fields : null;
}
function sameFields(a: readonly RosterReadField[], b: readonly RosterReadField[]): boolean {
  return a.length === b.length && a.every((field, index) => field === b[index]);
}
function safeText(value: string): string | null {
  const text = value.trim();
  return text.length > 0 ? text.slice(0, 80) : null;
}
function safeMemberSummary(member: RosterMemberRecord, fields: readonly RosterReadField[], profileRef?: string): RosterMemberDto {
  const item: RosterMemberDto = {};
  if (profileRef) item.profileRef = profileRef;
  if (fields.includes('currentMadNickname')) item.nickname = member.nickname.status === 'confirmed' ? safeText(member.nickname.value) : null;
  if (fields.includes('organizationRole')) item.role = member.role.status === 'confirmed' ? safeText(member.role.value) : null;
  return item;
}

/** Active roster and member profile reads. Identity, membership and field grants are rechecked after each async read. */
export class RosterReadApplication {
  private readonly access: RosterReadAccessPort;
  private readonly directory: RosterDirectoryPort;
  private readonly matchProfiles: RosterMatchProfileReader;

  constructor(
    access: RosterReadAccessPort,
    directory: RosterDirectoryPort,
    matchProfiles: RosterMatchProfileReader,
  ) {
    this.access = access;
    this.directory = directory;
    this.matchProfiles = matchProfiles;
  }

  async list(context: RosterReadContext): Promise<RosterListResult> {
    let decision: RosterReadDecision;
    let snapshot: Awaited<ReturnType<RosterDirectoryPort['listMembers']>>;
    let references: (string | undefined)[];
    try {
      decision = await this.access.authorizeRoster(context);
      const fields = fieldsOf(decision);
      if (!fields) return { status: 'restricted' };
      snapshot = await this.directory.listMembers();
      references = await Promise.all(snapshot.items.map(member => member.membershipStatus === 'active' && member.identityStatus === 'confirmed' && fields.includes('memberProfile')
        ? this.directory.profileReferenceFor(member.personId)
        : undefined));
      const current = await this.access.authorizeRoster(context);
      const latest = await this.directory.listMembers();
      const finalDecision = await this.access.authorizeRoster(context);
      const currentFields = fieldsOf(current);
      const finalFields = fieldsOf(finalDecision);
      if (!currentFields || current.accessRevision !== decision.accessRevision || !sameFields(fields, currentFields)
        || !finalFields || finalDecision.accessRevision !== decision.accessRevision || !sameFields(fields, finalFields)
        || latest.revision !== snapshot.revision) return { status: 'restricted' };
      return { status: 'ok', value: {
        projectionContext: crypto.randomUUID(),
        items: snapshot.items.flatMap((member, index) => member.membershipStatus === 'active' && member.identityStatus === 'confirmed'
          ? [safeMemberSummary(member, fields, references[index])]
          : []),
      } };
    } catch {
      return { status: 'internal-error' };
    }
  }

  async profile(context: RosterReadContext, reference: string, range: RosterProfileRange, ifNoneMatch?: string | null): Promise<RosterProfileResult> {
    if (!['all', 'current-month', 'current-year', 'custom'].includes(range.period) || (range.period === 'custom' && (!range.from || !range.to))) return { status: 'invalid-period' };
    let personId: string | null;
    try { personId = await this.directory.resolveProfileReference(reference); } catch { return { status: 'not-found' }; }
    if (!personId) return { status: 'not-found' };

    try {
      const initial = await this.access.authorizeProfile(context, personId);
      const fields = fieldsOf(initial);
      if (!fields?.includes('memberProfile')) return { status: 'not-found' };
      const member = await this.directory.getMember(personId);
      if (!member || member.membershipStatus !== 'active' || member.identityStatus !== 'confirmed') return { status: 'not-found' };

      const readRange = range.projection === 'analytics' ? { ...range, now: range.now ?? new Date().toISOString() } : range;
      const aggregate = await this.matchProfiles.profile(context, reference, {
        ...readRange,
        ...(range.projection === 'analytics' && ifNoneMatch !== undefined ? {
          conditional: { ifNoneMatch, personId, accessRevision: initial.accessRevision, fields, memberRevision: member.revision },
        } : {}),
      });
      if (aggregate.status === 'unchanged') {
        const latestMember = await this.directory.getMember(personId);
        const current = await this.access.authorizeProfile(context, personId);
        const currentFields = fieldsOf(current);
        if (!currentFields?.includes('memberProfile') || current.accessRevision !== initial.accessRevision || !sameFields(fields, currentFields)
          || !latestMember || latestMember.membershipStatus !== 'active' || latestMember.identityStatus !== 'confirmed' || latestMember.revision !== member.revision) return { status: 'not-found' };
        return aggregate;
      }
      if (aggregate.status === 'invalid-period' || aggregate.status === 'internal-error') return { status: aggregate.status };
      const projection: Omit<RosterProfileResponseDto, 'projectionContext'> = {};
      if (fields.includes('profileNickname')) projection.nickname = member.nickname.status === 'confirmed' ? safeText(member.nickname.value) : null;
      if (fields.includes('profileRole')) projection.role = member.role.status === 'confirmed' ? safeText(member.role.value) : null;
      if (range.projection !== 'analytics' && fields.includes('membershipHistory') && this.directory.readMembershipHistory) {
        const history = await this.directory.readMembershipHistory(personId);
        if (history !== undefined) projection.membershipHistory = history;
      }
      if (aggregate.status === 'found') {
        const value = aggregate.fields;
        // Match snapshots and external observations never fill an unknown current nickname.
        if (fields.includes('profileRole') && member.role.status !== 'confirmed' && value.role !== undefined) projection.role = value.role;
        if (range.projection !== 'analytics' && fields.includes('membershipHistory') && !this.directory.readMembershipHistory && value.membershipHistory !== undefined) projection.membershipHistory = value.membershipHistory;
        if (fields.includes('matchHistory') && value.history !== undefined) projection.history = value.history.map(row => {
          const { cardRef, date, result, map } = row as { cardRef?: string; date?: NonNullable<RosterProfileResponseDto['history']>[number]['date']; result?: NonNullable<RosterProfileResponseDto['history']>[number]['result']; map?: NonNullable<RosterProfileResponseDto['history']>[number]['map'] };
          return {
            ...(range.scopeProvided && cardRef !== undefined ? { cardRef } : {}),
            ...(date ? { date } : {}),
            ...(result !== undefined ? { result } : {}),
            ...(map ? { map } : {}),
          };
        });
        if (fields.includes('profileStatistics') && value.statistics !== undefined) {
          if (range.scopeProvided || !value.statistics.sampleCoverage) projection.statistics = value.statistics;
          else {
            const { sampleCoverage: _sampleCoverage, ...statistics } = value.statistics;
            projection.statistics = statistics;
          }
        }
      }

      const latestMember = await this.directory.getMember(personId);
      const current = await this.access.authorizeProfile(context, personId);
      const currentFields = fieldsOf(current);
      if (!currentFields?.includes('memberProfile') || current.accessRevision !== initial.accessRevision || !sameFields(fields, currentFields)
        || !latestMember || latestMember.membershipStatus !== 'active' || latestMember.identityStatus !== 'confirmed' || latestMember.revision !== member.revision) return { status: 'not-found' };
      return { status: 'found', value: { projectionContext: crypto.randomUUID(), ...projection }, ...(aggregate.etag ? { etag: aggregate.etag } : {}) };
    } catch {
      return { status: 'not-found' };
    }
  }
}
