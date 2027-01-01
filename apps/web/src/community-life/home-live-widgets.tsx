import React, { useEffect, useState } from 'react';
import type { Locale } from './community-life-model.mjs';
import { CommunityLifeHomeWidgets, type CommunityLifeHomeFeed } from './community-life.tsx';
import type { ChronicleEntryDto } from '../../../../packages/contracts/src/community-chronicle-http.ts';
import { isCommunityChronicleListResponse } from '../../../../modules/community/src/community-chronicle.ts';
import type { AssemblyThreadDto } from '../../../../packages/contracts/src/community-assembly-http.ts';
import { isCommunityAssemblyListResponse } from '../../../../modules/community/src/community-assembly.ts';
import type { MediaItemDto } from '../../../../packages/contracts/src/community-media-http.ts';
import { isCommunityMediaListResponse } from '../../../../modules/community/src/community-media.ts';
import type { CharterRevisionDto } from '../../../../packages/contracts/src/community-charter-http.ts';
import { isCommunityCharterResponse } from '../../../../modules/community/src/community-charter.ts';
import type { CommunityAchievementDto } from '../../../../packages/contracts/src/community-achievements-http.ts';
import { isCommunityAchievementsListResponse } from '../../../../modules/community/src/community-achievements.ts';
import type { MatchArchiveSummaryDto } from '../../../../packages/contracts/src/matches-http.js';

type LiveState<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'empty' }
  | { status: 'restricted' }
  | { status: 'not_mounted' }
  | { status: 'unavailable' };

