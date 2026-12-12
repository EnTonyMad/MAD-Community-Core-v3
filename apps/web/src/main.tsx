import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { MatchCardResponseDto, MatchListItemDto, MatchListResponseDto, MatchProfileResponseDto, MatchProjectionDto, MatchResultDto } from "../../../packages/contracts/src/index.js";
import type { CommunityLifeHomeResponseDto } from "../../../packages/contracts/src/community-life-http.js";
import { InfoCell, InfoGrid } from "./info-cell";
import { MatchComposition, MatchParticipantTable, MatchProfileDisplay } from "./roster-profile";
import { formatMatchDate } from "./match-date";
import { RosterView } from "./roster-view";
import { HomeView, RadioControl } from "./home";
import { Cs2AnalyticsView } from "./cs2-analytics-view";
import { CommunityLifeHomeWidgets, type CommunityLifeHomeFeed } from "./community-life/community-life";
import { PRIMARY_NAVIGATION, isCs2Section, sectionFromHash } from "./navigation";
import type { AppSection } from "./navigation";
import "./style.css";

type Locale = "ru" | "uk" | "en";
type Outcome = MatchResultDto;
type Projection = MatchProjectionDto;
type MatchListItem = MatchListItemDto;
type MatchCard = MatchCardResponseDto;
type ListStatus = "loading" | "ready" | "empty" | "error" | "restricted" | "stale";
type DetailLoad = { status: "loading" | "error" | "ready"; value?: MatchCard };
type ProfileLoad = { status: "loading" | "error" | "ready"; value?: MatchProfileResponseDto };
type ProfileSelection = { cardRef: string; profileRef: string; participantIndex: number; period: "all" | "current-month" | "current-year" | "custom"; from: string; to: string };
const isOpaqueProjectionContext = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function isMetricRatio(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const metric = value as Record<string, unknown>;
  return metric.status === "unknown" ? Object.keys(metric).length === 1
    : metric.status === "confirmed" && typeof metric.numerator === "number" && metric.numerator >= 0 && typeof metric.denominator === "number" && metric.denominator > 0 && ["complete", "incomplete"].includes(String(metric.coverage)) && Object.keys(metric).length === 4;
}

function isPlayerStatistics(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const stats = value as Record<string, unknown>;
  const keys = ["kills", "deaths", "assists", "damage", "roundsPlayed", "headshotKills", "plusMinus", "kast", "rating", "accuracy"];
  if (Object.keys(stats).some(key => !keys.includes(key)) || keys.some(key => !(key in stats))) return false;
  for (const key of keys.slice(0, 6)) if (stats[key] !== null && (typeof stats[key] !== "number" || !Number.isFinite(stats[key]) || Number(stats[key]) < 0)) return false;
  if (stats.plusMinus !== null && (typeof stats.plusMinus !== "number" || !Number.isFinite(stats.plusMinus))) return false;
  if (!isMetricRatio(stats.kast) || !isMetricRatio(stats.accuracy)) return false;
  const rating = stats.rating as Record<string, unknown> | null;
  return !!rating && (rating.status === "unknown" ? Object.keys(rating).length === 1 : rating.status === "confirmed" && typeof rating.value === "number" && Number.isFinite(rating.value) && ["complete", "incomplete"].includes(String(rating.coverage)) && Object.keys(rating).length === 3);
}

