import { currentNickname, type NicknamePeriod } from './nickname-history.ts';

export type NicknameConfirmationContext = Readonly<{ actorId: string; sessionId: string }>;
export type NicknameConfirmationCommand = Readonly<{
  targetPersonRef: string;
  nickname: string;
  evidenceRef: string;
}>;
export type NicknameConfirmationDecision =
  | Readonly<{ allowed: true; accessRevision: string; role: 'MAD DAD' | 'President' }>
  | Readonly<{ allowed: false; accessRevision?: string }>;

/** The implementation must resolve this from the current server session and current canonical Access state. */
export interface NicknameConfirmationAccessPort {
  authorizeNicknameConfirmation(context: NicknameConfirmationContext, targetPersonRef: string): Promise<NicknameConfirmationDecision>;
}

export type VerifiedNicknameEvidence = Readonly<{
  status: 'verified';
  targetPersonRef: string;
  nickname: string;
  evidenceRef: string;
  identityLinkEvidenceRef: string;
  basis: 'roster-entry' | 'human-confirmed-change';
  /** Present only when the verifier established a dated historical basis. */
  effectiveFrom?: Readonly<{ at: string; evidenceRef: string }>;
}> | Readonly<{ status: 'unknown' | 'conflicted' }>;

/** Resolves canonical roster facts or a human confirmation after the identity-link check. */
export interface NicknameEvidenceVerifierPort {
  verify(command: NicknameConfirmationCommand): Promise<VerifiedNicknameEvidence>;
}

export type NicknameHistoryPort = Readonly<{
  readPersonPeriods(personRef: string): Promise<readonly NicknamePeriod[]>;
  commitConfirmedPeriod(input: Readonly<{
    period: NicknamePeriod;
    closePeriodIds: readonly string[];
    canCommit: () => Promise<boolean>;
  }>): Promise<'saved' | 'conflict' | 'unavailable'>;
}>;

export type NicknameConfirmationResult = Readonly<{ status: 'confirmed' | 'restricted' | 'conflict' | 'unavailable' }>;

function isInstant(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function cleanNickname(value: string): string | null {
  const nickname = value.trim();
  return nickname.length > 0 && nickname.length <= 80 && !/[\u0000-\u001f\u007f]/u.test(nickname) ? nickname : null;
}

/**
 * Server-side command only. There is deliberately no HTTP adapter and no role, actor, source,
 * or effective date in the client command. Confirmation requires current DAD/President Access
 * and independently verified identity-link evidence.
 */
export class NicknameConfirmationApplication {
  private readonly access: NicknameConfirmationAccessPort;
  private readonly evidence: NicknameEvidenceVerifierPort;
  private readonly history: NicknameHistoryPort;
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(
    access: NicknameConfirmationAccessPort,
    evidence: NicknameEvidenceVerifierPort,
    history: NicknameHistoryPort,
    now: () => number = Date.now,
    newId: () => string = () => crypto.randomUUID(),
  ) {
    if (!access?.authorizeNicknameConfirmation || !evidence?.verify || !history?.readPersonPeriods || !history?.commitConfirmedPeriod) {
      throw new TypeError('Nickname confirmation requires current Access, identity evidence, and owner history ports');
    }
    this.access = access;
    this.evidence = evidence;
    this.history = history;
    this.now = now;
    this.newId = newId;
  }

  async confirm(context: NicknameConfirmationContext, command: NicknameConfirmationCommand): Promise<NicknameConfirmationResult> {
    const nickname = typeof command?.nickname === 'string' ? cleanNickname(command.nickname) : null;
    if (!context?.actorId || !context.sessionId || !command?.targetPersonRef || !nickname || !command.evidenceRef) return { status: 'restricted' };
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < 0) return { status: 'unavailable' };
    const confirmedAt = new Date(now).toISOString();
    const initial = await this.authorize(context, command.targetPersonRef);
    if (!initial) return { status: 'restricted' };
    try {
      const proof = await this.evidence.verify({ ...command, nickname });
      if (proof.status !== 'verified' || proof.targetPersonRef !== command.targetPersonRef
        || cleanNickname(proof.nickname) !== nickname || proof.evidenceRef !== command.evidenceRef
        || !proof.identityLinkEvidenceRef || !['roster-entry', 'human-confirmed-change'].includes(proof.basis)) return { status: 'conflict' };
      const effectiveFrom = proof.effectiveFrom?.at ?? confirmedAt;
      if (!isInstant(effectiveFrom) || Date.parse(effectiveFrom) > now) return { status: 'conflict' };
      const effectiveFromEvidenceRef = proof.effectiveFrom ? proof.effectiveFrom.evidenceRef : proof.evidenceRef;
      if (typeof effectiveFromEvidenceRef !== 'string' || !effectiveFromEvidenceRef) return { status: 'conflict' };
      const prior = await this.history.readPersonPeriods(command.targetPersonRef);
      const resolution = currentNickname(prior, command.targetPersonRef, confirmedAt);
      if (resolution.status === 'unknown' && resolution.reason !== 'none') return { status: 'conflict' };
      const closePeriodIds = resolution.status === 'confirmed' ? [resolution.periodId] : [];
      const previous = resolution.status === 'confirmed' ? prior.find(item => item.periodId === resolution.periodId) : undefined;
      if (previous?.effectiveFrom && Date.parse(effectiveFrom) <= Date.parse(previous.effectiveFrom)) return { status: 'conflict' };
      const current = await this.authorize(context, command.targetPersonRef);
      if (!current || current.accessRevision !== initial.accessRevision || current.role !== initial.role) return { status: 'restricted' };
      const period: NicknamePeriod = Object.freeze({
        periodId: this.newId(), personRef: command.targetPersonRef, nickname, status: 'confirmed', effectiveFrom,
        endStatus: 'open', effectiveUntil: null, effectiveFromEvidenceRef, evidenceRef: proof.evidenceRef,
        identityLinkEvidenceRef: proof.identityLinkEvidenceRef, confirmedBy: context.actorId,
        confirmedAt, sourceKind: proof.basis,
      });
      const stored = await this.history.commitConfirmedPeriod({
        period,
        closePeriodIds,
        canCommit: async () => {
          const latest = await this.authorize(context, command.targetPersonRef);
          return latest?.accessRevision === initial.accessRevision && latest.role === initial.role;
        },
      });
      const afterCommit = await this.authorize(context, command.targetPersonRef);
      if (!afterCommit || afterCommit.accessRevision !== initial.accessRevision || afterCommit.role !== initial.role) return { status: 'restricted' };
      if (stored !== 'saved') return stored === 'conflict' ? { status: 'conflict' } : { status: 'unavailable' };
      return { status: 'confirmed' };
    } catch {
      return { status: 'unavailable' };
    }
  }

  private async authorize(context: NicknameConfirmationContext, personRef: string): Promise<Extract<NicknameConfirmationDecision, { allowed: true }> | null> {
    try {
      const decision = await this.access.authorizeNicknameConfirmation(context, personRef);
      return decision.allowed && decision.accessRevision && (decision.role === 'MAD DAD' || decision.role === 'President')
        ? decision
        : null;
    } catch { return null; }
  }
}