const copy = {
  ru: {
    chronicleTitle: 'Хроника MAD',
    openChronicle: 'Вся хроника',
    chronicleEmpty: 'Подтверждённых записей хроники пока нет.',
    onThisDayTitle: 'В этот день',
    openAnniversary: 'Открыть событие в хронике',
    anniversaryMissing: 'Среди доступных опубликованных записей годовщина не найдена. История может быть неполной.',
    weeklyRecordTitle: 'Рекорд недели',
    openWeeklyRecord: 'Статистика CS2',
    weeklyRecordLoading: 'Проверяем доступные матчи за эту неделю…',
    weeklyRecordMissing: 'Подтверждённого максимума в доступных данных за эту неделю нет. Охват архива неизвестен.',
    weeklyRecordError: 'Не удалось проверить рекорд недели.',
    weeklyRecordMaximum: 'Максимум подтверждённых убийств за матч',
    weeklyRecordHolders: 'Держатели',
    weeklyRecordRange: 'Период Europe/Kyiv, включая начало и не включая конец',
    weeklyRecordCoverage: 'Значение рассчитано по доступным разрешённым матчам; полный охват неизвестен. Это не официальный рекорд MAD.',
    assemblyTitle: 'MAD Assembly',
    openAssembly: 'Все обсуждения',
    assemblyEmpty: 'Активных обсуждений пока нет.',
    replies: 'реплик',
    mediaTitle: 'MAD Media',
    openMedia: 'Все медиа',
    mediaEmpty: 'Одобренных материалов пока нет.',
    charterTitle: 'Хартия MAD',
    openCharter: 'Открыть Хартию',
    charterEmpty: 'Утверждённая редакция Хартии ещё не загружена.',
    charterActive: 'Действующая редакция',
    achievementsTitle: 'Достижения и рекорды',
    openAchievements: 'Все достижения',
    achievementsEmpty: 'Подтверждённых записей достижений пока нет.',
    loading: 'Загрузка…',
    restricted: 'Доступ ограничен.',
    unavailable: 'Источник временно недоступен.',
    communityWide: 'Сообщество MAD',
    openLink: 'Открыть источник',
  },
  uk: {
    chronicleTitle: 'Хроніка MAD',
    openChronicle: 'Уся хроніка',
    chronicleEmpty: 'Підтверджених записів хроніки поки немає.',
    onThisDayTitle: 'Цього дня',
    openAnniversary: 'Відкрити подію в хроніці',
    anniversaryMissing: 'Серед доступних опублікованих записів річницю не знайдено. Історія може бути неповною.',
    weeklyRecordTitle: 'Рекорд тижня',
    openWeeklyRecord: 'Статистика CS2',
    weeklyRecordLoading: 'Перевіряємо доступні матчі за цей тиждень…',
    weeklyRecordMissing: 'Підтвердженого максимуму в доступних даних за цей тиждень немає. Охоплення архіву невідоме.',
    weeklyRecordError: 'Не вдалося перевірити рекорд тижня.',
    weeklyRecordMaximum: 'Максимум підтверджених убивств за матч',
    weeklyRecordHolders: 'Власники рекорду',
    weeklyRecordRange: 'Період Europe/Kyiv, початок включно, кінець не включно',
    weeklyRecordCoverage: 'Значення розраховано за доступними дозволеними матчами; повне охоплення невідоме. Це не офіційний рекорд MAD.',
    assemblyTitle: 'MAD Assembly',
    openAssembly: 'Усі обговорення',
    assemblyEmpty: 'Активних обговорень поки немає.',
    replies: 'реплік',
    mediaTitle: 'MAD Media',
    openMedia: 'Усі медіа',
    mediaEmpty: 'Схвалених матеріалів поки немає.',
    charterTitle: 'Хартія MAD',
    openCharter: 'Відкрити Хартію',
    charterEmpty: 'Затверджену редакцію Хартії ще не завантажено.',
    charterActive: 'Чинна редакція',
    achievementsTitle: 'Досягнення та рекорди',
    openAchievements: 'Усі досягнення',
    achievementsEmpty: 'Підтверджених записів досягнень поки немає.',
    loading: 'Завантаження…',
    restricted: 'Доступ обмежено.',
    unavailable: 'Джерело тимчасово недоступне.',
    communityWide: 'Спільнота MAD',
    openLink: 'Відкрити джерело',
  },
  en: {
    chronicleTitle: 'MAD Chronicle',
    openChronicle: 'Full chronicle',
    chronicleEmpty: 'No confirmed chronicle entries yet.',
    onThisDayTitle: 'On this day',
    openAnniversary: 'Open event in Chronicle',
    anniversaryMissing: 'No anniversary was found among available published entries. The history may be incomplete.',
    weeklyRecordTitle: 'Record of the week',
    openWeeklyRecord: 'CS2 statistics',
    weeklyRecordLoading: 'Checking available matches for this week…',
    weeklyRecordMissing: 'No confirmed maximum is available for this week. Archive coverage is unknown.',
    weeklyRecordError: 'Could not verify the weekly record.',
    weeklyRecordMaximum: 'Maximum confirmed kills in one match',
    weeklyRecordHolders: 'Record holders',
    weeklyRecordRange: 'Europe/Kyiv period, start inclusive and end exclusive',
    weeklyRecordCoverage: 'This uses currently authorized available matches; full archive coverage is unknown. It is not an official MAD record.',
    assemblyTitle: 'MAD Assembly',
    openAssembly: 'All threads',
    assemblyEmpty: 'No active discussion threads yet.',
    replies: 'replies',
    mediaTitle: 'MAD Media',
    openMedia: 'All media',
    mediaEmpty: 'No approved media items yet.',
    charterTitle: 'MAD Charter',
    openCharter: 'Open Charter',
    charterEmpty: 'Approved Charter revision has not been uploaded yet.',
    charterActive: 'Current revision',
    achievementsTitle: 'Achievements & Records',
    openAchievements: 'All achievements',
    achievementsEmpty: 'No verified achievements recorded yet.',
    loading: 'Loading…',
    restricted: 'Access restricted.',
    unavailable: 'Source temporarily unavailable.',
    communityWide: 'MAD Community',
    openLink: 'Open source',
  },
} as const;

