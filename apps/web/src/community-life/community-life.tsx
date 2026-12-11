import { useState } from "react";
import { InfoCell, InfoGrid } from "../info-cell";
import {
  assemblyThreads,
  calendarEvents,
  chronicleEntries,
  createLobbyDemoState,
  eventsForMonth,
  filterChronicle,
  monthCalendarDays,
  shiftMonth,
  updateLobbyDemo,
} from "./community-life-model.mjs";
import type { AssemblyThread, CalendarEvent, CalendarPeriod, ChronicleEntry, Locale } from "./community-life-model.mjs";
import "./community-life.css";

const copy = {
  ru: { synthetic: "Синтетическая демонстрация · локальные данные", chronicle: "Хроника MAD", calendar: "Календарь и тренировки", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Год записей", allYears: "Все периоды", open: "Открыть запись", back: "К списку", detail: "Подробности записи", date: "Дата", type: "Тип", category: "Категория", previous: "Предыдущий период", next: "Следующий период", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"], unknownTime: "Время неизвестно", eventDetails: "Детали события", noEvents: "В этом периоде нет синтетических событий.", openDiscussion: "Открыть обсуждение", discussion: "Обсуждение", discussionOnly: "Только чтение демонстрационных обсуждений. Голосования и действия по Хартии здесь нет.", comments: "Синтетические реплики", want: "Хочу играть", interested: "Интерес отмечен локально", compose: "Собрать состав · демо", lineup: "Состав · синтетика", invite: "Приглашения и уведомления · демо", invitation: "Синтетическое приглашение в демонстрационный состав.", accept: "Принять · демо", accepted: "Приглашение отмечено принятым только в локальной демонстрации.", ready: "Демонстрационный состав собран локально.", notSent: "Ничего не отправляется; реальные аккаунты и внешние сервисы не используются.", interestNotification: "Синтетический интерес отмечен локально.", lineupNotification: "Синтетический состав собран локально.", inviteNotification: "Синтетическое приглашение принято локально.", event: "Событие", year: "Год", noRecords: "В этом периоде нет синтетических записей.", loading: "Загрузка…", unavailable: "Недоступно: операция Lobby не подключена.", restricted: "Доступ ограничен.", error: "Не удалось загрузить данные.", status: "Локальный сценарий" },
  uk: { synthetic: "Синтетична демонстрація · локальні дані", chronicle: "Хроніка MAD", calendar: "Календар і тренування", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Рік записів", allYears: "Усі періоди", open: "Відкрити запис", back: "До списку", detail: "Деталі запису", date: "Дата", type: "Тип", category: "Категорія", previous: "Попередній період", next: "Наступний період", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"], unknownTime: "Час невідомий", eventDetails: "Деталі події", noEvents: "У цьому періоді немає синтетичних подій.", openDiscussion: "Відкрити обговорення", discussion: "Обговорення", discussionOnly: "Лише читання демонстраційних обговорень. Голосувань і дій за Хартією тут немає.", comments: "Синтетичні репліки", want: "Хочу грати", interested: "Інтерес позначено локально", compose: "Зібрати склад · демо", lineup: "Склад · синтетика", invite: "Запрошення та сповіщення · демо", invitation: "Синтетичне запрошення до демонстраційного складу.", accept: "Прийняти · демо", accepted: "Запрошення позначено прийнятим лише в локальній демонстрації.", ready: "Демонстраційний склад зібрано локально.", notSent: "Нічого не надсилається; реальні акаунти та зовнішні сервіси не використовуються.", interestNotification: "Синтетичний інтерес позначено локально.", lineupNotification: "Синтетичний склад зібрано локально.", inviteNotification: "Синтетичне запрошення прийнято локально.", event: "Подія", year: "Рік", noRecords: "У цьому періоді немає синтетичних записів.", loading: "Завантаження…", unavailable: "Недоступно: операцію Lobby не підключено.", restricted: "Доступ обмежено.", error: "Не вдалося завантажити дані.", status: "Локальний сценарій" },
  en: { synthetic: "Synthetic demo · local data", chronicle: "MAD Chronicle", calendar: "Calendar and practice", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Entry year", allYears: "All periods", open: "Open record", back: "Back to list", detail: "Record details", date: "Date", type: "Type", category: "Category", previous: "Previous period", next: "Next period", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], unknownTime: "Time unknown", eventDetails: "Event details", noEvents: "No synthetic events in this period.", openDiscussion: "Open discussion", discussion: "Discussion", discussionOnly: "Read-only synthetic discussions. No voting or Charter action is provided here.", comments: "Synthetic replies", want: "I want to play", interested: "Interest marked locally", compose: "Build lineup · demo", lineup: "Lineup · synthetic", invite: "Invitations and notifications · demo", invitation: "Synthetic invitation to a demo lineup.", accept: "Accept · demo", accepted: "Invitation marked accepted in this local demo only.", ready: "Demo lineup assembled locally.", notSent: "Nothing is sent; no real accounts or external services are used.", interestNotification: "Synthetic interest marked locally.", lineupNotification: "Synthetic lineup assembled locally.", inviteNotification: "Synthetic invitation accepted locally.", event: "Event", year: "Year", noRecords: "No synthetic records in this period.", loading: "Loading…", unavailable: "Unavailable: Lobby operations are not connected.", restricted: "Access is restricted.", error: "Could not load data.", status: "Local scenario" },
} as const;

