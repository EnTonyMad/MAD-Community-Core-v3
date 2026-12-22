import { useState, type RefObject } from "react";
import type { MatchParticipantDto, MatchProfileResponseDto } from "../../../packages/contracts/src/matches-http.js";
import type { RosterMemberDto } from "../../../packages/contracts/src/roster-http.js";
import { InfoCell, InfoGrid } from "./info-cell";
import { formatMatchDate } from "./match-date";

export type CompositionSide = { participantCount: number };

export function MatchComposition({ sides, labels, reversed = false }: { reversed?: boolean; sides: readonly CompositionSide[]; labels: { composition: string; side: string; participants: string; noData: string } }) {
  return <InfoGrid columns={sides.length} className="composition-info-grid">
    {sides.map((_, i) => {
      const index = reversed ? sides.length - 1 - i : i;
      return <InfoCell key={index} label={`${labels.composition} · ${labels.side} ${index + 1}`}
        value={<>{sides[index]!.participantCount} {labels.participants}</>} unknownLabel={labels.noData} />;
    })}
  </InfoGrid>;
}

export type PreviewMember = {
  displayName: string;
  role: string;
  statisticsByPeriod?: Record<string, { matches: number; wdl: string; kda: string; adr: string; hs: string; winRate: string }>;
  history?: readonly { period: string; result: string; map: string }[];
};

export function MatchParticipantTable({ participants, labels, onOpenProfile, triggerCardRef }: {
  participants: readonly MatchParticipantDto[];
  labels: { participant: string; side: string; currentNickname: string; role: string; noData: string; actions: string; openProfile: string; incomplete: string };
  onOpenProfile?: (profileRef: string, index: number) => void;
  triggerCardRef?: string;
}) {
  const hasStats = participants.some(participant => participant.statistics !== undefined);
  const number = (value: number | null | undefined) => value === null || value === undefined ? "—" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
  const ratio = (numerator: number | null | undefined, denominator: number | null | undefined, scale = 1, digits = 1) => {
    if (numerator === null || numerator === undefined || denominator === null || denominator === undefined || denominator <= 0) return "—";
    return `${((numerator / denominator) * scale).toFixed(digits)}${scale === 100 ? "%" : ""}`;
  };
  const metricRatio = (value: NonNullable<MatchParticipantDto["statistics"]>["kast"]) => value.status === "confirmed"
    ? `${ratio(value.numerator, value.denominator, 100, 1)}${value.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—";
  return <div className="player-table-scroll">
    <table className="player-stats-table">
      <caption className="sr-only">{labels.participant} · {labels.side} · {labels.actions}</caption>
      <thead><tr><th scope="col">{labels.participant}</th><th scope="col">{labels.side}</th>{hasStats && <><th scope="col">K / D / A</th><th scope="col">+/-</th><th scope="col">K/D</th><th scope="col">ADR</th><th scope="col">HS%</th><th scope="col">KAST</th><th scope="col">Rating</th><th scope="col">S.ACC</th></>}</tr></thead>
      <tbody>{participants.map((participant, index) => {
        const stats = participant.statistics;
        return <tr key={index}>
          <th scope="row"><span>{participant.matchNickname ?? "—"}</span>
            {participant.currentMadNickname && <small>{labels.currentNickname}: {participant.currentMadNickname}</small>}
            {participant.organizationRole && <small>{labels.role}: {participant.organizationRole}</small>}
            {participant.profileRef && onOpenProfile && <button className="button quiet" type="button" data-profile-trigger={index} data-profile-trigger-card={triggerCardRef} onClick={() => onOpenProfile(participant.profileRef!, index)}>{labels.openProfile}</button>}
          </th>
          <td>{participant.side === null ? "—" : `${labels.side} ${participant.side + 1}`}</td>
          {hasStats && <>
            <td>{stats ? `${number(stats.kills)} / ${number(stats.deaths)} / ${number(stats.assists)}` : "—"}</td>
            <td>{number(stats?.plusMinus)}</td>
            <td>{stats ? ratio(stats.kills, stats.deaths, 1, 2) : "—"}</td>
            <td>{stats ? ratio(stats.damage, stats.roundsPlayed) : "—"}</td>
            <td>{stats ? ratio(stats.headshotKills, stats.kills, 100) : "—"}</td>
            <td>{stats ? metricRatio(stats.kast) : "—"}</td>
            <td>{stats?.rating.status === "confirmed" ? `${stats.rating.value.toFixed(2)}${stats.rating.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—"}</td>
            <td>{stats ? metricRatio(stats.accuracy) : "—"}</td>
          </>}
        </tr>;
      })}</tbody>
    </table>
  </div>;
}