function isProjection(value: unknown): value is Projection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const allowed = ["cardRef", "revision", "projectionContext", "result", "completeness", "map", "composition", "matchDate", "matchFormat", "teams", "score", "concession", "participants"];
  if (Object.keys(projection).some(key => !allowed.includes(key))) return false;
  if (projection.result !== undefined && !["win", "draw", "loss", "unknown"].includes(String(projection.result))) return false;
  if (projection.completeness !== undefined && !["complete", "incomplete"].includes(String(projection.completeness))) return false;
  if (projection.map !== undefined) {
    const map = projection.map as Record<string, unknown> | null;
    if (!map) return false;
    if (map.status === "unknown") { if (Object.keys(map).length !== 1) return false; }
    else if (map.status !== "confirmed" || typeof map.name !== "string" || map.name.length < 1 || map.name.length > 80 || Object.keys(map).length !== 2) return false;
  }
  if (projection.composition !== undefined) {
    const composition = projection.composition as Record<string, unknown> | null;
    if (!composition) return false;
    if (composition.status === "unknown") { if (Object.keys(composition).length !== 1) return false; }
    else if (composition.status !== "confirmed" || Object.keys(composition).length !== 2 || !Array.isArray(composition.sides) || composition.sides.length !== 2 || !composition.sides.every(side => !!side && typeof side === "object" && Object.keys(side).length === 1 && Number.isSafeInteger((side as Record<string, unknown>).participantCount) && Number((side as Record<string, unknown>).participantCount) >= 0)) return false;
  }
  if (projection.matchDate !== undefined) {
    const date = projection.matchDate as Record<string, unknown> | null;
    if (!date) return false;
    if (date.status === "unknown") { if (Object.keys(date).length !== 1) return false; }
    else if (date.status !== "confirmed") return false;
    else if (date.precision === "date-time") { if (Object.keys(date).length !== 3 || typeof date.instant !== "string" || !/^\d{4}-\d\d-\d\dT.*Z$/.test(date.instant) || !Number.isFinite(Date.parse(date.instant))) return false; }
    else if (date.precision === "day") { if (Object.keys(date).length !== 3 || typeof date.day !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date.day)) return false; }
    else if (date.precision === "month") { if (Object.keys(date).length !== 3 || typeof date.month !== "string" || !/^\d{4}-\d\d$/.test(date.month)) return false; }
    else if (date.precision === "year") { if (Object.keys(date).length !== 3 || !Number.isInteger(date.year) || Number(date.year) < 1) return false; }
    else return false;
  }
  if (projection.matchFormat !== undefined && (typeof projection.matchFormat !== "string" || projection.matchFormat.length > 40)) return false;
  if (projection.teams !== undefined) {
    const teams = projection.teams as Record<string, unknown> | null;
    if (!teams) return false;
    if (teams.status === "unknown") { if (Object.keys(teams).length !== 1) return false; }
    else if (teams.status !== "confirmed" || Object.keys(teams).length !== 2 || !Array.isArray(teams.sides) || teams.sides.length !== 2 || !teams.sides.every(side => !!side && typeof side === "object" && Object.keys(side).length === 1 && ((side as Record<string, unknown>).name === null || typeof (side as Record<string, unknown>).name === "string"))) return false;
  }
  if (projection.score !== undefined) {
    const score = projection.score as Record<string, unknown> | null;
    if (!score) return false;
    if (score.status === "unknown") { if (Object.keys(score).length !== 1) return false; }
    else if (score.status !== "confirmed" || Object.keys(score).some(key => !["status", "sides", "madSide"].includes(key)) || (score.madSide !== undefined && score.madSide !== 0 && score.madSide !== 1) || !Array.isArray(score.sides) || score.sides.length !== 2 || !score.sides.every(side => !!side && typeof side === "object" && Object.keys(side).length === 1 && Number.isSafeInteger((side as Record<string, unknown>).score) && Number((side as Record<string, unknown>).score) >= 0)) return false;
  }
  if (projection.concession !== undefined && projection.concession !== "confirmed") return false;
  if (projection.participants !== undefined) {
    if (!Array.isArray(projection.participants) || projection.participants.some(participant => {
      if (!participant || typeof participant !== "object" || Array.isArray(participant)) return true;
      const row = participant as Record<string, unknown>;
      if (Object.keys(row).some(key => !["side", "kind", "matchNickname", "currentMadNickname", "organizationRole", "profileRef", "statistics"].includes(key))) return true;
      if (!(row.side === null || row.side === 0 || row.side === 1) || !["member", "external", "unknown"].includes(String(row.kind))) return true;
      if (row.matchNickname !== undefined && !(row.matchNickname === null || typeof row.matchNickname === "string")) return true;
      if (row.currentMadNickname !== undefined && !(row.currentMadNickname === null || typeof row.currentMadNickname === "string")) return true;
      if (row.organizationRole !== undefined && !(row.organizationRole === null || typeof row.organizationRole === "string")) return true;
      if (row.profileRef !== undefined && (typeof row.profileRef !== "string" || row.profileRef.length > 128)) return true;
      return row.statistics !== undefined && !isPlayerStatistics(row.statistics);
    })) return false;
  }
  return true;
}

function isListItem(value: unknown): value is MatchListItem {
  const item = value as Record<string, unknown> | null;
  return isProjection(value) && !!item && typeof item.cardRef === "string" && item.cardRef.length > 0 && item.cardRef.length <= 512 && typeof item.revision === "string" && item.revision.length > 0;
}

function isProfileResponse(value: unknown): value is MatchProfileResponseDto {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const profile = value as Record<string, unknown>;
  const allowed = ["projectionContext", "nickname", "role", "avatar", "history", "membershipHistory", "statistics"];
  if (Object.keys(profile).some(key => !allowed.includes(key)) || !isOpaqueProjectionContext(profile.projectionContext)) return false;
  for (const key of ["nickname", "role", "avatar"]) if (profile[key] !== undefined && profile[key] !== null && typeof profile[key] !== "string") return false;
  if (profile.history !== undefined && (!Array.isArray(profile.history) || profile.history.some(row => !row || typeof row !== "object" || Object.keys(row).some(key => !["date", "result", "map"].includes(key))))) return false;
  if (profile.membershipHistory !== undefined && profile.membershipHistory !== "unknown" && !Array.isArray(profile.membershipHistory)) return false;
  if (profile.statistics !== undefined) {
    const stats = profile.statistics as Record<string, unknown>;
    if (!stats || typeof stats !== "object" || Object.keys(stats).some(key => !["matches", "wins", "draws", "losses", "kills", "deaths", "assists", "plusMinus", "plusMinusCoverage", "kd", "adr", "headshotPercent", "winPercent", "kast", "rating", "accuracy", "completeness"].includes(key))) return false;
    if (!["matches", "wins", "draws", "losses"].every(key => Number.isSafeInteger(stats[key]) && Number(stats[key]) >= 0)) return false;
    if (!["complete", "incomplete", "unknown"].includes(String(stats.plusMinusCoverage))) return false;
    if (!["kd", "adr", "headshotPercent", "winPercent", "kast", "accuracy"].every(key => isMetricRatio(stats[key]))) return false;
  }
  return true;
}