type ChronicleCopy = (typeof copy)[Locale];
type FeedStatus = "loading" | "ready" | "empty" | "restricted" | "error";
type FeedArea<T> = { status: FeedStatus; items?: readonly T[] };
export type CommunityLifeHomeFeed = {
  chronicle: FeedArea<{ key: string; date: string; event: Record<Locale, string>; description: Record<Locale, string> }>;
  calendar: FeedArea<{ key: string; date: string; title: Record<Locale, string>; description: Record<Locale, string>; time: { status: "confirmed"; value: string } | { status: "unknown" } }>;
  assembly: FeedArea<{ key: string; title: Record<Locale, string>; summary: Record<Locale, string>; discussion: readonly Record<Locale, string>[] }>;
  lobby: { status: "loading" | "unavailable" | "restricted" | "error" };
};
function feedMessage(status: FeedStatus, t: ChronicleCopy): string | null {
  if (status === "loading") return t.loading;
  if (status === "restricted") return t.restricted;
  if (status === "error") return t.error;
  return null;
}
function title(locale: Locale, key: "chronicle" | "calendar" | "assembly" | "lobby") { return copy[locale][key]; }
function dateLabel(day: string, locale: Locale) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : locale === "uk" ? "uk-UA" : "en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}
function monthLabel(period: CalendarPeriod, locale: Locale) {
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : locale === "uk" ? "uk-UA" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(period.year, period.month, 1)));
}
function SyntheticBadge({ t }: { t: ChronicleCopy }) { return <span className="demo-badge community-life__badge"><span className="demo-dot" />{t.synthetic}</span>; }
function Widget({ title: panelTitle, t, children }: { title: string; t: ChronicleCopy; children: React.ReactNode }) {
  return <section className="matches-panel community-life__widget" aria-label={panelTitle}>
    <div className="panel-head community-life__head"><h2>{panelTitle}</h2><SyntheticBadge t={t} /></div>
    <div className="community-life__body">{children}</div>
  </section>;
}