export function MatchProfileDisplay({ profile, locale, period, periodRange, labels }: { profile: MatchProfileResponseDto; locale: "ru" | "uk" | "en"; period: "all" | "current-month" | "current-year" | "previous-month" | "previous-year" | "custom"; periodRange?: { from: string; to: string }; labels: { noData: string; incomplete: string; matches: string; wins: string; draws: string; losses: string; kills: string; deaths: string; assists: string; plusMinus: string; kd: string; adr: string; hs: string; winRate: string; kast: string; rating: string; accuracy: string; history: string; membershipHistory: string; present: string; win: string; draw: string; loss: string; unknownOutcome: string } }) {
  const stats = profile.statistics;
  const fraction = (value: NonNullable<NonNullable<MatchProfileResponseDto["statistics"]>["kd"]>, scale: number, digits: number) => value.status === "confirmed" && value.denominator > 0
    ? `${((value.numerator / value.denominator) * scale).toFixed(digits)}${scale === 100 ? "%" : ""}${value.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—";
  const count = (value: number | null | undefined) => value === null || value === undefined ? "—" : new Intl.NumberFormat(locale === "uk" ? "uk-UA" : locale === "ru" ? "ru-RU" : "en-GB").format(value);
  const cells = stats ? [
    { label: `${labels.matches} · W/D/L`, value: `${stats.matches} · ${stats.wins}/${stats.draws}/${stats.losses}` },
    { label: labels.kills, value: count(stats.kills) }, { label: labels.deaths, value: count(stats.deaths) }, { label: labels.assists, value: count(stats.assists) },
    { label: labels.plusMinus, value: stats.plusMinus === null ? "—" : `${count(stats.plusMinus)}${stats.plusMinusCoverage === "incomplete" ? ` · ${labels.incomplete}` : ""}`, unknown: stats.plusMinusCoverage === "unknown" },
    { label: labels.kd, value: fraction(stats.kd, 1, 2), unknown: stats.kd.status === "unknown" },
    { label: labels.adr, value: fraction(stats.adr, 1, 1), unknown: stats.adr.status === "unknown" },
    { label: labels.hs, value: fraction(stats.headshotPercent, 100, 1), unknown: stats.headshotPercent.status === "unknown" },
    { label: labels.winRate, value: fraction(stats.winPercent, 100, 1), unknown: stats.winPercent.status === "unknown" },
    { label: labels.kast, value: fraction(stats.kast, 100, 1), unknown: stats.kast.status === "unknown" },
    { label: labels.rating, value: stats.rating.status === "confirmed" ? `${stats.rating.value.toFixed(2)}${stats.rating.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—", unknown: stats.rating.status === "unknown" },
    { label: labels.accuracy, value: fraction(stats.accuracy, 100, 1), unknown: stats.accuracy.status === "unknown" },
  ] : [];
  const wrappedText = {
    ru: { title: "Личный MAD Wrapped", summaryTitle: "Исходы за выбранный период", eligible: "Пригодные матчи", known: "Матчи с известным исходом", unknown: "Неизвестный исход", wdl: "Победы / ничьи / поражения", coverage: "Охват доступной истории", coverageUnknown: "Неизвестен", noKnownOutcomes: "Нет известных исходов для расчёта WIN%", scope: "Счётчики относятся только к разрешённым матчам профиля; полнота истории неизвестна." },
    uk: { title: "Особистий MAD Wrapped", summaryTitle: "Результати за вибраний період", eligible: "Придатні матчі", known: "Матчі з відомим результатом", unknown: "Невідомий результат", wdl: "Перемоги / нічиї / поразки", coverage: "Охоплення доступної історії", coverageUnknown: "Невідоме", noKnownOutcomes: "Немає відомих результатів для розрахунку WIN%", scope: "Лічильники стосуються лише дозволених матчів профілю; повнота історії невідома." },
    en: { title: "Personal MAD Wrapped", summaryTitle: "Outcomes for selected period", eligible: "Eligible matches", known: "Matches with known outcome", unknown: "Unknown outcome", wdl: "Wins / draws / losses", coverage: "Available history coverage", coverageUnknown: "Unknown", noKnownOutcomes: "No known outcomes to calculate WIN%", scope: "Counts cover only authorized profile matches; completeness of the history is unknown." },
  }[locale];
  const wrapped = stats?.wrapped;
  const isWrappedPeriod = period === "current-month" || period === "current-year" || period === "previous-month" || period === "previous-year";
  const showWrapped = isWrappedPeriod && wrapped !== undefined;
  const showOutcomeSummary = !isWrappedPeriod && (period === "all" || period === "custom") && wrapped !== undefined;
  const wrappedPeriodLabel = period === "current-month" ? (locale === "en" ? "Current month · Europe/Kyiv" : locale === "uk" ? "Поточний місяць · Europe/Kyiv" : "Текущий месяц · Europe/Kyiv")
    : period === "current-year" ? (locale === "en" ? "Current year · Europe/Kyiv" : locale === "uk" ? "Поточний рік · Europe/Kyiv" : "Текущий год · Europe/Kyiv")
      : period === "previous-month" ? (locale === "en" ? "Previous month · Europe/Kyiv" : locale === "uk" ? "Попередній місяць · Europe/Kyiv" : "Предыдущий месяц · Europe/Kyiv")
        : period === "previous-year" ? (locale === "en" ? "Previous year · Europe/Kyiv" : locale === "uk" ? "Попередній рік · Europe/Kyiv" : "Предыдущий год · Europe/Kyiv") : "";
  const exclusiveEndText = locale === "en" ? "to exclusive" : locale === "uk" ? "до не включно" : "не включая конечную дату";
  const winValue = wrapped?.winPercent !== null && wrapped?.winPercent !== undefined && Number.isFinite(wrapped.winPercent)
    ? `${wrapped.winPercent.toFixed(1)}%` : "—";
  const formatCount = (value: number | undefined) => value === undefined ? "—" : new Intl.NumberFormat(locale === "uk" ? "uk-UA" : locale === "ru" ? "ru-RU" : "en-GB").format(value);
  return <section className="profile-statistics" aria-label={labels.history}>
    {stats && <><InfoGrid columns={4} className="profile-stats-grid">{cells.map(cell => <InfoCell key={cell.label} label={cell.label} value={cell.value} unknown={cell.unknown ?? cell.value === "—"} unknownLabel={labels.noData} numeric />)}</InfoGrid>{stats.completeness === "incomplete" && <p className="panel-note">{labels.incomplete}</p>}</>}
    {showWrapped && wrapped && <section className="matches-panel profile-wrapped" aria-label={wrappedText.title}>
      <div className="panel-head"><h3>{wrappedText.title}</h3><span className="panel-note">{wrappedPeriodLabel}{(period === "previous-month" || period === "previous-year") && periodRange && <><br />{periodRange.from} — {periodRange.to} · {exclusiveEndText}</>}</span></div>
      {stats ? <><InfoGrid columns={2}>
        <InfoCell label={wrappedText.eligible} value={formatCount(wrapped.eligibleMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.known} value={formatCount(wrapped.knownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.unknown} value={formatCount(wrapped.unknownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.wdl} value={`${formatCount(wrapped.confirmedOutcomes.wins)} / ${formatCount(wrapped.confirmedOutcomes.draws)} / ${formatCount(wrapped.confirmedOutcomes.losses)}`} numeric unknownLabel={labels.noData} />
        <InfoCell label={labels.winRate} value={winValue} unknown={winValue === "—"} numeric unknownLabel={wrappedText.noKnownOutcomes} />
        <InfoCell label={wrappedText.coverage} value={wrapped.coverage === "unknown" ? wrappedText.coverageUnknown : "—"} unknown={wrapped.coverage !== "unknown"} unknownLabel={wrappedText.scope} />
      </InfoGrid><p className="archive-summary__note">{wrappedText.scope}</p></> : <p className="analytics-state" role="status">— · {labels.noData}</p>}
    </section>}
    {showOutcomeSummary && wrapped && <section className="matches-panel profile-outcome-summary" aria-label={wrappedText.summaryTitle}>
      <div className="panel-head"><h3>{wrappedText.summaryTitle}</h3></div>
      <InfoGrid columns={2}>
        <InfoCell label={wrappedText.eligible} value={formatCount(wrapped.eligibleMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.known} value={formatCount(wrapped.knownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.unknown} value={formatCount(wrapped.unknownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.wdl} value={`${formatCount(wrapped.confirmedOutcomes.wins)} / ${formatCount(wrapped.confirmedOutcomes.draws)} / ${formatCount(wrapped.confirmedOutcomes.losses)}`} numeric unknownLabel={labels.noData} />
        <InfoCell label={labels.winRate} value={winValue} unknown={winValue === "—"} numeric unknownLabel={wrappedText.noKnownOutcomes} />
        <InfoCell label={wrappedText.coverage} value={wrapped.coverage === "unknown" ? wrappedText.coverageUnknown : "—"} unknown={wrapped.coverage !== "unknown"} unknownLabel={wrappedText.scope} />
      </InfoGrid>
      <p className="archive-summary__note">{wrappedText.scope}</p>
    </section>}
    <h3>{labels.history}</h3>
    {profile.history?.length ? <ul>{profile.history.map((row, index) => <li key={index}>{row.date ? formatMatchDate(row.date, locale) : "—"} · {row.result === "win" ? labels.win : row.result === "draw" ? labels.draw : row.result === "loss" ? labels.loss : row.result === "unknown" ? labels.unknownOutcome : "—"} · {row.map?.status === "confirmed" ? row.map.name : "—"}</li>)}</ul> : <p>— · {labels.noData}</p>}
    <h3>{labels.membershipHistory}</h3>
    {profile.membershipHistory === "unknown" || profile.membershipHistory === undefined ? <p>— · {labels.noData}</p> : <ul>{profile.membershipHistory.map((period, index) => <li key={index}>{formatMatchDate(period.from, locale)} — {period.to ? formatMatchDate(period.to, locale) : labels.present}</li>)}</ul>}
  </section>;
}

export function ParticipantRoster({ members, onSelect }: { members: readonly PreviewMember[]; onSelect: (index: number) => void }) {
  return <div className="match-list" aria-label="Синтетический список участников">
    {members.map((member, index) => <article className="match-card" key={index}>
      <div className="match-main"><div><strong className="match-title">{member.displayName}</strong><p className="panel-note">{member.role}</p></div>
        <button className="button quiet" type="button" data-member-trigger={index} onClick={() => onSelect(index)}>Открыть профиль</button>
      </div>
    </article>)}
  </div>;
}

// Only the isolated Preview exposes this image endpoint. The opaque reference is
// already part of the public roster; Steam IDs never reach the browser.
export function RosterAvatar({ profileRef, large = false }: { profileRef: string | undefined; large?: boolean }) {
  const [failedRef, setFailedRef] = useState<string>();
  if (!profileRef || !/^preview-[0-9a-f]{64}$/.test(profileRef)) return null;
  return <span className={large ? "roster-avatar roster-avatar--large" : "roster-avatar"} aria-hidden="true">
    <span className="roster-avatar-fallback">MAD</span>
    {failedRef !== profileRef && <img className="roster-avatar-image" src={`/api/roster/avatars/${profileRef}`} alt="" loading={large ? "eager" : "lazy"} decoding="async" onError={() => setFailedRef(profileRef)} />}
  </span>;
}

export function ActiveMemberRoster({ members, labels, onSelect }: { members: readonly RosterMemberDto[]; labels: { roster: string; unknown: string; role: string; open: string }; onSelect: (member: RosterMemberDto, index: number) => void }) {
  return <div className="match-list" aria-label={labels.roster}>
    {members.map((member, index) => <article className="match-card" key={member.profileRef ?? `member-${index}`}>
      <div className="roster-member-row">
        <div className="roster-member-identity roster-member-identity--avatar">
          <RosterAvatar profileRef={member.profileRef} />
          <div className="roster-member-name"><strong className="match-title">{member.nickname ?? "—"}{member.nickname === null || member.nickname === undefined ? <span className="sr-only"> {labels.unknown}</span> : null}</strong>
          {member.role && <p className="panel-note">{member.role}</p>}</div>
        </div>
        {member.profileRef && <button className="button quiet" type="button" data-roster-profile-trigger={index} onClick={() => onSelect(member, index)}>{labels.open}</button>}
      </div>
    </article>)}
  </div>;
}

export function ParticipantProfile({ member, onBack, headingRef, period, onPeriodChange }: { member: PreviewMember; onBack: () => void; headingRef: RefObject<HTMLHeadingElement | null>; period: string; onPeriodChange: (period: string) => void }) {
  const noData = "Нет данных";
  const stats = member.statisticsByPeriod?.[period];
  const history = member.history?.filter(row => period === "all" || row.period === period) ?? [];
  return <section className="matches-panel" aria-labelledby="synthetic-member-profile">
    <div className="panel-head"><div><h2 ref={headingRef} id="synthetic-member-profile" tabIndex={-1}>{member.displayName}</h2><span className="panel-note">{member.role}</span></div></div>
    <div className="match-main"><label htmlFor="synthetic-profile-period">Период статистики</label><select id="synthetic-profile-period" value={period} onChange={event => onPeriodChange(event.target.value)}><option value="all">Всё время</option><option value="current-month">Текущий месяц · Europe/Kyiv</option><option value="current-year">Текущий год · Europe/Kyiv</option></select></div>
    <InfoGrid columns={4} className="preview-info-grid">
      <InfoCell label="Matches · W/D/L" value={stats ? `${stats.matches} · ${stats.wdl}` : "—"} unknown={!stats} unknownLabel={noData} numeric />
      <InfoCell label="K / D / A" value={stats?.kda ?? "—"} unknown={!stats} unknownLabel={noData} numeric />
      <InfoCell label="ADR" value={stats?.adr ?? "—"} unknown={!stats || stats.adr === "—"} unknownLabel={noData} numeric />
      <InfoCell label="HS% · WIN%" value={stats ? `${stats.hs} · ${stats.winRate}` : "—"} unknown={!stats} unknownLabel={noData} numeric />
    </InfoGrid>
    <section className="match-main" aria-label="Синтетическая история матчей"><h3>История · синтетическая витрина</h3>{history.length ? <ul>{history.map((row, index) => <li key={index}>{row.result} · {row.map}</li>)}</ul> : <p>— · {noData}</p>}</section>
    <div className="match-main"><button className="button quiet" type="button" onClick={onBack}>Вернуться к ростеру</button></div>
  </section>;
}
