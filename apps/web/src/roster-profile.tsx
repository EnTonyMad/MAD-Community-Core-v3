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
  labels: { participant: string; side: string; currentNickname: string; role: string; noData: string; actions: string; openProfile: string; profileAction: string; incomplete: string };
  onOpenProfile?: (profileRef: string, index: number) => void;
  triggerCardRef?: string;
}) {
  const hasStats = participants.some(participant => participant.statistics !== undefined);
  const showSide = participants.some(participant => participant.side !== null);
  const showAdr = participants.some(participant => {
    const stats = participant.statistics;
    return (typeof stats?.adr === "number" && Number.isFinite(stats.adr))
      || (stats?.damage !== null && stats?.damage !== undefined && stats.roundsPlayed !== null && stats.roundsPlayed !== undefined && stats.roundsPlayed > 0);
  });
  const showHs = participants.some(participant => {
    const stats = participant.statistics;
    return (typeof stats?.hsPercent === "number" && Number.isFinite(stats.hsPercent))
      || (stats?.headshotKills !== null && stats?.headshotKills !== undefined && stats.kills !== null && stats.kills !== undefined && stats.kills > 0);
  });
  const showKast = participants.some(participant => {
    const stats = participant.statistics;
    return (typeof stats?.kastPercent === "number" && Number.isFinite(stats.kastPercent))
      || stats?.kast.status === "confirmed";
  });
  const showRating = participants.some(participant => participant.statistics?.rating.status === "confirmed");
  const showAccuracy = participants.some(participant => {
    const stats = participant.statistics;
    return (typeof stats?.sAccPercent === "number" && Number.isFinite(stats.sAccPercent))
      || stats?.accuracy.status === "confirmed";
  });
  const missingMetrics = hasStats ? [
    !showAdr ? "ADR" : null,
    !showHs ? "HS%" : null,
    !showKast ? "KAST" : null,
    !showRating ? "Rating" : null,
    !showAccuracy ? "S.ACC" : null,
  ].filter((name): name is string => name !== null) : [];
  const hasWideColumns = showSide || showAdr || showHs || showKast || showRating || showAccuracy;
  const number = (value: number | null | undefined) => value === null || value === undefined ? "—" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value);
  const signedNumber = (value: number | null | undefined) => value === null || value === undefined ? "—" : `${value > 0 ? "+" : ""}${number(value)}`;
  const ratio = (numerator: number | null | undefined, denominator: number | null | undefined, scale = 1, digits = 1) => {
    if (numerator === null || numerator === undefined || denominator === null || denominator === undefined || denominator <= 0) return "—";
    return `${((numerator / denominator) * scale).toFixed(digits)}${scale === 100 ? "%" : ""}`;
  };
  const metricRatio = (value: NonNullable<MatchParticipantDto["statistics"]>["kast"]) => value.status === "confirmed"
    ? `${ratio(value.numerator, value.denominator, 100, 1)}${value.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—";
  const formatAdr = (stats: NonNullable<MatchParticipantDto["statistics"]>) =>
    typeof stats.adr === "number" && Number.isFinite(stats.adr) ? stats.adr.toFixed(1) : ratio(stats.damage, stats.roundsPlayed);
  const formatHs = (stats: NonNullable<MatchParticipantDto["statistics"]>) =>
    typeof stats.hsPercent === "number" && Number.isFinite(stats.hsPercent)
      ? `${Number.isInteger(stats.hsPercent) ? stats.hsPercent : stats.hsPercent.toFixed(1)}%`
      : ratio(stats.headshotKills, stats.kills, 100);
  const formatKast = (stats: NonNullable<MatchParticipantDto["statistics"]>) =>
    typeof stats.kastPercent === "number" && Number.isFinite(stats.kastPercent)
      ? `${Number.isInteger(stats.kastPercent) ? stats.kastPercent : stats.kastPercent.toFixed(1)}%`
      : metricRatio(stats.kast);
  const formatAccuracy = (stats: NonNullable<MatchParticipantDto["statistics"]>) =>
    typeof stats.sAccPercent === "number" && Number.isFinite(stats.sAccPercent)
      ? `${Number.isInteger(stats.sAccPercent) ? stats.sAccPercent : stats.sAccPercent.toFixed(1)}%`
      : metricRatio(stats.accuracy);
  return <>
    <div className="player-table-scroll">
      <table className={`player-stats-table${hasWideColumns ? " player-stats-table--wide" : " player-stats-table--compact"}`}>
        <caption className="sr-only">{labels.participant} · {labels.side} · {labels.actions}</caption>
        <thead>
          <tr>
            <th scope="col">{labels.participant}</th>
            {showSide && <th scope="col">{labels.side}</th>}
            {hasStats && <>
              <th scope="col" className="player-stats-num">K/D/A</th>
              <th scope="col" className="player-stats-num">+/-</th>
              <th scope="col" className="player-stats-num">K/D</th>
              {showAdr && <th scope="col" className="player-stats-num">ADR</th>}
              {showHs && <th scope="col" className="player-stats-num">HS%</th>}
              {showKast && <th scope="col" className="player-stats-num">KAST</th>}
              {showRating && <th scope="col" className="player-stats-num">Rating</th>}
              {showAccuracy && <th scope="col" className="player-stats-num">S.ACC</th>}
            </>}
          </tr>
        </thead>
        <tbody>{participants.map((participant, index) => {
          const stats = participant.statistics;
          const primaryName = participant.matchNickname ?? participant.currentMadNickname ?? "—";
          const showCurrentNickname = Boolean(
            participant.matchNickname
            && participant.currentMadNickname
            && participant.matchNickname !== participant.currentMadNickname,
          );
          const plusMinusClass = stats?.plusMinus === null || stats?.plusMinus === undefined
            ? "player-stats-num"
            : stats.plusMinus > 0
              ? "player-stats-num player-stats-num--pos"
              : stats.plusMinus < 0
                ? "player-stats-num player-stats-num--neg"
                : "player-stats-num";
          return <tr key={participant.profileRef ?? index}>
            <th scope="row">
              <div className="player-identity">
                <RosterAvatar profileRef={participant.profileRef} compact />
                <div className="player-identity__text">
                  <span className="player-identity__name">{primaryName}</span>
                  {showCurrentNickname && <small className="player-identity__meta">{labels.currentNickname}: {participant.currentMadNickname}</small>}
                  {participant.organizationRole && <small className="player-identity__meta">{participant.organizationRole}</small>}
                </div>
                {participant.profileRef && onOpenProfile && <button className="button quiet compact player-profile-button" type="button" aria-label={`${labels.openProfile}: ${primaryName}`} data-profile-trigger={index} data-profile-trigger-card={triggerCardRef} onClick={() => onOpenProfile(participant.profileRef!, index)}>{labels.profileAction}</button>}
              </div>
            </th>
            {showSide && <td>{participant.side === null ? "—" : `${labels.side} ${participant.side + 1}`}</td>}
            {hasStats && <>
              <td className="player-stats-num">{stats ? `${number(stats.kills)}/${number(stats.deaths)}/${number(stats.assists)}` : "—"}</td>
              <td className={plusMinusClass}>{signedNumber(stats?.plusMinus)}</td>
              <td className="player-stats-num">{stats ? ratio(stats.kills, stats.deaths, 1, 2) : "—"}</td>
              {showAdr && <td className="player-stats-num">{stats ? formatAdr(stats) : "—"}</td>}
              {showHs && <td className="player-stats-num">{stats ? formatHs(stats) : "—"}</td>}
              {showKast && <td className="player-stats-num">{stats ? formatKast(stats) : "—"}</td>}
              {showRating && <td className="player-stats-num">{stats?.rating.status === "confirmed" ? `${stats.rating.value.toFixed(2)}${stats.rating.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—"}</td>}
              {showAccuracy && <td className="player-stats-num">{stats ? formatAccuracy(stats) : "—"}</td>}
            </>}
          </tr>;
        })}</tbody>
      </table>
    </div>
    {missingMetrics.length > 0 && <p className="player-stats-note">{missingMetrics.join(" · ")}: — ({labels.noData})</p>}
  </>;
}