function useLiveResource<T>(
  url: string,
  parse: (body: unknown) => { status: 'ready'; data: T } | { status: 'empty' } | null,
): LiveState<T> {
  const [state, setState] = useState<LiveState<T>>({ status: 'loading' });

  useEffect(() => {
    if (url.startsWith('/api/community-life/') && document.querySelector('.public-preview-banner') !== null) {
      setState({ status: 'restricted' });
      return;
    }
    let controller: AbortController | null = null;
    let needsRefresh = document.visibilityState !== 'visible';
    let disposed = false;
    const load = async () => {
      if (disposed || document.visibilityState !== 'visible') return;
      needsRefresh = false;
      controller?.abort();
      const request = new AbortController();
      controller = request;
      const current = () => !disposed && controller === request && !request.signal.aborted;
      // Never keep previously granted private content on screen while rechecking Access.
      setState({ status: 'loading' });
      try {
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(8000)]),
        });
        if (!current()) return;
        if (res.status === 404) { setState({ status: 'not_mounted' }); return; }
        if (res.status === 401 || res.status === 403) { setState({ status: 'restricted' }); return; }
        if (!res.ok) { setState({ status: 'unavailable' }); return; }
        const body: unknown = await res.json().catch(() => null);
        if (!current()) return;
        const parsed = parse(body);
        if (!parsed) { setState({ status: 'unavailable' }); return; }
        setState(parsed);
      } catch {
        if (current()) setState({ status: 'unavailable' });
      } finally {
        if (controller === request) controller = null;
      }
    };
    const onBlur = () => { needsRefresh = true; };
    const onFocus = () => { if (needsRefresh && document.visibilityState === 'visible') void load(); };
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') {
        needsRefresh = true;
        controller?.abort();
        controller = null;
        setState({ status: 'loading' });
      } else onFocus();
    };
    if (!needsRefresh) void load();
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      controller?.abort();
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [url]);

  return state;
}

function CardShell({
  title,
  href,
  actionLabel,
  children,
}: {
  title: string;
  href: string;
  actionLabel: string;
  children: React.ReactNode;
}) {
  return (
    <section className="matches-panel home-panel" aria-label={title}>
      <div className="panel-head">
        <h2>{title}</h2>
        <a className="home-text-link" href={href}>{actionLabel}</a>
      </div>
      <div className="home-panel-body">{children}</div>
    </section>
  );
}

function kyivMonthDay(now: number): Readonly<{ year: number; month: number; day: number }> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type: 'year' | 'month' | 'day') => Number(parts.find(part => part.type === type)?.value);
  return Object.freeze({ year: value('year'), month: value('month'), day: value('day') });
}

function selectChronicleAnniversary(entries: readonly ChronicleEntryDto[], now: number): ChronicleEntryDto | null {
  const today = kyivMonthDay(now);
  let selected: ChronicleEntryDto | null = null;
  let selectedYear = -1;
  for (const entry of entries) {
    if (entry.status !== 'published' || entry.datePrecision !== 'day') continue;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(entry.eventDate);
    if (!match) continue;
    const year = Number(match[1]);
    if (year > today.year || Number(match[2]) !== today.month || Number(match[3]) !== today.day) continue;
    if (year > selectedYear) { selected = entry; selectedYear = year; }
  }
  return selected;
}

function kyivWeekRange(now: number): Readonly<{ from: string; to: string }> {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Kyiv', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') => Number(parts.find(item => item.type === type)?.value);
  const today = Date.UTC(part('year'), part('month') - 1, part('day'));
  const weekday = new Date(today).getUTCDay();
  const daysSinceMonday = (weekday + 6) % 7;
  const from = new Date(today - daysSinceMonday * 86_400_000);
  const to = new Date(from.getTime() + 7 * 86_400_000);
  const isoDay = (date: Date) => date.toISOString().slice(0, 10);
  return Object.freeze({ from: isoDay(from), to: isoDay(to) });
}

type ConfirmedWeeklyRecord = Extract<NonNullable<MatchArchiveSummaryDto['maximumKills']>, { status: 'confirmed' }>;
type WeeklyRecordState =
  | { status: 'loading' | 'restricted' | 'empty' | 'error' }
  | { status: 'ready'; value: ConfirmedWeeklyRecord; range: Readonly<{ from: string; to: string }> };

