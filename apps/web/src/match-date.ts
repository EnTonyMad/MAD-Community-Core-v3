import type { MatchDateDto } from "../../../packages/contracts/src/matches-http.js";

const localeTag = { ru: "ru-RU", uk: "uk-UA", en: "en-GB" } as const;
const kyivDay = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit",
});

/** Keep partial dates as prefixes. No invented day, midnight, import time or outcome. */
export function matchDateKey(value: MatchDateDto | undefined): string {
  if (!value || value.status === "unknown") return "";
  switch (value.precision) {
    case "year": return String(value.year).padStart(4, "0");
    case "month": return value.month;
    case "day": return value.day;
    case "date-time": {
      const date = new Date(value.instant);
      // UTC breaks ties within a Kyiv day, including the repeated hour at the DST boundary.
      return `${kyivDay.format(date)}/${date.toISOString()}`;
    }
  }
}

/** Only rank the page actually granted. Within a period, precise entries precede coarser
 * entries. Equal keys (including missing dates) retain the order of the projection. */
export function newestFirst<T extends { matchDate?: MatchDateDto }>(items: readonly T[]): T[] {
  return items.map(item => ({ item, key: matchDateKey(item.matchDate) }))
    .sort((a, b) => a.key < b.key ? 1 : a.key > b.key ? -1 : 0)
    .map(({ item }) => item);
}

/** Render confirmed match-time facts at exactly their supplied precision. */
export function formatMatchDate(value: MatchDateDto, locale: keyof typeof localeTag, compact = false): string {
  if (value.status === "unknown") return "—";
  const tag = localeTag[locale];
  if (value.precision === "date-time") return new Intl.DateTimeFormat(tag, {
    timeZone: "Europe/Kyiv", year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
    ...(!compact && { second: "2-digit", timeZoneName: "short" }),
  }).format(new Date(value.instant));
  if (value.precision === "day") return new Intl.DateTimeFormat(tag, {
    timeZone: "UTC", year: "numeric", month: "short", day: "numeric",
  }).format(new Date(`${value.day}T12:00:00Z`));
  if (value.precision === "month") return new Intl.DateTimeFormat(tag, {
    timeZone: "UTC", year: "numeric", month: compact ? "short" : "long",
  }).format(new Date(`${value.month}-01T12:00:00Z`));
  return new Intl.NumberFormat(tag, { useGrouping: false }).format(value.year);
}
