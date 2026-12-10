import type { RefObject } from "react";
import type { MatchParticipantDto } from "../../../packages/contracts/src/matches-http.js";
import { InfoCell, InfoGrid } from "./info-cell";

export type CompositionSide = { participantCount: number };

export function MatchComposition({ sides, labels }: { sides: readonly CompositionSide[]; labels: { composition: string; side: string; participants: string; noData: string } }) {
  return <InfoGrid columns={sides.length} className="composition-info-grid">
    {sides.map((side, index) => <InfoCell key={index} label={`${labels.composition} · ${labels.side} ${index + 1}`} value={<>{side.participantCount} {labels.participants}</>} numeric unknownLabel={labels.noData} />)}
  </InfoGrid>;
}

export type PreviewMember = {
  displayName: string;
  role: string;
  statisticsByPeriod?: Record<string, { matches: number; wdl: string; kda: string; adr: string; hs: string; winRate: string }>;
  history?: readonly { period: string; result: string; map: string }[];
};

export function MatchParticipantTable({ participants, labels, onOpenProfile }: {
  participants: readonly MatchParticipantDto[];
  labels: { participant: string; side: string; currentNickname: string; role: string; noData: string; actions: string; openProfile: string; incomplete: string };
  onOpenProfile?: (profileRef: string) => void;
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
            {participant.profileRef && onOpenProfile && <button className="button quiet" type="button" onClick={() => onOpenProfile(participant.profileRef!)}>{labels.openProfile}</button>}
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

export function ParticipantRoster({ members, onSelect }: { members: readonly PreviewMember[]; onSelect: (index: number) => void }) {
  return <div className="match-list" aria-label="Синтетический список участников">
    {members.map((member, index) => <article className="match-card" key={index}>
      <div className="match-main"><div><strong className="match-title">{member.displayName}</strong><p className="panel-note">{member.role}</p></div>
        <button className="button quiet" type="button" data-member-trigger={index} onClick={() => onSelect(index)}>Открыть профиль</button>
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
