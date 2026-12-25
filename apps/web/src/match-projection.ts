import type { MatchProjectionDto as Projection, MatchListItemDto as MatchListItem, MatchListResponseDto } from "../../../packages/contracts/src/index.js";

export const isOpaqueProjectionContext = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const isOpaqueCardRef = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 128 && /^[A-Za-z0-9_-]+$/.test(value);

export function isMetricRatio(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const metric = value as Record<string, unknown>;
  return metric.status === "unknown" ? Object.keys(metric).length === 1
    : metric.status === "confirmed" && typeof metric.numerator === "number" && metric.numerator >= 0 && typeof metric.denominator === "number" && metric.denominator > 0 && ["complete", "incomplete"].includes(String(metric.coverage)) && Object.keys(metric).length === 4;
}

function isPlayerStatistics(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const stats = value as Record<string, unknown>;
  const requiredKeys = ["kills", "deaths", "assists", "damage", "roundsPlayed", "headshotKills", "plusMinus", "kast", "rating", "accuracy"];
  const optionalNumberKeys = ["adr", "shotsFired", "shotsHit"];
  const optionalPercentKeys = ["hsPercent", "kastPercent", "sAccPercent"];
  const allowedKeys = [...requiredKeys, ...optionalNumberKeys, ...optionalPercentKeys, "ratingVersion", "metricProvenance"];
  if (Object.keys(stats).some(key => !allowedKeys.includes(key)) || requiredKeys.some(key => !(key in stats))) return false;
  for (const key of requiredKeys.slice(0, 6)) if (stats[key] !== null && (typeof stats[key] !== "number" || !Number.isFinite(stats[key]) || Number(stats[key]) < 0)) return false;
  for (const key of optionalNumberKeys) if (stats[key] !== undefined && stats[key] !== null && (typeof stats[key] !== "number" || !Number.isFinite(stats[key]) || Number(stats[key]) < 0)) return false;
  for (const key of optionalPercentKeys) if (stats[key] !== undefined && stats[key] !== null && (typeof stats[key] !== "number" || !Number.isFinite(stats[key]) || Number(stats[key]) < 0 || Number(stats[key]) > 100)) return false;
  if (stats.ratingVersion !== undefined && stats.ratingVersion !== null && typeof stats.ratingVersion !== "string") return false;
  if (stats.metricProvenance !== undefined) {
    if (!stats.metricProvenance || typeof stats.metricProvenance !== "object" || Array.isArray(stats.metricProvenance)) return false;
    const provKeys = ["kda", "adr", "hsPercent", "kast", "rating", "accuracy", "sAcc"];
    const prov = stats.metricProvenance as Record<string, unknown>;
    if (Object.keys(prov).some(key => !provKeys.includes(key))) return false;
    for (const entry of Object.values(prov)) {
      if (entry === undefined) continue;
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    }
  }
  if (stats.plusMinus !== null && (typeof stats.plusMinus !== "number" || !Number.isFinite(stats.plusMinus))) return false;
  if (!isMetricRatio(stats.kast) || !isMetricRatio(stats.accuracy)) return false;
  const rating = stats.rating as Record<string, unknown> | null;
  if (!rating) return false;
  if (rating.status === "unknown") return Object.keys(rating).length === 1;
  return rating.status === "confirmed"
    && typeof rating.value === "number"
    && Number.isFinite(rating.value)
    && ["complete", "incomplete"].includes(String(rating.coverage))
    && Object.keys(rating).every(key => ["status", "value", "coverage", "version"].includes(key))
    && (rating.version === undefined || rating.version === null || typeof rating.version === "string");
}

function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isProjection(value: unknown): value is Projection {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const projection = value as Record<string, unknown>;
  const allowed = ["cardRef", "revision", "projectionContext", "result", "completeness", "map", "composition", "matchDate", "matchFormat", "teams", "score", "concession", "participants"];
  if (Object.keys(projection).some(key => !allowed.includes(key))) return false;
  if (projection.result !== undefined && (typeof projection.result !== "string" || !["win", "draw", "loss", "unknown"].includes(projection.result))) return false;
  if (projection.completeness !== undefined && (typeof projection.completeness !== "string" || !["complete", "incomplete"].includes(projection.completeness))) return false;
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
    else if (date.precision === "date-time") { if (Object.keys(date).length !== 3 || typeof date.instant !== "string" || !validDay(date.instant.slice(0, 10)) || date.instant[10] !== "T" || !date.instant.endsWith("Z") || !Number.isFinite(Date.parse(date.instant))) return false; }
    else if (date.precision === "day") { if (Object.keys(date).length !== 3 || typeof date.day !== "string" || !validDay(date.day)) return false; }
    else if (date.precision === "month") { if (Object.keys(date).length !== 3 || typeof date.month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(date.month)) return false; }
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

/** Both entry points consume the same access-filtered match list. */
export function isMatchPage(value: unknown): value is MatchListResponseDto {
  if (!value || typeof value !== "object") return false;
  const page = value as Record<string, unknown>;
  return isOpaqueProjectionContext(page.projectionContext)
    && Array.isArray(page.items) && page.items.every(isListItem)
    && (page.nextCursor === null || (typeof page.nextCursor === "string" && page.nextCursor.length <= 512));
}
