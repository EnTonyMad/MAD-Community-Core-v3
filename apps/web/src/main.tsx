import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MatchCardResponseDto, MatchListItemDto, MatchListResponseDto, MatchProfileResponseDto, MatchProjectionDto } from "../../../packages/contracts/src/index.js";
import type { CommunityLifeHomeResponseDto } from "../../../packages/contracts/src/community-life-http.js";
import { InfoCell, InfoGrid } from "./info-cell";
import { MatchComposition, MatchParticipantTable, MatchProfileDisplay } from "./roster-profile";
import { isMatchPage, isMetricRatio, isOpaqueCardRef, isOpaqueProjectionContext, isProjection } from "./match-projection";
import { MatchSummary } from "./match-summary";
import { Icon } from "./mad-icon";
import { RosterView } from "./roster-view";
import { HomeView, RadioControl } from "./home";
import { Cs2AnalyticsView } from "./cs2-analytics-view";
import { MadServerView } from "./mad-server-view";
import { ArchiveSummaryPanel } from "./archive-summary";
import { ArchiveCoveragePanel } from "./archive-coverage";
import { CommunityLifeHomeWidgets, type CommunityLifeHomeFeed } from "./community-life/community-life";
import { createCalendarEvent, readCalendarCreationCapability } from "./community-life/community-life-calendar-client";
import { CharterView } from "./community-life/charter-view";
import { MediaView } from "./community-life/media-view";
import { AssemblyView } from "./community-life/assembly-view";
import { ChronicleView } from "./community-life/chronicle-view";
import { AdminPanelControl } from "./community-life/admin-panel";
import { AchievementsView } from "./community-life/achievements-view";
import { PRIMARY_NAVIGATION, analyticsPeriodFromHash, analyticsPeriodHash, isCs2Section, productNestedView, sectionFromHash, wrappedPeriodFromHash, wrappedPeriodHash, type AnalyticsPeriodState, type WrappedPeriod } from "./navigation";
import { ProductSubnavigation } from "./product-subsections";
import { SteamJourneyEntry, type SteamJourneyState } from "./steam-journey-entry";
import { rosterUnavailable } from "./roster-projection";
import { parseRetryAfterDeadline } from "./retry-after";
import { archivePeriodBounds, classifyArchiveMatchDate } from "./archive-period-filter";
import "./style.css";

type Locale = "ru" | "uk" | "en";
const shellCopy: Record<Locale, { skipToContent: string; mainContent: string }> = {
  ru: { skipToContent: "Перейти к основному содержимому", mainContent: "Основное содержимое" },
  uk: { skipToContent: "Перейти до основного вмісту", mainContent: "Основний вміст" },
  en: { skipToContent: "Skip to main content", mainContent: "Main content" },
};
const publicPreviewBannerCopy: Record<Locale, string> = {
  ru: "ПУБЛИЧНЫЙ PREVIEW · MAD 3.0 v0.1 Preview · основа данных · гостевой доступ: только разрешённые публичные данные; административные функции закрыты",
  uk: "Публічний Preview · MAD 3.0 v0.1 Preview · основа даних · гостьовий доступ: лише дозволені публічні дані; адміністративні функції закриті",
  en: "Public Preview · MAD 3.0 v0.1 Preview · data foundation · guest access: approved public data only; administrative features are closed",
};
const HOME_MATCH_AUTO_PAGE_BUDGET = 3;
const localePreferenceKey = "mad.ui.locale";
const archivePeriodPreferenceKey = "mad.archive.period";
type ArchiveOutcomeFilter = "all" | "win" | "draw" | "loss" | "unknown";
type ArchiveListFilters = { map: string; outcome: ArchiveOutcomeFilter; from?: string; to?: string; invalid?: boolean };

function kyivDayAt(instant: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(instant));
  const value = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function archiveListFiltersFor(period: AnalyticsPeriodState, map: string, outcome: ArchiveOutcomeFilter): ArchiveListFilters {
  const bounds = archivePeriodBounds(period);
  if (bounds === undefined) return { map, outcome, invalid: true };
  const range = bounds !== null ? { from: kyivDayAt(bounds.from), to: kyivDayAt(bounds.to) } : {};
  return { map, outcome, ...range };
}
type PersistedArchivePeriod = Exclude<AnalyticsPeriodState["period"], "custom">;
function isPersistedArchivePeriod(value: string | null): value is PersistedArchivePeriod {
  return value === "all" || value === "current-month" || value === "current-year";
}
function readArchivePeriodPreference(): AnalyticsPeriodState {
  try {
    const value = window.localStorage.getItem(archivePeriodPreferenceKey);
    if (isPersistedArchivePeriod(value)) return { period: value, from: "", to: "" };
    if (value !== null) window.localStorage.removeItem(archivePeriodPreferenceKey);
  } catch { /* Storage is optional. */ }
  return { period: "all", from: "", to: "" };
}
function saveArchivePeriodPreference(period: AnalyticsPeriodState["period"]): void {
  try {
    if (period === "all" || period === "current-month" || period === "current-year") {
      window.localStorage.setItem(archivePeriodPreferenceKey, period);
    } else {
      window.localStorage.removeItem(archivePeriodPreferenceKey);
    }
  } catch { /* Storage is optional. */ }
}
function isLocale(value: string | null): value is Locale {
  return value === "ru" || value === "uk" || value === "en";
}
function readLocalePreference(): Locale {
  try {
    const value = window.localStorage.getItem(localePreferenceKey);
    return isLocale(value) ? value : "ru";
  } catch {
    return "ru";
  }
}
function saveLocalePreference(locale: Locale): void {
  try { window.localStorage.setItem(localePreferenceKey, locale); } catch { /* Storage is optional. */ }
}
type Projection = MatchProjectionDto;
type MatchListItem = MatchListItemDto;
type MatchCard = MatchCardResponseDto;
type ListStatus = "loading" | "ready" | "empty" | "error" | "restricted" | "worker-unavailable" | "stale";
type DetailLoad = { status: "loading" | "error" | "ready"; value?: MatchCard };
type ProfileLoad = { status: "loading" | "error" | "ready"; value?: MatchProfileResponseDto };
type ProfileSelection = { cardRef: string; profileRef: string; participantIndex: number; period: "all" | "current-month" | "current-year" | "custom"; scope?: "all" | "historical" | "strict"; from: string; to: string };
type RememberedProfileContext = { selection: ProfileSelection; projectionContext: string };
type ArchiveFindState = { kind: "searching" | "more" | "end" | "found" | "retry-after"; pagesChecked: number; uncertainDates: number; unknownOutcomes: number; unknownMaps: number };
const ARCHIVE_FIND_PAGE_BUDGET = 3;
let archiveListRetryAfterUntil = 0;

const archiveFindCopy = {
  ru: {
    button: "Найти дальше в архиве",
    progress: (checked: number, total: number) => `Проверено следующих страниц: ${checked} из ${total}.`,
    found: "Подходящий матч найден. Карточка раскрыта.",
    more: (checked: number) => `Проверено следующих страниц: ${checked}. Совпадений нет; на более старых разрешённых страницах ещё могут быть совпадения.`,
    end: (checked: number) => `Проверено следующих страниц: ${checked}. Совпадений нет; разрешённых страниц больше нет.`,
    retryAfter: "Сервер временно ограничил чтение. Повторите после указанного срока.",
    uncertainDates: (count: number) => `Неопределённых дат среди проверенных матчей: ${count}.`,
    unknownOutcomes: (count: number) => `Неизвестных исходов, не засчитанных как совпадение: ${count}.`,
    unknownMaps: (count: number) => `Матчей с неизвестной картой, не засчитанных как совпадение: ${count}.`,
  },
  uk: {
    button: "Шукати далі в архіві",
    progress: (checked: number, total: number) => `Перевірено наступних сторінок: ${checked} із ${total}.`,
    found: "Відповідний матч знайдено. Картку розгорнуто.",
    more: (checked: number) => `Перевірено наступних сторінок: ${checked}. Збігів немає; на старіших дозволених сторінках ще можуть бути збіги.`,
    end: (checked: number) => `Перевірено наступних сторінок: ${checked}. Збігів немає; дозволених сторінок більше немає.`,
    retryAfter: "Сервер тимчасово обмежив читання. Повторіть після зазначеного строку.",
    uncertainDates: (count: number) => `Невизначених дат серед перевірених матчів: ${count}.`,
    unknownOutcomes: (count: number) => `Невідомих результатів, не зарахованих як збіг: ${count}.`,
    unknownMaps: (count: number) => `Матчів із невідомою мапою, не зарахованих як збіг: ${count}.`,
  },
  en: {
    button: "Find further in archive",
    progress: (checked: number, total: number) => `Checked next archive pages: ${checked} of ${total}.`,
    found: "A matching match was found. Its card is open.",
    more: (checked: number) => `Checked ${checked} next pages. No match found; older permitted pages may still contain matches.`,
    end: (checked: number) => `Checked ${checked} next pages. No match found; there are no more permitted pages.`,
    retryAfter: "The server temporarily limited reads. Retry after the indicated wait.",
    uncertainDates: (count: number) => `Matches with uncertain dates in checked pages: ${count}.`,
    unknownOutcomes: (count: number) => `Unknown outcomes excluded from the match count: ${count}.`,
    unknownMaps: (count: number) => `Matches with unknown maps excluded from the match count: ${count}.`,
  },
} as const;

function isProfileResponse(value: unknown): value is MatchProfileResponseDto {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const profile = value as Record<string, unknown>;
  const allowed = ["projectionContext", "nickname", "role", "avatar", "history", "membershipHistory", "statistics"];
  if (Object.keys(profile).some(key => !allowed.includes(key)) || !isOpaqueProjectionContext(profile.projectionContext)) return false;
  for (const key of ["nickname", "role", "avatar"]) if (profile[key] !== undefined && profile[key] !== null && typeof profile[key] !== "string") return false;
  if (profile.history !== undefined && (!Array.isArray(profile.history) || profile.history.some(row => !row || typeof row !== "object" || Object.keys(row).some(key => !["cardRef", "date", "result", "map"].includes(key)) || ((row as Record<string, unknown>).cardRef !== undefined && !isOpaqueCardRef((row as Record<string, unknown>).cardRef))))) return false;
  if (profile.membershipHistory !== undefined && profile.membershipHistory !== "unknown" && !Array.isArray(profile.membershipHistory)) return false;
  if (profile.statistics !== undefined) {
    const stats = profile.statistics as Record<string, unknown>;
    if (!stats || typeof stats !== "object" || Object.keys(stats).some(key => !["matches", "wins", "draws", "losses", "kills", "deaths", "assists", "plusMinus", "plusMinusCoverage", "kd", "adr", "headshotPercent", "winPercent", "kast", "rating", "accuracy", "completeness", "wrapped", "sampleCoverage"].includes(key))) return false;
    if (stats.sampleCoverage !== undefined) {
      const sc = stats.sampleCoverage as Record<string, unknown>;
      if (!sc || typeof sc !== "object" || Array.isArray(sc) || !["totalMatches", "killsMatches", "deathsMatches", "assistsMatches", "kdPairedMatches", "kdPairedKills", "kdPairedDeaths", "knownOutcomeMatches", "unknownOutcomeMatches", "observedAdrMatches", "observedHsMatches", "observedKastMatches", "observedRatingMatches", "observedSAccMatches"].every(k => Number.isSafeInteger(sc[k]) && Number(sc[k]) >= 0)) return false;
    }
    if (!["matches", "wins", "draws", "losses"].every(key => Number.isSafeInteger(stats[key]) && Number(stats[key]) >= 0)) return false;
    if (!["complete", "incomplete", "unknown"].includes(String(stats.plusMinusCoverage))) return false;
    if (!["kd", "adr", "headshotPercent", "winPercent", "kast", "accuracy"].every(key => isMetricRatio(stats[key]))) return false;
    if (stats.wrapped !== undefined) {
      const wrapped = stats.wrapped as Record<string, unknown>;
      if (!wrapped || typeof wrapped !== "object" || Array.isArray(wrapped)
        || Object.keys(wrapped).some(key => !["eligibleMatches", "knownOutcomeMatches", "unknownOutcomeMatches", "confirmedOutcomes", "winPercent", "coverage"].includes(key))
        || !["eligibleMatches", "knownOutcomeMatches", "unknownOutcomeMatches"].every(key => Number.isSafeInteger(wrapped[key]) && Number(wrapped[key]) >= 0)) return false;
      const outcomes = wrapped.confirmedOutcomes as Record<string, unknown>;
      if (!outcomes || typeof outcomes !== "object" || Array.isArray(outcomes)
        || Object.keys(outcomes).some(key => !["wins", "draws", "losses"].includes(key))
        || !["wins", "draws", "losses"].every(key => Number.isSafeInteger(outcomes[key]) && Number(outcomes[key]) >= 0)) return false;
      const known = Number(wrapped.knownOutcomeMatches);
      if (Number(wrapped.eligibleMatches) !== known + Number(wrapped.unknownOutcomeMatches)
        || known !== Number(outcomes.wins) + Number(outcomes.draws) + Number(outcomes.losses)
        || wrapped.coverage !== "unknown"
        || (known === 0 ? wrapped.winPercent !== null : typeof wrapped.winPercent !== "number" || !Number.isFinite(wrapped.winPercent) || wrapped.winPercent < 0 || wrapped.winPercent > 100)) return false;
    }
  }
  return true;
}

