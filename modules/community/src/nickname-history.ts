/** Canonical, evidence-backed current nickname projection. External names are observations, never identity keys. */
export type NicknamePeriod = Readonly<{
  periodId: string;
  personRef: string;
  nickname: string;
  status: 'confirmed' | 'disputed';
  effectiveFrom: string | null;
  effectiveFromEvidenceRef: string | null;
  endStatus: 'open' | 'closed' | 'unknown';
  effectiveUntil: string | null;
  evidenceRef: string | null;
  identityLinkEvidenceRef: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  sourceKind: 'roster-entry' | 'human-confirmed-change' | 'external-observation';
}>;

export type CurrentNickname =
  | Readonly<{ status: 'confirmed'; nickname: string; periodId: string }>
  | Readonly<{ status: 'unknown'; reason: 'none' | 'uncertain' | 'conflict' }>;

function instant(value: string | null): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

/** Only an exact, currently active, confirmed period can supply a current nickname. */
export function currentNickname(periods: readonly NicknamePeriod[], personRef: string, at: string): CurrentNickname {
  return resolveNickname(periods, personRef, at, false);
}

/** A confirmed current roster observation may be displayed without asserting a historical start. */
export function currentRosterNickname(periods: readonly NicknamePeriod[], personRef: string, at: string): CurrentNickname {
  return resolveNickname(periods, personRef, at, true);
}

function resolveNickname(periods: readonly NicknamePeriod[], personRef: string, at: string, allowRosterObservation: boolean): CurrentNickname {
  const time = instant(at);
  if (!time || !personRef) return { status: 'unknown', reason: 'uncertain' };
  let uncertain = false;
  const active: NicknamePeriod[] = [];
  for (const period of periods) {
    if (period.personRef !== personRef) continue;
    const start = instant(period.effectiveFrom);
    if (start === null) {
      const confirmedAt = instant(period.confirmedAt);
      if (allowRosterObservation && period.effectiveFrom === null
        && period.sourceKind === 'roster-entry' && period.status === 'confirmed'
        && period.endStatus === 'open' && period.effectiveUntil === null
        && period.evidenceRef?.trim() && period.identityLinkEvidenceRef?.trim() && period.confirmedBy?.trim()
        && confirmedAt !== null && confirmedAt <= time) {
        active.push(period);
      } else {
        uncertain = true;
      }
      continue;
    }
    if (start > time) continue;
    if (period.status !== 'confirmed' || period.sourceKind === 'external-observation'
      || !period.evidenceRef || !period.effectiveFromEvidenceRef || !period.identityLinkEvidenceRef || !period.confirmedBy || !instant(period.confirmedAt)) {
      uncertain = true;
      continue;
    }
    if (period.endStatus === 'open' && period.effectiveUntil === null) {
      active.push(period);
      continue;
    }
    if (period.endStatus === 'closed') {
      const end = instant(period.effectiveUntil);
      if (end === null || end <= start) { uncertain = true; continue; }
      if (time < end) active.push(period);
      continue;
    }
    uncertain = true;
  }
  if (active.length > 1) return { status: 'unknown', reason: 'conflict' };
  if (uncertain) return { status: 'unknown', reason: 'uncertain' };
  const selected = active[0];
  if (!selected) return { status: 'unknown', reason: 'none' };
  const nickname = selected.nickname.trim();
  if (!nickname || nickname.length > 80 || /[\u0000-\u001f\u007f]/u.test(nickname)) return { status: 'unknown', reason: 'uncertain' };
  return Object.freeze({ status: 'confirmed', nickname, periodId: selected.periodId });
}
