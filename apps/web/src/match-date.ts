import type { MatchDateDto } from "../../../packages/contracts/src/matches-http.js";

const localeTag = { ru: "ru-RU", uk: "uk-UA", en: "en-GB" } as const;

/** Render confirmed match-time facts at exactly their supplied precision. */
export function formatMatchDate(value: MatchDateDto, locale: keyof typeof localeTag): string {
  if (value.status === "unknown") return "—";
  const tag = localeTag[locale];
  if (value.precision === "date-time") return new Intl.DateTimeFormat(tag, {
    timeZone: "Europe/Kyiv", year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  }).format(new Date(value.instant));
  if (value.precision === "day") return new Intl.DateTimeFormat(tag, {
    timeZone: "UTC", year: "numeric", month: "short", day: "numeric",
  }).format(new Date(`${value.day}T12:00:00Z`));
  if (value.precision === "month") {
    const [year, month] = value.month.split("-").map(Number);
    return new Intl.DateTimeFormat(tag, { timeZone: "UTC", year: "numeric", month: "long" }).format(new Date(Date.UTC(year!, month! - 1, 15)));
  }
  return new Intl.NumberFormat(tag, { useGrouping: false }).format(value.year);
}

