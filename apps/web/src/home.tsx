import { useEffect, useRef, useState } from "react";
import type { MatchListResponseDto, RosterListResponseDto } from "../../../packages/contracts/src/index.js";
import { ArchiveSummaryPanel } from "./archive-summary";
import { Icon } from "./mad-icon";
import { newestFirst } from "./match-date";
import { MatchSummary } from "./match-summary";
import { isMatchPage } from "./match-projection";
import { isRosterList, rosterUnavailable, rosterUnavailableText } from "./roster-projection";
import { CommunityLifeHomeWidgets, type CommunityLifeHomeFeed } from "./community-life/community-life";
import "./home.css";

type Locale = "ru" | "uk" | "en";
type State = "loading" | "ready" | "empty" | "error" | "restricted" | "unavailable";
const words = {
  ru: { title: "Жизнь MAD", intro: "Главная сообщества", activity: "Активность сообщества", analytics: "Статистика CS2", activityAnalytics: "Сравнение доступной статистики участников CS2.", matches: "Последние матчи", faces: "Лица MAD", record: "Рекорд недели", day: "В этот день", word: "Слово руководства", story: "Моя история", radio: "MAD Radio", unavailable: "Источник пока не подключён", unknown: "Нет данных", loading: "Загрузка…", empty: "Пока нет данных", error: "Не удалось загрузить", restricted: "Доступ ограничен", retry: "Повторить", openMatches: "Все матчи", openRoster: "Открыть ростер", radioInfo: "Радио не подключено в этой сборке", synthetic: "Синтетическая демонстрация" },
  uk: { title: "Життя MAD", intro: "Головна спільноти", activity: "Активність спільноти", analytics: "Статистика CS2", activityAnalytics: "Порівняння доступної статистики учасників CS2.", matches: "Останні матчі", faces: "Обличчя MAD", record: "Рекорд тижня", day: "Цього дня", word: "Слово керівництва", story: "Моя історія", radio: "MAD Radio", unavailable: "Джерело ще не підключено", unknown: "Немає даних", loading: "Завантаження…", empty: "Поки немає даних", error: "Не вдалося завантажити", restricted: "Доступ обмежено", retry: "Повторити", openMatches: "Усі матчі", openRoster: "Відкрити ростер", radioInfo: "Радіо не підключено в цій збірці", synthetic: "Синтетична демонстрація" },
  en: { title: "MAD Life", intro: "Community home", activity: "Community activity", analytics: "CS2 statistics", activityAnalytics: "Compare available CS2 member statistics.", matches: "Latest matches", faces: "MAD Faces", record: "Record of the week", day: "On this day", word: "Leadership note", story: "My story", radio: "MAD Radio", unavailable: "Source not connected yet", unknown: "No data", loading: "Loading…", empty: "No data yet", error: "Could not load", restricted: "Access restricted", retry: "Try again", openMatches: "All matches", openRoster: "Open roster", radioInfo: "Radio is not connected in this build", synthetic: "Synthetic demo" },
} as const satisfies Record<Locale, Record<string, string>>;
type Read<T> = { state: Exclude<State, "ready"> } | { state: "ready"; value: T };

function useHomeList<T extends { items: readonly unknown[] }>(
  url: string | null,
  valid: (value: unknown) => value is T,
) {
  const [result, setResult] = useState<Read<T>>({ state: url ? "loading" : "unavailable" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    let controller: AbortController | undefined;
    let wasHidden = document.visibilityState !== "visible";
    let hasConfirmedResult = false;
    const load = async (background = false) => {
      if (document.visibilityState !== "visible") return;
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal });
        if (signal.aborted) return;
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            hasConfirmedResult = false;
            setResult({ state: "restricted" });
          } else if (!background || !hasConfirmedResult || !(response.status === 408 || response.status === 429 || response.status >= 500)) {
            hasConfirmedResult = false;
            setResult({ state: "error" });
          }
          return;
        }
        const body: unknown = await response.json();
        if (signal.aborted) return;
        if (!valid(body)) { hasConfirmedResult = false; setResult({ state: "error" }); return; }
        hasConfirmedResult = true;
        setResult(body.items.length ? { state: "ready", value: body } : { state: "empty" });
      } catch {
        if (!signal.aborted && (!background || !hasConfirmedResult)) { hasConfirmedResult = false; setResult({ state: "error" }); }
      }
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        controller?.abort();
      } else if (wasHidden) { wasHidden = false; void load(true); }
    };
    const onFocus = () => { if (document.visibilityState === "visible" && wasHidden) { wasHidden = false; void load(true); } };
    if (!wasHidden) void load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [url, valid, attempt]);
  return { result, retry: () => { setResult({ state: "loading" }); setAttempt(value => value + 1); } };
}