function validWeeklySummary(value: unknown, range: Readonly<{ from: string; to: string }>): value is MatchArchiveSummaryDto {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const summary = value as Record<string, unknown>;
  if (summary.period !== 'custom' || summary.from !== range.from || summary.to !== range.to || summary.coverage !== 'unknown') return false;
  const maximum = summary.maximumKills;
  if (!maximum || typeof maximum !== 'object' || Array.isArray(maximum)) return false;
  const record = maximum as Record<string, unknown>;
  if (record.status === 'unknown') return Object.keys(record).length === 1;
  return record.status === 'confirmed' && Number.isSafeInteger(record.kills) && Number(record.kills) >= 0
    && record.coverage === 'unknown' && Array.isArray(record.holders) && record.holders.length > 0
    && record.holders.every(holder => typeof holder === 'string' && holder.trim().length > 0 && holder.length <= 80)
    && Object.keys(record).length === 4;
}

export function HomeWeeklyRecordCard({ locale, accessDenied = false }: { locale: Locale; accessDenied?: boolean }) {
  const t = copy[locale];
  const [state, setState] = useState<WeeklyRecordState>({ status: 'loading' });
  useEffect(() => {
    if (accessDenied) { setState({ status: 'restricted' }); return; }
    const range = kyivWeekRange(Date.now());
    const controller = new AbortController();
    let active = true;
    const query = new URLSearchParams({ period: 'custom', from: range.from, to: range.to });
    void (async () => {
      try {
        const response = await fetch(`/api/matches/summary?${query}`, {
          method: 'GET', credentials: 'same-origin', cache: 'no-store',
          headers: { Accept: 'application/json' }, signal: controller.signal,
        });
        if (!active || controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) { setState({ status: 'restricted' }); return; }
        if (!response.ok) { setState({ status: 'error' }); return; }
        const body: unknown = await response.json().catch(() => null);
        if (!active || controller.signal.aborted) return;
        if (!validWeeklySummary(body, range)) { setState({ status: 'error' }); return; }
        const maximum = body.maximumKills!;
        if (maximum.status === 'unknown') { setState({ status: 'empty' }); return; }
        setState({ status: 'ready', value: maximum, range });
      } catch {
        if (active && !controller.signal.aborted) setState({ status: 'error' });
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [accessDenied]);

  const visibleState = accessDenied ? { status: 'restricted' as const } : state;
  return <CardShell title={t.weeklyRecordTitle} href="#analytics" actionLabel={t.openWeeklyRecord}>
    {visibleState.status === 'loading' && <p className="home-state" role="status">{t.weeklyRecordLoading}</p>}
    {visibleState.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
    {visibleState.status === 'error' && <p className="home-state" role="status">{t.weeklyRecordError}</p>}
    {visibleState.status === 'empty' && <p className="home-muted" role="status">{t.weeklyRecordMissing}</p>}
    {visibleState.status === 'ready' && <div className="cl-home-item">
      <span className="cl-meta-line">{visibleState.range.from} — {visibleState.range.to}</span>
      <strong>{t.weeklyRecordMaximum}: {visibleState.value.kills}</strong>
      <p className="home-muted">{t.weeklyRecordHolders}: {visibleState.value.holders.join(', ')}</p>
      <p className="home-muted">{t.weeklyRecordRange}. {t.weeklyRecordCoverage}</p>
    </div>}
  </CardShell>;
}

export function HomeChronicleCard({ locale, feed, onOpenAnniversary }: { locale: Locale; feed: CommunityLifeHomeFeed; onOpenAnniversary: (entryId: string) => void }) {
  const t = copy[locale];
  const state = useLiveResource<Readonly<{ latest: readonly ChronicleEntryDto[]; anniversary: ChronicleEntryDto | null }>>('/api/community-life/chronicle', body => {
    if (!isCommunityChronicleListResponse(body)) return null;
    const published = body.items.filter(item => item.status === 'published');
    return published.length > 0
      ? { status: 'ready', data: Object.freeze({ latest: published.slice(0, 3), anniversary: selectChronicleAnniversary(published, Date.now()) }) }
      : { status: 'empty' };
  });
  const anniversary = state.status === 'ready' ? state.data.anniversary : null;

  return (
    <>
      {state.status === 'not_mounted' ? <CommunityLifeHomeWidgets locale={locale} feed={feed} area="chronicle" />
        : <CardShell title={t.chronicleTitle} href="#history" actionLabel={t.openChronicle}>
          {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
          {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
          {state.status === 'unavailable' && <p className="home-state" role="status">{t.unavailable}</p>}
          {state.status === 'empty' && <p className="home-muted">{t.chronicleEmpty}</p>}
          {state.status === 'ready' && (
            <ul className="cl-home-list">
              {state.data.latest.map(entry => (
                <li key={entry.id} className="cl-home-item">
                  <span className="cl-meta-line">{entry.eventDate}</span>
                  <strong>{entry.title[locale]}</strong>
                  <p className="home-muted">{entry.summary[locale]}</p>
                </li>
              ))}
            </ul>
          )}
        </CardShell>}
      <CardShell title={t.onThisDayTitle} href="#history" actionLabel={t.openChronicle}>
        {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
        {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
        {(state.status === 'unavailable' || state.status === 'not_mounted') && <p className="home-state" role="status">{t.unavailable}</p>}
        {(state.status === 'empty' || (state.status === 'ready' && !anniversary)) && <p className="home-muted" role="status">{t.anniversaryMissing}</p>}
        {anniversary && <ul className="cl-home-list"><li className="cl-home-item">
          <span className="cl-meta-line">{anniversary.eventDate}</span>
          <strong>{anniversary.title[locale]}</strong>
          <p className="home-muted">{anniversary.summary[locale]}</p>
          <a className="home-text-link" href="#history" onClick={() => onOpenAnniversary(anniversary.id)}>{t.openAnniversary}</a>
        </li></ul>}
      </CardShell>
    </>
  );
}

export function HomeAssemblyCard({ locale, feed }: { locale: Locale; feed: CommunityLifeHomeFeed }) {
  const t = copy[locale];
  const state = useLiveResource<readonly AssemblyThreadDto[]>('/api/community-life/assembly', body => {
    if (!isCommunityAssemblyListResponse(body)) return null;
    const open = body.threads.filter(item => item.status === 'open');
    return open.length > 0 ? { status: 'ready', data: open.slice(0, 3) } : { status: 'empty' };
  });

  if (state.status === 'not_mounted') {
    return <CommunityLifeHomeWidgets locale={locale} feed={feed} area="assembly" />;
  }

  return (
    <CardShell title={t.assemblyTitle} href="#assembly" actionLabel={t.openAssembly}>
      {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
      {state.status === 'unavailable' && <p className="home-state" role="status">{t.unavailable}</p>}
      {state.status === 'empty' && <p className="home-muted">{t.assemblyEmpty}</p>}
      {state.status === 'ready' && (
        <ul className="cl-home-list">
          {state.data.map(thread => (
            <li key={thread.threadId} className="cl-home-item">
              <span className="cl-meta-line">{thread.updatedAt.slice(0, 10)} · {thread.replies.length} {t.replies}</span>
              <strong>{thread.title}</strong>
              <p className="home-muted">{thread.summary}</p>
            </li>
          ))}
        </ul>
      )}
    </CardShell>
  );
}

export function HomeMediaCard({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const categoryLabels = {
    photo: { ru: 'Фото', uk: 'Фото', en: 'Photo' },
    video: { ru: 'Видео', uk: 'Відео', en: 'Video' },
    meme: { ru: 'Мем', uk: 'Мем', en: 'Meme' },
    highlight: { ru: 'Подборка', uk: 'Добірка', en: 'Highlight' },
  } as const;
  const sourceLabels = {
    discord: { ru: 'Discord', uk: 'Discord', en: 'Discord' },
    telegram: { ru: 'Telegram', uk: 'Telegram', en: 'Telegram' },
    'member-submission': { ru: 'Публикация участника', uk: 'Публікація учасника', en: 'Member submission' },
  } as const;
  const state = useLiveResource<readonly MediaItemDto[]>('/api/community-life/media', body => {
    if (!isCommunityMediaListResponse(body)) return null;
    const approved = body.items.filter(item => item.moderationStatus === 'approved');
    return approved.length > 0 ? { status: 'ready', data: approved.slice(0, 3) } : { status: 'empty' };
  });

  return (
    <CardShell title={t.mediaTitle} href="#history/media" actionLabel={t.openMedia}>
      {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
      {(state.status === 'unavailable' || state.status === 'not_mounted') && <p className="home-muted">{t.unavailable}</p>}
      {state.status === 'empty' && <p className="home-muted">{t.mediaEmpty}</p>}
      {state.status === 'ready' && (
        <ul className="cl-home-list">
          {state.data.map(item => (
            <li key={item.mediaId} className="cl-home-item">
              <span className="cl-meta-line">{categoryLabels[item.category]?.[locale] ?? item.category} · {sourceLabels[item.sourceKind]?.[locale] ?? item.sourceKind}</span>
              <strong>{item.title}</strong>
              {item.sourceUrl && (
                <a className="home-text-link" href={item.sourceUrl} target="_blank" rel="noopener noreferrer">
                  {t.openLink}
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </CardShell>
  );
}

export function HomeCharterCard({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const state = useLiveResource<CharterRevisionDto>('/api/community-life/charter', body => {
    if (!isCommunityCharterResponse(body)) return null;
    if (body.status === 'empty' || body.revisions.length === 0) return { status: 'empty' };
    const current = body.revisions.find(rev => rev.revisionId === body.currentRevisionId) ?? body.revisions[0]!;
    return { status: 'ready', data: current };
  });

  return (
    <CardShell title={t.charterTitle} href="#assembly/charter" actionLabel={t.openCharter}>
      {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
      {(state.status === 'unavailable' || state.status === 'not_mounted') && <p className="home-muted">{t.unavailable}</p>}
      {state.status === 'empty' && <p className="home-muted">{t.charterEmpty}</p>}
      {state.status === 'ready' && (
        <div className="cl-home-item">
          <span className="cl-meta-line">{t.charterActive} · {state.data.versionLabel} · {state.data.effectiveAt ?? '—'}</span>
          <strong>{state.data.title[locale]}</strong>
          <p className="home-muted">{state.data.summary[locale]}</p>
        </div>
      )}
    </CardShell>
  );
}

export function HomeAchievementsCard({ locale }: { locale: Locale }) {
  const t = copy[locale];
  const state = useLiveResource<readonly CommunityAchievementDto[]>('/api/community-life/achievements', body => {
    if (!isCommunityAchievementsListResponse(body)) return null;
    const verified = body.items.filter(item => item.status === 'verified');
    return verified.length > 0 ? { status: 'ready', data: verified.slice(0, 3) } : { status: 'empty' };
  });

  return (
    <CardShell title={t.achievementsTitle} href="#achievements" actionLabel={t.openAchievements}>
      {state.status === 'loading' && <p className="home-state" role="status">{t.loading}</p>}
      {state.status === 'restricted' && <p className="home-state" role="status">{t.restricted}</p>}
      {(state.status === 'unavailable' || state.status === 'not_mounted') && <p className="home-muted">{t.unavailable}</p>}
      {state.status === 'empty' && <p className="home-muted">{t.achievementsEmpty}</p>}
      {state.status === 'ready' && (
        <ul className="cl-home-list">
          {state.data.map(item => (
            <li key={item.id} className="cl-home-item">
              <span className="cl-meta-line">
                {item.holderNickname ?? t.communityWide}{item.metricValue ? ` · ${item.metricValue}` : ''}
              </span>
              <strong>{item.title[locale]}</strong>
              <p className="home-muted">{item.description[locale]}</p>
            </li>
          ))}
        </ul>
      )}
    </CardShell>
  );
}
