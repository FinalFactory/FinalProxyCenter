/**
 * Local calendar boundaries for an IANA time zone, including 23/25-hour days.
 * Midnight overlaps choose the earlier instant; midnight gaps start at the first
 * valid local minute (FinalToken D7 policy). All instants are epoch milliseconds.
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let cached = formatters.get(zone);
  if (!cached) {
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, cached);
  }
  return cached;
}

/** Throws a RangeError for an unknown zone, so callers can validate input once. */
export function assertTimeZone(zone: string): string {
  formatter(zone);
  return zone;
}

export function localParts(instant: number, zone: string): LocalParts {
  const values: Record<string, number> = {};
  for (const part of formatter(zone).formatToParts(new Date(instant))) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour === 24 ? 0 : values.hour,
    minute: values.minute,
    second: values.second,
  };
}

/** Zone offset (local minus UTC) at an instant, in milliseconds. */
export function offsetAt(instant: number, zone: string): number {
  const p = localParts(instant, zone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(instant / 1000) * 1000;
}

function dateKey(year: number, month: number, day: number): number {
  return year * 10_000 + month * 100 + day;
}

function localDateKey(instant: number, zone: string): number {
  const p = localParts(instant, zone);
  return dateKey(p.year, p.month, p.day);
}

/** Start of a local calendar date (month is 1-based). */
export function startOfDate(year: number, month: number, day: number, zone: string): number {
  // Normalise overflowing dates such as day 32 through UTC arithmetic.
  const wallMidnight = Date.UTC(year, month - 1, day);
  const normal = new Date(wallMidnight);
  const target = dateKey(normal.getUTCFullYear(), normal.getUTCMonth() + 1, normal.getUTCDate());
  const offsets = new Set([
    offsetAt(wallMidnight - DAY_MS, zone),
    offsetAt(wallMidnight, zone),
    offsetAt(wallMidnight + DAY_MS, zone),
  ]);
  const exact = [...offsets]
    .map((offset) => wallMidnight - offset)
    .filter((candidate) => {
      const p = localParts(candidate, zone);
      return (
        dateKey(p.year, p.month, p.day) === target &&
        p.hour === 0 &&
        p.minute === 0 &&
        p.second === 0
      );
    })
    .sort((a, b) => a - b);
  if (exact.length > 0) return exact[0];

  // Midnight does not exist: the day starts at its first valid local minute.
  let low = Math.floor((wallMidnight - 15 * HOUR_MS) / MINUTE_MS);
  let high = Math.ceil((wallMidnight + 15 * HOUR_MS) / MINUTE_MS);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (localDateKey(middle * MINUTE_MS, zone) >= target) high = middle;
    else low = middle + 1;
  }
  return low * MINUTE_MS;
}

export function startOfDay(instant: number, zone: string): number {
  const p = localParts(instant, zone);
  return startOfDate(p.year, p.month, p.day, zone);
}

export function nextDayStart(instant: number, zone: string): number {
  const p = localParts(instant, zone);
  return startOfDate(p.year, p.month, p.day + 1, zone);
}

/** UTC hour bucket that contains an instant. */
export function hourFloor(instant: number): number {
  return instant - (((instant % HOUR_MS) + HOUR_MS) % HOUR_MS);
}

/** Monday-based weekday (0 = Monday) and hour of an instant in a zone. */
export function localWeekdayHour(instant: number, zone: string): { weekday: number; hour: number } {
  const p = localParts(instant, zone);
  const weekday = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
  return { weekday, hour: p.hour };
}
