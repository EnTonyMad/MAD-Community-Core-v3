import { useEffect, useState } from 'react';
import type { MatchArchiveSummaryDto } from '../../../packages/contracts/src/matches-http.js';
import { InfoCell, InfoGrid } from './info-cell';

type Locale = 'ru' | 'uk' | 'en';
type SummaryState = { status: 'loading' | 'restricted' | 'error' } | { status: 'ready'; value: MatchArchiveSummaryDto };
const text = {
  ru: { title: 'Сводка доступного архива', loading: 'Загружаем сводку…', restricted: 'Сводка недоступна для текущего доступа.', error: 'Не удалось проверить сводку.', retry: 'Повторить', matches: 'Пригодные матчи', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', coverage: 'Охват архива неизвестен. Учитываются только доступные актуальные канонические записи, классифицированные как пригодные MAD CS2 5×5.', unknown: 'Неизвестные и конфликтные исходы не включаются в подтверждённые W/D/L.' },
  uk: { title: 'Зведення доступного архіву', loading: 'Завантажуємо зведення…', restricted: 'Зведення недоступне для поточного доступу.', error: 'Не вдалося перевірити зведення.', retry: 'Повторити', matches: 'Придатні матчі', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', coverage: 'Охоплення архіву невідоме. Враховано лише доступні актуальні канонічні записи, класифіковані як придатні MAD CS2 5×5.', unknown: 'Невідомі та конфліктні результати не включено до підтверджених W/D/L.' },
  en: { title: 'Available archive summary', loading: 'Loading summary…', restricted: 'Summary is unavailable for the current access.', error: 'Could not verify the summary.', retry: 'Retry', matches: 'Eligible matches', wins: 'Wins', draws: 'Draws', losses: 'Losses', coverage: 'Archive coverage is unknown. Only available current canonical records classified as eligible MAD CS2 5×5 matches are counted.', unknown: 'Unknown and conflicted outcomes are not included in confirmed W/D/L.' },
} satisfies Record<Locale, Record<string, string>>;

function isSummary(value: unknown): value is MatchArchiveSummaryDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const summary = value as Record<string, unknown>;
  if (Object.keys(summary).sort().join(',') !== 'confirmedOutcomes,coverage,eligibleMatches' || summary.coverage !== 'unknown') return false;
  const outcomes = summary.confirmedOutcomes;
  if (!outcomes || typeof outcomes !== 'object' || Array.isArray(outcomes)) return false;
  const counts = outcomes as Record<string, unknown>;
  if (Object.keys(counts).sort().join(',') !== 'draws,losses,wins') return false;
  const values = [summary.eligibleMatches, counts.wins, counts.draws, counts.losses];
  return values.every(item => Number.isSafeInteger(item) && Number(item) >= 0)
    && Number(counts.wins) + Number(counts.draws) + Number(counts.losses) === summary.eligibleMatches;
}

export function ArchiveSummaryPanel({ locale = 'ru' }: { locale?: Locale }) {
  const t = text[locale];
  const [state, setState] = useState<SummaryState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setState({ status: 'loading' });
    void (async () => {
      try {
        const response = await fetch('/api/matches/summary', { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' }, signal: controller.signal });
        if (!current || controller.signal.aborted) return;
        if (!response.ok) { setState({ status: response.status === 403 ? 'restricted' : 'error' }); return; }
        const body: unknown = await response.json();
        if (!current || controller.signal.aborted) return;
        setState(isSummary(body) ? { status: 'ready', value: body } : { status: 'error' });
      } catch {
        if (current && !controller.signal.aborted) setState({ status: 'error' });
      }
    })();
    return () => { current = false; controller.abort(); };
  }, [attempt]);

  return <section className="matches-panel archive-summary" aria-labelledby="archive-summary-heading">
    <div className="panel-head"><h2 id="archive-summary-heading">{t.title}</h2></div>
    <div className="archive-summary__body">
      {state.status === 'loading' && <p className="analytics-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <><p className="analytics-state" role="status">{t.restricted}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'error' && <><p className="analytics-state" role="alert">{t.error}</p><button className="button quiet" type="button" onClick={() => setAttempt(value => value + 1)}>{t.retry}</button></>}
      {state.status === 'ready' && <>
        <InfoGrid columns={2} className="archive-summary__grid">
          <InfoCell label={t.matches} value={state.value.eligibleMatches.toLocaleString(locale)} numeric unknownLabel={t.unknown} />
          <InfoCell label={t.wins} value={state.value.confirmedOutcomes.wins.toLocaleString(locale)} numeric unknownLabel={t.unknown} />
          <InfoCell label={t.draws} value={state.value.confirmedOutcomes.draws.toLocaleString(locale)} numeric unknownLabel={t.unknown} />
          <InfoCell label={t.losses} value={state.value.confirmedOutcomes.losses.toLocaleString(locale)} numeric unknownLabel={t.unknown} />
        </InfoGrid>
        <p className="archive-summary__note">{t.coverage} {t.unknown}</p>
      </>}
    </div>
  </section>;
}
