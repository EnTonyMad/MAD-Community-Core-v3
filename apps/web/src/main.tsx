import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { mockMatchRepository, type MatchRecord } from "./mock-match-repository";
import "./style.css";

type Locale = "ru" | "uk" | "en";
type ViewState = "ready" | "loading" | "empty" | "error" | "restricted" | "stale" | "recalculating";
const copy = {
  ru: { home: "Главная", roster: "Ростер", cs2: "CS2", achievements: "Достижения", history: "Хроника", calendar: "Календарь", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧИ", title: "Матчи MAD", subtitle: "Архив матчей сообщества", mock: "Демонстрационные данные", all: "Все матчи", loading: "Загружаем матчи…", empty: "Матчей пока нет", emptyBody: "Когда появятся доступные матчи, они будут показаны здесь.", error: "Не удалось загрузить матчи", retry: "Повторить", restricted: "Доступ ограничен", restrictedBody: "Список матчей недоступен в этой демонстрации.", stale: "Показаны сохранённые данные. Они могут быть устаревшими.", recalculating: "Статистика пересчитывается. Показатели могут обновиться.", confirmed: "Подтверждён", partial: "Неполные данные", rosterLabel: "Состав", hide: "Свернуть состав", show: "Показать состав", noData: "Нет данных", unknown: "Неизвестно", map: "Карта", result: "Результат", metrics: "Показатели игрока · mock", close: "К списку матчей", state: "Демо-состояние списка", ready: "Список матчей", count: "2 матча", group: "Комьюнити", line: "MAD Line", kills: "Убийства", deaths: "Смерти", assists: "Помощь", rating: "Рейтинг" },
  uk: { home: "Головна", roster: "Ростер", cs2: "CS2", achievements: "Досягнення", history: "Хроніка", calendar: "Календар", assembly: "MAD Assembly", eyebrow: "CS2 / МАТЧІ", title: "Матчі MAD", subtitle: "Архів матчів спільноти", mock: "Демонстраційні дані", all: "Усі матчі", loading: "Завантажуємо матчі…", empty: "Матчів поки немає", emptyBody: "Коли з’являться доступні матчі, їх буде показано тут.", error: "Не вдалося завантажити матчі", retry: "Повторити", restricted: "Доступ обмежено", restrictedBody: "Список матчів недоступний у цій демонстрації.", stale: "Показано збережені дані. Вони можуть бути застарілими.", recalculating: "Статистика перераховується. Показники можуть оновитися.", confirmed: "Підтверджено", partial: "Неповні дані", rosterLabel: "Склад", hide: "Згорнути склад", show: "Показати склад", noData: "Немає даних", unknown: "Невідомо", map: "Мапа", result: "Результат", metrics: "Показники гравця · mock", close: "До списку матчів", state: "Демо-стан списку", ready: "Список матчів", count: "2 матчі", group: "Спільнота", line: "MAD Line", kills: "Вбивства", deaths: "Смерті", assists: "Підтримки", rating: "Рейтинг" },
  en: { home: "Home", roster: "Roster", cs2: "CS2", achievements: "Achievements", history: "Chronicle", calendar: "Calendar", assembly: "MAD Assembly", eyebrow: "CS2 / MATCHES", title: "MAD matches", subtitle: "Community match archive", mock: "Demo data", all: "All matches", loading: "Loading matches…", empty: "No matches yet", emptyBody: "Available matches will appear here.", error: "Could not load matches", retry: "Try again", restricted: "Access restricted", restrictedBody: "The match list is unavailable in this demo.", stale: "Showing saved data. It may be out of date.", recalculating: "Statistics are recalculating. Values may update.", confirmed: "Confirmed", partial: "Partial data", rosterLabel: "Lineup", hide: "Hide lineup", show: "Show lineup", noData: "No data", unknown: "Unknown", map: "Map", result: "Result", metrics: "Player stats · mock", close: "Back to matches", state: "List demo state", ready: "Match list", count: "2 matches", group: "Community", line: "MAD Line", kills: "Kills", deaths: "Deaths", assists: "Assists", rating: "Rating" },
};
type TextKey = keyof typeof copy.ru;

function Icon({ name }: { name: string }) {
  const paths: Record<string, string> = { home: "M3 10.5 12 3l9 7.5M5.5 9v11h13V9M9 20v-6h6v6", roster: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM2.5 20c.4-3.2 2.2-5 5.5-5s5.1 1.8 5.5 5m.5-4.8c3.6-.4 5.5 1.3 6 4.8", cs2: "M12 3 4.5 6v5c0 5 3.2 8.2 7.5 10 4.3-1.8 7.5-5 7.5-10V6L12 3Zm-3 9 2 2 4-4", trophy: "M8 4h8v4a4 4 0 0 1-8 0V4Zm0 2H4v2a4 4 0 0 0 4 4m8-6h4v2a4 4 0 0 1-4 4m-4 2v4m-4 2h8", history: "M4 7V3m0 4h4M4.5 7a8 8 0 1 1-1 7M12 7v5l3 2", calendar: "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16m-11 4h.1m4 0h.1m-4 4h.1", assembly: "M12 3 3 8l9 5 9-5-9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5", matches: "M4 5h16v14H4zM8 9h8M8 13h5M8 16h3", chevron: "m9 6 6 6-6 6", back: "m15 18-6-6 6-6M9 12h11", shield: "M12 3 4.5 6v5c0 5 3.2 8.2 7.5 10 4.3-1.8 7.5-5 7.5-10V6L12 3Zm0 5v5m0 3h.1" };
  return <svg aria-hidden="true" className="mad-icon" viewBox="0 0 24 24"><path d={paths[name] ?? paths.matches} /></svg>;
}

function App() {
  const [locale, setLocale] = useState<Locale>("ru");
  const [state, setState] = useState<ViewState>("ready");
  const [openMatch, setOpenMatch] = useState<string | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobileNavToggleRef = useRef<HTMLButtonElement>(null);
  const [reload, setReload] = useState(0);
  const [matches, setMatches] = useState<MatchRecord[]>([]);
  const t = useMemo(() => copy[locale], [locale]);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  useEffect(() => { void mockMatchRepository.list().then(setMatches); }, []);
  useEffect(() => {
    if (!mobileNavOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMobileNavOpen(false);
      mobileNavToggleRef.current?.focus();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [mobileNavOpen]);
  const text = (key: TextKey) => t[key];
  const teamName = (name: string) => name === "Unknown" ? t.unknown : name;
  const retry = () => { setState("loading"); window.setTimeout(() => { setState("ready"); setReload((value) => value + 1); }, 550); };

  return <div className="app-shell">
    <header className={`topbar ${mobileNavOpen ? "mobile-nav-open" : ""}`}><a className="brand" href="#matches" aria-label="M.A.D. — Democracy and Humiliation"><img className="brand-logo" src="/assets/mad-original-logo.png" alt="" /></a><button ref={mobileNavToggleRef} type="button" className="mobile-nav-toggle button" aria-expanded={mobileNavOpen} aria-controls="main-nav-list" aria-label={`${locale === "en" ? "Current section" : locale === "uk" ? "Поточний розділ" : "Текущий раздел"}: ${text("cs2")}. ${locale === "en" ? "Open sections" : locale === "uk" ? "Відкрити розділи" : "Открыть разделы"}`} onClick={() => setMobileNavOpen((open) => !open)}><span>{text("cs2")}</span><span className="mobile-menu-label">{locale === "en" ? "Sections" : locale === "uk" ? "Розділи" : "Разделы"}</span></button><nav id="main-nav-list" className="main-nav" aria-label={locale === "en" ? "Main navigation" : locale === "uk" ? "Основна навігація" : "Основная навигация"}>{([["home", "home"], ["roster", "roster"], ["cs2", "cs2"], ["achievements", "trophy"], ["history", "history"], ["calendar", "calendar"], ["assembly", "assembly"]] as const).map(([key, icon]) => <a key={key} className={`nav-button ${key === "cs2" ? "is-selected" : ""}`} href="#matches" aria-current={key === "cs2" ? "page" : undefined} onClick={() => setMobileNavOpen(false)}><span>{text(key)}</span></a>)}</nav><div className="locale-switch" aria-label="Language">{(["ru", "uk", "en"] as Locale[]).map((lang) => <button className={`locale-button ${locale === lang ? "is-selected" : ""}`} key={lang} onClick={() => setLocale(lang)} aria-pressed={locale === lang}>{lang.toUpperCase()}</button>)}</div></header>
    <div className="workspace">
      <aside className="side-rail"><div className="side-heading">{text("cs2")}</div><a className="side-link selected" href="#matches"><Icon name="matches" /><span>{locale === "en" ? "Matches" : locale === "uk" ? "Матчі" : "Матчи"}</span></a><a className="side-link" href="#matches"><span className="side-indent">{locale === "en" ? "Statistics" : locale === "uk" ? "Статистика" : "Статистика"}</span></a><div className="side-bottom"><span className="status-dot" />{text("group")}</div></aside>
      <main className="content" id="matches">
        <div className="breadcrumbs"><span>{text("cs2")}</span><Icon name="chevron" /><strong>{locale === "en" ? "Matches" : locale === "uk" ? "Матчі" : "Матчи"}</strong></div>
        <div className="page-heading"><div><div className="eyebrow"><Icon name="matches" />{text("eyebrow")}</div><h1>{text("title")}</h1><p className="subtitle">{text("subtitle")}</p></div><div className="heading-meta"><span className="demo-badge"><span className="demo-dot" />{text("mock")}</span><span className="match-count">{text("count")}</span></div></div>
        <section className="matches-panel" aria-labelledby="list-heading"><div className="panel-head"><div><h2 id="list-heading">{text("all")}</h2><span className="panel-note">{text("line")}</span></div><span className="panel-counter">02</span></div>
          {(state === "stale" || state === "recalculating") && <div className={`notice ${state}`} role="status"><Icon name={state === "stale" ? "history" : "matches"} />{text(state)}</div>}
          {state === "loading" && <div className="match-list" aria-busy="true" aria-label={text("loading")}>{[0, 1].map((i) => <div className="skeleton-card" key={i}><div className="skeleton skeleton-date" /><div className="skeleton skeleton-title" /><div className="skeleton skeleton-score" /></div>)}</div>}
          {state === "empty" && <div className="state-card"><span className="state-icon"><Icon name="matches" /></span><h3>{text("empty")}</h3><p>{text("emptyBody")}</p></div>}
          {state === "error" && <div className="state-card"><span className="state-icon"><Icon name="shield" /></span><h3>{text("error")}</h3><button className="button primary" onClick={retry}>{text("retry")}</button></div>}
          {state === "restricted" && <div className="state-card"><span className="state-icon"><Icon name="shield" /></span><h3>{text("restricted")}</h3><p>{text("restrictedBody")}</p></div>}
          {(state === "ready" || state === "stale" || state === "recalculating") && <div className="match-list">{matches.map((match, index) => <article className={`match-card ${openMatch === match.id ? "expanded" : ""}`} key={`${match.id}-${reload}`}>
            <div className="match-topline"><span className="match-index">{String(index + 1).padStart(2, "0")}</span><time dateTime={match.date}>{new Intl.DateTimeFormat(locale, { day: "2-digit", month: "long", year: "numeric" }).format(new Date(`${match.date}T12:00:00Z`))}</time><span className={`match-status ${match.status}`}>{match.status === "confirmed" ? text("confirmed") : text("partial")}</span></div>
            <div className="match-main"><div className="team-names"><strong>{match.left}</strong><span className="versus">VS</span><strong>{teamName(match.right)}</strong></div><div className={`score-block ${match.score ? "known" : "unknown"}`}><span className="score-label">{text("result")}</span><strong aria-label={match.score ? `${match.score[0]} : ${match.score[1]}` : text("noData")}>{match.score ? `${match.score[0]} : ${match.score[1]}` : "—"}</strong>{!match.score && <span className="sr-only">{text("noData")}</span>}</div><div className="match-meta">{match.map ? <><span className="meta-label">{text("map")}</span><strong>{match.map}</strong></> : <><span className="meta-label">{text("map")}</span><strong className="unknown-text">— <span className="sr-only">{text("noData")}</span></strong></>}</div><button className="button quiet details-button" onClick={() => setOpenMatch(openMatch === match.id ? null : match.id)} aria-expanded={openMatch === match.id} aria-controls={`lineup-${match.id}`}><Icon name="roster" /><span>{openMatch === match.id ? text("hide") : text("show")}</span></button><button className="open-match" onClick={() => setOpenMatch(openMatch === match.id ? null : match.id)} aria-expanded={openMatch === match.id} aria-controls={`lineup-${match.id}`} aria-label={`${text("all")}: ${match.left} — ${match.right}` }><Icon name="chevron" /></button></div>
            {openMatch === match.id && <div className="lineup" id={`lineup-${match.id}`}><h3>{text("rosterLabel")}</h3><div className="lineup-teams">{match.teams.map((team) => <div className="lineup-team" key={team.name}><strong>{teamName(team.name)}</strong>{team.players.length ? <ul>{team.players.map((player) => <li key={player}>{player}</li>)}</ul> : <span className="unknown-text">— <span className="sr-only">{text("noData")}</span></span>}</div>)}</div><div className="lineup-detail"><h3>{text("metrics")}</h3><div className="stat-grid">{match.stats.map((stat) => <div className="stat-cell" key={stat.label}><span>{text(stat.label as TextKey)}</span><strong>{stat.value === null ? <><span aria-hidden="true">—</span><span className="sr-only">{text("noData")}</span></> : stat.value}</strong></div>)}</div>{match.stats.some((stat) => stat.value === null) && <p className="stat-unknown-note" aria-hidden="true">— {text("noData")}</p>}<div className="demo-note"><span className="demo-dot" />{text("mock")}</div></div></div>}
          </article>)}</div>}
        </section>
        <details className="demo-controls"><summary>{text("state")}</summary><div className="state-actions">{(["ready", "loading", "empty", "error", "restricted", "stale", "recalculating"] as ViewState[]).map((item) => <button key={item} className={`button ${state === item ? "is-selected" : ""}`} aria-pressed={state === item} onClick={() => item === "loading" ? retry() : setState(item)}>{text(item)}</button>)}</div></details>
        <footer className="footer"><span>MAD Community Core · Mock UI</span><span>{text("mock")}</span></footer>
      </main>
    </div>

  </div>;
}

createRoot(document.getElementById("root")!).render(<React.StrictMode><App /></React.StrictMode>);