const copy = {
  ru: { home: "Главная", roster: "Ростер", cs2: "CS2", analytics: "Аналитика", achievements: "Достижения", history: "Хроника", calendar: "Календарь", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧИ", title: "Архив матчей", subtitle: "Архив матчей сообщества", mock: "Синтетическая демонстрация", all: "Список матчей", loading: "Загружаем матчи…", empty: "Матчей пока нет", emptyBody: "Доступные матчи появятся здесь.", error: "Не удалось загрузить данные", profileError: "Не удалось загрузить профиль", retry: "Повторить", restricted: "Список недоступен", restrictedBody: "Не удалось подтвердить доступ к списку матчей.", stale: "Страница списка устарела. Обновите список.", staleNetwork: "Не удалось подтвердить список. Данные скрыты; обновите список.", next: "Следующая страница", refresh: "Обновить список", result: "Исход", completeness: "Полнота данных", complete: "Полные данные", partial: "Неполные данные", noData: "Нет данных", win: "Победа", draw: "Ничья", loss: "Поражение", match: "Матч", map: "Карта", date: "Дата", format: "Формат", teams: "Команды", score: "Счёт", concession: "Капитуляция", participant: "Игрок", currentNickname: "Текущий ник MAD", role: "Роль", actions: "Действия", openProfile: "Открыть профиль", incompleteCoverage: "неполные", composition: "Состав", side: "Сторона", participants: "участников", details: "Доступные сведения", show: "Открыть сведения", hide: "Свернуть сведения", noFields: "Нет доступных полей для показа.", profilePeriod: "Период", periodAll: "Всё время", periodMonth: "Текущий месяц · Europe/Kyiv", periodYear: "Текущий год · Europe/Kyiv", periodCustom: "Выбрать даты", from: "С даты", to: "По дату (не включая)", back: "Вернуться к матчу", retryProfile: "Повторить загрузку профиля", historyLabel: "История матчей", membershipHistory: "Периоды членства", present: "по настоящее время", matches: "Матчи", wins: "Победы", draws: "Ничьи", losses: "Поражения", kills: "Убийства", deaths: "Смерти", assists: "Помощь", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Комьюнити", line: "MAD Line", pageCount: (n: number) => `На странице: ${n}` },
  uk: { home: "Головна", roster: "Ростер", cs2: "CS2", analytics: "Аналітика", achievements: "Досягнення", history: "Хроніка", calendar: "Календар", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧІ", title: "Архів матчів", subtitle: "Архів матчів спільноти", mock: "Синтетична демонстрація", all: "Список матчів", loading: "Завантажуємо матчі…", empty: "Матчів поки немає", emptyBody: "Доступні матчі з’являться тут.", error: "Не вдалося завантажити дані", profileError: "Не вдалося завантажити профіль", retry: "Повторити", restricted: "Список недоступний", restrictedBody: "Не вдалося підтвердити доступ до списку матчів.", stale: "Сторінка списку застаріла. Оновіть список.", staleNetwork: "Не вдалося підтвердити список. Дані приховано; оновіть список.", next: "Наступна сторінка", refresh: "Оновити список", result: "Результат", completeness: "Повнота даних", complete: "Повні дані", partial: "Неповні дані", noData: "Немає даних", win: "Перемога", draw: "Нічия", loss: "Поразка", match: "Матч", map: "Мапа", date: "Дата", format: "Формат", teams: "Команди", score: "Рахунок", concession: "Капітуляція", participant: "Гравець", currentNickname: "Поточний нік MAD", role: "Роль", actions: "Дії", openProfile: "Відкрити профіль", incompleteCoverage: "неповні", composition: "Склад", side: "Сторона", participants: "учасників", details: "Доступні відомості", show: "Відкрити відомості", hide: "Згорнути відомості", noFields: "Немає доступних полів для показу.", profilePeriod: "Період", periodAll: "Увесь час", periodMonth: "Поточний місяць · Europe/Kyiv", periodYear: "Поточний рік · Europe/Kyiv", periodCustom: "Обрати дати", from: "Від дати", to: "До дати (не включно)", back: "Повернутися до матчу", retryProfile: "Повторити завантаження профілю", historyLabel: "Історія матчів", membershipHistory: "Періоди членства", present: "до сьогодні", matches: "Матчі", wins: "Перемоги", draws: "Нічиї", losses: "Поразки", kills: "Убивства", deaths: "Смерті", assists: "Асисти", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Спільнота", line: "MAD Line", pageCount: (n: number) => `На сторінці: ${n}` },
  en: { home: "Home", roster: "Roster", cs2: "CS2", analytics: "Analytics", achievements: "Achievements", history: "Chronicle", calendar: "Calendar", assembly: "MAD Assembly", eyebrow: "CS2 / MATCHES", title: "Match archive", subtitle: "Community match archive", mock: "Synthetic demo", all: "Match list", loading: "Loading matches…", empty: "No matches yet", emptyBody: "Available matches will appear here.", error: "Could not load data", profileError: "Could not load profile", retry: "Try again", restricted: "List unavailable", restrictedBody: "Could not confirm access to the match list.", stale: "The list page is stale. Refresh the list.", staleNetwork: "Could not verify the list. Data is hidden; refresh the list.", next: "Next page", refresh: "Refresh list", result: "Outcome", completeness: "Data completeness", complete: "Complete data", partial: "Incomplete data", noData: "No data", win: "Win", draw: "Draw", loss: "Loss", match: "Match", map: "Map", date: "Date", format: "Format", teams: "Teams", score: "Score", concession: "Concession", participant: "Player", currentNickname: "Current MAD nickname", role: "Role", actions: "Actions", openProfile: "Open profile", incompleteCoverage: "incomplete", composition: "Composition", side: "Side", participants: "participants", details: "Available information", show: "Open information", hide: "Hide information", noFields: "No fields are available to display.", profilePeriod: "Period", periodAll: "All time", periodMonth: "Current month · Europe/Kyiv", periodYear: "Current year · Europe/Kyiv", periodCustom: "Choose dates", from: "From date", to: "To date (exclusive)", back: "Back to match", retryProfile: "Retry profile read", historyLabel: "Match history", membershipHistory: "Membership periods", present: "current", matches: "Matches", wins: "Wins", draws: "Draws", losses: "Losses", kills: "Kills", deaths: "Deaths", assists: "Assists", plusMinus: "+/-", kd: "K/D", adr: "ADR", hs: "HS%", winRate: "WIN%", kast: "KAST", rating: "Rating", accuracy: "S.ACC", group: "Community", line: "MAD Line", pageCount: (n: number) => `On this page: ${n}` },
};
type TextKey = Exclude<keyof typeof copy.ru, "pageCount">;

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = { home: "M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6", roster: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 20c.4-3.2 2.2-5 5.5-5s5.1 1.8 5.5 5m.5-4.8c3.6-.4 5.5 1.3 6 4.8", cs2: "M12 3 4.5 6v5c0 5 3.2 8.2 7.5 10 4.3-1.8 7.5-5 7.5-10V6L12 3Zm-3 9 2 2 4-4", trophy: "M8 4h8v4a4 4 0 0 1-8 0V4Zm0 2H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4m-4 2v4m-4 2h8", history: "M4 7V3m0 4h4M4.5 7a8 8 0 1 1-1 7M12 7v5l3 2", calendar: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-11 4h.1m4 0h.1m-4 4h.1", assembly: "M12 3 3 8l9 5 9-5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5", matches: "M4 5h16v14H4zM8 9h8M8 13h5M8 16h3", chevron: "m9 6 6 6-6 6" };
  return <svg aria-hidden="true" className="mad-icon" viewBox="0 0 24 24"><path d={paths[name] ?? paths.matches} /></svg>;
}

