import { useEffect, useState } from 'react';
import type { MatchArchiveSummaryDto } from '../../../packages/contracts/src/matches-http.js';
import { InfoCell, InfoGrid } from './info-cell';

type Locale = 'ru' | 'uk' | 'en';
type SummaryState = { status: 'loading' | 'restricted' | 'error' } | { status: 'ready'; value: MatchArchiveSummaryDto };
const text = {
  ru: { title: 'Сводка доступного архива', loading: 'Загружаем сводку…', restricted: 'Сводка недоступна для текущего доступа.', error: 'Не удалось подтвердить доступную сводку.', retry: 'Повторить', matches: 'Пригодные MAD-матчи', known: 'Известный исход', unknownOutcomes: 'Неизвестный исход', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Счётчики рассчитаны только по текущим доступным каноническим записям; охват истории неизвестен. Это не официальный итог MAD.', unknownNote: 'Неизвестный исход не считается поражением или нулём.', metricsNote: 'K/D, ADR, HS% и Rating не агрегируются: не утверждена точная межигроковая выборка; для Rating также нет правила объединения методик.' },
  uk: { title: 'Зведення доступного архіву', loading: 'Завантажуємо зведення…', restricted: 'Зведення недоступне для поточного доступу.', error: 'Не вдалося підтвердити доступне зведення.', retry: 'Повторити', matches: 'Придатні MAD-матчі', known: 'Відомий результат', unknownOutcomes: 'Невідомий результат', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Лічильники обчислено лише за поточними доступними канонічними записами; охоплення історії невідоме. Це не офіційний підсумок MAD.', unknownNote: 'Невідомий результат не є поразкою або нулем.', metricsNote: 'K/D, ADR, HS% і Rating не агрегуються: не затверджено точну вибірку між гравцями; для Rating також немає правила об’єднання методик.' },
  en: { title: 'Available archive summary', loading: 'Loading summary…', restricted: 'Summary is unavailable for the current access.', error: 'Could not verify the available summary.', retry: 'Retry', matches: 'Eligible MAD matches', known: 'Known outcome', unknownOutcomes: 'Unknown outcome', wins: 'Wins', draws: 'Draws', losses: 'Losses', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Counts use only currently available canonical records; archive coverage is unknown. These are not official MAD totals.', unknownNote: 'An unknown outcome is not a loss or zero.', metricsNote: 'K/D, ADR, HS%, and Rating are not aggregated: the exact cross-player sample is not approved; Rating also lacks a rule for combining methods.' },
} satisfies Record<Locale, Record<string, string>>;

function isSummary(value: unknown): value is MatchArchiveSummaryDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const summary = value as Record<string, unknown>;
  const expected = 'confirmedOutcomes,coverage,eligibleMatches,knownOutcomeMatches,metrics,unknownOutcomeMatches,winPercent';
  if (Object.keys(summary).sort().join(',') !== expected || summary.coverage !== 'unknown') return false;
  const outcomes = summary.confirmedOutcomes;
  if (!outcomes || typeof outcomes !== 'object' || Array.isArray(outcomes)) return false;
  const counts = outcomes as Record<string, unknown>;
  if (Object.keys(counts).sort().join(',') !== 'draws,losses,wins') return false;
  const metrics = summary.metrics as Record<string, unknown> | null;
  if (!metrics || Object.keys(metrics).sort().join(',') !== 'adr,headshotPercent,kd,rating' || Object.values(metrics).some(item => item !== 'unknown')) return false;
  const countsAreValid = [summary.eligibleMatches, summary.knownOutcomeMatches, summary.unknownOutcomeMatches, counts.wins, counts.draws, counts.losses]
    .every(item => Number.isSafeInteger(item) && Number(item) >= 0);
  const known = Number(counts.wins) + Number(counts.draws) + Number(counts.losses);
  const percentage = summary.winPercent;
  return countsAreValid
    && typeof summary.eligibleMatches === 'number'
    && typeof summary.knownOutcomeMatches === 'number'
    && typeof summary.unknownOutcomeMatches === 'number'
    && summary.knownOutcomeMatches === known
    && summary.eligibleMatches === summary.knownOutcomeMatches + summary.unknownOutcomeMatches
    && (known === 0 ? percentage === null : typeof percentage === 'number' && Number.isFinite(percentage) && Math.abs(percentage - 100 * Number(counts.wins) / known) < 1e-9);
}

export function ArchiveSummaryPanel({ locale = 'ru' }: { locale?: Locale }) {
  const t = text[locale];
  const [state, setState] = useState<SummaryState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let accessDenied = false;
    const refresh = async () => {
      if (disposed) return;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      const request = new AbortController();
      controller = request;
      accessDenied = false;
      const current = ++sequence;
      setState(previous => previous.status === 'ready' ? previous : { status: 'loading' });
      try {
        const response = await fetch('/api/matches/summary', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: request.signal });
        if (disposed || request.signal.aborted || current !== sequence) return;
        if (!response.ok) {
          accessDenied = response.status === 403;
          setState({ status: accessDenied ? 'restricted' : 'error' });
          return;
        }
        const body: unknown = await response.json();
        // A late body cannot restore a projection after a newer revalidation or unmount.
        if (disposed || request.signal.aborted || current !== sequence) return;
        setState(isSummary(body) ? { status: 'ready', value: body } : { status: 'error' });
      } catch {
        if (!disposed && !request.signal.aborted && current === sequence) setState({ status: 'error' });
      } finally {
        if (!disposed && current === sequence && !accessDenied) timer = window.setTimeout(() => { void refresh(); }, 5000);
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    void refresh();
    return () => {
      disposed = true;
      sequence++;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [attempt]);

  const number = (value: number) => value.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB');
  return <section className="matches-panel archive-summary" aria-labelledby="archive-summary-heading">
    <div className="panel-head"><h2 id="archive-summary-heading">{t.title}</h2></div>
    <div className="archive-summary__body">
      {state.status === 'loading' && <p className="analytics-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <><p className="analytics-state" role="status">{t.restricted}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'error' && <><p className="analytics-state" role="alert">{t.error}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'ready' && <>
        <InfoGrid columns={2} className="archive-summary__grid">
          <InfoCell label={t.matches} value={number(state.value.eligibleMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.known} value={number(state.value.knownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.unknownOutcomes} value={number(state.value.unknownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.wins} value={number(state.value.confirmedOutcomes.wins)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.draws} value={number(state.value.confirmedOutcomes.draws)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.losses} value={number(state.value.confirmedOutcomes.losses)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.winPercent} value={state.value.winPercent === null ? '—' : `${state.value.winPercent.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 1 })}%`} unknown={state.value.winPercent === null} unknownLabel={t.unknownNote} numeric />
          <InfoCell label={t.kd} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.adr} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.hs} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.rating} value="—" unknown unknownLabel={t.metricsNote} numeric />
        </InfoGrid>
        <p className="archive-summary__note">{t.coverage} {t.unknownNote} {t.metricsNote}</p>
      </>}
    </div>
  </section>;
}
