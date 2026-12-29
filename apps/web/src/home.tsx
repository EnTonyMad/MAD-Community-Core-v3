import { useEffect, useRef, useState } from "react";
import type { MatchListResponseDto, RosterListResponseDto } from "../../../packages/contracts/src/index.js";
import { ArchiveSummaryPanel } from "./archive-summary";
import { Icon } from "./mad-icon";
import { MatchSummary } from "./match-summary";
import { RosterAvatar } from "./roster-profile";
import { isMatchPage } from "./match-projection";
import { parseRetryAfterDeadline } from "./retry-after";
import { isRosterList, rosterUnavailable, rosterUnavailableText } from "./roster-projection";
import { SteamJourneyEntry, type SteamJourneyState } from "./steam-journey-entry";
import { CommunityLifeHomeWidgets, type CommunityLifeHomeFeed } from "./community-life/community-life";
import {
  HomeAchievementsCard,
  HomeAssemblyCard,
  HomeCharterCard,
  HomeChronicleCard,
  HomeMediaCard,
  HomeWeeklyRecordCard,
} from "./community-life/home-live-widgets";
import "./home.css";

type Locale = "ru" | "uk" | "en";
type State = "loading" | "ready" | "empty" | "error" | "restricted" | "unavailable";
const discordOnlineCopy = {
  ru: { title: "Discord Online", unavailable: "Недоступно: не подключены доверенный источник актуального голосового снимка и утверждённая область каналов." },
  uk: { title: "Discord Online", unavailable: "Недоступно: не підключено довірене джерело актуального голосового знімка та затверджену область каналів." },
  en: { title: "Discord Online", unavailable: "Unavailable: the trusted live voice snapshot source and approved channel scope are not connected." },
} as const satisfies Record<Locale, { title: string; unavailable: string }>;
const words = {
  ru: { title: "Жизнь MAD", intro: "Главная сообщества", activity: "Активность сообщества", analytics: "Статистика CS2", activityAnalytics: "Сравнение доступной статистики участников CS2.", matches: "Последние матчи", faces: "Лица MAD", record: "Рекорд недели", day: "В этот день", word: "Слово руководства", story: "Моя история", radio: "MAD Radio", unavailable: "Источник пока не подключён", unknown: "Нет данных", loading: "Загрузка…", empty: "Пока нет данных", error: "Не удалось загрузить", restricted: "Доступ ограничен", retry: "Проверить снова", retryWait: "Повторная проверка временно ограничена", workerUnavailable: "Worker недоступен или не сконфигурирован для чтения (503 service_unavailable). Защищённые карточки очищены.", openMatches: "Все матчи", openRoster: "Открыть ростер", radioInfo: "Радио не подключено в этой сборке" },
  uk: { title: "Життя MAD", intro: "Головна спільноти", activity: "Активність спільноти", analytics: "Статистика CS2", activityAnalytics: "Порівняння доступної статистики учасників CS2.", matches: "Останні матчі", faces: "Обличчя MAD", record: "Рекорд тижня", day: "Цього дня", word: "Слово керівництва", story: "Моя історія", radio: "MAD Radio", unavailable: "Джерело ще не підключено", unknown: "Немає даних", loading: "Завантаження…", empty: "Поки немає даних", error: "Не вдалося завантажити", restricted: "Доступ обмежено", retry: "Перевірити знову", retryWait: "Повторну перевірку тимчасово обмежено", workerUnavailable: "Worker недоступний або не сконфігурований для читання (503 service_unavailable). Захищені картки очищено.", openMatches: "Усі матчі", openRoster: "Відкрити ростер", radioInfo: "Радіо не підключено в цій збірці" },
  en: { title: "MAD Life", intro: "Community home", activity: "Community activity", analytics: "CS2 statistics", activityAnalytics: "Compare available CS2 member statistics.", matches: "Latest matches", faces: "MAD Faces", record: "Record of the week", day: "On this day", word: "Leadership note", story: "My story", radio: "MAD Radio", unavailable: "Source not connected yet", unknown: "No data", loading: "Loading…", empty: "No data yet", error: "Could not load", restricted: "Access restricted", retry: "Check again", retryWait: "Retry is temporarily limited", workerUnavailable: "Worker is unavailable or not configured for reads (503 service_unavailable). Protected cards were cleared.", openMatches: "All matches", openRoster: "Open roster", radioInfo: "Radio is not connected in this build" },
} as const satisfies Record<Locale, Record<string, string>>;
type Read<T> = { state: Exclude<State, "ready"> } | { state: "ready"; value: T };
let homeMatchesRetryNotBefore = 0;
const HOME_MATCH_REQUEST_TIMEOUT_MS = 12_000;