function UnavailableSection({ locale, section }: { locale: Locale; section: "achievements" | "history" | "calendar" | "assembly" }) {
  const labels = { ru: ["Этот раздел ещё недоступен", "Источник данных не подключён в этой сборке."], uk: ["Цей розділ ще недоступний", "Джерело даних не підключено в цій збірці."], en: ["This section is not available yet", "A data source is not connected in this build."] } as const;
  const [title, body] = labels[locale];
  return <section className="matches-panel" aria-labelledby={`unavailable-${section}`}><div className="panel-head"><h1 id={`unavailable-${section}`}>{title}</h1></div><div className="home-panel-body"><p className="home-muted">{body}</p></div></section>;
}

function CommunityLifeRoute({ title, locale, children }: { title: string; locale: Locale; children: React.ReactNode }) {
  const synthetic = locale === "en" ? "Synthetic local view" : locale === "uk" ? "Синтетичний локальний перегляд" : "Синтетический локальный просмотр";
  return <section className="community-life-route" aria-labelledby="community-life-heading">
    <div className="page-heading"><div><p className="eyebrow">MAD COMMUNITY</p><h1 id="community-life-heading">{title}</h1></div><span className="demo-badge"><span className="demo-dot" />{synthetic}</span></div>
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
  const calendar = (item: unknown) => isRecord(item) && hasExactKeys(item, ["key", "date", "title", "description", "time"])
    && typeof item.key === "string" && /^synthetic-[a-z0-9-]{1,80}$/.test(item.key)
    && typeof item.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item.date)
    && isLocalizedText(item.title) && isLocalizedText(item.description) && isRecord(item.time)
    && (item.time.status === "unknown" ? hasExactKeys(item.time, ["status"]) : item.time.status === "confirmed" && hasExactKeys(item.time, ["status", "value"]) && typeof item.time.value === "string" && item.time.value.length <= 40);
  const assembly = (item: unknown) => isRecord(item) && hasExactKeys(item, ["key", "title", "summary", "discussion"])
    && typeof item.key === "string" && /^synthetic-[a-z0-9-]{1,80}$/.test(item.key)
    && isLocalizedText(item.title) && isLocalizedText(item.summary) && Array.isArray(item.discussion) && item.discussion.every(isLocalizedText);
  return isCommunityLifeArea(value.chronicle, chronicle) && isCommunityLifeArea(value.calendar, calendar)
    && isCommunityLifeArea(value.assembly, assembly) && isRecord(value.lobby)
    && hasExactKeys(value.lobby, ["status"]) && ["unavailable", "restricted", "error"].includes(String(value.lobby.status));
}
function useCommunityLifeFeed() {
  const [feed, setFeed] = useState<CommunityLifeHomeFeed>(loadingCommunityLifeFeed);
  const [attempt, setAttempt] = useState(0);
  const lastResolvedFeed = useRef<CommunityLifeHomeFeed | null>(null);
  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const load = async () => {
      controller?.abort();
      const request = new AbortController();
      controller = request;
      const current = ++sequence;
      // Keep the last server-confirmed projection while a background read is pending.
      if (lastResolvedFeed.current === null) setFeed(loadingCommunityLifeFeed());
      try {
        const response = await fetch("/api/community-life/home", { method: "GET", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal: request.signal });
        if (disposed || request.signal.aborted || current !== sequence) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            const restricted = failedCommunityLifeFeed("restricted");
            lastResolvedFeed.current = restricted;
            setFeed(restricted);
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
        if (!disposed && current === sequence) timer = window.setTimeout(() => { void load(); }, 5000);
      }
    };
    void load();
    return () => {
      disposed = true;
      sequence++;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
    };
  }, [attempt]);
  return { feed, retry: () => setAttempt(value => value + 1) };
}
function CommunityLifeRetry({ feed, locale, onRetry }: { feed: CommunityLifeHomeFeed; locale: Locale; onRetry: () => void }) {
  const needsRetry = [feed.chronicle.status, feed.calendar.status, feed.assembly.status, feed.lobby.status].some(status => status === "error" || status === "restricted");
  if (!needsRetry) return null;
  return <button className="button quiet" type="button" onClick={onRetry}>{locale === "en" ? "Retry Community Life" : locale === "uk" ? "Повторити завантаження" : "Повторить загрузку"}</button>;
}
function HomeConnectedView({ locale }: { locale: Locale }) {
  const { feed, retry } = useCommunityLifeFeed();
  return <HomeView locale={locale}
    lobbyContent={<CommunityLifeHomeWidgets locale={locale} feed={feed} area="lobby" />}
    communityLifeContent={<><CommunityLifeHomeWidgets locale={locale} feed={feed} area="home" /><CommunityLifeRetry feed={feed} locale={locale} onRetry={retry} /></>} />;
}
function CommunityLifeFeedView({ locale, area }: { locale: Locale; area: "chronicle" | "calendar" | "assembly" }) {
  const { feed, retry } = useCommunityLifeFeed();
  return <><CommunityLifeHomeWidgets locale={locale} feed={feed} area={area} /><CommunityLifeRetry feed={feed} locale={locale} onRetry={retry} /></>;
}

