import type { MatchListItemDto } from "../../../packages/contracts/src/index.js";
import { formatMatchDate } from "./match-date";

const labels = {
  ru: { match: "Матч", score: "Счёт", map: "Карта", date: "Дата", teams: "Команды", win: "Победа", draw: "Ничья", loss: "Поражение", result: "Исход", concession: "Капитуляция", complete: "Полные данные", incomplete: "Неполные данные", unknown: "Нет данных", unknownOutcome: "исход неизвестен", unknownComposition: "состав не подтверждён", unknownPlayerMetrics: "часть доступной личной статистики неизвестна", openDetails: "Откройте карточку матча для доступных подробностей", madSide: "MAD", otherSide: "Соперник", sideNotConfirmed: "Счёт без привязки к стороне MAD" },
  uk: { match: "Матч", score: "Рахунок", map: "Мапа", date: "Дата", teams: "Команди", win: "Перемога", draw: "Нічия", loss: "Поразка", result: "Результат", concession: "Капітуляція", complete: "Повні дані", incomplete: "Неповні дані", unknown: "Немає даних", unknownOutcome: "результат невідомий", unknownComposition: "склад не підтверджено", unknownPlayerMetrics: "частина доступної особистої статистики невідома", openDetails: "Відкрийте картку матчу для доступних подробиць", madSide: "MAD", otherSide: "Суперник", sideNotConfirmed: "Рахунок без прив’язки до сторони MAD" },
  en: { match: "Match", score: "Score", map: "Map", date: "Date", teams: "Teams", win: "Win", draw: "Draw", loss: "Loss", result: "Outcome", concession: "Concession", complete: "Complete data", incomplete: "Incomplete data", unknown: "No data", unknownOutcome: "outcome unknown", unknownComposition: "line-up unconfirmed", unknownPlayerMetrics: "some available player statistics are unknown", openDetails: "Open the match card for available details", madSide: "MAD", otherSide: "Opponent", sideNotConfirmed: "Score is not assigned to a confirmed MAD side" },
};

function incompleteReasons(match: MatchListItemDto, t: (typeof labels)[keyof typeof labels]): string[] {
  const reasons: string[] = [];
  if (match.result === "unknown") reasons.push(t.unknownOutcome);
  if (match.composition?.status === "unknown") reasons.push(t.unknownComposition);
  // An omitted format may be withheld by access policy, so it is not evidence that the format is unknown.
  if (match.participants === undefined) {
    reasons.push(t.openDetails);
  } else {
    const hasExplicitUnknownPlayerMetrics = match.participants.some(({ statistics }) => statistics !== undefined && (
      statistics.kills === null || statistics.deaths === null || statistics.assists === null
      || statistics.damage === null || statistics.roundsPlayed === null || statistics.headshotKills === null
      || statistics.kast.status === "unknown" || statistics.rating.status === "unknown" || statistics.accuracy.status === "unknown"
    ));
    if (hasExplicitUnknownPlayerMetrics) reasons.push(t.unknownPlayerMetrics);
  }
  return reasons;
}

/** No access is represented by an omitted field. Only explicit unknowns get a dash. */
export function MatchSummary({ id, match, locale, compact = false }: {
  id?: string;
  match: MatchListItemDto;
  locale: keyof typeof labels;
  compact?: boolean;
}) {
  const t = labels[locale];
  const { teams, score, result, map, matchDate: date, matchFormat, completeness, concession } = match;
  const reasons = completeness === "incomplete" ? incompleteReasons(match, t) : [];
  const orientationConfirmed = score?.status === "confirmed" && (score.madSide === 0 || score.madSide === 1);
  const first = orientationConfirmed && score.madSide === 1 ? 1 : 0;
  const second = first === 0 ? 1 : 0;
  const unknown = <><span aria-hidden="true">—</span><span className="sr-only">{t.unknown}</span></>;
  const name = (side: 0 | 1) => teams?.status === "confirmed" && teams.sides[side].name
    ? <bdi>{teams.sides[side].name}</bdi> : unknown;
  const useMapHeading = teams?.status !== "confirmed" && map?.status === "confirmed";
  return <div id={id} className={`match-summary${compact ? " match-summary--compact" : ""}`}>
    <div className="match-identity">
      <h3>{useMapHeading ? <><span className="sr-only">{t.map} </span>{map.name}</> : !teams ? t.match : <>
        <span className="sr-only">{t.teams} </span>
        {teams.status === "confirmed" ? <>{name(first)} <span className="match-versus"> / </span> {name(second)}</> : unknown}
      </>}</h3>
      <div className="match-meta">
        {map && !useMapHeading && <span><span className="sr-only">{t.map} </span>{map.status === "confirmed" ? map.name : unknown}</span>}
        {date && <span><span className="sr-only">{t.date} </span>{date.status === "confirmed"
          ? <time dateTime={date.precision === "date-time" ? date.instant : date.precision === "day" ? date.day : date.precision === "month" ? date.month : String(date.year)}
              title={formatMatchDate(date, locale)} aria-label={formatMatchDate(date, locale)}>{formatMatchDate(date, locale, true)}</time>
          : unknown}</span>}
        {!compact && matchFormat && <span>{matchFormat}</span>}
        {concession && <span>{t.concession}</span>}
        {completeness && (!compact || completeness === "incomplete") && <span>{t[completeness]}</span>}
        {reasons.map(reason => <span className="match-completeness-reason" key={reason}>{reason}</span>)}
      </div>
    </div>
    {(score || result) && <div className="match-outcome">
      {score && <strong className="match-score"><span className="sr-only">{t.score} </span>
        {score.status === "confirmed" ? orientationConfirmed
          ? <>{t.madSide} {score.sides[first].score} : {score.sides[second].score} {t.otherSide}</>
          : `${score.sides[0].score} : ${score.sides[1].score}`
          : unknown}
      </strong>}
      {score?.status === "confirmed" && !orientationConfirmed && <span className="match-result">{t.sideNotConfirmed}</span>}
      {result && <span className="match-result" data-result={result}>
        <span className="sr-only">{t.result} </span>{result === "unknown" ? unknown : t[result]}
      </span>}
    </div>}
  </div>;
}
