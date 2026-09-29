/**
 * TimeService / DateService - the LOCAL operating-system clock.
 *
 * Phase 72 rule: a question about the time or the date must NEVER depend on an
 * AI model, the relay, knowledge retrieval, security tooling, the agent planner
 * or the task queue. It is answered from the OS clock, synchronously, in
 * microseconds.
 *
 * Two design commitments from the spec are enforced here:
 *  - The system timezone is used by default. Rwanda time is NEVER hardcoded.
 *  - If timezone data is unavailable we still answer with the local clock rather
 *    than hanging or throwing.
 */

export interface ClockReading {
  /** A real Date, always constructed successfully (epoch fallback). */
  date: Date;
  /** IANA zone id when the runtime can resolve one, else undefined. */
  timeZone?: string;
  /** 24-hour time, e.g. "14:07". */
  time24: string;
  /** 12-hour clock without meridiem, e.g. "2:07". */
  time12: string;
  /** Hour on a 12-hour clock, 1-12. Used for "good morning" style greetings. */
  hour12: number;
  /** Hour on a 24-hour clock, 0-23. */
  hour24: number;
  /** "AM" | "PM". */
  meridiem: 'AM' | 'PM';
  /** Seconds, zero-padded. */
  seconds: string;
  /** Full local date, e.g. "Monday, September 28, 2026". */
  longDate: string;
  /** Numeric date, e.g. "2026-09-28". */
  isoDate: string;
  /** Weekday name, e.g. "Monday". */
  weekday: string;
  /** Full year, e.g. 2026. */
  year: number;
  /** ISO 8601 timestamp with offset when resolvable, else the epoch ISO string. */
  timestamp: string;
}

/** Milliseconds since the epoch. Isolated so tests can freeze time. */
export type Clock = () => number;

const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Resolves the runtime's IANA timezone; undefined when unavailable. */
export function systemTimeZone(): string | undefined {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return resolved && resolved.length > 0 ? resolved : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads the OS clock and formats every field a chat answer could need.
 *
 * The clock never throws. If the platform hands us a broken Date we fall back to
 * the epoch, which is still a real, honest reading rather than a hang.
 */
export function readClock(now: Clock = Date.now): ClockReading {
  let date = new Date(now());
  if (Number.isNaN(date.getTime())) date = new Date(0);

  const hours = date.getHours();
  const meridiem: 'AM' | 'PM' = hours < 12 ? 'AM' : 'PM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;

  const minutes = pad(date.getMinutes());
  const weekday = WEEKDAYS[date.getDay()];
  const month = MONTHS[date.getMonth()];

  return {
    date,
    timeZone: systemTimeZone(),
    time24: `${pad(hours)}:${minutes}`,
    time12: `${hour12}:${minutes}`,
    hour12,
    hour24: hours,
    meridiem,
    seconds: pad(date.getSeconds()),
    longDate: `${weekday}, ${month} ${date.getDate()}, ${date.getFullYear()}`,
    isoDate: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    weekday,
    year: date.getFullYear(),
    timestamp: date.toISOString(),
  };
}

/** "It is 2:07 PM." - the canonical local time answer. */
export function formatTime(reading: ClockReading): string {
  return `It is ${reading.time12} ${reading.meridiem}.`;
}

/** "Today is Monday, September 28, 2026." */
export function formatDate(reading: ClockReading): string {
  return `Today is ${reading.longDate}.`;
}

/** "Today is Monday." */
export function formatDay(reading: ClockReading): string {
  return `Today is ${reading.weekday}.`;
}

/** Shifts the local reading by whole days. Used by "tomorrow"/"yesterday". */
export function readClockOffset(days: number, now: Clock = Date.now): ClockReading {
  return readClock(() => now() + days * 24 * 60 * 60 * 1000);
}

const ZONE_CACHE = new Map<string, Intl.DateTimeFormat>();

/**
 * Current time in a named IANA zone ("Europe/London").
 *
 * Returns undefined when the zone cannot be resolved. The caller then falls back
 * to the LOCAL clock rather than hanging - the spec is explicit that a missing
 * timezone must never cost the user an answer.
 */
export function readClockInZone(zone: string, now: Clock = Date.now): ClockReading | undefined {
  if (!zone || typeof zone !== 'string' || zone.length > 64) return undefined;
  let fmt = ZONE_CACHE.get(zone);
  try {
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hour12: false,
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
      ZONE_CACHE.set(zone, fmt);
    }
  } catch {
    return undefined;
  }

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = fmt.formatToParts(new Date(now()));
  } catch {
    return undefined;
  }
  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  const hourRaw = get('hour');
  const hours = hourRaw === '24' ? 0 : Number(hourRaw);
  if (Number.isNaN(hours)) return undefined;
  const minutes = Number(get('minute'));
  if (Number.isNaN(minutes)) return undefined;

  const weekdayName = get('weekday');
  const monthName = get('month');
  const day = Number(get('day'));
  const year = Number(get('year'));
  if (Number.isNaN(day) || Number.isNaN(year)) return undefined;

  const meridiem: 'AM' | 'PM' = hours < 12 ? 'AM' : 'PM';
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;

  return {
    date: new Date(now()),
    timeZone: zone,
    time24: `${pad(hours)}:${pad(minutes)}`,
    time12: `${hour12}:${pad(minutes)}`,
    hour12,
    hour24: hours,
    meridiem,
    seconds: pad(Number(get('second')) || 0),
    longDate: `${weekdayName}, ${monthName} ${day}, ${year}`,
    isoDate: `${year}-${pad(Number(get('month')) || 1)}-${pad(day)}`,
    weekday: weekdayName,
    year,
    timestamp: new Date(now()).toISOString(),
  };
}

/**
 * A small curated alias table so users can say "London" or "New York" without
 * knowing IANA ids. Anything unknown is passed through to Intl as-is.
 */
const ZONE_ALIASES: Record<string, string> = {
  london: 'Europe/London',
  paris: 'Europe/Paris',
  berlin: 'Europe/Berlin',
  madrid: 'Europe/Madrid',
  rome: 'Europe/Rome',
  moscow: 'Europe/Moscow',
  dubai: 'Asia/Dubai',
  india: 'Asia/Kolkata',
  delhi: 'Asia/Kolkata',
  mumbai: 'Asia/Kolkata',
  beijing: 'Asia/Shanghai',
  shanghai: 'Asia/Shanghai',
  tokyo: 'Asia/Tokyo',
  seoul: 'Asia/Seoul',
  sydney: 'Australia/Sydney',
  auckland: 'Pacific/Auckland',
  lagos: 'Africa/Lagos',
  nairobi: 'Africa/Nairobi',
  kigali: 'Africa/Kigali',
  cairo: 'Africa/Cairo',
  johannesburg: 'Africa/Johannesburg',
  'new york': 'America/New_York',
  chicago: 'America/Chicago',
  denver: 'America/Denver',
  'los angeles': 'America/Los_Angeles',
  toronto: 'America/Toronto',
  'san francisco': 'America/Los_Angeles',
  utc: 'UTC',
  gmt: 'UTC',
};

/** Resolves a user-typed place name or IANA id to a zone, if we can. */
export function resolveZone(input: string): string | undefined {
  const key = input.trim().toLowerCase();
  if (!key) return undefined;
  if (ZONE_ALIASES[key]) return ZONE_ALIASES[key];
  // Already an IANA id?
  if (/^[a-z]+\/[a-z_]+$/i.test(key)) {
    return readClockInZone(key) ? key : undefined;
  }
  return undefined;
}
