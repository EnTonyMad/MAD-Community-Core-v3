import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { InfoCell, InfoGrid } from "../info-cell";
import {
  assemblyThreads,
  calendarEvents,
  chronicleEntries,
  createLobbyDemoState,
  eventsForMonth,
  monthCalendarDays,
  shiftMonth,
  updateLobbyDemo,
} from "./community-life-model.mjs";
import type { AssemblyThread, CalendarEvent, CalendarPeriod, ChronicleEntry, Locale } from "./community-life-model.mjs";
import type { CommunityLobbyIntentDto, CommunityLobbyResponseDto } from "../../../../packages/contracts/src/community-lobby-http.js";
import { parseRetryAfterDeadline } from "../retry-after";
import { createCalendarEvent, readCalendarProjection, updateCalendarEvent, type CalendarCreateResult, type CalendarCurrentEvent } from "./community-life-calendar-client";
import { LobbyGroupPanel } from "./lobby-group-panel.tsx";
import "./community-life.css";

const copy = {
  ru: { upcoming: "Ближайшие события", noUpcoming: "Ближайших событий нет.", calendarLink: "Календарь", month: "Месяц", agenda: "Повестка", previousShort: "Назад", nextShort: "Далее", noDayEvents: "На этот день событий нет.", synthetic: "Синтетическая демонстрация · локальные данные", chronicle: "Хроника MAD", calendar: "Календарь и тренировки", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Год записей", allYears: "Все периоды", open: "Открыть запись", back: "К списку", detail: "Подробности записи", date: "Дата", category: "Категория", previous: "Предыдущий период", next: "Следующий период", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"], unknownTime: "Время неизвестно", eventDetails: "Детали события", noEvents: "В этом периоде пока нет событий сообщества.", openDiscussion: "Открыть обсуждение", discussion: "Обсуждение", discussionOnly: "Только чтение демонстрационных обсуждений. Голосования и действия по Хартии здесь нет.", comments: "Синтетические реплики", want: "Хочу играть", interested: "Интерес отмечен локально", compose: "Собрать состав · демо", lineup: "Состав · синтетика", invite: "Приглашения и уведомления · демо", invitation: "Синтетическое приглашение в демонстрационный состав.", accept: "Принять · демо", accepted: "Приглашение отмечено принятым только в локальной демонстрации.", ready: "Демонстрационный состав собран локально.", notSent: "Ничего не отправляется; реальные аккаунты и внешние сервисы не используются.", interestNotification: "Синтетический интерес отмечен локально.", lineupNotification: "Синтетический состав собран локально.", inviteNotification: "Синтетическое приглашение принято локально.", event: "Событие", year: "Год", noRecords: "В этом периоде нет синтетических записей.", loading: "Загрузка…", unavailable: "Сервис подбора состава пока не подключён.", restricted: "Доступ ограничен.", error: "Не удалось загрузить данные.", status: "Локальный сценарий", lobbyActive: "Ваше намерение активно до", lobbyExpired: "Срок намерения истёк", lobbyWithdrawn: "Намерение отозвано", lobbyNone: "Вы пока не отметили намерение играть.", lobbyWithdraw: "Отозвать намерение", lobbyRetry: "Повторить проверку", lobbyUncertain: "Ответ не подтверждён. Проверьте состояние вручную; запрос не будет повторён.", lobbyLimited: "Сервис временно ограничил запросы. Повторная проверка отложена." },
  uk: { upcoming: "Найближчі події", noUpcoming: "Найближчих подій немає.", calendarLink: "Календар", month: "Місяць", agenda: "Перелік", previousShort: "Назад", nextShort: "Далі", noDayEvents: "На цей день подій немає.", synthetic: "Синтетична демонстрація · локальні дані", chronicle: "Хроніка MAD", calendar: "Календар і тренування", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Рік записів", allYears: "Усі періоди", open: "Відкрити запис", back: "До списку", detail: "Деталі запису", date: "Дата", category: "Категорія", previous: "Попередній період", next: "Наступний період", weekdays: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"], unknownTime: "Час невідомий", eventDetails: "Деталі події", noEvents: "У цьому періоді поки немає подій спільноти.", openDiscussion: "Відкрити обговорення", discussion: "Обговорення", discussionOnly: "Лише читання демонстраційних обговорень. Голосувань і дій за Хартією тут немає.", comments: "Синтетичні репліки", want: "Хочу грати", interested: "Інтерес позначено локально", compose: "Зібрати склад · демо", lineup: "Склад · синтетика", invite: "Запрошення та сповіщення · демо", invitation: "Синтетичне запрошення до демонстраційного складу.", accept: "Прийняти · демо", accepted: "Запрошення позначено прийнятим лише в локальній демонстрації.", ready: "Демонстраційний склад зібрано локально.", notSent: "Нічого не надсилається; реальні акаунти та зовнішні сервіси не використовуються.", interestNotification: "Синтетичний інтерес позначено локально.", lineupNotification: "Синтетичний склад зібрано локально.", inviteNotification: "Синтетичне запрошення прийнято локально.", event: "Подія", year: "Рік", noRecords: "У цьому періоді немає синтетичних записів.", loading: "Завантаження…", unavailable: "Сервіс добору складу ще не підключено.", restricted: "Доступ обмежено.", error: "Не вдалося завантажити дані.", status: "Локальний сценарій", lobbyActive: "Ваш намір активний до", lobbyExpired: "Строк наміру минув", lobbyWithdrawn: "Намір відкликано", lobbyNone: "Ви ще не позначили намір грати.", lobbyWithdraw: "Відкликати намір", lobbyRetry: "Повторити перевірку", lobbyUncertain: "Відповідь не підтверджена. Перевірте стан вручну; запит не буде повторено.", lobbyLimited: "Сервіс тимчасово обмежив запити. Повторну перевірку відкладено." },
  en: { upcoming: "Upcoming events", noUpcoming: "No upcoming events.", calendarLink: "Calendar", month: "Month", agenda: "Agenda", previousShort: "Back", nextShort: "Next", noDayEvents: "No events on this day.", synthetic: "Synthetic demo · local data", chronicle: "MAD Chronicle", calendar: "Calendar and practice", assembly: "MAD Assembly", lobby: "MAD Lobby", filter: "Entry year", allYears: "All periods", open: "Open record", back: "Back to list", detail: "Record details", date: "Date", category: "Category", previous: "Previous period", next: "Next period", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], unknownTime: "Time unknown", eventDetails: "Event details", noEvents: "No community events in this period yet.", openDiscussion: "Open discussion", discussion: "Discussion", discussionOnly: "Read-only synthetic discussions. No voting or Charter action is provided here.", comments: "Synthetic replies", want: "I want to play", interested: "Interest marked locally", compose: "Build lineup · demo", lineup: "Lineup · synthetic", invite: "Invitations and notifications · demo", invitation: "Synthetic invitation to a demo lineup.", accept: "Accept · demo", accepted: "Invitation marked accepted in this local demo only.", ready: "Demo lineup assembled locally.", notSent: "Nothing is sent; no real accounts or external services are used.", interestNotification: "Synthetic interest marked locally.", lineupNotification: "Synthetic lineup assembled locally.", inviteNotification: "Synthetic invitation accepted locally.", event: "Event", year: "Year", noRecords: "No synthetic records in this period.", loading: "Loading…", unavailable: "The lineup service is not connected yet.", restricted: "Access is restricted.", error: "Could not load data.", status: "Local scenario", lobbyActive: "Your intent is active until", lobbyExpired: "Intent expired", lobbyWithdrawn: "Intent withdrawn", lobbyNone: "You have not marked yourself as wanting to play.", lobbyWithdraw: "Withdraw intent", lobbyRetry: "Retry check", lobbyUncertain: "The response is unconfirmed. Check the status manually; the command will not be repeated.", lobbyLimited: "The service temporarily limited requests. The next check is delayed." },
} as const;

