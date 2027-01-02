import { useEffect, useRef, useState } from 'react';
import type { MatchArchiveSummaryDto } from '../../../packages/contracts/src/matches-http.js';
import { InfoCell, InfoGrid } from './info-cell';
import { completedWrappedRange } from './navigation';
import { parseRetryAfterDeadline } from './retry-after';

type Locale = 'ru' | 'uk' | 'en';
type Period = 'all' | 'current-month' | 'current-year' | 'previous-month' | 'previous-year' | 'custom';
type StatsScope = 'all' | 'historical' | 'strict';
// Route changes unmount these panels. Keep only the user's filter in this module's
// in-memory UI state; archive projections and responses remain component-local.
let rememberedPeriod: Period = 'all';
let rememberedFrom = '';
let rememberedTo = '';
type SummaryState = { status: 'loading' | 'restricted' | 'error' | 'worker-unavailable' | 'invalid' } | { status: 'ready'; value: MatchArchiveSummaryDto; key: string };
const text = {
  ru: { homeTitle: 'Статистика CS2', homeDetails: 'Подробная статистика и разбор', compactCoverage: 'Подсчёт охватывает только доступные записи; полнота архива неизвестна.', title: 'MAD Wrapped · сводка доступного архива', loading: 'Загружаем сводку…', restricted: 'Сводка недоступна для текущего доступа.', error: 'Не удалось подтвердить доступную сводку.', invalid: 'Укажите обе даты: начало включительно, конец не включительно.', retry: 'Повторить', refresh: 'Обновить', period: 'Период архива', all: 'Вся доступная история', month: 'Текущий месяц · Europe/Kyiv', year: 'Текущий год · Europe/Kyiv', custom: 'Произвольный диапазон', from: 'С даты (включительно)', to: 'По дату (не включая)', matches: 'Пригодные MAD-матчи', known: 'Известный исход', unknownOutcomes: 'Неизвестный исход', dateUncertain: 'Дата не подтверждена в периоде', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Счётчики учитывают только текущие доступные канонические записи; полный охват архива неизвестен. Это не официальный итог MAD.', unknownNote: 'Неизвестный исход не считается поражением или нулём.', dateNote: 'Эти записи видимы, но их дата неизвестна или её точность не позволяет целиком отнести матч к выбранному диапазону.', metricsNote: 'K/D, ADR, HS% и Rating не агрегируются: не утверждены межигроковая выборка и грант на такой агрегат; для Rating также нет правила объединения методик.' },
  uk: { homeTitle: 'Статистика CS2', homeDetails: 'Детальна статистика та аналіз', compactCoverage: 'Підрахунок охоплює лише доступні записи; повнота архіву невідома.', title: 'MAD Wrapped · зведення доступного архіву', loading: 'Завантажуємо зведення…', restricted: 'Зведення недоступне для поточного доступу.', error: 'Не вдалося підтвердити доступне зведення.', invalid: 'Укажіть обидві дати: початок включно, кінець не включно.', retry: 'Повторити', refresh: 'Оновити', period: 'Період архіву', all: 'Уся доступна історія', month: 'Поточний місяць · Europe/Kyiv', year: 'Поточний рік · Europe/Kyiv', custom: 'Довільний діапазон', from: 'Від дати (включно)', to: 'До дати (не включаючи)', matches: 'Придатні MAD-матчі', known: 'Відомий результат', unknownOutcomes: 'Невідомий результат', dateUncertain: 'Дата не підтверджена в періоді', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Лічильники враховують лише поточні доступні канонічні записи; повне охоплення невідоме. Це не офіційний підсумок MAD.', unknownNote: 'Невідомий результат не є поразкою або нулем.', dateNote: 'Ці записи видимі, але дата невідома або її точності недостатньо, щоб повністю віднести матч до діапазону.', metricsNote: 'K/D, ADR, HS% і Rating не агрегуються: не затверджено вибірку між гравцями та грант на такий агрегат; для Rating також немає правила поєднання методик.' },
  en: { homeTitle: 'CS2 statistics', homeDetails: 'Full statistics and breakdown', compactCoverage: 'Counts cover only available records; archive completeness is unknown.', title: 'MAD Wrapped · available archive', loading: 'Loading summary…', restricted: 'Summary is unavailable for the current access.', error: 'Could not verify the available summary.', invalid: 'Choose both dates: start inclusive, end exclusive.', retry: 'Retry', refresh: 'Refresh', period: 'Archive period', all: 'All available history', month: 'Current month · Europe/Kyiv', year: 'Current year · Europe/Kyiv', custom: 'Custom range', from: 'From date (inclusive)', to: 'Through date (exclusive)', matches: 'Eligible MAD matches', known: 'Known outcome', unknownOutcomes: 'Unknown outcome', dateUncertain: 'Date uncertain in period', wins: 'Wins', draws: 'Draws', losses: 'Losses', winPercent: 'WIN%', kd: 'K/D', adr: 'ADR', hs: 'HS%', rating: 'Rating', coverage: 'Counts use only currently available canonical records; complete archive coverage is unknown. These are not official MAD totals.', unknownNote: 'An unknown outcome is not a loss or zero.', dateNote: 'These records are visible, but their date is unknown or too imprecise to place the whole match in the selected range.', metricsNote: 'K/D, ADR, HS%, and Rating are not aggregated: no cross-player sample or grant for that aggregate is approved; Rating also lacks a rule for combining methods.' },
} satisfies Record<Locale, Record<string, string>>;
const completedPeriodText: Record<Locale, { month: string; year: string }> = {
  ru: { month: 'Завершённый месяц', year: 'Завершённый год' },
  uk: { month: 'Завершений місяць', year: 'Завершений рік' },
  en: { month: 'Completed month', year: 'Completed year' },
};
const scopeText: Record<Locale, { label: string; all: string; historical: string; strict: string; note: string; homeNote: string; matchesAll: string; matchesHistorical: string; matchesStrict: string }> = {
  ru: {
    label: 'Выборка статистики', homeNote: 'all, historical и strict показаны отдельно; без строгих матчей — 0, WIN% — тире.',
    all: 'Вся доступная история (all)',
    historical: 'Историческая MAD 2.2 (historical)',
    strict: 'Строгие CS2 5×5 (strict)',
    note: 'Выборки all, historical и strict не смешиваются. Если строгих матчей нет — показано 0 и WIN% «—».',
    matchesAll: 'Доступные матчи архива',
    matchesHistorical: 'Исторические матчи MAD 2.2',
    matchesStrict: 'Подтверждённые CS2 5×5',
  },
  uk: {
    label: 'Вибірка статистики', homeNote: 'all, historical і strict показано окремо; без суворих матчів — 0, WIN% — тире.',
    all: 'Уся доступна історія (all)',
    historical: 'Історична MAD 2.2 (historical)',
    strict: 'Суворі CS2 5×5 (strict)',
    note: 'Вибірки all, historical та strict не змішуються. Якщо суворих матчів немає — показано 0 і WIN% «—».',
    matchesAll: 'Доступні матчі архіву',
    matchesHistorical: 'Історичні матчі MAD 2.2',
    matchesStrict: 'Підтверджені CS2 5×5',
  },
  en: {
    label: 'Statistics scope', homeNote: 'all, historical, and strict stay separate; with no strict matches, count is 0 and WIN% is a dash.',
    all: 'All available history (all)',
    historical: 'Historical MAD 2.2 (historical)',
    strict: 'Strict CS2 5×5 (strict)',
    note: 'Scopes all, historical, and strict are kept distinct. When no strict matches exist, counts are 0 and WIN% is “—”.',
    matchesAll: 'Available archive matches',
    matchesHistorical: 'Historical MAD 2.2 matches',
    matchesStrict: 'Confirmed CS2 5×5 matches',
  },
};
const retryWaitText: Record<Locale, string> = {
  ru: 'Сервер попросил подождать. Проверим выбранный период после разрешённого срока.',
  uk: 'Сервер попросив зачекати. Перевіримо вибраний період після дозволеного часу.',
  en: 'The server asked us to wait. The selected period will be checked after the allowed delay.',
};
const featureText = {
  ru: { title: 'Достижения и рекорды · доступные данные', maximum: 'Максимум подтверждённых K за матч', holders: 'Рекордсмены', chemistry: 'MAD Chemistry', chemistryUnavailable: 'Сервер не вернул данные MAD Chemistry для выбранного периода; причина по этому ответу неизвестна.', chemistryEmpty: 'В доступных данных за выбранный период нет пары, достигшей порога в 5 совместных матчей.', together: 'Совместные матчи', coverage: 'Охват доступной истории неизвестен.', noRecord: 'Подтверждённая запись по доступным данным не найдена; полный охват неизвестен.', recordScope: 'Это максимум среди текущих разрешённых канонических матчей; полный охват истории неизвестен. Значение не является официальным рекордом MAD.' },
  uk: { title: 'Досягнення та рекорди · доступні дані', maximum: 'Максимум підтверджених K за матч', holders: 'Рекордсмени', chemistry: 'MAD Chemistry', chemistryUnavailable: 'Сервер не повернув дані MAD Chemistry для вибраного періоду; з цієї відповіді причина невідома.', chemistryEmpty: 'У доступних даних за вибраний період немає пари, що досягла порога у 5 спільних матчів.', together: 'Спільні матчі', coverage: 'Охоплення доступної історії невідоме.', noRecord: 'Підтверджений запис за доступними даними не знайдено; повне охоплення невідоме.', recordScope: 'Це максимум серед поточних дозволених канонічних матчів; повне охоплення історії невідоме. Значення не є офіційним рекордом MAD.' },
  en: { title: 'Achievements and records · available data', maximum: 'Maximum confirmed K in one match', holders: 'Record holders', chemistry: 'MAD Chemistry', chemistryUnavailable: 'The server did not return MAD Chemistry data for this period; this response does not establish why.', chemistryEmpty: 'No pair in the available data for this period met the threshold of 5 shared matches.', together: 'Matches together', coverage: 'Coverage of available history is unknown.', noRecord: 'No confirmed record was found in the available data; full coverage is unknown.', recordScope: 'This is the maximum among currently authorized canonical matches; full history coverage is unknown. It is not an official MAD record.' },
} satisfies Record<Locale, Record<string, string>>;
const chemistryText = {
  ru: { search: 'Поиск пары по нику', placeholder: 'Введите ник участника', noMatches: 'Совпадений нет.', select: 'Выбрать для сравнения', remove: 'Убрать из сравнения', limit: 'Выберите не более двух пар.', comparison: 'Сравнение выбранных пар', compareHint: 'Показаны значения сервера за выбранный период без дополнительного расчёта.', strictOnly: 'Chemistry учитывает только подтверждённые строгие матчи CS2 5×5. Исторические матчи без доказательств состава не входят в расчёт.' },
  uk: { search: 'Пошук пари за ніком', placeholder: 'Введіть нік учасника', noMatches: 'Збігів немає.', select: 'Вибрати для порівняння', remove: 'Прибрати з порівняння', limit: 'Виберіть не більше двох пар.', comparison: 'Порівняння вибраних пар', compareHint: 'Показано значення сервера за вибраний період без додаткових розрахунків.', strictOnly: 'Chemistry враховує лише підтверджені строгі матчі CS2 5×5. Історичні матчі без доказів складу не входять до розрахунку.' },
  en: { search: 'Search pairs by nickname', placeholder: 'Enter a member nickname', noMatches: 'No matches found.', select: 'Select for comparison', remove: 'Remove from comparison', limit: 'Select up to two pairs.', comparison: 'Selected pair comparison', compareHint: 'Server values for the selected period are shown without further calculations.', strictOnly: 'Chemistry uses confirmed strict CS2 5×5 matches only. Historical matches without line-up evidence are not included.' },
} satisfies Record<Locale, Record<string, string>>;

function isSummary(value: unknown, period: Period, from: string, to: string): value is MatchArchiveSummaryDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const summary = value as Record<string, unknown>;
  const expectedBase = ['confirmedOutcomes', 'coverage', 'dateUncertainMatches', 'eligibleMatches', 'knownOutcomeMatches', 'metrics', 'period', 'unknownOutcomeMatches', 'winPercent'];
  if ('maximumKills' in summary) expectedBase.push('maximumKills');
  if ('chemistry' in summary) expectedBase.push('chemistry');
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
  const maximum = summary.maximumKills as Record<string, unknown> | null | undefined;
  const maximumValid = maximum === undefined || (!!maximum && (maximum.status === 'unknown' ? Object.keys(maximum).length === 1
    : maximum.status === 'confirmed' && Number.isSafeInteger(maximum.kills) && Number(maximum.kills) >= 0
      && maximum.coverage === 'unknown' && Array.isArray(maximum.holders) && maximum.holders.length > 0
      && maximum.holders.every(name => typeof name === 'string' && name.length > 0 && name.length <= 80)
      && Object.keys(maximum).length === 4));
  const chemistryValid = !('chemistry' in summary) || (Array.isArray(summary.chemistry) && summary.chemistry.every(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
    const pair = row as Record<string, unknown>;
    const pairOutcomes = pair.confirmedOutcomes as Record<string, unknown> | null;
    if (Object.keys(pair).sort().join(',') !== 'confirmedOutcomes,coverage,eligibleMatches,members,unknownOutcomeMatches,winPercent'
      || pair.coverage !== 'unknown' || !Number.isSafeInteger(pair.eligibleMatches) || Number(pair.eligibleMatches) < 5
      || !Number.isSafeInteger(pair.unknownOutcomeMatches) || Number(pair.unknownOutcomeMatches) < 0
      || !Array.isArray(pair.members) || pair.members.length !== 2 || pair.members.some(name => typeof name !== 'string' || !name)
      || !pairOutcomes || Object.keys(pairOutcomes).sort().join(',') !== 'draws,losses,wins'
      || !Object.values(pairOutcomes).every(value => Number.isSafeInteger(value) && Number(value) >= 0)) return false;
    const knownOutcomes = Number(pairOutcomes.wins) + Number(pairOutcomes.draws) + Number(pairOutcomes.losses);
    return Number(pair.eligibleMatches) === knownOutcomes + Number(pair.unknownOutcomeMatches)
      && (knownOutcomes === 0 ? pair.winPercent === null : typeof pair.winPercent === 'number' && Math.abs(pair.winPercent - 100 * Number(pairOutcomes.wins) / knownOutcomes) < 1e-9);
  }));
  return maximumValid && chemistryValid && countsAreValid
    && typeof summary.eligibleMatches === 'number'
    && typeof summary.knownOutcomeMatches === 'number'
    && typeof summary.unknownOutcomeMatches === 'number'
    && summary.knownOutcomeMatches === known
    && summary.eligibleMatches === summary.knownOutcomeMatches + summary.unknownOutcomeMatches
    && (known === 0 ? percentage === null : typeof percentage === 'number' && Number.isFinite(percentage) && Math.abs(percentage - 100 * Number(counts.wins) / known) < 1e-9);
}