export function ChronicleWidget({ locale = "ru", entries: sourceEntries = chronicleEntries, loadState = "ready" }: { locale?: Locale; entries?: ChronicleEntry[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [year, setYear] = useState<"all" | number>("all");
  const [selected, setSelected] = useState<ChronicleEntry | null>(null);
  const entries = filterChronicle(sourceEntries, year);
  const years = [...new Set(sourceEntries.map(entry => Number(entry.day.slice(0, 4))).filter(Number.isFinite))].sort((a, b) => b - a);
  return <Widget title={title(locale, "chronicle")} t={t}>
    <label className="community-life__filter">{t.filter}
      <select value={year} onChange={event => { setYear(event.target.value === "all" ? "all" : Number(event.target.value)); setSelected(null); }}>
        <option value="all">{t.allYears}</option>{years.map(value => <option value={value} key={value}>{value}</option>)}
      </select>
    </label>
    {selected ? <section className="community-life__detail" aria-live="polite" aria-labelledby="chronicle-detail-heading">
      <h3 id="chronicle-detail-heading">{t.detail}</h3>
      <InfoGrid columns={2} className="community-life__facts">
        <InfoCell label={t.date} value={dateLabel(selected.day, locale)} unknownLabel={locale === "en" ? "No data" : "Нет данных"} />
        <InfoCell label={t.type} value={selected.kind === "milestone" ? t.event : t.status} unknownLabel={locale === "en" ? "No data" : "Нет данных"} />
      </InfoGrid>
      <h4>{selected.title[locale]}</h4><p>{selected.description[locale]}</p>
      <button className="button quiet" type="button" onClick={() => setSelected(null)}>{t.back}</button>
    </section> : <>
      {loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : entries.length === 0 ? <p className="community-life__empty" role="status">{t.noRecords}</p> : <ul className="community-life__list">{entries.map(entry => <li className="community-life__record" key={entry.id}>
        <div><time dateTime={entry.day}>{dateLabel(entry.day, locale)}</time><h3>{entry.title[locale]}</h3><p>{entry.description[locale]}</p></div>
        <button className="button quiet" type="button" onClick={() => setSelected(entry)} aria-label={`${t.open}: ${entry.title[locale]}`}>{t.open}</button>
      </li>)}</ul>}
    </>}
  </Widget>;
}

export function CalendarWidget({ locale = "ru", events = calendarEvents, loadState = "ready" }: { locale?: Locale; events?: CalendarEvent[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [period, setPeriod] = useState<CalendarPeriod>({ year: 2026, month: 11 });
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const monthEvents = eventsForMonth(events, period);
  const cells = monthCalendarDays(period.year, period.month);
  const firstEventDay = monthEvents[0]?.date ?? null;
  const activeDay = selectedDay && monthEvents.some(event => event.date === selectedDay) ? selectedDay : firstEventDay;
  const activeEvents = activeDay ? monthEvents.filter(event => event.date === activeDay) : [];
  const move = (delta: number) => { setPeriod(current => shiftMonth(current, delta)); setSelectedDay(null); };
  const periodPrefix = `${period.year}-${String(period.month + 1).padStart(2, "0")}-`;
  return <Widget title={title(locale, "calendar")} t={t}>
    <div className="community-life__period" aria-label={monthLabel(period, locale)}>
      <button className="button quiet" type="button" aria-label={t.previous} onClick={() => move(-1)}>‹</button>
      <h3 aria-live="polite">{monthLabel(period, locale)}</h3>
      <button className="button quiet" type="button" aria-label={t.next} onClick={() => move(1)}>›</button>
    </div>
    <div className="community-life__calendar" role="grid" aria-label={monthLabel(period, locale)}>
      <div className="community-life__week-row" role="row">{t.weekdays.map(day => <span role="columnheader" className="community-life__weekday" key={day}>{day}</span>)}</div>
      {Array.from({ length: cells.length / 7 }, (_, rowIndex) => <div role="row" className="community-life__week-row" key={`week-${rowIndex}`}>
        {cells.slice(rowIndex * 7, rowIndex * 7 + 7).map((day, columnIndex) => {
          if (day === null) return <span role="gridcell" aria-hidden="true" className="community-life__day community-life__day--blank" key={`blank-${rowIndex}-${columnIndex}`} />;
          const iso = `${periodPrefix}${String(day).padStart(2, "0")}`;
          const hasEvent = monthEvents.some(event => event.date === iso);
          return <span role="gridcell" className="community-life__grid-cell" key={iso}>
            {hasEvent ? <button className={`community-life__day community-life__day--event${activeDay === iso ? " is-selected" : ""}`} type="button" aria-pressed={activeDay === iso} aria-label={`${day} ${monthLabel(period, locale)}`} onClick={() => setSelectedDay(iso)}>{day}<span aria-hidden="true">·</span></button> : <span className="community-life__day">{day}</span>}
          </span>;
        })}
      </div>)}
    </div>
    <section className="community-life__event-details" aria-live="polite" aria-labelledby="calendar-detail-heading">
      <h3 id="calendar-detail-heading">{t.eventDetails}</h3>
      {loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noEvents}</p> : activeEvents.length === 0 ? <p className="community-life__empty">{t.noEvents}</p> : activeEvents.map((event: CalendarEvent) => <CalendarEventDetail event={event} locale={locale} t={t} key={event.id} />)}
    </section>
  </Widget>;
}

function CalendarEventDetail({ event, locale, t }: { event: CalendarEvent; locale: Locale; t: ChronicleCopy }) {
  return <article className="community-life__event">
    <h4>{event.title[locale]}</h4>
    <InfoGrid columns={event.category ? 2 : 1} className="community-life__facts"><InfoCell label={t.date} value={dateLabel(event.date, locale)} unknownLabel={locale === "en" ? "No data" : "Нет данных"} />{event.category && <InfoCell label={t.category} value={event.category[locale]} unknownLabel={locale === "en" ? "No data" : "Нет данных"} />}</InfoGrid>
    <p>{event.description[locale]}</p><p className="community-life__unknown">{event.time?.status === "confirmed" ? event.time.value : t.unknownTime}</p>
  </article>;
}

export function AssemblyWidget({ locale = "ru", threads = assemblyThreads, loadState = "ready" }: { locale?: Locale; threads?: AssemblyThread[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [thread, setThread] = useState<AssemblyThread | null>(null);
  return <Widget title={title(locale, "assembly")} t={t}>
    <p className="community-life__note">{t.discussionOnly}</p>
    {thread ? <section className="community-life__detail" aria-live="polite" aria-labelledby="assembly-discussion-heading">
      <h3 id="assembly-discussion-heading">{t.discussion}</h3><h4>{thread.title[locale]}</h4><p>{thread.summary[locale]}</p>
      <h5>{t.comments}</h5><ul className="community-life__comments">{thread.comments.map((comment, index) => <li key={`${thread.id}-${index}`}>{comment[locale]}</li>)}</ul>
      <button className="button quiet" type="button" onClick={() => setThread(null)}>{t.back}</button>
    </section> : loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : <ul className="community-life__list">{threads.map(item => <li className="community-life__record" key={item.id}>
      <div><h3>{item.title[locale]}</h3><p>{item.summary[locale]}</p></div>
      <button className="button quiet" type="button" onClick={() => setThread(item)}>{t.openDiscussion}</button>
    </li>)}</ul>}
  </Widget>;
}

export function LobbyWidget({ locale = "ru", mode = "local-demo", status = "unavailable" }: { locale?: Locale; mode?: "local-demo" | "application"; status?: "loading" | "unavailable" | "restricted" | "error" }) {
  const t = copy[locale];
  const [demo, setDemo] = useState(createLobbyDemoState);
  const [showInvitations, setShowInvitations] = useState(false);
  const run = (action: "interest" | "compose" | "accept-invite") => setDemo(current => updateLobbyDemo(current, action));
  if (mode === "application") return <Widget title={title(locale, "lobby")} t={t}><p className="community-life__empty" role={status === "error" ? "alert" : "status"}>{status === "loading" ? t.loading : status === "restricted" ? t.restricted : status === "error" ? t.error : t.unavailable}</p></Widget>;
  return <Widget title={title(locale, "lobby")} t={t}>
    <p className="community-life__note">{t.notSent}</p>
    <div className="community-life__actions">
      <button className={`button ${demo.interested ? "is-selected" : "primary"}`} type="button" aria-pressed={demo.interested} onClick={() => run("interest")}>{demo.interested ? t.interested : t.want}</button>
      <button className="button quiet" type="button" onClick={() => run("compose")}>{t.compose}</button>
      <button className="button quiet" type="button" aria-expanded={showInvitations} aria-controls="synthetic-invitations" onClick={() => setShowInvitations(open => !open)}>{t.invite}</button>
    </div>
    {demo.compositionReady && <section className="community-life__detail" aria-live="polite" aria-labelledby="lobby-lineup-heading">
      <h3 id="lobby-lineup-heading">{t.lineup}</h3><p>{t.ready}</p><ul className="community-life__comments"><li>Synthetic Member A</li><li>Synthetic Member B</li>{demo.interested && <li>{locale === "en" ? "You · local demo" : locale === "uk" ? "Ви · локальне демо" : "Вы · локальное демо"}</li>}</ul>
    </section>}
    {showInvitations && <section className="community-life__detail" id="synthetic-invitations" aria-live="polite" aria-labelledby="lobby-invite-heading">
      <h3 id="lobby-invite-heading">{t.invite}</h3><p>{t.invitation}</p>
      {demo.invitationAccepted ? <p role="status">{t.accepted}</p> : <button className="button quiet" type="button" onClick={() => run("accept-invite")}>{t.accept}</button>}
    </section>}
    {demo.notifications.length > 0 && <p className="community-life__notice" role="status">{demo.notifications.at(-1) === "interest-added" ? t.interestNotification : demo.notifications.at(-1) === "synthetic-lineup-ready" ? t.lineupNotification : t.inviteNotification}</p>}
  </Widget>;
}

export function CommunityLifePreview({ locale = "ru" }: { locale?: Locale }) {
  return <div className="community-life-preview__grid">
    <ChronicleWidget locale={locale} /><CalendarWidget locale={locale} /><AssemblyWidget locale={locale} /><LobbyWidget locale={locale} />
  </div>;
}

/**
 * Home-facing widgets that render a read projection supplied by the server composition.
 * The Home shell should fetch through its approved API adapter, then pass the projected
 * read result here; this component deliberately does not invent an HTTP route.
 */
export function CommunityLifeHomeWidgets({ locale = "ru", feed, area = "all" }: { locale?: Locale; feed: CommunityLifeHomeFeed; area?: "all" | "home" | "chronicle" | "calendar" | "assembly" | "lobby" }) {
  const chronicleEntriesFromFeed: ChronicleEntry[] = (feed.chronicle.items ?? []).map(item => ({ id: item.key, day: item.date, kind: "event", title: item.event, description: item.description }));
  const calendarEventsFromFeed: CalendarEvent[] = (feed.calendar.items ?? []).map(item => ({ id: item.key, date: item.date, title: item.title, description: item.description, time: item.time }));
  const assemblyThreadsFromFeed: AssemblyThread[] = (feed.assembly.items ?? []).map(item => ({ id: item.key, title: item.title, summary: item.summary, comments: [...item.discussion] }));
  return <div className="community-life-preview__grid">
    {(area === "all" || area === "home" || area === "chronicle") && <ChronicleWidget locale={locale} entries={chronicleEntriesFromFeed} loadState={feed.chronicle.status} />}
    {(area === "all" || area === "home" || area === "calendar") && <CalendarWidget locale={locale} events={calendarEventsFromFeed} loadState={feed.calendar.status} />}
    {(area === "all" || area === "home" || area === "assembly") && <AssemblyWidget locale={locale} threads={assemblyThreadsFromFeed} loadState={feed.assembly.status} />}
    {(area === "all" || area === "lobby") && <LobbyWidget locale={locale} mode="application" status={feed.lobby.status} />}
  </div>;
}