function ListMessage({ state, locale, retry }: { state: Exclude<State, "ready">; locale: Locale; retry: () => void }) {
  const t = words[locale];
  return <>
    <p className="home-state" role={state === "error" ? "alert" : "status"}>
      {state === "unavailable" ? rosterUnavailableText[locale] : t[state]}
    </p>
    {state === "error" && <button className="button quiet" type="button" onClick={retry}>{t.retry}</button>}
  </>;
}

function LatestMatches({ locale, onOpenMatch }: { locale: Locale; onOpenMatch: (cardRef: string) => void }) {
  const t = words[locale];
  const { result, retry } = useHomeList<MatchListResponseDto>("/api/matches?limit=4", isMatchPage);
  return <HomePanel title={t.matches} action={<a className="home-text-link" href="#matches">{t.openMatches}</a>}>
    {result.state === "ready" ? <>
      <ul className="home-match-list">
        {newestFirst(result.value.items).slice(0, 4).map(match => <li className="home-match" key={match.cardRef}>
          <a className="home-match-link" href="#matches" onClick={() => onOpenMatch(match.cardRef)}>
            <MatchSummary match={match} locale={locale} compact />
            <span className="sr-only">{locale === "ru" ? "Открыть карточку матча" : locale === "uk" ? "Відкрити картку матчу" : "Open match card"}</span>
          </a>
        </li>)}
      </ul>
      {result.value.nextCursor && <p className="home-muted">{locale === "ru" ? "По текущей странице архива" : locale === "uk" ? "За поточною сторінкою архіву" : "On the current archive page"}</p>}
    </> : <ListMessage state={result.state} locale={locale} retry={retry} />}
  </HomePanel>;
}

function Faces({ locale }: { locale: Locale }) {
  const t = words[locale];
  const { result, retry } = useHomeList<RosterListResponseDto>(rosterUnavailable() ? null : "/api/roster", isRosterList);
  return <HomePanel title={t.faces} action={<a className="home-text-link" href="#roster">{t.openRoster}</a>}>
    {result.state === "ready" ? <ul className="home-faces">
      {result.value.items.slice(0, 8).map((person, index) => <li key={person.profileRef ?? index}>
        {person.nickname || <span aria-label={t.unknown}>—</span>}{person.role && <small>{person.role}</small>}
      </li>)}
    </ul> : <ListMessage state={result.state} locale={locale} retry={retry} />}
  </HomePanel>;
}

export function HomeView({ locale, feed, retry, onOpenMatch }: { locale: Locale; feed: CommunityLifeHomeFeed; retry: React.ReactNode; onOpenMatch: (cardRef: string) => void }) {
  const t = words[locale];
  return <div className="home-page">
    <header className="page-heading home-heading">
      <div><h1>{t.title}</h1><p className="subtitle">{t.intro}</p></div>
      <span className="demo-badge"><span className="demo-dot" />{t.synthetic}</span>
    </header>
    <div className="home-grid">
      <div className="home-column home-column--community">
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="chronicle" />
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="lobby" />
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="assembly" />
        {retry}
      </div>
      <div className="home-column home-column--personal">
        <ArchiveSummaryPanel locale={locale} />
        <HomePanel title={t.activity} action={<a className="home-text-link" href="#analytics">{t.analytics}</a>}><p className="home-muted">{t.activityAnalytics}</p></HomePanel>
        <Faces locale={locale} />
        <HomePanel title={t.story}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <HomePanel title={t.radio}><p className="home-muted">{t.radioInfo}</p></HomePanel>
      </div>
      <div className="home-column home-column--events">
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="upcoming" />
        <HomePanel title={t.day}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <HomePanel title={t.word}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <HomePanel title={t.record}><p className="home-muted">{t.unavailable}</p></HomePanel>
        <LatestMatches locale={locale} onOpenMatch={onOpenMatch} />
      </div>
    </div>
    <footer className="footer"><span>MAD Community Core</span></footer>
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
    <button ref={buttonRef} className="button quiet radio-toggle" type="button" aria-expanded={open} aria-controls="radio-status" onClick={() => setOpen(value => !value)}><Icon name="radio" />{t.radio}</button>
    <div className="radio-status" id="radio-status" role="status" hidden={!open}>
      <strong>{locale === 'ru' ? 'Очередь MAD Radio' : locale === 'uk' ? 'Черга MAD Radio' : 'MAD Radio queue'}</strong>
      <div>{t.radioInfo}</div>
    </div>
  </div>;
}

function HomePanel({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return <section className="matches-panel home-panel" aria-label={title}><div className="panel-head"><h2>{title}</h2>{action}</div><div className="home-panel-body">{children}</div></section>;
}
