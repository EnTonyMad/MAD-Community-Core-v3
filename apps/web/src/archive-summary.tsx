import { useEffect, useState } from 'react';
import type { MatchArchiveSummaryDto } from '../../../packages/contracts/src/matches-http.js';
import { InfoCell, InfoGrid } from './info-cell';

type Locale = 'ru' | 'uk' | 'en';
type Period = 'all' | 'current-month' | 'current-year' | 'custom';
type SummaryState = { status: 'loading' | 'restricted' | 'error' | 'invalid' } | { status: 'ready'; value: MatchArchiveSummaryDto; key: string };
const text = {
  ru: { title: 'Сводка доступного архива', loading: 'Загружаем сводку…', restricted: 'Сводка недоступна для текущего доступа.', error: 'Не удалось подтвердить доступную сводку.', invalid: 'Укажите обе даты: начало включительно, конец не включительно.', retry: 'Повторить', period: 'Период архива', all: 'Вся доступная история', month: 'Текущий месяц · Europe/Kyiv', year: 'Текущий год · Europe/Kyiv', custom: 'Произвольный диапазон', from: 'С даты (включительно)', to: 'По дату (не включая)', matches: 'Пригодные MAD-матчи', known: 'Известный исход', unknownOutcomes: 'Неизвестный исход', dateUncertain: 'Дата не подтверждена в периоде', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Счётчики учитывают только текущие доступные канонические записи; полный охват архива неизвестен. Это не официальный итог MAD.', unknownNote: 'Неизвестный исход не считается поражением или нулём.', dateNote: 'Эти записи видимы, но их дата неизвестна или её точность не позволяет целиком отнести матч к выбранному диапазону.', metricsNote: 'K/D, ADR, HS% и Rating не агрегируются: не утверждены межигроковая выборка и грант на такой агрегат; для Rating также нет правила объединения методик.' },
  uk: { title: 'Зведення доступного архіву', loading: 'Завантажуємо зведення…', restricted: 'Зведення недоступне для поточного доступу.', error: 'Не вдалося підтвердити доступне зведення.', invalid: 'Укажіть обидві дати: початок включно, кінець не включно.', retry: 'Повторити', period: 'Період архіву', all: 'Уся доступна історія', month: 'Поточний місяць · Europe/Kyiv', year: 'Поточний рік · Europe/Kyiv', custom: 'Довільний діапазон', from: 'Від дати (включно)', to: 'До дати (не включно)', matches: 'Придатні MAD-матчі', known: 'Відомий результат', unknownOutcomes: 'Невідомий результат', dateUncertain: 'Дата не підтверджена в періоді', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Лічильники враховують лише поточні доступні канонічні записи; повне охоплення архіву невідоме. Це не офіційний підсумок MAD.', unknownNote: 'Невідомий результат не є поразкою або нулем.', dateNote: 'Ці записи видимі, але дата невідома або її точності недостатньо, щоб повністю віднести матч до діапазону.', metricsNote: 'K/D, ADR, HS% і Rating не агрегуються: не затверджено вибірку між гравцями та грант на такий агрегат; для Rating також немає правила поєднання методик.' },
  en: { title: 'Available archive summary', loading: 'Loading summary…', restricted: 'Summary is unavailable for the current access.', error: 'Could not verify the available summary.', invalid: 'Choose both dates: start inclusive, end exclusive.', retry: 'Retry', period: 'Archive period', all: 'All available history', month: 'Current month · Europe/Kyiv', year: 'Current year · Europe/Kyiv', custom: 'Custom range', from: 'From date (inclusive)', to: 'Through date (exclusive)', matches: 'Eligible MAD matches', known: 'Known outcome', unknownOutcomes: 'Unknown outcome', dateUncertain: 'Date uncertain in period', wins: 'Wins', draws: 'Draws', losses: 'Losses', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Counts use only currently available canonical records; complete archive coverage is unknown. These are not official MAD totals.', unknownNote: 'An unknown outcome is not a loss or zero.', dateNote: 'These records are visible, but their date is unknown or too imprecise to place the whole match in the selected range.', metricsNote: 'K/D, ADR, HS%, and Rating are not aggregated: no cross-player sample or grant for that aggregate is approved; Rating also lacks a rule for combining methods.' },
} satisfies Record<Locale, Record<string, string>>;

function isSummary(value: unknown, period: Period, from: string, to: string): value is MatchArchiveSummaryDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const summary = value as Record<string, unknown>;
  const expectedBase = ['confirmedOutcomes', 'coverage', 'dateUncertainMatches', 'eligibleMatches', 'knownOutcomeMatches', 'metrics', 'period', 'unknownOutcomeMatches', 'winPercent'];
  if ((value as Record<string, unknown>).period === 'custom') expectedBase.push('from', 'to');
  const expected = expectedBase.sort().join(',');
  if (Object.keys(summary).sort().join(',') !== expected || summary.coverage !== 'unknown') return false;
  const outcomes = summary.confirmedOutcomes;
  if (!outcomes || typeof outcomes !== 'object' || Array.isArray(outcomes)) return false;
  const counts = outcomes as Record<string, unknown>;
  if (Object.keys(counts).sort().join(',') !== 'draws,losses,wins') return false;
  const metrics = summary.metrics as Record<string, unknown> | null;
  if (!metrics || Object.keys(metrics).sort().join(',') !== 'adr,headshotPercent,kd,rating' || Object.values(metrics).some(item => item !== 'unknown')) return false;
  if (!['all', 'current-month', 'current-year', 'custom'].includes(String(summary.period))) return false;
  if (summary.period === 'custom' ? typeof summary.from !== 'string' || typeof summary.to !== 'string' : 'from' in summary || 'to' in summary) return false;
  if (summary.period !== period || (period === 'custom' && (summary.from !== from || summary.to !== to))) return false;
  const countsAreValid = [summary.dateUncertainMatches, summary.eligibleMatches, summary.knownOutcomeMatches, summary.unknownOutcomeMatches, counts.wins, counts.draws, counts.losses]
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
  const [period, setPeriod] = useState<Period>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const key = `${period}:${from}:${to}`;
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    let accessDenied = false;
    const refresh = async () => {
      if (disposed) return;
      if (period === 'custom' && (!from || !to || from >= to)) {
        accessDenied = true;
        setState({ status: 'invalid' });
        return;
      }
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      const request = new AbortController();
      controller = request;
      accessDenied = false;
      const current = ++sequence;
      setState(previous => previous.status === 'ready' && previous.key === key ? previous : { status: 'loading' });
      try {
        const query = new URLSearchParams({ period });
        if (period === 'custom') { query.set('from', from); query.set('to', to); }
        const response = await fetch(`/api/matches/summary?${query}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: request.signal });
        if (disposed || request.signal.aborted || current !== sequence) return;
        if (!response.ok) {
          accessDenied = response.status === 403;
          setState({ status: accessDenied ? 'restricted' : 'error' });
          return;
        }
        const body: unknown = await response.json();
        // A late body cannot restore a projection after a newer revalidation or unmount.
        if (disposed || request.signal.aborted || current !== sequence) return;
        setState(isSummary(body, period, from, to) ? { status: 'ready', value: body, key } : { status: 'error' });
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
  }, [attempt, period, from, to, key]);

  const number = (value: number) => value.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB');
  return <section className="matches-panel archive-summary" aria-labelledby="archive-summary-heading">
    <div className="panel-head"><h2 id="archive-summary-heading">{t.title}</h2></div>
    <div className="archive-summary__body">
      <div className="archive-summary__period">
        <label htmlFor="archive-summary-period">{t.period}</label>
        <select id="archive-summary-period" value={period} onChange={event => { setState({ status: 'loading' }); setPeriod(event.target.value as Period); }}>
          <option value="all">{t.all}</option><option value="current-month">{t.month}</option><option value="current-year">{t.year}</option><option value="custom">{t.custom}</option>
        </select>
        {period === 'custom' && <>
          <label htmlFor="archive-summary-from">{t.from}</label><input id="archive-summary-from" type="date" value={from} onChange={event => { setState({ status: 'loading' }); setFrom(event.target.value); }} />
          <label htmlFor="archive-summary-to">{t.to}</label><input id="archive-summary-to" type="date" value={to} onChange={event => { setState({ status: 'loading' }); setTo(event.target.value); }} />
        </>}
      </div>
      {(state.status === 'loading' || (state.status === 'ready' && state.key !== key)) && <p className="analytics-state" role="status">{t.loading}</p>}
      {state.status === 'invalid' && <p className="analytics-state" role="status">{t.invalid}</p>}
      {state.status === 'restricted' && <><p className="analytics-state" role="status">{t.restricted}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'error' && <><p className="analytics-state" role="alert">{t.error}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'ready' && state.key === key && <>
        <InfoGrid columns={2} className="archive-summary__grid">
          <InfoCell label={t.matches} value={number(state.value.eligibleMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.known} value={number(state.value.knownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.unknownOutcomes} value={number(state.value.unknownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.dateUncertain} value={number(state.value.dateUncertainMatches)} numeric unknownLabel={t.dateNote} />
          <InfoCell label={t.wins} value={number(state.value.confirmedOutcomes.wins)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.draws} value={number(state.value.confirmedOutcomes.draws)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.losses} value={number(state.value.confirmedOutcomes.losses)} numeric unknownLabel={t.unknownNote} />
          <InfoCell label={t.winPercent} value={state.value.winPercent === null ? '—' : `${state.value.winPercent.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 1 })}%`} unknown={state.value.winPercent === null} unknownLabel={t.unknownNote} numeric />
          <InfoCell label={t.kd} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.adr} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.hs} value="—" unknown unknownLabel={t.metricsNote} numeric />
          <InfoCell label={t.rating} value="—" unknown unknownLabel={t.metricsNote} numeric />
        </InfoGrid>
        <p className="archive-summary__note">{t.coverage} {t.unknownNote} {state.value.dateUncertainMatches > 0 ? t.dateNote : ''} {t.metricsNote}</p>
      </>}
    </div>
  </section>;
}