function useHomeMatches<T extends { items: readonly unknown[] }>(
  url: string | null,
  valid: (value: unknown) => value is T,
) {
  const [result, setResult] = useState<Read<T>>({ state: url ? "loading" : "unavailable" });
  const [attempt, setAttempt] = useState(0);
  const [retryDeadline, setRetryDeadline] = useState(0);
  const [retryReady, setRetryReady] = useState(true);
  useEffect(() => {
    if (!url) return;
    let controller: AbortController | undefined;
    let wasHidden = document.visibilityState !== "visible";
    let hasConfirmedResult = false;
    let inFlight = false;
    let sequence = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryNotBefore = homeMatchesRetryNotBefore;
    const current = (id: number, signal: AbortSignal) => id === sequence && !signal.aborted;
    const setRetryAfter = (header: string | null) => {
      if (header === null) return;
      retryNotBefore = parseRetryAfterDeadline(header, Date.now());
      homeMatchesRetryNotBefore = retryNotBefore;
      setRetryDeadline(retryNotBefore);
      setRetryReady(false);
      if (retryTimer) clearTimeout(retryTimer);
      const updateRetryReady = () => {
        const remaining = retryNotBefore - Date.now();
        if (remaining <= 0) { setRetryReady(true); return; }
        retryTimer = setTimeout(updateRetryReady, Math.min(remaining, 2_147_000_000));
      };
      updateRetryReady();
    };
    if (retryNotBefore > Date.now()) {
      setResult({ state: "error" });
      setRetryDeadline(retryNotBefore);
      setRetryReady(false);
      const updateRetryReady = () => {
        const remaining = retryNotBefore - Date.now();
        if (remaining <= 0) { setRetryReady(true); return; }
        retryTimer = setTimeout(updateRetryReady, Math.min(remaining, 2_147_000_000));
      };
      updateRetryReady();
    } else {
      retryNotBefore = 0;
      homeMatchesRetryNotBefore = 0;
    }
    const load = async (background = false) => {
      if (document.visibilityState !== "visible" || inFlight || Date.now() < retryNotBefore) return;
      inFlight = true;
      const id = ++sequence;
      const requestController = new AbortController();
      controller = requestController;
      const { signal } = requestController;
      let timedOut = false;
      const requestTimer = setTimeout(() => {
        if (id !== sequence || signal.aborted) return;
        timedOut = true;
        requestController.abort();
      }, HOME_MATCH_REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal });
        if (!current(id, signal)) return;
        if (!response.ok) {
          if (response.status === 429 || response.status === 503) setRetryAfter(response.headers.get("Retry-After"));
          if (response.status === 401 || response.status === 403) {
            hasConfirmedResult = false;
            setResult({ state: "restricted" });
          } else if (response.status === 503) {
            let workerUnavailable = false;
            try {
              const body: unknown = await response.json();
              workerUnavailable = !!body && typeof body === "object" && (body as Record<string, unknown>).error === "service_unavailable";
            } catch { /* A non-contract 503 remains a temporary read error. */ }
            if (!current(id, signal)) return;
            if (workerUnavailable) {
              hasConfirmedResult = false;
              setResult({ state: "unavailable" });
            } else {
              hasConfirmedResult = false;
              setResult({ state: "error" });
            }
          } else {
            hasConfirmedResult = false;
            setResult({ state: "error" });
          }
          return;
        }
        const body: unknown = await response.json();
        if (!current(id, signal)) return;
        if (!valid(body)) { hasConfirmedResult = false; setResult({ state: "error" }); return; }
        hasConfirmedResult = true;
        retryNotBefore = 0;
        homeMatchesRetryNotBefore = 0;
        setRetryDeadline(0);
        setRetryReady(true);
        setResult(body.items.length ? { state: "ready", value: body } : { state: "empty" });
      } catch {
        if (current(id, signal) && (!background || !hasConfirmedResult)) { hasConfirmedResult = false; setResult({ state: "error" }); }
      } finally {
        clearTimeout(requestTimer);
        if (id === sequence) {
          inFlight = false;
          if (timedOut && !hasConfirmedResult) setResult({ state: "error" });
        }
      }
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") {
        wasHidden = true;
        controller?.abort();
        sequence++;
        inFlight = false;
      } else if (wasHidden) { wasHidden = false; void load(true); }
    };
    const onFocus = () => { if (document.visibilityState === "visible" && wasHidden) { wasHidden = false; void load(true); } };
    if (!wasHidden) void load();
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      controller?.abort();
      sequence++;
      inFlight = false;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onHidden);
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [url, valid, attempt]);
  return { result, retryDeadline, retryReady, retry: () => { if (!retryReady) return; setResult({ state: "loading" }); setAttempt(value => value + 1); } };
}

