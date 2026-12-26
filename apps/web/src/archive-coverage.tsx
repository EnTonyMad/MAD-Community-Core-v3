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
    loading: 'Проверяем охват архива…',
    unavailable: 'Счётчики охвата временно недоступны.',
    availableIncomplete: 'Доступны в архиве (неполные)',
    quarantined: 'В карантине (не в архиве)',
    eligibleForStats: 'Подтверждены для строгой CS2 5×5',
    unknownLabel: 'Нет данных',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} неполных исторических записей доступны в архиве. ${quarantined} записей в карантине исключены. Строгая статистика CS2 5×5 не подтверждена для ${unknownScope} записей; полнота архива неизвестна.`,
  },
  uk: {
    heading: 'Охоплення історичного архіву',
    loading: 'Перевіряємо охоплення архіву…',
    unavailable: 'Лічильники охоплення тимчасово недоступні.',
    availableIncomplete: 'Доступні в архіві (неповні)',
    quarantined: 'У карантині (не в архіві)',
    eligibleForStats: 'Підтверджені для суворої CS2 5×5',
    unknownLabel: 'Немає даних',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} неповних історичних записів доступні в архіві. ${quarantined} записів у карантині виключено. Строгу статистику CS2 5×5 не підтверджено для ${unknownScope} записів; повнота архіву невідома.`,
  },
  en: {
    heading: 'Historical archive coverage',
    loading: 'Checking archive coverage…',
    unavailable: 'Coverage counts are temporarily unavailable.',
    availableIncomplete: 'Available in archive (incomplete)',
    quarantined: 'Quarantined (not in archive)',
    eligibleForStats: 'Confirmed for strict CS2 5×5',
    unknownLabel: 'No data',
    summary: (incomplete, quarantined, unknownScope) =>
      `${incomplete} incomplete historical records are available in the archive. ${quarantined} quarantined records are excluded. Strict CS2 5×5 statistics are unconfirmed for ${unknownScope} records; archive completeness is unknown.`,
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
        <p className="analytics-state archive-coverage-summary">{t.summary(state.value.canonicalIncompleteMatches, state.value.quarantinedMatches, state.value.unknownScopeMatches)}</p>
      </>}
    </div>
  </section>;
}