function App() {
  const [locale, setLocale] = useState<Locale>("ru");
  const [section, setSection] = useState<AppSection>(() => sectionFromHash(window.location.hash));
  const [status, setStatus] = useState<ListStatus>("loading");
  const [items, setItems] = useState<MatchListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, DetailLoad>>({});
  const [profileSelection, setProfileSelection] = useState<ProfileSelection | null>(null);
  const [profileLoad, setProfileLoad] = useState<ProfileLoad | null>(null);
  const [listMessage, setListMessage] = useState<"stale-cursor" | "network" | null>(null);
  const t = useMemo(() => copy[locale], [locale]);
  const mobileNavToggleRef = useRef<HTMLButtonElement>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const accessEpoch = useRef(0);
  const listSequence = useRef(0);
  const listAbort = useRef<AbortController | null>(null);
  const detailAborts = useRef(new Map<string, AbortController>());
  const profileAbort = useRef<AbortController | null>(null);
  const profileSequence = useRef(0);
  const projectionContext = useRef<string | null>(null);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => {
    const syncSection = () => setSection(sectionFromHash(window.location.hash));
    window.addEventListener("hashchange", syncSection);
    return () => window.removeEventListener("hashchange", syncSection);
  }, []);

  const discardProtectedData = (nextStatus: ListStatus = "restricted") => {
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null); setPageLoading(false); setListMessage(null); setStatus(nextStatus);
  };

  const discardProtectedDataAfterListFailure = (message: "stale-cursor" | "network") => {
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null);
    setNextCursor(null); setPageLoading(false); setListMessage(message); setStatus("stale");
  };

  const restartForChangedProjection = () => {
    accessEpoch.current += 1;
    listSequence.current += 1;
    listAbort.current?.abort();
    for (const controller of detailAborts.current.values()) controller.abort();
    detailAborts.current.clear();
    profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    projectionContext.current = null;
    setItems([]); setDetails({}); setExpanded(null); setProfileSelection(null); setProfileLoad(null); setNextCursor(null); setPageLoading(false); setListMessage(null); setStatus("loading");
    void loadList(null);
  };

  const loadList = async (cursor: string | null = null) => {
    const sequence = ++listSequence.current;
    const epoch = accessEpoch.current;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    if (cursor === null) {
      setStatus("loading"); setListMessage(null); setNextCursor(null);
      for (const detailController of detailAborts.current.values()) detailController.abort();
      detailAborts.current.clear(); profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null); setDetails({}); setExpanded(null);
    } else setPageLoading(true);
    try {
      const query = new URLSearchParams({ limit: "2" });
      if (cursor !== null) query.set("cursor", cursor);
      const response = await fetch(`/api/matches?${query}`, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      const isCurrent = () => epoch === accessEpoch.current && sequence === listSequence.current && listAbort.current === controller && !controller.signal.aborted;
      if (!isCurrent()) return;
      const body = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!isCurrent()) return;
      if (response.status === 403 || body?.error === "restricted") { discardProtectedData("restricted"); return; }
      if ((response.status === 400 && body?.error === "invalid_cursor") || (response.status === 409 && body?.error === "stale_cursor")) {
        discardProtectedDataAfterListFailure("stale-cursor"); return;
      }
      if (!response.ok) throw new Error("read-failed");
      const page = body as MatchListResponseDto;
      if (!isOpaqueProjectionContext(page.projectionContext) || !Array.isArray(page.items) || !(page.nextCursor === null || (typeof page.nextCursor === "string" && page.nextCursor.length <= 512)) || page.items.some(item => !isListItem(item))) throw new Error("invalid-response");
      if (cursor !== null && projectionContext.current !== page.projectionContext) { restartForChangedProjection(); return; }
      if (!isCurrent()) return;
      setItems(previous => cursor === null ? [...page.items] : [...previous, ...page.items.filter(item => !previous.some(existing => existing.cardRef === item.cardRef))]);
      projectionContext.current = page.projectionContext;
      setNextCursor(page.nextCursor);
      setStatus(page.items.length === 0 && cursor === null ? "empty" : "ready"); setListMessage(null); setPageLoading(false);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      if (epoch !== accessEpoch.current || sequence !== listSequence.current || listAbort.current !== controller || controller.signal.aborted) return;
      discardProtectedDataAfterListFailure("network");
    }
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
      if (response.status === 404 || response.status === 403) { discardProtectedData("restricted"); return; }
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
    if (expanded === item.cardRef) {
      detailAborts.current.get(item.cardRef)?.abort(); detailAborts.current.delete(item.cardRef);
      if (profileSelection?.cardRef === item.cardRef) { profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null); }
      setDetails(previous => { const next = { ...previous }; delete next[item.cardRef]; return next; });
      setExpanded(null); return;
    }
    profileSequence.current += 1; profileAbort.current?.abort(); setProfileSelection(null); setProfileLoad(null);
    setExpanded(item.cardRef);
    void loadCard(item);
  };
  const loadProfile = async (item: MatchListItem, next: Omit<ProfileSelection, "cardRef">) => {
    const selection: ProfileSelection = { cardRef: item.cardRef, ...next };
    setProfileSelection(selection);
    profileAbort.current?.abort();
    const controller = new AbortController(); profileAbort.current = controller;
    const sequence = ++profileSequence.current; const epoch = accessEpoch.current;
    setProfileLoad({ status: "loading" });
    if (selection.period === "custom" && (!selection.from || !selection.to)) { setProfileLoad(null); return; }
    try {
      const query = new URLSearchParams({ period: selection.period });
      if (selection.period === "custom") { query.set("from", selection.from); query.set("to", selection.to); }
      const response = await fetch(`/api/matches/profiles/${encodeURIComponent(selection.profileRef)}?${query}`, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" }, signal: controller.signal });
      const isCurrent = () => epoch === accessEpoch.current && sequence === profileSequence.current && profileAbort.current === controller && !controller.signal.aborted;
      if (!isCurrent()) return;
      const body = await response.json().catch(() => ({} as Record<string, unknown>)) as Record<string, unknown>;
      if (!isCurrent()) return;
      if (response.status === 404 || response.status === 403) { discardProtectedData("restricted"); return; }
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
  const returnFromProfile = () => {
    if (!profileSelection) return;
    const index = profileSelection.participantIndex; profileSequence.current += 1; profileAbort.current?.abort(); profileAbort.current = null;
    setProfileSelection(null); setProfileLoad(null);
    const cardRef = profileSelection.cardRef;
    requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-profile-trigger]"))
      .find(button => button.dataset.profileTriggerCard === cardRef && button.dataset.profileTrigger === String(index))?.focus());
  };
  useEffect(() => {
    if (section === "matches") void loadList(null);
    else discardProtectedData("loading");
  }, [section]);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { setMobileNavOpen(false); mobileNavToggleRef.current?.focus(); } };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavOpen]);

  const text = (key: TextKey) => t[key];
  const outcomeText = (outcome: Outcome) => outcome === "unknown" ? t.noData : outcome === "win" ? t.win : outcome === "draw" ? t.draw : t.loss;
  const renderProjection = (projection: Projection | undefined, item: MatchListItem) => projection && <>
    {projection.composition?.status === "confirmed" && <MatchComposition sides={projection.composition.sides} labels={{ composition: text("composition"), side: text("side"), participants: text("participants"), noData: text("noData") }} />}
    {projection.composition?.status === "unknown" && <InfoGrid columns={1} className="composition-info-grid"><InfoCell label={text("composition")} value="—" unknown unknownLabel={text("noData")} /></InfoGrid>}
    {projection.participants && <MatchParticipantTable participants={projection.participants} triggerCardRef={item.cardRef} labels={{ participant: text("participant"), side: text("side"), currentNickname: text("currentNickname"), role: text("role"), noData: text("noData"), actions: text("actions"), openProfile: text("openProfile"), incomplete: text("incompleteCoverage") }} onOpenProfile={(profileRef, participantIndex) => void loadProfile(item, { profileRef, participantIndex, period: "all", from: "", to: "" })} />}
    {profileSelection?.cardRef === item.cardRef && <section className="profile-statistics matches-panel" aria-labelledby="match-member-profile" aria-busy={profileLoad?.status === "loading"}>
      <div className="panel-head"><div><h3 id="match-member-profile">{profileLoad?.value?.nickname ?? text("participant")}</h3>{profileLoad?.value?.role && <span className="panel-note">{profileLoad.value.role}</span>}</div><button className="button quiet" type="button" onClick={returnFromProfile}>{text("back")}</button></div>
      <div className="match-main profile-period-controls"><label htmlFor="profile-period">{text("profilePeriod")}</label><select id="profile-period" value={profileSelection.period} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: event.target.value as ProfileSelection["period"], from: profileSelection.from, to: profileSelection.to })}>
        <option value="all">{text("periodAll")}</option><option value="current-month">{text("periodMonth")}</option><option value="current-year">{text("periodYear")}</option><option value="custom">{text("periodCustom")}</option>
      </select>
      {profileSelection.period === "custom" && <><label htmlFor="profile-from">{text("from")}</label><input id="profile-from" type="date" value={profileSelection.from} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: profileSelection.period, from: event.target.value, to: profileSelection.to })} /><label htmlFor="profile-to">{text("to")}</label><input id="profile-to" type="date" value={profileSelection.to} onChange={event => void loadProfile(item, { profileRef: profileSelection.profileRef, participantIndex: profileSelection.participantIndex, period: profileSelection.period, from: profileSelection.from, to: event.target.value })} /></>}
      </div>
      {profileLoad?.status === "loading" && <p role="status">{text("loading")}</p>}
      {profileLoad?.status === "error" && <div className="state-inline" role="alert"><span>{text("profileError")}</span><button className="button quiet" type="button" onClick={() => void loadProfile(item, profileSelection)}>{text("retryProfile")}</button></div>}
      {profileLoad?.status === "ready" && <MatchProfileDisplay profile={profileLoad.value!} locale={locale} labels={{ noData: text("noData"), incomplete: text("incompleteCoverage"), matches: text("matches"), wins: text("wins"), draws: text("draws"), losses: text("losses"), kills: text("kills"), deaths: text("deaths"), assists: text("assists"), plusMinus: text("plusMinus"), kd: text("kd"), adr: text("adr"), hs: text("hs"), winRate: text("winRate"), kast: text("kast"), rating: text("rating"), accuracy: text("accuracy"), history: text("historyLabel"), membershipHistory: text("membershipHistory"), present: text("present"), win: text("win"), draw: text("draw"), loss: text("loss") }} />}
    </section>}
  </>;
  const matchSummary = (item: MatchListItem) => {
    const cells: React.ReactNode[] = [];
    if (item.matchDate) cells.push(<InfoCell key="date" label={text("date")} value={item.matchDate.status === "unknown" ? "—" : formatMatchDate(item.matchDate, locale)} unknown={item.matchDate.status === "unknown"} unknownLabel={text("noData")} />);
    if (item.matchFormat !== undefined) cells.push(<InfoCell key="format" label={text("format")} value={item.matchFormat} unknownLabel={text("noData")} />);
    if (item.teams?.status === "unknown") cells.push(<InfoCell key="teams" label={text("teams")} value="—" unknown unknownLabel={text("noData")} />);
    else if (item.teams?.status === "confirmed") {
      const [left, right] = item.teams.sides;
      cells.push(<InfoCell key="teams" label={text("teams")} value={`${left.name ?? `${text("side")} 1`} · ${right.name ?? `${text("side")} 2}`} `} unknownLabel={text("noData")} />);
    }
    if (item.score?.status === "unknown") cells.push(<InfoCell key="score" label={text("score")} value="—" unknown unknownLabel={text("noData")} numeric />);
    else if (item.score?.status === "confirmed") {
      const order = item.score.madSide === 1 ? [1, 0] as const : [0, 1] as const;
      const firstSide = item.teams?.status === "confirmed" ? item.teams.sides[order[0]].name ?? `${text("side")} ${order[0] + 1}` : `${text("side")} ${order[0] + 1}`;
      const secondSide = item.teams?.status === "confirmed" ? item.teams.sides[order[1]].name ?? `${text("side")} ${order[1] + 1}` : `${text("side")} ${order[1] + 1}`;
      cells.push(<InfoCell key="score" label={`${text("score")} · ${firstSide} / ${secondSide}`} value={`${item.score.sides[order[0]].score} : ${item.score.sides[order[1]].score}`} unknownLabel={text("noData")} numeric />);
    }
    if (item.map?.status === "confirmed") cells.push(<InfoCell key="map" label={text("map")} value={item.map.name} unknownLabel={text("noData")} />);
    if (item.map?.status === "unknown") cells.push(<InfoCell key="map" label={text("map")} value="—" unknown unknownLabel={text("noData")} />);
    if (item.result !== undefined) cells.push(<InfoCell key="result" label={text("result")} value={outcomeText(item.result)} unknown={item.result === "unknown"} unknownLabel={text("noData")} status={item.result === "win" ? "positive" : "neutral"} />);
    if (item.concession === "confirmed") cells.push(<InfoCell key="concession" label={text("concession")} value={text("concession")} unknownLabel={text("noData")} status="partial" />);
    if (item.completeness !== undefined) cells.push(<InfoCell key="completeness" label={text("completeness")} value={item.completeness === "complete" ? text("complete") : text("partial")} status={item.completeness === "complete" ? "positive" : "partial"} compact unknownLabel={text("noData")} />);
    return cells;
  };

  const sectionLabel = text(isCs2Section(section) ? "cs2" : section);
  return <div className="app-shell">
    <header className={`topbar ${mobileNavOpen ? "mobile-nav-open" : ""}`}><a className="brand" href="#home" aria-label="M.A.D. — Democracy and Humiliation"><img className="brand-logo" src="/assets/mad-original-logo.png" alt="" /></a><button ref={mobileNavToggleRef} type="button" className="mobile-nav-toggle button" aria-expanded={mobileNavOpen} aria-controls="main-nav-list" aria-label={`${locale === "en" ? "Current section" : locale === "uk" ? "Поточний розділ" : "Текущий раздел"}: ${sectionLabel}. ${locale === "en" ? "Open sections" : locale === "uk" ? "Відкрити розділи" : "Разделы"}`} onClick={() => setMobileNavOpen(open => !open)}><span>{sectionLabel}</span><span className="mobile-menu-label">{locale === "en" ? "Sections" : locale === "uk" ? "Розділи" : "Разделы"}</span></button><nav id="main-nav-list" className="main-nav" aria-label={locale === "en" ? "Main navigation" : locale === "uk" ? "Основна навігація" : "Основная навігація"}>{PRIMARY_NAVIGATION.map(([key, icon]) => { const selected = key === section || key === "cs2" && isCs2Section(section); return <a key={key} className={`nav-button ${selected ? "is-selected" : ""}`} href={`#${key === "cs2" ? "matches" : key}`} aria-current={selected ? "page" : undefined} onClick={() => setMobileNavOpen(false)}><Icon name={icon} /><span>{text(key)}</span></a>; })}</nav><div className="locale-switch" aria-label="Language">{(["ru", "uk", "en"] as Locale[]).map(lang => <button className={`locale-button ${locale === lang ? "is-selected" : ""}`} key={lang} onClick={() => setLocale(lang)} aria-pressed={locale === lang}>{lang.toUpperCase()}</button>)}</div><RadioControl locale={locale} /></header>
    <div className="workspace">
      <main className="content" id={section}>
        {section === "home" ? <HomeConnectedView locale={locale} /> : section === "roster" ? <RosterView locale={locale} /> : section === "analytics" ? <><div className="cs2-section"><div className="cs2-pill"><Icon name="cs2" />{text("cs2")}</div><nav className="section-tabs" aria-label={locale === "en" ? "CS2 sections" : locale === "uk" ? "Розділи CS2" : "Разделы CS2"}><a href="#matches" className="section-tab">{locale === "en" ? "Matches" : locale === "uk" ? "Матчі" : "Матчи"}</a><a href="#analytics" className="section-tab is-selected" aria-current="page">{text("analytics")}</a></nav></div><Cs2AnalyticsView locale={locale} embedded /></> : section === "history" ? <CommunityLifeRoute title={text("history")} locale={locale}><CommunityLifeFeedView locale={locale} area="chronicle" /></CommunityLifeRoute> : section === "calendar" ? <CommunityLifeRoute title={text("calendar")} locale={locale}><CommunityLifeFeedView locale={locale} area="calendar" /></CommunityLifeRoute> : section === "assembly" ? <CommunityLifeRoute title={text("assembly")} locale={locale}><CommunityLifeFeedView locale={locale} area="assembly" /></CommunityLifeRoute> : section !== "matches" ? <UnavailableSection locale={locale} section={section} /> : <>
        <div className="cs2-section"><div className="cs2-pill"><Icon name="cs2" />{text("cs2")}</div><nav className="section-tabs" aria-label={locale === "en" ? "CS2 sections" : locale === "uk" ? "Розділи CS2" : "Разделы CS2"}><a href="#matches" className="section-tab is-selected" aria-current="page">{locale === "en" ? "Matches" : locale === "uk" ? "Матчі" : "Матчи"}</a><a href="#analytics" className="section-tab">{text("analytics")}</a></nav></div>
        <div className="page-heading"><div><h1>{text("title")}</h1></div><div className="heading-meta"><span className="demo-badge"><span className="demo-dot" />{text("mock")}</span><span className="match-count">{t.pageCount(items.length)}</span></div></div>
        <section className="matches-panel" aria-labelledby="list-heading"><div className="panel-head"><div><h2 id="list-heading">{text("all")}</h2><span className="panel-note">{text("line")}</span></div><span className="panel-counter">{String(items.length).padStart(2, "0")}</span></div>
          {(status === "stale" || status === "error") && <div className={`notice ${status === "stale" ? "stale" : "error"}`} role="status"><Icon name="history" />{listMessage === "stale-cursor" ? text("stale") : status === "stale" ? text("staleNetwork") : text("error")}</div>}
          {status === "loading" && <div className="match-list" aria-busy="true" aria-label={text("loading")}>{[0, 1].map(i => <div className="skeleton-card" key={i}><div className="skeleton skeleton-date" /><div className="skeleton skeleton-title" /><div className="skeleton skeleton-score" /></div>)}</div>}
          {status === "empty" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{text("empty")}</h3><p>{text("emptyBody")}</p></div>}
          {status === "error" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{text("error")}</h3><button className="button primary" onClick={() => void loadList(null)}>{text("retry")}</button></div>}
          {status === "restricted" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{text("restricted")}</h3><p>{text("restrictedBody")}</p><button className="button primary" onClick={() => void loadList(null)}>{text("retry")}</button></div>}
          {(status === "ready" || status === "stale") && <div className="match-list">{items.map((item, index) => {
            const expandedItem = expanded === item.cardRef;
            const detail = details[item.cardRef];
            return <article className={`match-card ${expandedItem ? "expanded" : ""}`} key={item.cardRef}>
              <div className="match-topline"><span className="match-index">{String(index + 1).padStart(2, "0")}</span></div>
              <div className="match-main"><strong className="match-title">{text("match")} {String(index + 1).padStart(2, "0")}</strong>{matchSummary(item).length > 0 && <InfoGrid columns={matchSummary(item).length} className="match-info-grid">{matchSummary(item)}</InfoGrid>}</div>
              <button className="button quiet details-button" onClick={() => toggleCard(item)} aria-expanded={expandedItem} aria-controls={`details-${index}`}><Icon name="roster" /><span>{expandedItem ? text("hide") : text("show")}</span></button>
              {expandedItem && <div className="lineup" id={`details-${index}`} aria-busy={detail?.status === "loading"}>
                {(detail?.status === "loading" || detail?.status === "error") && <div className="state-inline">
                  <span role={detail.status === "loading" ? "status" : "alert"}>{text(detail.status === "loading" ? "loading" : "error")}</span>
                  <button className="button quiet" onClick={() => void loadCard(item)}>{text("retry")}</button>
                </div>}
                {detail?.status === "ready" && renderProjection(detail.value, item)}
              </div>}
            </article>;
          })}{status === "stale" && <button className="button" onClick={() => void loadList(null)}>{text("refresh")}</button>}{nextCursor && <button className="button" disabled={pageLoading} onClick={() => void loadList(nextCursor)}>{pageLoading ? text("loading") : text("next")}</button>}</div>}
        </section>
        <footer className="footer"><span>MAD Community Core · API</span><span>{text("mock")}</span></footer>
        </>}
      </main>
    </div>
  </div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