function useHomeList<T extends { items: readonly unknown[] }>(url: string | null, valid: (value: unknown) => value is T) {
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

function ListMessage({ state, locale, retry, retryReady = true, retryDeadline = 0, matches = false }: { state: Exclude<State, "ready">; locale: Locale; retry: () => void; retryReady?: boolean; retryDeadline?: number; matches?: boolean }) {
  const t = words[locale];
  const retryable = matches && (state === "restricted" || state === "unavailable" || state === "error");
  return <>
    <p className="home-state" role={state === "error" ? "alert" : "status"}>
      {matches && state === "unavailable" ? t.workerUnavailable : state === "unavailable" ? rosterUnavailableText[locale] : t[state]}
    </p>
    {retryable && <>
      {!retryReady && <p className="home-muted" role="status">{t.retryWait}{retryDeadline ? ` (${Math.max(1, Math.ceil((retryDeadline - Date.now()) / 1000))}s)` : ""}</p>}
      <button className="button quiet" type="button" onClick={retry} disabled={!retryReady}>{t.retry}</button>
    </>}
  </>;
}

function LatestMatches({ locale, onOpenMatch }: { locale: Locale; onOpenMatch: (cardRef: string) => void }) {
  const t = words[locale];
  const { result, retry, retryReady, retryDeadline } = useHomeMatches<MatchListResponseDto>("/api/matches?limit=4", isMatchPage);
  return <HomePanel title={t.matches} action={<a className="home-text-link" href="#matches">{t.openMatches}</a>}>
    {result.state === "ready" ? <>
      <ul className="home-match-list">
        {result.value.items.slice(0, 4).map(match => <li className="home-match" key={match.cardRef}>
          <a className="home-match-link" href="#matches" onClick={() => onOpenMatch(match.cardRef)}>
            <MatchSummary match={match} locale={locale} compact />
            <span className="sr-only">{locale === "ru" ? "Открыть карточку матча" : locale === "uk" ? "Відкрити картку матчу" : "Open match card"}</span>
          </a>
        </li>)}
      </ul>
      {result.value.nextCursor && <p className="home-muted">{locale === "ru" ? "По текущей странице архива" : locale === "uk" ? "За поточною сторінкою архіву" : "On the current archive page"}</p>}
    </> : <ListMessage state={result.state} locale={locale} retry={retry} retryReady={retryReady} retryDeadline={retryDeadline} matches />}
  </HomePanel>;
}

type HomeFace = RosterListResponseDto["items"][number];

// Sample keys and the selected profile stay in memory; history contains only the return marker.
let faceReturn: { marker: string; profileRef: string; sampleKeys: readonly string[] } | undefined;

function homeFaceKeys(items: readonly HomeFace[]) {
  const anonymousOccurrences = new Map<string, number>();
  return items.map(person => {
    if (person.profileRef) return `profile:${person.profileRef}`;
    const identity = `unlinked:${person.nickname ?? ""}\u0000${person.role ?? ""}`;
    const occurrence = anonymousOccurrences.get(identity) ?? 0;
    anonymousOccurrences.set(identity, occurrence + 1);
    return `${identity}\u0000${occurrence}`;
  });
}

function selectHomeFaces(items: readonly HomeFace[], previousKeys?: readonly string[]) {
  const keys = homeFaceKeys(items);
  const current = new Map<string, HomeFace>();
  keys.forEach((key, index) => {
    const person = items[index];
    if (person && !current.has(key)) current.set(key, person);
  });
  if (previousKeys) {
    const selected = previousKeys.filter(key => current.has(key));
    if (current.size < 8) {
      const seen = new Set(selected);
      for (const key of keys) if (!seen.has(key)) { selected.push(key); seen.add(key); }
    }
    return selected;
  }

  const candidates = [...current.keys()];
  for (let index = candidates.length - 1; index > 0; index--) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    const currentKey = candidates[index];
    const swapKey = candidates[swapIndex];
    if (currentKey !== undefined && swapKey !== undefined) {
      candidates[index] = swapKey;
      candidates[swapIndex] = currentKey;
    }
  }
  return candidates.slice(0, 8);
}

function resolveHomeFaces(items: readonly HomeFace[], sampleKeys: readonly string[]) {
  const keys = homeFaceKeys(items);
  const current = new Map<string, HomeFace>();
  keys.forEach((key, index) => {
    const person = items[index];
    if (person && !current.has(key)) current.set(key, person);
  });
  return sampleKeys.map(key => current.get(key)).filter((person): person is HomeFace => person !== undefined);
}