const copy = {
  ru: { home: "Главная", roster: "Ростер", cs2: "CS2", analytics: "Аналитика", achievements: "Достижения", history: "Хроника", calendar: "Календарь", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧИ", title: "Архив матчей", subtitle: "Архив матчей сообщества", mock: "Синтетическая демонстрация", all: "Список матчей", loading: "Загружаем матчи…", empty: "Матчей пока нет", emptyBody: "Доступные матчи появятся здесь.", error: "Не удалось загрузить данные", profileError: "Не удалось загрузить профиль", retry: "Повторить", restricted: "Список недоступен", restrictedBody: "Не удалось подтвердить доступ к списку матчей.", stale: "Страница списка устарела. Обновите список.", staleNetwork: "Не удалось подтвердить список. Данные скрыты; обновите список.", homeTargetSearchLimited: "Не удалось найти выбранный матч в просмотренных страницах. Архив открыт.", next: "Следующая страница", refresh: "Обновить список", result: "Исход", completeness: "Полнота данных", complete: "Полные данные", partial: "Неполные данные", noData: "Нет данных", win: "Победа", draw: "Ничья", loss: "Поражение", unknownOutcome: "Исход неизвестен", match: "Матч", map: "Карта", date: "Дата", format: "Формат", teams: "Команды", score: "Счёт", concession: "Капитуляция", participant: "Игрок", currentNickname: "Текущий ник MAD", role: "Роль", actions: "Действия", openProfile: "Открыть профиль", profileAction: "Профиль", incompleteCoverage: "неполные", composition: "Состав", compositionUnknown: "Состав не подтверждён", side: "Сторона", participants: "участников", details: "Доступные сведения", show: "Открыть сведения", hide: "Свернуть сведения", noFields: "Нет доступных полей для показа.", profilePeriod: "Период", periodAll: "Всё время", periodMonth: "Текущий месяц · Europe/Kyiv", periodYear: "Текущий год · Europe/Kyiv", periodCustom: "Выбрать даты", from: "С даты", to: "По дату (не включая)", back: "Вернуться к матчу", retryProfile: "Повторить загрузку профиля", historyLabel: "История матчей", membershipHistory: "Периоды членства", present: "по настоящее время", matches: "Матчи", wins: "Победы", draws: "Ничьи", losses: "Поражения", kills: "Убийства", deaths: "Смерти", assists: "Помощь", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Комьюнити", line: "MAD Line", pageCount: (n: number) => `На странице: ${n}`, mapSearch: "Поиск по карте", mapSearchPlaceholder: "Например, Mirage", outcomeFilter: "Исход", outcomeAll: "Все исходы", outcomeUnknown: "Неизвестен", loadedResults: (shown: number, loaded: number) => `Совпадений среди загруженных матчей: ${shown} из ${loaded}`, moreMatchesMayExist: "Фильтр охватывает только загруженные страницы. На следующих страницах могут быть совпадения.", serverFilteredCoverage: "Worker применяет фильтры до пагинации в доступном архиве. Период Europe/Kyiv задан как [от включительно, до не включая); неизвестные и недостаточно точные даты не подставляются. Полное покрытие архива неизвестно.", noLoadedMatches: "Совпадений среди загруженных страниц пока нет.", noFilteredMatches: "В доступном архиве нет совпадений по выбранным фильтрам.", archivePeriod: "Период матчей", periodFrom: "С даты (включительно)", periodTo: "По дату (не включая)", invalidArchivePeriod: "Укажите обе корректные даты периода; дата начала должна быть раньше даты окончания.", dateUncertainCount: (count: number) => `Среди загруженных матчей не включено из-за неизвестной или недостаточно точной даты: ${count}.` },
  uk: { home: "Головна", roster: "Ростер", cs2: "CS2", analytics: "Аналітика", achievements: "Досягнення", history: "Хроніка", calendar: "Календар", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧІ", title: "Архів матчів", subtitle: "Архів матчів спільноти", mock: "Синтетична демонстрація", all: "Список матчів", loading: "Завантажуємо матчі…", empty: "Матчів поки немає", emptyBody: "Доступні матчі з’являться тут.", error: "Не вдалося завантажити дані", profileError: "Не вдалося завантажити профіль", retry: "Повторити", restricted: "Список недоступний", restrictedBody: "Не вдалося підтвердити доступ до списку матчів.", stale: "Сторінка списку застаріла. Оновіть список.", staleNetwork: "Не вдалося підтвердити список. Дані приховано; оновіть список.", homeTargetSearchLimited: "Не вдалося знайти вибраний матч на переглянутих сторінках. Архів відкрито.", next: "Наступна сторінка", refresh: "Оновити список", result: "Результат", completeness: "Повнота даних", complete: "Повні дані", partial: "Неповні дані", noData: "Немає даних", win: "Перемога", draw: "Нічия", loss: "Поразка", unknownOutcome: "Результат невідомий", match: "Матч", map: "Мапа", date: "Дата", format: "Формат", teams: "Команди", score: "Рахунок", concession: "Капітуляція", participant: "Гравець", currentNickname: "Поточний нік MAD", role: "Роль", actions: "Дії", openProfile: "Відкрити профіль", profileAction: "Профіль", incompleteCoverage: "неповні", composition: "Склад", compositionUnknown: "Склад не підтверджено", side: "Сторона", participants: "учасників", details: "Доступні відомості", show: "Відкрити відомості", hide: "Згорнути відомості", noFields: "Немає доступних полів для показу.", profilePeriod: "Період", periodAll: "Увесь час", periodMonth: "Поточний місяць · Europe/Kyiv", periodYear: "Поточний рік · Europe/Kyiv", periodCustom: "Обрати дати", from: "Від дати", to: "До дати (не включно)", back: "Повернутися до матчу", retryProfile: "Повторити завантаження профілю", historyLabel: "Історія матчів", membershipHistory: "Періоди членства", present: "до сьогодні", matches: "Матчі", wins: "Перемоги", draws: "Нічиї", losses: "Поразки", kills: "Убивства", deaths: "Смерті", assists: "Асисти", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Спільнота", line: "MAD Line", pageCount: (n: number) => `На сторінці: ${n}`, mapSearch: "Пошук за мапою", mapSearchPlaceholder: "Наприклад, Mirage", outcomeFilter: "Результат", outcomeAll: "Усі результати", outcomeUnknown: "Невідомий", loadedResults: (shown: number, loaded: number) => `Збігів серед завантажених матчів: ${shown} із ${loaded}`, moreMatchesMayExist: "Фільтр охоплює лише завантажені сторінки. На наступних сторінках можуть бути збіги.", serverFilteredCoverage: "Worker застосовує фільтри до пагінації в доступному архіві. Період Europe/Kyiv задано як [від включно, до не включаючи); невідомі й недостатньо точні дати не підставляються. Повне охоплення архіву невідоме.", noLoadedMatches: "Збігів серед завантажених сторінок поки немає.", noFilteredMatches: "У доступному архіві немає збігів за вибраними фільтрами.", archivePeriod: "Період матчів", periodFrom: "Від дати (включно)", periodTo: "До дати (не включаючи)", invalidArchivePeriod: "Укажіть обидві коректні дати періоду; дата початку має бути раніше дати завершення.", dateUncertainCount: (count: number) => `Серед завантажених матчів не включено через невідому або недостатньо точну дату: ${count}.` },
  en: { home: "Home", roster: "Roster", cs2: "CS2", analytics: "Analytics", achievements: "Achievements", history: "Chronicle", calendar: "Calendar", assembly: "MAD Assembly", eyebrow: "CS2 / MATCHES", title: "Match archive", subtitle: "Community match archive", mock: "Synthetic demo", all: "Match list", loading: "Loading matches…", empty: "No matches yet", emptyBody: "Available matches will appear here.", error: "Could not load data", profileError: "Could not load profile", retry: "Try again", restricted: "List unavailable", restrictedBody: "Could not confirm access to the match list.", stale: "The list page is stale. Refresh the list.", staleNetwork: "Could not verify the list. Data is hidden; refresh the list.", homeTargetSearchLimited: "The selected match was not found in the pages checked. The archive remains open.", next: "Next page", refresh: "Refresh list", result: "Outcome", completeness: "Data completeness", complete: "Complete data", partial: "Incomplete data", noData: "No data", win: "Win", draw: "Draw", loss: "Loss", unknownOutcome: "Outcome unknown", match: "Match", map: "Map", date: "Date", format: "Format", teams: "Teams", score: "Score", concession: "Concession", participant: "Player", currentNickname: "Current MAD nickname", role: "Role", actions: "Actions", openProfile: "Open profile", profileAction: "Profile", incompleteCoverage: "incomplete", composition: "Composition", compositionUnknown: "Line-up not confirmed", side: "Side", participants: "participants", details: "Available information", show: "Open information", hide: "Hide information", noFields: "No fields are available to display.", profilePeriod: "Period", periodAll: "All time", periodMonth: "Current month · Europe/Kyiv", periodYear: "Current year · Europe/Kyiv", periodCustom: "Choose dates", from: "From date", to: "To date (exclusive)", back: "Back to match", retryProfile: "Retry profile read", historyLabel: "Match history", membershipHistory: "Membership periods", present: "current", matches: "Matches", wins: "Wins", draws: "Draws", losses: "Losses", kills: "Kills", deaths: "Deaths", assists: "Assists", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Community", line: "MAD Line", pageCount: (n: number) => `On this page: ${n}`, mapSearch: "Search map", mapSearchPlaceholder: "For example, Mirage", outcomeFilter: "Outcome", outcomeAll: "All outcomes", outcomeUnknown: "Unknown", loadedResults: (shown: number, loaded: number) => `Matches among loaded records: ${shown} of ${loaded}`, moreMatchesMayExist: "The filter covers loaded pages only. More matches may appear on later pages.", serverFilteredCoverage: "The Worker applies filters before pagination in the available archive. Europe/Kyiv periods use [from inclusive, to exclusive); unknown and imprecise dates are not guessed. Full archive coverage is unknown.", noLoadedMatches: "No matches among the pages loaded so far.", noFilteredMatches: "No matches for these filters in the available archive.", archivePeriod: "Match period", periodFrom: "From date (inclusive)", periodTo: "To date (exclusive)", invalidArchivePeriod: "Enter both valid dates; the start date must be before the end date.", dateUncertainCount: (count: number) => `Among loaded matches, not included because the date is unknown or too imprecise: ${count}.` },
};
const homeTargetOutsideFilterCopy: Record<Locale, string> = {
  ru: "Выбранный матч открыт из карточки на Главной и не входит в текущий фильтр.",
  uk: "Вибраний матч відкрито з картки на Головній; він не входить до поточного фільтра.",
  en: "The selected match was opened from Home and is outside the current filter.",
};
const directMatchOutsideFilterCopy: Record<Locale, string> = {
  ru: "Выбранный матч открыт отдельно; он не входит в текущий список результатов.",
  uk: "Вибраний матч відкрито окремо; він не входить до поточного списку результатів.",
  en: "The selected match is open separately; it is outside the current results list.",
};
type TextKey = Exclude<keyof typeof copy.ru, "pageCount" | "loadedResults" | "dateUncertainCount">;

function CommunityLifeRoute({ title, locale, children }: { title: string; locale: Locale; children: React.ReactNode }) {
  const root = typeof document !== "undefined" ? document.getElementById("root") : null;
  const isPublicPreview = root?.dataset.roster === "public";
  const isSynthetic = root?.dataset.synthetic === "true" || root?.dataset.mock === "true";
  const badge = isPublicPreview
    ? (locale === "en" ? "Guest mode · restricted" : locale === "uk" ? "Гостьовий режим · доступ обмежено" : "Гостевой режим · доступ ограничен")
    : (locale === "en" ? "Synthetic local view" : locale === "uk" ? "Синтетичний локальний перегляд" : "Синтетический локальный просмотр");
  return <section className="community-life-route" aria-labelledby="community-life-heading">
    <div className="page-heading"><h1 id="community-life-heading">{title}</h1>{(isPublicPreview || isSynthetic) && <span className="demo-badge"><span className="demo-dot" />{badge}</span>}</div>
    {children}
  </section>;
}

const loadingCommunityLifeFeed = (): CommunityLifeHomeFeed => ({
  chronicle: { status: "loading" }, calendar: { status: "loading" },
  assembly: { status: "loading" }, lobby: { status: "loading" },
});
const failedCommunityLifeFeed = (status: "error" | "restricted"): CommunityLifeHomeFeed => ({
  chronicle: { status }, calendar: { status }, assembly: { status }, lobby: { status },
});
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) => Object.keys(value).length === keys.length && keys.every(key => key in value);
function isLocalizedText(value: unknown): boolean {
  return isRecord(value) && hasExactKeys(value, ["ru", "uk", "en"]) && ["ru", "uk", "en"].every(key => typeof value[key] === "string" && (value[key] as string).length <= 240);
}
function isCommunityLifeArea<T>(value: unknown, validateItem: (item: unknown) => boolean): boolean {
  if (!isRecord(value) || !["ready", "empty", "restricted", "error"].includes(String(value.status))) return false;
  if (value.status === "ready" || value.status === "empty") {
    return Array.isArray(value.items) && value.items.every(validateItem)
      && (value.status !== "ready" || value.items.length > 0)
      && (value.status !== "empty" || value.items.length === 0)
      && hasExactKeys(value, ["status", "items"]);
  }
  return !("items" in value) && hasExactKeys(value, ["status"]);
}
function isCommunityLifeFeed(value: unknown): value is CommunityLifeHomeResponseDto {
  if (!isRecord(value) || !hasExactKeys(value, ["chronicle", "calendar", "assembly", "lobby"])) return false;
  const chronicle = (item: unknown) => isRecord(item) && hasExactKeys(item, ["key", "date", "event", "description"])
    && typeof item.key === "string" && /^synthetic-[a-z0-9-]{1,80}$/.test(item.key)
    && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
    && isLocalizedText(item.event) && isLocalizedText(item.description);
  const calendar = (item: unknown) => isRecord(item)
    && (hasExactKeys(item, ["key", "date", "title", "description", "time"])
      || hasExactKeys(item, ["key", "date", "title", "description", "revision", "time"]))
    && typeof item.key === "string" && /^(?:calendar|synthetic)-[a-z0-9-]{1,80}$/.test(item.key)
    && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
    && (item.revision === undefined || typeof item.revision === "string" && /^(?:synthetic-)?r[1-9][0-9]*$/.test(item.revision))
    && isLocalizedText(item.title) && isLocalizedText(item.description) && isRecord(item.time)
    && (item.time.status === "unknown" ? hasExactKeys(item.time, ["status"]) : item.time.status === "confirmed" && hasExactKeys(item.time, ["status", "value"]) && typeof item.time.value === "string" && item.time.value.length <= 40);
  const assembly = (item: unknown) => isRecord(item) && hasExactKeys(item, ["key", "title", "summary", "discussion"])
    && typeof item.key === "string" && /^synthetic-[a-z0-9-]{1,80}$/.test(item.key)
    && isLocalizedText(item.title) && isLocalizedText(item.summary) && Array.isArray(item.discussion) && item.discussion.every(isLocalizedText);
  return isCommunityLifeArea(value.chronicle, chronicle) && isCommunityLifeArea(value.calendar, calendar)
    && isCommunityLifeArea(value.assembly, assembly) && isRecord(value.lobby)
    && hasExactKeys(value.lobby, ["status"]) && ["unavailable", "restricted", "error"].includes(String(value.lobby.status));
}
const isPublicReadOnlyPreview = () => typeof document !== "undefined" && !!document.querySelector(".public-preview-banner");
const COMMUNITY_LIFE_POLL_INTERVAL_MS = 5000;
let communityLifeRetryAfterUntil = 0;
function useCommunityLifeFeed() {
  const [feed, setFeed] = useState<CommunityLifeHomeFeed>(() => isPublicReadOnlyPreview() ? failedCommunityLifeFeed("restricted") : loadingCommunityLifeFeed());
  const [refreshing, setRefreshing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const lastResolvedFeed = useRef<CommunityLifeHomeFeed | null>(null);
  const refreshingRef = useRef(false);
  useEffect(() => {
    if (isPublicReadOnlyPreview()) {
      const restricted = failedCommunityLifeFeed("restricted");
      lastResolvedFeed.current = restricted;
      setFeed(restricted);
      setRefreshing(false);
      refreshingRef.current = false;
      return;
    }
    let disposed = false;
    let sequence = 0;
    let timer: number | undefined;
    let accessDenied = false;
    let pauseAfter503 = false;
    let wasHidden = document.visibilityState !== "visible";
    let controller: AbortController | null = null;
    const scheduleNext = (delayMs: number) => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      if (disposed || document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        timer = undefined;
        void load();
      }, Math.min(Math.max(COMMUNITY_LIFE_POLL_INTERVAL_MS, delayMs), 2_147_483_647));
    };
    const load = async () => {
      if (disposed || pauseAfter503 || document.visibilityState !== "visible" || refreshingRef.current) return;
      const deferredMs = communityLifeRetryAfterUntil - Date.now();
      if (deferredMs > 0) { scheduleNext(deferredMs); return; }
      refreshingRef.current = true;
      setRefreshing(true);
      accessDenied = false;
      controller?.abort();
      const request = new AbortController();
      controller = request;
      const current = ++sequence;
      // Keep the last server-confirmed projection while a background read is pending.
      if (lastResolvedFeed.current === null) setFeed(loadingCommunityLifeFeed());
      try {
        const response = await fetch("/api/community-life/home", { method: "GET", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal: request.signal });
        if (disposed || request.signal.aborted || current !== sequence) return;
        const retryAfter = response.headers.get("Retry-After");
        communityLifeRetryAfterUntil = response.status === 429 || (response.status === 503 && retryAfter !== null)
          ? parseRetryAfterDeadline(retryAfter, Date.now())
          : 0;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            accessDenied = true;
            const restricted = failedCommunityLifeFeed("restricted");
            lastResolvedFeed.current = restricted;
            setFeed(restricted);
          } else if (response.status === 503) {
            // A temporary unavailable response must not drive an endless background read loop.
            // Keep protected data hidden until a new, explicit retry confirms access.
            pauseAfter503 = true;
            const failed = failedCommunityLifeFeed("error");
            lastResolvedFeed.current = failed;
            setFeed(failed);
          } else if (response.status === 408 || response.status === 429 || response.status >= 500) {
            if (lastResolvedFeed.current === null) {
              const failed = failedCommunityLifeFeed("error");
              lastResolvedFeed.current = failed;
              setFeed(failed);
            }
          } else {
            const failed = failedCommunityLifeFeed("error");
            lastResolvedFeed.current = failed;
            setFeed(failed);
          }
        } else {
          let body: unknown;
          try { body = await response.json(); }
          catch {
            if (disposed || request.signal.aborted || current !== sequence) return;
            const failed = failedCommunityLifeFeed("error");
            lastResolvedFeed.current = failed;
            setFeed(failed);
            return;
          }
          // Recheck after body parsing: an aborted/late response must not restore protected fields.
          if (disposed || request.signal.aborted || current !== sequence) return;
          if (!isCommunityLifeFeed(body)) {
            const failed = failedCommunityLifeFeed("error");
            lastResolvedFeed.current = failed;
            setFeed(failed);
          } else {
            const resolved = { chronicle: body.chronicle, calendar: body.calendar, assembly: body.assembly, lobby: body.lobby };
            lastResolvedFeed.current = resolved;
            setFeed(resolved);
          }
        }
      } catch {
        if (!disposed && !request.signal.aborted && current === sequence && lastResolvedFeed.current === null) {
          const failed = failedCommunityLifeFeed("error");
          lastResolvedFeed.current = failed;
          setFeed(failed);
        }
      } finally {
        if (!disposed && current === sequence) {
          refreshingRef.current = false;
          setRefreshing(false);
          if (!accessDenied && !pauseAfter503 && document.visibilityState === "visible") {
            scheduleNext(Math.max(COMMUNITY_LIFE_POLL_INTERVAL_MS, communityLifeRetryAfterUntil - Date.now()));
          }
        }
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
        sequence++;
        controller?.abort();
        refreshingRef.current = false;
        setRefreshing(false);
        return;
      }
      if (wasHidden) { wasHidden = false; void load(); }
    };
    const onFocus = () => {
      if (document.visibilityState === "visible" && wasHidden) { wasHidden = false; void load(); }
    };
    if (!wasHidden) void load();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    return () => {
      disposed = true;
      sequence++;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      refreshingRef.current = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
    };
  }, [attempt]);
  return { feed, refreshing, retry: () => { if (!refreshingRef.current) setAttempt(value => value + 1); } };
}
function CommunityLifeRetry({ feed, locale, onRetry, refreshing }: { feed: CommunityLifeHomeFeed; locale: Locale; onRetry: () => void; refreshing: boolean }) {
  if (isPublicReadOnlyPreview()) return null;
  const needsRetry = Object.values(feed).some(area => area.status === "error" || area.status === "restricted");
  if (!needsRetry) return null;
  return <button className="button quiet" type="button" disabled={refreshing} onClick={onRetry}>{locale === "en" ? "Retry Community Life" : locale === "uk" ? "Повторити завантаження" : "Повторить загрузку"}</button>;
}
function HomeConnectedView({ locale, onOpenMatch, onOpenAnniversary, onOpenProfile }: { locale: Locale; onOpenMatch: (cardRef: string) => void; onOpenAnniversary: (entryId: string) => void; onOpenProfile: (profileRef: string) => void }) {
  const { feed, retry, refreshing } = useCommunityLifeFeed();
  return <>
    <HomeView locale={locale} feed={feed}
      retry={<CommunityLifeRetry feed={feed} locale={locale} onRetry={retry} refreshing={refreshing} />} onOpenMatch={onOpenMatch} onOpenAnniversary={onOpenAnniversary} onOpenProfile={onOpenProfile} />
  </>;
}
function CommunityLifeFeedView({ locale, area }: { locale: Locale; area: "chronicle" | "calendar" | "assembly" }) {
  const { feed, retry, refreshing } = useCommunityLifeFeed();
  const [createAudiences, setCreateAudiences] = useState<readonly string[]>([]);
  const capabilitySequence = useRef(0);
  const publicPreview = typeof document !== "undefined" && !!document.querySelector(".public-preview-banner");

  const refreshCreationCapability = React.useCallback(async () => {
    if (area !== "calendar" || publicPreview) {
      setCreateAudiences([]);
      return;
    }
    const sequence = ++capabilitySequence.current;
    const capability = await readCalendarCreationCapability();
    if (sequence !== capabilitySequence.current) return;
    if (capability.status === "ready") {
      setCreateAudiences(capability.audiences);
    } else {
      setCreateAudiences([]);
    }
  }, [area, publicPreview]);

  useEffect(() => {
    if (area !== "calendar" || publicPreview || feed.calendar.status === "restricted") {
      capabilitySequence.current++;
      setCreateAudiences([]);
      return;
    }
    if (feed.calendar.status !== "ready" && feed.calendar.status !== "empty") return;
    void refreshCreationCapability();
  }, [area, publicPreview, feed.calendar.status, refreshCreationCapability]);

  useEffect(() => {
    if (area !== "calendar" || publicPreview) return;
    let active = document.visibilityState === "visible";
    let queued = false;
    let timer: number | undefined;
    const revalidate = () => {
      if (document.visibilityState !== "visible") { active = false; return; }
      if (active) return;
      active = true;
      if (queued) return;
      queued = true;
      timer = window.setTimeout(() => { queued = false; if (active) void refreshCreationCapability(); }, 0);
    };
    const onBlur = () => { active = false; };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", revalidate);
    document.addEventListener("visibilitychange", revalidate);
    return () => { if (timer !== undefined) window.clearTimeout(timer); window.removeEventListener("blur", onBlur); window.removeEventListener("focus", revalidate); document.removeEventListener("visibilitychange", revalidate); };
  }, [area, publicPreview, refreshCreationCapability]);

  const handleRetry = React.useCallback(() => {
    retry();
    if (area === "calendar" && !publicPreview) void refreshCreationCapability();
  }, [area, publicPreview, retry, refreshCreationCapability]);

  const handleAccessDenied = React.useCallback(() => {
    capabilitySequence.current++;
    setCreateAudiences([]);
    retry();
  }, [retry]);

  const handleCreate = React.useCallback(async (input: { title: string; description: string; time: string; audience: string; idempotencyKey: string }) => {
    const result = await createCalendarEvent(
      { title: input.title, description: input.description, time: input.time, audience: input.audience },
      { idempotencyKey: input.idempotencyKey },
    );
    if (result.status === "denied" || result.status === "unauthenticated") {
      capabilitySequence.current++;
      setCreateAudiences([]);
    }
    return result;
  }, []);

  const canOfferCreate = area === "calendar" && !publicPreview
    && (feed.calendar.status === "ready" || feed.calendar.status === "empty")
    && createAudiences.length > 0;

  // Calendar creation and edits are offered only with server-owned capability/revision;
  // the Worker independently rechecks organizer rights, audience policy, and current revision.
  return <>
    <CommunityLifeHomeWidgets
      locale={locale}
      feed={feed}
      area={area}
      {...(canOfferCreate ? { createAudiences, onCreate: handleCreate, onCreated: retry } : {})}
      onAccessDenied={handleAccessDenied}
    />
    <CommunityLifeRetry feed={feed} locale={locale} onRetry={handleRetry} refreshing={refreshing} />
  </>;
}

