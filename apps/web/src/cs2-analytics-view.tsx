import { isRosterList, rosterUnavailable, rosterUnavailableText } from './roster-projection';
import React, { useEffect, useRef, useState } from 'react';
import type { MatchProfileResponseDto, MatchProfileStatisticsDto, MetricRatioDto } from '../../../packages/contracts/src/matches-http.js';
import type { RosterMemberDto } from '../../../packages/contracts/src/roster-http.js';
import { AnalyticsMetricGrid } from './analytics-primitives';
import { InfoCell, InfoGrid } from './info-cell';
import { ArchiveSummaryPanel } from './archive-summary';
import { ArchiveCoveragePanel } from './archive-coverage';
import './cs2-analytics.css';

type Locale = 'ru' | 'uk' | 'en';
type Period = 'all' | 'current-month' | 'current-year' | 'custom';
type ProfileResult = { statistics?: MatchProfileStatisticsDto; history?: MatchProfileResponseDto['history']; projectionContext: string };
type State = 'loading' | 'ready' | 'empty' | 'error' | 'restricted' | 'unavailable';
type CompareState = 'idle' | 'loading' | 'ready' | 'error' | 'unavailable';
// This app-lifetime memory stores only the two opaque selection inputs. Profile DTOs and
// comparison results remain component-local and are always fetched again after navigation.
let rememberedAnalyticsSelection: { firstRef: string; secondRef: string } | null = null;

function rememberAnalyticsSelection(firstRef: string, secondRef: string): void {
  rememberedAnalyticsSelection = firstRef || secondRef ? { firstRef, secondRef } : null;
}

