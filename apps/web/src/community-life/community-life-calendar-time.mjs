const localDateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** Convert a datetime-local value without changing its selected wall date or time. */
export function localCalendarDateTimeWithOffset(value) {
  const parts = localDateTimePattern.exec(value);
  if (!parts) return null;
  const [, yearText, monthText, dayText, hourText, minuteText] = parts;
  const year = Number(yearText); const month = Number(monthText); const day = Number(dayText);
  const hour = Number(hourText); const minute = Number(minuteText);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())
    || date.getFullYear() !== year || date.getMonth() + 1 !== month || date.getDate() !== day
    || date.getHours() !== hour || date.getMinutes() !== minute) {
    // Reject impossible dates and local wall times inside a DST spring-forward gap.
    return null;
  }
  // A repeated wall time at the autumn DST transition maps to two instants.
  // datetime-local cannot express that choice, so do not silently pick one.
  const offsets = new Set([-48, -24, 0, 24, 48].map(delta => new Date(date.getTime() + delta * 60 * 60 * 1000).getTimezoneOffset()));
  const wallTime = new Date(0);
  wallTime.setUTCFullYear(year, month - 1, day);
  wallTime.setUTCHours(hour, minute, 0, 0);
  const possibleInstants = [...offsets].map(offset => wallTime.getTime() + offset * 60 * 1000).filter(instant => {
    const candidate = new Date(instant);
    return candidate.getFullYear() === year && candidate.getMonth() + 1 === month && candidate.getDate() === day
      && candidate.getHours() === hour && candidate.getMinutes() === minute;
  });
  if (new Set(possibleInstants).size > 1) return null;
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const absolute = Math.abs(offset);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const minutes = String(absolute % 60).padStart(2, '0');
  return `${value}${sign}${hours}:${minutes}`;
}

export function localCalendarTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** The hint reflects the browser zone and selected date's actual offset. */
export function localCalendarTimeZoneLabel(value) {
  const zone = localCalendarTimeZone();
  const timestamp = localCalendarDateTimeWithOffset(value);
  return timestamp ? `${zone} · UTC${timestamp.slice(-6)}` : zone;
}
