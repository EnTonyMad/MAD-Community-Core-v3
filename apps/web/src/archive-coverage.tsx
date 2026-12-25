import { useEffect, useState } from 'react';
import { InfoCell, InfoGrid } from './info-cell';

type Locale = 'ru' | 'uk' | 'en';

type ArchiveCoverageDto = {
  canonicalMatches: number;
  canonicalIncompleteMatches: number;
  quarantinedMatches: number;
  eligibleMatches: number;
  unknownScopeMatches: number;
  coverage: 'incomplete' | 'complete' | 'unknown';
};

type CoverageState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; value: ArchiveCoverageDto };

const copy: Record<Locale, {
  heading: string;
  note: string;
  loading: string;
  unavailable: string;
  availableIncomplete: string;
  quarantined: string;
  eligibleForStats: string;
  unknownLabel: string;
  summary: (incomplete: number, quarantined: number, unknownScope: number) => string;
}> = {
  ru: {
    heading: 'Охват исторического архива',
    note: 'D1 · read-only',
    loading: 'Проверяем охват архива…',
    unavailable: 'Счётчики охвата временно недоступны.',
    availableIncomplete: 'Доступны в архиве (неполные)',
    quarantined: 'В карантине (не в архиве)',
    eligibleForStats: 'Строгие CS2 5×5 (statisticalScope)',
    unknownLabel: 'Нет данных',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} матчей доступны в архиве как неполные исторические записи; ${quarantined} находятся в карантине и не показываются в каноническом архиве. Историческая сводка и подтверждённые метрики доступны; для строгой статистики CS2 5×5 statisticalScope пока не подтверждён (${unknownScope} записей).`,
  },
  uk: {
    heading: 'Охоплення історичного архіву',
    note: 'D1 · read-only',
    loading: 'Перевіряємо охоплення архіву…',
    unavailable: 'Лічильники охоплення тимчасово недоступні.',
    availableIncomplete: 'Доступні в архіві (неповні)',
    quarantined: 'У карантині (не в архіві)',
    eligibleForStats: 'Строгі CS2 5×5 (statisticalScope)',
    unknownLabel: 'Немає даних',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} матчів доступні в архіві як неповні історичні записи; ${quarantined} перебувають у карантині й не показуються в канонічному архіві. Історичне зведення та підтверджені метрики доступні; для строгої статистики CS2 5×5 statisticalScope поки не підтверджено (${unknownScope} записів).`,
  },
  en: {
    heading: 'Historical archive coverage',
    note: 'D1 · read-only',
    loading: 'Checking archive coverage…',
    unavailable: 'Coverage counts are temporarily unavailable.',
    availableIncomplete: 'Available in archive (incomplete)',
    quarantined: 'Quarantined (not in archive)',
    eligibleForStats: 'Strict CS2 5×5 (statisticalScope)',
    unknownLabel: 'No data',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} matches are available in the archive as incomplete historical records; ${quarantined} are quarantined and excluded from the canonical archive. Historical summary and confirmed metrics are available; strict CS2 5×5 statisticalScope is not yet confirmed (${unknownScope} records).`,
  },
};

function isCoverageDto(value: unknown): value is ArchiveCoverageDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return ['canonicalMatches', 'canonicalIncompleteMatches', 'quarantinedMatches', 'eligibleMatches', 'unknownScopeMatches']
    .every(key => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0)
    && (row.coverage === 'incomplete' || row.coverage === 'complete' || row.coverage === 'unknown');
}

export function ArchiveCoveragePanel({ locale = 'ru' }: { locale?: Locale }) {
  const isPublicPreview = typeof document !== 'undefined' && document.getElementById('root')?.dataset.roster === 'public';
  const [state, setState] = useState<CoverageState>({ status: 'loading' });
  const t = copy[locale];

  useEffect(() => {
    if (!isPublicPreview) return;
    const controller = new AbortController();
    fetch('/api/matches/coverage', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    })
      .then(async response => {
        if (!response.ok) throw new Error('unavailable');
        const body: unknown = await response.json();
        if (!isCoverageDto(body)) throw new Error('invalid');
        if (!controller.signal.aborted) setState({ status: 'ready', value: body });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'unavailable' });
      });
    return () => controller.abort();
  }, [isPublicPreview]);

  if (!isPublicPreview) return null;

  return <section className="matches-panel archive-coverage-panel" aria-labelledby="archive-coverage-heading">
    <div className="panel-head">
      <h2 id="archive-coverage-heading">{t.heading}</h2>
      <span className="panel-note">{t.note}</span>
    </div>
    <div className="home-panel-body">
      {state.status === 'loading' && <p className="analytics-state" role="status">{t.loading}</p>}
      {state.status === 'unavailable' && <p className="analytics-state" role="status">{t.unavailable}</p>}
      {state.status === 'ready' && <>
        <InfoGrid columns={3}>
          <InfoCell label={t.availableIncomplete} value={String(state.value.canonicalIncompleteMatches)} status="partial" numeric unknownLabel={t.unknownLabel} />
          <InfoCell label={t.quarantined} value={String(state.value.quarantinedMatches)} status="neutral" numeric unknownLabel={t.unknownLabel} />
          <InfoCell label={t.eligibleForStats} value={String(state.value.eligibleMatches)} status="neutral" numeric unknownLabel={t.unknownLabel} />
        </InfoGrid>
        <p className="analytics-state">{t.summary(state.value.canonicalIncompleteMatches, state.value.quarantinedMatches, state.value.unknownScopeMatches)}</p>
      </>}
    </div>
  </section>;
}
