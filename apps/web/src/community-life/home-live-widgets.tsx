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
    anniversaryMissing: 'Среди доступных опубликованных записей годовщина не найдена. История может быть неполной.',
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
    anniversaryMissing: 'Серед доступних опублікованих записів річницю не знайдено. Історія може бути неповною.',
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
    anniversaryMissing: 'No anniversary was found among available published entries. The history may be incomplete.',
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
    const controller = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 404) { setState({ status: 'not_mounted' }); return; }
        if (res.status === 401 || res.status === 403) { setState({ status: 'restricted' }); return; }
        if (!res.ok) { setState({ status: 'unavailable' }); return; }
        const body: unknown = await res.json().catch(() => null);
        if (controller.signal.aborted) return;
        const parsed = parse(body);
        if (!parsed) { setState({ status: 'unavailable' }); return; }
        setState(parsed);
      } catch {
        if (!controller.signal.aborted) setState({ status: 'unavailable' });
      }
    })();
    return () => controller.abort();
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

export function HomeChronicleCard({ locale, feed }: { locale: Locale; feed: CommunityLifeHomeFeed }) {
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
              <span className="cl-meta-line">{item.category.toUpperCase()} · {item.sourceKind}</span>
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
          <span className="cl-meta-line">{t.charterActive} · {state.data.versionLabel} · {state.data.effectiveAt}</span>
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
