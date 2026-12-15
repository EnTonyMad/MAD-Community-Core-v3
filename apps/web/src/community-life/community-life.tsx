import { useEffect, useRef, useState } from "react";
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
import { createCalendarEvent } from "./community-life-calendar-client";
import { localCalendarDateTimeWithOffset, localCalendarTimeZoneLabel } from "./community-life-calendar-time.mjs";
import "./community-life.css";

const copy = {
  ru: { upcoming: "Ближайшие события", noUpcoming: "Ближайших событий нет.", calendarLink: "Календарь", month: "Месяц", agenda: "Повестка", previousShort: "Назад", nextShort: "Далее", noDayEvents: "На этот день событий нет.", synthetic: "Синтетическая демонстрация · локальные данные", chronicle: "Хроника MAD", calendar: "Календарь и тренировки", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Год записей", allYears: "Все периоды", open: "Открыть запись", back: "К списку", detail: "Подробности записи", date: "Дата", type: "Тип", category: "Категория", previous: "Предыдущий период", next: "Следующий период", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"], unknownTime: "Время неизвестно", eventDetails: "Детали события", noEvents: "В этом периоде нет синтетических событий.", openDiscussion: "Открыть обсуждение", discussion: "Обсуждение", discussionOnly: "Только чтение демонстрационных обсуждений. Голосования и действия по Хартии здесь нет.", comments: "Синтетические реплики", want: "Хочу играть", interested: "Интерес отмечен локально", compose: "Собрать состав · демо", lineup: "Состав · синтетика", invite: "Приглашения и уведомления · демо", invitation: "Синтетическое приглашение в демонстрационный состав.", accept: "Принять · демо", accepted: "Приглашение отмечено принятым только в локальной демонстрации.", ready: "Демонстрационный состав собран локально.", notSent: "Ничего не отправляется; реальные аккаунты и внешние сервисы не используются.", interestNotification: "Синтетический интерес отмечен локально.", lineupNotification: "Синтетический состав собран локально.", inviteNotification: "Синтетическое приглашение принято локально.", event: "Событие", year: "Год", noRecords: "В этом периоде нет синтетических записей.", loading: "Загрузка…", unavailable: "Сервис подбора состава пока не подключён.", restricted: "Доступ ограничен.", error: "Не удалось загрузить данные.", status: "Локальный сценарий" },
  uk: { upcoming: "Найближчі події", noUpcoming: "Найближчих подій немає.", calendarLink: "Календар", month: "Місяць", agenda: "Перелік", previousShort: "Назад", nextShort: "Далі", noDayEvents: "На цей день подій немає.", synthetic: "Синтетична демонстрація · локальні дані", chronicle: "Хроніка MAD", calendar: "Календар і тренування", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Рік записів", allYears: "Усі періоди", open: "Відкрити запис", back: "До списку", detail: "Деталі запису", date: "Дата", type: "Тип", category: "Категорія", previous: "Попередній період", next: "Наступний період", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"], unknownTime: "Час невідомий", eventDetails: "Деталі події", noEvents: "У цьому періоді немає синтетичних подій.", openDiscussion: "Відкрити обговорення", discussion: "Обговорення", discussionOnly: "Лише читання демонстраційних обговорень. Голосувань і дій за Хартією тут немає.", comments: "Синтетичні репліки", want: "Хочу грати", interested: "Інтерес позначено локально", compose: "Зібрати склад · демо", lineup: "Склад · синтетика", invite: "Запрошення та сповіщення · демо", invitation: "Синтетичне запрошення до демонстраційного складу.", accept: "Прийняти · демо", accepted: "Запрошення позначено прийнятим лише в локальній демонстрації.", ready: "Демонстраційний склад зібрано локально.", notSent: "Нічого не надсилається; реальні акаунти та зовнішні сервіси не використовуються.", interestNotification: "Синтетичний інтерес позначено локально.", lineupNotification: "Синтетичний склад зібрано локально.", inviteNotification: "Синтетичне запрошення прийнято локально.", event: "Подія", year: "Рік", noRecords: "У цьому періоді немає синтетичних записів.", loading: "Завантаження…", unavailable: "Сервіс добору складу ще не підключено.", restricted: "Доступ обмежено.", error: "Не вдалося завантажити дані.", status: "Локальний сценарій" },
  en: { upcoming: "Upcoming events", noUpcoming: "No upcoming events.", calendarLink: "Calendar", month: "Month", agenda: "Agenda", previousShort: "Back", nextShort: "Next", noDayEvents: "No events on this day.", synthetic: "Synthetic demo · local data", chronicle: "MAD Chronicle", calendar: "Calendar and practice", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Entry year", allYears: "All periods", open: "Open record", back: "Back to list", detail: "Record details", date: "Date", type: "Type", category: "Category", previous: "Previous period", next: "Next period", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], unknownTime: "Time unknown", eventDetails: "Event details", noEvents: "No synthetic events in this period.", openDiscussion: "Open discussion", discussion: "Discussion", discussionOnly: "Read-only synthetic discussions. No voting or Charter action is provided here.", comments: "Synthetic replies", want: "I want to play", interested: "Interest marked locally", compose: "Build lineup · demo", lineup: "Lineup · synthetic", invite: "Invitations and notifications · demo", invitation: "Synthetic invitation to a demo lineup.", accept: "Accept · demo", accepted: "Invitation marked accepted in this local demo only.", ready: "Demo lineup assembled locally.", notSent: "Nothing is sent; no real accounts or external services are used.", interestNotification: "Synthetic interest marked locally.", lineupNotification: "Synthetic lineup assembled locally.", inviteNotification: "Synthetic invitation accepted locally.", event: "Event", year: "Year", noRecords: "No synthetic records in this period.", loading: "Loading…", unavailable: "The lineup service is not connected yet.", restricted: "Access is restricted.", error: "Could not load data.", status: "Local scenario" },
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
function Widget({ title: panelTitle, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="matches-panel community-life__widget" aria-label={panelTitle}>
    <div className="panel-head community-life__head"><h2>{panelTitle}</h2>{action}</div>
    <div className="community-life__body">{children}</div>
  </section>;
}

// Keep only a selection key. Never retain an open record outside the current projection.
function useFeedSelection<T extends { id: string }>(items: T[], status: FeedStatus) {
  const [key, select] = useState<string | null>(null);
  const item = status === "ready" ? items.find(entry => entry.id === key) : undefined;
  useEffect(() => {
    if (status !== "loading" && !item) select(null);
  }, [status, item]);
  return [item, select] as const;
}

export function ChronicleWidget({ locale = "ru", entries: sourceEntries = chronicleEntries, loadState = "ready" }: { locale?: Locale; entries?: ChronicleEntry[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [year, setYear] = useState<"all" | number>("all");
  const entries = filterChronicle(sourceEntries, year);
  const [selected, setSelected] = useFeedSelection(entries, loadState);
  const years = [...new Set(sourceEntries.map(entry => Number(entry.day.slice(0, 4))).filter(Number.isFinite))].sort((a, b) => b - a);
  return <Widget title={title(locale, "chronicle")}>
    <label className="community-life__filter">{t.filter}
      <select value={year} onChange={event => { setYear(event.target.value === "all" ? "all" : Number(event.target.value)); setSelected(null); }}>
        <option value="all">{t.allYears}</option>{years.map(value => <option value={value} key={value}>{value}</option>)}
      </select>
    </label>
    {selected ? <section className="community-life__detail" aria-live="polite" aria-labelledby="chronicle-detail-heading">
      <h3 id="chronicle-detail-heading">{t.detail}</h3>
      <InfoGrid columns={2} className="community-life__facts">
        <InfoCell label={t.date} value={dateLabel(selected.day, locale)} unknownLabel={locale === "en" ? "No data" : locale === "uk" ? "Немає даних" : "Нет данных"} />
        <InfoCell label={t.type} value={selected.kind === "milestone" ? t.event : t.status} unknownLabel={locale === "en" ? "No data" : locale === "uk" ? "Немає даних" : "Нет данных"} />
      </InfoGrid>
      <h4>{selected.title[locale]}</h4><p>{selected.description[locale]}</p>
      <button className="button quiet" type="button" onClick={() => setSelected(null)}>{t.back}</button>
    </section> : <>
      {loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : entries.length === 0 ? <p className="community-life__empty" role="status">{t.noRecords}</p> : <ul className="community-life__list">{entries.map(entry => <li className="community-life__record" key={entry.id}>
        <div><time dateTime={entry.day}>{dateLabel(entry.day, locale)}</time><h3>{entry.title[locale]}</h3><p>{entry.description[locale]}</p></div>
        <button className="button quiet" type="button" onClick={() => setSelected(entry.id)} aria-label={`${t.open}: ${entry.title[locale]}`}>{t.open}</button>
      </li>)}</ul>}
    </>}
  </Widget>;
}

type CalendarProps = { locale: Locale; events: CalendarEvent[]; loadState: FeedStatus; onCreate?: (input: { title: string; description: string; time: string }) => Promise<void> };
const localDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });

function UpcomingEvents({ locale, events, loadState }: CalendarProps) {
  const t = copy[locale];
  const today = localDay.format(new Date());
  const upcoming = events.filter(event => event.date >= today).slice(0, 3);
  return <Widget title={t.upcoming} action={<a className="home-text-link" href="#calendar">{t.calendarLink}</a>}>
    {loadState !== "ready" || !upcoming.length
      ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noUpcoming}</p>
      : <ul className="calendar-compact">
        {upcoming.map(event => <li key={event.id}>
          <a className="calendar-compact__link" href={`?date=${encodeURIComponent(event.date)}#calendar`}>
            <time dateTime={event.date}>{dateLabel(event.date, locale)}</time>
            <h3>{event.title[locale]}</h3>
            <span>{event.time?.status === "confirmed" ? event.time.value : t.unknownTime}</span>
          </a>
        </li>)}
      </ul>}
  </Widget>;
}

export function CalendarWidget({ locale = "ru", events: sourceEvents = calendarEvents, loadState = "ready", onCreate }: Partial<CalendarProps>) {
  // Hide write UI in the explicitly labelled public read-only Preview. This is not an authorization grant;
  // the calendar command endpoint remains the authority for every submitted operation.
  const showCreateForm = !!onCreate && !document.querySelector(".public-preview-banner");
  const t = copy[locale];
  const [createdEvents, setCreatedEvents] = useState<CalendarEvent[]>([]);
  const [submitState, setSubmitState] = useState<"idle" | "sending" | "saved" | "denied" | "conflict" | "invalid" | "error">("idle");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [time, setTime] = useState("");
  const events = [...sourceEvents, ...createdEvents];
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!showCreateForm || !onCreate || submitState === "sending") return;
    const timeWithOffset = localCalendarDateTimeWithOffset(time);
    if (!timeWithOffset) { setSubmitState("invalid"); return; }
    setSubmitState("sending");
    try { await onCreate({ title: title.trim(), description: description.trim(), time: timeWithOffset }); setSubmitState("saved"); setTitle(""); setDescription(""); setTime(""); }
    catch (error) { setSubmitState(error instanceof Error && error.message === "conflict" ? "conflict" : error instanceof Error && error.message === "denied" ? "denied" : "error"); }
  }
  const [requested, setRequested] = useState<CalendarPeriod | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const appliedDate = useRef<string | null>(null);
  const [agenda, setAgenda] = useState(false);
  const firstDay = events[0]?.date ?? localDay.format(new Date());
  const period = requested ?? { year: Number(firstDay.slice(0, 4)), month: Number(firstDay.slice(5, 7)) - 1 };
  const monthEvents = eventsForMonth(events, period);
  const dates = [...new Set(monthEvents.map(event => event.date))];
  const cells = monthCalendarDays(period.year, period.month);
  const move = (delta: number) => { setRequested(shiftMonth(period, delta)); setSelectedDay(null); };
  const prefix = `${period.year}-${String(period.month + 1).padStart(2, "0")}-`;
  const activeDay = selectedDay?.startsWith(prefix) && (!agenda || dates.includes(selectedDay)) ? selectedDay : dates[0];
  const activeEvents = monthEvents.filter(event => event.date === activeDay);
  const month = monthLabel(period, locale);
  useEffect(() => {
    if (loadState !== "ready" && loadState !== "empty") return;
    const requestedDate = new URLSearchParams(window.location.search).get("date");
    if (!requestedDate || requestedDate === appliedDate.current) return;
    const parsed = new Date(`${requestedDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== requestedDate) return;
    if (!sourceEvents.some(event => event.date === requestedDate)) return;
    appliedDate.current = requestedDate;
    setRequested({ year: Number(requestedDate.slice(0, 4)), month: Number(requestedDate.slice(5, 7)) - 1 });
    setSelectedDay(requestedDate);
  }, [loadState, sourceEvents]);
  const moveFocus = (event: React.KeyboardEvent<HTMLButtonElement>, day: number) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
    if (!step) return;
    event.preventDefault();
    const target = event.currentTarget.closest("table")?.querySelector<HTMLButtonElement>(`[data-day="${day + step}"]`);
    if (target) {
      target.focus();
      setSelectedDay(`${prefix}${String(day + step).padStart(2, "0")}`);
    }
  };

  if (loadState !== "ready" && loadState !== "empty") {
    return <Widget title={t.calendar}><p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t)}</p></Widget>;
  }
  return <div className="calendar-view">
    <div className="calendar-mode" role="group" aria-label={t.calendar}>
      <button type="button" className="button" aria-pressed={!agenda} onClick={() => setAgenda(false)}>{t.month}</button>
      <button type="button" className="button" aria-pressed={agenda} onClick={() => setAgenda(true)}>{t.agenda}</button>
    </div>
    <div className="calendar-layout">
      <section className="matches-panel community-life__widget" aria-label={t.calendar}>
        <div className="panel-head community-life__period">
          <button className="button quiet compact" type="button" aria-label={t.previous} onClick={() => move(-1)}>{t.previousShort}</button>
          <h2 aria-live="polite">{month}</h2>
          <button className="button quiet compact" type="button" aria-label={t.next} onClick={() => move(1)}>{t.nextShort}</button>
        </div>
        <div className="community-life__body">
          {agenda && !dates.length ? <p className="community-life__empty" role="status">{t.noEvents}</p> :
            agenda ? <ul className="calendar-agenda" aria-label={month}>
            {dates.map(date => <li key={date}>
              <button type="button" className="button quiet calendar-agenda__day" aria-pressed={activeDay === date} onClick={() => setSelectedDay(date)}>
                <time dateTime={date}>{dateLabel(date, locale)}</time>
                <span>{monthEvents.filter(event => event.date === date).map(event => event.title[locale]).join(" · ")}</span>
              </button>
            </li>)}
          </ul> : <table className="community-life__calendar" aria-label={month}>
            <thead><tr>{t.weekdays.map(day => <th key={day} scope="col">{day}</th>)}</tr></thead>
            <tbody>{Array.from({ length: cells.length / 7 }, (_, row) => <tr key={row}>
              {cells.slice(row * 7, row * 7 + 7).map((day, column) => {
                if (!day) return <td key={column} />;
                const iso = `${prefix}${String(day).padStart(2, "0")}`;
                const hasEvents = dates.includes(iso);
                return <td key={column}>
                  <button type="button" className={`button community-life__day${hasEvents ? " community-life__day--event" : ""}`}
                    data-day={day} aria-pressed={activeDay === iso} tabIndex={activeDay ? (activeDay === iso ? 0 : -1) : day === 1 ? 0 : -1}
                    aria-label={hasEvents ? `${dateLabel(iso, locale)}, ${t.event}` : dateLabel(iso, locale)}
                    onKeyDown={event => moveFocus(event, day)} onClick={() => setSelectedDay(iso)}>{day}</button>
                </td>;
              })}
            </tr>)}</tbody>
          </table>}
        </div>
      </section>
      <section className="matches-panel community-life__event-details" aria-live="polite" aria-labelledby="calendar-detail-heading">
        <div className="panel-head"><h2 id="calendar-detail-heading">{t.eventDetails}</h2></div>
        <div className="community-life__body">
          {activeEvents.length === 0 ? <p className="community-life__empty">{activeDay ? t.noDayEvents : agenda ? <><span aria-hidden="true">—</span><span className="sr-only">{t.noEvents}</span></> : t.noEvents}</p> :
            activeEvents.map(event => <article className="community-life__event" key={event.id}>
              <time dateTime={event.date}>{dateLabel(event.date, locale)}</time>
              <h3>{event.title[locale]}</h3>
              {event.category && <p>{event.category[locale]}</p>}
              <p>{event.description[locale]}</p>
              <p className="community-life__unknown">{event.time?.status === "confirmed" ? event.time.value : t.unknownTime}</p>
            </article>)}
        </div>
      </section>
      {showCreateForm && <section className="matches-panel community-life__event-details" aria-labelledby="calendar-create-heading">
        <div className="panel-head"><h2 id="calendar-create-heading">{locale === "en" ? "Add event" : locale === "uk" ? "Додати подію" : "Добавить событие"}</h2></div>
        <form className="community-life__body community-life__create-form" onSubmit={submit}>
          <label>{locale === "en" ? "Title" : locale === "uk" ? "Назва" : "Название"}<input required maxLength={160} value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label>{locale === "en" ? "Description" : locale === "uk" ? "Опис" : "Описание"}<textarea required maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} /></label>
          <label>{locale === "en" ? "Date and time" : locale === "uk" ? "Дата і час" : "Дата и время"}<input required type="datetime-local" aria-describedby="calendar-time-zone-hint" value={time} onChange={event => { setTime(event.target.value); setSubmitState("idle"); }} /></label>
          <p id="calendar-time-zone-hint" className="community-life__note" aria-live="polite">{locale === "en" ? `Browser time zone: ${localCalendarTimeZoneLabel(time)}. The selected calendar day and local time are retained.` : locale === "uk" ? `Часовий пояс браузера: ${localCalendarTimeZoneLabel(time)}. Обраний календарний день і місцевий час буде збережено.` : `Часовой пояс браузера: ${localCalendarTimeZoneLabel(time)}. Выбранный календарный день и местное время сохраняются.`}</p>
          <button className="button primary" type="submit" disabled={submitState === "sending"}>{submitState === "sending" ? (locale === "en" ? "Saving…" : locale === "uk" ? "Збереження…" : "Сохранение…") : (locale === "en" ? "Save event" : locale === "uk" ? "Зберегти подію" : "Сохранить событие")}</button>
          {submitState !== "idle" && <p role={submitState === "denied" || submitState === "conflict" || submitState === "invalid" || submitState === "error" ? "alert" : "status"}>{submitState === "saved" ? (locale === "en" ? "Saved" : locale === "uk" ? "Збережено" : "Сохранено") : submitState === "denied" ? (locale === "en" ? "Access denied. Nothing was saved." : locale === "uk" ? "Доступ заборонено. Зміни не збережено." : "Доступ запрещён. Запись не сохранена.") : submitState === "conflict" ? (locale === "en" ? "Calendar revision changed. Reload before retrying." : locale === "uk" ? "Версія календаря змінилася. Оновіть дані." : "Ревизия календаря изменилась. Обновите данные.") : submitState === "invalid" ? (locale === "en" ? "This local time is nonexistent or ambiguous in the browser time zone. Choose an unambiguous time; nothing was sent." : locale === "uk" ? "Цього місцевого часу немає або він неоднозначний у часовому поясі браузера. Оберіть однозначний час; запит не надсилався." : "Такого местного времени нет или оно неоднозначно в часовом поясе браузера. Выберите однозначное время; запрос не отправлялся.") : submitState === "error" ? (locale === "en" ? "Save failed. Nothing was added." : locale === "uk" ? "Не вдалося зберегти. Подію не додано." : "Не удалось сохранить. Событие не добавлено.") : ""}</p>}
        </form>
      </section>}
    </div>
  </div>;
}

export function AssemblyWidget({ locale = "ru", threads = assemblyThreads, loadState = "ready" }: { locale?: Locale; threads?: AssemblyThread[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [thread, setThread] = useFeedSelection(threads, loadState);
  return <Widget title={title(locale, "assembly")}>
    <p className="community-life__note">{t.discussionOnly}</p>
    {thread ? <section className="community-life__detail" aria-live="polite" aria-labelledby="assembly-discussion-heading">
      <h3 id="assembly-discussion-heading">{t.discussion}</h3><h4>{thread.title[locale]}</h4><p>{thread.summary[locale]}</p>
      <h5>{t.comments}</h5><ul className="community-life__comments">{thread.comments.map((comment, index) => <li key={`${thread.id}-${index}`}>{comment[locale]}</li>)}</ul>
      <button className="button quiet" type="button" onClick={() => setThread(null)}>{t.back}</button>
    </section> : loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : <ul className="community-life__list">{threads.map(item => <li className="community-life__record" key={item.id}>
      <div><h3>{item.title[locale]}</h3><p>{item.summary[locale]}</p></div>
      <button className="button quiet" type="button" onClick={() => setThread(item.id)}>{t.openDiscussion}</button>
    </li>)}</ul>}
  </Widget>;
}

export function LobbyWidget({ locale = "ru", mode = "local-demo", status = "unavailable" }: { locale?: Locale; mode?: "local-demo" | "application"; status?: "loading" | "unavailable" | "restricted" | "error" }) {
  const t = copy[locale];
  const [demo, setDemo] = useState(createLobbyDemoState);
  const [showInvitations, setShowInvitations] = useState(false);
  const run = (action: "interest" | "compose" | "accept-invite") => setDemo(current => updateLobbyDemo(current, action));
  if (mode === "application") return <Widget title={title(locale, "lobby")}><p className="community-life__empty" role={status === "error" ? "alert" : "status"}>{status === "loading" ? t.loading : status === "restricted" ? t.restricted : status === "error" ? t.error : t.unavailable}</p></Widget>;
  return <Widget title={title(locale, "lobby")}>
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
  const [events, setEvents] = useState<CalendarEvent[]>(calendarEvents);
  async function createEvent(input: { title: string; description: string; time: string }) {
    const result = await createCalendarEvent({ ...input, audience: "synthetic-event-audience" });
    if (result.status === "denied" || result.status === "unauthenticated") throw new Error("denied");
    if (result.status === "conflict") throw new Error("conflict");
    if (result.status !== "created" && result.status !== "replayed") throw new Error("unavailable");
    const date = result.event.time.slice(0, 10);
    setEvents(current => current.some(item => item.id === result.event.id) ? current : [...current, { id: result.event.id, date, title: { ru: result.event.title, uk: result.event.title, en: result.event.title }, description: { ru: result.event.description, uk: result.event.description, en: result.event.description }, time: { status: "confirmed", value: result.event.time } }]);
  }
  return <div className="community-life-preview__grid">
    <ChronicleWidget locale={locale} /><CalendarWidget locale={locale} events={events} onCreate={createEvent} /><AssemblyWidget locale={locale} /><LobbyWidget locale={locale} />
  </div>;
}

/**
 * Home-facing widgets that render a read projection supplied by the server composition.
 * The Home shell should fetch through its approved API adapter, then pass the projected
 * read result here; this component deliberately does not invent an HTTP route.
 */
type FeedWidgetProps = {
  locale: Locale;
  feed: CommunityLifeHomeFeed;
  area: "chronicle" | "calendar" | "upcoming" | "assembly" | "lobby";
  onCreate?: CalendarProps["onCreate"];
};

export function CommunityLifeHomeWidgets({ locale, feed, area, onCreate }: FeedWidgetProps) {
  switch (area) {
    case "chronicle": {
      const entries = (feed.chronicle.items ?? []).map(item => ({
        id: item.key, day: item.date, kind: "event", title: item.event, description: item.description,
      }));
      return <ChronicleWidget locale={locale} entries={entries} loadState={feed.chronicle.status} />;
    }
    case "assembly": {
      const threads = (feed.assembly.items ?? []).map(item => ({
        id: item.key, title: item.title, summary: item.summary, comments: [...item.discussion],
      }));
      return <AssemblyWidget locale={locale} threads={threads} loadState={feed.assembly.status} />;
    }
    case "lobby":
      return <LobbyWidget locale={locale} mode="application" status={feed.lobby.status} />;
    case "upcoming":
    case "calendar": {
      const events = (feed.calendar.items ?? []).map(item => ({
        id: item.key, date: item.date, title: item.title, description: item.description, time: item.time,
      })).sort((a, b) => a.date.localeCompare(b.date));
      if (area === "upcoming") return <UpcomingEvents locale={locale} events={events} loadState={feed.calendar.status} />;
      return <CalendarWidget locale={locale} events={events} loadState={feed.calendar.status} {...(onCreate ? { onCreate } : {})} />;
    }
  }
}