type ChronicleCopy = (typeof copy)[Locale];
type FeedStatus = "loading" | "ready" | "empty" | "restricted" | "error";
type FeedArea<T> = { status: FeedStatus; items?: readonly T[] };
export type CommunityLifeHomeFeed = {
  chronicle: FeedArea<{ key: string; date: string; event: Record<Locale, string>; description: Record<Locale, string> }>;
  calendar: FeedArea<{ key: string; date: string; title: Record<Locale, string>; description: Record<Locale, string>; revision?: string; time: { status: "confirmed"; value: string } | { status: "unknown" } }>;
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
export function formatCalendarAudience(audience: string, locale: Locale): string {
  if (audience === "community") return locale === "ru" ? "Сообщество MAD" : locale === "uk" ? "Спільнота MAD" : "MAD Community";
  if (audience === "training") return locale === "ru" ? "Тренировка CS2" : locale === "uk" ? "Тренування CS2" : "CS2 Training";
  return audience;
}
function dateLabel(day: string, locale: Locale) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : locale === "uk" ? "uk-UA" : "en-GB", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}
function monthLabel(period: CalendarPeriod, locale: Locale) {
  return new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : locale === "uk" ? "uk-UA" : "en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(period.year, period.month, 1)));
}
function Widget({ title: panelTitle, action, children, headingRef }: { title: string; action?: React.ReactNode; children: React.ReactNode; headingRef?: React.RefObject<HTMLHeadingElement | null> }) {
  return <section className="matches-panel community-life__widget" aria-label={panelTitle}>
    <div className="panel-head community-life__head"><h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{panelTitle}</h2>{action}</div>
    <div className="community-life__body">{children}</div>
  </section>;
}

// Keep only a selection key. Never retain an open record while a fresh projection is loading.
function useFeedSelection<T extends { id: string }>(items: T[], status: FeedStatus) {
  const [selection, setSelection] = useState<{ key: string; projection: readonly T[] } | null>(null);
  const item = status === "ready" && selection?.projection === items ? items.find(entry => entry.id === selection.key) : undefined;
  const select = (key: string | null) => setSelection(key ? { key, projection: items } : null);
  useEffect(() => {
    if (selection && (status !== "ready" || !item)) setSelection(null);
  }, [status, item, selection]);
  return [item, select] as const;
}

export function ChronicleWidget({ locale = "ru", entries: sourceEntries = chronicleEntries, loadState = "ready" }: { locale?: Locale; entries?: Array<Omit<ChronicleEntry, "kind"> & { kind?: ChronicleEntry["kind"] }>; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [year, setYear] = useState<"all" | number>("all");
  const [yearReady, setYearReady] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const filterRef = useRef<HTMLSelectElement>(null);
  const triggerRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const previousSelected = useRef<string | null>(null);
  const years = [...new Set(sourceEntries.map(entry => Number(entry.day.slice(0, 4))).filter(Number.isFinite))].sort((a, b) => b - a);
  const yearsKey = years.join(",");
  useEffect(() => {
    const storageKey = "mad.chronicle.year";
    if (loadState === "restricted" || loadState === "error") {
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage can be unavailable in private contexts. */ }
      setYear("all");
      setYearReady(true);
      return;
    }
    if (loadState !== "ready" && loadState !== "empty") return;
    let stored: string | null = null;
    try { stored = sessionStorage.getItem(storageKey); } catch { /* Storage can be unavailable in private contexts. */ }
    const valid = stored && /^\d{4}$/.test(stored) && years.includes(Number(stored));
    const next = valid ? Number(stored) : "all";
    setYear(next);
    setYearReady(true);
    if (stored && !valid) {
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore unavailable storage. */ }
    }
  }, [loadState, yearsKey]);
  const effectiveYear = yearReady && years.includes(Number(year)) ? year : "all";
  const entries = useMemo(() => sourceEntries.filter(entry => effectiveYear === "all" || entry.day.startsWith(`${effectiveYear}-`)), [sourceEntries, effectiveYear]);
  const [selected, setSelected] = useFeedSelection(entries, loadState);
  useLayoutEffect(() => {
    if (selected) {
      previousSelected.current = selected.id;
      detailHeadingRef.current?.focus();
    } else if (previousSelected.current) {
      const key = previousSelected.current;
      previousSelected.current = null;
      const trigger = triggerRefs.current.get(key);
      if (trigger?.isConnected) trigger.focus();
      else if (document.activeElement === document.body || !document.activeElement?.isConnected) (filterRef.current ?? headingRef.current)?.focus();
    }
  }, [selected]);
  const setYearAndStore = (value: "all" | number) => {
    setYear(value);
    try {
      if (value === "all") sessionStorage.removeItem("mad.chronicle.year");
      else sessionStorage.setItem("mad.chronicle.year", String(value));
    } catch { /* The filter still works for this visit if storage is unavailable. */ }
    setSelected(null);
  };
  return <Widget title={title(locale, "chronicle")} headingRef={headingRef}>
    <label className="community-life__filter">{t.filter}
      <select ref={filterRef} value={effectiveYear} onChange={event => setYearAndStore(event.target.value === "all" ? "all" : Number(event.target.value))}>
        <option value="all">{t.allYears}</option>{years.map(value => <option value={value} key={value}>{value}</option>)}
      </select>
    </label>
    {selected ? <section className="community-life__detail" aria-live="polite" aria-labelledby="chronicle-detail-heading">
      <h3 id="chronicle-detail-heading" ref={detailHeadingRef} tabIndex={-1}>{t.detail}</h3>
      <InfoGrid columns={1} className="community-life__facts">
        <InfoCell label={t.date} value={dateLabel(selected.day, locale)} unknownLabel={locale === "en" ? "No data" : locale === "uk" ? "Немає даних" : "Нет данных"} />
      </InfoGrid>
      <h4>{selected.title[locale]}</h4><p>{selected.description[locale]}</p>
      <button className="button quiet" type="button" onClick={() => setSelected(null)}>{t.back}</button>
    </section> : <>
      {loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : entries.length === 0 ? <p className="community-life__empty" role="status">{t.noRecords}</p> : <ul className="community-life__list">{entries.map(entry => <li className="community-life__record" key={entry.id}>
        <div><time dateTime={entry.day}>{dateLabel(entry.day, locale)}</time><h3>{entry.title[locale]}</h3><p>{entry.description[locale]}</p></div>
        <button className="button quiet" type="button" ref={button => { triggerRefs.current.set(entry.id, button); }} onClick={() => setSelected(entry.id)} aria-label={`${t.open}: ${entry.title[locale]}`}>{t.open}</button>
      </li>)}</ul>}
    </>}
  </Widget>;
}

