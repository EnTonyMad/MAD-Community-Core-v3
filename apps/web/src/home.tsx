import { useEffect, useRef, useState } from "react";
import type { MatchListItemDto, MatchListResponseDto, RosterListResponseDto } from "../../../packages/contracts/src/index.js";
import type { MatchDateDto } from "../../../packages/contracts/src/matches-http.js";
import { InfoCell, InfoGrid } from "./info-cell";
import { ArchiveSummaryPanel } from "./archive-summary";
import "./home.css";

type Locale = "ru" | "uk" | "en";
type State = "loading" | "ready" | "empty" | "error" | "restricted";
type Copy = { [key: string]: string };
const words: Record<Locale, Copy> = {
  ru: { title: "MAD Community", intro: "Главная сообщества", activity: "Активность сообщества", analytics: "Статистика CS2", activityAnalytics: "Сравнение доступной статистики участников CS2.", matches: "Последние матчи", events: "Ближайшие события", faces: "Лица MAD", record: "Рекорд недели", day: "В этот день", word: "Слово руководства", story: "Моя история", lobby: "Lobby", radio: "MAD Radio", unavailable: "Источник пока недоступен", unknown: "Нет данных", loading: "Загрузка…", empty: "Пока нет данных", error: "Не удалось загрузить", restricted: "Доступ ограничен", retry: "Повторить", map: "Карта", result: "Исход", date: "Дата", teams: "Команды", win: "Победа", draw: "Ничья", loss: "Поражение", openMatches: "Все матчи", openRoster: "Открыть ростер", radioInfo: "Радио не подключено в этой сборке", synthetic: "Синтетическая демонстрация" },
  uk: { title: "MAD Community", intro: "Головна спільноти", activity: "Активність спільноти", analytics: "Статистика CS2", activityAnalytics: "Порівняння доступної статистики учасників CS2.", matches: "Останні матчі", events: "Найближчі події", faces: "Обличчя MAD", record: "Рекорд тижня", day: "Цього дня", word: "Слово керівництва", story: "Моя історія", lobby: "Lobby", radio: "MAD Radio", unavailable: "Джерело поки недоступне", unknown: "Немає даних", loading: "Завантаження…", empty: "Поки немає даних", error: "Не вдалося завантажити", restricted: "Доступ обмежено", retry: "Повторити", map: "Мапа", result: "Результат", date: "Дата", teams: "Команди", win: "Перемога", draw: "Нічия", loss: "Поразка", openMatches: "Усі матчі", openRoster: "Відкрити ростер", radioInfo: "Радіо не підключено в цій збірці", synthetic: "Синтетична демонстрація" },
  en: { title: "MAD Community", intro: "Community home", activity: "Community activity", analytics: "CS2 statistics", activityAnalytics: "Compare available CS2 member statistics.", matches: "Latest matches", events: "Upcoming events", faces: "MAD Faces", record: "Record of the week", day: "On this day", word: "Leadership note", story: "My story", lobby: "Lobby", radio: "MAD Radio", unavailable: "Source is not available yet", unknown: "No data", loading: "Loading…", empty: "No data yet", error: "Could not load", restricted: "Access restricted", retry: "Try again", map: "Map", result: "Outcome", date: "Date", teams: "Teams", win: "Win", draw: "Draw", loss: "Loss", openMatches: "All matches", openRoster: "Open roster", radioInfo: "Radio is not connected in this build", synthetic: "Synthetic demo" },
};
type Read<T> = { state: State; value: T };
const emptyMatches: Read<MatchListItemDto[]> = { state: "loading", value: [] };
const emptyRoster: Read<NonNullable<RosterListResponseDto["items"]>> = { state: "loading", value: [] };