export function MatchProfileDisplay({ profile, locale, period, periodRange, scope, labels, onOpenMatch, boundedHistory = false }: { profile: MatchProfileResponseDto; locale: "ru" | "uk" | "en"; period: "all" | "current-month" | "current-year" | "previous-month" | "previous-year" | "custom"; periodRange?: { from: string; to: string }; scope?: "all" | "historical" | "strict"; onOpenMatch?: (cardRef: string) => void; boundedHistory?: boolean; labels: { noData: string; incomplete: string; matches: string; wins: string; draws: string; losses: string; kills: string; deaths: string; assists: string; plusMinus: string; kd: string; adr: string; hs: string; winRate: string; kast: string; rating: string; accuracy: string; history: string; membershipHistory: string; present: string; win: string; draw: string; loss: string; unknownOutcome: string; openMatch?: string } }) {
  const [showAllHistory, setShowAllHistory] = useState(false);
  const stats = profile.statistics;
  const fraction = (value: NonNullable<NonNullable<MatchProfileResponseDto["statistics"]>["kd"]>, scale: number, digits: number) => value.status === "confirmed" && value.denominator > 0
    ? `${((value.numerator / value.denominator) * scale).toFixed(digits)}${scale === 100 ? "%" : ""}${value.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—";
  const count = (value: number | null | undefined) => value === null || value === undefined ? "—" : new Intl.NumberFormat(locale === "uk" ? "uk-UA" : locale === "ru" ? "ru-RU" : "en-GB").format(value);
  const sc = stats?.sampleCoverage;
  const obsLabel = locale === "en" ? "obs." : locale === "uk" ? "спост." : "набл.";
  const cells = stats ? [
    { label: `${labels.matches} · W/D/L`, value: `${stats.matches} · ${stats.wins}/${stats.draws}/${stats.losses}` },
    { label: sc && sc.killsMatches !== sc.totalMatches ? `${labels.kills} (${sc.killsMatches}/${sc.totalMatches})` : labels.kills, value: count(stats.kills) },
    { label: sc && sc.deathsMatches !== sc.totalMatches ? `${labels.deaths} (${sc.deathsMatches}/${sc.totalMatches})` : labels.deaths, value: count(stats.deaths) },
    { label: sc && sc.assistsMatches !== sc.totalMatches ? `${labels.assists} (${sc.assistsMatches}/${sc.totalMatches})` : labels.assists, value: count(stats.assists) },
    { label: labels.plusMinus, value: stats.plusMinus === null ? "—" : `${count(stats.plusMinus)}${stats.plusMinusCoverage === "incomplete" ? ` · ${labels.incomplete}` : ""}`, unknown: stats.plusMinusCoverage === "unknown" },
    { label: labels.kd, value: fraction(stats.kd, 1, 2), unknown: stats.kd.status === "unknown" },
    { label: sc && stats.adr.status === "unknown" && sc.observedAdrMatches > 0 ? `${labels.adr} (${obsLabel} ${sc.observedAdrMatches}/${sc.totalMatches})` : labels.adr, value: fraction(stats.adr, 1, 1), unknown: stats.adr.status === "unknown" },
    { label: sc && sc.observedHsMatches > 0 ? `${labels.hs} (${obsLabel} ${sc.observedHsMatches}/${sc.totalMatches})` : labels.hs, value: fraction(stats.headshotPercent, 100, 1), unknown: stats.headshotPercent.status === "unknown" },
    { label: labels.winRate, value: fraction(stats.winPercent, 100, 1), unknown: stats.winPercent.status === "unknown" },
    { label: sc && stats.kast.status === "unknown" && sc.observedKastMatches > 0 ? `${labels.kast} (${obsLabel} ${sc.observedKastMatches}/${sc.totalMatches})` : labels.kast, value: fraction(stats.kast, 100, 1), unknown: stats.kast.status === "unknown" },
    { label: sc && stats.rating.status === "unknown" && sc.observedRatingMatches > 0 ? `${labels.rating} (${obsLabel} ${sc.observedRatingMatches}/${sc.totalMatches})` : labels.rating, value: stats.rating.status === "confirmed" ? `${stats.rating.value.toFixed(2)}${stats.rating.coverage === "incomplete" ? ` · ${labels.incomplete}` : ""}` : "—", unknown: stats.rating.status === "unknown" },
    { label: sc && stats.accuracy.status === "unknown" && sc.observedSAccMatches > 0 ? `${labels.accuracy} (${obsLabel} ${sc.observedSAccMatches}/${sc.totalMatches})` : labels.accuracy, value: fraction(stats.accuracy, 100, 1), unknown: stats.accuracy.status === "unknown" },
  ] : [];
  const pairedNote = sc && sc.kdPairedMatches > 0
    ? (locale === "en"
      ? `Paired K/D & +/- subset: ${sc.kdPairedMatches}/${sc.totalMatches} matches (${count(sc.kdPairedKills)} / ${count(sc.kdPairedDeaths)}). Partial K/D/A totals include matches with only one field.`
      : locale === "uk"
        ? `Парна вибірка K/D та +/-: ${sc.kdPairedMatches}/${sc.totalMatches} матчів (${count(sc.kdPairedKills)} / ${count(sc.kdPairedDeaths)}). Часткові суми K/D/A враховують матчі з окремо заповненим полем.`
        : `Парная выборка K/D и +/-: ${sc.kdPairedMatches}/${sc.totalMatches} матчей (${count(sc.kdPairedKills)} / ${count(sc.kdPairedDeaths)}). Частичные суммы K/D/A включают матчи с одним заполненным полем.`)
    : null;
  const aggNote = sc && (sc.observedAdrMatches > 0 || sc.observedKastMatches > 0 || sc.observedRatingMatches > 0)
    ? (locale === "en"
      ? `ADR / KAST / Rating: individual source-reported observations exist (shown as obs. x/y), but weighted career aggregates remain unknown until primary denominators and compatible rating methods are available.`
      : locale === "uk"
        ? `ADR / KAST / Rating: є індивідуальні спостереження з джерел (позначено спост. x/y), але зважені агрегати залишаються невідомими без первинних знаменників і сумісної методики рейтингу.`
        : `ADR / KAST / Rating: есть индивидуальные наблюдения из источников (обозначено набл. x/y), но взвешенные агрегаты остаются неизвестными без первичных знаменателей и совместимой методики рейтинга.`)
    : null;
  const wrappedText = {
    ru: { title: "Личный MAD Wrapped", summaryTitle: "Исходы за выбранный период", eligible: "Пригодные матчи", known: "Матчи с известным исходом", unknown: "Неизвестный исход", wdl: "Победы / ничьи / поражения", coverage: "Охват доступной истории", coverageUnknown: "Неизвестен", noKnownOutcomes: "Нет известных исходов для расчёта WIN%", scope: "Счётчики относятся только к разрешённым матчам профиля; полнота истории неизвестна." },
    uk: { title: "Особистий MAD Wrapped", summaryTitle: "Результати за вибраний період", eligible: "Придатні матчі", known: "Матчі з відомим результатом", unknown: "Невідомий результат", wdl: "Перемоги / нічиї / поразки", coverage: "Охоплення доступної історії", coverageUnknown: "Невідоме", noKnownOutcomes: "Немає відомих результатів для розрахунку WIN%", scope: "Лічильники стосуються лише дозволених матчів профілю; повнота історії невідома." },
    en: { title: "Personal MAD Wrapped", summaryTitle: "Outcomes for selected period", eligible: "Eligible matches", known: "Matches with known outcome", unknown: "Unknown outcome", wdl: "Wins / draws / losses", coverage: "Available history coverage", coverageUnknown: "Unknown", noKnownOutcomes: "No known outcomes to calculate WIN%", scope: "Counts cover only authorized profile matches; completeness of the history is unknown." },
  }[locale];
  const wrappedEligibleLabel = scope === "historical"
    ? (locale === "en" ? "Historical MAD 2.2 matches" : locale === "uk" ? "Історичні матчі MAD 2.2" : "Исторические матчи MAD 2.2")
    : scope === "strict"
      ? (locale === "en" ? "Confirmed CS2 5×5 matches" : locale === "uk" ? "Підтверджені CS2 5×5" : "Подтверждённые CS2 5×5")
      : scope === "all"
        ? (locale === "en" ? "Available archive matches" : locale === "uk" ? "Доступні матчі архіву" : "Доступные матчи архива")
        : wrappedText.eligible;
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
  const history = profile.history ?? [];
  const historyLimit = 25;
  const visibleHistory = boundedHistory && !showAllHistory ? history.slice(0, historyLimit) : history;
  const historyCountText = boundedHistory && history.length > historyLimit
    ? locale === "en"
      ? showAllHistory ? `Showing all ${history.length} matches.` : `Showing ${visibleHistory.length} of ${history.length} matches.`
      : locale === "uk"
        ? showAllHistory ? `Показано всі матчі: ${history.length}.` : `Показано ${visibleHistory.length} із ${history.length} матчів.`
        : showAllHistory ? `Показаны все матчи: ${history.length}.` : `Показаны ${visibleHistory.length} из ${history.length} матчей.`
    : null;
  const historyToggleText = locale === "en"
    ? showAllHistory ? `Show first ${historyLimit}` : `Show all ${history.length} matches`
    : locale === "uk"
      ? showAllHistory ? `Показати перші ${historyLimit}` : `Показати всі матчі: ${history.length}`
      : showAllHistory ? `Показать первые ${historyLimit}` : `Показать все матчи: ${history.length}`;
  const membershipHistoryUnknown = locale === "en" ? "Membership history is unknown"
    : locale === "uk" ? "Історія членства невідома" : "История членства неизвестна";
  return <section className="profile-statistics" aria-label={labels.history}>
    {stats && <><InfoGrid columns={4} className="profile-stats-grid">{cells.map(cell => <InfoCell key={cell.label} label={cell.label} value={cell.value} unknown={cell.unknown ?? cell.value === "—"} unknownLabel={labels.noData} numeric />)}</InfoGrid>{stats.completeness === "incomplete" && <p className="panel-note">{labels.incomplete}</p>}{pairedNote && <p className="panel-note">{pairedNote}</p>}{aggNote && <p className="panel-note">{aggNote}</p>}</>}
    {showWrapped && wrapped && <section className="matches-panel profile-wrapped" aria-label={wrappedText.title}>
      <div className="panel-head"><h3>{wrappedText.title}</h3><span className="panel-note">{wrappedPeriodLabel}{(period === "previous-month" || period === "previous-year") && periodRange && <><br />{periodRange.from} — {periodRange.to} · {exclusiveEndText}</>}</span></div>
      {stats ? <><InfoGrid columns={2}>
        <InfoCell label={wrappedEligibleLabel} value={formatCount(wrapped.eligibleMatches)} numeric unknownLabel={labels.noData} />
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
        <InfoCell label={wrappedEligibleLabel} value={formatCount(wrapped.eligibleMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.known} value={formatCount(wrapped.knownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.unknown} value={formatCount(wrapped.unknownOutcomeMatches)} numeric unknownLabel={labels.noData} />
        <InfoCell label={wrappedText.wdl} value={`${formatCount(wrapped.confirmedOutcomes.wins)} / ${formatCount(wrapped.confirmedOutcomes.draws)} / ${formatCount(wrapped.confirmedOutcomes.losses)}`} numeric unknownLabel={labels.noData} />
        <InfoCell label={labels.winRate} value={winValue} unknown={winValue === "—"} numeric unknownLabel={wrappedText.noKnownOutcomes} />
        <InfoCell label={wrappedText.coverage} value={wrapped.coverage === "unknown" ? wrappedText.coverageUnknown : "—"} unknown={wrapped.coverage !== "unknown"} unknownLabel={wrappedText.scope} />
      </InfoGrid>
      <p className="archive-summary__note">{wrappedText.scope}</p>
    </section>}
    <h3>{labels.history}</h3>
    {history.length ? <>
      {historyCountText && <p className="panel-note" role="status">{historyCountText}</p>}
      <ul className="profile-history-list">{visibleHistory.map((row, index) => {
      const label = `${row.date ? formatMatchDate(row.date, locale) : "—"} · ${row.result === "win" ? labels.win : row.result === "draw" ? labels.draw : row.result === "loss" ? labels.loss : row.result === "unknown" ? labels.unknownOutcome : "—"} · ${row.map?.status === "confirmed" ? row.map.name : "—"}`;
      return <li key={row.cardRef ?? index}>
        {row.cardRef && onOpenMatch
          ? <button type="button" className="button quiet profile-history-link" data-history-card-ref={row.cardRef} aria-label={labels.openMatch ? `${label} — ${labels.openMatch}` : label} onClick={() => onOpenMatch(row.cardRef!)}>{label}</button>
          : label}
      </li>;
      })}</ul>
      {boundedHistory && history.length > historyLimit && <button type="button" className="button quiet compact profile-history-toggle" aria-expanded={showAllHistory} onClick={() => setShowAllHistory(value => !value)}>{historyToggleText}</button>}
    </> : <p>— · {labels.noData}</p>}
    {profile.membershipHistory !== undefined && <>
      <h3>{labels.membershipHistory}</h3>
      {profile.membershipHistory === "unknown" ? <p>— · {membershipHistoryUnknown}</p> : <ul>{profile.membershipHistory.map((period, index) => <li key={index}>{formatMatchDate(period.from, locale)} — {period.to ? formatMatchDate(period.to, locale) : labels.present}</li>)}</ul>}
    </>}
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

// Public avatar cache, verified 2026-12-22: MAD 2.2 collector joined to the active
// isolated D1 roster by confirmed Steam binding. Only public profile references
// and public image hashes are retained here; do not use this map as a roster.
// Regenerate this cache when current member identity or publication scope changes.
const previewAvatarSnapshot: Readonly<Record<string, string>> = {
  "dd4ca271e5d0ea27a9dce15865ae123347a4f13783c5fd1c02064b2b9371fe7f": "bb0ea3afac108ea13adc78566c6f38131badb1f0",
  "2d43abf482cf486ff2143ea37640012115f46af7fc95a15b29494d46a17a2334": "b25ead21369f53b4d0192253cc9a04fa65f244c2",
  "a345e5de71e8d7e914eef976dbef861d91d4fb0067b8ceec61e411f9e18c8ccb": "bb930be5c973132f2079cd5df27fb43e3a97a32e",
  "aec57c9528db5b6091dd8e11603fd67a1a99c42d8359ced55a35b63d47a65daf": "2ce8b2dd2856657bbbfe728ce2eca50198486534",
  "e848a869f8177c8b0a6f8146591ee85420ace478c9dc7d2ea62cb39df7ef4749": "f5b4cfd333df438880f7edf646e772e0cea4149a",
  "5ef2d7013dea7a23c1fbc95d7b546a86cc3e24d6649bb87ee54e76138223154c": "a1132ddd0a648632ba5948385c8d6eeb0d1d425e",
  "6ccfef313c7995ac8ae19d41172edd29e7c85725bef4724fb0faa92b8d6e0817": "5e173612d3a7b4983b2b3cdea03326f303e5c204",
  "8eab69ff8fb04c1ab767fffc89ab752415aff959379c22380ce7ac85289e28e9": "027710dfe5b50c36062d6da0bce8306fcc19f5e2",
  "945d79c223428eb7b202ff7bacfc76d965e7b4601004b430b080c0fda590f154": "4780df7c05514b1f40d00912c0da38d6f083e708",
  "701b50be34a2ac541eb0734eb1ad8597d7e14c6d99a82b828d53ae09a7a06627": "58c40095bbc08b27a4e116f18021ede0960f11bb",
  "eeaf4c501d37ba7a9d8b132dacb8657e5b64070ef9e6dbadff6612fb920d97e8": "8904b73019d7a33ee0b22f0386580e974fbd0235",
  "e539b880683b85783a15358389d01100b9ab49a7dcf19eb07cf3c44a6e4ecb31": "1483ecf589a3bcd6714dca265e9ab5fe16dfd57a",
  "980faec519af97c5f2acb2dacc0ef472589c18205f1b68dbeb2c381195acdaf9": "284ddfb0c64f7171c4968ec678a6a27bf9123eec",
  "afaff01317de7b43e77e1418f869053583587bd1597e4551cce83c0aaf0b1b16": "66cac7cd75ce4c98b8bb2e97a865e4b6a2d8b82b",
  "85be8effdefd37ca17d62d099f394e00ead422d91dee6da0d680cda08854fcf0": "f4e300a386bb1d167e3f0a69dd5b00ac0455996d",
  "7902becc23937e05fafab7d3a134c9f09028d88764fd5398f97f6ec4de335b76": "befe2078111ad2f839979ccd314538061854244a",
  "3cf13efa1e4452d0fe5f4a01d8095e2d9e3408b6d4eb507a82382f2c86537196": "9f37aeb8a2786c3c91ece677fad39430d29cc96c",
  "2aa504ace674c6e7dd3fd285b8bf30742dc1bc93a20a7493ccc1b12e447ae165": "236caf4df5cd405840c6f01ca849e8bd345fb90e",
  "3fb08dfead19bb9f8f75b0c27f6cc047e15df9229dce38025ca74206c3489b3d": "ba1e7d9a9f2b95b90a742d89bb38c3cf90fc7311",
  "7f3240ac6de8016cd4493f985cf9bf09490cc740d1d705cd51f0fc061dc2fb9a": "e9b75d73cae5a226edae769539f4e2a370238e3b",
  "2c3be1b21f7be6c040b886d77723c95bc4ec6e8bae2e0a7055825a980ffe17b4": "b58b771771387f4e0e663d3e6277a0f3ff0e2709",
  "71b346d25babd2bef7d64355f5f864010795bda8e51c5aed5ca5dc554b92eafc": "61bbf3f374a040f94574abc2cdd695147fd0faae",
  "2396847175c7ea49af9e12bd12e8c722329ab9e46f9cf3f50b8f607cb7cc9918": "22a65552f6eaa719ed25d26109f7e1bcaa4109f9",
  "db3bfe3d9f5566acefe888ff9e4edd13c4266df9ba8b1987aecaaae600a9023f": "e13d2deb0ff64ee715757490e48353db323d23bc",
  "b7d39fb48e4d26fe96631bf6dea13b24554486fb57deb9a82a875eb122b68cd0": "3e6c1e03ed67a8f07b6921fc248e1b954827717a",
  "b53d9ed7095d374a0d273d89d16a702cf6ad3018688858b38ded0b81c2885f68": "ab980380f7bfeca97dc1fcb163c9491aacdbd800",
  "784b0f008f8ad14bdc763b85c415e89329d0d8f42e58d1a12dbd88cddabbfa9f": "232febb7936b7848310cb6e55a996ec8431002cd",
  "9a511a7b6fdca4ba636efb1cbd56301974f43cdb7c100139ec18a7b605b7f0bc": "94f68bfe1f96436be743f66697da9c2696c8720d",
};

export function RosterAvatar({ profileRef, large = false, compact = false }: { profileRef: string | undefined; large?: boolean; compact?: boolean }) {
  const publicPreview = typeof document !== "undefined" && document.querySelector(".public-preview-banner") !== null;
  const [failedCachedRef, setFailedCachedRef] = useState<string>();
  const [failedRef, setFailedRef] = useState<string>();
  if (!profileRef || !/^preview-[0-9a-f]{64}$/.test(profileRef)) return null;
  const cachedHash = previewAvatarSnapshot[profileRef.slice(8)];
  const cachedSrc = cachedHash ? `https://avatars.steamstatic.com/${cachedHash}_full.jpg` : undefined;
  const src = cachedSrc && failedCachedRef !== profileRef
    ? cachedSrc
    : publicPreview && !cachedSrc
      ? undefined
      : failedRef === profileRef ? undefined : `/api/roster/avatars/${profileRef}`;
  const className = large ? "roster-avatar roster-avatar--large" : compact ? "roster-avatar roster-avatar--compact" : "roster-avatar";
  return <span className={className} aria-hidden="true">
    <span className="roster-avatar-fallback">MAD</span>
    {src && <img key={src} className="roster-avatar-image" src={src} alt="" referrerPolicy="no-referrer" loading={large ? "eager" : "lazy"} decoding="async" onError={() => src === cachedSrc ? setFailedCachedRef(profileRef) : setFailedRef(profileRef)} />}
  </span>;
}

export function ActiveMemberRoster({ members, labels, onSelect, compact = false }: { members: readonly RosterMemberDto[]; labels: { roster: string; unknown: string; role: string; open: string }; onSelect: (member: RosterMemberDto, index: number) => void; compact?: boolean }) {
  return <div className={`match-list${compact ? " match-list--roster" : ""}`} aria-label={labels.roster}>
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