type CalendarProps = {
  locale: Locale;
  events: CalendarEvent[];
  loadState: FeedStatus;
  createAudiences?: readonly string[];
  onCreate?: (input: { title: string; description: string; time: string; audience: string; idempotencyKey: string }) => Promise<CalendarCreateResult>;
  onCreated?: () => void;
  onAccessDenied?: () => void;
};
const localDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" });
const kyivDateTime = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const upcomingTimeLocale: Record<Locale, string> = { ru: "ru-RU", uk: "uk-UA", en: "en-GB" };
function confirmedCalendarInstant(event: CalendarEvent): number | null {
  if (event.time?.status !== "confirmed" || !/(?:Z|[+-]\d{2}:\d{2})$/.test(event.time.value)) return null;
  const instant = Date.parse(event.time.value);
  return Number.isFinite(instant) && localDay.format(new Date(instant)) === event.date ? instant : null;
}
function upcomingCalendarEvents(events: readonly CalendarEvent[], now: number): CalendarEvent[] {
  const today = localDay.format(new Date(now));
  const candidates: { event: CalendarEvent; instant: number | null }[] = [];
  for (const event of events) {
    if (event.date < today) continue;
    if (event.time?.status === "confirmed") {
      const instant = confirmedCalendarInstant(event);
      if (instant !== null && (event.date > today || instant > now)) candidates.push({ event, instant });
    } else {
      candidates.push({ event, instant: null });
    }
  }
  return candidates.sort((left, right) => {
    const byDay = left.event.date.localeCompare(right.event.date);
    if (byDay) return byDay;
    if (left.instant !== null && right.instant !== null && left.instant !== right.instant) return left.instant - right.instant;
    if (left.instant !== null && right.instant === null) return -1;
    if (left.instant === null && right.instant !== null) return 1;
    return left.event.id.localeCompare(right.event.id);
  }).slice(0, 3).map(item => item.event);
}
function displayUpcomingTime(event: CalendarEvent, locale: Locale): string | null {
  const instant = confirmedCalendarInstant(event);
  return instant === null ? null : new Intl.DateTimeFormat(upcomingTimeLocale[locale], {
    timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(instant);
}
const editCopy = {
  ru: { edit: "Изменить событие", save: "Сохранить изменения", cancel: "Отмена", saving: "Сохраняем…", saved: "Изменение сохранено", denied: "Нет права менять это событие. Защищённые данные и черновик очищены.", conflict: "Событие изменилось на сервере. Черновик сохранён; сравните версии перед продолжением.", current: "Текущая версия сервера", useCurrent: "Продолжить с текущей версией", retryCurrent: "Повторить получение версии", currentUnavailable: "Не удалось получить актуальную версию. Черновик сохранён, отправка заблокирована.", missing: "Событие больше недоступно. Черновик очищен.", error: "Не удалось изменить событие. Изменения не сохранены.", invalidTime: "Такого времени не существует или оно повторяется при переходе на зимнее время. Выберите однозначное время; остальные поля сохранены.", title: "Название", description: "Описание", time: "Дата и время · Europe/Kyiv" },
  uk: { edit: "Змінити подію", save: "Зберегти зміни", cancel: "Скасувати", saving: "Збереження…", saved: "Зміни збережено", denied: "Немає права змінювати цю подію. Захищені дані й чернетку очищено.", conflict: "Подія змінилася на сервері. Чернетку збережено; порівняйте версії перед продовженням.", current: "Поточна версія сервера", useCurrent: "Продовжити з поточною версією", retryCurrent: "Повторити отримання версії", currentUnavailable: "Не вдалося отримати поточну версію. Чернетку збережено, надсилання заблоковано.", missing: "Подія більше недоступна. Чернетку очищено.", error: "Не вдалося змінити подію. Зміни не збережено.", invalidTime: "Цього часу не існує або він повторюється під час переходу на зимовий час. Виберіть однозначний час; інші поля збережено.", title: "Назва", description: "Опис", time: "Дата і час · Europe/Kyiv" },
  en: { edit: "Change event", save: "Save changes", cancel: "Cancel", saving: "Saving…", saved: "Change saved", denied: "You cannot change this event. Protected data and the draft were cleared.", conflict: "The server event changed. Your draft is kept; review both versions before continuing.", current: "Current server version", useCurrent: "Continue from current version", retryCurrent: "Retry loading current version", currentUnavailable: "Could not load the current version. Your draft is kept and submission is blocked.", missing: "The event is no longer available. The draft was cleared.", error: "Could not change the event. Nothing was saved.", invalidTime: "This local time does not exist or occurs twice during the daylight-saving change. Choose an unambiguous time; other fields are kept.", title: "Title", description: "Description", time: "Date and time · Europe/Kyiv" },
} as const;

function kyivInputValue(instant: string): string {
  const date = new Date(instant);
  if (!Number.isFinite(date.getTime())) return "";
  const parts = Object.fromEntries(kyivDateTime.formatToParts(date).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

function kyivInputInstant(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match;
  const requested = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute));
  if (!Number.isFinite(requested)) return null;
  const enteredDate = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
  if (!Number.isFinite(enteredDate.getTime()) || enteredDate.toISOString().slice(0, 10) !== `${year}-${month}-${day}`
    || Number(hour) > 23 || Number(minute) > 59) return null;
  const candidates = new Set<number>();
  const hourMs = 60 * 60 * 1000;
  // Sample offsets on both sides of Kyiv's DST transition. During the autumn
  // overlap there are two valid instants; during the spring gap there are none.
  for (let sample = requested - 36 * hourMs; sample <= requested + 36 * hourMs; sample += 6 * hourMs) {
    const parts = Object.fromEntries(kyivDateTime.formatToParts(new Date(sample)).map(part => [part.type, part.value]));
    const renderedAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    const candidate = requested - (renderedAsUtc - sample);
    const roundTrip = Object.fromEntries(kyivDateTime.formatToParts(new Date(candidate)).map(part => [part.type, part.value]));
    if (`${roundTrip.year}-${roundTrip.month}-${roundTrip.day}T${roundTrip.hour}:${roundTrip.minute}` === value) candidates.add(candidate);
  }
  return candidates.size === 1 ? new Date(candidates.values().next().value!).toISOString() : null;
}

function localizedText(value: string): CalendarEvent["title"] { return { ru: value, uk: value, en: value }; }

function UpcomingEvents({ locale, events, loadState }: CalendarProps) {
  const t = copy[locale];
  const upcoming = upcomingCalendarEvents(events, Date.now());
  return <Widget title={t.upcoming} action={<a className="home-text-link" href="#calendar">{t.calendarLink}</a>}>
    {loadState !== "ready" || !upcoming.length
      ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noUpcoming}</p>
      : <ul className="calendar-compact">
        {upcoming.map(event => <li key={event.id}>
          <a className="calendar-compact__link" href={`?date=${encodeURIComponent(event.date)}#calendar`}>
            <time dateTime={event.date}>{dateLabel(event.date, locale)}</time>
            <h3>{event.title[locale]}</h3>
            <span>{displayUpcomingTime(event, locale) ?? t.unknownTime}</span>
          </a>
        </li>)}
      </ul>}
  </Widget>;
}

export function CalendarWidget({ locale = "ru", events: sourceEvents = calendarEvents, loadState = "ready", createAudiences, onCreate, onCreated, onAccessDenied }: Partial<CalendarProps>) {
  // Hide write UI in the explicitly labelled public read-only Preview or when the server
  // has not supplied approved audiences. The calendar command endpoint remains the authority.
  const approvedAudiences = useMemo(() => [...new Set(
    (createAudiences ?? []).filter(item => typeof item === "string" && item.trim().length > 0 && item.trim().length <= 120).map(item => item.trim()),
  )], [createAudiences]);
  const publicPreview = !!document.querySelector(".public-preview-banner");
  const showCreateForm = !!onCreate && !publicPreview && approvedAudiences.length > 0;
  const t = copy[locale];
  const [createdEvents, setCreatedEvents] = useState<CalendarEvent[]>([]);
  const [updatedEvents, setUpdatedEvents] = useState<Record<string, CalendarEvent>>({});
  const [submitState, setSubmitState] = useState<"idle" | "sending" | "saved" | "denied" | "conflict" | "error" | "invalid_time">("idle");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editExpected, setEditExpected] = useState<{ revision: string; title: string; description: string; time: string } | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDescription, setEditDescription] = useState("");
  const [editTime, setEditTime] = useState("");
  const [editTimeBaseline, setEditTimeBaseline] = useState("");
  const [editState, setEditState] = useState<"idle" | "sending" | "saved" | "denied" | "conflict" | "error" | "invalid_time">("idle");
  const [conflictEvent, setConflictEvent] = useState<CalendarCurrentEvent | null>(null);
  const [conflictLoading, setConflictLoading] = useState(false);
  const [writeRestricted, setWriteRestricted] = useState(false);
  const [writeNotice, setWriteNotice] = useState<"denied" | "missing" | null>(null);
  const editSequence = useRef(0);
  const writeSequence = useRef(0);
  const createDraftKey = useRef<{ signature: string; key: string } | null>(null);
  const loadStateRef = useRef(loadState);
  loadStateRef.current = loadState;
  const editLabels = editCopy[locale];
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [time, setTime] = useState("");
  const [audience, setAudience] = useState(() => approvedAudiences[0] ?? "");
  const approvedAudiencesRef = useRef(approvedAudiences);
  useEffect(() => {
    const hadApprovedAudience = approvedAudiencesRef.current.length > 0;
    approvedAudiencesRef.current = approvedAudiences;
    setAudience(current => approvedAudiences.includes(current) ? current : (approvedAudiences[0] ?? ""));
    if (hadApprovedAudience && approvedAudiences.length === 0) {
      writeSequence.current++;
      createDraftKey.current = null;
      setTitle(""); setDescription(""); setTime(""); setSubmitState("idle");
    }
  }, [approvedAudiences]);
  const sourceEventIds = useMemo(() => new Set(sourceEvents.map(event => event.id)), [sourceEvents]);
  const events = [...sourceEvents.map(event => updatedEvents[event.id] ?? event), ...createdEvents.filter(event => !sourceEventIds.has(event.id))];
  const sourceProjectionKey = JSON.stringify(sourceEvents.map(event => [event.id, event.date, event.revision ?? null, event.title, event.description, event.time]));
  const sourceProjectionKeyRef = useRef(sourceProjectionKey);
  const updatedEventsRef = useRef(updatedEvents);
  updatedEventsRef.current = updatedEvents;
  const projectionReadSequence = useRef(0);
  useEffect(() => {
    if (loadState !== "restricted") return;
    writeSequence.current++;
    editSequence.current++;
    projectionReadSequence.current++;
    createDraftKey.current = null;
    setCreatedEvents([]); setUpdatedEvents({}); setEditingId(null); setEditExpected(null);
    setEditTitle(""); setEditDescription(""); setEditTime(""); setEditTimeBaseline(""); setConflictEvent(null); setConflictLoading(false);
    setTitle(""); setDescription(""); setTime(""); setAudience(""); setSubmitState("denied"); setEditState("denied");
    setWriteRestricted(true); setWriteNotice("denied");
  }, [loadState]);
  function clearProtectedWriteState(notice: "denied" | "missing") {
    writeSequence.current++;
    editSequence.current++;
    projectionReadSequence.current++;
    createDraftKey.current = null;
    setCreatedEvents([]); setUpdatedEvents({}); setEditingId(null); setEditExpected(null);
    setEditTitle(""); setEditDescription(""); setEditTime(""); setEditTimeBaseline(""); setConflictEvent(null); setConflictLoading(false);
    setTitle(""); setDescription(""); setTime(""); setAudience(""); setSubmitState("denied"); setEditState("denied");
    setWriteRestricted(true); setWriteNotice(notice);
  }
  useEffect(() => {
    if (sourceProjectionKeyRef.current === sourceProjectionKey) return;
    sourceProjectionKeyRef.current = sourceProjectionKey;

    // A changed, server-confirmed feed may be newer than the local write
    // response. Re-read it through the same protected projection before
    // replacing that response; revisions are opaque and are never ordered.
    const changed = sourceEvents.filter(event => {
      const local = updatedEventsRef.current[event.id];
      return local !== undefined && local.revision !== event.revision;
    });
    const acknowledged = sourceEvents.filter(event => {
      const local = updatedEventsRef.current[event.id];
      return local !== undefined && local.revision === event.revision;
    }).map(event => event.id);
    if (acknowledged.length) {
      setUpdatedEvents(current => {
        const next = { ...current };
        for (const id of acknowledged) delete next[id];
        return next;
      });
    }
    if (!changed.length) return;

    const sequence = ++projectionReadSequence.current;
    let active = true;
    void (async () => {
      for (const event of changed) {
        if (!active || sequence !== projectionReadSequence.current) return;
        const local = updatedEventsRef.current[event.id];
        if (!local || local.revision === event.revision) continue;
        const result = await readCalendarProjection(event.id);
        if (!active || sequence !== projectionReadSequence.current) return;
        if (loadStateRef.current === "restricted" || result.status === "restricted") {
          clearProtectedWriteState("denied");
          onAccessDenied?.();
          return;
        }
        if (result.status === "missing") {
          if (editingId === event.id) clearProtectedWriteState("missing");
          else setUpdatedEvents(current => {
            const next = { ...current };
            delete next[event.id];
            return next;
          });
          continue;
        }
        if (result.status !== "ready") continue;
        if (result.event.revision === event.revision) {
          setUpdatedEvents(current => {
            const next = { ...current };
            delete next[event.id];
            return next;
          });
        } else {
          const canonical: CalendarEvent = {
            id: event.id,
            date: result.event.date,
            revision: result.event.revision,
            title: result.event.title,
            description: result.event.description,
            time: result.event.time,
          };
          setUpdatedEvents(current => ({ ...current, [event.id]: canonical }));
        }
      }
    })();
    return () => { active = false; };
  }, [sourceProjectionKey]);
  async function refreshConflict(eventId: string, sequence: number) {
    setConflictLoading(true);
    const result = await readCalendarProjection(eventId);
    if (sequence !== editSequence.current) return;
    if (loadStateRef.current === "restricted") {
      clearProtectedWriteState("denied");
      return;
    }
    setConflictLoading(false);
    if (result.status === "restricted") {
      clearProtectedWriteState("denied");
      onAccessDenied?.();
    } else if (result.status === "missing") {
      clearProtectedWriteState("missing");
    } else if (result.status === "ready") setConflictEvent(result.event);
    else setConflictEvent(null);
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!showCreateForm || writeRestricted || !onCreate || submitState === "sending") return;
    const selectedAudience = approvedAudiences.includes(audience) ? audience : "";
    if (!selectedAudience) { setSubmitState("error"); return; }
    const instant = kyivInputInstant(time);
    if (!instant) { setSubmitState("invalid_time"); return; }
    const normalizedTitle = title.trim();
    const normalizedDescription = description.trim();
    const submittedTime = instant.replace(/\.000Z$/, "Z");
    const signature = JSON.stringify([normalizedTitle, normalizedDescription, submittedTime, selectedAudience]);
    const idempotencyKey = createDraftKey.current?.signature === signature
      ? createDraftKey.current.key
      : crypto.randomUUID();
    createDraftKey.current = { signature, key: idempotencyKey };
    const sequence = writeSequence.current;
    setSubmitState("sending");
    try {
      const result = await onCreate({
        title: normalizedTitle,
        description: normalizedDescription,
        time: submittedTime,
        audience: selectedAudience,
        idempotencyKey,
      });
      if (sequence !== writeSequence.current || loadStateRef.current === "restricted") return;
      if (result.status === "denied" || result.status === "unauthenticated") {
        clearProtectedWriteState("denied");
        onAccessDenied?.();
        return;
      }
      if (result.status === "conflict") {
        setSubmitState("conflict");
        return;
      }
      if (result.status !== "created" && result.status !== "replayed") {
        setSubmitState("error");
        return;
      }
      const date = localDay.format(new Date(result.event.time));
      const canonical: CalendarEvent = {
        id: result.event.id,
        date,
        revision: result.event.revision,
        title: localizedText(result.event.title),
        description: localizedText(result.event.description),
        time: { status: "confirmed", value: result.event.time },
      };
      setCreatedEvents(current => current.some(item => item.id === canonical.id)
        ? current.map(item => item.id === canonical.id ? canonical : item)
        : [...current, canonical]);
      setRequested({ year: Number(date.slice(0, 4)), month: Number(date.slice(5, 7)) - 1 });
      setSelectedDay(date);
      createDraftKey.current = null;
      setSubmitState("saved");
      setTitle("");
      setDescription("");
      setTime("");
      onCreated?.();
    } catch (error) {
      if (sequence !== writeSequence.current || loadStateRef.current === "restricted") return;
      if (error instanceof Error && (error.message === "denied" || error.message === "unauthenticated")) {
        clearProtectedWriteState("denied");
        onAccessDenied?.();
        return;
      }
      setSubmitState(error instanceof Error && error.message === "conflict" ? "conflict" : "error");
    }
  }
  function beginEdit(event: CalendarEvent) {
    if (publicPreview || writeRestricted || !event.revision || event.time?.status !== "confirmed") return;
    editSequence.current++;
    setWriteNotice(null);
    setConflictEvent(null);
    const expected = { revision: event.revision, title: event.title[locale], description: event.description[locale], time: event.time.value };
    setEditingId(event.id);
    setEditExpected(expected);
    setEditTitle(expected.title);
    setEditDescription(expected.description);
    const localTime = kyivInputValue(expected.time);
    setEditTime(localTime);
    setEditTimeBaseline(localTime);
    setEditState("idle");
  }
  async function submitEdit(formEvent: React.FormEvent<HTMLFormElement>, eventId: string) {
    formEvent.preventDefault();
    if (publicPreview || writeRestricted || !editExpected || editState === "sending" || editState === "conflict") return;
    const timeChanged = editTime !== editTimeBaseline;
    const time = timeChanged ? kyivInputInstant(editTime) : editExpected.time;
    if (!time) { setEditState("invalid_time"); return; }
    const submittedTime = timeChanged ? time.replace(/\.000Z$/, "Z") : time;
    const sequence = editSequence.current;
    projectionReadSequence.current++;
    setEditState("sending");
    const result = await updateCalendarEvent({ eventId, expected: editExpected, title: editTitle.trim(), description: editDescription.trim(), time: submittedTime });
    if (sequence !== editSequence.current || loadStateRef.current === "restricted") return;
    if (result.status !== "updated" && result.status !== "replayed") {
      if (result.status === "denied" || result.status === "unauthenticated") {
        clearProtectedWriteState("denied");
        onAccessDenied?.();
      } else if (result.status === "conflict") {
        setEditState("conflict");
        setConflictEvent(null);
        void refreshConflict(eventId, editSequence.current);
      } else setEditState("error");
      return;
    }
    const date = localDay.format(new Date(result.event.time));
    setUpdatedEvents(current => ({ ...current, [eventId]: { id: eventId, date, revision: result.event.revision, title: localizedText(result.event.title), description: localizedText(result.event.description), time: { status: "confirmed", value: result.event.time } } }));
    setSelectedDay(date);
    setEditExpected({ revision: result.event.revision, title: result.event.title, description: result.event.description, time: result.event.time });
    setEditTitle(result.event.title);
    setEditDescription(result.event.description);
    const localTime = kyivInputValue(result.event.time);
    setEditTime(localTime);
    setEditTimeBaseline(localTime);
    setEditState("saved");
  }
  function continueFromCurrentVersion(eventId: string) {
    if (!conflictEvent || editingId !== eventId || editState !== "conflict") return;
    const current = conflictEvent;
    const currentLocalTime = kyivInputValue(current.time.value);
    const timeChanged = editTime !== editTimeBaseline;
    setEditExpected({ revision: current.revision, title: current.title[locale], description: current.description[locale], time: current.time.value });
    setEditTimeBaseline(currentLocalTime);
    if (!timeChanged) setEditTime(currentLocalTime);
    setConflictEvent(null);
    setEditState("idle");
  }
  const [requested, setRequested] = useState<CalendarPeriod | null>(null);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const appliedDate = useRef<string | null>(null);
  const pendingDayFocus = useRef<string | null>(null);
  const [agenda, setAgenda] = useState(false);
  const firstDay = events[0]?.date ?? localDay.format(new Date());
  const period = requested ?? { year: Number(firstDay.slice(0, 4)), month: Number(firstDay.slice(5, 7)) - 1 };
  const monthEvents = eventsForMonth(events, period);
  const dates = [...new Set(monthEvents.map(event => event.date))];
  const cells = monthCalendarDays(period.year, period.month);
  const move = (delta: number) => { pendingDayFocus.current = null; setRequested(shiftMonth(period, delta)); setSelectedDay(null); };
  const prefix = `${period.year}-${String(period.month + 1).padStart(2, "0")}-`;
  const activeDay = selectedDay?.startsWith(prefix) ? selectedDay : dates[0];
  const agendaDates = activeDay && !dates.includes(activeDay) ? [...dates, activeDay].sort() : dates;
  const activeEvents = monthEvents.filter(event => event.date === activeDay);
  const month = monthLabel(period, locale);
  useLayoutEffect(() => {
    const day = pendingDayFocus.current;
    if (!day) return;
    if (loadState !== "ready" && loadState !== "empty") { pendingDayFocus.current = null; return; }
    const target = document.querySelector<HTMLButtonElement>(`[data-date="${day}"]`);
    if (!target) return;
    pendingDayFocus.current = null;
    target.focus();
  }, [period.year, period.month, selectedDay, agenda, loadState]);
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
    const targetDate = new Date(Date.UTC(period.year, period.month, day + step));
    const nextDay = targetDate.toISOString().slice(0, 10);
    pendingDayFocus.current = nextDay;
    if (targetDate.getUTCFullYear() !== period.year || targetDate.getUTCMonth() !== period.month)
      setRequested({ year: targetDate.getUTCFullYear(), month: targetDate.getUTCMonth() });
    setSelectedDay(nextDay);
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
            {agendaDates.map(date => <li key={date}>
              <button type="button" className="button quiet calendar-agenda__day" aria-pressed={activeDay === date} onClick={() => setSelectedDay(date)}>
                <time dateTime={date}>{dateLabel(date, locale)}</time>
                <span>{monthEvents.filter(event => event.date === date).map(event => event.title[locale]).join(" · ") || t.noDayEvents}</span>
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
                    data-day={day} data-date={iso} aria-current={activeDay === iso ? "date" : undefined} aria-pressed={activeDay === iso} tabIndex={activeDay ? (activeDay === iso ? 0 : -1) : day === 1 ? 0 : -1}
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
          {activeEvents.length === 0 ? <>
            {activeDay && <time dateTime={activeDay}>{dateLabel(activeDay, locale)}</time>}
            <p className="community-life__empty" role="status">{activeDay ? t.noDayEvents : agenda ? <><span aria-hidden="true">—</span><span className="sr-only">{t.noEvents}</span></> : t.noEvents}</p>
          </> :
            activeEvents.map(event => <article className="community-life__event" key={event.id}>
              <time dateTime={event.date}>{dateLabel(event.date, locale)}</time>
              <h3>{event.title[locale]}</h3>
              {event.category && <p>{event.category[locale]}</p>}
              <p>{event.description[locale]}</p>
              <p className="community-life__unknown">{event.time?.status === "confirmed" ? event.time.value : t.unknownTime}</p>
              {!publicPreview && !writeRestricted && event.revision && event.time?.status === "confirmed" && <button className="button quiet" type="button" onClick={() => beginEdit(event)}>{editLabels.edit}</button>}
              {editingId === event.id && editExpected && <form className="community-life__create-form" onSubmit={formEvent => void submitEdit(formEvent, event.id)}>
                <label>{editLabels.title}<input required maxLength={160} value={editTitle} onChange={formEvent => setEditTitle(formEvent.target.value)} /></label>
                <label>{editLabels.description}<textarea required maxLength={1000} value={editDescription} onChange={formEvent => setEditDescription(formEvent.target.value)} /></label>
                <label>{editLabels.time}<input required type="datetime-local" value={editTime} onChange={formEvent => { setEditTime(formEvent.target.value); if (editState === "invalid_time") setEditState("idle"); }} /></label>
                <button className="button primary" type="submit" disabled={editState === "sending" || editState === "conflict" || conflictLoading || writeRestricted}>{editState === "sending" ? editLabels.saving : editLabels.save}</button>
                <button className="button quiet" type="button" disabled={editState === "sending"} onClick={() => { editSequence.current++; setEditingId(null); setEditExpected(null); setConflictEvent(null); setEditState("idle"); }}>{editLabels.cancel}</button>
                {editState === "conflict" && <div className="community-life__conflict" role="alert">
                  <p>{editLabels.conflict}</p>
                  {conflictEvent ? <section aria-label={editLabels.current}>
                    <h4>{editLabels.current}</h4><strong>{conflictEvent.title[locale]}</strong><p>{conflictEvent.description[locale]}</p>
                    <time dateTime={conflictEvent.time.value}>{dateLabel(conflictEvent.date, locale)} · {conflictEvent.time.value}</time>
                    <button className="button secondary" type="button" onClick={() => continueFromCurrentVersion(event.id)}>{editLabels.useCurrent}</button>
                  </section> : conflictLoading ? <p role="status">{locale === "en" ? "Loading current version…" : locale === "uk" ? "Завантаження поточної версії…" : "Загружаем текущую версию…"}</p> : <>
                    <p>{editLabels.currentUnavailable}</p>
                    <button className="button quiet" type="button" onClick={() => void refreshConflict(event.id, editSequence.current)}>{editLabels.retryCurrent}</button>
                  </>}
                </div>}
                {editState !== "idle" && <p role={editState === "denied" || editState === "conflict" || editState === "error" || editState === "invalid_time" ? "alert" : "status"}>{editState === "saved" ? editLabels.saved : editState === "denied" ? editLabels.denied : editState === "conflict" ? editLabels.conflict : editState === "invalid_time" ? editLabels.invalidTime : editState === "error" ? editLabels.error : ""}</p>}
              </form>}
            </article>)}
        </div>
      </section>
      {writeNotice && <p className="community-life__empty" role="alert">{writeNotice === "denied" ? editLabels.denied : editLabels.missing}</p>}
      {showCreateForm && !writeRestricted && <section className="matches-panel community-life__event-details" aria-labelledby="calendar-create-heading">
        <div className="panel-head"><h2 id="calendar-create-heading">{locale === "en" ? "Add event" : locale === "uk" ? "Додати подію" : "Добавить событие"}</h2></div>
        <form className="community-life__body community-life__create-form" onSubmit={submit}>
          <label>{editLabels.title}<input required maxLength={160} value={title} onChange={event => { setTitle(event.target.value); if (submitState !== "idle" && submitState !== "sending") setSubmitState("idle"); }} /></label>
          <label>{editLabels.description}<textarea required maxLength={1000} value={description} onChange={event => { setDescription(event.target.value); if (submitState !== "idle" && submitState !== "sending") setSubmitState("idle"); }} /></label>
          <label title="Europe/Kyiv">{locale === "en" ? "Date and time" : locale === "uk" ? "Дата і час" : "Дата и время"}<input required type="datetime-local" value={time} onChange={event => { setTime(event.target.value); if (submitState !== "idle" && submitState !== "sending") setSubmitState("idle"); }} /></label>
          <label>{locale === "en" ? "Audience" : locale === "uk" ? "Аудиторія" : "Аудитория"}
            <select required value={audience} onChange={event => { setAudience(event.target.value); if (submitState !== "idle" && submitState !== "sending") setSubmitState("idle"); }}>
              {approvedAudiences.map(item => <option key={item} value={item}>{formatCalendarAudience(item, locale)}</option>)}
            </select>
          </label>
          <button className="button primary" type="submit" disabled={submitState === "sending"}>{submitState === "sending" ? (locale === "en" ? "Saving…" : locale === "uk" ? "Збереження…" : "Сохранение…") : (locale === "en" ? "Save event" : locale === "uk" ? "Зберегти подію" : "Сохранить событие")}</button>
          {submitState !== "idle" && <p role={submitState === "denied" || submitState === "conflict" || submitState === "error" || submitState === "invalid_time" ? "alert" : "status"}>{submitState === "saved" ? (locale === "en" ? "Saved" : locale === "uk" ? "Збережено" : "Сохранено") : submitState === "denied" ? (locale === "en" ? "Access denied. Nothing was saved." : locale === "uk" ? "Доступ заборонено. Зміни не збережено." : "Доступ запрещён. Запись не сохранена.") : submitState === "conflict" ? (locale === "en" ? "Calendar revision changed. Your draft is kept; retry after reviewing." : locale === "uk" ? "Версія календаря змінилася. Чернетку збережено; перевірте перед повтором." : "Ревизия календаря изменилась. Черновик сохранён; проверьте перед повтором.") : submitState === "invalid_time" ? editLabels.invalidTime : submitState === "error" ? (locale === "en" ? "Save failed. Nothing was added." : locale === "uk" ? "Не вдалося зберегти. Подію не додано." : "Не удалось сохранить. Событие не добавлено.") : ""}</p>}
        </form>
      </section>}
    </div>
  </div>;
}

export function AssemblyWidget({ locale = "ru", threads = assemblyThreads, loadState = "ready" }: { locale?: Locale; threads?: AssemblyThread[]; loadState?: FeedStatus }) {
  const t = copy[locale];
  const [thread, setThread] = useFeedSelection(threads, loadState);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const triggerRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const previousSelected = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (thread) {
      previousSelected.current = thread.id;
      detailHeadingRef.current?.focus();
    } else if (previousSelected.current) {
      const key = previousSelected.current;
      previousSelected.current = null;
      const trigger = triggerRefs.current.get(key);
      if (trigger?.isConnected) trigger.focus();
      else if (document.activeElement === document.body || !document.activeElement?.isConnected) headingRef.current?.focus();
    }
  }, [thread]);
  return <Widget title={title(locale, "assembly")} headingRef={headingRef}>
    <p className="community-life__note">{t.discussionOnly}</p>
    {thread ? <section className="community-life__detail" aria-live="polite" aria-labelledby="assembly-discussion-heading">
      <h3 id="assembly-discussion-heading" ref={detailHeadingRef} tabIndex={-1}>{t.discussion}</h3><h4>{thread.title[locale]}</h4><p>{thread.summary[locale]}</p>
      <h5>{t.comments}</h5><ul className="community-life__comments">{thread.comments.map((comment, index) => <li key={`${thread.id}-${index}`}>{comment[locale]}</li>)}</ul>
      <button className="button quiet" type="button" onClick={() => setThread(null)}>{t.back}</button>
    </section> : loadState !== "ready" ? <p className="community-life__empty" role={loadState === "error" ? "alert" : "status"}>{feedMessage(loadState, t) ?? t.noRecords}</p> : <ul className="community-life__list">{threads.map(item => <li className="community-life__record" key={item.id}>
      <div><h3>{item.title[locale]}</h3><p>{item.summary[locale]}</p></div>
      <button className="button quiet" type="button" ref={button => { triggerRefs.current.set(item.id, button); }} onClick={() => setThread(item.id)}>{t.openDiscussion}</button>
    </li>)}</ul>}
  </Widget>;
}

