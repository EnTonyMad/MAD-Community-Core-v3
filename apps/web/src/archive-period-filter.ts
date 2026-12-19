import type { MatchDateDto } from "../../../packages/contracts/src/matches-http.js";
import type { AnalyticsPeriodState } from "./navigation.js";

export type ArchivePeriodBounds = Readonly<{ from: number; to: number }>;
export type ArchiveDateClassification = "inside" | "outside" | "uncertain";

function validDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function nextDay(value: string): string | null {
  if (!validDay(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function kyivLocalMidnight(day: string): number | null {
  if (!validDay(day)) return null;
  const [year, month, date] = day.split("-").map(Number);
  const desiredWallTime = Date.UTC(year!, month! - 1, date!);
  let guess = desiredWallTime;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  for (let attempt = 0; attempt < 4; attempt++) {
    const values = Object.fromEntries(formatter.formatToParts(new Date(guess)).map(part => [part.type, part.value]));
    const wallTime = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute), Number(values.second));
    const correction = desiredWallTime - wallTime;
    if (!correction) break;
    guess += correction;
  }
  return Number.isFinite(guess) ? guess : null;
}

/** Resolve the same Europe/Kyiv half-open calendar range used by archive summaries. */
export function archivePeriodBounds(period: AnalyticsPeriodState, now = new Date()): ArchivePeriodBounds | null | undefined {
  if (period.period === "all") return null;
  let fromDay: string;
  let toDay: string;
  if (period.period === "custom") {
    if (!validDay(period.from) || !validDay(period.to) || period.from >= period.to) return undefined;
    fromDay = period.from;
    toDay = period.to;
  } else {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit" }).formatToParts(now);
    const year = Number(parts.find(part => part.type === "year")?.value);
    const month = Number(parts.find(part => part.type === "month")?.value);
    if (!Number.isInteger(year) || !Number.isInteger(month)) return undefined;
    fromDay = period.period === "current-year" ? `${year}-01-01` : `${year}-${String(month).padStart(2, "0")}-01`;
    if (period.period === "current-year") toDay = `${year + 1}-01-01`;
    else toDay = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`;
  }
  const from = kyivLocalMidnight(fromDay);
  const to = kyivLocalMidnight(toDay);
  return from !== null && to !== null && from < to ? { from, to } : undefined;
}

type DateWindow = Readonly<{ from: number; to: number; point: boolean }>;
function dateWindow(value: MatchDateDto | undefined): DateWindow | null {
  if (!value || value.status !== "confirmed") return null;
  if (value.precision === "date-time") {
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?Z$/.exec(value.instant);
    if (!match || !validDay(match[1]!) || Number(match[2]) > 23 || Number(match[3]) > 59 || Number(match[4]) > 59) return null;
    const instant = Date.parse(value.instant);
    return Number.isFinite(instant) ? { from: instant, to: instant, point: true } : null;
  }
  let fromDay: string;
  let toDay: string;
  if (value.precision === "day") {
    const following = nextDay(value.day);
    if (!following) return null;
    fromDay = value.day;
    toDay = following;
  } else if (value.precision === "month") {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value.month)) return null;
    const [year, month] = value.month.split("-").map(Number);
    fromDay = `${value.month}-01`;
    toDay = month === 12 ? `${year! + 1}-01-01` : `${year}-${String(month! + 1).padStart(2, "0")}-01`;
  } else {
    if (!Number.isInteger(value.year) || value.year < 1 || value.year >= 9999) return null;
    fromDay = `${value.year}-01-01`;
    toDay = `${value.year + 1}-01-01`;
  }
  const from = kyivLocalMidnight(fromDay);
  const to = kyivLocalMidnight(toDay);
  return from !== null && to !== null && from < to ? { from, to, point: false } : null;
}

/** Coarse date facts are included only when their entire confirmed interval fits. */
export function classifyArchiveMatchDate(value: MatchDateDto | undefined, bounds: ArchivePeriodBounds | null): ArchiveDateClassification {
  if (bounds === null) return "inside";
  const window = dateWindow(value);
  if (!window) return "uncertain";
  const inside = window.point
    ? window.from >= bounds.from && window.from < bounds.to
    : window.from >= bounds.from && window.to <= bounds.to;
  if (inside) return "inside";
  const overlaps = window.point
    ? window.from >= bounds.from && window.from < bounds.to
    : window.from < bounds.to && window.to > bounds.from;
  return overlaps ? "uncertain" : "outside";
}
