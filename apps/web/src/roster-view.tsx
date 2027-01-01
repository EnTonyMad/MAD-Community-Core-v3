import { isRosterList, isRosterProfile, rosterPeriodQuery, rosterUnavailable, rosterUnavailableText, selectRosterMembersForView } from './roster-projection';
import React, { useLayoutEffect, useRef, useState } from 'react';
import type { RosterMemberDto, RosterProfileResponseDto } from '../../../packages/contracts/src/roster-http.js';
import { InfoCell, InfoGrid } from './info-cell';
import { MatchProfileDisplay, ActiveMemberRoster, RosterAvatar } from './roster-profile';
import { completedWrappedRange } from './navigation';
import { formatMatchDate } from './match-date';
import { isOpaqueCardRef } from './match-projection';
import { MemberRemovalAdmin } from './member-removal-admin';
import { MemberAdmissionAdmin } from './member-admission-admin';
import { SteamJourneyEntry, type SteamJourneyState } from './steam-journey-entry';
import './roster-view.css';

type Locale = 'ru' | 'uk' | 'en';
type Period = 'all' | 'current-month' | 'current-year' | 'previous-month' | 'previous-year' | 'custom';
const PROFILE_READ_TIMEOUT_MS = 8_000;
type SelectedMember = { member: RosterMemberDto; index: number };
type ProfileRestore = { profileRef: string; period: Period; from: string; to: string; scope: 'all' | 'historical' | 'strict' };
type Copy = {
  title: string; eyebrow: string; mock: string; list: string; loading: string; empty: string; emptyBody: string;
  error: string; retry: string; restricted: string; unknown: string; role: string; open: string; back: string;
  period: string; all: string; month: string; year: string; previousMonth: string; previousYear: string; custom: string; from: string; to: string; profileUnavailable: string; profileError: string; profileRetry: string;
  noData: string; incomplete: string; matches: string; wins: string; draws: string; losses: string; kills: string;
  deaths: string; assists: string; plusMinus: string; kd: string; adr: string; hs: string; winRate: string;
  kast: string; rating: string; accuracy: string; history: string; membershipHistory: string; present: string;
  win: string; draw: string; loss: string; unknownOutcome: string;
};
const copy: Record<Locale, Copy> = {
  ru: { title: 'Ростер', eyebrow: 'MAD / УЧАСТНИКИ', mock: 'Синтетическая демонстрация', list: 'Активные участники', loading: 'Загружаем ростер…', empty: 'Ростер пуст', emptyBody: 'Подтверждённые активные участники пока не отображаются.', error: 'Не удалось подтвердить ростер', retry: 'Обновить ростер', restricted: 'Доступ к ростеру запрещён (403).', unknown: 'Нет данных', role: 'Ростер участников', open: 'Открыть профиль', back: 'Вернуться к ростеру', period: 'Период статистики', all: 'Всё время', month: 'Текущий месяц · Europe/Kyiv', year: 'Текущий год · Europe/Kyiv', previousMonth: 'Предыдущий месяц · Europe/Kyiv', previousYear: 'Предыдущий год · Europe/Kyiv', custom: 'Выбрать даты', from: 'С даты', to: 'По дату (не включая)', profileUnavailable: 'Профиль недоступен', profileError: 'Не удалось загрузить профиль', profileRetry: 'Повторить чтение профиля', noData: 'Нет данных', incomplete: 'неполные', matches: 'Матчи', wins: 'Победы', draws: 'Ничьи', losses: 'Поражения', kills: 'Убийства', deaths: 'Смерти', assists: 'Помощь', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', history: 'История матчей', membershipHistory: 'Периоды членства', present: 'по настоящее время', win: 'Победа', draw: 'Ничья', loss: 'Поражение', unknownOutcome: 'Исход неизвестен' },
  uk: { title: 'Ростер', eyebrow: 'MAD / УЧАСНИКИ', mock: 'Синтетична демонстрація', list: 'Активні учасники', loading: 'Завантажуємо ростер…', empty: 'Ростер порожній', emptyBody: 'Підтверджені активні учасники поки не відображаються.', error: 'Не вдалося підтвердити ростер', retry: 'Оновити ростер', restricted: 'Доступ до ростеру заборонено (403).', unknown: 'Немає даних', role: 'Ростер учасників', open: 'Відкрити профіль', back: 'Повернутися до ростеру', period: 'Період статистики', all: 'Увесь час', month: 'Поточний місяць · Europe/Kyiv', year: 'Поточний рік · Europe/Kyiv', previousMonth: 'Попередній місяць · Europe/Kyiv', previousYear: 'Попередній рік · Europe/Kyiv', custom: 'Обрати дати', from: 'Від дати', to: 'До дати (не включно)', profileUnavailable: 'Профіль недоступний', profileError: 'Не вдалося завантажити профіль', profileRetry: 'Повторити читання профілю', noData: 'Немає даних', incomplete: 'неповні', matches: 'Матчі', wins: 'Перемоги', draws: 'Нічиї', losses: 'Поразки', kills: 'Убивства', deaths: 'Смерті', assists: 'Асисти', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', history: 'Історія матчів', membershipHistory: 'Періоди членства', present: 'до сьогодні', win: 'Перемога', draw: 'Нічия', loss: 'Поразка', unknownOutcome: 'Результат невідомий' },
  en: { title: 'Roster', eyebrow: 'MAD / MEMBERS', mock: 'Synthetic demo', list: 'Active members', loading: 'Loading roster…', empty: 'Roster is empty', emptyBody: 'No confirmed active members are available.', error: 'Could not verify roster', retry: 'Refresh roster', restricted: 'Roster access denied (403).', unknown: 'No data', role: 'Member roster', open: 'Open profile', back: 'Return to roster', period: 'Statistics period', all: 'All time', month: 'Current month · Europe/Kyiv', year: 'Current year · Europe/Kyiv', previousMonth: 'Previous month · Europe/Kyiv', previousYear: 'Previous year · Europe/Kyiv', custom: 'Choose dates', from: 'From date', to: 'To date (exclusive)', profileUnavailable: 'Profile unavailable', profileError: 'Could not load profile', profileRetry: 'Retry profile read', noData: 'No data', incomplete: 'incomplete', matches: 'Matches', wins: 'Wins', draws: 'Draws', losses: 'Losses', kills: 'Kills', deaths: 'Deaths', assists: 'Assists', plusMinus: '+/-', kd: 'K/D', adr: 'ADR', hs: 'HS%', winRate: 'WIN%', kast: 'KAST', rating: 'Rating', accuracy: 'S.ACC', history: 'Match history', membershipHistory: 'Membership periods', present: 'current', win: 'Win', draw: 'Draw', loss: 'Loss', unknownOutcome: 'Outcome unknown' },
};
const juniorCopy: Record<Locale, {
  eyebrow: string; title: string; list: string; empty: string; emptyBody: string; back: string;
  summaryHeading: string; activeCount: string; accessLevel: string; accessValue: string; telegramPolicy: string; telegramValue: string;
  dp08Notice: string; activityHeading: string; activityBody: string; openCalendar: string; openMatches: string;
  chooseActivityMember: string; activityLoading: string; activityRetry: string; activityUnknown: string; activityEmpty: string;
  activityFailure: string; activityScope: string; activityMember: string;
}> = {
  ru: {
    eyebrow: 'MAD / MAD JUNIOR',
    title: 'MAD Junior',
    list: 'Состав MAD Junior',
    empty: 'Участников MAD Junior пока нет',
    emptyBody: 'В подтверждённом активном ростере MAD Core сейчас нет участников с ролью MAD Junior.',
    back: 'Вернуться к MAD Junior',
    summaryHeading: 'Сводка и границы доступа MAD Junior',
    activeCount: 'Активные MAD Junior',
    accessLevel: 'Уровень доступа на сайте',
    accessValue: 'Member',
    telegramPolicy: 'Закрытая группа Telegram',
    telegramValue: 'Ограничено (DP-08)',
    dp08Notice: 'MAD Junior использует общее ядро членства и профилей MAD Core: доступ уровня Member без общеклановых руководящих полномочий. Доступ к закрытой группе Telegram не предоставляется до отдельного решения владельца (DP-08).',
    activityHeading: 'Активность и статистика',
    activityBody: 'Выберите участника MAD Junior, чтобы увидеть его недавнюю индивидуальную активность из разрешённой истории. Это не командный результат; полнота архива неизвестна. Общие события и архив открываются отдельно.',
    openCalendar: 'Календарь и тренировки',
    openMatches: 'Архив матчей CS2',
    chooseActivityMember: 'Показать недавнюю активность участника', activityMember: 'Участник MAD Junior', activityLoading: 'Загружаем разрешённую историю матчей…', activityRetry: 'Повторить чтение', activityUnknown: 'История недоступна или неизвестна.', activityEmpty: 'В доступной истории нет подтверждённых матчей.', activityFailure: 'Не удалось загрузить активность.', activityScope: 'Показана индивидуальная история выбранного участника из разрешённых данных. Полнота архива неизвестна.',
  },
  uk: {
    eyebrow: 'MAD / MAD JUNIOR',
    title: 'MAD Junior',
    list: 'Склад MAD Junior',
    empty: 'Учасників MAD Junior поки немає',
    emptyBody: 'У підтвердженому активному ростері MAD Core зараз немає учасників із роллю MAD Junior.',
    back: 'Повернутися до MAD Junior',
    summaryHeading: 'Зведення та межі доступу MAD Junior',
    activeCount: 'Активні MAD Junior',
    accessLevel: 'Рівень доступу на сайті',
    accessValue: 'Member',
    telegramPolicy: 'Закрита група Telegram',
    telegramValue: 'Обмежено (DP-08)',
    dp08Notice: 'MAD Junior використовує спільне ядро членства та профілів MAD Core: доступ рівня Member без загальнокланових керівних повноважень. Доступ до закритої групи Telegram не надається до окремого рішення власника (DP-08).',
    activityHeading: 'Активність і статистика',
    activityBody: 'Оберіть учасника MAD Junior, щоб побачити його нещодавню індивідуальну активність із дозволеної історії. Це не командний результат; повнота архіву невідома. Спільні події та архів відкриваються окремо.',
    openCalendar: 'Календар і тренування',
    openMatches: 'Архів матчів CS2',
    chooseActivityMember: 'Показати нещодавню активність учасника', activityMember: 'Учасник MAD Junior', activityLoading: 'Завантажуємо дозволену історію матчів…', activityRetry: 'Повторити читання', activityUnknown: 'Історія недоступна або невідома.', activityEmpty: 'У доступній історії немає підтверджених матчів.', activityFailure: 'Не вдалося завантажити активність.', activityScope: 'Показано індивідуальну історію обраного учасника з дозволених даних. Повнота архіву невідома.',
  },
  en: {
    eyebrow: 'MAD / MAD JUNIOR',
    title: 'MAD Junior',
    list: 'MAD Junior roster',
    empty: 'No MAD Junior members yet',
    emptyBody: 'The confirmed active MAD Core roster currently has no members with the MAD Junior role.',
    back: 'Return to MAD Junior',
    summaryHeading: 'MAD Junior summary and access boundaries',
    activeCount: 'Active MAD Junior',
    accessLevel: 'Site access level',
    accessValue: 'Member',
    telegramPolicy: 'Private Telegram group',
    telegramValue: 'Restricted (DP-08)',
    dp08Notice: 'MAD Junior runs on the shared MAD Core membership and profile core: Member-level site access without clan-wide leadership permissions. Private Telegram group access remains closed pending an owner decision (DP-08).',
    activityHeading: 'Activity and statistics',
    activityBody: 'Choose a MAD Junior member to see their recent individual activity from the authorized history. This is not a team result; archive completeness is unknown. Shared events and the archive open separately.',
    openCalendar: 'Calendar and practice',
    openMatches: 'CS2 match archive',
    chooseActivityMember: 'Show a member’s recent activity', activityMember: 'MAD Junior member', activityLoading: 'Loading authorized match history…', activityRetry: 'Retry read', activityUnknown: 'History is unavailable or unknown.', activityEmpty: 'No confirmed matches are present in the accessible history.', activityFailure: 'Could not load activity.', activityScope: 'This is the selected member’s individual history from authorized data. Archive completeness is unknown.',
  },
};
const searchCopy: Record<Locale, { label: string; clear: string; noMatches: string }> = {
  ru: { label: 'Поиск по текущему нику', clear: 'Очистить', noMatches: 'Участников с таким ником не найдено.' },
  uk: { label: 'Пошук за поточним ніком', clear: 'Очистити', noMatches: 'Учасників із таким ніком не знайдено.' },
  en: { label: 'Search current nickname', clear: 'Clear', noMatches: 'No members match this nickname.' },
};

export function RosterView({ locale, mode = 'all', onOpenMatch, initialProfileRef, onInitialProfileComplete }: { locale: Locale; mode?: 'all' | 'junior'; onOpenMatch?: (cardRef: string) => void; initialProfileRef?: string; onInitialProfileComplete?: () => void }) {
  const isJunior = mode === 'junior';
  const text = copy[locale];
  const jText = juniorCopy[locale];
  const [state, setState] = useState<'loading' | 'ready' | 'empty' | 'unauthenticated' | 'error' | 'restricted' | 'unavailable' | 'worker-unavailable'>('loading');
  const [members, setMembers] = useState<readonly RosterMemberDto[]>([]);
  const [selected, setSelected] = useState<SelectedMember | null>(null);
  const [profile, setProfile] = useState<RosterProfileResponseDto | null>(null);
  const [profileState, setProfileState] = useState<'idle' | 'loading' | 'ready' | 'error' | 'restricted'>('idle');
  const [period, setPeriod] = useState<Period>('all');
  const [scope, setScope] = useState<'all' | 'historical' | 'strict'>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [search, setSearch] = useState('');
  const [activityMember, setActivityMember] = useState<RosterMemberDto | null>(null);
  const [activityProfile, setActivityProfile] = useState<RosterProfileResponseDto | null>(null);
  const [activityState, setActivityState] = useState<'idle' | 'loading' | 'ready' | 'empty' | 'unknown' | 'error'>('idle');
  const initialProfileRefRequest = useRef(initialProfileRef);
  const listSequence = useRef(0);
  const listAbort = useRef<AbortController | null>(null);
  const profileSequence = useRef(0);
  const profileAbort = useRef<AbortController | null>(null);
  const activitySequence = useRef(0);
  const activityAbort = useRef<AbortController | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const rosterHeadingRef = useRef<HTMLHeadingElement>(null);
  const selectedRef = selected?.member.profileRef;
  useLayoutEffect(() => { if (selectedRef) headingRef.current?.focus(); }, [selectedRef]);
  const pendingRosterFocus = useRef<{ profileRef: string | undefined } | null>(null);

  const clearProtectedState = (nextState: 'unauthenticated' | 'restricted' | 'worker-unavailable' | 'error') => {
    if (initialProfileRefRequest.current) {
      initialProfileRefRequest.current = undefined;
      onInitialProfileComplete?.();
    }
    listSequence.current += 1;
    listAbort.current?.abort();
    listAbort.current = null;
    profileSequence.current += 1;
    profileAbort.current?.abort();
    profileAbort.current = null;
    activitySequence.current += 1;
    activityAbort.current?.abort();
    activityAbort.current = null;
    setMembers([]);
    setSelected(null);
    setProfile(null);
    setProfileState('idle');
    setSearch('');
    setActivityMember(null);
    setActivityProfile(null);
    setActivityState('idle');
    setState(nextState);
  };

  const loadRoster = async (restoreProfile?: ProfileRestore): Promise<number | null> => {
    if (rosterUnavailable()) { setState('unavailable'); return null; }
    const sequence = ++listSequence.current;
    listAbort.current?.abort();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    activitySequence.current += 1; activityAbort.current?.abort(); activityAbort.current = null;
    setActivityMember(null); setActivityProfile(null); setActivityState('idle');
    const controller = new AbortController(); listAbort.current = controller;
    setMembers([]); setSelected(null); setProfile(null); setProfileState('idle'); setState('loading');
    try {
      const response = await fetch('/api/roster', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal });
      if (sequence !== listSequence.current || controller.signal.aborted) return null;
      if (response.status === 401) { clearProtectedState('unauthenticated'); return null; }
      if (response.status === 403) { clearProtectedState('restricted'); return null; }
      if (response.status === 503) {
        const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
        if (sequence !== listSequence.current || controller.signal.aborted) return null;
        if (body?.error === 'service_unavailable') { clearProtectedState('worker-unavailable'); return null; }
      }
      const body: unknown = await response.json();
      if (sequence !== listSequence.current || controller.signal.aborted) return null;
      if (!response.ok || !isRosterList(body)) throw new Error('invalid-roster-response');
      const scoped = selectRosterMembersForView(body.items, mode);
      setMembers(scoped); setState(scoped.length ? 'ready' : 'empty');
      const requestedProfileRef = initialProfileRefRequest.current;
      const profileRefToRestore = requestedProfileRef ?? restoreProfile?.profileRef;
      if (profileRefToRestore) {
        pendingRosterFocus.current = { profileRef: profileRefToRestore };
      }
      if (requestedProfileRef) {
        initialProfileRefRequest.current = undefined;
        onInitialProfileComplete?.();
      }
      if (profileRefToRestore) {
        const matches = scoped.filter(member => member.profileRef === profileRefToRestore);
        const matchedMember = matches[0];
        if (matches.length === 1 && matchedMember) {
          void loadProfile(matchedMember, scoped.indexOf(matchedMember), restoreProfile?.period ?? 'all', restoreProfile?.from ?? '', restoreProfile?.to ?? '', restoreProfile?.scope ?? 'all', true);
        }
      }
      return scoped.length;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      if (sequence !== listSequence.current || controller.signal.aborted) return null;
      clearProtectedState('error');
      return null;
    }
  };

  const loadJuniorActivity = async (member: RosterMemberDto | null) => {
    const sequence = ++activitySequence.current;
    activityAbort.current?.abort(); activityAbort.current = null;
    setActivityMember(member); setActivityProfile(null);
    if (!member?.profileRef) { setActivityState('idle'); return; }
    const controller = new AbortController(); activityAbort.current = controller;
    setActivityState('loading');
    let timedOut = false;
    const requestTimer = window.setTimeout(() => {
      if (sequence !== activitySequence.current || controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, PROFILE_READ_TIMEOUT_MS);
    try {
      const response = await fetch(`/api/roster/profiles/${encodeURIComponent(member.profileRef)}?period=all&scope=all`, {
        credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal,
      });
      if (sequence !== activitySequence.current) return;
      if (controller.signal.aborted) {
        if (timedOut) setActivityState('error');
        return;
      }
      if (response.status === 401) { clearProtectedState('unauthenticated'); return; }
      if (response.status === 403) { clearProtectedState('restricted'); return; }
      if (response.status === 404) { setActivityMember(null); setActivityProfile(null); setActivityState('unknown'); return; }
      if (response.status === 503) {
        const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
        if (sequence !== activitySequence.current) return;
        if (controller.signal.aborted) {
          if (timedOut) setActivityState('error');
          return;
        }
        if (body?.error === 'service_unavailable') { clearProtectedState('worker-unavailable'); return; }
      }
      const body: unknown = await response.json();
      if (sequence !== activitySequence.current) return;
      if (controller.signal.aborted) {
        if (timedOut) setActivityState('error');
        return;
      }
      if (!response.ok || !isRosterProfile(body)) throw new Error('invalid-junior-activity-response');
      setActivityProfile(body);
      setActivityState(body.history === undefined ? 'unknown' : body.history.length ? 'ready' : 'empty');
    } catch (error) {
      if (sequence !== activitySequence.current) return;
      if (error instanceof DOMException && error.name === 'AbortError' && !timedOut) return;
      setActivityProfile(null); setActivityState('error');
    } finally {
      window.clearTimeout(requestTimer);
    }
  };

  const loadProfile = async (member: RosterMemberDto, index: number, nextPeriod: Period, nextFrom = from, nextTo = to, nextScope: 'all' | 'historical' | 'strict' = scope, directFromHome = false) => {
    if (!member.profileRef) return;
    const sequence = ++profileSequence.current;
    profileAbort.current?.abort();
    const controller = new AbortController(); profileAbort.current = controller;
    setSelected({ member, index }); setProfile(null); setPeriod(nextPeriod); setScope(nextScope); setFrom(nextFrom); setTo(nextTo);
    const query = rosterPeriodQuery(nextPeriod === 'previous-month' || nextPeriod === 'previous-year' ? 'custom' : nextPeriod, nextFrom, nextTo);
    if (!query) { setProfileState('idle'); return; }
    query.set('scope', nextScope);
    setProfileState('loading');
    let timedOut = false;
    const requestTimer = window.setTimeout(() => {
      if (sequence !== profileSequence.current || controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
    }, PROFILE_READ_TIMEOUT_MS);
    try {
      const response = await fetch(`/api/roster/profiles/${encodeURIComponent(member.profileRef)}?${query}`, { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' }, signal: controller.signal });
      if (sequence !== profileSequence.current) return;
      if (controller.signal.aborted) {
        if (timedOut) setProfileState('error');
        return;
      }
      if (response.status === 401) { clearProtectedState('unauthenticated'); return; }
      if (response.status === 403 || response.status === 404) {
        if (directFromHome) {
          setSelected(null); setProfile(null); setProfileState('idle');
          void loadRoster();
          return;
        }
        if (response.status === 403) { clearProtectedState('restricted'); return; }
        setProfileState('restricted'); return;
      }
      if (response.status === 503) {
        const body = await response.clone().json().catch(() => null) as Record<string, unknown> | null;
        if (sequence !== profileSequence.current) return;
        if (controller.signal.aborted) {
          if (timedOut) setProfileState('error');
          return;
        }
        if (body?.error === 'service_unavailable') { clearProtectedState('worker-unavailable'); return; }
      }
      const body: unknown = await response.json();
      if (sequence !== profileSequence.current) return;
      if (controller.signal.aborted) {
        if (timedOut) setProfileState('error');
        return;
      }
      if (!response.ok || !isRosterProfile(body)) throw new Error('invalid-profile-response');
      setProfile(body); setProfileState('ready');
    } catch (error) {
      if (sequence !== profileSequence.current) return;
      if (error instanceof DOMException && error.name === 'AbortError' && !timedOut) return;
      setProfile(null); setProfileState('error');
    } finally {
      window.clearTimeout(requestTimer);
    }
  };

  const backToRoster = () => {
    pendingRosterFocus.current = { profileRef: selected?.member.profileRef };
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    void loadRoster();
  };

  React.useEffect(() => {
    let active = document.visibilityState === 'visible';
    let queued = false;
    let timer: number | undefined;
    const revalidate = () => {
      if (document.visibilityState !== 'visible') { active = false; return; }
      if (active) return;
      active = true;
      if (queued) return;
      queued = true;
      timer = window.setTimeout(() => {
        queued = false;
        if (!active) return;
        const restore = selected?.member.profileRef
          ? { profileRef: selected.member.profileRef, period, from, to, scope }
          : undefined;
        void loadRoster(restore);
      }, 0);
    };
    const onBlur = () => { active = false; };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', revalidate);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', revalidate);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [mode, selected, period, from, to, scope]);
  React.useEffect(() => () => { listSequence.current += 1; listAbort.current?.abort(); profileSequence.current += 1; profileAbort.current?.abort(); activitySequence.current += 1; activityAbort.current?.abort(); }, []);
  React.useEffect(() => { void loadRoster(); }, [mode]);

  const sectionTitle = isJunior ? jText.title : text.title;
  const profileName = profileState === 'restricted' ? text.profileUnavailable : (profile?.nickname ?? sectionTitle);
  const journeyState: SteamJourneyState = state === 'ready' || state === 'empty' ? 'authorized' : state === 'unauthenticated' ? 'unauthenticated' : state === 'restricted' ? 'denied'
    : state === 'worker-unavailable' ? 'worker-unavailable' : state === 'error' || state === 'unavailable' ? 'error' : 'checking';
  const foldedSearch = search.trim().toLocaleLowerCase(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB');
  const filteredMembers = members.filter(member => !foldedSearch || (member.nickname ?? '').toLocaleLowerCase(locale === 'ru' ? 'ru-RU' : locale === 'uk' ? 'uk-UA' : 'en-GB').includes(foldedSearch));
  useLayoutEffect(() => {
    const pending = pendingRosterFocus.current;
    if (!pending || selected || state === 'loading') return;
    pendingRosterFocus.current = null;
    const matches = pending.profileRef
      ? filteredMembers.filter(member => member.profileRef === pending.profileRef)
      : [];
    const matchedMember = matches.length === 1 ? matches[0] : undefined;
    if (matchedMember) {
      const index = filteredMembers.indexOf(matchedMember);
      const trigger = document.querySelector<HTMLButtonElement>(`[data-roster-profile-trigger="${index}"]`);
      if (trigger) { trigger.focus(); return; }
    }
    rosterHeadingRef.current?.focus();
  }, [filteredMembers, selected, state]);
  const rangeHint = {
    ru: 'Выберите две даты. Конечная дата должна быть позже начальной.',
    uk: 'Оберіть дві дати. Кінцева дата має бути пізнішою за початкову.',
    en: 'Choose two dates. The end date must be later than the start date.',
  }[locale];
  const juniorCountConfirmed = state === 'ready' || state === 'empty';
  const searchInputId = isJunior ? 'roster-junior-nickname-search' : 'roster-nickname-search';
  return <section className="roster-connected" aria-labelledby="roster-heading">
    <div className="page-heading"><div><p className="eyebrow">{isJunior ? jText.eyebrow : text.eyebrow}</p><h1 id="roster-heading">{sectionTitle}</h1></div>{!isJunior && (document.getElementById("root")?.dataset.synthetic === "true" || document.getElementById("root")?.dataset.mock === "true") && <div className="heading-meta"><span className="demo-badge"><span className="demo-dot" />{text.mock}</span></div>}</div>
    {!rosterUnavailable() && (state === 'ready' || state === 'empty' || state === 'unauthenticated') && <SteamJourneyEntry locale={locale} state={journeyState} onLogoutUncertain={loadRoster} />}
    {isJunior && !selected && <section className="matches-panel roster-junior-summary" aria-labelledby="roster-junior-summary-heading">
      <div className="panel-head"><h2 id="roster-junior-summary-heading">{jText.summaryHeading}</h2><span className="panel-note">MAD Core</span></div>
      <div className="home-panel-body">
        <InfoGrid columns={3}>
          <InfoCell label={jText.activeCount} value={juniorCountConfirmed ? String(members.length) : '—'} unknown={!juniorCountConfirmed} unknownLabel={text.noData} numeric />
          <InfoCell label={jText.accessLevel} value={jText.accessValue} unknownLabel={text.noData} />
          <InfoCell label={jText.telegramPolicy} value={jText.telegramValue} unknownLabel={text.noData} />
        </InfoGrid>
        <p className="roster-junior-notice">{jText.dp08Notice}</p>
      </div>
    </section>}
    {!isJunior && !selected && document.querySelector('.public-preview-banner') === null && !['restricted', 'unauthenticated', 'error', 'unavailable', 'worker-unavailable'].includes(state) && <MemberAdmissionAdmin locale={locale} rosterCount={members.length} rosterReady={state === 'ready' || state === 'empty'} onRefreshRoster={loadRoster} />}
    {!isJunior && !selected && document.querySelector('.public-preview-banner') === null && state !== 'unauthenticated' && !['restricted', 'error', 'unavailable', 'worker-unavailable'].includes(state) && <MemberRemovalAdmin locale={locale} onRefreshRoster={loadRoster} />}
    {!selected && <section className="matches-panel" aria-labelledby="roster-list-heading">
      <div className="panel-head"><div><h2 id="roster-list-heading" tabIndex={-1} ref={rosterHeadingRef}>{isJunior ? jText.list : text.list}</h2><span className="panel-note">{isJunior ? 'MAD Junior · MAD Core' : 'MAD Community'}</span></div>{(state === 'ready' || state === 'empty') && <span className="panel-counter">{String(members.length).padStart(2, '0')}</span>}</div>
      {!selected && state === 'ready' && <div className="community-life__filter" role="search">
        <label htmlFor={searchInputId}>{searchCopy[locale].label}</label>
        <input id={searchInputId} type="search" autoComplete="off" value={search} onChange={event => setSearch(event.target.value)} />
        {search && <button type="button" className="button quiet" onClick={() => setSearch('')}>{searchCopy[locale].clear}</button>}
      </div>}
      {state === 'loading' && <p role="status">{text.loading}</p>}
      {state === 'error' && <div className="state-card" role="alert"><p>{text.error}</p><button className="button primary" onClick={() => void loadRoster()}>{text.retry}</button></div>}
      {state === 'restricted' && <div className="state-card" role="status"><p>{text.restricted}</p><button className="button primary" onClick={() => void loadRoster()}>{text.retry}</button></div>}
      {state === 'worker-unavailable' && <div className="state-card" role="status"><p>{locale === 'ru' ? 'Worker недоступен (503 service_unavailable).' : locale === 'uk' ? 'Worker недоступний (503 service_unavailable).' : 'Worker unavailable (503 service_unavailable).'}</p><button className="button primary" onClick={() => void loadRoster()}>{text.retry}</button></div>}
      {state === 'unavailable' && <p className="analytics-state" role="status">{rosterUnavailableText[locale]}</p>}
      {state === 'empty' && <div className="state-card"><h3>{isJunior ? jText.empty : text.empty}</h3><p>{isJunior ? jText.emptyBody : text.emptyBody}</p></div>}
      {state === 'ready' && filteredMembers.length === 0 && foldedSearch && <p className="community-life__empty" role="status">{searchCopy[locale].noMatches}</p>}
      {state === 'ready' && filteredMembers.length > 0 && <ActiveMemberRoster members={filteredMembers} compact={!isJunior} labels={{ roster: isJunior ? jText.list : text.role, unknown: text.unknown, role: text.role, open: text.open }} onSelect={(member, index) => void loadProfile(member, index, period, from, to)} />}
    </section>}
    {isJunior && !selected && <section className="matches-panel" aria-labelledby="roster-junior-activity-heading">
      <div className="panel-head"><h2 id="roster-junior-activity-heading">{jText.activityHeading}</h2><span className="panel-note">MAD Core</span></div>
      <div className="home-panel-body">
        <p className="home-muted">{jText.activityBody}</p>
        {state === 'ready' && <div className="profile-period-controls">
          <label htmlFor="junior-activity-member">{jText.activityMember}</label>
          <select id="junior-activity-member" value={activityMember?.profileRef ?? ''} onChange={event => {
            const member = members.find(item => item.profileRef === event.target.value) ?? null;
            void loadJuniorActivity(member);
          }}>
            <option value="">{jText.chooseActivityMember}</option>
            {members.filter(member => member.profileRef).map(member => <option key={member.profileRef} value={member.profileRef!}>{member.nickname ?? text.unknown}</option>)}
          </select>
        </div>}
        {state === 'ready' && activityState === 'loading' && <p role="status">{jText.activityLoading}</p>}
        {state === 'ready' && activityState === 'error' && <div className="state-inline" role="alert"><span>{jText.activityFailure}</span><button className="button quiet" type="button" onClick={() => void loadJuniorActivity(activityMember)}>{jText.activityRetry}</button></div>}
        {state === 'ready' && activityState === 'unknown' && <p role="status">{jText.activityUnknown}</p>}
        {state === 'ready' && activityState === 'empty' && <p role="status">{jText.activityEmpty}</p>}
        {state === 'ready' && activityState === 'ready' && activityMember && activityProfile?.history && <div aria-label={jText.activityHeading}>
          <p className="panel-note">{activityMember.nickname ?? text.unknown}</p>
          <ul>{activityProfile.history.slice(0, 5).map((row, index) => <li key={index}>
            {row.date ? formatMatchDate(row.date, locale, true) : text.noData} · {row.result === 'win' ? text.win : row.result === 'draw' ? text.draw : row.result === 'loss' ? text.loss : text.unknownOutcome} · {row.map?.status === 'confirmed' ? row.map.name : text.noData}
            {onOpenMatch && isOpaqueCardRef(row.cardRef) && <> <button type="button" className="button quiet" onClick={() => onOpenMatch(row.cardRef!)}>{locale === 'en' ? 'Open match' : locale === 'uk' ? 'Відкрити матч' : 'Открыть матч'}</button></>}
          </li>)}</ul>
          <p className="panel-note">{jText.activityScope}</p>
        </div>}
        <div className="community-life__actions">
          <a className="button quiet" href="#calendar">{jText.openCalendar}</a>
          <a className="button quiet" href="#matches">{jText.openMatches}</a>
        </div>
      </div>
    </section>}
    {selected && <section className="matches-panel roster-member-profile" aria-labelledby="roster-profile-heading" aria-busy={profileState === 'loading'}>
      <div className="panel-head"><div className="roster-profile-identity">{profileState === 'ready' && <RosterAvatar key={selected.member.profileRef ?? 'none'} profileRef={selected.member.profileRef} large />}<div><h2 id="roster-profile-heading" tabIndex={-1} ref={headingRef}>{profileName}</h2>{profile?.role && <span className="panel-note">{profile.role}</span>}</div></div><button className="button quiet" type="button" onClick={backToRoster}>{isJunior ? jText.back : text.back}</button></div>
      <div className="profile-period-controls"><label htmlFor="roster-period">{text.period}</label><select id="roster-period" value={period} onChange={event => {
        const nextPeriod = event.target.value as Period;
        const completed = nextPeriod === 'previous-month' || nextPeriod === 'previous-year' ? completedWrappedRange(nextPeriod) : null;
        void loadProfile(selected.member, selected.index, nextPeriod, completed?.from ?? from, completed?.to ?? to, scope);
      }}><option value="all">{text.all}</option><option value="current-month">{text.month}</option><option value="current-year">{text.year}</option><option value="previous-month">{text.previousMonth}</option><option value="previous-year">{text.previousYear}</option><option value="custom">{text.custom}</option></select><label htmlFor="roster-scope">{locale === 'en' ? 'Scope' : locale === 'uk' ? 'Охоплення' : 'Охват'}</label><select id="roster-scope" value={scope} onChange={event => {
        const nextScope = event.target.value as 'all' | 'historical' | 'strict';
        void loadProfile(selected.member, selected.index, period, from, to, nextScope);
      }}><option value="all">{locale === 'en' ? 'All history' : locale === 'uk' ? 'Вся історія' : 'Вся история'}</option><option value="historical">{locale === 'en' ? 'Historical MAD 2.2' : locale === 'uk' ? 'Історична MAD 2.2' : 'Историческая MAD 2.2'}</option><option value="strict">{locale === 'en' ? 'Strict CS2 5×5' : locale === 'uk' ? 'Строгі CS2 5×5' : 'Строгие CS2 5×5'}</option></select>{period === 'custom' && <><label htmlFor="roster-from">{text.from}</label><input id="roster-from" type="date" value={from} onChange={event => void loadProfile(selected.member, selected.index, 'custom', event.target.value, to, scope)} /><label htmlFor="roster-to">{text.to}</label><input id="roster-to" type="date" value={to} onChange={event => void loadProfile(selected.member, selected.index, 'custom', from, event.target.value, scope)} /></>}</div>
      {profileState === 'idle' && period === 'custom' && <p className="panel-note" role="status">{rangeHint}</p>}
      {profileState === 'loading' && <p role="status">{text.loading}</p>}
      {profileState === 'error' && <div className="state-inline" role="alert"><span>{text.profileError}</span><button className="button quiet" onClick={() => void loadProfile(selected.member, selected.index, period, from, to)}>{text.profileRetry}</button></div>}
      {profileState === 'restricted' && <div className="state-inline" role="status"><span>{text.profileUnavailable}</span></div>}
      {profileState === 'ready' && profile && <MatchProfileDisplay key={`${selected.member.profileRef}:${period}:${scope}:${from}:${to}`} profile={profile} locale={locale} period={period} periodRange={{ from, to }} scope={scope} boundedHistory={!isJunior} {...(onOpenMatch ? { onOpenMatch } : {})} labels={{ noData: text.noData, incomplete: text.incomplete, matches: text.matches, wins: text.wins, draws: text.draws, losses: text.losses, kills: text.kills, deaths: text.deaths, assists: text.assists, plusMinus: text.plusMinus, kd: text.kd, adr: text.adr, hs: text.hs, winRate: text.winRate, kast: text.kast, rating: text.rating, accuracy: text.accuracy, history: text.history, membershipHistory: text.membershipHistory, present: text.present, win: text.win, draw: text.draw, loss: text.loss, unknownOutcome: text.unknownOutcome, openMatch: locale === 'en' ? 'Open match' : locale === 'uk' ? 'Відкрити матч' : 'Открыть матч' }} />}
    </section>}
  </section>;
}