type LobbyPanelState = Readonly<{ status: "loading" | "unavailable" | "restricted" | "error" | "uncertain" | "limited" | "ready"; intent?: CommunityLobbyIntentDto }>;
const lobbyPath = "/api/community-life/lobby/intent";
const lobbyRequestTimeoutMs = 8000;
const lobbyPollIntervalMs = 5000;
function isLobbyResponse(value: unknown): value is CommunityLobbyResponseDto {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length !== 2 || body.status !== "ready" || !body.intent || typeof body.intent !== "object" || Array.isArray(body.intent)) return false;
  const intent = body.intent as Record<string, unknown>;
  if (!["none", "active", "expired", "withdrawn"].includes(String(intent.status))) return false;
  if (intent.status === "none") return Object.keys(intent).length === 1;
  return Object.keys(intent).length === 2 && typeof intent.expiresAt === "string" && Number.isFinite(Date.parse(intent.expiresAt));
}

export function LobbyWidget({ locale = "ru", mode = "application" }: { locale?: Locale; mode?: "read-only" | "local-demo" | "application" }) {
  const t = copy[locale];
  const [demo, setDemo] = useState(createLobbyDemoState);
  const [showInvitations, setShowInvitations] = useState(false);
  const [panel, setPanel] = useState<LobbyPanelState>({ status: mode === "application" ? "loading" : "unavailable" });
  const [pending, setPending] = useState(false);
  const [retryDeadline, setRetryDeadline] = useState(0);
  const pendingRef = useRef(false);
  const sequenceRef = useRef(0);
  const readControllerRef = useRef<AbortController | null>(null);
  const activeReadRef = useRef(false);
  const pollingPausedRef = useRef(false);
  const retryDeadlineRef = useRef(0);
  const retryExpectedRef = useRef<"active" | "none" | null>(null);
  const reconcileOnResumeRef = useRef(false);
  const refreshRef = useRef<(manual?: boolean, afterMs?: number) => void>(() => {});
  const clearPollRef = useRef<() => void>(() => {});
  const run = (action: "interest" | "compose" | "accept-invite") => setDemo(current => updateLobbyDemo(current, action));

  useEffect(() => {
    if (mode !== "application") return;
    let disposed = false;
    let timer: number | undefined;
    const clearTimer = () => { if (timer !== undefined) window.clearTimeout(timer); timer = undefined; };
    let read: ((manual?: boolean, expected?: "active" | "none") => void) | undefined;
    const schedule = (delay: number) => {
      clearTimer();
      if (!disposed && document.visibilityState === "visible" && !pollingPausedRef.current) {
        timer = window.setTimeout(() => { setRetryDeadline(0); read?.(false, retryExpectedRef.current ?? undefined); }, Math.max(0, delay));
      }
    };
    read = (manual = false, expected = retryExpectedRef.current ?? undefined) => {
      if (disposed || document.visibilityState !== "visible" || pendingRef.current || activeReadRef.current) return;
      if (!manual && pollingPausedRef.current) return;
      const remaining = retryDeadlineRef.current - Date.now();
      if (remaining > 0) { setPanel({ status: "limited" }); schedule(remaining); return; }
      clearTimer();
      const sequence = ++sequenceRef.current;
      const controller = new AbortController();
      readControllerRef.current = controller;
      activeReadRef.current = true;
      let nextDelay: number | null = null;
      let timedOut = false;
      const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, lobbyRequestTimeoutMs);
      void (async () => {
        try {
          const response = await fetch(lobbyPath, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal: controller.signal });
          if (disposed || controller.signal.aborted || sequence !== sequenceRef.current) return;
          if (response.status === 401 || response.status === 403) {
            pollingPausedRef.current = true; retryExpectedRef.current = null; retryDeadlineRef.current = 0; setRetryDeadline(0); setPanel({ status: "restricted" }); return;
          }
          if (response.status === 429 || response.status === 503) {
            const deadline = parseRetryAfterDeadline(response.headers.get("Retry-After"), Date.now());
            retryDeadlineRef.current = deadline; setRetryDeadline(deadline);
            let bodyStatus = "";
            try { const body: unknown = await response.clone().json(); if (body && typeof body === "object" && !Array.isArray(body)) bodyStatus = String((body as Record<string, unknown>).status ?? ""); } catch { /* A status response may have no JSON body. */ }
            if (disposed || controller.signal.aborted || sequence !== sequenceRef.current) return;
            setPanel(response.status === 503 && bodyStatus === "unavailable" ? { status: "unavailable" } : { status: "limited" });
            nextDelay = Math.max(5000, deadline - Date.now()); return;
          }
          if (response.status === 404) { setPanel({ status: "unavailable" }); nextDelay = lobbyPollIntervalMs; return; }
          if (!response.ok) { setPanel({ status: "error" }); nextDelay = lobbyPollIntervalMs; return; }
          const body: unknown = await response.json();
          if (disposed || controller.signal.aborted || sequence !== sequenceRef.current) return;
          if (!isLobbyResponse(body)) { setPanel({ status: "error" }); nextDelay = lobbyPollIntervalMs; return; }
          const matchesExpected = expected === undefined || (expected === "active" ? body.intent.status === "active" : body.intent.status !== "active");
          if (!matchesExpected) {
            pollingPausedRef.current = true; setPanel({ status: "uncertain" });
            retryExpectedRef.current = expected ?? null; return;
          }
          pollingPausedRef.current = false; retryExpectedRef.current = null; retryDeadlineRef.current = 0; setRetryDeadline(0);
          setPanel({ status: "ready", intent: body.intent }); nextDelay = lobbyPollIntervalMs;
        } catch {
          if (!disposed && sequence === sequenceRef.current && !controller.signal.aborted) { setPanel({ status: "error" }); nextDelay = lobbyPollIntervalMs; }
          else if (!disposed && timedOut && sequence === sequenceRef.current && document.visibilityState === "visible") { pollingPausedRef.current = true; setPanel({ status: "uncertain" }); retryExpectedRef.current = expected ?? null; }
        } finally {
          window.clearTimeout(timeout);
          if (sequence === sequenceRef.current) { activeReadRef.current = false; readControllerRef.current = null; }
          if (nextDelay !== null) schedule(nextDelay);
        }
      })();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearTimer();
        // Visibility may cancel a read, but it must not invalidate an in-flight
        // command response (especially a late access denial).
        if (!pendingRef.current) {
          sequenceRef.current += 1; activeReadRef.current = false;
          readControllerRef.current?.abort(); readControllerRef.current = null;
        }
      } else if (!pendingRef.current) {
        if (reconcileOnResumeRef.current) {
          reconcileOnResumeRef.current = false;
          read?.(true, retryExpectedRef.current ?? undefined);
        } else if (!pollingPausedRef.current) read?.(false, retryExpectedRef.current ?? undefined);
      }
    };
    refreshRef.current = (manual, afterMs = 0) => {
      if (afterMs > 0) schedule(afterMs);
      else read?.(manual ?? true, retryExpectedRef.current ?? undefined);
    };
    clearPollRef.current = clearTimer;
    document.addEventListener("visibilitychange", onVisibility);
    void read(false);
    return () => {
      disposed = true; clearTimer(); sequenceRef.current += 1; readControllerRef.current?.abort(); readControllerRef.current = null;
      refreshRef.current = () => {}; clearPollRef.current = () => {}; document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mode]);

  const applyIntentAction = async (method: "POST" | "DELETE") => {
    if (mode !== "application" || pendingRef.current || document.visibilityState !== "visible") return;
    clearPollRef.current();
    pendingRef.current = true; setPending(true); sequenceRef.current += 1; readControllerRef.current?.abort(); readControllerRef.current = null; activeReadRef.current = false;
    reconcileOnResumeRef.current = false;
    const sequence = sequenceRef.current;
    const expected: "active" | "none" = method === "POST" ? "active" : "none";
    const controller = new AbortController();
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, lobbyRequestTimeoutMs);
    let reconcile = false;
    try {
      const response = await fetch(lobbyPath, {
        method, credentials: "same-origin", cache: "no-store", signal: controller.signal,
        headers: method === "POST" ? { Accept: "application/json", "Content-Type": "application/json" } : { Accept: "application/json" },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      if (sequence !== sequenceRef.current) return;
      if (response.status === 401 || response.status === 403) {
        pollingPausedRef.current = true; retryExpectedRef.current = null; retryDeadlineRef.current = 0; setRetryDeadline(0); setPanel({ status: "restricted" }); return;
      }
      if (response.status === 429 || response.status === 503) {
        const deadline = parseRetryAfterDeadline(response.headers.get("Retry-After"), Date.now());
        retryDeadlineRef.current = deadline; setRetryDeadline(deadline);
        pollingPausedRef.current = false; retryExpectedRef.current = expected;
        setPanel(response.status === 503 ? { status: "uncertain" } : { status: "limited" });
        reconcile = true; return;
      }
      if (response.status === 404) { setPanel({ status: "unavailable" }); return; }
      if (!response.ok) { pollingPausedRef.current = true; setPanel({ status: "error" }); return; }
      const body: unknown = await response.json();
      if (sequence !== sequenceRef.current) return;
      if (!isLobbyResponse(body) || (expected === "active" ? body.intent.status !== "active" : body.intent.status === "active")) {
        pollingPausedRef.current = true; retryExpectedRef.current = expected; setPanel({ status: "uncertain" }); reconcile = true; return;
      }
      pollingPausedRef.current = false; retryExpectedRef.current = null; retryDeadlineRef.current = 0; setRetryDeadline(0); setPanel({ status: "ready", intent: body.intent });
      refreshRef.current(false, lobbyPollIntervalMs);
    } catch {
      if (sequence === sequenceRef.current) {
        pollingPausedRef.current = true; retryExpectedRef.current = expected; setPanel({ status: "uncertain" });
        reconcile = timedOut || !controller.signal.aborted;
      }
    } finally {
      window.clearTimeout(timeout);
      pendingRef.current = false; setPending(false);
      if (sequence === sequenceRef.current && reconcile) {
        if (document.visibilityState === "visible") refreshRef.current(true);
        else reconcileOnResumeRef.current = true;
      }
    }
  };
  if (mode === "read-only") return <Widget title={title(locale, "lobby")}><p className="community-life__empty" role="status">{t.unavailable}</p></Widget>;
  if (mode === "application") {
    const intent = panel.status === "ready" ? panel.intent : undefined;
    const expiry = intent?.expiresAt ? new Intl.DateTimeFormat(locale === "ru" ? "ru-RU" : locale === "uk" ? "uk-UA" : "en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date(intent.expiresAt)) : "";
    const message = panel.status === "loading" ? t.loading : panel.status === "restricted" ? t.restricted
      : panel.status === "unavailable" ? t.unavailable : panel.status === "uncertain" ? t.lobbyUncertain : panel.status === "limited" ? t.lobbyLimited : panel.status === "error" ? t.error
      : intent?.status === "active" ? `${t.lobbyActive} ${expiry}.` : intent?.status === "expired" ? t.lobbyExpired
      : intent?.status === "withdrawn" ? t.lobbyWithdrawn : t.lobbyNone;
    return <Widget title={title(locale, "lobby")}>
      <p className="community-life__empty" role={panel.status === "error" || panel.status === "uncertain" ? "alert" : "status"}>{message}</p>
      {intent?.status === "active" && <button className="button quiet" type="button" disabled={pending} onClick={() => void applyIntentAction("DELETE")}>{pending ? t.loading : t.lobbyWithdraw}</button>}
      {panel.status === "ready" && intent?.status !== "active" && <button className="button primary" type="button" disabled={pending} onClick={() => void applyIntentAction("POST")}>{pending ? t.loading : t.want}</button>}
      {(panel.status === "restricted" || panel.status === "unavailable" || panel.status === "error" || panel.status === "uncertain" || panel.status === "limited") && <button className="button quiet" type="button" disabled={pending || Date.now() < retryDeadline} onClick={() => refreshRef.current(true)}>{t.lobbyRetry}</button>}
      {panel.status === "ready" && <LobbyGroupPanel locale={locale} ownIntentActive={intent?.status === "active"} />}
    </Widget>;
  }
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
  const [events] = useState<CalendarEvent[]>(calendarEvents);
  async function createEvent(input: { title: string; description: string; time: string; audience: string; idempotencyKey: string }): Promise<CalendarCreateResult> {
    return createCalendarEvent(
      { title: input.title, description: input.description, time: input.time, audience: input.audience },
      { idempotencyKey: input.idempotencyKey },
    );
  }
  return <div className="community-life-preview__grid">
    <ChronicleWidget locale={locale} /><CalendarWidget locale={locale} events={events} createAudiences={["synthetic-event-audience"]} onCreate={createEvent} /><AssemblyWidget locale={locale} /><LobbyWidget locale={locale} mode="read-only" />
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
  createAudiences?: CalendarProps["createAudiences"];
  onCreate?: CalendarProps["onCreate"];
  onCreated?: CalendarProps["onCreated"];
  onAccessDenied?: CalendarProps["onAccessDenied"];
};

export function CommunityLifeHomeWidgets({ locale, feed, area, createAudiences, onCreate, onCreated, onAccessDenied }: FeedWidgetProps) {
  const chronicleItems = useMemo(() => (feed.chronicle.items ?? []).map(item => ({
    id: item.key, day: item.date, title: item.event, description: item.description,
  })), [feed.chronicle.items]);
  const assemblyItems = useMemo(() => (feed.assembly.items ?? []).map(item => ({
    id: item.key, title: item.title, summary: item.summary, comments: [...item.discussion],
  })), [feed.assembly.items]);
  switch (area) {
    case "chronicle": {
      return <ChronicleWidget locale={locale} entries={chronicleItems} loadState={feed.chronicle.status} />;
    }
    case "assembly": {
      return <AssemblyWidget locale={locale} threads={assemblyItems} loadState={feed.assembly.status} />;
    }
    case "lobby":
      return <LobbyWidget locale={locale} mode={document.querySelector(".public-preview-banner") ? "read-only" : "application"} />;
    case "upcoming":
    case "calendar": {
      const events = (feed.calendar.items ?? []).map(item => ({
        id: item.key, date: item.date, title: item.title, description: item.description, ...(item.revision ? { revision: item.revision } : {}), time: item.time,
      })).sort((a, b) => a.date.localeCompare(b.date));
      if (area === "upcoming") return <UpcomingEvents locale={locale} events={events} loadState={feed.calendar.status} />;
      return <CalendarWidget locale={locale} events={events} loadState={feed.calendar.status} {...(createAudiences ? { createAudiences } : {})} {...(onCreate ? { onCreate } : {})} {...(onCreated ? { onCreated } : {})} {...(onAccessDenied ? { onAccessDenied } : {})} />;
    }
  }
}