type PeriodState<T extends Period> = { value: T; setValue: (value: T) => void; from: string; setFrom: (value: string) => void; to: string; setTo: (value: string) => void };
export function ArchiveSummaryPanel<T extends Period = Period>({ locale = 'ru', mode = 'summary', periodState, periodOptions = ['all', 'current-month', 'current-year', 'custom'], onAccessStateChange, primaryHeading = false }: { locale?: Locale; mode?: 'summary' | 'records' | 'home-compact' | 'chemistry'; periodState?: PeriodState<T>; periodOptions?: readonly Period[]; onAccessStateChange?: (denied: boolean) => void; primaryHeading?: boolean }) {
  const t = text[locale];
  const [state, setState] = useState<SummaryState>({ status: 'loading' });
  const [refreshing, setRefreshing] = useState(false);
  const [waitingForRetry, setWaitingForRetry] = useState(false);
  const refreshingRef = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const retryAfterUntil = useRef(0);
  const [localPeriod, setPeriodState] = useState<Period>(() => rememberedPeriod);
  const [localFrom, setFromState] = useState(() => rememberedFrom);
  const [localTo, setToState] = useState(() => rememberedTo);
  const period = periodState?.value ?? localPeriod;
  const from = periodState?.from ?? localFrom;
  const to = periodState?.to ?? localTo;
  const supportsScope = true;
  const [scope, setScopeState] = useState<StatsScope>('all');
  const effectiveScope: StatsScope = supportsScope ? scope : 'all';
  const [chemistryQuery, setChemistryQuery] = useState('');
  const [selectedChemistryRows, setSelectedChemistryRows] = useState<number[]>([]);
  const summaryValidator = useRef<{ key: string; etag: string; value: MatchArchiveSummaryDto } | null>(null);
  const forceFullRead = useRef(false);
  const accessStateCallback = useRef(onAccessStateChange);
  accessStateCallback.current = onAccessStateChange;
  const setPeriod = (value: Period) => {
    rememberedPeriod = value;
    if (periodState) periodState.setValue(value as T);
    else setPeriodState(value);
  };
  const setFrom = (value: string) => { rememberedFrom = value; setFromState(value); periodState?.setFrom(value); setSelectedChemistryRows([]); setChemistryQuery(''); };
  const setTo = (value: string) => { rememberedTo = value; setToState(value); periodState?.setTo(value); setSelectedChemistryRows([]); setChemistryQuery(''); };
  const lastConfirmedKey = useRef<string | null>(null);
  const completedRange = period === 'previous-month' || period === 'previous-year' ? completedWrappedRange(period) : null;
  const requestPeriod: Period = completedRange ? 'custom' : period;
  const requestFrom = completedRange?.from ?? from;
  const requestTo = completedRange?.to ?? to;
  const key = supportsScope ? `${period}:${requestFrom}:${requestTo}:${effectiveScope}` : `${period}:${requestFrom}:${requestTo}`;
  useEffect(() => { setSelectedChemistryRows([]); setChemistryQuery(''); }, [key]);
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let timer: number | undefined;
    let stopPolling = false;
    let controller: AbortController | null = null;
    let wasHidden = document.visibilityState !== 'visible';
    if (lastConfirmedKey.current !== key) lastConfirmedKey.current = null;
    if (summaryValidator.current?.key !== key) summaryValidator.current = null;
    const refresh = async () => {
      if (disposed || document.visibilityState !== 'visible') return;
      if (requestPeriod === 'custom' && (!requestFrom || !requestTo || requestFrom >= requestTo)) {
        stopPolling = true;
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        setWaitingForRetry(false);
        refreshingRef.current = false;
        setState({ status: 'invalid' });
        setRefreshing(false);
        return;
      }
      const deferredMs = retryAfterUntil.current - Date.now();
      if (deferredMs > 0) {
        setWaitingForRetry(true);
        if (timer !== undefined) window.clearTimeout(timer);
        timer = window.setTimeout(() => { timer = undefined; void refresh(); }, Math.min(Math.max(5000, deferredMs), 2_147_483_647));
        return;
      }
      if (refreshingRef.current) return;
      setWaitingForRetry(false);
      const forcedFull = forceFullRead.current;
      forceFullRead.current = false;
      const confirmed = summaryValidator.current;
      const sentEtag = !forcedFull && lastConfirmedKey.current === key && confirmed?.key === key ? confirmed.etag : null;
      controller?.abort();
      const request = new AbortController();
      controller = request;
      const current = ++sequence;
      stopPolling = false;
      refreshingRef.current = true;
      setRefreshing(true);
      setState(previous => previous.status === 'ready' && previous.key === key ? previous : { status: 'loading' });
      try {
        const query = new URLSearchParams({ period: requestPeriod });
        if (requestPeriod === 'custom') { query.set('from', requestFrom); query.set('to', requestTo); }
        // The server's unscoped summary is the legacy strict view. Always send the selected scope.
        query.set('scope', effectiveScope);
        const response = await fetch(`/api/matches/summary?${query}`, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json', ...(sentEtag ? { 'If-None-Match': sentEtag } : {}) }, signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]) });
        if (disposed || request.signal.aborted || current !== sequence) return;
        if (response.status === 304) {
          const held = summaryValidator.current;
          if (sentEtag && response.headers.get('etag') === sentEtag && held?.key === key && held.etag === sentEtag && lastConfirmedKey.current === key) {
            accessStateCallback.current?.(false);
            setState({ status: 'ready', value: held.value, key });
          } else {
            summaryValidator.current = null;
            lastConfirmedKey.current = null;
            setSelectedChemistryRows([]);
            setChemistryQuery('');
            setState({ status: 'error' });
          }
          return;
        }
        if (response.status === 429) {
          retryAfterUntil.current = parseRetryAfterDeadline(response.headers.get('Retry-After'), Date.now());
          setWaitingForRetry(true);
        }
        if (!response.ok) {
          // Any failed conditional fetch invalidates its validator. Keep the currently
          // displayed confirmed projection on transient errors, but force the next poll
          // to perform a full protected read before it can reuse any response.
          summaryValidator.current = null;
          const denied = response.status === 401 || response.status === 403;
          if (denied) { stopPolling = true; setWaitingForRetry(false); summaryValidator.current = null; lastConfirmedKey.current = null; setSelectedChemistryRows([]); setChemistryQuery(''); setState({ status: 'restricted' }); accessStateCallback.current?.(true); }
          else if (response.status === 503) {
            const workerUnavailable = await response.clone().json()
              .then((body: unknown) => !!body && typeof body === 'object' && (body as Record<string, unknown>).error === 'service_unavailable')
              .catch(() => false);
            if (disposed || request.signal.aborted || current !== sequence) return;
            if (workerUnavailable) {
              stopPolling = true;
              setWaitingForRetry(false);
              summaryValidator.current = null;
              lastConfirmedKey.current = null;
              setSelectedChemistryRows([]);
              setChemistryQuery('');
              setState({ status: 'worker-unavailable' });
            } else {
              retryAfterUntil.current = parseRetryAfterDeadline(response.headers.get('Retry-After'), Date.now());
              setWaitingForRetry(true);
              if (lastConfirmedKey.current !== key) {
                lastConfirmedKey.current = null;
                setState({ status: 'error' });
              }
            }
          }
          else if (!(response.status === 408 || response.status === 429 || response.status >= 500) || lastConfirmedKey.current !== key) {
            summaryValidator.current = null;
            lastConfirmedKey.current = null;
            setState({ status: 'error' });
          }
          return;
        }
        const body: unknown = await response.json();
        // A late body cannot restore a projection after a newer revalidation or unmount.
        if (disposed || request.signal.aborted || current !== sequence) return;
        if (isSummary(body, requestPeriod, requestFrom, requestTo)) {
          accessStateCallback.current?.(false);
          lastConfirmedKey.current = key;
          const etag = response.headers.get('etag');
          summaryValidator.current = etag && /^\"mad-summary-[0-9a-f]{64}\"$/.test(etag) ? { key, etag, value: body } : null;
          setSelectedChemistryRows([]);
          setChemistryQuery('');
          setState({ status: 'ready', value: body, key });
        } else {
          summaryValidator.current = null;
          lastConfirmedKey.current = null;
          setSelectedChemistryRows([]);
          setChemistryQuery('');
          setState({ status: 'error' });
        }
      } catch {
        // A transport failure cannot preserve proof that a cached ETag is still usable.
        if (current === sequence) summaryValidator.current = null;
        if (!disposed && !request.signal.aborted && current === sequence && lastConfirmedKey.current !== key) setState({ status: 'error' });
      } finally {
        if (!disposed && current === sequence) {
          refreshingRef.current = false;
          setRefreshing(false);
          if (!stopPolling && document.visibilityState === 'visible') {
            const delay = Math.max(5000, retryAfterUntil.current - Date.now());
            timer = window.setTimeout(() => { timer = undefined; void refresh(); }, Math.min(delay, 2_147_483_647));
          }
        }
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        sequence++;
        controller?.abort();
        refreshingRef.current = false;
        setRefreshing(false);
      } else if (wasHidden) { wasHidden = false; void refresh(); }
    };
    const onFocus = () => { if (document.visibilityState === 'visible' && wasHidden) { wasHidden = false; void refresh(); } };
    if (!wasHidden) void refresh();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      disposed = true;
      sequence++;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      refreshingRef.current = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [attempt, period, requestPeriod, requestFrom, requestTo, key, supportsScope, effectiveScope]);

  const number = (value: number) => value.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB');
  const chemistryRows = state.status === 'ready' && state.key === key ? state.value.chemistry : undefined;
  const normalizedChemistryQuery = chemistryQuery.trim().toLocaleLowerCase(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB');
  const visibleChemistryRows = chemistryRows?.map((pair, index) => ({ pair, index })).filter(({ pair }) =>
    pair.members.some(member => member.toLocaleLowerCase(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB').includes(normalizedChemistryQuery)));
  const selectedChemistryPairs = chemistryRows ? selectedChemistryRows.map(index => chemistryRows[index]).filter((pair): pair is NonNullable<typeof pair> => !!pair) : [];
  const renderChemistryStats = (pair: NonNullable<typeof chemistryRows>[number]) => <InfoGrid columns={2}>
    <InfoCell label={featureText[locale].together} value={number(pair.eligibleMatches)} numeric unknownLabel={featureText[locale].coverage} />
    <InfoCell label={t.unknownOutcomes} value={number(pair.unknownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
    <InfoCell label={t.wins} value={number(pair.confirmedOutcomes.wins)} numeric unknownLabel={t.unknownNote} />
    <InfoCell label={t.draws} value={number(pair.confirmedOutcomes.draws)} numeric unknownLabel={t.unknownNote} />
    <InfoCell label={t.losses} value={number(pair.confirmedOutcomes.losses)} numeric unknownLabel={t.unknownNote} />
    <InfoCell label={t.winPercent} value={pair.winPercent === null ? '—' : `${pair.winPercent.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 1 })}%`} unknown={pair.winPercent === null} unknownLabel={t.unknownNote} numeric />
  </InfoGrid>;
  return <section className={`matches-panel archive-summary${mode === 'records' ? ' archive-summary--records' : mode === 'home-compact' ? ' archive-summary--home-compact' : ''}`} aria-labelledby="archive-summary-heading">
    <div className="panel-head">{primaryHeading ? <h1 id="archive-summary-heading">{mode === 'records' ? featureText[locale].title : mode === 'home-compact' ? t.homeTitle : mode === 'chemistry' ? featureText[locale].chemistry : t.title}</h1> : <h2 id="archive-summary-heading">{mode === 'records' ? featureText[locale].title : mode === 'home-compact' ? t.homeTitle : mode === 'chemistry' ? featureText[locale].chemistry : t.title}</h2>}<button className="button quiet" type="button" disabled={state.status === 'loading' || refreshing} onClick={() => { if (!refreshingRef.current) { forceFullRead.current = true; setAttempt(value => value + 1); } }}>{state.status === 'error' || state.status === 'restricted' ? t.retry : t.refresh}</button></div>
    <div className="archive-summary__body">
      <div className="archive-summary__period">
        <label htmlFor="archive-summary-period">{t.period}</label>
        <select id="archive-summary-period" value={period} onChange={event => { setSelectedChemistryRows([]); setChemistryQuery(''); setState({ status: 'loading' }); setPeriod(event.target.value as Period); }}>
          {periodOptions.map(option => {
            const completed = option === 'previous-month' || option === 'previous-year' ? completedWrappedRange(option) : null;
            const monthName = completed?.month ? new Intl.DateTimeFormat(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { month: 'long', timeZone: 'Europe/Kyiv' }).format(new Date(Date.UTC(completed.year, completed.month - 1, 1))) : '';
            const completedLabel = option === 'previous-month'
              ? `${completedPeriodText[locale].month} · ${monthName} ${completed?.year} · Europe/Kyiv`
              : option === 'previous-year' ? `${completedPeriodText[locale].year} · ${completed?.year} · Europe/Kyiv` : '';
            const label = option === 'all' ? t.all : option === 'current-month' ? t.month : option === 'current-year' ? t.year
              : option === 'previous-month' || option === 'previous-year' ? completedLabel : t.custom;
            return <option key={option} value={option}>{label}</option>;
          })}
        </select>
        {period === 'custom' && <>
          <label htmlFor="archive-summary-from">{t.from}</label><input id="archive-summary-from" type="date" value={from} onChange={event => { setState({ status: 'loading' }); setFrom(event.target.value); }} />
          <label htmlFor="archive-summary-to">{t.to}</label><input id="archive-summary-to" type="date" value={to} onChange={event => { setState({ status: 'loading' }); setTo(event.target.value); }} />
        </>}
        {supportsScope && <>
          <label htmlFor="archive-summary-scope">{scopeText[locale].label}</label>
          <select id="archive-summary-scope" value={effectiveScope} onChange={event => {
            setSelectedChemistryRows([]);
            setChemistryQuery('');
            setState({ status: 'loading' });
            setScopeState(event.target.value as StatsScope);
          }}>
            <option value="all">{scopeText[locale].all}</option>
            <option value="historical">{scopeText[locale].historical}</option>
            <option value="strict">{scopeText[locale].strict}</option>
          </select>
          <p className="archive-summary__note">{mode === 'home-compact' ? scopeText[locale].homeNote : scopeText[locale].note}</p>
        </>}
      </div>
      {(state.status === 'loading' || (state.status === 'ready' && state.key !== key)) && !waitingForRetry && <p className="analytics-state" role="status">{t.loading}</p>}
      {waitingForRetry && <p className="analytics-state" role="status">{retryWaitText[locale]}</p>}
      {state.status === 'invalid' && <p className="analytics-state" role="status">{t.invalid}</p>}
      {state.status === 'restricted' && <p className="analytics-state" role="status">{t.restricted}</p>}
      {state.status === 'worker-unavailable' && <p className="analytics-state" role="status">{locale === 'ru' ? 'Worker недоступен или не сконфигурирован для чтения (503 service_unavailable). Защищённые данные очищены.' : locale === 'uk' ? 'Worker недоступний або не сконфігурований для читання (503 service_unavailable). Захищені дані очищено.' : 'The Worker is unavailable or not configured for reads (503 service_unavailable). Protected data was cleared.'}</p>}
      {state.status === 'error' && !waitingForRetry && <p className="analytics-state" role="alert">{t.error}</p>}
      {state.status === 'ready' && state.key === key && <>
        {mode === 'summary' && <InfoGrid columns={2} className="archive-summary__grid">
          <InfoCell label={supportsScope ? (effectiveScope === 'historical' ? scopeText[locale].matchesHistorical : effectiveScope === 'strict' ? scopeText[locale].matchesStrict : scopeText[locale].matchesAll) : t.matches} value={number(state.value.eligibleMatches)} numeric unknownLabel={t.unknownNote} />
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
        </InfoGrid>}
        {mode === 'home-compact' && <>
          <InfoGrid columns={2} className="archive-summary__grid archive-summary__home-grid">
            <InfoCell label={supportsScope ? (effectiveScope === 'historical' ? scopeText[locale].matchesHistorical : effectiveScope === 'strict' ? scopeText[locale].matchesStrict : scopeText[locale].matchesAll) : t.matches} value={number(state.value.eligibleMatches)} numeric unknownLabel={t.unknownNote} />
            <InfoCell label={t.known} value={number(state.value.knownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
            <InfoCell label={t.unknownOutcomes} value={number(state.value.unknownOutcomeMatches)} numeric unknownLabel={t.unknownNote} />
            <InfoCell label={`${t.wins} / ${t.draws} / ${t.losses}`} value={`${number(state.value.confirmedOutcomes.wins)} / ${number(state.value.confirmedOutcomes.draws)} / ${number(state.value.confirmedOutcomes.losses)}`} numeric unknownLabel={t.unknownNote} />
            <InfoCell label={t.winPercent} value={state.value.winPercent === null ? '—' : `${state.value.winPercent.toLocaleString(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: 1 })}%`} unknown={state.value.winPercent === null} unknownLabel={t.unknownNote} numeric />
            {state.value.dateUncertainMatches > 0 && <InfoCell label={t.dateUncertain} value={number(state.value.dateUncertainMatches)} numeric unknownLabel={t.dateNote} />}
          </InfoGrid>
          <p className="archive-summary__note archive-summary__home-coverage">{t.compactCoverage} {t.unknownNote}</p>
          <a className="home-text-link archive-summary__home-details" href="#analytics">{t.homeDetails}</a>
        </>}
        {mode !== 'home-compact' && mode !== 'chemistry' && <section className="archive-summary__details" aria-label={featureText[locale].maximum}>
          <h3>{featureText[locale].maximum}</h3>
          {state.value.maximumKills?.status === 'confirmed' ? <>
            <InfoGrid columns={2}><InfoCell label={featureText[locale].maximum} value={number(state.value.maximumKills.kills)} numeric unknownLabel={featureText[locale].coverage} /><InfoCell label={featureText[locale].holders} value={state.value.maximumKills.holders.join(', ') || '—'} unknown={!state.value.maximumKills.holders.length} unknownLabel={featureText[locale].coverage} /></InfoGrid>
            <p className="archive-summary__note">{featureText[locale].coverage}</p>
          </> : <p className="analytics-state" role="status">{mode === 'records' ? featureText[locale].noRecord : `— ${featureText[locale].coverage}`}</p>}
        </section>}
        {(mode === 'summary' || mode === 'chemistry') && <section className="archive-summary__details" aria-label={featureText[locale].chemistry}>
          <h3>{featureText[locale].chemistry}</h3>
          <p className="archive-summary__note">{chemistryText[locale].strictOnly}</p>
          {state.value.chemistry === undefined ? <p className="analytics-state" role="status">{featureText[locale].chemistryUnavailable}</p> : state.value.chemistry.length === 0 ? <p className="analytics-state" role="status">{featureText[locale].chemistryEmpty}</p> : <>
            <div className="archive-summary__chemistry-tools">
              <label htmlFor="chemistry-nickname-search">{chemistryText[locale].search}</label>
              <input id="chemistry-nickname-search" type="search" value={chemistryQuery} placeholder={chemistryText[locale].placeholder} onChange={event => setChemistryQuery(event.target.value)} />
              <p className="archive-summary__note" id="chemistry-selection-hint">{chemistryText[locale].limit}</p>
            </div>
            {visibleChemistryRows?.length ? visibleChemistryRows.map(({ pair, index }) => {
              const selected = selectedChemistryRows.includes(index);
              const selectionFull = selectedChemistryRows.length >= 2 && !selected;
              return <article className="archive-summary__chemistry-row" key={index}>
                <div className="archive-summary__chemistry-head">
                  <h4>{pair.members.join(' · ')}</h4>
                  <button className="button quiet" type="button" aria-pressed={selected} aria-describedby="chemistry-selection-hint" disabled={selectionFull} onClick={() => setSelectedChemistryRows(current => current.includes(index) ? current.filter(item => item !== index) : current.length < 2 ? [...current, index] : current)}>{selected ? chemistryText[locale].remove : chemistryText[locale].select}</button>
                </div>
                {renderChemistryStats(pair)}<p className="archive-summary__note">{featureText[locale].coverage}</p>
              </article>;
            }) : <p className="analytics-state" role="status">{chemistryText[locale].noMatches}</p>}
            {selectedChemistryPairs.length === 2 && <section className="archive-summary__chemistry-compare" aria-label={chemistryText[locale].comparison}>
              <h4>{chemistryText[locale].comparison}</h4>
              <p className="archive-summary__note">{chemistryText[locale].compareHint}</p>
              <div className="archive-summary__chemistry-pairs">
                {selectedChemistryPairs.map((pair, index) => <article key={selectedChemistryRows[index]}>
                  <h5>{pair.members.join(' · ')}</h5>
                  {renderChemistryStats(pair)}
                </article>)}
              </div>
            </section>}
          </>}
        </section>}
        {mode === 'summary'
          ? <p className="archive-summary__note">{t.coverage} {t.unknownNote} {state.value.dateUncertainMatches > 0 ? t.dateNote : ''} {t.metricsNote}</p>
          : mode === 'records' ? <p className="archive-summary__note">{state.value.maximumKills?.status === 'confirmed' ? featureText[locale].recordScope : featureText[locale].coverage}</p> : null}
      </>}
    </div>
  </section>;
}