const individualCopy = {
  ru: { title: 'Статистика игрока', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', open: 'Показать статистику', choose: 'Выберите игрока A.', noStatistics: 'Нет доступной статистики за выбранный период.', wrapped: 'Личный MAD Wrapped', eligibleMatches: 'Пригодные матчи', knownOutcomes: 'Матчи с известным исходом', unknownOutcomes: 'Неизвестный исход', coverage: 'Охват доступной истории', coverageUnknown: 'Неизвестен', noKnownOutcomes: 'Нет известных исходов для расчёта WIN%', period: 'Период', complete: 'Полная', incomplete: 'Неполная', historyUnknown: 'Счётчики относятся только к разрешённым матчам профиля; полнота истории неизвестна.' },
  uk: { title: 'Статистика гравця', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', open: 'Показати статистику', choose: 'Оберіть гравця A.', noStatistics: 'Немає доступної статистики за вибраний період.', wrapped: 'Особистий MAD Wrapped', eligibleMatches: 'Придатні матчі', knownOutcomes: 'Матчі з відомим результатом', unknownOutcomes: 'Невідомий результат', coverage: 'Охоплення доступної історії', coverageUnknown: 'Невідоме', noKnownOutcomes: 'Немає відомих результатів для розрахунку WIN%', period: 'Період', complete: 'Повна', incomplete: 'Неповна', historyUnknown: 'Лічильники стосуються лише дозволених матчів профілю; повнота історії невідома.' },
  en: { title: 'Player statistics', wins: 'Wins', draws: 'Draws', losses: 'Losses', open: 'Show statistics', choose: 'Choose player A.', noStatistics: 'No statistics are available for this period.', wrapped: 'Personal MAD Wrapped', eligibleMatches: 'Eligible matches', knownOutcomes: 'Matches with known outcome', unknownOutcomes: 'Unknown outcome', coverage: 'Available history coverage', coverageUnknown: 'Unknown', noKnownOutcomes: 'No known outcomes to calculate WIN%', period: 'Period', complete: 'Complete', incomplete: 'Incomplete', historyUnknown: 'Counts cover only authorized profile matches; completeness of the history is unknown.' },
};
type Copy = {
  title: string; eyebrow: string; mock: string; intro: string; compare: string; refresh: string; selectA: string; selectB: string;
  choose: string; period: string; all: string; month: string; year: string; custom: string; from: string; to: string;
  timezone: string; noMembers: string; listError: string; restricted: string; retry: string; loading: string;
  rangeRequired: string; sameProfile: string; compareButton: string; noData: string; noStatistics: string; noMatches: string;
  unavailable: string; requestError: string; incomplete: string; notComparable: string; matches: string; kills: string;
  deaths: string; assists: string; plusMinus: string; kd: string; adr: string; hs: string; winRate: string;
  kast: string; rating: string; accuracy: string; coverageNote: string; periodNote: string; metric: string;
};
const copy: Record<Locale, Copy> = {
  ru: { title: 'Статистика CS2', eyebrow: 'MAD / CS2 ANALYTICS', mock: 'Синтетическая демонстрация', intro: 'Выберите одного игрока для просмотра статистики или двух для сравнения за один период.', compare: 'Сравнение игроков', refresh: 'Обновить ростер', selectA: 'Игрок A', selectB: 'Игрок B', choose: 'Выберите участника', period: 'Период', all: 'Всё время', month: 'Текущий месяц · Europe/Kyiv', year: 'Текущий год · Europe/Kyiv', custom: 'Выбрать даты', from: 'С даты', to: 'По дату (не включая)', timezone: 'Границы календарных периодов вычисляет сервер в Europe/Kyiv.', noMembers: 'Нет участников с разрешённой ссылкой на профиль.', listError: 'Не удалось загрузить ростер.', restricted: 'Ростер недоступен.', retry: 'Повторить', loading: 'Загрузка…', rangeRequired: 'Укажите обе даты диапазона. Конец должен быть позже начала.', sameProfile: 'Нужно выбрать двух разных участников.', compareButton: 'Сравнить', noData: 'Нет данных', noStatistics: 'Сводные показатели не вернулись в разрешённых проекциях обоих профилей; тире не означает ноль.', noMatches: 'В выбранном периоде нет подтверждённых матчей с доступной историей.', unavailable: 'Профиль сейчас недоступен. Обновите ростер и выберите участников снова.', requestError: 'Не удалось проверить выбранные профили. Повторите запрос.', incomplete: 'Неполное покрытие', notComparable: 'Разные знаменатели — значения не сравниваются', matches: 'Матчи', kills: 'Убийства', deaths: 'Смерти', assists: 'Помощь', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', periodNote: 'Учитываются только матчи с подтверждённой датой и членством, целиком попадающими в выбранный период.', coverageNote: 'Показываются только поля, выданные сервером. Неизвестные значения остаются тире; соотношения сопоставляются только при одинаковом знаменателе.', metric: 'Показатель' },
  uk: { title: 'Статистика CS2', eyebrow: 'MAD / CS2 ANALYTICS', mock: 'Синтетична демонстрація', intro: 'Оберіть одного гравця для перегляду статистики або двох для порівняння за один період.', compare: 'Порівняння гравців', refresh: 'Оновити ростер', selectA: 'Гравець A', selectB: 'Гравець B', choose: 'Оберіть учасника', period: 'Період', all: 'Увесь час', month: 'Поточний місяць · Europe/Kyiv', year: 'Поточний рік · Europe/Kyiv', custom: 'Обрати дати', from: 'Від дати', to: 'До дати (не включно)', timezone: 'Межі календарних періодів обчислює сервер у Europe/Kyiv.', noMembers: 'Немає учасників із дозволеним посиланням на профіль.', listError: 'Не вдалося завантажити ростер.', restricted: 'Ростер недоступний.', retry: 'Повторити', loading: 'Завантаження…', rangeRequired: 'Укажіть обидві дати періоду. Кінець має бути пізніше початку.', sameProfile: 'Потрібно обрати двох різних учасників.', compareButton: 'Порівняти', noData: 'Немає даних', noStatistics: 'Зведені показники не повернулися у дозволених проєкціях обох профілів; тире не означає нуль.', noMatches: 'У вибраному періоді немає підтверджених матчів із доступною історією.', unavailable: 'Профіль зараз недоступний. Оновіть ростер і виберіть учасників знову.', requestError: 'Не вдалося перевірити вибрані профілі. Повторіть запит.', incomplete: 'Неповне покриття', notComparable: 'Різні знаменники — значення не порівнюються', matches: 'Матчі', kills: 'Убивства', deaths: 'Смерті', assists: 'Асисти', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', periodNote: 'Враховуються лише матчі з підтвердженими датами й членством, що повністю входять у вибраний період.', coverageNote: 'Показано лише поля, надані сервером. Невідомі значення залишаються тире; співвідношення зіставляються лише за однакового знаменника.', metric: 'Показник' },
  en: { title: 'CS2 statistics', eyebrow: 'MAD / CS2 ANALYTICS', mock: 'Synthetic demo', intro: 'Choose one player to view statistics or two to compare over the same period.', compare: 'Player comparison', refresh: 'Refresh roster', selectA: 'Player A', selectB: 'Player B', choose: 'Choose a member', period: 'Period', all: 'All time', month: 'Current month · Europe/Kyiv', year: 'Current year · Europe/Kyiv', custom: 'Choose dates', from: 'From date', to: 'To date (exclusive)', timezone: 'The server calculates calendar boundaries in Europe/Kyiv.', noMembers: 'No members with an authorized profile reference are available.', listError: 'Could not load the roster.', restricted: 'Roster unavailable.', retry: 'Retry', loading: 'Loading…', rangeRequired: 'Enter both dates. The end must be after the start.', sameProfile: 'Choose two different members.', compareButton: 'Compare', noData: 'No data', noStatistics: 'Summary values were not returned in both authorized profile projections; a dash does not mean zero.', noMatches: 'No confirmed matches with available history exist in this period.', unavailable: 'A profile is unavailable now. Refresh the roster and select members again.', requestError: 'Could not verify the selected profiles. Retry the request.', incomplete: 'Incomplete coverage', notComparable: 'Different denominators — values are not compared', matches: 'Matches', kills: 'Kills', deaths: 'Deaths', assists: 'Assists', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', periodNote: 'Only matches with confirmed dates and membership fully within the selected period are included.', coverageNote: 'Only server-authorized fields are shown. Unknown values remain dashes; ratios are compared only when denominators match.', metric: 'Metric' },
};

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value); }
function isRatio(value: unknown): value is MetricRatioDto {
  return isRecord(value) && (value.status === 'unknown' ? Object.keys(value).length === 1
    : value.status === 'confirmed' && Number.isFinite(value.numerator) && Number(value.numerator) >= 0
      && Number.isFinite(value.denominator) && Number(value.denominator) > 0
      && ['complete', 'incomplete'].includes(String(value.coverage)) && Object.keys(value).length === 4);
}
function isPersonalWrapped(value: unknown): value is NonNullable<MatchProfileStatisticsDto['wrapped']> {
  if (!isRecord(value) || Object.keys(value).some(key => !['eligibleMatches', 'knownOutcomeMatches', 'unknownOutcomeMatches', 'confirmedOutcomes', 'winPercent', 'coverage'].includes(key))) return false;
  if (!['eligibleMatches', 'knownOutcomeMatches', 'unknownOutcomeMatches'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) return false;
  const outcomes = value.confirmedOutcomes;
  if (!isRecord(outcomes) || Object.keys(outcomes).some(key => !['wins', 'draws', 'losses'].includes(key))
    || !['wins', 'draws', 'losses'].every(key => Number.isSafeInteger(outcomes[key]) && Number(outcomes[key]) >= 0)) return false;
  const known = Number(value.knownOutcomeMatches);
  return Number(value.eligibleMatches) === known + Number(value.unknownOutcomeMatches)
    && known === Number(outcomes.wins) + Number(outcomes.draws) + Number(outcomes.losses)
    && value.coverage === 'unknown'
    && (known === 0 ? value.winPercent === null : typeof value.winPercent === 'number'
      && Number.isFinite(value.winPercent) && value.winPercent >= 0 && value.winPercent <= 100);
}
function isStatistics(value: unknown): value is MatchProfileStatisticsDto {
  if (!isRecord(value)) return false;
  const keys = ['matches', 'wins', 'draws', 'losses', 'kills', 'deaths', 'assists', 'plusMinus', 'plusMinusCoverage', 'kd', 'adr', 'headshotPercent', 'winPercent', 'kast', 'rating', 'accuracy', 'completeness', 'wrapped', 'sampleCoverage'];
  if (Object.keys(value).some(key => !keys.includes(key)) || !['matches', 'wins', 'draws', 'losses'].every(key => Number.isSafeInteger(value[key]) && Number(value[key]) >= 0)) return false;
  if (value.wrapped !== undefined && !isPersonalWrapped(value.wrapped)) return false;
  if (value.sampleCoverage !== undefined && !isRecord(value.sampleCoverage)) return false;
  if (value.sampleCoverage !== undefined && !['totalMatches', 'killsMatches', 'deathsMatches', 'assistsMatches', 'kdPairedMatches', 'kdPairedKills', 'kdPairedDeaths', 'knownOutcomeMatches', 'unknownOutcomeMatches', 'observedAdrMatches', 'observedHsMatches', 'observedKastMatches', 'observedRatingMatches', 'observedSAccMatches'].every(k => Number.isSafeInteger((value.sampleCoverage as Record<string, unknown>)[k]) && Number((value.sampleCoverage as Record<string, unknown>)[k]) >= 0)) return false;
  if (Number(value.wins) + Number(value.draws) + Number(value.losses) > Number(value.matches)) return false;
  if (!['complete', 'incomplete', 'unknown'].includes(String(value.plusMinusCoverage)) || !['complete', 'incomplete'].includes(String(value.completeness))) return false;
  for (const key of ['kills', 'deaths', 'assists', 'plusMinus']) if (value[key] !== null && (typeof value[key] !== 'number' || !Number.isFinite(value[key]))) return false;
  if (!['kd', 'adr', 'headshotPercent', 'winPercent', 'kast', 'accuracy'].every(key => isRatio(value[key]))) return false;
  const rating = value.rating;
  return isRecord(rating) && (rating.status === 'unknown' ? Object.keys(rating).length === 1
    : rating.status === 'confirmed' && typeof rating.value === 'number' && Number.isFinite(rating.value)
      && ['complete', 'incomplete'].includes(String(rating.coverage)) && Object.keys(rating).length === 3);
}
function readProfile(value: unknown): ProfileResult | null {
  if (!isRecord(value) || typeof value.projectionContext !== 'string'
    || Object.keys(value).some(key => !['projectionContext', 'nickname', 'role', 'avatar', 'history', 'membershipHistory', 'statistics'].includes(key))) return null;
  if (value.statistics !== undefined && !isStatistics(value.statistics)) return null;
  if (value.history !== undefined && (!Array.isArray(value.history) || value.history.some(row => !isRecord(row) || Object.keys(row).some(key => !['date', 'result', 'map'].includes(key))))) return null;
  return { projectionContext: value.projectionContext, ...(value.statistics === undefined ? {} : { statistics: value.statistics }), ...(value.history === undefined ? {} : { history: value.history as MatchProfileResponseDto['history'] }) };
}

type TextValue = { value: string; unknown: boolean; unknownLabel?: string };
function count(value: number | null, locale: Locale, unknown: string): TextValue { return value === null ? { value: '—', unknown: true, unknownLabel: unknown } : { value: new Intl.NumberFormat(locale).format(value), unknown: false }; }
function ratioValue(value: MetricRatioDto, percent: boolean, digits: number, locale: Locale, unknown: string, incomplete: string): TextValue {
  if (value.status === 'unknown') return { value: '—', unknown: true, unknownLabel: unknown };
  const raw = value.numerator / value.denominator * (percent ? 100 : 1);
  const formatted = new Intl.NumberFormat(locale, { minimumFractionDigits: percent ? 1 : digits, maximumFractionDigits: percent ? 1 : digits }).format(raw);
  return { value: `${formatted}${percent ? '%' : ''} · ${value.numerator}/${value.denominator}${value.coverage === 'incomplete' ? ` · ${incomplete}` : ''}`, unknown: false };
}
function pairedRatio(a: MetricRatioDto | undefined, b: MetricRatioDto | undefined, percent: boolean, digits: number, locale: Locale, text: Copy): [TextValue, TextValue] {
  if (!a || !b || a.status === 'unknown' || b.status === 'unknown') return [
    a ? ratioValue(a, percent, digits, locale, text.noData, text.incomplete) : { value: '—', unknown: true, unknownLabel: text.noStatistics },
    b ? ratioValue(b, percent, digits, locale, text.noData, text.incomplete) : { value: '—', unknown: true, unknownLabel: text.noStatistics },
  ];
  if (a.denominator !== b.denominator) return [
    { value: '—', unknown: true, unknownLabel: text.notComparable },
    { value: '—', unknown: true, unknownLabel: text.notComparable },
  ];
  return [ratioValue(a, percent, digits, locale, text.noData, text.incomplete), ratioValue(b, percent, digits, locale, text.noData, text.incomplete)];
}

export function Cs2AnalyticsView({ locale: requestedLocale, embedded = false, periodState }: { locale?: Locale; embedded?: boolean; periodState?: { value: Period; setValue: (value: Period) => void; from: string; setFrom: (value: string) => void; to: string; setTo: (value: string) => void } }) {
  const [standaloneLocale, setStandaloneLocale] = useState<Locale>(requestedLocale ?? 'ru');
  const locale = embedded ? (requestedLocale ?? 'ru') : standaloneLocale;
  const text = copy[locale];
  const individual = individualCopy[locale];
  const [listState, setListState] = useState<State>('loading');
  const [members, setMembers] = useState<readonly RosterMemberDto[]>([]);
  const [firstRef, setFirstRef] = useState('');
  const [secondRef, setSecondRef] = useState('');
  const [localPeriod, setLocalPeriod] = useState<Period>('all');
  const [scope, setScope] = useState<'all' | 'historical' | 'strict'>('all');
  const period = periodState?.value ?? localPeriod;
  const setPeriod = periodState?.setValue ?? setLocalPeriod;
  const [localFrom, setLocalFrom] = useState('');
  const [localTo, setLocalTo] = useState('');
  const from = periodState?.from ?? localFrom;
  const to = periodState?.to ?? localTo;
  const setFrom = periodState?.setFrom ?? setLocalFrom;
  const setTo = periodState?.setTo ?? setLocalTo;
  const [compareState, setCompareState] = useState<CompareState>('idle');
  const [profiles, setProfiles] = useState<readonly [ProfileResult, ProfileResult?] | null>(null);
  const [message, setMessage] = useState('');
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusResultsAfterExplicitRead = useRef(false);
  const rosterSequence = useRef(0);
  const rosterAbort = useRef<AbortController | null>(null);
  const rosterPending = useRef(false);
  const compareSequence = useRef(0);
  const compareAbort = useRef<AbortController | null>(null);
  const comparePeriodKey = `${period}:${from}:${to}`;
  const confirmedComparePeriodKey = useRef(comparePeriodKey);

  const clearRosterAfterAccessChange = (nextState: 'restricted' | 'error') => {
    rosterSequence.current += 1; rosterAbort.current?.abort(); rosterAbort.current = null; rosterPending.current = false;
    rememberedAnalyticsSelection = null;
    setMembers([]); setFirstRef(''); setSecondRef(''); setListState(nextState);
  };
  const clearCompare = () => { focusResultsAfterExplicitRead.current = false; compareSequence.current += 1; compareAbort.current?.abort(); compareAbort.current = null; setProfiles(null); setCompareState('idle'); setMessage(''); };
  useEffect(() => {
    if (confirmedComparePeriodKey.current === comparePeriodKey) return;
    confirmedComparePeriodKey.current = comparePeriodKey;
    clearCompare();
  }, [comparePeriodKey]);
  const loadRoster = async (refresh = false) => {
    if (document.visibilityState !== 'visible') return;
    if (rosterUnavailable()) { setListState('unavailable'); return; }
    const sequence = ++rosterSequence.current;
    rosterAbort.current?.abort();
    if (!refresh) { clearCompare(); setMembers([]); setFirstRef(''); setSecondRef(''); setListState('loading'); }
    const controller = new AbortController(); rosterAbort.current = controller;
    rosterPending.current = true;
    try {
      const response = await fetch('/api/roster', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
      if (sequence !== rosterSequence.current || controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) { clearCompare(); clearRosterAfterAccessChange('restricted'); return; }
      const body: unknown = await response.json();
      if (sequence !== rosterSequence.current || controller.signal.aborted) return;
      if (!response.ok || !isRosterList(body)) throw new Error('invalid-roster-response');
      const selectable = body.items.filter(row => !!row.profileRef);
      const remembered = rememberedAnalyticsSelection;
      const nextFirstRef = remembered && selectable.some(member => member.profileRef === remembered.firstRef) ? remembered.firstRef : '';
      const nextSecondRef = remembered && selectable.some(member => member.profileRef === remembered.secondRef) ? remembered.secondRef : '';
      rememberAnalyticsSelection(nextFirstRef, nextSecondRef);
      setMembers(selectable);
      setFirstRef(nextFirstRef);
      setSecondRef(nextSecondRef);
      setListState(selectable.length ? 'ready' : 'empty');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (sequence !== rosterSequence.current || controller.signal.aborted) return;
      clearCompare(); clearRosterAfterAccessChange('error');
    } finally {
      if (rosterAbort.current === controller) rosterAbort.current = null;
      if (sequence === rosterSequence.current) rosterPending.current = false;
    }
  };
  const fetchProfile = async (profileRef: string, query: URLSearchParams, signal: AbortSignal): Promise<{ response: Response; result: ProfileResult | null }> => {
    const response = await fetch(`/api/roster/profiles/${encodeURIComponent(profileRef)}?${query}`, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal });
    if (!response.ok) return { response, result: null };
    const body: unknown = await response.json();
    return { response, result: readProfile(body) };
  };
  const readStatistics = async (refresh = false) => {
    if (!firstRef) { focusResultsAfterExplicitRead.current = false; setProfiles(null); setCompareState('error'); setMessage(individual.choose); return; }
    if (firstRef === secondRef) { focusResultsAfterExplicitRead.current = false; setProfiles(null); setCompareState('error'); setMessage(text.sameProfile); return; }
    if (period === 'custom' && (!from || !to || from >= to)) { focusResultsAfterExplicitRead.current = false; setProfiles(null); setCompareState('error'); setMessage(text.rangeRequired); return; }
    rosterSequence.current += 1;
    rosterAbort.current?.abort();
    rosterAbort.current = null;
    const sequence = ++compareSequence.current;
    focusResultsAfterExplicitRead.current = !refresh;
    compareAbort.current?.abort();
    const controller = new AbortController(); compareAbort.current = controller;
    if (!refresh) { setProfiles(null); setCompareState('loading'); setMessage(''); }
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
    const query = new URLSearchParams({ period });
    if (scope !== 'all') query.set('scope', scope);
    if (period === 'custom') { query.set('from', from); query.set('to', to); }
    try {
      const refs = secondRef ? [firstRef, secondRef] : [firstRef];
      const [first, second] = await Promise.all(refs.map(ref => fetchProfile(ref, query, signal)));
      if (sequence !== compareSequence.current || controller.signal.aborted) return;
      if (!first) throw new Error('missing-profile-projection');
      if ([first, second].some(row => row && [401, 403, 404].includes(row.response.status))) {
        focusResultsAfterExplicitRead.current = false;
        setProfiles(null);
        setCompareState('unavailable'); setMessage(text.unavailable); clearRosterAfterAccessChange('restricted'); return;
      }
      if (first.response.status === 400 || second?.response.status === 400) { focusResultsAfterExplicitRead.current = false; setProfiles(null); setCompareState('error'); setMessage(text.requestError); return; }
      if (!first.response.ok || !first.result || (second && (!second.response.ok || !second.result))) throw new Error('invalid-profile-projection');
      const rosterResponse = await fetch('/api/roster', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal });
      if (sequence !== compareSequence.current || controller.signal.aborted) return;
      const rosterBody: unknown = rosterResponse.ok ? await rosterResponse.json() : null;
      if (sequence !== compareSequence.current || controller.signal.aborted) return;
      if (rosterResponse.status === 401 || rosterResponse.status === 403) {
        focusResultsAfterExplicitRead.current = false;
        setProfiles(null);
        setCompareState('unavailable'); setMessage(text.unavailable); clearRosterAfterAccessChange('restricted'); return;
      }
      if (!rosterResponse.ok || !isRosterList(rosterBody)) throw new Error('invalid-refreshed-roster');
      const currentMembers = rosterBody.items.filter(member => !!member.profileRef);
      if (refs.some(ref => !currentMembers.some(member => member.profileRef === ref))) {
        focusResultsAfterExplicitRead.current = false;
        setProfiles(null);
        setCompareState('unavailable'); setMessage(text.unavailable); clearRosterAfterAccessChange('restricted'); return;
      }
      setMembers(currentMembers);
      setProfiles(second?.result ? [first.result, second.result] : [first.result]);
      setCompareState('ready');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      if (sequence !== compareSequence.current || controller.signal.aborted) return;
      focusResultsAfterExplicitRead.current = false;
      setProfiles(null); setCompareState('error'); setMessage(text.requestError); clearRosterAfterAccessChange('error');
    } finally {
      if (compareAbort.current === controller) compareAbort.current = null;
    }
  };
  useEffect(() => {
    if (compareState !== 'ready' || !profiles || !focusResultsAfterExplicitRead.current) return;
    focusResultsAfterExplicitRead.current = false;
    resultsHeadingRef.current?.focus();
  }, [compareState, profiles]);
  useEffect(() => {
    let wasHidden = document.visibilityState !== 'visible';
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        if (listState === 'loading') {
          rosterSequence.current += 1;
          rosterAbort.current?.abort();
          rosterAbort.current = null;
          rosterPending.current = false;
        }
        return;
      }
      if (wasHidden && listState === 'loading') {
        wasHidden = false;
        if (!rosterPending.current) void loadRoster();
      }
    };
    if (!wasHidden && listState === 'loading' && !rosterPending.current) void loadRoster();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [listState]);
  useEffect(() => () => {
    rosterSequence.current += 1;
    rosterAbort.current?.abort();
    rosterAbort.current = null;
    rosterPending.current = false;
    compareSequence.current += 1;
    compareAbort.current?.abort();
    compareAbort.current = null;
  }, []);

  useEffect(() => {
    if (listState !== 'ready') return;
    let timer: number | undefined;
    let wasHidden = document.visibilityState !== 'visible';
    let resumeSelectedComparison = false;
    const revalidate = () => {
      if (document.visibilityState !== 'visible' || compareAbort.current || rosterAbort.current) return;
      if (compareState === 'ready') void readStatistics(true);
      else if (compareState !== 'loading') void loadRoster(true);
    };
    const schedule = () => { if (!wasHidden && document.visibilityState === 'visible') timer = window.setTimeout(() => { revalidate(); schedule(); }, 5000); };
    const resume = () => {
      if (resumeSelectedComparison && firstRef) {
        resumeSelectedComparison = false;
        void readStatistics(true);
      } else revalidate();
      schedule();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasHidden = true;
        resumeSelectedComparison = compareState === 'loading';
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        rosterAbort.current?.abort(); rosterAbort.current = null; rosterSequence.current += 1;
        rosterPending.current = false;
        compareAbort.current?.abort(); compareAbort.current = null; compareSequence.current += 1;
        return;
      }
      if (wasHidden) { wasHidden = false; resume(); }
    };
    const onFocus = () => { if (document.visibilityState === 'visible' && wasHidden) { wasHidden = false; resume(); } };
    schedule();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [listState, compareState, firstRef, secondRef, period, from, to, locale]);

  const selected = (ref: string) => members.find(member => member.profileRef === ref);
  const number = (value: number | null | undefined): TextValue => value === undefined ? { value: '—', unknown: true, unknownLabel: text.noStatistics } : count(value, locale, text.noData);
  const metricRows = profiles?.[0].statistics && (!profiles[1] || profiles[1]?.statistics) ? (() => {
    const a = profiles[0].statistics; const b = profiles[1]?.statistics;
    const rows: { label: string; a: TextValue; b: TextValue }[] = [];
    const add = (label: string, left: TextValue, right: TextValue) => rows.push({ label, a: left, b: right });
    add(text.matches, number(a.matches), number(b?.matches));
    add(individual.wins, number(a.wins), number(b?.wins));
    add(individual.draws, number(a.draws), number(b?.draws));
    add(individual.losses, number(a.losses), number(b?.losses));
    if (a.wrapped?.unknownOutcomeMatches !== undefined || b?.wrapped?.unknownOutcomeMatches !== undefined) {
      add(individual.unknownOutcomes, number(a.wrapped?.unknownOutcomeMatches), number(b?.wrapped?.unknownOutcomeMatches));
    }
    add(text.kills, number(a?.kills), number(b?.kills)); add(text.deaths, number(a?.deaths), number(b?.deaths)); add(text.assists, number(a?.assists), number(b?.assists));
    const plusMinus = (stats: MatchProfileStatisticsDto | undefined): TextValue => {
      if (!stats) return { value: '—', unknown: true, unknownLabel: text.noStatistics };
      const result = count(stats.plusMinus, locale, text.noData);
      return result.unknown || stats.plusMinusCoverage !== 'incomplete' ? result : { ...result, value: `${result.value} · ${text.incomplete}` };
    };
    add(text.plusMinus, plusMinus(a), plusMinus(b));
    const ratioSpecs: [string, MatchProfileStatisticsDto['kd'] | undefined, MatchProfileStatisticsDto['kd'] | undefined, boolean, number][] = [
      [text.kd, a?.kd, b?.kd, false, 2], [text.adr, a?.adr, b?.adr, false, 1], [text.hs, a?.headshotPercent, b?.headshotPercent, true, 1],
      [text.winRate, a?.winPercent, b?.winPercent, true, 1], [text.kast, a?.kast, b?.kast, true, 1], [text.accuracy, a?.accuracy, b?.accuracy, true, 1],
    ];
    for (const [label, left, right, percent, digits] of ratioSpecs) { const [lv, rv] = pairedRatio(left, right, percent, digits, locale, text); add(label, lv, rv); }
    const rating = (value: MatchProfileStatisticsDto['rating'] | undefined): TextValue => !value || value.status === 'unknown'
      ? { value: '—', unknown: true, unknownLabel: value ? text.noData : text.noStatistics }
      : { value: `${new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value.value)}${value.coverage === 'incomplete' ? ` · ${text.incomplete}` : ''}`, unknown: false };
    add(text.rating, rating(a?.rating), rating(b?.rating));
    return rows;
  })() : [];
  const firstMember = selected(firstRef); const secondMember = selected(secondRef);
  const historyEmpty = !!profiles && profiles.every(profile => Array.isArray(profile?.history) && profile.history.length === 0);
  const resultPeriodLabel = period === 'custom' ? `${from} — ${to}` : period === 'current-month' ? text.month : period === 'current-year' ? text.year : text.all;
  const wrappedPeriod = period === 'custom' ? `${from} — ${to}` : period === 'current-month' ? individual.period + ': ' + text.month : period === 'current-year' ? individual.period + ': ' + text.year : individual.period + ': ' + text.all;
  const personalWrapped = (profile: ProfileResult, label: string) => {
    const stats = profile.statistics;
    const wrapped = stats?.wrapped;
    if (!stats || !wrapped) return null;
    const win = wrapped.winPercent === null
      ? { value: '—', unknown: true, unknownLabel: individual.noKnownOutcomes }
      : { value: `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(wrapped.winPercent)}%`, unknown: false };
    return <section className="matches-panel" aria-label={`${individual.wrapped}: ${label}`} key={`${label}-wrapped`}>
      <div className="panel-head"><h3>{individual.wrapped}</h3><span className="panel-note">{wrappedPeriod}</span></div>
      <InfoGrid columns={2}>
        <InfoCell label={scope === 'historical' ? (locale === 'en' ? 'Historical MAD 2.2 matches' : locale === 'uk' ? 'Історичні матчі MAD 2.2' : 'Исторические матчи MAD 2.2') : scope === 'strict' ? (locale === 'en' ? 'Confirmed CS2 5×5 matches' : locale === 'uk' ? 'Підтверджені CS2 5×5' : 'Подтверждённые CS2 5×5') : (locale === 'en' ? 'Available archive matches' : locale === 'uk' ? 'Доступні матчі архіву' : 'Доступные матчи архива')} value={number(wrapped.eligibleMatches).value} numeric unknownLabel={text.noData} />
        <InfoCell label={individual.knownOutcomes} value={number(wrapped.knownOutcomeMatches).value} numeric unknownLabel={text.noData} />
        <InfoCell label={individual.unknownOutcomes} value={number(wrapped.unknownOutcomeMatches).value} numeric unknownLabel={text.noData} />
        <InfoCell label={individual.wins} value={number(wrapped.confirmedOutcomes.wins).value} numeric unknownLabel={text.noData} />
        <InfoCell label={individual.draws} value={number(wrapped.confirmedOutcomes.draws).value} numeric unknownLabel={text.noData} />
        <InfoCell label={individual.losses} value={number(wrapped.confirmedOutcomes.losses).value} numeric unknownLabel={text.noData} />
        <InfoCell label={text.winRate} value={win.value} unknown={win.unknown} unknownLabel={win.unknownLabel ?? text.noData} numeric />
        <InfoCell label={individual.coverage} value={wrapped.coverage === 'unknown' ? individual.coverageUnknown : '—'} unknown={wrapped.coverage !== 'unknown'} unknownLabel={individual.historyUnknown} />
      </InfoGrid>
      <p className="analytics-state">{individual.historyUnknown}</p>
    </section>;
  };

  return <section className={`analytics-shell${embedded ? ' analytics-shell--embedded' : ''}`}>
    <div className="analytics-topline"><div><p className="eyebrow">{text.eyebrow}</p><h1>{text.title}</h1></div><div className="analytics-topline-right"><span className="demo-badge"><span className="demo-dot" />{document.getElementById('root')?.dataset.roster === 'public'
      ? (locale === 'en' ? 'D1 data · read-only (incomplete summary)' : locale === 'uk' ? 'Дані D1 · read-only (зведення неповне)' : 'Данные D1 · read-only (сводка неполная)')
      : text.mock}</span>{!embedded && <div className="locale-switch" aria-label="Language">{(['ru', 'uk', 'en'] as const).map(lang => <button key={lang} className={`locale-button${locale === lang ? ' is-selected' : ''}`} aria-pressed={locale === lang} onClick={() => setStandaloneLocale(lang)}>{lang.toUpperCase()}</button>)}</div>}</div></div>
    <div className="content"><p className="analytics-intro">{text.intro}</p><ArchiveCoveragePanel locale={locale} /><ArchiveSummaryPanel locale={locale} {...(periodState ? { periodState } : {})} />
      <section className="matches-panel" aria-labelledby="analytics-heading"><div className="panel-head"><div><h2 id="analytics-heading">{text.compare}</h2><span className="panel-note">{listState === 'loading' ? text.loading : listState === 'ready' || listState === 'empty' ? members.length : null}</span></div><button className="button quiet" type="button" onClick={() => void loadRoster()} disabled={listState === 'loading'}>{text.refresh}</button></div>
        <form className="analytics-form" onSubmit={event => { event.preventDefault(); void readStatistics(); }}>
          <div className="analytics-control"><label htmlFor="analytics-player-a">{text.selectA}</label><select id="analytics-player-a" value={firstRef} disabled={listState !== 'ready'} onChange={event => { const value = event.target.value; setFirstRef(value); rememberAnalyticsSelection(value, secondRef); clearCompare(); }}><option value="">{text.choose}</option>{members.map((member, index) => <option key={member.profileRef} value={member.profileRef}>{member.nickname ?? `${text.selectA} ${index + 1}`}</option>)}</select></div>
          <div className="analytics-control"><label htmlFor="analytics-player-b">{text.selectB}</label><select id="analytics-player-b" value={secondRef} disabled={listState !== 'ready'} onChange={event => { const value = event.target.value; setSecondRef(value); rememberAnalyticsSelection(firstRef, value); clearCompare(); }}><option value="">{text.choose}</option>{members.map((member, index) => <option key={member.profileRef} value={member.profileRef}>{member.nickname ?? `${text.selectB} ${index + 1}`}</option>)}</select></div>
          <div className="analytics-control"><label htmlFor="analytics-period">{text.period}</label><select id="analytics-period" value={period} onChange={event => { setPeriod(event.target.value as Period); clearCompare(); }}><option value="all">{text.all}</option><option value="current-month">{text.month}</option><option value="current-year">{text.year}</option><option value="custom">{text.custom}</option></select></div>
          <div className="analytics-control"><label htmlFor="analytics-scope">{locale === 'en' ? 'Scope' : locale === 'uk' ? 'Охоплення' : 'Охват'}</label><select id="analytics-scope" value={scope} onChange={event => { setScope(event.target.value as 'all' | 'historical' | 'strict'); clearCompare(); }}><option value="all">{locale === 'en' ? 'All history' : locale === 'uk' ? 'Вся історія' : 'Вся история'}</option><option value="historical">{locale === 'en' ? 'Historical MAD 2.2' : locale === 'uk' ? 'Історична MAD 2.2' : 'Историческая MAD 2.2'}</option><option value="strict">{locale === 'en' ? 'Strict CS2 5×5' : locale === 'uk' ? 'Строгі CS2 5×5' : 'Строгие CS2 5×5'}</option></select></div>
          {period === 'custom' && <div className="analytics-period-dates"><div className="analytics-control"><label htmlFor="analytics-from">{text.from}</label><input id="analytics-from" type="date" value={from} onChange={event => { setFrom(event.target.value); clearCompare(); }} /></div><div className="analytics-control"><label htmlFor="analytics-to">{text.to}</label><input id="analytics-to" type="date" value={to} onChange={event => { setTo(event.target.value); clearCompare(); }} /></div></div>}
          <p className="analytics-period-note">{text.timezone}</p>
          <div className="analytics-actions"><button className="button primary" type="submit" disabled={listState !== 'ready' || compareState === 'loading'}>{secondRef ? text.compareButton : individual.open}</button>{compareState === 'loading' && <span role="status">{text.loading}</span>}</div>
        </form>
        {listState === 'unavailable' && <p className="analytics-state" role="status">{rosterUnavailableText[locale]}</p>}
        {listState === 'empty' && <p className="analytics-state" role="status">{text.noMembers}</p>}
        {listState === 'restricted' && <p className="analytics-state" role="status">{text.restricted}</p>}
        {listState === 'error' && <p className="analytics-state" role="alert">{text.listError}</p>}
        {compareState === 'error' && <p className="analytics-state" role="alert">{message}</p>}
        {compareState === 'unavailable' && <p className="analytics-state" role="status">{message}</p>}
      </section>
      {compareState === 'ready' && profiles && <section className="matches-panel analytics-results" aria-labelledby="analytics-results-heading" aria-live="polite">
        <div className="panel-head"><h2 id="analytics-results-heading" ref={resultsHeadingRef} tabIndex={-1}>{profiles[1] ? text.compare : individual.title}</h2><span className="panel-note">{resultPeriodLabel}{scope === 'historical' ? (locale === 'en' ? ' · Historical MAD 2.2' : locale === 'uk' ? ' · Історична MAD 2.2' : ' · Историческая MAD 2.2') : scope === 'strict' ? (locale === 'en' ? ' · Strict CS2 5×5' : locale === 'uk' ? ' · Строгі CS2 5×5' : ' · Строгие CS2 5×5') : ''}</span></div>
        <div className="analytics-compare"><div className="analytics-player-heads"><div className="analytics-player-head"><strong>{firstMember?.nickname ?? text.selectA}</strong>{profiles[0].statistics?.completeness === 'incomplete' && <span>{text.incomplete}</span>}</div>{profiles[1] && <div className="analytics-player-head"><strong>{secondMember?.nickname ?? text.selectB}</strong>{profiles[1]?.statistics?.completeness === 'incomplete' && <span>{text.incomplete}</span>}</div>}</div>
          {metricRows.length > 0 ? profiles[1] ? <AnalyticsMetricGrid rows={metricRows.map(row => ({ label: row.label, leftLabel: firstMember?.nickname ?? text.selectA, left: { ...row.a, unknownLabel: row.a.unknownLabel ?? text.noData }, rightLabel: secondMember?.nickname ?? text.selectB, right: { ...row.b, unknownLabel: row.b.unknownLabel ?? text.noData } }))} /> : <InfoGrid columns={2}>{metricRows.map(row => <InfoCell key={row.label} label={row.label} value={row.a.value} unknown={row.a.unknown} unknownLabel={row.a.unknownLabel ?? text.noData} numeric />)}</InfoGrid> : <p role="status" className="analytics-state">{historyEmpty ? text.noMatches : profiles[1] ? text.noStatistics : individual.noStatistics}</p>}
          {profiles.map((prof, idx) => {
            const sc = prof?.statistics?.sampleCoverage;
            if (!sc || sc.totalMatches === 0) return null;
            const playerLabel = idx === 0 ? (firstMember?.nickname ?? text.selectA) : (secondMember?.nickname ?? text.selectB);
            const fmt = (n: number) => new Intl.NumberFormat(locale === 'uk' ? 'uk-UA' : locale === 'ru' ? 'ru-RU' : 'en-GB').format(n);
            return <p key={idx} className="analytics-footnote">{playerLabel}: {locale === 'en' ? 'paired K/D & +/-' : locale === 'uk' ? 'парна K/D та +/-' : 'парная K/D и +/-'} {sc.kdPairedMatches}/{sc.totalMatches} ({fmt(sc.kdPairedKills)}/{fmt(sc.kdPairedDeaths)}), K {sc.killsMatches}/{sc.totalMatches}, D {sc.deathsMatches}/{sc.totalMatches}, A {sc.assistsMatches}/{sc.totalMatches}; {locale === 'en' ? 'obs.' : locale === 'uk' ? 'спост.' : 'набл.'} ADR {sc.observedAdrMatches}/{sc.totalMatches}, HS% {sc.observedHsMatches}/{sc.totalMatches}, KAST {sc.observedKastMatches}/{sc.totalMatches}, Rating {sc.observedRatingMatches}/{sc.totalMatches}.</p>;
          })}
          {metricRows.length > 0 && <p className="analytics-footnote">{text.periodNote}</p>}
          {metricRows.length > 0 && profiles[1] && <p className="analytics-footnote">{text.coverageNote}</p>}
        </div>
      </section>}
      {compareState === 'ready' && profiles && <div className="analytics-results">{profiles[0] && personalWrapped(profiles[0], firstMember?.nickname ?? text.selectA)}{profiles[1] && personalWrapped(profiles[1], secondMember?.nickname ?? text.selectB)}</div>}
    </div>
  </section>;
}