function App() {
  const [locale, setLocale] = useState<Locale>(readLocalePreference);
  useEffect(() => {
    const banner = document.querySelector<HTMLElement>(".public-preview-banner");
    if (!banner) return;
    banner.textContent = publicPreviewBannerCopy[locale];
    banner.lang = locale;
  }, [locale]);
  const [hash, setHash] = useState(() => window.location.hash);
  const section = sectionFromHash(hash);
  const nestedView = productNestedView(hash, section);
  const [wrappedPeriod, setWrappedPeriod] = useState<WrappedPeriod>(() => wrappedPeriodFromHash(window.location.hash));
  const [chronicleYearFilter, setChronicleYearFilter] = useState("all");
  const [chronicleSearch, setChronicleSearch] = useState("");
  const [homeChronicleTargetId, setHomeChronicleTargetId] = useState<string | null>(null);
  const [homeProfileTargetRef, setHomeProfileTargetRef] = useState<string | null>(null);
  const clearHomeChronicleTarget = React.useCallback(() => setHomeChronicleTargetId(null), []);
  const [status, setStatus] = useState<ListStatus>("loading");
  const [items, setItems] = useState<MatchListItem[]>([]);
  const [archiveMapSearch, setArchiveMapSearch] = useState("");
  const [archiveOutcomeFilter, setArchiveOutcomeFilter] = useState<ArchiveOutcomeFilter>("all");
  const [archivePeriod, setArchivePeriod] = useState<AnalyticsPeriodState>(readArchivePeriodPreference);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const expandedAcrossSections = useRef<string | null>(null);
  const pendingProfileMatchRef = useRef<string | null>(null);
  const homeTargetCardRef = useRef<string | null>(null);
  const homeTargetPagesRemaining = useRef(0);
  const [homeTargetSearchLimited, setHomeTargetSearchLimited] = useState(false);
  const [homeSelectedCardRef, setHomeSelectedCardRef] = useState<string | null>(null);
  const [homeSelectedProjection, setHomeSelectedProjection] = useState<MatchListItem | null>(null);
  const homeSelectedProjectionRef = useRef<MatchListItem | null>(null);
  const [analyticsFilter, setAnalyticsFilter] = useState<AnalyticsPeriodState>(() => analyticsPeriodFromHash(window.location.hash));
  const analyticsPeriod = analyticsFilter.period;
  const analyticsFrom = analyticsFilter.from;
  const analyticsTo = analyticsFilter.to;
  const [details, setDetails] = useState<Record<string, DetailLoad>>({});
  const [profileSelection, setProfileSelection] = useState<ProfileSelection | null>(null);
  const [profileLoad, setProfileLoad] = useState<ProfileLoad | null>(null);
  const rememberedProfileContext = useRef<RememberedProfileContext | null>(null);
  const retryProfileRestore = useRef<RememberedProfileContext | null>(null);
  const focusRememberedProfile = useRef(false);
  const [listMessage, setListMessage] = useState<"stale-cursor" | "network" | "retry-after" | null>(null);
  const [archiveFindState, setArchiveFindState] = useState<ArchiveFindState | null>(null);
  const [listRetryDeadline, setListRetryDeadline] = useState(archiveListRetryAfterUntil);
  const t = useMemo(() => copy[locale], [locale]);
  const normalizedMapSearch = archiveMapSearch.trim().toLocaleLowerCase();
  const archiveBounds = useMemo(() => archivePeriodBounds(archivePeriod), [archivePeriod]);
  const archivePeriodInvalid = archivePeriod.period === "custom" && archiveBounds === undefined;
  const filteredItems = useMemo(() => items.filter(item => {
    if (archiveBounds === undefined || classifyArchiveMatchDate(item.matchDate, archiveBounds) !== "inside") return false;
    if (normalizedMapSearch && !(item.map?.status === "confirmed" && item.map.name.toLocaleLowerCase().includes(normalizedMapSearch))) return false;
    return archiveOutcomeFilter === "all" || item.result === archiveOutcomeFilter;
  }), [items, archiveBounds, normalizedMapSearch, archiveOutcomeFilter]);
  const homeSelectedItem = homeSelectedCardRef ? (homeSelectedProjection?.cardRef === homeSelectedCardRef ? homeSelectedProjection : items.find(item => item.cardRef === homeSelectedCardRef)) : undefined;
  const homeSelectedOutsideFilter = Boolean(homeSelectedItem && !filteredItems.some(item => item.cardRef === homeSelectedItem.cardRef));
  const visibleItems = homeSelectedItem && homeSelectedOutsideFilter ? [homeSelectedItem, ...filteredItems] : filteredItems;
  const dateUncertainCount = archiveBounds && archiveBounds !== undefined
    ? items.filter(item => classifyArchiveMatchDate(item.matchDate, archiveBounds) === "uncertain").length
    : 0;
  const archiveFilterActive = normalizedMapSearch.length > 0 || archiveOutcomeFilter !== "all" || archivePeriod.period !== "all";
  const serverDateRangeActive = archiveBounds !== null && archiveBounds !== undefined && !archivePeriodInvalid;
  const serverArchiveFilterActive = normalizedMapSearch.length > 0 || archiveOutcomeFilter !== "all" || serverDateRangeActive;
  const mobileNavToggleRef = useRef<HTMLButtonElement>(null);
  const mainContentRef = useRef<HTMLElement>(null);
  const pendingMainFocus = useRef<ReturnType<typeof sectionFromHash> | null>(null);
  const focusMainContent = () => {
    const main = mainContentRef.current;
    if (!main) return;
    main.tabIndex = -1;
    main.focus({ preventScroll: true });
  };
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const accessEpoch = useRef(0);
  const listSequence = useRef(0);
  const listAbort = useRef<AbortController | null>(null);
  const detailAborts = useRef(new Map<string, AbortController>());
  const profileAbort = useRef<AbortController | null>(null);
  const profileSequence = useRef(0);
  const projectionContext = useRef<string | null>(null);
  const archiveFindSequence = useRef(0);
  const archiveFindActive = useRef(false);
  const archiveFindFocusCard = useRef<string | null>(null);
  const archiveFindUncertainty = useRef({ dates: 0, outcomes: 0, maps: 0 });
  const cancelArchiveFind = () => {
    archiveFindSequence.current++;
    if (archiveFindActive.current) {
      archiveFindActive.current = false;
      listSequence.current++;
      listAbort.current?.abort();
      setPageLoading(false);
    }
    archiveFindFocusCard.current = null;
    archiveFindUncertainty.current = { dates: 0, outcomes: 0, maps: 0 };
    setArchiveFindState(null);
  };
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => { saveArchivePeriodPreference(archivePeriod.period); }, [archivePeriod.period]);
  useEffect(() => {
    if (!listRetryDeadline) return;
    let timer: number | undefined;
    const update = () => {
      const remaining = listRetryDeadline - Date.now();
      if (remaining <= 0) {
        archiveListRetryAfterUntil = 0;
        setListRetryDeadline(0);
        setListMessage(current => current === "retry-after" ? "network" : current);
        return;
      }
      timer = window.setTimeout(update, Math.min(remaining, 2_147_000_000));
    };
    update();
    return () => { if (timer !== undefined) window.clearTimeout(timer); };
  }, [listRetryDeadline]);
  useEffect(() => {
    const stopHiddenSearch = () => { if (document.visibilityState === "hidden" && archiveFindActive.current) cancelArchiveFind(); };
    document.addEventListener("visibilitychange", stopHiddenSearch);
    return () => document.removeEventListener("visibilitychange", stopHiddenSearch);
  }, []);
  useEffect(() => {
    const syncSection = () => {
      setMobileNavOpen(false);
      setHash(window.location.hash);
      setAnalyticsFilter(analyticsPeriodFromHash(window.location.hash));
      setWrappedPeriod(wrappedPeriodFromHash(window.location.hash));
    };
    window.addEventListener("hashchange", syncSection);
    window.addEventListener("popstate", syncSection);
    return () => { window.removeEventListener("hashchange", syncSection); window.removeEventListener("popstate", syncSection); };
  }, []);
  useEffect(() => {
    if (pendingMainFocus.current !== section) return;
    pendingMainFocus.current = null;
    focusMainContent();
  }, [section]);
  useEffect(() => {
    if (section !== "history") setHomeChronicleTargetId(null);
  }, [section]);
  useEffect(() => {
    if (section !== "home" && section !== "roster") setHomeProfileTargetRef(null);
  }, [section]);

  const updateAnalyticsFilter = (filter: AnalyticsPeriodState) => {
    setAnalyticsFilter(filter);
    if (window.location.hash.split("?", 1)[0] !== "#analytics") return;
    const nextHash = analyticsPeriodHash(filter);
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${nextHash}`);
  };

  const updateWrappedPeriod = (value: WrappedPeriod) => {
    const nextHash = wrappedPeriodHash(value);
    window.history.pushState(window.history.state, "", `${window.location.pathname}${window.location.search}${nextHash}`);
    setHash(nextHash);
    setWrappedPeriod(value);
  };

  const clearHomeSelectedCard = () => { homeSelectedProjectionRef.current = null; setHomeSelectedProjection(null); setHomeSelectedCardRef(null); };

  const discardProtectedData = (nextStatus: ListStatus = "restricted") => {
    cancelArchiveFind();
    homeTargetCardRef.current = null;
    homeTargetPagesRemaining.current = 0;
    clearHomeSelectedCard();
    setHomeTargetSearchLimited(false);
    expandedAcrossSections.current = null;
    pendingProfileMatchRef.current = null;
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    rememberedProfileContext.current = null; focusRememberedProfile.current = false;
    retryProfileRestore.current = null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null); setPageLoading(false); setListMessage(null); setStatus(nextStatus);
  };

  const discardProtectedDataAfterListFailure = (message: "stale-cursor" | "network", retryContext: RememberedProfileContext | null = null) => {
    cancelArchiveFind();
    homeTargetCardRef.current = null;
    homeTargetPagesRemaining.current = 0;
    clearHomeSelectedCard();
    setHomeTargetSearchLimited(false);
    expandedAcrossSections.current = null;
    pendingProfileMatchRef.current = null;
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    rememberedProfileContext.current = null; focusRememberedProfile.current = false;
    retryProfileRestore.current = message === "network" ? retryContext : null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null);
    setNextCursor(null); setPageLoading(false); setListMessage(message); setStatus("stale");
  };

  const restartForChangedProjection = () => {
    cancelArchiveFind();
    homeTargetCardRef.current = null;
    homeTargetPagesRemaining.current = 0;
    clearHomeSelectedCard();
    setHomeTargetSearchLimited(false);
    expandedAcrossSections.current = null;
    pendingProfileMatchRef.current = null;
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    rememberedProfileContext.current = null; focusRememberedProfile.current = false;
    retryProfileRestore.current = null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null); setPageLoading(false); setListMessage(null); setStatus("loading");
    void loadList(null);
  };

  const loadList = async (
    cursor: string | null = null,
    preserveExpanded = false,
    filterOverride?: ArchiveListFilters,
  ): Promise<MatchListResponseDto | null> => {
    const filters = filterOverride ?? archiveListFiltersFor(archivePeriod, normalizedMapSearch, archiveOutcomeFilter);
    if (filters.invalid) {
      listSequence.current += 1; listAbort.current?.abort(); listAbort.current = null;
      for (const detailController of detailAborts.current.values()) detailController.abort();
      detailAborts.current.clear(); profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
      projectionContext.current = null;
      clearHomeSelectedCard();
      setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null);
      setPageLoading(false); setListMessage(null); setStatus("ready");
      return null;
    }
    if (archiveListRetryAfterUntil > Date.now()) {
      setListRetryDeadline(archiveListRetryAfterUntil);
      setListMessage("retry-after");
      if (cursor === null && items.length === 0) setStatus("stale");
      setPageLoading(false);
      return null;
    }
    const sequence = ++listSequence.current;
    const epoch = accessEpoch.current;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    if (cursor === null) {
      setStatus("loading"); setListMessage(null); setNextCursor(null);
      for (const detailController of detailAborts.current.values()) detailController.abort();
      detailAborts.current.clear(); profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null); setDetails({}); if (!preserveExpanded) setExpanded(null);
    } else setPageLoading(true);
    try {
      const query = new URLSearchParams({ limit: "10" });
      if (cursor !== null) query.set("cursor", cursor);
      const requestFilters: ArchiveListFilters = homeTargetCardRef.current ? { map: "", outcome: "all" } : filters;
      if (requestFilters.map.trim()) query.set("map", requestFilters.map.trim().toLowerCase());
      if (requestFilters.outcome !== "all") query.set("outcome", requestFilters.outcome);
      if (requestFilters.from && requestFilters.to) { query.set("from", requestFilters.from); query.set("to", requestFilters.to); }
      const response = await fetch(`/api/matches?${query}`, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      const isCurrent = () => epoch === accessEpoch.current && sequence === listSequence.current && listAbort.current === controller && !controller.signal.aborted;
      if (!isCurrent()) return null;
      if ((response.status === 429 || response.status === 503) && response.headers.get("Retry-After") !== null) {
        archiveListRetryAfterUntil = parseRetryAfterDeadline(response.headers.get("Retry-After"), Date.now());
        setListRetryDeadline(archiveListRetryAfterUntil);
      }
      const body = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!isCurrent()) return null;
      if (response.status === 401 || response.status === 403 || body?.error === "restricted") { discardProtectedData("restricted"); return null; }
      if (response.status === 503 && body?.error === "service_unavailable") { discardProtectedData("worker-unavailable"); return null; }
      if ((response.status === 400 && body?.error === "invalid_cursor") || (response.status === 409 && body?.error === "stale_cursor")) {
        discardProtectedDataAfterListFailure("stale-cursor"); return null;
      }
      if (!response.ok) throw new Error("read-failed");
      if (!isMatchPage(body)) throw new Error("invalid-response");
      const page = body;
      if (cursor !== null && projectionContext.current !== page.projectionContext) { restartForChangedProjection(); return null; }
      if (!isCurrent()) return null;
      const remembered = rememberedProfileContext.current;
      if (cursor === null && remembered && remembered.projectionContext !== page.projectionContext) {
        rememberedProfileContext.current = null;
        focusRememberedProfile.current = false;
        homeTargetCardRef.current = null;
        homeTargetPagesRemaining.current = 0;
        clearHomeSelectedCard();
        expandedAcrossSections.current = null;
        pendingProfileMatchRef.current = null;
        setHomeTargetSearchLimited(false);
      }
      setItems(previous => cursor === null
        ? [...(homeSelectedProjectionRef.current ? [homeSelectedProjectionRef.current] : []), ...page.items.filter(item => item.cardRef !== homeSelectedProjectionRef.current?.cardRef)]
        : [...previous, ...page.items.filter(item => !previous.some(existing => existing.cardRef === item.cardRef))]);
      const homeTarget = homeTargetCardRef.current;
      if (homeTarget && page.items.some(item => item.cardRef === homeTarget)) {
        const selected = page.items.find(item => item.cardRef === homeTarget)!;
        homeSelectedProjectionRef.current = selected; setHomeSelectedProjection(selected);
        homeTargetCardRef.current = null;
        homeTargetPagesRemaining.current = 0;
        setHomeTargetSearchLimited(false);
        setHomeSelectedCardRef(homeTarget);
        expandedAcrossSections.current = homeTarget;
        setExpanded(homeTarget);
        if (serverArchiveFilterActive) { void loadList(null, true, archiveListFiltersFor(archivePeriod, normalizedMapSearch, archiveOutcomeFilter)); return page; }
      }
      if (cursor === null && preserveExpanded && !pendingProfileMatchRef.current) {
        const wanted = expandedAcrossSections.current;
        if (wanted && (page.items.some(item => item.cardRef === wanted) || homeSelectedProjectionRef.current?.cardRef === wanted)) setExpanded(wanted);
        else if (wanted && page.nextCursor) setExpanded(null);
        else {
          expandedAcrossSections.current = null; setExpanded(null);
          if (rememberedProfileContext.current?.selection.cardRef === wanted) rememberedProfileContext.current = null;
          if (!rememberedProfileContext.current) focusRememberedProfile.current = false;
        }
      }
      if (cursor !== null) {
        const wanted = expandedAcrossSections.current;
        if (wanted && (page.items.some(item => item.cardRef === wanted) || homeSelectedProjectionRef.current?.cardRef === wanted)) setExpanded(wanted);
        else if (wanted && !page.nextCursor) {
          expandedAcrossSections.current = null; setExpanded(null);
          if (rememberedProfileContext.current?.selection.cardRef === wanted) rememberedProfileContext.current = null;
          if (!rememberedProfileContext.current) focusRememberedProfile.current = false;
        }
      }
      projectionContext.current = page.projectionContext;
      setNextCursor(page.nextCursor);
      setStatus(page.items.length === 0 && cursor === null && !homeSelectedProjectionRef.current ? "empty" : "ready"); setListMessage(null); setPageLoading(false);
      if (cursor === null && pendingProfileMatchRef.current) {
        const pendingTarget = pendingProfileMatchRef.current;
        pendingProfileMatchRef.current = null;
        expandedAcrossSections.current = pendingTarget;
        setExpanded(pendingTarget);
        const matchOnPage = page.items.find(item => item.cardRef === pendingTarget);
        void loadCard(matchOnPage ?? { cardRef: pendingTarget, revision: "" });
      }
      if (homeTarget && !page.items.some(item => item.cardRef === homeTarget)) {
        if (page.nextCursor && homeTargetPagesRemaining.current > 0) {
          homeTargetPagesRemaining.current -= 1;
          void loadList(page.nextCursor);
        } else {
          homeTargetPagesRemaining.current = 0;
          setHomeTargetSearchLimited(true);
          clearHomeSelectedCard();
          if (rememberedProfileContext.current?.selection.cardRef === homeTarget) {
            rememberedProfileContext.current = null;
            focusRememberedProfile.current = false;
          }
          homeTargetCardRef.current = null;
        }
      }
      return page;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return null;
      if (epoch !== accessEpoch.current || sequence !== listSequence.current || listAbort.current !== controller || controller.signal.aborted) return null;
      const retryContext = focusRememberedProfile.current ? rememberedProfileContext.current : null;
      discardProtectedDataAfterListFailure("network", retryContext);
      return null;
    }
  };

  const retryList = () => {
    const remembered = retryProfileRestore.current;
    retryProfileRestore.current = null;
    if (remembered) {
      rememberedProfileContext.current = remembered;
      focusRememberedProfile.current = true;
      expandedAcrossSections.current = remembered.selection.cardRef;
      homeTargetCardRef.current = remembered.selection.cardRef;
      homeTargetPagesRemaining.current = HOME_MATCH_AUTO_PAGE_BUDGET - 1;
      setHomeTargetSearchLimited(false);
    }
    void loadList(null);
  };

  const loadCard = async (item: MatchListItem) => {
    const epoch = accessEpoch.current;
    const controller = new AbortController();
    detailAborts.current.get(item.cardRef)?.abort(); detailAborts.current.set(item.cardRef, controller);
    setDetails(previous => ({ ...previous, [item.cardRef]: { status: "loading" } }));
    try {
      const response = await fetch(`/api/matches/${encodeURIComponent(item.cardRef)}`, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      const isCurrent = () => epoch === accessEpoch.current && detailAborts.current.get(item.cardRef) === controller && !controller.signal.aborted;
      if (!isCurrent()) return;
      const body = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!isCurrent()) return;
      // Only these protected detail endpoints also mask a hidden resource with a 404.
      if (response.status === 401 || response.status === 403 || response.status === 404) { discardProtectedData("restricted"); return; }
      if (response.status === 503 && body?.error === "service_unavailable") { discardProtectedData("worker-unavailable"); return; }
      if (!response.ok) throw new Error("read-failed");
      const responseProjectionContext = body.projectionContext;
      if (!isOpaqueProjectionContext(responseProjectionContext) || typeof body.revision !== "string" || body.revision.length === 0 || !isProjection(body)) throw new Error("invalid-response");
      if (projectionContext.current !== responseProjectionContext) { restartForChangedProjection(); return; }
      if (!isCurrent()) return;
      setDetails(previous => ({ ...previous, [item.cardRef]: { status: "ready", value: body as MatchCard } }));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (epoch !== accessEpoch.current || detailAborts.current.get(item.cardRef) !== controller || controller.signal.aborted) return;
      setDetails(previous => ({ ...previous, [item.cardRef]: { status: "error" } }));
    }
  };

  const toggleCard = (item: MatchListItem) => {
    pendingProfileMatchRef.current = null;
    if (expanded === item.cardRef) {
      if (homeSelectedCardRef === item.cardRef) clearHomeSelectedCard();
      expandedAcrossSections.current = null;
      detailAborts.current.get(item.cardRef)?.abort(); detailAborts.current.delete(item.cardRef);
      if (profileSelection?.cardRef === item.cardRef) { profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null); }
      if (rememberedProfileContext.current?.selection.cardRef === item.cardRef) {
        rememberedProfileContext.current = null;
        focusRememberedProfile.current = false;
      }
      retryProfileRestore.current = null;
      setDetails(previous => { const next = { ...previous }; delete next[item.cardRef]; return next; });
      setExpanded(null); return;
    }
    if (homeSelectedCardRef && homeSelectedCardRef !== item.cardRef) clearHomeSelectedCard();
    if (rememberedProfileContext.current && rememberedProfileContext.current.selection.cardRef !== item.cardRef) {
      rememberedProfileContext.current = null;
      focusRememberedProfile.current = false;
    }
    profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null);
    expandedAcrossSections.current = item.cardRef;
    setExpanded(item.cardRef);
    void loadCard(item);
  };
  const findFurtherArchiveMatch = async () => {
    if (section !== "matches" || status !== "ready" || !archiveFilterActive || archivePeriodInvalid || !nextCursor || pageLoading || archiveFindActive.current) return;
    if (archiveListRetryAfterUntil > Date.now()) {
      setArchiveFindState({ kind: "retry-after", pagesChecked: 0, uncertainDates: 0, unknownOutcomes: 0, unknownMaps: 0 });
      return;
    }
    const sequence = ++archiveFindSequence.current;
    const epoch = accessEpoch.current;
    const bounds = archiveBounds;
    const mapSearch = normalizedMapSearch;
    const outcome = archiveOutcomeFilter;
    let cursor: string | null = nextCursor;
    let pagesChecked = 0;
    let uncertainDates = archiveFindUncertainty.current.dates;
    let unknownOutcomes = archiveFindUncertainty.current.outcomes;
    let unknownMaps = archiveFindUncertainty.current.maps;
    const isCurrent = () => sequence === archiveFindSequence.current && epoch === accessEpoch.current
      && archiveFindActive.current && sectionFromHash(window.location.hash) === "matches" && document.visibilityState === "visible";
    archiveFindActive.current = true;
    setArchiveFindState({ kind: "searching", pagesChecked, uncertainDates, unknownOutcomes, unknownMaps });
    try {
      while (cursor && pagesChecked < ARCHIVE_FIND_PAGE_BUDGET) {
        if (!isCurrent()) return;
        const page = await loadList(cursor);
        if (!isCurrent() || !page) return;
        pagesChecked++;
        for (const item of page.items) {
          if (bounds && classifyArchiveMatchDate(item.matchDate, bounds) === "uncertain") uncertainDates++;
          if (outcome !== "all" && outcome !== "unknown" && item.result === "unknown") unknownOutcomes++;
          if (mapSearch && item.map?.status !== "confirmed") unknownMaps++;
        }
        archiveFindUncertainty.current = { dates: uncertainDates, outcomes: unknownOutcomes, maps: unknownMaps };
        const match = page.items.find(item => {
          if (bounds === undefined || classifyArchiveMatchDate(item.matchDate, bounds) !== "inside") return false;
          if (mapSearch && !(item.map?.status === "confirmed" && item.map.name.toLocaleLowerCase().includes(mapSearch))) return false;
          return outcome === "all" || item.result === outcome;
        });
        if (match) {
          archiveFindFocusCard.current = match.cardRef;
          archiveFindActive.current = false;
          setArchiveFindState({ kind: "found", pagesChecked, uncertainDates, unknownOutcomes, unknownMaps });
          toggleCard(match);
          return;
        }
        cursor = page.nextCursor;
        setArchiveFindState({ kind: "searching", pagesChecked, uncertainDates, unknownOutcomes, unknownMaps });
        if (!cursor) {
          setArchiveFindState({ kind: "end", pagesChecked, uncertainDates, unknownOutcomes, unknownMaps });
          return;
        }
      }
      setArchiveFindState({ kind: "more", pagesChecked, uncertainDates, unknownOutcomes, unknownMaps });
    } finally {
      if (sequence === archiveFindSequence.current) archiveFindActive.current = false;
    }
  };
  const loadProfile = async (item: MatchListItem, next: Omit<ProfileSelection, "cardRef">) => {
    const selection: ProfileSelection = { cardRef: item.cardRef, ...next };
    if (projectionContext.current) rememberedProfileContext.current = { selection, projectionContext: projectionContext.current };
    setProfileSelection(selection);
    profileAbort.current?.abort();
    const controller = new AbortController(); profileAbort.current = controller;
    const sequence = ++profileSequence.current; const epoch = accessEpoch.current;
    setProfileLoad({ status: "loading" });
    if (selection.period === "custom" && (!selection.from || !selection.to)) { setProfileLoad(null); return; }
    try {
      const query = new URLSearchParams({ period: selection.period });
      if (selection.scope && selection.scope !== "all") query.set("scope", selection.scope);
      if (selection.period === "custom") { query.set("from", selection.from); query.set("to", selection.to); }
      const response = await fetch(`/api/matches/profiles/${encodeURIComponent(selection.profileRef)}?${query}`, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      const isCurrent = () => epoch === accessEpoch.current && sequence === profileSequence.current && profileAbort.current === controller && !controller.signal.aborted;
      if (!isCurrent()) return;
      const body = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!isCurrent()) return;
      // Only these protected detail endpoints also mask a hidden resource with a 404.
      if (response.status === 401 || response.status === 403 || response.status === 404) { discardProtectedData("restricted"); return; }
      if (response.status === 503 && body?.error === "service_unavailable") { discardProtectedData("worker-unavailable"); return; }
      if (!response.ok || !isProfileResponse(body)) throw new Error("invalid-profile-response");
      if (projectionContext.current !== body.projectionContext) { restartForChangedProjection(); return; }
      if (!isCurrent()) return;
      setProfileLoad({ status: "ready", value: body });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (epoch !== accessEpoch.current || sequence !== profileSequence.current || profileAbort.current !== controller || controller.signal.aborted) return;
      setProfileLoad({ status: "error" });
    }
  };
  const openMatchProfile = (item: MatchListItem, profileRef: string, participantIndex: number) => {
    const remembered = rememberedProfileContext.current;
    const sameAuthorizedSelection = remembered && remembered.projectionContext === projectionContext.current
      && remembered.selection.cardRef === item.cardRef
      && remembered.selection.profileRef === profileRef
      && remembered.selection.participantIndex === participantIndex;
    const previous = sameAuthorizedSelection ? remembered.selection : null;
    void loadProfile(item, {
      profileRef, participantIndex,
      period: previous?.period ?? "all", from: previous?.from ?? "", to: previous?.to ?? "",
    });
  };
  const openMatchFromProfile = (cardRef: string) => {
    if (!isOpaqueCardRef(cardRef)) return;
    if (homeSelectedCardRef && homeSelectedCardRef !== cardRef) clearHomeSelectedCard();
    if (rememberedProfileContext.current && rememberedProfileContext.current.selection.cardRef !== cardRef) {
      rememberedProfileContext.current = null;
      focusRememberedProfile.current = false;
    }
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    setProfileSelection(null); setProfileLoad(null);
    if (section !== "matches") {
      // Wait for the fresh #matches list reload to establish projectionContext before fetching the card.
      pendingProfileMatchRef.current = cardRef;
      expandedAcrossSections.current = cardRef;
      window.location.hash = "#matches";
      return;
    }
    pendingProfileMatchRef.current = null;
    if (expanded === cardRef) return;
    const existing = items.find(entry => entry.cardRef === cardRef);
    const target: MatchListItem = existing ?? { cardRef, revision: "" };
    expandedAcrossSections.current = cardRef;
    setExpanded(cardRef);
    void loadCard(target);
  };
  const returnFromProfile = () => {
    if (!profileSelection) return;
    const index = profileSelection.participantIndex; profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    rememberedProfileContext.current = null;
    retryProfileRestore.current = null;
    focusRememberedProfile.current = false;
    setProfileSelection(null); setProfileLoad(null);
    const cardRef = profileSelection.cardRef;
    requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-profile-trigger]"))
      .find(button => button.dataset.profileTriggerCard === cardRef && button.dataset.profileTrigger === String(index))?.focus());
  };
  useEffect(() => {
    if (section !== "matches" || status !== "ready" || !expanded || details[expanded]) return;
    const item = items.find(candidate => candidate.cardRef === expanded);
    if (item) void loadCard(item);
  }, [section, status, expanded, details, items]);
  useEffect(() => {
    const target = archiveFindFocusCard.current;
    if (section !== "matches" || status !== "ready" || !target || expanded !== target) return;
    const index = filteredItems.findIndex(item => item.cardRef === target);
    const card = index < 0 ? undefined : document.querySelectorAll<HTMLElement>(".match-card")[index];
    const control = card?.querySelector<HTMLButtonElement>(".details-button");
    if (!card || !control) return;
    card.scrollIntoView({ block: "center" });
    control.focus();
    archiveFindFocusCard.current = null;
  }, [section, status, expanded, filteredItems]);
  useEffect(() => {
    if (section === "matches") {
      const remembered = rememberedProfileContext.current;
      if (remembered) {
        // Back starts with the first archive page. Reuse the bounded archive search
        // so a card selected on a later page can be revalidated before its profile.
        focusRememberedProfile.current = true;
        homeTargetCardRef.current = remembered.selection.cardRef;
        homeTargetPagesRemaining.current = HOME_MATCH_AUTO_PAGE_BUDGET - 1;
        setHomeTargetSearchLimited(false);
      }
      void loadList(null, expandedAcrossSections.current !== null);
    }
    else {
      cancelArchiveFind();
      retryProfileRestore.current = null;
      homeTargetCardRef.current = null;
      homeTargetPagesRemaining.current = 0;
      clearHomeSelectedCard();
      setHomeTargetSearchLimited(false);
      if (expanded) expandedAcrossSections.current = expanded;
      if (profileSelection && projectionContext.current === rememberedProfileContext.current?.projectionContext) focusRememberedProfile.current = true;
      accessEpoch.current += 1; listSequence.current += 1; listAbort.current?.abort();
      for (const controller of detailAborts.current.values()) controller.abort();
      detailAborts.current.clear(); profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
      projectionContext.current = null; setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null); setPageLoading(false); setListMessage(null); setStatus("loading");
    }
  }, [section]);
  useEffect(() => {
    if (!focusRememberedProfile.current || section !== "matches" || status !== "ready" || !expanded || details[expanded]?.status !== "ready") return;
    const remembered = rememberedProfileContext.current;
    if (!remembered || remembered.selection.cardRef !== expanded || remembered.projectionContext !== projectionContext.current) {
      focusRememberedProfile.current = false;
      return;
    }
    const participant = details[expanded].value?.participants?.[remembered.selection.participantIndex];
    if (participant?.profileRef !== remembered.selection.profileRef) {
      rememberedProfileContext.current = null;
      focusRememberedProfile.current = false;
      return;
    }
    const trigger = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-profile-trigger]"))
      .find(button => button.dataset.profileTriggerCard === expanded && button.dataset.profileTrigger === String(remembered.selection.participantIndex));
    if (!trigger) {
      rememberedProfileContext.current = null;
      focusRememberedProfile.current = false;
      return;
    }
    trigger.focus();
    focusRememberedProfile.current = false;
    const item = items.find(candidate => candidate.cardRef === expanded);
    if (!item) {
      rememberedProfileContext.current = null;
      return;
    }
    // Reopen only after the current list and card projections confirm this exact opaque member link.
    void loadProfile(item, {
      profileRef: remembered.selection.profileRef,
      participantIndex: remembered.selection.participantIndex,
      period: remembered.selection.period,
      from: remembered.selection.from,
      to: remembered.selection.to,
    });
  }, [section, status, expanded, details, items]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { setMobileNavOpen(false); mobileNavToggleRef.current?.focus(); } };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavOpen]);

  const text = (key: TextKey) => t[key];
  const steamJourneyState: SteamJourneyState = status === "ready" || status === "empty" ? "authorized"
    : status === "restricted" ? "denied" : status === "worker-unavailable" ? "worker-unavailable"
      : status === "error" || status === "stale" ? "error" : "checking";
  const renderProjection = (projection: Projection | undefined, item: MatchListItem) => projection && <>
    {projection.composition?.status === "confirmed" && <MatchComposition reversed={item.score?.status === "confirmed" && item.score.madSide === 1} sides={projection.composition.sides} labels={{ composition: text("composition"), side: text("side"), participants: text("participants"), noData: text("noData") }} />}
    {projection.composition?.status === "unknown" && <p className="composition-inline-note" role="status">{text("compositionUnknown")}</p>}
    {projection.participants && <MatchParticipantTable participants={projection.participants} triggerCardRef={item.cardRef} labels={{ participant: text("participant"), side: text("side"), currentNickname: text("currentNickname"), role: text("role"), noData: text("noData"), actions: text("actions"), openProfile: text("openProfile"), profileAction: text("profileAction"), incomplete: text("incompleteCoverage") }} onOpenProfile={(profileRef, participantIndex) => openMatchProfile(item, profileRef, participantIndex)} />}
    {profileSelection?.cardRef === item.cardRef && <section className="profile-statistics matches-panel" aria-labelledby="match-member-profile" aria-busy={profileLoad?.status === "loading"}>
      <div className="panel-head"><div><h3 id="match-member-profile">{profileLoad?.value?.nickname ?? text("participant")}</h3>{profileLoad?.value?.role && <span className="panel-note">{profileLoad.value.role}</span>}</div><button className="button quiet" type="button" onClick={returnFromProfile}>{text("back")}</button></div>
      <div className="match-main profile-period-controls"><label htmlFor="profile-period">{text("profilePeriod")}</label><select id="profile-period" value={profileSelection.period} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: event.target.value as ProfileSelection["period"], scope: profileSelection.scope ?? "all", from: profileSelection.from, to: profileSelection.to })}>
        <option value="all">{text("periodAll")}</option><option value="current-month">{text("periodMonth")}</option><option value="current-year">{text("periodYear")}</option><option value="custom">{text("periodCustom")}</option>
      </select>
      <label htmlFor="profile-scope">{locale === "en" ? "Scope" : locale === "uk" ? "Охоплення" : "Охват"}</label><select id="profile-scope" value={profileSelection.scope ?? "all"} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: profileSelection.period, scope: event.target.value as "all" | "historical" | "strict", from: profileSelection.from, to: profileSelection.to })}>
        <option value="all">{locale === "en" ? "All history" : locale === "uk" ? "Вся історія" : "Вся история"}</option><option value="historical">{locale === "en" ? "Historical MAD 2.2" : locale === "uk" ? "Історична MAD 2.2" : "Историческая MAD 2.2"}</option><option value="strict">{locale === "en" ? "Strict CS2 5×5" : locale === "uk" ? "Строгі CS2 5×5" : "Строгие CS2 5×5"}</option>
      </select>
      {profileSelection.period === "custom" && <><label htmlFor="profile-from">{text("from")}</label><input id="profile-from" type="date" value={profileSelection.from} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: profileSelection.period, scope: profileSelection.scope ?? "all", from: event.target.value, to: profileSelection.to })} /><label htmlFor="profile-to">{text("to")}</label><input id="profile-to" type="date" value={profileSelection.to} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: profileSelection.period, scope: profileSelection.scope ?? "all", from: profileSelection.from, to: event.target.value })} /></>}
      </div>
      {profileLoad?.status === "loading" && <p role="status">{text("loading")}</p>}
      {profileLoad?.status === "error" && <div className="state-inline" role="alert"><span>{text("profileError")}</span><button className="button quiet" type="button" onClick={() => void loadProfile(item, profileSelection)}>{text("retryProfile")}</button></div>}
      {profileLoad?.status === "ready" && <MatchProfileDisplay profile={profileLoad.value!} locale={locale} period={profileSelection.period} onOpenMatch={openMatchFromProfile} labels={{ noData: text("noData"), incomplete: text("incompleteCoverage"), matches: text("matches"), wins: text("wins"), draws: text("draws"), losses: text("losses"), kills: text("kills"), deaths: text("deaths"), assists: text("assists"), plusMinus: text("plusMinus"), kd: text("kd"), adr: text("adr"), hs: text("hs"), winRate: text("winRate"), kast: text("kast"), rating: text("rating"), accuracy: text("accuracy"), history: text("historyLabel"), membershipHistory: text("membershipHistory"), present: text("present"), win: text("win"), draw: text("draw"), loss: text("loss"), unknownOutcome: text("unknownOutcome"), openMatch: locale === "en" ? "Open match" : locale === "uk" ? "Відкрити матч" : "Открыть матч" }} />}
    </section>}
  </>;
  const sectionLabel = text(section === "server" || section === "chemistry" || isCs2Section(section) ? "cs2" : section);
  return <div className="app-shell">
    <a className="skip-link button quiet" href={`#${section}`} onClick={event => {
      event.preventDefault();
      focusMainContent();
    }}>{shellCopy[locale].skipToContent}</a>
    <header className={`topbar ${mobileNavOpen ? "mobile-nav-open" : ""}`}>
      <a className="brand" href="#home" aria-label="M.A.D. — Democracy and Humiliation"><img className="brand-logo" src="/assets/mad-original-logo.png" alt="" /></a>
      <button ref={mobileNavToggleRef} type="button" className="mobile-nav-toggle button" aria-expanded={mobileNavOpen} aria-controls="main-nav-list"
        aria-label={`${locale === "en" ? "Current section" : locale === "uk" ? "Поточний розділ" : "Текущий раздел"}: ${sectionLabel}. ${locale === "en" ? "Sections" : locale === "uk" ? "Розділи" : "Разделы"}`}
        onClick={() => setMobileNavOpen(open => !open)}>
        <span>{sectionLabel}</span><span className="mobile-menu-label">{locale === "en" ? "Sections" : locale === "uk" ? "Розділи" : "Разделы"}</span>
      </button>
      <nav id="main-nav-list" className="main-nav" aria-label={locale === "en" ? "Main navigation" : locale === "uk" ? "Основна навігація" : "Основная навигация"}>
        {PRIMARY_NAVIGATION.map(([key, icon]) => {
          const selected = key === section || (key === "cs2" && isCs2Section(section));
          return <a key={key} className={`nav-button ${selected ? "is-selected" : ""}`} href={`#${key === "cs2" ? "matches" : key}`}
            aria-current={selected ? "page" : undefined} onClick={event => {
              const targetSection = sectionFromHash(event.currentTarget.hash);
              if (targetSection !== section) pendingMainFocus.current = targetSection;
              if (mobileNavOpen) {
                setMobileNavOpen(false);
                if (targetSection === section) mobileNavToggleRef.current?.focus();
              }
            }}>
            <Icon name={icon} /><span>{text(key)}</span>
          </a>;
        })}
      </nav>
      <div className="locale-switch" role="group" aria-label={locale === "en" ? "Language" : locale === "uk" ? "Мова" : "Язык"}>
        {(["ru", "uk", "en"] as Locale[]).map(lang => <button className={`locale-button ${locale === lang ? "is-selected" : ""}`}
          key={lang} type="button" onClick={() => { setLocale(lang); saveLocalePreference(lang); }} aria-pressed={locale === lang}>{lang.toUpperCase()}</button>)}
      </div>
      <AdminPanelControl locale={locale} />
      <RadioControl locale={locale} />
    </header>
    <div className="workspace">
      <main ref={mainContentRef} className="content" id={section} aria-label={`${shellCopy[locale].mainContent}: ${sectionLabel}`} onBlur={event => event.currentTarget.removeAttribute("tabindex")}>
        {isCs2Section(section) && <div className="cs2-section">
          <span className="cs2-pill"><Icon name="cs2" />{text("cs2")}</span>
          <nav className="section-tabs" aria-label={locale === "en" ? "CS2 sections" : locale === "uk" ? "Розділи CS2" : "Разделы CS2"}>
            <a href="#matches" className="section-tab" aria-current={section === "matches" ? "page" : undefined}>{locale === "en" ? "Matches" : locale === "uk" ? "Матчі" : "Матчи"}</a>
            <a href="#analytics" className="section-tab" aria-current={section === "analytics" ? "page" : undefined}>{text("analytics")}</a>
            <a href="#server" className="section-tab" aria-current={section === "server" ? "page" : undefined}>MAD Server</a>
            <a href="#chemistry" className="section-tab" aria-current={section === "chemistry" ? "page" : undefined}>{locale === "en" ? "MAD Chemistry" : locale === "uk" ? "MAD Chemistry" : "MAD Chemistry"}</a>
          </nav>
        </div>}
        {section === "home" && <HomeConnectedView locale={locale} onOpenProfile={profileRef => {
          if (!profileRef || profileRef.length > 128) { window.location.hash = "#roster"; return; }
          setHomeProfileTargetRef(profileRef);
          window.location.hash = "#roster";
        }} onOpenMatch={cardRef => {
          homeTargetCardRef.current = cardRef;
          clearHomeSelectedCard();
          homeTargetPagesRemaining.current = HOME_MATCH_AUTO_PAGE_BUDGET - 1;
          setHomeTargetSearchLimited(false);
          expandedAcrossSections.current = null;
        }} onOpenAnniversary={entryId => setHomeChronicleTargetId(entryId)} />}
        {(section === "roster" || section === "history" || section === "assembly") &&
          <ProductSubnavigation parent={section} nestedView={nestedView} locale={locale} />}
        {section === "history" && nestedView === "media" && <MediaView locale={locale} />}
        {section === "history" && nestedView === "wrapped" && <ArchiveSummaryPanel locale={locale} primaryHeading periodOptions={["current-month", "current-year", "previous-month", "previous-year"]} periodState={{
          value: wrappedPeriod, from: "", to: "", setValue: value => {
            if (value === "current-month" || value === "current-year" || value === "previous-month" || value === "previous-year") updateWrappedPeriod(value);
          }, setFrom: () => {}, setTo: () => {},
        }} />}
        {section === "roster" && !nestedView && <RosterView key="all" locale={locale} mode="all" onOpenMatch={openMatchFromProfile}
          {...(homeProfileTargetRef ? { initialProfileRef: homeProfileTargetRef } : {})} onInitialProfileComplete={() => setHomeProfileTargetRef(null)} />}
        {section === "roster" && nestedView === "junior" && <RosterView key="junior" locale={locale} mode="junior" onOpenMatch={openMatchFromProfile} />}
        {section === "assembly" && nestedView === "charter" && <CharterView locale={locale} />}
        {section === "analytics" && <Cs2AnalyticsView locale={locale} embedded periodState={{
          value: analyticsPeriod,
          setValue: value => updateAnalyticsFilter({ ...analyticsFilter, period: value }),
          from: analyticsFrom,
          setFrom: from => updateAnalyticsFilter({ ...analyticsFilter, from }),
          to: analyticsTo,
          setTo: to => updateAnalyticsFilter({ ...analyticsFilter, to }),
        }} />}
        {section === "server" && <MadServerView locale={locale} />}
        {section === "chemistry" && <ArchiveSummaryPanel locale={locale} mode="chemistry" primaryHeading periodOptions={["all", "current-month", "current-year", "custom"]} />}
        {section === "achievements" && <AchievementsView locale={locale} />}
        {section === "assembly" && !nestedView && <AssemblyView locale={locale} />}
        {section === "history" && !nestedView && <ChronicleView locale={locale}
          homeTargetEntryId={homeChronicleTargetId}
          onClearHomeTarget={clearHomeChronicleTarget}
          yearFilter={chronicleYearFilter}
          onYearFilterChange={setChronicleYearFilter}
          search={chronicleSearch}
          onSearchChange={setChronicleSearch} />}
        {!nestedView && section === "calendar" &&
          <CommunityLifeRoute title={text(section)} locale={locale}>
            <CommunityLifeFeedView locale={locale} area="calendar" />
          </CommunityLifeRoute>}
        {section === "matches" && <>
          <div className="page-heading">
            <h1>{text("title")}</h1>
            {(document.getElementById("root")?.dataset.roster === "public" || document.getElementById("root")?.dataset.synthetic === "true" || document.getElementById("root")?.dataset.mock === "true") && <span className="demo-badge"><span className="demo-dot" />{document.getElementById("root")?.dataset.roster === "public"
              ? (locale === "en" ? "D1 data · read-only (incomplete archive)" : locale === "uk" ? "Дані D1 · read-only (архів неповний)" : "Данные D1 · read-only (архив неполный)")
              : text("mock")}</span>}
          </div>
          <ArchiveCoveragePanel locale={locale} />
          {!rosterUnavailable() && document.getElementById("root")?.dataset.roster !== "public" && <SteamJourneyEntry locale={locale} state={steamJourneyState} onLogoutUncertain={async () => {
            discardProtectedData("error");
            await loadList(null);
          }} />}
          <section className="matches-panel" aria-labelledby="list-heading">
            <div className="panel-head">
              <h2 id="list-heading">{text("all")}</h2>
              {(status === "ready" || status === "empty") && <span className="match-count">{archiveFilterActive ? t.loadedResults(filteredItems.length, items.length - (homeSelectedOutsideFilter ? 1 : 0)) : t.pageCount(items.length)}</span>}
            </div>
            <div className="archive-filters" role="group" aria-label={locale === "en" ? "Filter archive" : locale === "uk" ? "Фільтр архіву" : "Фильтр архива"}>
              <label>{text("archivePeriod")}<select value={archivePeriod.period} onChange={event => {
                const period = event.target.value as AnalyticsPeriodState["period"];
                cancelArchiveFind();
                const next = { period, from: period === "custom" ? archivePeriod.from : "", to: period === "custom" ? archivePeriod.to : "" } as AnalyticsPeriodState;
                setArchivePeriod(next);
                void loadList(null, false, archiveListFiltersFor(next, normalizedMapSearch, archiveOutcomeFilter));
              }}>
                <option value="all">{text("periodAll")}</option><option value="current-month">{text("periodMonth")}</option><option value="current-year">{text("periodYear")}</option><option value="custom">{text("periodCustom")}</option>
              </select></label>
              {archivePeriod.period === "custom" && <>
                <label htmlFor="archive-period-from">{text("periodFrom")}<input id="archive-period-from" type="date" value={archivePeriod.from} onChange={event => { cancelArchiveFind(); const next = { ...archivePeriod, from: event.target.value }; setArchivePeriod(next); void loadList(null, false, archiveListFiltersFor(next, normalizedMapSearch, archiveOutcomeFilter)); }} /></label>
                <label htmlFor="archive-period-to">{text("periodTo")}<input id="archive-period-to" type="date" value={archivePeriod.to} onChange={event => { cancelArchiveFind(); const next = { ...archivePeriod, to: event.target.value }; setArchivePeriod(next); void loadList(null, false, archiveListFiltersFor(next, normalizedMapSearch, archiveOutcomeFilter)); }} /></label>
              </>}
              <label>{text("mapSearch")}<input type="search" value={archiveMapSearch} placeholder={text("mapSearchPlaceholder")} onChange={event => { cancelArchiveFind(); const map = event.target.value; setArchiveMapSearch(map); void loadList(null, false, archiveListFiltersFor(archivePeriod, map, archiveOutcomeFilter)); }} /></label>
              <label>{text("outcomeFilter")}<select value={archiveOutcomeFilter} onChange={event => { cancelArchiveFind(); const outcome = event.target.value as ArchiveOutcomeFilter; setArchiveOutcomeFilter(outcome); void loadList(null, false, archiveListFiltersFor(archivePeriod, archiveMapSearch, outcome)); }}>
                <option value="all">{text("outcomeAll")}</option><option value="win">{text("win")}</option><option value="draw">{text("draw")}</option><option value="loss">{text("loss")}</option><option value="unknown">{text("outcomeUnknown")}</option>
              </select></label>
            </div>
            {archivePeriodInvalid && <p className="archive-filter-status" role="alert">{text("invalidArchivePeriod")}</p>}
            {listRetryDeadline > Date.now() && <p className="archive-filter-status" role="status">{archiveFindCopy[locale].retryAfter}</p>}
            {archiveFindState && <div className="archive-filter-status" role="status">
              <p>{archiveFindState.kind === "searching" ? archiveFindCopy[locale].progress(archiveFindState.pagesChecked, ARCHIVE_FIND_PAGE_BUDGET)
                : archiveFindState.kind === "found" ? archiveFindCopy[locale].found
                  : archiveFindState.kind === "more" ? archiveFindCopy[locale].more(archiveFindState.pagesChecked)
                    : archiveFindState.kind === "end" ? archiveFindCopy[locale].end(archiveFindState.pagesChecked)
                      : archiveFindCopy[locale].retryAfter}</p>
              {archiveFindState.uncertainDates > 0 && <p>{archiveFindCopy[locale].uncertainDates(archiveFindState.uncertainDates)}</p>}
              {archiveFindState.unknownOutcomes > 0 && <p>{archiveFindCopy[locale].unknownOutcomes(archiveFindState.unknownOutcomes)}</p>}
              {archiveFindState.unknownMaps > 0 && <p>{archiveFindCopy[locale].unknownMaps(archiveFindState.unknownMaps)}</p>}
            </div>}
            {homeTargetSearchLimited && <div className="notice stale" role="status"><Icon name="error" />{text("homeTargetSearchLimited")}</div>}
            {status === "stale" && <div className="notice stale" role="status"><Icon name="error" />{listMessage === "stale-cursor" ? text("stale") : listMessage === "retry-after" ? archiveFindCopy[locale].retryAfter : text("staleNetwork")}</div>}
            {status === "loading" && <div className="match-list" aria-busy="true" aria-label={text("loading")}>{[0, 1].map(i => <div className="skeleton-card" key={i}><div className="skeleton skeleton-date" /><div className="skeleton skeleton-title" /><div className="skeleton skeleton-score" /></div>)}</div>}
            {status === "empty" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{serverArchiveFilterActive ? t.noFilteredMatches : text("empty")}</h3>{!serverArchiveFilterActive && <p>{text("emptyBody")}</p>}</div>}
            {status === "error" && <div className="state-card"><span className="state-icon"><Icon name="error" /></span><h3 role="alert">{text("error")}</h3><button className="button primary" onClick={() => void loadList(null)}>{text("retry")}</button></div>}
            {status === "restricted" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{text("restricted")}</h3><p>{text("restrictedBody")}</p><button className="button primary" onClick={() => void loadList(null)}>{text("retry")}</button></div>}
            {status === "worker-unavailable" && <div className="state-card"><span className="state-icon"><Icon name="error" /></span><h3>{text("error")}</h3><button className="button primary" onClick={() => void loadList(null)}>{text("retry")}</button></div>}
            {(status === "ready" || status === "stale") && <div className="match-list">{expanded && !visibleItems.some(entry => entry.cardRef === expanded) && (() => {
              const directDetail = details[expanded];
              const directValue = directDetail?.status === "ready" ? directDetail.value : undefined;
              const directItem: MatchListItem = directValue
                ? {
                  cardRef: expanded,
                  revision: directValue.revision,
                  ...(directValue.result !== undefined ? { result: directValue.result } : {}),
                  ...(directValue.completeness !== undefined ? { completeness: directValue.completeness } : {}),
                  ...(directValue.map !== undefined ? { map: directValue.map } : {}),
                  ...(directValue.matchDate !== undefined ? { matchDate: directValue.matchDate } : {}),
                  ...(directValue.composition !== undefined ? { composition: directValue.composition } : {}),
                  ...(directValue.teams !== undefined ? { teams: directValue.teams } : {}),
                  ...(directValue.score !== undefined ? { score: directValue.score } : {}),
                  ...(directValue.participants !== undefined ? { participants: directValue.participants } : {}),
                }
                : { cardRef: expanded, revision: "" };
              return <>
                <section className="archive-filter-status" role="status" aria-label={locale === "en" ? "Selected match" : locale === "uk" ? "Вибраний матч" : "Выбранный матч"}>{directMatchOutsideFilterCopy[locale]}</section>
                <article className="match-card expanded" key={`direct-${expanded}`}>
                <div className="match-overview">
                  <MatchSummary id="summary-direct" locale={locale} match={directItem} />
                  <button type="button" className="button quiet details-button" onClick={() => toggleCard(directItem)} aria-expanded="true" aria-controls="details-direct">{text("hide")}</button>
                </div>
                <div className="lineup" id="details-direct" aria-busy={directDetail?.status === "loading"}>
                  {(directDetail?.status === "loading" || directDetail?.status === "error") && <div className="state-inline">
                    <span role={directDetail.status === "loading" ? "status" : "alert"}>{text(directDetail.status === "loading" ? "loading" : "error")}</span>
                    {directDetail.status === "error" && <button className="button quiet" onClick={() => void loadCard(directItem)}>{text("retry")}</button>}
                  </div>}
                  {directDetail?.status === "ready" && renderProjection(directDetail.value, directItem)}
                </div>
                </article>
              </>;
            })()}{archiveFilterActive && !archivePeriodInvalid && filteredItems.length === 0 && <p className="archive-filter-status" role="status">{text("noLoadedMatches")}</p>}{homeSelectedOutsideFilter && <p className="archive-filter-status" role="status">{homeTargetOutsideFilterCopy[locale]}</p>}{archiveBounds && !serverDateRangeActive && dateUncertainCount > 0 && <p className="archive-filter-status" role="status">{t.dateUncertainCount(dateUncertainCount)}</p>}{visibleItems.map((item, index) => {
              const expandedItem = expanded === item.cardRef;
              const detail = details[item.cardRef];
              const participants = detail?.status === "ready" ? detail.value?.participants : undefined;
              const summaryMatch = participants !== undefined ? { ...item, participants } : item;
              return <article className={`match-card ${expandedItem ? "expanded" : ""}`} key={item.cardRef}>
                <div className="match-overview">
                  <MatchSummary id={`summary-${index}`} locale={locale} match={summaryMatch} />
                  <button type="button" className="button quiet details-button" onClick={() => toggleCard(item)}
                    aria-describedby={`summary-${index}`} aria-expanded={expandedItem} aria-controls={expandedItem ? `details-${index}` : undefined}>
                    {expandedItem ? text("hide") : text("show")}
                  </button>
                </div>
                {expandedItem && <div className="lineup" id={`details-${index}`} aria-busy={detail?.status === "loading"}>
                  {(detail?.status === "loading" || detail?.status === "error") && <div className="state-inline">
                    <span role={detail.status === "loading" ? "status" : "alert"}>{text(detail.status === "loading" ? "loading" : "error")}</span>
                    {detail.status === "error" && <button className="button quiet" onClick={() => void loadCard(item)}>{text("retry")}</button>}
                  </div>}
                  {detail?.status === "ready" && renderProjection(detail.value, item)}
                </div>}
              </article>;
            })}{status === "ready" && archiveFilterActive && !serverArchiveFilterActive && nextCursor && !archivePeriodInvalid && <button className="button quiet" type="button" disabled={pageLoading || archiveFindState?.kind === "searching" || listRetryDeadline > Date.now()} onClick={() => void findFurtherArchiveMatch()}>{archiveFindCopy[locale].button}</button>}{archiveFilterActive && nextCursor && <p className="archive-filter-status" role="status">{serverArchiveFilterActive ? t.serverFilteredCoverage : text("moreMatchesMayExist")}</p>}{status === "stale" && <button className="button" disabled={listRetryDeadline > Date.now()} onClick={retryList}>{text("refresh")}</button>}{nextCursor && <button className="button" disabled={pageLoading || listRetryDeadline > Date.now()} onClick={() => { cancelArchiveFind(); void loadList(nextCursor); }}>{pageLoading ? text("loading") : text("next")}</button>}</div>}
          </section>
          <footer className="footer"><span>MAD Community Core · API</span></footer>
        </>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