async function readJson(url: string, signal: AbortSignal) {
  const response = await fetch(url, { method: "GET", credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal });
  let body: unknown;
  try { body = await response.json(); } catch { body = null; }
  return { response, body };
}
function isMatches(value: unknown): value is MatchListResponseDto {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return typeof body.projectionContext === "string" && Array.isArray(body.items) && body.items.every(item => !!item && typeof item === "object" && typeof (item as Record<string, unknown>).cardRef === "string");
}
function isRoster(value: unknown): value is RosterListResponseDto {
  if (!value || typeof value !== "object") return false;
  const body = value as Record<string, unknown>;
  return typeof body.projectionContext === "string" && Array.isArray(body.items) && body.items.every(item => !!item && typeof item === "object");
}
function StateText({ state, t }: { state: State; t: Copy }) {
  if (state === "loading") return <p className="home-state" role="status">{t.loading}</p>;
  if (state === "empty") return <p className="home-state">{t.empty}</p>;
  if (state === "restricted") return <p className="home-state">{t.restricted}</p>;
  if (state === "error") return <p className="home-state" role="alert">{t.error}</p>;
  return null;
}
function Unknown({ label, unknownLabel }: { label: string; unknownLabel: string }) { return <InfoCell label={label} value="—" unknown unknownLabel={unknownLabel} />; }
function formatPeriod(value: MatchDateDto | undefined, locale: Locale): string | null {
  if (!value || value.status === "unknown") return null;
  if (value.precision === "year") return String(value.year);
  const datePart = value.precision === "date-time" ? value.instant.slice(0, 10) : value.precision === "day" ? value.day : `${value.month}-01`;
  const date = new Date(`${datePart}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale === "uk" ? "uk-UA" : locale === "ru" ? "ru-RU" : "en-GB", { year: "numeric", month: value.precision === "month" ? "long" : "short", ...(value.precision === "month" ? {} : { day: "numeric" }), timeZone: "UTC" }).format(date);
}

export function HomeView({ locale, lobbyContent, communityLifeContent }: { locale: Locale; lobbyContent?: React.ReactNode; communityLifeContent?: React.ReactNode }) {
  const t = words[locale];
  const [matches, setMatches] = useState(emptyMatches);
  const [roster, setRoster] = useState(emptyRoster);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setMatches(emptyMatches); setRoster(emptyRoster);
    const loadMatches = async () => {
      try {
        const { response, body } = await readJson("/api/matches?limit=4", controller.signal);
        if (!response.ok) { setMatches({ state: response.status === 403 ? "restricted" : "error", value: [] }); return; }
        if (!isMatches(body)) { setMatches({ state: "error", value: [] }); return; }
        setMatches({ state: body.items.length ? "ready" : "empty", value: body.items.slice(0, 4) });
      } catch { if (!controller.signal.aborted) setMatches({ state: "error", value: [] }); }
    };
    const loadRoster = async () => {
      try {
        const { response, body } = await readJson("/api/roster", controller.signal);
        if (!response.ok) { setRoster({ state: response.status === 403 ? "restricted" : "error", value: [] }); return; }
        if (!isRoster(body)) { setRoster({ state: "error", value: [] }); return; }
        setRoster({ state: body.items.length ? "ready" : "empty", value: body.items });
      } catch { if (!controller.signal.aborted) setRoster({ state: "error", value: [] }); }
    };
    void loadMatches(); void loadRoster();
    return () => controller.abort();
  }, [retry]);
  const matchResult = (result: string | undefined) => result === "win" ? t.win : result === "draw" ? t.draw : result === "loss" ? t.loss : "—";
  return <div className="home-page">
    <header className="home-heading"><div><p className="eyebrow">MAD COMMUNITY</p><h1>{t.title}</h1><p className="subtitle">{t.intro}</p></div><span className="demo-badge"><span className="demo-dot" />{t.synthetic}</span></header>
    <div className="home-grid">
      <div className="home-column">
        <ArchiveSummaryPanel locale={locale} />
        <HomePanel title={t.activity!} action={<a className="home-text-link" href="#analytics">{t.analytics}</a>}><p className="home-muted">{t.activityAnalytics}</p></HomePanel>
        <HomePanel title={t.faces!} action={<a className="home-text-link" href="#roster">{t.openRoster}</a>}>
          {roster.state === "ready" ? <ul className="home-faces">{roster.value.slice(0, 8).map((person, index) => <li key={person.profileRef ?? index}>{person.nickname || <span aria-label={t.unknown}>—</span>}{person.role && <small>{person.role}</small>}</li>)}</ul> : <StateText state={roster.state} t={t} />}
          {(roster.state === "error" || roster.state === "restricted") && <button className="button quiet" onClick={() => setRetry(value => value + 1)}>{t.retry}</button>}
        </HomePanel>
        <HomePanel title={t.record!}><p className="home-muted">{t.unavailable}</p></HomePanel>
      </div>
      <div className="home-column">
        <HomePanel title={t.matches!} action={<a className="home-text-link" href="#matches">{t.openMatches}</a>}>
          <StateText state={matches.state} t={t} />
          {(matches.state === "error" || matches.state === "restricted") && <button className="button quiet" onClick={() => setRetry(value => value + 1)}>{t.retry}</button>}
          {matches.state === "ready" && <div className="home-match-list">{matches.value.map((match, index) => {
            const cells = [];
            const sides = match.score?.status === "confirmed" ? match.score.sides : null;
            const madSide = match.score?.status === "confirmed" ? match.score.madSide ?? 0 : 0;
            const score = sides ? `${sides[madSide]?.score ?? "—"} : ${sides[1 - madSide]?.score ?? "—"}` : "—";
            const map = match.map?.status === "confirmed" ? match.map.name : null;
            const period = formatPeriod(match.matchDate, locale);
            const teams = match.teams?.status === "confirmed" ? match.teams.sides.map(side => side.name || "—").join(" / ") : null;
            cells.push(<InfoCell key="score" label={t.result!} value={<span className="home-result">{matchResult(match.result)}{sides ? ` · ${score}` : ""}</span>} unknown={match.result === undefined || match.result === "unknown"} unknownLabel={t.unknown!} />);
            if (period) cells.push(<InfoCell key="period" label={t.date!} value={period} unknownLabel={t.unknown!} />); else cells.push(<Unknown key="period" label={t.date!} unknownLabel={t.unknown!} />);
            if (map) cells.push(<InfoCell key="map" label={t.map!} value={map} unknownLabel={t.unknown!} />); else cells.push(<Unknown key="map" label={t.map!} unknownLabel={t.unknown!} />);
            if (teams) cells.push(<InfoCell key="teams" label={t.teams!} value={teams} unknownLabel={t.unknown!} />);
            return <article className="home-match" key={match.cardRef}><span className="home-match-index">{String(index + 1).padStart(2, "0")}</span><InfoGrid columns={cells.length} className="home-match-info">{cells}</InfoGrid></article>;
          })}</div>}
        </HomePanel>
        <HomePanel title={t.events!}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <HomePanel title={t.day!}><p className="home-muted">{t.unavailable}</p></HomePanel>
      </div>
      <div className="home-column">
        <HomePanel title={t.word!}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <HomePanel title={t.story!}><p className="home-muted">{t.unavailable}</p></HomePanel>
        {lobbyContent ?? <HomePanel title={t.lobby!}><p className="home-muted">{t.unavailable}</p></HomePanel>}
        <HomePanel title={t.radio!}><RadioPlaceholder t={t} /></HomePanel>
      </div>
    </div>
    {communityLifeContent}
    <footer className="footer"><span>MAD Community Core</span><span>{t.synthetic}</span></footer>
  </div>;
}

export function RadioControl({ locale }: { locale: Locale }) {
  const t = words[locale];
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); buttonRef.current?.focus(); }
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);
  return <div className="radio-control" data-open={open}>
    <button ref={buttonRef} className="button quiet radio-toggle" type="button" aria-expanded={open} aria-controls="radio-status" onClick={() => setOpen(value => !value)}>{t.radio}</button>
    {open && <div className="radio-status" id="radio-status" role="status"><strong>{t.radio}</strong><span>{t.radioInfo}</span></div>}
  </div>;
}

function HomePanel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="matches-panel home-panel"><div className="panel-head"><h2>{title}</h2>{action}</div><div className="home-panel-body">{children}</div></section>;
}
function RadioPlaceholder({ t }: { t: Copy }) { return <p className="home-muted">{t.unavailable}</p>; }