function Faces({ locale, onOpenProfile, result, retry }: { locale: Locale; onOpenProfile: (profileRef: string) => void; result: Read<RosterListResponseDto>; retry: () => void }) {
  const t = words[locale];
  const [sampleKeys, setSampleKeys] = useState<readonly string[] | null>(null);
  const rosterLink = useRef<HTMLAnchorElement>(null);
  const returnButton = useRef<HTMLButtonElement>(null);
  const target = faceReturn && window.history.state?.madFaceReturn === faceReturn.marker
    ? faceReturn.profileRef : undefined;
  useEffect(() => {
    if (result.state === "loading") return;
    const returning = faceReturn && window.history.state?.madFaceReturn === faceReturn.marker ? faceReturn : undefined;
    if (result.state === "ready" && sampleKeys === null) {
      setSampleKeys(selectHomeFaces(result.value.items, returning?.sampleKeys));
      return;
    }
    faceReturn = undefined;
    if (target && (document.activeElement === document.body || document.activeElement?.id === "home")) {
      (returnButton.current ?? rosterLink.current)?.focus();
    }
  }, [result.state, sampleKeys, target]);

  const sampledFaces = result.state === "ready" && sampleKeys !== null
    ? resolveHomeFaces(result.value.items, sampleKeys) : [];

  const openFace = (profileRef: string) => {
    faceReturn = undefined;
    try {
      const marker = crypto.randomUUID();
      window.history.replaceState({ ...window.history.state, madFaceReturn: marker }, "");
      faceReturn = { marker, profileRef, sampleKeys: sampleKeys ?? [] };
    } catch {
      // History may be unavailable in a restricted browser. Still open the profile.
    }
    onOpenProfile(profileRef);
  };
  return <HomePanel title={t.faces} action={<a ref={rosterLink} className="home-text-link" href="#roster">{t.openRoster}</a>}>
    {result.state === "ready" ? <ul className="home-faces">
      {sampledFaces.map((person, index) => <li key={person.profileRef ?? sampleKeys?.[index] ?? index}>
        {person.profileRef
          ? <button className="home-face-link" type="button" ref={person.profileRef === target ? returnButton : undefined} onClick={() => openFace(person.profileRef!)}><RosterAvatar profileRef={person.profileRef} compact /><span>{person.nickname || <span aria-label={t.unknown}>—</span>}</span></button>
          : person.nickname || <span aria-label={t.unknown}>—</span>}{person.role && <small>{person.role}</small>}
      </li>)}
    </ul> : <ListMessage state={result.state} locale={locale} retry={retry} />}
  </HomePanel>;
}

export function HomeView({ locale, feed, retry, onOpenMatch, onOpenAnniversary, onOpenProfile }: { locale: Locale; feed: CommunityLifeHomeFeed; retry: React.ReactNode; onOpenMatch: (cardRef: string) => void; onOpenAnniversary: (entryId: string) => void; onOpenProfile: (profileRef: string) => void }) {
  const t = words[locale];
  const [summaryAccessDenied, setSummaryAccessDenied] = useState(false);
  // The same validated, session-protected roster read drives Faces and the sign-in entry.
  const roster = useHomeList<RosterListResponseDto>(rosterUnavailable() ? null : "/api/roster", isRosterList);
  const steamState: SteamJourneyState = roster.result.state === "ready" || roster.result.state === "empty" ? "authorized"
    : roster.result.state === "restricted" ? "denied" : roster.result.state === "unavailable" ? "worker-unavailable"
      : roster.result.state === "error" ? "error" : "checking";
  return <>
    <SteamJourneyEntry locale={locale} home state={steamState} />
    <div className="home-page">
    <header className="page-heading home-heading">
      <div><h1>{t.title}</h1><p className="subtitle">{t.intro}</p></div>
    </header>
    <div className="home-grid">
      <div className="home-column home-column--personal">
        <Faces locale={locale} onOpenProfile={onOpenProfile} result={roster.result} retry={roster.retry} />
        <LatestMatches locale={locale} onOpenMatch={onOpenMatch} />
        <ArchiveSummaryPanel locale={locale} mode="home-compact" onAccessStateChange={setSummaryAccessDenied} />
        <HomeMediaCard locale={locale} />
      </div>
      <div className="home-column home-column--community">
        <HomeChronicleCard locale={locale} feed={feed} onOpenAnniversary={onOpenAnniversary} />
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="lobby" />
        <HomeAssemblyCard locale={locale} feed={feed} />
        <HomePanel title={discordOnlineCopy[locale].title}>
          <p className="home-muted" role="status">{discordOnlineCopy[locale].unavailable}</p>
        </HomePanel>
        {retry}
      </div>
      <div className="home-column home-column--events">
        <CommunityLifeHomeWidgets locale={locale} feed={feed} area="upcoming" />
        <HomeCharterCard locale={locale} />
        <HomeWeeklyRecordCard locale={locale} accessDenied={summaryAccessDenied} />
        <HomeAchievementsCard locale={locale} />
      </div>
    </div>
    <footer className="footer"><span>MAD Community Core</span></footer>
    </div>
  </>;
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
